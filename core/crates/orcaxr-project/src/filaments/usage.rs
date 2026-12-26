//! Locale-free model color usage discovery (`model_color_usage`) and shared
//! scope / unassigned-inheritance helpers used by `RemapModelColors`.
//!
//! Mirrors `web/src/project/filaments/colorUsage.ts` bit-for-bit:
//! - Reports every explicit `Some(id)` reference (objects, `model` and
//!   `parameter-modifier` volumes, layer ranges, whole painted facets, and
//!   subdivided `annotations.refinement.color` leaves), matching slicing
//!   preflight so disabled object defaults are never hidden.
//! - Applies the inheritance predicate exclusively to `None` (Unassigned):
//!   an object inherits unassigned iff `object.filament_id.is_none()` and at
//!   least one `model` or `parameter-modifier` volume on it has
//!   `volume.filament_id.is_none()`.
//! - Groups strictly by canonical `Option<FilamentId>` (never hex color) and
//!   sorts deterministically: physical tools by `tool_id` (UTF-16 ID tie),
//!   mixed recipes by UTF-16 `name` (UTF-16 ID tie), unknown/dangling IDs by
//!   UTF-16 ID, and `None` (unassigned) last.
use crate::model::{
    CustomGcodeLayerEvent, GcodeScope, LayerEventType, ProjectObject, ProjectState, ProjectVolume,
    VolumeRole,
};
use orcaxr_contracts::{canonical::Value, project_intent_types as wire};
use std::collections::{BTreeMap, BTreeSet};

/// Pinned `libslic3r` maximum filament count (physical + enabled mixed).
pub const PINNED_MAXIMUM_FILAMENT_NUMBER: usize = 64;
const MAX_USAGE_ENTRIES: usize = 128;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UsageError {
    EmptyObjectScope,
    DuplicateObjectScope(Vec<u16>),
    UnknownPlate(Vec<u16>),
    UnknownObject(Vec<u16>),
}

impl UsageError {
    pub fn message_utf16(&self) -> Vec<u16> {
        match self {
            Self::EmptyObjectScope => "Model color scope requires at least one object"
                .encode_utf16()
                .collect(),
            Self::DuplicateObjectScope(id) => [
                "Duplicate object in model color scope: "
                    .encode_utf16()
                    .collect::<Vec<_>>(),
                id.clone(),
            ]
            .concat(),
            Self::UnknownPlate(id) => [
                "Unknown plate ".encode_utf16().collect::<Vec<_>>(),
                id.clone(),
            ]
            .concat(),
            Self::UnknownObject(id) => [
                "Unknown object ".encode_utf16().collect::<Vec<_>>(),
                id.clone(),
            ]
            .concat(),
        }
    }
}

/// Resolve a concrete `ModelColorScope` into deterministic document-ordered
/// `(plate_index, object_index)` pairs and the set of intersecting plate indices.
#[allow(clippy::type_complexity)]
pub fn resolve_scope_targets(
    state: &ProjectState,
    scope: &wire::ModelColorScope,
) -> Result<(Vec<(usize, usize)>, BTreeSet<usize>), UsageError> {
    match scope {
        wire::ModelColorScope::Objects(object_ids) => {
            if object_ids.is_empty() {
                return Err(UsageError::EmptyObjectScope);
            }
            let mut seen: BTreeSet<&[u16]> = BTreeSet::new();
            let mut targets: BTreeSet<(usize, usize)> = BTreeSet::new();
            let mut plates: BTreeSet<usize> = BTreeSet::new();
            for raw_id in object_ids {
                if !seen.insert(raw_id.as_slice()) {
                    return Err(UsageError::DuplicateObjectScope(raw_id.clone()));
                }
                let mut found = None;
                for (p, plate) in state.plates.iter().enumerate() {
                    for (o, object) in plate.objects.iter().enumerate() {
                        if object.id.as_utf16() == raw_id.as_slice() {
                            found = Some((p, o));
                            break;
                        }
                    }
                    if found.is_some() {
                        break;
                    }
                }
                let Some((p, o)) = found else {
                    return Err(UsageError::UnknownObject(raw_id.clone()));
                };
                targets.insert((p, o));
                plates.insert(p);
            }
            Ok((targets.into_iter().collect(), plates))
        }
        wire::ModelColorScope::Plate(plate_scope) => {
            let Some((p, plate)) = state
                .plates
                .iter()
                .enumerate()
                .find(|(_, plate)| plate.id.as_utf16() == plate_scope.plate_id.as_slice())
            else {
                return Err(UsageError::UnknownPlate(plate_scope.plate_id.clone()));
            };
            let targets = (0..plate.objects.len()).map(|o| (p, o)).collect();
            let mut plates = BTreeSet::new();
            plates.insert(p);
            Ok((targets, plates))
        }
        wire::ModelColorScope::Project(_) => {
            let mut targets = Vec::new();
            let mut plates = BTreeSet::new();
            for (p, plate) in state.plates.iter().enumerate() {
                plates.insert(p);
                for o in 0..plate.objects.len() {
                    targets.push((p, o));
                }
            }
            Ok((targets, plates))
        }
    }
}

