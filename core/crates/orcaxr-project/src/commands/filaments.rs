//! Filament assignment, remap, enablement and printer sync
//! (`filaments/commands.ts`). These are whole-state snapshot commands: each
//! builds and graph-validates its next state for the no-op check and again on
//! apply, and undo restores the exact previous state. The browser's checks,
//! messages and JavaScript object semantics (spread, truthiness, `trim`) are
//! reproduced; printer sync draws each adopted tool's ID once, so apply and
//! redo agree.
use super::*;
use crate::facets::ValidationOptions;
use std::collections::{BTreeMap, HashMap};

#[derive(Clone)]
pub(super) enum Target {
    Object(ObjectId),
    Volume(ObjectId, VolumeId),
    LayerRange(ObjectId, LayerRangeId),
}
#[derive(Clone)]
pub(super) struct Assignment {
    target: Target,
    filament: Option<FilamentId>,
}
#[derive(Clone)]
pub(super) struct Slot {
    tool: u64,
    color: Vec<u16>,
    material: Vec<u16>,
    sub_type: Option<Vec<u16>>,
    vendor: Option<Vec<u16>>,
    preset_id: Option<Vec<u16>>,
    preset_hash: Option<Vec<u16>>,
    nozzle_diameter_mm: Option<f64>,
    config: Option<ConfigMap>,
}
impl Slot {
    fn from_wire(slot: wire::PrinterSlot) -> Result<Self, PreparationError> {
        let config = match slot.config {
            wire::OptionalJsonText::Absent(_) => None,
            wire::OptionalJsonText::Value(units) => {
                Some(parse_config_object(&units).map_err(|_| {
                    PreparationError::Domain(Text::from_utf8(
                        "Printer slot config must be a JSON object",
                    ))
                })?)
            }
        };
        let nozzle_diameter_mm = match slot.nozzle_diameter_mm {
            wire::OptionalFinite::Absent(_) => None,
            wire::OptionalFinite::Value(v) => Some(v),
        };
        Ok(Self {
            tool: slot.tool_id,
            color: slot.color,
            material: slot.material,
            sub_type: optional_text(slot.sub_type),
            vendor: optional_text(slot.vendor),
            preset_id: optional_text(slot.preset_id),
            preset_hash: optional_text(slot.preset_hash),
            nozzle_diameter_mm,
            config,
        })
    }
}
fn parse_config_object(units: &[u16]) -> Result<ConfigMap, ()> {
    let text = String::from_utf16(units).map_err(|_| ())?;
    let parsed = orcaxr_contracts::canonical::parse_javascript(
        &text,
        orcaxr_contracts::canonical::JsonLimits {
            bytes: 256 * 1024,
            nodes: 4096,
            depth: 32,
        },
    )
    .map_err(|_| ())?;
    if !matches!(parsed, Value::Object(_)) {
        return Err(());
    }
    JsonObject::new(parsed).map_err(|_| ())
}
/// The material in `config.filament_type`, where the 3MF and preflight read it.
fn with_filament_type<E>(
    config: &ConfigMap,
    material: &[u16],
) -> Result<ConfigMap, CommandError<E>> {
    let mut map = fields(&Some(config.clone()));
    map.insert(u("filament_type"), Value::String(material.to_vec()));
    json_object(map)
}
fn merge_slot_config<E>(
    base: &ConfigMap,
    overlay: Option<&ConfigMap>,
    material: &[u16],
) -> Result<ConfigMap, CommandError<E>> {
    let mut map = fields(&Some(base.clone()));
    if let Some(extra) = overlay {
        for (k, v) in fields(&Some(extra.clone())) {
            map.insert(k, v);
        }
    }
    map.insert(u("filament_type"), Value::String(material.to_vec()));
    json_object(map)
}
#[derive(Clone)]
pub(super) enum Op {
    Assign {
        assignments: Vec<Assignment>,
        reason: &'static str,
        class: &'static str,
    },
    Remap {
        sources: Vec<FilamentId>,
        destination: FilamentId,
    },
    Enabled {
        filament: FilamentId,
        enabled: bool,
        reason: Vec<u16>,
    },
    Sync {
        slots: Vec<Slot>,
        ids: Option<Vec<PhysicalFilamentId>>,
        consumed: usize,
        adopted: Vec<(u64, PhysicalFilamentId)>,
    },
    Mixed(super::mixed::MixedOp),
    Recreate(Box<Recreate>),
    RemapModelColors(Box<RemapModelColorsOp>),
    RemovePhysical {
        filament_id: PhysicalFilamentId,
        replacement_filament_id: Option<FilamentId>,
        clear_support_references: bool,
    },
}
#[derive(Clone)]
pub(super) struct RemapModelColorsOp {
    scope: wire::ModelColorScope,
    mappings: Vec<(Option<FilamentId>, FilamentId)>,
    new_mixed: Vec<MixedFilament>,
}
#[derive(Clone)]
pub(super) struct FilamentCommand {
    op: Op,
    label: Text,
    previous: Option<ValidatedProject>,
    next: Option<ValidatedProject>,
    staged: Option<(u64, ValidatedProject)>,
}

fn u(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}
fn concat(parts: &[&[u16]]) -> Text {
    Text::new(parts.concat())
}
fn domain<E>(parts: &[&[u16]]) -> CommandError<E> {
    CommandError::Domain(concat(parts))
}
fn optional_filament(value: wire::OptionalId) -> Result<Option<FilamentId>, PreparationError> {
    match value {
        wire::OptionalId::Absent(_) => Ok(None),
        wire::OptionalId::Value(units) => id(units).map(Some),
    }
}
fn optional_text(value: wire::OptionalText) -> Option<Vec<u16>> {
    match value {
        wire::OptionalText::Absent(_) => None,
        wire::OptionalText::Value(units) => Some(units),
    }
}
/// `String.prototype.trim`.
fn trim(units: &[u16]) -> &[u16] {
    let start = units
        .iter()
        .position(|u| !crate::ids::ecmascript_whitespace(*u))
        .unwrap_or(units.len());
    let end = units
        .iter()
        .rposition(|u| !crate::ids::ecmascript_whitespace(*u))
        .map_or(start, |i| i + 1);
    &units[start..end.max(start)]
}
/// JavaScript truthiness of a JSON value (`undefined` is `None`).
fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => *n != 0.0 && !n.is_nan(),
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Array(_) | Value::Object(_)) => true,
    }
}
/// `{ ...value }` of a JSON value: own keys of an object, indices of an array
/// or of a string's UTF-16 code units, and nothing for scalars.
fn spread(value: Option<&Value>) -> BTreeMap<Vec<u16>, Value> {
    let index = |i: usize| u(&i.to_string());
    match value {
        Some(Value::Object(fields)) => fields.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .enumerate()
            .map(|(i, v)| (index(i), v.clone()))
            .collect(),
        Some(Value::String(units)) => units
            .iter()
            .enumerate()
            .map(|(i, unit)| (index(i), Value::String(vec![*unit])))
            .collect(),
        _ => BTreeMap::new(),
    }
}
fn fields(object: &Option<JsonObject>) -> BTreeMap<Vec<u16>, Value> {
    match object.as_ref().map(JsonObject::value) {
        Some(Value::Object(fields)) => fields.clone(),
        _ => BTreeMap::new(),
    }
}
fn json_object<E>(fields: BTreeMap<Vec<u16>, Value>) -> Result<JsonObject, CommandError<E>> {
    JsonObject::new(Value::Object(fields)).map_err(|_| non_serializable())
}
fn number<E>(value: f64) -> Result<Number, CommandError<E>> {
    Number::new(value).map_err(|_| non_serializable())
}
/// `#RRGGBB`, exactly (`/^#[0-9a-fA-F]{6}$/`).
fn hex_colour(units: &[u16]) -> bool {
    units.len() == 7
        && units[0] == u16::from(b'#')
        && units[1..]
            .iter()
            .all(|u| char::from_u32(u32::from(*u)).is_some_and(|c| c.is_ascii_hexdigit()))
}

enum Found {
    Physical(usize),
    Mixed(usize),
}
/// `requireFilament`: physical definitions first, then mixed.
fn require<E>(state: &ProjectState, id: &[u16]) -> Result<(Found, bool), CommandError<E>> {
    if let Some(i) = state
        .filaments
        .physical
        .iter()
        .position(|f| f.id.as_utf16() == id)
    {
        return Ok((Found::Physical(i), state.filaments.physical[i].enabled));
    }
    if let Some(i) = state
        .filaments
        .mixed
        .iter()
        .position(|f| f.id.as_utf16() == id)
    {
        return Ok((Found::Mixed(i), state.filaments.mixed[i].enabled));
    }
    Err(domain(&[&u("Unknown filament "), id]))
}
fn require_enabled<E>(state: &ProjectState, id: &[u16]) -> Result<(), CommandError<E>> {
    if !require(state, id)?.1 {
        return Err(domain(&[
            &u("Destination filament "),
            id,
            &u(" is disabled"),
        ]));
    }
    Ok(())
}
/// `findVolume` / `findLayerRange`: the first match in plate order.
fn find_volume(state: &ProjectState, id: &VolumeId) -> Option<(usize, usize, usize)> {
    state.plates.iter().enumerate().find_map(|(p, plate)| {
        plate.objects.iter().enumerate().find_map(|(o, object)| {
            object
                .volumes
                .iter()
                .position(|v| &v.id == id)
                .map(|v| (p, o, v))
        })
    })
}
fn find_range(state: &ProjectState, id: &LayerRangeId) -> Option<(usize, usize, usize)> {
    state.plates.iter().enumerate().find_map(|(p, plate)| {
        plate.objects.iter().enumerate().find_map(|(o, object)| {
            object
                .layer_ranges
                .iter()
                .position(|r| &r.id == id)
                .map(|r| (p, o, r))
        })
    })
}
fn edit_volume(object: &mut ProjectObject, v: usize, edit: impl FnOnce(&mut ProjectVolume)) {
    let mut volumes = object.volumes.to_vec();
    edit(Arc::make_mut(&mut volumes[v]));
    object.volumes = volumes.into();
}
fn edit_range(object: &mut ProjectObject, r: usize, edit: impl FnOnce(&mut LayerRange)) {
    let mut ranges = object.layer_ranges.to_vec();
    edit(Arc::make_mut(&mut ranges[r]));
    object.layer_ranges = ranges.into();
}
/// Every object of every plate, edited in place through copy-on-write lists.
fn each_object<E>(
    state: &mut ProjectState,
    mut edit: impl FnMut(&mut ProjectObject) -> Result<(), CommandError<E>>,
) -> Result<(), CommandError<E>> {
    let mut plates = state.plates.to_vec();
    for plate in plates.iter_mut() {
        let plate = Arc::make_mut(plate);
        let mut objects = plate.objects.to_vec();
        for object in objects.iter_mut() {
            edit(Arc::make_mut(object))?;
        }
        plate.objects = objects.into();
    }
    state.plates = plates.into();
    Ok(())
}

