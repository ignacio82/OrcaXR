//! Staged canonical commands for parametric object persistence (`UpsertParametricObject`
//! and `DetachParametricObject`).
//!
//! Operates strictly on pre-baked canonical `ProjectObject` + `StagedAsset` payloads and
//! inline `ProjectObject::extension_data[PARAMETRIC_BINDING_KEY]`. Preserves plate placement,
//! transforms, settings, and `bodyTag`-matched filament assignments across updates, clears
//! `filament_id` when a volume becomes `NegativeVolume`, refuses updates on unacknowledged
//! paint/mesh conflicts, and rolls back project + assets + selection atomically.

use super::*;
use crate::assets::{AssetError, AssetSnapshot};
use crate::model::{ProjectObject, ProjectVolume, VolumeRole};
use crate::parametric::{
    PARAMETRIC_BINDING_KEY, check_parametric_conflicts, read_volume_body_tag,
    strip_parametric_binding,
};
use crate::selection::SelectionRef;
use orcaxr_contracts::canonical::Value;
use std::collections::BTreeMap;

#[derive(Clone)]
struct SnapshotBackup {
    project: ValidatedProject,
    assets: AssetSnapshot,
    selection_refs: Vec<SelectionRef>,
    selection_primary: Option<SelectionRef>,
}

impl SnapshotBackup {
    fn capture<P: TimestampPolicy>(context: &CommandContext<'_, P>) -> Self {
        let sel = context.selection();
        Self {
            project: context.snapshot().project().clone(),
            assets: context.assets().capture_internal(),
            selection_refs: sel.refs().to_vec(),
            selection_primary: sel.primary().cloned(),
        }
    }

    fn restore<P: TimestampPolicy>(
        &self,
        context: &mut CommandContext<'_, P>,
        reason: Text,
    ) -> Result<(), CommandError<P::Error>> {
        context
            .assets_mut()
            .restore_internal(&self.assets)
            .map_err(|e| CommandError::domain(e.to_string()))?;
        context.replace_validated(self.project.clone(), reason, PROJECT)?;
        context.set_selection(&self.selection_refs, self.selection_primary.clone())?;
        Ok(())
    }
}

#[derive(Clone)]
pub(super) struct UpsertParametricObject {
    plate_id: PlateId,
    record: Arc<ProjectObject>,
    assets: Vec<StagedAsset>,
    replace_object_id: Option<ObjectId>,
    allow_override: bool,
    before: Option<Box<SnapshotBackup>>,
    after: Option<Box<SnapshotBackup>>,
}

impl UpsertParametricObject {
    pub(super) fn new(
        plate_id: PlateId,
        record: Arc<ProjectObject>,
        assets: Vec<StagedAsset>,
        replace_object_id: Option<ObjectId>,
        allow_override: bool,
    ) -> Result<(Self, Text), PreparationError> {
        if record.volumes.is_empty() {
            return Err(PreparationError::Domain(Text::from_utf8(
                "Parametric object must contain at least one baked volume",
            )));
        }
        let label = if replace_object_id.is_some() {
            Text::from_utf8("Update parametric model")
        } else {
            Text::from_utf8("Create parametric model")
        };
        Ok((
            Self {
                plate_id,
                record,
                assets,
                replace_object_id,
                allow_override,
                before: None,
                after: None,
            },
            label,
        ))
    }