/// Whether `object` inherits the unassigned (`None`) filament:
/// `object.filament_id.is_none()` and at least one `model` or
/// `parameter-modifier` volume on `object` also has `volume.filament_id.is_none()`.
pub fn object_inherits_unassigned(object: &ProjectObject) -> bool {
    object.filament_id.is_none()
        && object.volumes.iter().any(|volume| {
            matches!(
                volume.role,
                VolumeRole::Model | VolumeRole::ParameterModifier
            ) && volume.filament_id.is_none()
        })
}

fn u(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

fn walk_refinement_node_match(node: &Value, matches: &impl Fn(&[u16]) -> bool) -> bool {
    let Value::Object(fields) = node else {
        return false;
    };
    let kind_key = u("kind");
    let Some(Value::String(kind)) = fields.get(&kind_key) else {
        return false;
    };
    if kind.as_slice() == u("leaf").as_slice() {
        let Some(Value::Object(state)) = fields.get(&u("state")) else {
            return false;
        };
        if state
            .get(&kind_key)
            .and_then(|v| match v {
                Value::String(s) => Some(s.as_slice() == u("assigned").as_slice()),
                _ => None,
            })
            .unwrap_or(false)
            && let Some(Value::String(val)) = state.get(&u("value"))
        {
            return matches(val);
        }
        return false;
    }
    if kind.as_slice() == u("split").as_slice()
        && let Some(Value::Array(children)) = fields.get(&u("children"))
    {
        return children
            .iter()
            .any(|child| walk_refinement_node_match(child, matches));
    }
    false
}

/// Read-only membership scan across a volume's `annotations.color` and
/// `annotations.refinement.color` splits. Performs zero `Arc` clones or
/// array mutations so untouched volumes stay untouched.
pub fn paint_color_has_match(volume: &ProjectVolume, matches: &impl Fn(&[u16]) -> bool) -> bool {
    if volume.role != VolumeRole::Model {
        return false;
    }
    let mut found = false;
    volume
        .annotations
        .color
        .for_each_text_value(|_, val, non_empty| {
            if !found && non_empty && matches(val) {
                found = true;
            }
        });
    if found {
        return true;
    }
    if let Some(refinement) = &volume.annotations.refinement
        && let Some(color_channel) = refinement.get("color")
    {
        match color_channel {
            crate::model::RefinementChannel::Compact(encoding) => {
                if encoding.has_matching_text(matches) {
                    return true;
                }
            }
            crate::model::RefinementChannel::Raw(raw) => {
                if let Value::Object(color_enc) = raw.as_ref()
                    && let Some(Value::Array(splits)) = color_enc.get(&u("splits"))
                {
                    let node_key = u("node");
                    for split in splits {
                        if let Value::Object(s_fields) = split
                            && let Some(node) = s_fields.get(&node_key)
                            && walk_refinement_node_match(node, matches)
                        {
                            return true;
                        }
                    }
                }
            }
        }
    }
    false
}

fn walk_refinement_node_count(node: &Value, on_value: &mut impl FnMut(&[u16])) {
    let Value::Object(fields) = node else {
        return;
    };
    let kind_key = u("kind");
    let Some(Value::String(kind)) = fields.get(&kind_key) else {
        return;
    };
    if kind.as_slice() == u("leaf").as_slice() {
        if let Some(Value::Object(state)) = fields.get(&u("state"))
            && state
                .get(&kind_key)
                .and_then(|v| match v {
                    Value::String(s) => Some(s.as_slice() == u("assigned").as_slice()),
                    _ => None,
                })
                .unwrap_or(false)
            && let Some(Value::String(val)) = state.get(&u("value"))
        {
            on_value(val);
        }
    } else if kind.as_slice() == u("split").as_slice()
        && let Some(Value::Array(children)) = fields.get(&u("children"))
    {
        for child in children {
            walk_refinement_node_count(child, on_value);
        }
    }
}

/// Resolve the canonical filament ID referenced by a `tool-change` or
/// `color-change` layer event: explicit `filament_id` first, then 1-based
/// `tool_index` against physical filaments and enabled mixed filaments.
pub fn layer_event_filament_id<'a>(
    state: &'a ProjectState,
    event: &'a CustomGcodeLayerEvent,
) -> Option<&'a [u16]> {
    if !matches!(
        event.kind,
        LayerEventType::ToolChange | LayerEventType::ColorChange
    ) {
        return None;
    }
    if let Some(fid) = &event.filament_id {
        return Some(fid.as_utf16());
    }
    let tool = event.tool_index?.get();
    if !tool.is_finite() || tool < 1.0 || tool.fract() != 0.0 || tool > usize::MAX as f64 {
        return None;
    }
    let slot = tool as usize;
    let is_sparse = state
        .filaments
        .physical
        .iter()
        .enumerate()
        .any(|(i, f)| (f.tool_id.get() - i as f64).abs() >= 1e-9);
    if let Some(physical) = state
        .filaments
        .physical
        .iter()
        .find(|f| (f.tool_id.get() + 1.0 - tool).abs() < 1e-9)
        .or_else(|| {
            (!is_sparse)
                .then(|| state.filaments.physical.get(slot - 1))
                .flatten()
        })
    {
        return Some(physical.id.as_utf16());
    }
    let physical_span = if is_sparse {
        state
            .filaments
            .physical
            .iter()
            .map(|f| f.tool_id.get().max(0.0) as usize + 1)
            .max()
            .unwrap_or(0)
    } else {
        state.filaments.physical.len()
    };
    let mixed_index = slot.checked_sub(1 + physical_span)?;
    state
        .filaments
        .mixed
        .iter()
        .filter(|m| m.enabled)
        .nth(mixed_index)
        .map(|m| m.id.as_utf16())
}