impl FilamentCommand {
    fn new(op: Op, label: Text) -> Self {
        Self {
            op,
            label,
            previous: None,
            next: None,
            staged: None,
        }
    }
    fn assign(
        assignments: Vec<Assignment>,
        reason: &'static str,
        class: &'static str,
        label: Text,
    ) -> Result<Self, PreparationError> {
        // `assignmentTargetKey`, compared as the browser's strings.
        let key = |a: &Assignment| -> Vec<u16> {
            match &a.target {
                Target::Object(o) => [&u("object:")[..], o.as_utf16()].concat(),
                Target::Volume(o, v) => {
                    [&u("volume:")[..], o.as_utf16(), &u(":"), v.as_utf16()].concat()
                }
                Target::LayerRange(o, r) => {
                    [&u("layer-range:")[..], o.as_utf16(), &u(":"), r.as_utf16()].concat()
                }
            }
        };
        let keys: Vec<Vec<u16>> = assignments.iter().map(key).collect();
        if keys.iter().collect::<std::collections::BTreeSet<_>>().len() != keys.len() {
            return Err(PreparationError::Domain(Text::from_utf8(
                "Batch contains duplicate filament assignment targets",
            )));
        }
        Ok(Self::new(
            Op::Assign {
                assignments,
                reason,
                class,
            },
            label,
        ))
    }
    pub(super) fn assignments(v: wire::SetFilamentAssignments) -> Result<Self, PreparationError> {
        let assignments = v
            .assignments
            .into_iter()
            .map(|a| {
                let target = match a.target {
                    wire::AssignmentTarget::Object(t) => Target::Object(id(t.object_id)?),
                    wire::AssignmentTarget::Volume(t) => {
                        Target::Volume(id(t.object_id)?, id(t.volume_id)?)
                    }
                    wire::AssignmentTarget::LayerRange(t) => {
                        Target::LayerRange(id(t.object_id)?, id(t.layer_range_id)?)
                    }
                };
                Ok(Assignment {
                    target,
                    filament: optional_filament(a.filament_id)?,
                })
            })
            .collect::<Result<Vec<_>, PreparationError>>()?;
        let label = if assignments.len() == 1 {
            Text::from_utf8("Assign filament")
        } else {
            Text::from_utf8(&format!("Assign {} scopes", assignments.len()))
        };
        Self::assign(
            assignments,
            "set-filament-assignments",
            "SetFilamentAssignmentsCommand",
            label,
        )
    }
    pub(super) fn object(v: wire::SetObjectFilament) -> Result<Self, PreparationError> {
        let filament = optional_filament(v.filament_id)?;
        let label = if filament.is_some() {
            "Assign object filament"
        } else {
            "Clear object filament"
        };
        let target = Target::Object(id(v.object_id)?);
        Self::assign(
            vec![Assignment { target, filament }],
            "set-object-filament",
            "SetObjectFilamentCommand",
            Text::from_utf8(label),
        )
    }
    pub(super) fn volume(v: wire::SetVolumeFilament) -> Result<Self, PreparationError> {
        let target = Target::Volume(id(v.object_id)?, id(v.volume_id)?);
        let filament = optional_filament(v.filament_id)?;
        let label = if filament.is_some() {
            "Assign volume filament"
        } else {
            "Inherit object filament"
        };
        Self::assign(
            vec![Assignment { target, filament }],
            "set-volume-filament",
            "SetVolumeFilamentCommand",
            Text::from_utf8(label),
        )
    }
    pub(super) fn layer_range(v: wire::SetLayerRangeFilament) -> Result<Self, PreparationError> {
        let target = Target::LayerRange(id(v.object_id)?, id(v.layer_range_id)?);
        let filament = optional_filament(v.filament_id)?;
        let label = if filament.is_some() {
            "Assign layer-range filament"
        } else {
            "Inherit object filament"
        };
        Self::assign(
            vec![Assignment { target, filament }],
            "set-layer-range-filament",
            "SetLayerRangeFilamentCommand",
            Text::from_utf8(label),
        )
    }
    pub(super) fn remap(v: wire::RemapFilaments) -> Result<Self, PreparationError> {
        let sources: Vec<FilamentId> = ids(v.source_ids)?;
        let destination: FilamentId = id(v.destination_id)?;
        let refuse = |m: &str| Err(PreparationError::Domain(Text::from_utf8(m)));
        if sources.is_empty() {
            return refuse("Filament remap requires at least one source");
        }
        if sources
            .iter()
            .collect::<std::collections::BTreeSet<_>>()
            .len()
            != sources.len()
        {
            return refuse("Filament remap sources must be unique");
        }
        if sources.contains(&destination) {
            return refuse("Filament remap cannot map a source to itself");
        }
        let label = if sources.len() == 1 {
            Text::from_utf8("Remap filament")
        } else {
            Text::from_utf8(&format!("Remap {} filaments", sources.len()))
        };
        Ok(Self::new(
            Op::Remap {
                sources,
                destination,
            },
            label,
        ))
    }
    pub(super) fn enabled(v: wire::SetFilamentEnabled) -> Result<Self, PreparationError> {
        let label = if v.enabled {
            "Enable filament"
        } else {
            "Disable filament"
        };
        Ok(Self::new(
            Op::Enabled {
                filament: id(v.filament_id)?,
                enabled: v.enabled,
                reason: optional_text(v.reason).unwrap_or_else(|| u("user")),
            },
            Text::from_utf8(label),
        ))
    }
    pub(super) fn sync(v: wire::SyncPhysicalFilaments) -> Result<Self, PreparationError> {
        let ids = match v.new_filament_ids {
            wire::OptionalIds::Absent(_) => None,
            wire::OptionalIds::Value(list) => Some(ids(list)?),
        };
        let mut slots = Vec::with_capacity(v.slots.len());
        for slot in v.slots {
            let ordinal = u(&(slot.tool_id + 1).to_string());
            if !hex_colour(&slot.color) {
                return Err(PreparationError::Domain(concat(&[
                    &u("Printer slot "),
                    &ordinal,
                    &u(" reported an unusable colour "),
                    &slot.color,
                ])));
            }
            if trim(&slot.material).is_empty() {
                return Err(PreparationError::Domain(concat(&[
                    &u("Printer slot "),
                    &ordinal,
                    &u(" reported no material"),
                ])));
            }
            slots.push(Slot::from_wire(slot)?);
        }
        Ok(Self::new(
            Op::Sync {
                slots,
                ids,
                consumed: 0,
                adopted: Vec::new(),
            },
            Text::from_utf8("Sync filaments from printer"),
        ))
    }
    /// `RecreateModelColorsCommand`.
    pub(super) fn recreate(v: wire::RecreateModelColors) -> Result<Self, PreparationError> {
        let (recreate, label) = Recreate::new(v)?;
        Ok(Self::new(Op::Recreate(Box::new(recreate)), label))
    }
    /// `RemapModelColorsCommand`: simultaneous, concrete-scoped model assignment remap
    /// with optional atomic `newMixedFilaments`, leaving `state.filaments.mixed` ingredients,
    /// `plate.wipe_tower`, `custom_gcode`, and `extension_data` untouched.
    pub(super) fn remap_model_colors(v: wire::RemapModelColors) -> Result<Self, PreparationError> {
        let refuse = |m: &str| Err(PreparationError::Domain(Text::from_utf8(m)));
        if let wire::ModelColorScope::Objects(ref object_ids) = v.scope {
            if object_ids.is_empty() {
                return refuse("Model color scope requires at least one object");
            }
            let mut seen = std::collections::BTreeSet::new();
            for raw in object_ids {
                let parsed = id::<crate::ids::kind::Object>(raw.clone())?;
                if !seen.insert(parsed) {
                    return refuse("Model color scope objects must be unique");
                }
            }
        } else if let wire::ModelColorScope::Plate(ref plate) = v.scope {
            let _ = id::<crate::ids::kind::Plate>(plate.plate_id.clone())?;
        }
        if v.mappings.is_empty() {
            return refuse("Model color remap requires at least one mapping");
        }
        let mut mappings = Vec::with_capacity(v.mappings.len());
        let mut seen_sources: std::collections::BTreeSet<Option<Vec<u16>>> =
            std::collections::BTreeSet::new();
        let mut destination_ids: std::collections::BTreeSet<Vec<u16>> =
            std::collections::BTreeSet::new();
        for entry in v.mappings {
            let source = match entry.source_filament_id {
                wire::OptionalId::Absent(_) => None,
                wire::OptionalId::Value(raw) => Some(id(raw)?),
            };
            let destination: FilamentId = id(entry.destination_filament_id)?;
            if source.as_ref() == Some(&destination) {
                return refuse("Model color remap cannot map a source to itself");
            }
            let key = source.as_ref().map(|s| s.as_utf16().to_vec());
            if !seen_sources.insert(key) {
                return refuse("Model color remap sources must be unique");
            }
            destination_ids.insert(destination.as_utf16().to_vec());
            mappings.push((source, destination));
        }
        let mut new_mixed = Vec::with_capacity(v.new_mixed_filaments.len());
        let mut seen_mixed: std::collections::BTreeSet<Vec<u16>> =
            std::collections::BTreeSet::new();
        for item in v.new_mixed_filaments {
            let mixed = super::mixed::mixed_filament(item)?;
            if !mixed.enabled {
                return refuse("Inline virtual filaments must be enabled");
            }
            let key = mixed.id.as_utf16().to_vec();
            if !seen_mixed.insert(key.clone()) {
                return refuse("Inline virtual filament IDs must be unique");
            }
            if !destination_ids.contains(&key) {
                return refuse("Every inline virtual filament must be referenced by a mapping");
            }
            new_mixed.push(mixed);
        }
        let label = if mappings.len() == 1 {
            Text::from_utf8("Change model color")
        } else {
            Text::from_utf8(&format!("Change {} model colors", mappings.len()))
        };
        Ok(Self::new(
            Op::RemapModelColors(Box::new(RemapModelColorsOp {
                scope: v.scope,
                mappings,
                new_mixed,
            })),
            label,
        ))
    }
    /// `RemovePhysicalFilamentCommand`: removes an extra physical filament slot
    /// while preserving surviving filament IDs and optionally remapping all uses
    /// (objects, volumes, layer ranges, painted facets, wipe tower, layer events,
    /// and mixed recipe components) atomically.
    pub(super) fn remove_physical(
        v: wire::RemovePhysicalFilament,
    ) -> Result<Self, PreparationError> {
        let filament_id: PhysicalFilamentId = id(v.filament_id)?;
        let replacement_filament_id = optional_filament(v.replacement_filament_id)?;
        if replacement_filament_id
            .as_ref()
            .is_some_and(|rep| rep.as_utf16() == filament_id.as_utf16())
        {
            return Err(PreparationError::Domain(Text::from_utf8(
                "Replacement filament must differ from the removed filament",
            )));
        }
        Ok(Self::new(
            Op::RemovePhysical {
                filament_id,
                replacement_filament_id,
                clear_support_references: v.clear_support_references,
            },
            Text::from_utf8("Remove filament"),
        ))
    }
    /// A mixed-filament recipe command (`mixedCommands.ts`).
    pub(super) fn mixed(op: super::mixed::MixedOp, add_label: Option<Text>) -> Self {
        let label = op
            .label()
            .or(add_label)
            .expect("an add carries its own label");
        Self::new(Op::Mixed(op), label)
    }
    pub(super) fn label(&self) -> Text {
        self.label.clone()
    }
    pub(super) fn reason(&self) -> &'static str {
        match &self.op {
            Op::Assign { reason, .. } => reason,
            Op::Remap { .. } => "remap-filaments",
            Op::Enabled { .. } => "set-filament-enabled",
            Op::Sync { .. } => "sync-physical-filaments-from-printer",
            Op::Mixed(op) => op.reason(),
            Op::Recreate(_) => "recreate-model-colors",
            Op::RemapModelColors(_) => "remap-model-colors",
            Op::RemovePhysical { .. } => "remove-physical-filament",
        }
    }
    fn class(&self) -> &'static str {
        match &self.op {
            Op::Assign { class, .. } => class,
            Op::Remap { .. } => "RemapFilamentsCommand",
            Op::Enabled { .. } => "SetFilamentEnabledCommand",
            Op::Sync { .. } => "SyncPhysicalFilamentsFromPrinterCommand",
            Op::Mixed(op) => op.class(),
            Op::Recreate(_) => "RecreateModelColorsCommand",
            Op::RemapModelColors(_) => "RemapModelColorsCommand",
            Op::RemovePhysical { .. } => "RemovePhysicalFilamentCommand",
        }
    }

    fn mutate<E>(&mut self, state: &mut ProjectState) -> Result<(), CommandError<E>> {
        match &mut self.op {
            Op::Assign { assignments, .. } => assign(state, assignments),
            Op::Remap {
                sources,
                destination,
            } => remap(state, sources, destination),
            Op::Enabled {
                filament,
                enabled,
                reason,
            } => set_enabled(state, filament, *enabled, reason),
            Op::Sync {
                slots,
                ids,
                consumed,
                adopted,
            } => sync(state, slots, ids.as_deref(), consumed, adopted),
            Op::Mixed(op) => op.mutate(state),
            Op::Recreate(recreate) => recreate.mutate(state),
            Op::RemapModelColors(op) => remap_model_colors(state, op),
            Op::RemovePhysical {
                filament_id,
                replacement_filament_id,
                clear_support_references,
            } => remove_physical(
                state,
                filament_id,
                replacement_filament_id.as_ref(),
                *clear_support_references,
            ),
        }
    }
    /// `buildNext`: mutate a copy and validate it like `assertValidProjectState`.
    fn build_next<P: TimestampPolicy>(
        &mut self,
        context: &mut CommandContext<'_, P>,
    ) -> Result<ValidatedProject, CommandError<P::Error>> {
        let mut state = context.snapshot().state().clone();
        self.mutate(&mut state)?;
        context.admit(state)
    }
    pub(super) fn is_noop<P: TimestampPolicy>(
        &mut self,
        context: &mut CommandContext<'_, P>,
    ) -> Result<bool, CommandError<P::Error>> {
        let current = context.snapshot();
        let next = self.build_next(context)?;
        let noop = next.state() == current.state();
        self.staged = if noop {
            None
        } else {
            Some((current.revision(), next))
        };
        Ok(noop)
    }
    pub(super) fn apply<P: TimestampPolicy>(
        &mut self,
        context: &mut CommandContext<'_, P>,
        reason: Text,
    ) -> Result<(), CommandError<P::Error>> {
        let current = context.snapshot();
        let next = match self.staged.take() {
            Some((rev, staged)) if rev == current.revision() => staged,
            _ => self.build_next(context)?,
        };
        self.previous = Some(current.project().clone());
        self.next = Some(next.clone());
        context.replace_validated(next, reason, PROJECT)
    }
    pub(super) fn revert<P: TimestampPolicy>(
        &self,
        context: &mut CommandContext<'_, P>,
        reason: Text,
    ) -> Result<(), CommandError<P::Error>> {
        let previous = self
            .previous
            .clone()
            .ok_or_else(|| unapplied(self.class()))?;
        context.replace_validated(previous, reason, PROJECT)
    }
    pub(super) fn estimate(&self) -> std::io::Result<u64> {
        let previous = match &self.previous {
            Some(p) => duplicate::canonical_length(p.state())?,
            None => 0,
        };
        let next = match &self.next {
            Some(n) => duplicate::canonical_length(n.state())?,
            None => 1,
        };
        Ok(previous + next)
    }
}