    pub(super) fn apply<P: TimestampPolicy>(
        &mut self,
        context: &mut CommandContext<'_, P>,
        reason: Text,
    ) -> Result<(), CommandError<P::Error>> {
        if let Some(after) = &self.after {
            return after.restore(context, reason);
        }
        let backup = SnapshotBackup::capture(context);
        let mut state = context.snapshot().state().clone();

        // 1. Deduplicate staged mesh assets against `state.source_assets` by (kind, digest, mesh metadata).
        let mut remapped_asset_ids: BTreeMap<Vec<u16>, AssetId> = BTreeMap::new();
        let mut to_install: Vec<&StagedAsset> = Vec::new();
        let mut existing_assets = state.source_assets.to_vec();

        for staged in &self.assets {
            let desc = staged.descriptor();
            let mut desc_mesh_bytes = Vec::new();
            if let Some(m) = &desc.mesh {
                let _ = m.write_json(&mut desc_mesh_bytes);
            }
            let duplicate = existing_assets.iter().find(|existing| {
                if existing.kind != desc.kind || existing.digest != desc.digest {
                    return false;
                }
                let mut ex_mesh_bytes = Vec::new();
                if let Some(m) = &existing.mesh {
                    let _ = m.write_json(&mut ex_mesh_bytes);
                }
                ex_mesh_bytes == desc_mesh_bytes
            });
            if let Some(existing) = duplicate {
                remapped_asset_ids.insert(staged.id().as_utf16().to_vec(), existing.id.clone());
            } else {
                remapped_asset_ids.insert(staged.id().as_utf16().to_vec(), staged.id().clone());
                existing_assets.push(desc.clone());
                to_install.push(staged);
            }
        }
        state.source_assets = existing_assets.into();

        // Apply asset deduplication remapping to incoming record's volumes + parametric-binding bakedVolumes.
        let mut incoming = (*self.record).clone();
        let mut incoming_volumes = incoming.volumes.to_vec();
        for vol_arc in &mut incoming_volumes {
            let vol = Arc::make_mut(vol_arc);
            if let Some(mapped) = remapped_asset_ids.get(vol.source.asset_id.as_utf16()) {
                vol.source.asset_id = mapped.clone();
            }
        }
        incoming.volumes = incoming_volumes.into();

        // 2. Insert or update in-place while preserving placement, settings, and bodyTag-matched filaments.
        let target_object_id: ObjectId;
        if let Some(replace_id) = &self.replace_object_id {
            let (plate_idx, obj_idx) =
                find_object_position(&state, replace_id).ok_or_else(|| {
                    CommandError::Domain(text_parts(
                        "Unknown parametric object ",
                        replace_id.as_utf16(),
                        "",
                    ))
                })?;
            let existing = state.plates[plate_idx].objects[obj_idx].clone();
            let conflict = check_parametric_conflicts(&state, &existing);
            if conflict.has_conflicts && !self.allow_override {
                return Err(CommandError::domain(
                    "Parametric object has protected manual paint or downstream mesh edits; use fork_new_object, detach_parametric, or request_override",
                ));
            }

            // Index existing child volumes by `bodyTag` to preserve filament assignments & settings
            let mut prev_by_tag: BTreeMap<String, &ProjectVolume> = BTreeMap::new();
            for prev_vol in existing.volumes.iter() {
                if let Some(tag) = read_volume_body_tag(prev_vol) {
                    prev_by_tag.insert(tag, prev_vol);
                }
            }

            let mut reconciled_volumes = Vec::with_capacity(incoming.volumes.len());
            for vol_arc in incoming.volumes.iter() {
                let mut next_vol = (**vol_arc).clone();
                if let Some(tag) = read_volume_body_tag(&next_vol)
                    && let Some(prev) = prev_by_tag.get(&tag)
                {
                    if next_vol.filament_id.is_none() {
                        next_vol.filament_id = prev.filament_id.clone();
                    }
                    if matches!(next_vol.config.value(), Value::Object(m) if m.is_empty()) {
                        next_vol.config = prev.config.clone();
                    }
                }
                // Invariant: NegativeVolume clears filament_id unconditionally.
                if next_vol.role == VolumeRole::NegativeVolume {
                    next_vol.filament_id = None;
                }
                reconciled_volumes.push(Arc::new(next_vol));
            }

            // Merge object-level extension_data: preserve existing unrelated keys, update parametric-binding.
            let next_ext = merge_binding_extension(
                existing.extension_data.as_ref(),
                incoming.extension_data.as_ref(),
            )?;

            let mut updated = (*existing).clone();
            updated.volumes = reconciled_volumes.into();
            updated.extension_data = next_ext;
            if incoming.name.units() != existing.name.units() && !incoming.name.units().is_empty() {
                updated.name = incoming.name;
            }
            target_object_id = updated.id.clone();

            let mut plates = state.plates.to_vec();
            let plate = Arc::make_mut(&mut plates[plate_idx]);
            let mut objects = plate.objects.to_vec();
            objects[obj_idx] = Arc::new(updated);
            plate.objects = objects.into();
            state.plates = plates.into();
        } else {
            // Ensure NegativeVolume volumes never carry a filament_id on insert either.
            let mut clean_volumes = incoming.volumes.to_vec();
            for vol_arc in &mut clean_volumes {
                if vol_arc.role == VolumeRole::NegativeVolume && vol_arc.filament_id.is_some() {
                    Arc::make_mut(vol_arc).filament_id = None;
                }
            }
            incoming.volumes = clean_volumes.into();
            target_object_id = incoming.id.clone();

            let plate_idx = state
                .plates
                .iter()
                .position(|p| p.id == self.plate_id)
                .ok_or_else(|| unknown(&self.plate_id))?;
            let mut plates = state.plates.to_vec();
            let plate = Arc::make_mut(&mut plates[plate_idx]);
            let mut objects = plate.objects.to_vec();
            objects.push(Arc::new(incoming));
            plate.objects = objects.into();
            state.plates = plates.into();
        }

        // 3. Validate candidate state BEFORE installing assets, then install & commit atomically.
        let validated = context.admit(state)?;
        for staged in to_install {
            match context.assets_mut().put_lease(staged.lease()) {
                Ok(_) => {}
                Err(AssetError::ImmutableConflict) => {
                    let _ = context.assets_mut().restore_internal(&backup.assets);
                    return Err(CommandError::Domain(text_parts(
                        "Immutable asset ",
                        staged.id().as_utf16(),
                        " cannot be replaced",
                    )));
                }
                Err(_) => {
                    let _ = context.assets_mut().restore_internal(&backup.assets);
                    return Err(CommandError::Encoding);
                }
            }
        }
        if let Err(err) = context.replace_validated(validated, reason, PROJECT) {
            let _ = context.assets_mut().restore_internal(&backup.assets);
            return Err(err);
        }
        let target_ref = SelectionRef::Object(target_object_id);
        context.set_selection(std::slice::from_ref(&target_ref), Some(target_ref.clone()))?;
        self.before = Some(Box::new(backup));
        self.after = Some(Box::new(SnapshotBackup::capture(context)));
        Ok(())
    }