/// Plate indices whose plate-level `tool-change` / `color-change` layer events
/// are safe to inspect and remap for `scope`:
/// - `Project`: every plate in the project
/// - `Plate`: the targeted plate
/// - `Objects`: every plate whose full object list is covered by `targets`
///   (so selecting the sole object on a plate includes its layer swaps, while
///   selecting a strict subset of a multi-object plate leaves plate-wide events
///   untouched).
pub fn remappable_layer_event_plates(
    state: &ProjectState,
    scope: &wire::ModelColorScope,
    targets: &[(usize, usize)],
    plates: &BTreeSet<usize>,
) -> BTreeSet<usize> {
    match scope {
        wire::ModelColorScope::Project(_) | wire::ModelColorScope::Plate(_) => plates.clone(),
        wire::ModelColorScope::Objects(_) => {
            let mut counts: BTreeMap<usize, usize> = BTreeMap::new();
            for &(p, _) in targets {
                *counts.entry(p).or_default() += 1;
            }
            plates
                .iter()
                .copied()
                .filter(|&p| {
                    let total = state.plates[p].objects.len();
                    total > 0 && counts.get(&p).copied().unwrap_or(0) == total
                })
                .collect()
        }
    }
}

#[derive(Default)]
struct Accumulator {
    objects: BTreeSet<(usize, usize)>,
    volume_count: u64,
    layer_range_count: u64,
    layer_event_count: u64,
    painted_facet_count: u64,
}