fn assign<E>(state: &mut ProjectState, assignments: &[Assignment]) -> Result<(), CommandError<E>> {
    let mut destinations: Vec<&FilamentId> = Vec::new();
    for filament in assignments.iter().filter_map(|a| a.filament.as_ref()) {
        if !destinations.contains(&filament) {
            destinations.push(filament);
        }
    }
    for filament in destinations {
        require_enabled(state, filament.as_utf16())?;
    }
    for assignment in assignments {
        let filament = assignment.filament.clone();
        match &assignment.target {
            Target::Object(object_id) => {
                let at = locate_object(state, object_id)
                    .ok_or_else(|| domain(&[&u("Unknown object "), object_id.as_utf16()]))?;
                update_object(state, at, |object| object.filament_id = filament);
            }
            Target::Volume(object_id, volume_id) => {
                let (p, o, v) = find_volume(state, volume_id)
                    .ok_or_else(|| domain(&[&u("Unknown volume "), volume_id.as_utf16()]))?;
                if &state.plates[p].objects[o].id != object_id {
                    return Err(domain(&[
                        &u("Volume "),
                        volume_id.as_utf16(),
                        &u(" is not owned by object "),
                        object_id.as_utf16(),
                    ]));
                }
                update_object(state, (p, o), |object| {
                    edit_volume(object, v, |volume| volume.filament_id = filament)
                });
            }
            Target::LayerRange(object_id, range_id) => {
                let (p, o, r) = find_range(state, range_id)
                    .ok_or_else(|| domain(&[&u("Unknown layer range "), range_id.as_utf16()]))?;
                if &state.plates[p].objects[o].id != object_id {
                    return Err(domain(&[
                        &u("Layer range "),
                        range_id.as_utf16(),
                        &u(" is not owned by object "),
                        object_id.as_utf16(),
                    ]));
                }
                update_object(state, (p, o), |object| {
                    edit_range(object, r, |range| range.filament_id = filament)
                });
            }
        }
    }
    Ok(())
}

fn remap<E>(
    state: &mut ProjectState,
    sources: &[FilamentId],
    destination: &FilamentId,
) -> Result<(), CommandError<E>> {
    require_enabled(state, destination.as_utf16())?;
    for source in sources {
        require(state, source.as_utf16())?;
    }
    let is_source = |id: &[u16]| sources.iter().any(|s| s.as_utf16() == id);
    let destination_is_physical = state
        .filaments
        .physical
        .iter()
        .any(|f| f.id.as_utf16() == destination.as_utf16());
    let remaps_recipe_component = state.filaments.mixed.iter().any(|f| {
        f.components
            .iter()
            .any(|c| is_source(c.filament_id.as_utf16()))
    });
    if !destination_is_physical && remaps_recipe_component {
        return Err(CommandError::domain(
            "Mixed-filament recipe components can only be remapped to a physical filament in Snapmaker v2.3.5",
        ));
    }
    let mut collapsed_mixed: Vec<MixedFilamentId> = Vec::new();
    let mut mixed = state.filaments.mixed.to_vec();
    for filament in mixed.iter_mut() {
        if filament
            .components
            .iter()
            .any(|c| is_source(c.filament_id.as_utf16()))
            && !remap_components(Arc::make_mut(filament), &is_source, destination)?
        {
            collapsed_mixed.push(filament.id.clone());
        }
    }
    let is_remapped = |id: &[u16]| {
        is_source(id)
            || collapsed_mixed
                .iter()
                .any(|mixed_id| mixed_id.as_utf16() == id)
    };
    let replace = |id: &Option<FilamentId>| match id {
        Some(id) if is_remapped(id.as_utf16()) => Some(destination.clone()),
        other => other.clone(),
    };
    let mut plates = state.plates.to_vec();
    for plate in plates.iter_mut() {
        let plate = Arc::make_mut(plate);
        if let Some(tower) = &mut plate.wipe_tower
            && tower.filament_id.is_some()
        {
            let next = replace(&tower.filament_id);
            Arc::make_mut(tower).filament_id = next;
        }
        let mut objects = plate.objects.to_vec();
        for object in objects.iter_mut() {
            let object = Arc::make_mut(object);
            object.filament_id = replace(&object.filament_id);
            let mut volumes = object.volumes.to_vec();
            for volume in volumes.iter_mut() {
                let volume = Arc::make_mut(volume);
                volume.filament_id = replace(&volume.filament_id);
                remap_paint(volume, &mut |id| {
                    is_remapped(id).then(|| destination.as_utf16().to_vec())
                })?;
            }
            object.volumes = volumes.into();
            let mut ranges = object.layer_ranges.to_vec();
            for range in ranges.iter_mut() {
                let next = replace(&range.filament_id);
                if next != range.filament_id {
                    Arc::make_mut(range).filament_id = next;
                }
            }
            object.layer_ranges = ranges.into();
        }
        plate.objects = objects.into();
    }
    state.plates = plates.into();
    let mut filaments = state.filaments.clone();
    filaments.mixed = mixed.into();
    state.filaments = filaments;
    Ok(())
}

fn filament_slot_and_color(
    state: &ProjectState,
    extra_mixed: &[MixedFilament],
    fid: &[u16],
) -> Option<(usize, Text)> {
    if let Some((index, physical)) = state
        .filaments
        .physical
        .iter()
        .enumerate()
        .find(|(_, f)| f.id.as_utf16() == fid)
    {
        return Some((index + 1, physical.color.clone()));
    }
    let mut slot = state.filaments.physical.len();
    for mixed in state.filaments.mixed.iter().filter(|m| m.enabled) {
        slot += 1;
        if mixed.id.as_utf16() == fid {
            return Some((slot, mixed.display_color.clone()));
        }
    }
    for mixed in extra_mixed.iter().filter(|m| m.enabled) {
        slot += 1;
        if mixed.id.as_utf16() == fid {
            return Some((slot, mixed.display_color.clone()));
        }
    }
    None
}