    pub(super) fn revert<P: TimestampPolicy>(
        &self,
        context: &mut CommandContext<'_, P>,
        reason: Text,
    ) -> Result<(), CommandError<P::Error>> {
        let before = self
            .before
            .as_ref()
            .ok_or_else(|| unapplied("UpsertParametricObjectCommand"))?;
        before.restore(context, reason)
    }

    pub(super) fn estimate(&self) -> Result<u64, ()> {
        let rec = canonical_length(self.record.as_ref()).map_err(|_| ())?;
        let assets: u64 = self.assets.iter().map(StagedAsset::byte_length).sum();
        Ok((rec + assets).max(1))
    }
}

#[derive(Clone)]
pub(super) struct DetachParametricObject {
    object_id: ObjectId,
    before: Option<ValidatedProject>,
    after: Option<ValidatedProject>,
}

impl DetachParametricObject {
    pub(super) fn new(object_id: ObjectId) -> (Self, Text) {
        (
            Self {
                object_id,
                before: None,
                after: None,
            },
            Text::from_utf8("Detach parametric model"),
        )
    }

    pub(super) fn apply<P: TimestampPolicy>(
        &mut self,
        context: &mut CommandContext<'_, P>,
        reason: Text,
    ) -> Result<(), CommandError<P::Error>> {
        if let Some(after) = &self.after {
            return context.replace_validated(after.clone(), reason, PROJECT);
        }
        let before = context.snapshot().project().clone();
        let mut state = before.state().clone();
        let (plate_idx, obj_idx) =
            find_object_position(&state, &self.object_id).ok_or_else(|| {
                CommandError::Domain(text_parts(
                    "Unknown parametric object ",
                    self.object_id.as_utf16(),
                    "",
                ))
            })?;
        let mut plates = state.plates.to_vec();
        let plate = Arc::make_mut(&mut plates[plate_idx]);
        let mut objects = plate.objects.to_vec();
        let obj = Arc::make_mut(&mut objects[obj_idx]);
        strip_parametric_binding(obj);
        plate.objects = objects.into();
        state.plates = plates.into();

        let after = context.admit(state)?;
        context.replace_validated(after.clone(), reason, PROJECT)?;
        self.before = Some(before);
        self.after = Some(after);
        Ok(())
    }

    pub(super) fn revert<P: TimestampPolicy>(
        &self,
        context: &mut CommandContext<'_, P>,
        reason: Text,
    ) -> Result<(), CommandError<P::Error>> {
        let before = self
            .before
            .as_ref()
            .ok_or_else(|| unapplied("DetachParametricObjectCommand"))?;
        context.replace_validated(before.clone(), reason, PROJECT)
    }
}

fn find_object_position(state: &ProjectState, object_id: &ObjectId) -> Option<(usize, usize)> {
    for (p, plate) in state.plates.iter().enumerate() {
        for (o, obj) in plate.objects.iter().enumerate() {
            if obj.id == *object_id {
                return Some((p, o));
            }
        }
    }
    None
}

fn merge_binding_extension<E>(
    existing: Option<&JsonObject>,
    incoming: Option<&JsonObject>,
) -> Result<Option<JsonObject>, CommandError<E>> {
    let key: Vec<u16> = PARAMETRIC_BINDING_KEY.encode_utf16().collect();
    let incoming_binding = incoming.and_then(|j| match j.value() {
        Value::Object(m) => m.get(&key).cloned(),
        _ => None,
    });
    let mut fields = match existing.map(JsonObject::value) {
        Some(Value::Object(m)) => m.clone(),
        _ => BTreeMap::new(),
    };
    if let Some(binding) = incoming_binding {
        fields.insert(key, binding);
    } else {
        fields.remove(&key);
    }
    if fields.is_empty() {
        Ok(None)
    } else {
        JsonObject::new(Value::Object(fields))
            .map(Some)
            .map_err(|_| non_serializable())
    }
}