/// Inspect active colors used within `scope` on `state`.
pub fn model_color_usage(
    state: &ProjectState,
    revision: u64,
    hash: &[u16],
    scope: &wire::ModelColorScope,
) -> Result<wire::ModelColorUsageReply, UsageError> {
    let (targets, plates) = resolve_scope_targets(state, scope)?;
    let mut map: BTreeMap<Option<Vec<u16>>, Accumulator> = BTreeMap::new();
    let mut affected_instance_count: u64 = 0;

    let splits_key = u("splits");
    let node_key = u("node");

    for &(p, o) in &targets {
        let object = &state.plates[p].objects[o];
        affected_instance_count =
            affected_instance_count.saturating_add(object.instances.len() as u64);

        if let Some(fid) = &object.filament_id {
            map.entry(Some(fid.as_utf16().to_vec()))
                .or_default()
                .objects
                .insert((p, o));
        } else if object_inherits_unassigned(object) {
            map.entry(None).or_default().objects.insert((p, o));
        }

        for volume in object.volumes.iter() {
            if matches!(
                volume.role,
                VolumeRole::Model | VolumeRole::ParameterModifier
            ) {
                let effective = volume
                    .filament_id
                    .as_ref()
                    .or(object.filament_id.as_ref())
                    .map(|fid| fid.as_utf16().to_vec());
                let acc = map.entry(effective).or_default();
                acc.objects.insert((p, o));
                acc.volume_count = acc.volume_count.saturating_add(1);
            }
            if volume.role == VolumeRole::Model {
                volume
                    .annotations
                    .color
                    .for_each_triangle_entry(|_, pv, tris| {
                        let count = tris.count() as u64;
                        if count > 0
                            && let crate::facets::PaintValue::Text(val) = pv
                        {
                            let acc = map.entry(Some(val.to_vec())).or_default();
                            acc.objects.insert((p, o));
                            acc.painted_facet_count = acc.painted_facet_count.saturating_add(count);
                        }
                    });
                if let Some(refinement) = &volume.annotations.refinement
                    && let Some(color_channel) = refinement.get("color")
                {
                    match color_channel {
                        crate::model::RefinementChannel::Compact(encoding) => {
                            encoding.visit_assigned_values(|pv| {
                                if let crate::facets::PaintValue::Text(val) = pv {
                                    let acc = map.entry(Some(val.to_vec())).or_default();
                                    acc.objects.insert((p, o));
                                    acc.painted_facet_count =
                                        acc.painted_facet_count.saturating_add(1);
                                }
                            });
                        }
                        crate::model::RefinementChannel::Raw(raw) => {
                            if let Value::Object(color_enc) = raw.as_ref()
                                && let Some(Value::Array(splits)) = color_enc.get(&splits_key)
                            {
                                for split in splits {
                                    if let Value::Object(s_fields) = split
                                        && let Some(node) = s_fields.get(&node_key)
                                    {
                                        walk_refinement_node_count(node, &mut |val| {
                                            let acc = map.entry(Some(val.to_vec())).or_default();
                                            acc.objects.insert((p, o));
                                            acc.painted_facet_count =
                                                acc.painted_facet_count.saturating_add(1);
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        for range in object.layer_ranges.iter() {
            if let Some(fid) = &range.filament_id {
                let acc = map.entry(Some(fid.as_utf16().to_vec())).or_default();
                acc.objects.insert((p, o));
                acc.layer_range_count = acc.layer_range_count.saturating_add(1);
            }
        }
    }

    // Intersecting plate wipe tower & layer event references.
    let remappable_plates = remappable_layer_event_plates(state, scope, &targets, &plates);
    let remappable_plate_ids: BTreeSet<&[u16]> = remappable_plates
        .iter()
        .map(|&p| state.plates[p].id.as_utf16())
        .collect();
    let untouched_plate_ids: BTreeSet<&[u16]> = plates
        .iter()
        .filter(|p| !remappable_plates.contains(p))
        .map(|&p| state.plates[p].id.as_utf16())
        .collect();
    let wipe_tower_ids: BTreeSet<&[u16]> = plates
        .iter()
        .filter_map(|&p| state.plates[p].wipe_tower.as_ref())
        .filter_map(|wt| wt.filament_id.as_ref())
        .map(|id| id.as_utf16())
        .collect();

    // Include plate-level tool-change / color-change layer events on fully covered
    // plates as active remappable colors so layer-swap models expose all bands.
    for entry in state.custom_gcode.iter() {
        if entry.scope != GcodeScope::Plate {
            continue;
        }
        let Some(plate_id) = &entry.plate_id else {
            continue;
        };
        if !remappable_plate_ids.contains(plate_id.as_utf16()) {
            continue;
        }
        let Some(event) = &entry.layer_event else {
            continue;
        };
        let Some(fid) = layer_event_filament_id(state, event) else {
            continue;
        };
        let acc = map.entry(Some(fid.to_vec())).or_default();
        acc.layer_event_count = acc.layer_event_count.saturating_add(1);
    }

    let count_untouched_layer_events = |fid: &[u16]| -> u64 {
        let mut count = 0u64;
        for entry in state.custom_gcode.iter() {
            let untouched_scope = match &entry.plate_id {
                Some(plate_id) => untouched_plate_ids.contains(plate_id.as_utf16()),
                None => !matches!(scope, wire::ModelColorScope::Project(_)),
            };
            if !untouched_scope {
                continue;
            }
            let Some(event) = &entry.layer_event else {
                continue;
            };
            if layer_event_filament_id(state, event) == Some(fid) {
                count = count.saturating_add(1);
            }
        }
        count
    };

    // Sort deterministically: physical by tool_id + UTF-16 ID, mixed by UTF-16 name + ID,
    // unknown/dangling Some(id) by UTF-16 ID, None (unassigned) last.
    let mut keys: Vec<Option<Vec<u16>>> = map.keys().cloned().collect();
    keys.sort_by(|a, b| sort_key(state, a.as_deref()).cmp(&sort_key(state, b.as_deref())));

    let mut entries = Vec::with_capacity(keys.len().min(MAX_USAGE_ENTRIES));
    for key in keys.into_iter().take(MAX_USAGE_ENTRIES) {
        let acc = map.remove(&key).unwrap_or_default();
        let (filament_id, referenced_by_wipe_tower, referenced_by_layer_event_count) = match key {
            Some(fid) => {
                let wt = wipe_tower_ids.contains(fid.as_slice());
                let le = count_untouched_layer_events(&fid);
                (wire::OptionalId::Value(fid), wt, le)
            }
            None => (wire::OptionalId::Absent(wire::Empty {}), false, 0),
        };
        entries.push(wire::ModelColorUsageEntry {
            filament_id,
            object_count: acc.objects.len() as u64,
            volume_count: acc.volume_count,
            layer_range_count: acc.layer_range_count,
            layer_event_count: acc.layer_event_count,
            painted_facet_count: acc.painted_facet_count,
            referenced_by_wipe_tower,
            referenced_by_layer_event_count,
        });
    }

    let active_filaments =
        state.filaments.physical.len() + state.filaments.mixed.iter().filter(|m| m.enabled).count();
    let remaining_filament_budget =
        (PINNED_MAXIMUM_FILAMENT_NUMBER as u64).saturating_sub(active_filaments as u64);

    Ok(wire::ModelColorUsageReply {
        revision,
        hash: hash.to_vec(),
        scope_object_count: targets.len() as u64,
        affected_instance_count,
        entries,
        remaining_filament_budget,
    })
}

/// On-demand `(volume_id, resolved_effective_filament_id)` bindings for in-scope
/// `model` and `parameter-modifier` volumes (used by live 3D preview without
/// modifying canonical `RenderVolume`).
#[allow(clippy::type_complexity)]
pub fn volume_filament_bindings(
    state: &ProjectState,
    scope: &wire::ModelColorScope,
) -> Result<Vec<(Vec<u16>, Option<Vec<u16>>)>, UsageError> {
    let (targets, _) = resolve_scope_targets(state, scope)?;
    let mut bindings = Vec::new();
    for (p, o) in targets {
        let object = &state.plates[p].objects[o];
        for volume in object.volumes.iter() {
            if matches!(
                volume.role,
                VolumeRole::Model | VolumeRole::ParameterModifier
            ) {
                let effective = volume
                    .filament_id
                    .as_ref()
                    .or(object.filament_id.as_ref())
                    .map(|fid| fid.as_utf16().to_vec());
                bindings.push((volume.id.as_utf16().to_vec(), effective));
            }
        }
    }
    Ok(bindings)
}

#[derive(PartialEq, Eq, PartialOrd, Ord)]
enum SortRank<'a> {
    Physical(u64, &'a [u16]),
    Mixed(&'a [u16], &'a [u16]),
    Dangling(&'a [u16]),
    Unassigned,
}

fn sort_key<'a>(state: &'a ProjectState, key: Option<&'a [u16]>) -> SortRank<'a> {
    let Some(fid) = key else {
        return SortRank::Unassigned;
    };
    if let Some(p) = state
        .filaments
        .physical
        .iter()
        .find(|f| f.id.as_utf16() == fid)
    {
        return SortRank::Physical(p.tool_id.get().max(0.0) as u64, fid);
    }
    if let Some(m) = state
        .filaments
        .mixed
        .iter()
        .find(|f| f.id.as_utf16() == fid)
    {
        return SortRank::Mixed(m.name.units(), fid);
    }
    SortRank::Dangling(fid)
}