fn remap_model_colors<E>(
    state: &mut ProjectState,
    op: &RemapModelColorsOp,
) -> Result<(), CommandError<E>> {
    use crate::filaments::compatibility::{self, Decision};
    use crate::filaments::usage::{
        PINNED_MAXIMUM_FILAMENT_NUMBER, layer_event_filament_id, object_inherits_unassigned,
        paint_color_has_match, remappable_layer_event_plates, resolve_scope_targets,
    };

    let (targets, intersecting_plates) = resolve_scope_targets(state, &op.scope)
        .map_err(|err| CommandError::Domain(Text::new(err.message_utf16())))?;
    let remappable_plates =
        remappable_layer_event_plates(state, &op.scope, &targets, &intersecting_plates);
    let remappable_plate_ids: std::collections::BTreeSet<&[u16]> = remappable_plates
        .iter()
        .map(|&p| state.plates[p].id.as_utf16())
        .collect();

    // Explicit sources must exist in state.filaments (disabled/tombstoned allowed).
    for (source, _) in &op.mappings {
        if let Some(src) = source {
            require(state, src.as_utf16())?;
        }
    }

    // Validate inline virtual filaments before evaluating isNoop so invalid mixes
    // never silently succeed as no-ops.
    if !op.new_mixed.is_empty() {
        if state.printer.tool_count.get() < 2.0 {
            return Err(CommandError::domain(
                "Virtual mixed filaments require a multi-head printer",
            ));
        }
        let active_count = state.filaments.physical.len()
            + state.filaments.mixed.iter().filter(|f| f.enabled).count();
        if active_count + op.new_mixed.len() > PINNED_MAXIMUM_FILAMENT_NUMBER {
            return Err(CommandError::domain(
                "Adding inline virtual filaments would exceed the 64-filament engine limit",
            ));
        }
        for mixed in &op.new_mixed {
            let exists_physical = state
                .filaments
                .physical
                .iter()
                .any(|f| f.id.as_utf16() == mixed.id.as_utf16());
            let exists_mixed = state
                .filaments
                .mixed
                .iter()
                .any(|f| f.id.as_utf16() == mixed.id.as_utf16());
            if exists_physical || exists_mixed {
                return Err(domain(&[
                    &u("Filament "),
                    mixed.id.as_utf16(),
                    &u(" already exists"),
                ]));
            }
            let component_ids: Vec<PhysicalFilamentId> = mixed
                .components
                .iter()
                .map(|c| c.filament_id.clone())
                .collect();
            if let Decision::Refused { reason, .. } =
                compatibility::inspect(&state.filaments.physical, &component_ids)
            {
                return Err(CommandError::Domain(reason));
            }
        }
    }

    let new_mixed_ids: std::collections::BTreeSet<&[u16]> =
        op.new_mixed.iter().map(|m| m.id.as_utf16()).collect();
    for (_, destination) in &op.mappings {
        if !new_mixed_ids.contains(destination.as_utf16()) {
            require_enabled(state, destination.as_utf16())?;
        }
    }

    let mut by_id: HashMap<&[u16], &FilamentId> = HashMap::new();
    let mut unassigned_target: Option<&FilamentId> = None;
    for (source, destination) in &op.mappings {
        match source {
            Some(src) => {
                by_id.insert(src.as_utf16(), destination);
            }
            None => {
                unassigned_target = Some(destination);
            }
        }
    }

    let mut plates = state.plates.to_vec();
    let mut changed = false;
    for (p, o) in targets {
        let plate_ref = &plates[p];
        let object_ref = &plate_ref.objects[o];

        let obj_changes = match &object_ref.filament_id {
            Some(fid) => by_id.contains_key(fid.as_utf16()),
            None => unassigned_target.is_some() && object_inherits_unassigned(object_ref),
        };
        let ranges_change = object_ref.layer_ranges.iter().any(|r| {
            r.filament_id
                .as_ref()
                .is_some_and(|fid| by_id.contains_key(fid.as_utf16()))
        });
        let volumes_change = object_ref.volumes.iter().any(|v| {
            let explicit_match =
                matches!(v.role, VolumeRole::Model | VolumeRole::ParameterModifier)
                    && v.filament_id
                        .as_ref()
                        .is_some_and(|fid| by_id.contains_key(fid.as_utf16()));
            let paint_match = v.role == VolumeRole::Model
                && paint_color_has_match(v, &|id| by_id.contains_key(id));
            explicit_match || paint_match
        });
        if !obj_changes && !ranges_change && !volumes_change {
            continue;
        }

        changed = true;
        let plate = Arc::make_mut(&mut plates[p]);
        let mut objects = plate.objects.to_vec();
        let object = Arc::make_mut(&mut objects[o]);

        if obj_changes {
            object.filament_id = match &object.filament_id {
                Some(fid) => by_id.get(fid.as_utf16()).map(|&d| d.clone()),
                None => unassigned_target.cloned(),
            };
        }

        if ranges_change {
            let mut ranges = object.layer_ranges.to_vec();
            for range in ranges.iter_mut() {
                if let Some(fid) = &range.filament_id
                    && let Some(&dst) = by_id.get(fid.as_utf16())
                {
                    Arc::make_mut(range).filament_id = Some(dst.clone());
                }
            }
            object.layer_ranges = ranges.into();
        }

        if volumes_change {
            let mut volumes = object.volumes.to_vec();
            for volume_arc in volumes.iter_mut() {
                let explicit_dst = if matches!(
                    volume_arc.role,
                    VolumeRole::Model | VolumeRole::ParameterModifier
                ) {
                    volume_arc
                        .filament_id
                        .as_ref()
                        .and_then(|fid| by_id.get(fid.as_utf16()).copied())
                        .cloned()
                } else {
                    None
                };
                let needs_paint = volume_arc.role == VolumeRole::Model
                    && paint_color_has_match(volume_arc, &|id| by_id.contains_key(id));
                if explicit_dst.is_none() && !needs_paint {
                    continue;
                }
                let volume = Arc::make_mut(volume_arc);
                if let Some(dst) = explicit_dst {
                    volume.filament_id = Some(dst);
                }
                if needs_paint {
                    remap_paint(volume, &mut |id| {
                        by_id.get(id).map(|d| d.as_utf16().to_vec())
                    })?;
                }
            }
            object.volumes = volumes.into();
        }

        plate.objects = objects.into();
    }

    // Remap in-scope plate-level tool-change / color-change layer events.
    let mut custom_gcode_updated: Option<Vec<Arc<CustomGcode>>> = None;
    for (idx, entry_arc) in state.custom_gcode.iter().enumerate() {
        if entry_arc.scope != GcodeScope::Plate {
            continue;
        }
        let Some(plate_id) = &entry_arc.plate_id else {
            continue;
        };
        if !remappable_plate_ids.contains(plate_id.as_utf16()) {
            continue;
        }
        let Some(event) = &entry_arc.layer_event else {
            continue;
        };
        let Some(src_fid) = layer_event_filament_id(state, event) else {
            continue;
        };
        let Some(&dst) = by_id.get(src_fid) else {
            continue;
        };
        changed = true;
        let list = custom_gcode_updated.get_or_insert_with(|| state.custom_gcode.to_vec());
        let entry = Arc::make_mut(&mut list[idx]);
        if let Some(ev_arc) = &mut entry.layer_event {
            let ev = Arc::make_mut(ev_arc);
            ev.filament_id = Some(dst.clone());
            if let Some((slot, color)) =
                filament_slot_and_color(state, &op.new_mixed, dst.as_utf16())
            {
                ev.tool_index = Some(number(slot as f64)?);
                ev.color = Some(color);
            }
        }
    }

    // Zero-orphan no-op rule: only insert newMixedFilaments when at least one
    // in-scope assignment actually changed.
    if changed {
        state.plates = plates.into();
        if let Some(list) = custom_gcode_updated {
            state.custom_gcode = list.into();
        }
        if !op.new_mixed.is_empty() {
            let mut filaments = state.filaments.clone();
            let mut mixed = filaments.mixed.to_vec();
            mixed.extend(op.new_mixed.iter().cloned().map(Arc::new));
            filaments.mixed = mixed.into();
            state.filaments = filaments;
        }
    }
    Ok(())
}

fn trim_config_slot(config: &ConfigMap, removed_index: usize, old_len: usize) -> ConfigMap {
    let Value::Object(map) = config.value() else {
        return config.clone();
    };
    let mut updated = map.clone();
    let mut changed = false;
    for key_str in ["filament_colour", "extruder_colour", "filament_type"] {
        let key = u(key_str);
        match updated.get(&key) {
            Some(Value::Array(items)) if items.len() == old_len => {
                let mut next = items.clone();
                next.remove(removed_index);
                updated.insert(key, Value::Array(next));
                changed = true;
            }
            Some(Value::String(units)) => {
                let sep = u16::from(b';');
                let parts: Vec<&[u16]> = units.split(|&c| c == sep).collect();
                if parts.len() == old_len {
                    let mut joined: Vec<u16> = Vec::with_capacity(units.len());
                    for (i, part) in parts.into_iter().enumerate() {
                        if i == removed_index {
                            continue;
                        }
                        if !joined.is_empty() {
                            joined.push(sep);
                        }
                        joined.extend_from_slice(part);
                    }
                    updated.insert(key, Value::String(joined));
                    changed = true;
                }
            }
            _ => {}
        }
    }
    if changed {
        ConfigMap::from_value(Value::Object(updated)).expect("config map stays an object")
    } else {
        config.clone()
    }
}

fn parse_support_slot_val(v: Option<&Value>) -> Option<usize> {
    match v {
        Some(Value::Number(n)) if n.is_finite() && *n >= 1.0 && n.fract() == 0.0 && *n <= 64.0 => {
            Some(*n as usize)
        }
        Some(Value::String(s)) => {
            let trimmed = trim(s);
            let text = String::from_utf16_lossy(trimmed);
            let parsed = text.parse::<usize>().ok()?;
            (parsed >= 1).then_some(parsed)
        }
        _ => None,
    }
}

fn config_has_support_slot(config: &ConfigMap, target_slot: usize) -> bool {
    let Value::Object(map) = config.value() else {
        return false;
    };
    ["support_filament", "support_interface_filament"]
        .into_iter()
        .any(|key| parse_support_slot_val(map.get(&u(key))) == Some(target_slot))
}

fn has_support_slot_reference(state: &ProjectState, target_slot: usize) -> bool {
    if config_has_support_slot(&state.config, target_slot)
        || state
            .settings_overrides
            .as_ref()
            .is_some_and(|c| config_has_support_slot(c, target_slot))
        || state
            .settings_base_config
            .as_ref()
            .is_some_and(|c| config_has_support_slot(c, target_slot))
    {
        return true;
    }
    state.plates.iter().any(|plate| {
        if config_has_support_slot(&plate.config, target_slot) {
            return true;
        }
        plate.objects.iter().any(|object| {
            config_has_support_slot(&object.config, target_slot)
                || object
                    .volumes
                    .iter()
                    .any(|v| config_has_support_slot(&v.config, target_slot))
                || object
                    .layer_ranges
                    .iter()
                    .any(|r| config_has_support_slot(&r.config, target_slot))
        })
    })
}

fn rewrite_support_slot_config(
    config: &ConfigMap,
    removed_slot: usize,
    old_len: usize,
    replacement_slot: usize,
) -> Option<ConfigMap> {
    let Value::Object(map) = config.value() else {
        return None;
    };
    let mut updated = map.clone();
    let mut changed = false;
    for key_str in ["support_filament", "support_interface_filament"] {
        let key = u(key_str);
        let Some(current) = parse_support_slot_val(updated.get(&key)) else {
            continue;
        };
        if current == removed_slot {
            updated.insert(key, Value::String(u(&replacement_slot.to_string())));
            changed = true;
        } else if current > removed_slot && current <= old_len {
            updated.insert(key, Value::String(u(&(current - 1).to_string())));
            changed = true;
        }
    }
    changed.then(|| ConfigMap::from_value(Value::Object(updated)).expect("config map stays object"))
}

fn remap_support_slot_references(
    state: &mut ProjectState,
    removed_slot: usize,
    old_len: usize,
    replacement_slot: usize,
) {
    if let Some(next) =
        rewrite_support_slot_config(&state.config, removed_slot, old_len, replacement_slot)
    {
        state.config = next;
    }
    if let Some(ov) = &state.settings_overrides
        && let Some(next) = rewrite_support_slot_config(ov, removed_slot, old_len, replacement_slot)
    {
        state.settings_overrides = Some(next);
    }
    if let Some(base) = &state.settings_base_config
        && let Some(next) =
            rewrite_support_slot_config(base, removed_slot, old_len, replacement_slot)
    {
        state.settings_base_config = Some(next);
    }
    let mut plates = state.plates.to_vec();
    let mut plates_changed = false;
    for plate_arc in plates.iter_mut() {
        let plate_cfg =
            rewrite_support_slot_config(&plate_arc.config, removed_slot, old_len, replacement_slot);
        let mut objects_changed = false;
        let mut objects = plate_arc.objects.to_vec();
        for obj_arc in objects.iter_mut() {
            let obj_cfg = rewrite_support_slot_config(
                &obj_arc.config,
                removed_slot,
                old_len,
                replacement_slot,
            );
            let mut vols_changed = false;
            let mut volumes = obj_arc.volumes.to_vec();
            for v_arc in volumes.iter_mut() {
                if let Some(v_cfg) = rewrite_support_slot_config(
                    &v_arc.config,
                    removed_slot,
                    old_len,
                    replacement_slot,
                ) {
                    Arc::make_mut(v_arc).config = v_cfg;
                    vols_changed = true;
                }
            }
            let mut ranges_changed = false;
            let mut ranges = obj_arc.layer_ranges.to_vec();
            for r_arc in ranges.iter_mut() {
                if let Some(r_cfg) = rewrite_support_slot_config(
                    &r_arc.config,
                    removed_slot,
                    old_len,
                    replacement_slot,
                ) {
                    Arc::make_mut(r_arc).config = r_cfg;
                    ranges_changed = true;
                }
            }
            if obj_cfg.is_some() || vols_changed || ranges_changed {
                let obj = Arc::make_mut(obj_arc);
                if let Some(c) = obj_cfg {
                    obj.config = c;
                }
                if vols_changed {
                    obj.volumes = volumes.into();
                }
                if ranges_changed {
                    obj.layer_ranges = ranges.into();
                }
                objects_changed = true;
            }
        }
        if plate_cfg.is_some() || objects_changed {
            let plate = Arc::make_mut(plate_arc);
            if let Some(c) = plate_cfg {
                plate.config = c;
            }
            if objects_changed {
                plate.objects = objects.into();
            }
            plates_changed = true;
        }
    }
    if plates_changed {
        state.plates = plates.into();
    }
}

fn remove_physical<E>(
    state: &mut ProjectState,
    filament_id: &PhysicalFilamentId,
    replacement: Option<&FilamentId>,
    clear_support_references: bool,
) -> Result<(), CommandError<E>> {
    use crate::filaments::usage::{layer_event_filament_id, paint_color_has_match};

    let target_u16 = filament_id.as_utf16();
    let Some(removed_index) = state
        .filaments
        .physical
        .iter()
        .position(|f| f.id.as_utf16() == target_u16)
    else {
        return Err(domain(&[&u("Unknown filament "), target_u16]));
    };
    let removed_slot = state.filaments.physical[removed_index]
        .tool_id
        .get()
        .trunc() as usize
        + 1;
    let old_len = state.filaments.physical.len();
    if old_len <= 1 {
        return Err(CommandError::domain(
            "At least one physical filament is required",
        ));
    }
    if let Some(rep) = replacement {
        if rep.as_utf16() == target_u16 {
            return Err(CommandError::domain(
                "Replacement filament must differ from the removed filament",
            ));
        }
        require_enabled(state, rep.as_utf16())?;
    }

    // Capture resolved layer-event filament IDs against the pre-removal slot table.
    let event_sources: Vec<(usize, Option<Vec<u16>>)> = state
        .custom_gcode
        .iter()
        .enumerate()
        .filter_map(|(idx, entry)| {
            let ev = entry.layer_event.as_ref()?;
            if !matches!(
                ev.kind,
                LayerEventType::ToolChange | LayerEventType::ColorChange
            ) {
                return None;
            }
            Some((idx, layer_event_filament_id(state, ev).map(|s| s.to_vec())))
        })
        .collect();

    let used_by_mixed = state.filaments.mixed.iter().any(|m| {
        m.components
            .iter()
            .any(|c| c.filament_id.as_utf16() == target_u16)
    });
    let used_by_events = event_sources
        .iter()
        .any(|(_, src)| src.as_deref() == Some(target_u16));
    let used_by_plates = state.plates.iter().any(|plate| {
        if plate
            .wipe_tower
            .as_ref()
            .and_then(|wt| wt.filament_id.as_ref())
            .is_some_and(|id| id.as_utf16() == target_u16)
        {
            return true;
        }
        plate.objects.iter().any(|object| {
            if object
                .filament_id
                .as_ref()
                .is_some_and(|id| id.as_utf16() == target_u16)
            {
                return true;
            }
            if object.layer_ranges.iter().any(|r| {
                r.filament_id
                    .as_ref()
                    .is_some_and(|id| id.as_utf16() == target_u16)
            }) {
                return true;
            }
            object.volumes.iter().any(|v| {
                v.filament_id
                    .as_ref()
                    .is_some_and(|id| id.as_utf16() == target_u16)
                    || paint_color_has_match(v, &|id| id == target_u16)
            })
        })
    });

    let used_by_supports = has_support_slot_reference(state, removed_slot);
    if used_by_supports && !clear_support_references && replacement.is_none() {
        return Err(CommandError::domain(
            "Filament is still used by support settings; choose a replacement filament or clear support references first",
        ));
    }

    let mut collapsed_mixed: Vec<MixedFilamentId> = Vec::new();
    if used_by_mixed || used_by_events || used_by_plates {
        let Some(rep) = replacement else {
            return Err(CommandError::domain(if used_by_mixed {
                "Cannot remove filament: referenced by a virtual mixed filament"
            } else {
                "Filament is still used in the project; choose a replacement filament first"
            }));
        };
        let rep_is_physical = state
            .filaments
            .physical
            .iter()
            .any(|f| f.id.as_utf16() == rep.as_utf16());
        if used_by_mixed && !rep_is_physical {
            return Err(CommandError::domain(
                "Mixed-filament recipe components can only be remapped to a physical filament in Snapmaker v2.3.5",
            ));
        }

        let is_source = |id: &[u16]| id == target_u16;
        let mut mixed = state.filaments.mixed.to_vec();
        for filament in mixed.iter_mut() {
            if filament
                .components
                .iter()
                .any(|c| c.filament_id.as_utf16() == target_u16)
                && !remap_components(Arc::make_mut(filament), &is_source, rep)?
            {
                collapsed_mixed.push(filament.id.clone());
            }
        }
        if !collapsed_mixed.is_empty() {
            mixed.retain(|m| {
                !collapsed_mixed
                    .iter()
                    .any(|cid| cid.as_utf16() == m.id.as_utf16())
            });
        }
        let is_remapped = |id: &[u16]| {
            id == target_u16
                || collapsed_mixed
                    .iter()
                    .any(|mixed_id| mixed_id.as_utf16() == id)
        };
        let first_surviving_physical = state
            .filaments
            .physical
            .iter()
            .find(|f| f.id.as_utf16() != target_u16)
            .expect("at least one physical filament survives")
            .id
            .clone();
        let replace = |id: &Option<FilamentId>| match id {
            Some(id) if is_remapped(id.as_utf16()) => Some(rep.clone()),
            other => other.clone(),
        };

        let mut plates = state.plates.to_vec();
        for plate in plates.iter_mut() {
            let plate = Arc::make_mut(plate);
            if let Some(tower) = &mut plate.wipe_tower
                && tower
                    .filament_id
                    .as_ref()
                    .is_some_and(|id| is_remapped(id.as_utf16()))
            {
                Arc::make_mut(tower).filament_id = Some(if rep_is_physical {
                    rep.clone()
                } else {
                    FilamentId::try_from_utf16(first_surviving_physical.as_utf16().to_vec())
                        .expect("physical id is a valid filament id")
                });
            }
            let mut objects = plate.objects.to_vec();
            for object in objects.iter_mut() {
                let object = Arc::make_mut(object);
                object.filament_id = replace(&object.filament_id);
                let mut volumes = object.volumes.to_vec();
                for volume in volumes.iter_mut() {
                    let volume = Arc::make_mut(volume);
                    volume.filament_id = replace(&volume.filament_id);
                    remap_paint(volume, &mut |id| {
                        is_remapped(id).then(|| rep.as_utf16().to_vec())
                    })?;
                }
                object.volumes = volumes.into();
                let mut ranges = object.layer_ranges.to_vec();
                for range in ranges.iter_mut() {
                    let next = replace(&range.filament_id);
                    if next != range.filament_id {
                        Arc::make_mut(range).filament_id = next;
                    }
                }
                object.layer_ranges = ranges.into();
            }
            plate.objects = objects.into();
        }
        state.plates = plates.into();
        let mut filaments = state.filaments.clone();
        filaments.mixed = mixed.into();
        state.filaments = filaments;
    }

    // Remove the physical filament and re-index surviving toolIds 0..N-2 while keeping IDs intact.
    let mut physical = state.filaments.physical.to_vec();
    physical.remove(removed_index);
    for (new_idx, fil_arc) in physical.iter_mut().enumerate() {
        if fil_arc.tool_id.get() != new_idx as f64 {
            Arc::make_mut(fil_arc).tool_id = number(new_idx as f64)?;
        }
    }
    let new_len = physical.len();
    let mut filaments = state.filaments.clone();
    filaments.physical = physical.into();
    state.filaments = filaments;

    // Update layer events: remapped events point to replacement; surviving events after
    // `removed_index` keep their filament by updating their 1-based toolIndex.
    if !event_sources.is_empty() {
        let mut custom_gcode_updated: Option<Vec<Arc<CustomGcode>>> = None;
        for (idx, old_src) in event_sources {
            let Some(old_fid) = old_src else {
                continue;
            };
            let was_removed = old_fid.as_slice() == target_u16
                || collapsed_mixed
                    .iter()
                    .any(|cid| cid.as_utf16() == old_fid.as_slice());
            let target_fid_u16: &[u16] = if was_removed {
                match replacement {
                    Some(rep) => rep.as_utf16(),
                    None => continue,
                }
            } else {
                old_fid.as_slice()
            };
            let Some((new_slot, new_color)) = filament_slot_and_color(state, &[], target_fid_u16)
            else {
                continue;
            };
            let current_ev = state.custom_gcode[idx].layer_event.as_ref().unwrap();
            let slot_changed = current_ev
                .tool_index
                .is_none_or(|ti| (ti.get() - new_slot as f64).abs() >= 1e-9);
            if was_removed || slot_changed {
                let list = custom_gcode_updated.get_or_insert_with(|| state.custom_gcode.to_vec());
                let entry = Arc::make_mut(&mut list[idx]);
                if let Some(ev_arc) = &mut entry.layer_event {
                    let ev = Arc::make_mut(ev_arc);
                    ev.tool_index = Some(number(new_slot as f64)?);
                    if was_removed && let Some(rep) = replacement {
                        ev.filament_id = Some(rep.clone());
                        ev.color = Some(new_color);
                    }
                }
            }
        }
        if let Some(list) = custom_gcode_updated {
            state.custom_gcode = list.into();
        }
    }

    if state.printer.tool_count.get() > new_len as f64 {
        let mut printer = state.printer.clone();
        printer.tool_count = number(new_len.max(1) as f64)?;
        state.printer = printer;
    }
    let replacement_physical_slot = if !clear_support_references && let Some(rep) = replacement {
        state
            .filaments
            .physical
            .iter()
            .find(|f| f.id.as_utf16() == rep.as_utf16())
            .map(|f| f.tool_id.get().trunc() as usize + 1)
            .unwrap_or(0)
    } else {
        0
    };
    remap_support_slot_references(state, removed_slot, old_len, replacement_physical_slot);
    state.config = trim_config_slot(&state.config, removed_index, old_len);
    if let Some(base) = &state.settings_base_config {
        state.settings_base_config = Some(trim_config_slot(base, removed_index, old_len));
    }
    Ok(())
}

/// `remapFacetChannelValues` on the colour channel: both halves together, so a
/// split that becomes uniform moves into the whole-facet assignments.
/// Operates directly on compact `Assignments<Text>` and `RefinementChannel`
/// without allocating `Value` or `BTreeMap` trees.
fn remap_paint<E>(
    volume: &mut ProjectVolume,
    map: &mut dyn FnMut(&[u16]) -> Option<Vec<u16>>,
) -> Result<(), CommandError<E>> {
    let annotations = Arc::make_mut(&mut volume.annotations);
    let color_key = u("color");
    let encoding = annotations.refinement.as_ref().and_then(|r| r.get("color"));
    let triangle_count = match encoding {
        Some(RefinementChannel::Compact(enc)) => enc.triangle_count().number(),
        Some(RefinementChannel::Raw(raw)) => match raw.as_ref() {
            Value::Object(e) => match e.get(&u("triangleCount")) {
                Some(Value::Number(n)) => *n,
                _ => volume.source.triangle_count.get(),
            },
            _ => volume.source.triangle_count.get(),
        },
        None => volume.source.triangle_count.get(),
    };
    let options = ValidationOptions::new(triangle_count, "");
    let invalid = || CommandError::domain("Facet paint cannot be remapped");
    let remapped = crate::facets::remap_color_channel(&annotations.color, encoding, &options, map)
        .map_err(|_| invalid())?;
    annotations.color = remapped.assignments;
    match remapped.encoding {
        crate::facets::CompactEncodingUpdate::Unchanged => {}
        crate::facets::CompactEncodingUpdate::Cleared => {
            if let Some(existing) = &annotations.refinement {
                let mut next_fields = BTreeMap::new();
                for (k, v) in existing.channels() {
                    if k != &color_key {
                        next_fields.insert(k.clone(), v.clone());
                    }
                }
                annotations.refinement = if next_fields.is_empty() {
                    None
                } else {
                    Some(RefinementMap::from_channels(next_fields))
                };
            }
        }
        crate::facets::CompactEncodingUpdate::Replaced(new_encoding) => {
            let mut next_fields = BTreeMap::new();
            if let Some(existing) = &annotations.refinement {
                for (k, v) in existing.channels() {
                    if k != &color_key {
                        next_fields.insert(k.clone(), v.clone());
                    }
                }
            }
            next_fields.insert(color_key, new_encoding);
            annotations.refinement = Some(RefinementMap::from_channels(next_fields));
        }
    }
    Ok(())
}

/// `remapMixedComponents`: colliding components merge, in first-seen order,
/// summing weights (and gradient endpoint weights). Full-Spectrum recipe fields
/// are rewritten in lockstep. Returns `Ok(false)` without mutating the recipe
/// when remapping would collapse it to fewer than two distinct components; the
/// caller then redirects any assignments of that recipe directly to `destination`.
fn remap_components<E>(
    filament: &mut MixedFilament,
    is_source: &impl Fn(&[u16]) -> bool,
    destination: &FilamentId,
) -> Result<bool, CommandError<E>> {
    let gradient = match &filament.distribution {
        MixedDistribution::Gradient(g) => Some(g.clone()),
        _ => None,
    };
    let mut groups: Vec<(Vec<u16>, f64, f64, f64)> = Vec::new();
    for (index, component) in filament.components.iter().enumerate() {
        let id: Vec<u16> = if is_source(component.filament_id.as_utf16()) {
            destination.as_utf16().to_vec()
        } else {
            component.filament_id.as_utf16().to_vec()
        };
        let weight_at = |weights: &List<Number>| weights.get(index).map_or(0.0, |w| w.get());
        let start = gradient
            .as_ref()
            .map_or(0.0, |g| weight_at(&g.start_weights));
        let end = gradient.as_ref().map_or(0.0, |g| weight_at(&g.end_weights));
        match groups.iter_mut().find(|g| g.0 == id) {
            Some(group) => {
                group.1 += component.weight.get();
                group.2 += start;
                group.3 += end;
            }
            None => groups.push((id, component.weight.get(), start, end)),
        }
    }
    if groups.len() < 2 {
        return Ok(false);
    }
    filament.components = groups
        .iter()
        .map(|(id, weight, _, _)| {
            Ok(MixedComponent {
                filament_id: EntityId::try_from_utf16(id.clone())
                    .map_err(|_| non_serializable())?,
                weight: number(*weight)?,
                extra: ExtraFields::default(),
            })
        })
        .collect::<Result<Vec<_>, CommandError<E>>>()?
        .into();
    if let Some(mut gradient) = gradient {
        gradient.start_weights = groups
            .iter()
            .map(|g| number(g.2))
            .collect::<Result<Vec<_>, _>>()?
            .into();
        gradient.end_weights = groups
            .iter()
            .map(|g| number(g.3))
            .collect::<Result<Vec<_>, _>>()?
            .into();
        filament.distribution = MixedDistribution::Gradient(gradient);
    }
    if let Some(full_spectrum) = filament.full_spectrum.as_mut() {
        let fs = Arc::make_mut(full_spectrum);
        let dest_phys: PhysicalFilamentId =
            EntityId::try_from_utf16(destination.as_utf16().to_vec())
                .map_err(|_| non_serializable())?;
        let remap_phys = |id: &PhysicalFilamentId| {
            if is_source(id.as_utf16()) {
                dest_phys.clone()
            } else {
                id.clone()
            }
        };
        let mut comp_a = remap_phys(&fs.component_a_id);
        let mut comp_b = remap_phys(&fs.component_b_id);
        if comp_a == comp_b {
            comp_a = filament.components[0].filament_id.clone();
            comp_b = filament.components[1].filament_id.clone();
        }
        fs.component_a_id = comp_a;
        fs.component_b_id = comp_b;
        fs.manual_pattern_groups = fs
            .manual_pattern_groups
            .iter()
            .map(|group| group.iter().map(&remap_phys).collect::<Vec<_>>().into())
            .collect::<Vec<List<PhysicalFilamentId>>>()
            .into();
        if !fs.gradient_component_ids.is_empty() {
            let has_weights = !fs.gradient_component_weights.is_empty();
            let mut grad_groups: Vec<(PhysicalFilamentId, f64)> = Vec::new();
            for (index, id) in fs.gradient_component_ids.iter().enumerate() {
                let mapped = remap_phys(id);
                let weight = fs
                    .gradient_component_weights
                    .get(index)
                    .map_or(0.0, |w| w.get());
                match grad_groups.iter_mut().find(|g| g.0 == mapped) {
                    Some(existing) => existing.1 += weight,
                    None => grad_groups.push((mapped, weight)),
                }
            }
            fs.gradient_component_ids = grad_groups
                .iter()
                .map(|(id, _)| id.clone())
                .collect::<Vec<_>>()
                .into();
            if has_weights {
                fs.gradient_component_weights = grad_groups
                    .iter()
                    .map(|(_, weight)| number(*weight))
                    .collect::<Result<Vec<_>, _>>()?
                    .into();
            }
        }
    }
    Ok(true)
}

const LIFECYCLE: &str = "orcaxrFilamentLifecycle";

/// `SetFilamentEnabledCommand`: a reversible tombstone that keeps references.
fn set_enabled<E>(
    state: &mut ProjectState,
    id: &FilamentId,
    enabled: bool,
    reason: &[u16],
) -> Result<(), CommandError<E>> {
    let (found, _) = require(state, id.as_utf16())?;
    let edit = |enabled_slot: &mut bool,
                extension: &mut Option<JsonObject>|
     -> Result<(), CommandError<E>> {
        *enabled_slot = enabled;
        if enabled {
            let mut map = fields(extension);
            if map.remove(&u(LIFECYCLE)).is_some() {
                *extension = if map.is_empty() {
                    None
                } else {
                    Some(json_object(map)?)
                };
            }
        } else {
            let mut map = fields(extension);
            let lifecycle = BTreeMap::from([
                (u("state"), Value::String(u("disabled"))),
                (u("reason"), Value::String(reason.to_vec())),
                (
                    u("semantics"),
                    Value::String(u("tombstone-preserve-references")),
                ),
            ]);
            map.insert(u(LIFECYCLE), Value::Object(lifecycle));
            *extension = Some(json_object(map)?);
        }
        Ok(())
    };
    let mut filaments = state.filaments.clone();
    match found {
        Found::Physical(i) => {
            let mut list = filaments.physical.to_vec();
            let filament = Arc::make_mut(&mut list[i]);
            edit(&mut filament.enabled, &mut filament.extension_data)?;
            filaments.physical = list.into();
        }
        Found::Mixed(i) => {
            let mut list = filaments.mixed.to_vec();
            let filament = Arc::make_mut(&mut list[i]);
            edit(&mut filament.enabled, &mut filament.extension_data)?;
            filaments.mixed = list.into();
        }
    }
    state.filaments = filaments;
    Ok(())
}

/// `printerFilamentSlotName`: only when the machine adds a vendor or grade.
fn slot_name(slot: &Slot) -> Option<Vec<u16>> {
    let vendor = slot.vendor.as_deref().map(trim);
    let sub_type = slot.sub_type.as_deref().map(trim);
    fn present(v: Option<&[u16]>) -> Option<&[u16]> {
        v.filter(|v| !v.is_empty())
    }
    if present(vendor).is_none() && present(sub_type).is_none() {
        return None;
    }
    let parts: Vec<&[u16]> = [
        present(vendor),
        present(Some(trim(&slot.material))),
        present(sub_type),
    ]
    .into_iter()
    .flatten()
    .collect();
    Some(parts.join(&u16::from(b' ')))
}

fn sync<E>(
    state: &mut ProjectState,
    slots: &[Slot],
    ids: Option<&[PhysicalFilamentId]>,
    consumed: &mut usize,
    adopted: &mut Vec<(u64, PhysicalFilamentId)>,
) -> Result<(), CommandError<E>> {
    // Keep the pre-sync colours where model colour recreation can find them.
    let mut before: HashMap<Vec<u16>, (Vec<u16>, Vec<u16>)> = HashMap::new();
    for f in state.filaments.physical.iter() {
        before.insert(
            f.id.as_utf16().to_vec(),
            (f.color.units().to_vec(), f.name.units().to_vec()),
        );
    }
    each_object(state, |object| {
        let object_colour = object
            .filament_id
            .as_ref()
            .and_then(|id| before.get(id.as_utf16()))
            .cloned();
        let mut volumes = object.volumes.to_vec();
        for volume in volumes.iter_mut() {
            let volume = Arc::make_mut(volume);
            let mut extension: Option<BTreeMap<Vec<u16>, Value>> = volume
                .extension_data
                .as_ref()
                .map(|_| fields(&volume.extension_data));
            let material = extension
                .as_ref()
                .and_then(|e| e.get(&u("orcaxr:sourceMaterial")));
            let colour = match material {
                Some(Value::Object(m)) => m.get(&u("color")),
                _ => None,
            };
            if !truthy(colour) {
                let volume_colour = volume
                    .filament_id
                    .as_ref()
                    .and_then(|id| before.get(id.as_utf16()))
                    .cloned();
                if let Some((color, name)) = volume_colour.or_else(|| object_colour.clone()) {
                    extension.get_or_insert_with(BTreeMap::new).insert(
                        u("orcaxr:sourceMaterial"),
                        Value::Object(BTreeMap::from([
                            (u("color"), Value::String(color)),
                            (u("name"), Value::String(name)),
                        ])),
                    );
                }
            }
            if !volume.annotations.color.is_empty() {
                let mut originals = spread(
                    extension
                        .as_ref()
                        .and_then(|e| e.get(&u("orcaxr:originalFilamentColors"))),
                );
                volume.annotations.color.for_each_text_value(|_, value, _| {
                    let key = value.to_vec();
                    if let Some((color, _)) = before.get(&key)
                        && !truthy(originals.get(&key))
                    {
                        originals.insert(key, Value::String(color.clone()));
                    }
                });
                if !originals.is_empty() {
                    extension
                        .get_or_insert_with(BTreeMap::new)
                        .insert(u("orcaxr:originalFilamentColors"), Value::Object(originals));
                }
            }
            volume.extension_data = match extension {
                Some(map) => Some(json_object(map)?),
                None => None,
            };
        }
        object.volumes = volumes.into();
        Ok(())
    })?;

    let mut physical = state.filaments.physical.to_vec();
    let mut by_tool: HashMap<u64, usize> = HashMap::new();
    for (i, f) in physical.iter().enumerate() {
        by_tool.insert(f.tool_id.get().to_bits(), i);
    }
    for slot in slots {
        let name = slot_name(slot);
        let vendor = slot.vendor.as_deref().map(trim).filter(|v| !v.is_empty());
        let preset_id = slot
            .preset_id
            .as_deref()
            .map(trim)
            .filter(|v| !v.is_empty());
        let preset_hash = slot
            .preset_hash
            .as_deref()
            .map(trim)
            .filter(|v| !v.is_empty());
        let nozzle_diameter_mm = slot
            .nozzle_diameter_mm
            .filter(|n| n.is_finite() && *n > 0.0);
        match by_tool.get(&(slot.tool as f64).to_bits()) {
            Some(&i) => {
                let filament = Arc::make_mut(&mut physical[i]);
                filament.color = Text::new(slot.color.clone());
                filament.material = Text::new(slot.material.clone());
                filament.config =
                    merge_slot_config(&filament.config, slot.config.as_ref(), &slot.material)?;
                if let Some(name) = &name {
                    filament.name = Text::new(name.clone());
                }
                if let Some(vendor) = vendor {
                    filament.vendor = Some(Text::new(vendor.to_vec()));
                }
                if let Some(preset_id) = preset_id {
                    filament.preset_id = Some(Text::new(preset_id.to_vec()));
                }
                if let Some(preset_hash) = preset_hash {
                    filament.preset_hash = Some(Text::new(preset_hash.to_vec()));
                }
                if let Some(d) = nozzle_diameter_mm {
                    filament.nozzle_diameter_mm = Some(number(d)?);
                }
            }
            None => {
                let Some(ids) = ids else { continue };
                let id = match adopted.iter().find(|(tool, _)| *tool == slot.tool) {
                    Some((_, id)) => id.clone(),
                    None => {
                        let id = ids.get(*consumed).cloned().ok_or_else(|| {
                            CommandError::domain("Printer sync needs more new filament IDs")
                        })?;
                        *consumed += 1;
                        adopted.push((slot.tool, id.clone()));
                        id
                    }
                };
                let empty = JsonObject::new(Value::Object(BTreeMap::new())).expect("empty object");
                physical.push(Arc::new(PhysicalFilament {
                    id,
                    name: Text::new(
                        name.clone()
                            .unwrap_or_else(|| u(&format!("Tool {}", slot.tool + 1))),
                    ),
                    tool_id: number(slot.tool as f64)?,
                    preset_id: preset_id.map(|v| Text::new(v.to_vec())),
                    preset_hash: preset_hash.map(|v| Text::new(v.to_vec())),
                    material: Text::new(slot.material.clone()),
                    vendor: vendor.map(|v| Text::new(v.to_vec())),
                    color: Text::new(slot.color.clone()),
                    nozzle_diameter_mm: match nozzle_diameter_mm {
                        Some(d) => Some(number(d)?),
                        None => None,
                    },
                    config: merge_slot_config(&empty, slot.config.as_ref(), &slot.material)?,
                    enabled: true,
                    extension_data: None,
                    extra: ExtraFields::default(),
                }));
            }
        }
    }
    // Tools stay in slot order (a stable sort, like the browser's).
    physical.sort_by(|a, b| {
        a.tool_id
            .get()
            .partial_cmp(&b.tool_id.get())
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let highest = physical.iter().fold(-1.0, |highest, f| {
        crate::js_math::max(highest, f.tool_id.get())
    });
    let mut printer = state.printer.clone();
    printer.tool_count = number(crate::js_math::max(printer.tool_count.get(), highest + 1.0))?;
    state.printer = printer;
    let mut filaments = state.filaments.clone();
    filaments.physical = physical.into();
    state.filaments = filaments;
    Ok(())
}

/// `RecreateModelColorsCommand`: adopt reported printer slots, add recreated
/// recipes, then point every reference whose colour or source filament maps to
/// a destination at it.
#[derive(Clone)]
pub(super) struct Recreate {
    mappings: Vec<(Vec<u16>, FilamentId, Vec<FilamentId>)>,
    mixed: Vec<MixedFilament>,
    slots: Vec<Slot>,
    candidates: Vec<(u64, PhysicalFilamentId)>,
    ids: Option<Vec<PhysicalFilamentId>>,
    consumed: usize,
    adopted: Vec<(u64, PhysicalFilamentId)>,
}

/// `normalizeHexColor`: `#RRGGBB` (upper case) from optionally `#`-prefixed
/// hex, after JavaScript `trim`.
fn normalize_hex(units: &[u16]) -> Option<Vec<u16>> {
    let trimmed = trim(units);
    let digits = trimmed
        .strip_prefix(&[u16::from(b'#')][..])
        .unwrap_or(trimmed);
    if digits.len() != 6
        || !digits
            .iter()
            .all(|u| char::from_u32(u32::from(*u)).is_some_and(|c| c.is_ascii_hexdigit()))
    {
        return None;
    }
    let mut out = vec![u16::from(b'#')];
    out.extend(digits.iter().map(|u| {
        let c = char::from_u32(u32::from(*u)).expect("ASCII hex digit");
        c.to_ascii_uppercase() as u16
    }));
    Some(out)
}
/// `normalizeHexColor` of a JSON value read from extension data: the browser
/// calls `trim` on it, which only strings have.
fn normalize_hex_value<E>(value: &Value) -> Result<Option<Vec<u16>>, CommandError<E>> {
    match value {
        Value::String(units) => Ok(normalize_hex(units)),
        _ => Err(CommandError::domain("color.trim is not a function")),
    }
}
/// `object?.[key]` on JSON for a stable-ID key: an own property of an object
/// (IDs are never array indices or inherited names).
fn own<'a>(value: Option<&'a Value>, key: &[u16]) -> Option<&'a Value> {
    match value {
        Some(Value::Object(fields)) => fields.get(key),
        _ => None,
    }
}

impl Recreate {
    pub(super) fn new(v: wire::RecreateModelColors) -> Result<(Self, Text), PreparationError> {
        let mappings = v
            .mappings
            .into_iter()
            .map(|m| {
                let sources = match m.source_filament_ids {
                    wire::OptionalIds::Absent(_) => Vec::new(),
                    wire::OptionalIds::Value(list) => ids(list)?,
                };
                Ok((m.source_color, id(m.destination_filament_id)?, sources))
            })
            .collect::<Result<Vec<_>, PreparationError>>()?;
        let mixed = v
            .new_mixed_filaments
            .into_iter()
            .map(super::mixed::mixed_filament)
            .collect::<Result<Vec<_>, _>>()?;
        let slots = v
            .printer_slots
            .into_iter()
            .map(Slot::from_wire)
            .collect::<Result<Vec<_>, _>>()?;
        let candidates = v
            .candidate_tools
            .into_iter()
            .map(|c| Ok((c.tool_id, id(c.filament_id)?)))
            .collect::<Result<Vec<_>, PreparationError>>()?;
        let ids = match v.new_filament_ids {
            wire::OptionalIds::Absent(_) => None,
            wire::OptionalIds::Value(list) => Some(ids(list)?),
        };
        let label = if mappings.len() == 1 {
            Text::from_utf8("Recreate 1 model color")
        } else {
            Text::from_utf8(&format!("Recreate {} model colors", mappings.len()))
        };
        Ok((
            Self {
                mappings,
                mixed,
                slots,
                candidates,
                ids,
                consumed: 0,
                adopted: Vec::new(),
            },
            label,
        ))
    }

    fn mutate<E>(&mut self, state: &mut ProjectState) -> Result<(), CommandError<E>> {
        if !self.slots.is_empty() {
            self.adopt(state)?;
        }
        if !self.mixed.is_empty() {
            let mut filaments = state.filaments.clone();
            let mut mixed = filaments.mixed.to_vec();
            mixed.extend(self.mixed.iter().cloned().map(Arc::new));
            filaments.mixed = mixed.into();
            state.filaments = filaments;
        }
        let mut by_color: HashMap<Vec<u16>, FilamentId> = HashMap::new();
        let mut by_source: HashMap<Vec<u16>, FilamentId> = HashMap::new();
        for (color, destination, sources) in &self.mappings {
            if let Some(color) = normalize_hex(color) {
                by_color.insert(color, destination.clone());
            }
            for source in sources {
                if source != destination {
                    by_source.insert(source.as_utf16().to_vec(), destination.clone());
                }
            }
        }
        let mapped = |id: &Option<FilamentId>| {
            id.as_ref()
                .and_then(|id| by_source.get(id.as_utf16()))
                .cloned()
        };
        let state_colors = state
            .extension_data
            .as_ref()
            .map(JsonObject::value)
            .and_then(|v| own(Some(v), &u("orcaxr:originalFilamentColors")))
            .cloned();
        let mut plates = state.plates.to_vec();
        for plate in plates.iter_mut() {
            let plate = Arc::make_mut(plate);
            if let Some(tower) = &mut plate.wipe_tower
                && let Some(destination) = mapped(&tower.filament_id)
            {
                Arc::make_mut(tower).filament_id = Some(destination);
            }
            let mut objects = plate.objects.to_vec();
            for object in objects.iter_mut() {
                let object = Arc::make_mut(object);
                if let Some(destination) = mapped(&object.filament_id) {
                    object.filament_id = Some(destination);
                }
                let mut ranges = object.layer_ranges.to_vec();
                for range in ranges.iter_mut() {
                    if let Some(destination) = mapped(&range.filament_id) {
                        Arc::make_mut(range).filament_id = Some(destination);
                    }
                }
                object.layer_ranges = ranges.into();
                let mut volumes = object.volumes.to_vec();
                for volume in volumes.iter_mut() {
                    let volume = Arc::make_mut(volume);
                    let extension = volume.extension_data.as_ref().map(JsonObject::value);
                    let material = own(extension, &u("orcaxr:sourceMaterial"));
                    if let Some(color) = own(material, &u("color"))
                        && truthy(Some(color))
                        && let Some(color) = normalize_hex_value(color)?
                        && let Some(destination) = by_color.get(&color)
                    {
                        volume.filament_id = Some(destination.clone());
                    }
                    if let Some(destination) = mapped(&volume.filament_id) {
                        volume.filament_id = Some(destination);
                    }
                    // `volume.extensionData?.[key] ?? state.extensionData?.[key]`.
                    let originals = match own(extension, &u("orcaxr:originalFilamentColors")) {
                        Some(Value::Null) | None => state_colors.clone(),
                        Some(value) => Some(value.clone()),
                    };
                    let mut failure = None;
                    remap_paint(volume, &mut |value: &[u16]| {
                        if let Some(destination) = by_source.get(value) {
                            return Some(destination.as_utf16().to_vec());
                        }
                        if let Some(original) = own(originals.as_ref(), value)
                            && truthy(Some(original))
                        {
                            match normalize_hex_value::<()>(original) {
                                Ok(Some(hex)) => {
                                    if let Some(destination) = by_color.get(&hex) {
                                        return Some(destination.as_utf16().to_vec());
                                    }
                                }
                                Ok(None) => {}
                                Err(_) => {
                                    failure.get_or_insert(());
                                    return None;
                                }
                            }
                        }
                        normalize_hex(value)
                            .and_then(|hex| by_color.get(&hex))
                            .map(|d| d.as_utf16().to_vec())
                    })?;
                    if failure.is_some() {
                        return Err(CommandError::domain("color.trim is not a function"));
                    }
                }
                object.volumes = volumes.into();
            }
            plate.objects = objects.into();
        }
        state.plates = plates.into();
        let mut custom_gcode_updated: Option<Vec<Arc<CustomGcode>>> = None;
        for (idx, entry_arc) in state.custom_gcode.iter().enumerate() {
            if entry_arc.scope != GcodeScope::Plate {
                continue;
            }
            let Some(event) = &entry_arc.layer_event else {
                continue;
            };
            if !matches!(
                event.kind,
                LayerEventType::ToolChange | LayerEventType::ColorChange
            ) {
                continue;
            }
            let dst = crate::filaments::usage::layer_event_filament_id(state, event)
                .and_then(|src| by_source.get(src))
                .or_else(|| {
                    event
                        .color
                        .as_ref()
                        .and_then(|c| normalize_hex(c.units()))
                        .and_then(|hex| by_color.get(&hex))
                })
                .cloned();
            let Some(dst) = dst else {
                continue;
            };
            let list = custom_gcode_updated.get_or_insert_with(|| state.custom_gcode.to_vec());
            let entry = Arc::make_mut(&mut list[idx]);
            if let Some(ev_arc) = &mut entry.layer_event {
                let ev = Arc::make_mut(ev_arc);
                ev.filament_id = Some(dst.clone());
                if let Some((slot, color)) = filament_slot_and_color(state, &[], dst.as_utf16()) {
                    ev.tool_index = Some(number(slot as f64)?);
                    ev.color = Some(color);
                }
            }
        }
        if let Some(list) = custom_gcode_updated {
            state.custom_gcode = list.into();
        }
        Ok(())
    }

    /// The printer-slot adoption step (the same rules as printer sync, with
    /// candidate IDs first and colours normalized when they are hex).
    fn adopt<E>(&mut self, state: &mut ProjectState) -> Result<(), CommandError<E>> {
        let mut physical = state.filaments.physical.to_vec();
        let mut by_tool: HashMap<u64, usize> = HashMap::new();
        for (i, f) in physical.iter().enumerate() {
            by_tool.insert(f.tool_id.get().to_bits(), i);
        }
        let candidates: HashMap<u64, PhysicalFilamentId> =
            self.candidates.iter().cloned().collect();
        for slot in &self.slots {
            let name = slot_name(slot);
            let vendor = slot.vendor.as_deref().map(trim).filter(|v| !v.is_empty());
            let color = normalize_hex(&slot.color).unwrap_or_else(|| slot.color.clone());
            match by_tool.get(&(slot.tool as f64).to_bits()) {
                Some(&i) => {
                    let filament = Arc::make_mut(&mut physical[i]);
                    filament.color = Text::new(color);
                    filament.material = Text::new(slot.material.clone());
                    filament.config = with_filament_type(&filament.config, &slot.material)?;
                    if let Some(name) = &name {
                        filament.name = Text::new(name.clone());
                    }
                    if let Some(vendor) = vendor {
                        filament.vendor = Some(Text::new(vendor.to_vec()));
                    }
                }
                None => {
                    let id = match candidates.get(&slot.tool) {
                        Some(id) => id.clone(),
                        None => {
                            let Some(ids) = &self.ids else { continue };
                            match self.adopted.iter().find(|(tool, _)| *tool == slot.tool) {
                                Some((_, id)) => id.clone(),
                                None => {
                                    let id = ids.get(self.consumed).cloned().ok_or_else(|| {
                                        CommandError::domain(
                                            "Model colour recreation needs more new filament IDs",
                                        )
                                    })?;
                                    self.consumed += 1;
                                    self.adopted.push((slot.tool, id.clone()));
                                    id
                                }
                            }
                        }
                    };
                    let empty =
                        JsonObject::new(Value::Object(BTreeMap::new())).expect("empty object");
                    physical.push(Arc::new(PhysicalFilament {
                        id,
                        name: Text::new(
                            name.clone()
                                .unwrap_or_else(|| u(&format!("Tool {}", slot.tool + 1))),
                        ),
                        tool_id: number(slot.tool as f64)?,
                        preset_id: None,
                        preset_hash: None,
                        material: Text::new(slot.material.clone()),
                        vendor: vendor.map(|v| Text::new(v.to_vec())),
                        color: Text::new(color),
                        nozzle_diameter_mm: None,
                        config: with_filament_type(&empty, &slot.material)?,
                        enabled: true,
                        extension_data: None,
                        extra: ExtraFields::default(),
                    }));
                }
            }
        }
        physical.sort_by(|a, b| {
            a.tool_id
                .get()
                .partial_cmp(&b.tool_id.get())
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        let highest = physical.iter().fold(-1.0, |highest, f| {
            crate::js_math::max(highest, f.tool_id.get())
        });
        let mut printer = state.printer.clone();
        printer.tool_count = number(crate::js_math::max(printer.tool_count.get(), highest + 1.0))?;
        state.printer = printer;
        let mut filaments = state.filaments.clone();
        filaments.physical = physical.into();
        state.filaments = filaments;
        Ok(())
    }
}
