//! Single-extruder sparse-slot auto-remap (`web/src/project/slicing/sparseRemap.ts`):
//! when slicing a plate on a single-extruder target and that plate uses strictly
//! one physical filament assigned to a non-zero tool slot (`tool_id >= 1`), one-plate
//! slice projection remaps that sole filament to tool 0 (`T0` / BBS slot 1) while
//! preserving its ID, color, material, temperatures, flow, volumetric speed, and
//! every per-filament vector option — leaving the canonical editable project untouched.
use super::{filament_keys, profile::STRING_VECTOR_KEYS};
use crate::{
    ids::PhysicalFilamentId,
    js_math::convert::{number_to_string, trim_utf16, utf16_number},
    model::{
        ConfigMap, CustomGcode, Decode, FilamentChild, GcodeScope, LayerEventType, LayerRange,
        List, Number, PhysicalFilament, ProjectObject, ProjectPlate, ProjectState, ProjectVolume,
        Text, VolumeRole, resolve_filament,
    },
};
use orcaxr_contracts::canonical::Value;
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

pub const SINGLE_EXTRUDER_REMAP_DETAIL_CODE: &str = "single-extruder-remap";
pub const SINGLE_EXTRUDER_REMAP_HELP: &str = "Only one physical filament is used on this plate, so one-plate slice projection will remap it to tool 1 with its own settings; the canonical project remains unchanged.";

const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

const EXTRA_FILAMENT_VECTOR_KEYS: &[&str] = &[
    "filament_colour",
    "extruder_colour",
    "filament_settings_id",
    "filament_ids",
    "filament_multi_colors",
    "default_filament_profile",
    "filament_map",
];

const UNSPLITTABLE_STRING_VECTOR_KEYS: &[&str] = &[
    "adaptive_pressure_advance_model",
    "filament_end_gcode",
    "filament_notes",
    "filament_ramming_parameters",
    "filament_start_gcode",
];

const SLOT_INDEX_CONFIG_KEYS: &[&str] = &[
    "extruder",
    "wall_filament",
    "sparse_infill_filament",
    "solid_infill_filament",
    "support_filament",
    "support_interface_filament",
];

#[derive(Debug, Clone, PartialEq)]
pub struct SparseSingleExtruderRemap {
    pub filament_id: PhysicalFilamentId,
    pub filament_name: Text,
    /// Zero-based index in `state.filaments.physical`.
    pub source_index: usize,
    /// Original zero-based canonical `tool_id` (`>= 1`).
    pub source_tool_id: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SparseSingleExtruderRemapNotice {
    pub filament_id: PhysicalFilamentId,
    pub filament_name: Text,
    pub from_tool_id: f64,
    pub to_tool_id: f64,
    pub warning: Text,
}

/// Deterministic operator-visible disclosure message for a remapped sparse plate.
pub fn sparse_single_extruder_remap_warning(remap: &SparseSingleExtruderRemap) -> Text {
    let mut out = Vec::new();
    out.extend_from_slice(remap.filament_name.units());
    out.extend(" is assigned to physical tool ".encode_utf16());
    out.extend(number_to_string(remap.source_tool_id + 1.0).encode_utf16());
    out.extend(
        ", but the selected printer declares 1 tool. Slicing this plate will remap it to tool 1 while preserving its filament settings."
            .encode_utf16(),
    );
    Text::new(out)
}

fn units(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

fn field<'a>(value: &'a Value, name: &str) -> Option<&'a Value> {
    let Value::Object(fields) = value else {
        return None;
    };
    fields.get(&units(name))
}

fn text_is(value: Option<&Value>, expected: &str) -> bool {
    matches!(value, Some(Value::String(u)) if u.iter().copied().eq(expected.encode_utf16()))
}

fn safe_integer(value: f64) -> bool {
    value.is_finite() && value.fract() == 0.0 && value.abs() <= MAX_SAFE_INTEGER
}

fn parse_nozzle_diameter_count(value: Option<&Value>) -> Option<usize> {
    let value = value?;
    match value {
        Value::Null | Value::Bool(_) | Value::Object(_) => None,
        Value::Number(n) => (n.is_finite() && *n > 0.0).then_some(1),
        Value::String(raw) => {
            let trimmed = trim_utf16(raw);
            if trimmed.is_empty() {
                return None;
            }
            let mut count = 0usize;
            for part in trimmed.split(|&u| u == u16::from(b';') || u == u16::from(b',')) {
                let p = trim_utf16(part);
                if p.is_empty() {
                    return None;
                }
                let n = utf16_number(p);
                if !(n.is_finite() && n > 0.0) {
                    return None;
                }
                count += 1;
            }
            (count > 0).then_some(count)
        }
        Value::Array(items) => {
            if items.is_empty() {
                return None;
            }
            for item in items {
                match item {
                    Value::Number(n) => {
                        if !(n.is_finite() && *n > 0.0) {
                            return None;
                        }
                    }
                    Value::String(raw) => {
                        let p = trim_utf16(raw);
                        if p.is_empty() {
                            return None;
                        }
                        let n = utf16_number(p);
                        if !(n.is_finite() && n > 0.0) {
                            return None;
                        }
                    }
                    _ => return None,
                }
            }
            Some(items.len())
        }
    }
}

/// True when the project's declared `nozzle_diameter` explicitly names strictly
/// one physical extruder nozzle (e.g. Elegoo Centauri Carbon `["0.4"]` or `"0.4"`).
pub fn is_single_extruder_project_state(state: &ProjectState) -> bool {
    let raw = match field(state.config.value(), "nozzle_diameter") {
        Some(v) if !matches!(v, Value::Null) => Some(v),
        _ => state
            .settings_base_config
            .as_ref()
            .and_then(|base| field(base.value(), "nozzle_diameter")),
    };
    parse_nozzle_diameter_count(raw) == Some(1)
}

fn parse_positive_slot_index(value: &Value) -> Option<f64> {
    match value {
        Value::Number(n) => (safe_integer(*n) && *n >= 1.0).then_some(*n),
        Value::String(raw) => {
            let trimmed = trim_utf16(raw);
            if trimmed.is_empty() {
                return None;
            }
            let n = utf16_number(trimmed);
            (safe_integer(n) && n >= 1.0).then_some(n)
        }
        _ => None,
    }
}

fn config_has_conflicting_slot(config: &ConfigMap, keys: &[&str], expected_slot: f64) -> bool {
    let Value::Object(map) = config.value() else {
        return false;
    };
    for &key in keys {
        let Some(value) = map.get(&units(key)) else {
            continue;
        };
        if let Some(slot) = parse_positive_slot_index(value)
            && slot != expected_slot
        {
            return true;
        }
    }
    false
}

fn visit_assigned_values(encoding: &Value, mut visitor: impl FnMut(&Value)) {
    let budget = crate::facets::node_budget(match field(encoding, "triangleCount") {
        Some(Value::Number(n)) => *n,
        _ => f64::NAN,
    });
    let mut stack: Vec<&Value> = match field(encoding, "splits") {
        Some(Value::Array(splits)) => splits
            .iter()
            .rev()
            .filter_map(|s| field(s, "node"))
            .collect(),
        _ => vec![],
    };
    let mut visited = 0usize;
    while (visited as f64) < budget {
        let Some(node) = stack.pop() else { break };
        if !matches!(node, Value::Object(_)) {
            continue;
        }
        visited += 1;
        if text_is(field(node, "kind"), "leaf") {
            if let Some(state) = field(node, "state")
                && text_is(field(state, "kind"), "assigned")
                && let Some(value) = field(state, "value")
            {
                visitor(value);
            }
            continue;
        }
        if let Some(Value::Array(children)) = field(node, "children") {
            stack.extend(children.iter().rev());
        }
    }
}

fn collect_object_filament_ids(object: &ProjectObject, out: &mut BTreeSet<Vec<u16>>) {
    if let Some(id) = &object.filament_id {
        out.insert(id.as_utf16().to_vec());
    }
    for volume in object.volumes.iter() {
        if let Some(id) = &volume.filament_id {
            out.insert(id.as_utf16().to_vec());
        }
        volume.annotations.color.for_each_text_value(|_, value, _| {
            out.insert(value.to_vec());
        });
        if let Some(refinement) = &volume.annotations.refinement
            && let Some(color) = refinement.get("color")
        {
            match color {
                crate::model::RefinementChannel::Compact(encoding) => {
                    encoding.visit_assigned_values(|value| {
                        if let crate::facets::PaintValue::Text(v) = value {
                            out.insert(v.to_vec());
                        }
                    });
                }
                crate::model::RefinementChannel::Raw(raw) => {
                    visit_assigned_values(raw, |value| {
                        if let Value::String(value) = value {
                            out.insert(value.clone());
                        }
                    });
                }
            }
        }
    }
    for range in object.layer_ranges.iter() {
        if let Some(id) = &range.filament_id {
            out.insert(id.as_utf16().to_vec());
        }
    }
}

/// Determine whether `plate` uses strictly one physical filament assigned to a
/// non-zero tool slot (`tool_id >= 1`) with no unassigned model volumes, no
/// mixed/FullSpectrum filaments, no conflicting slot overrides, no conflicting
/// plate layer events, and no non-printable objects referencing other filaments.
pub fn find_single_extruder_sparse_remap(
    state: &ProjectState,
    plate: &ProjectPlate,
) -> Option<SparseSingleExtruderRemap> {
    let mut used = BTreeSet::<Vec<u16>>::new();
    let mut printable_model_volume_count = 0usize;
    let mut has_unassigned_model_volume = false;

    let mut printable_objects = Vec::new();
    let mut non_printable_objects = Vec::new();
    for object in plate.objects.iter() {
        if object.instances.iter().any(|i| i.printable) {
            printable_objects.push(object.as_ref());
        } else {
            non_printable_objects.push(object.as_ref());
        }
    }

    for object in &printable_objects {
        if let Some(id) = &object.filament_id {
            used.insert(id.as_utf16().to_vec());
        }
        for volume in object.volumes.iter() {
            if volume.role == VolumeRole::Model {
                printable_model_volume_count += 1;
                if let Some(id) =
                    resolve_filament(object, Some(FilamentChild::Volume(volume))).effective
                {
                    used.insert(id.as_utf16().to_vec());
                } else {
                    has_unassigned_model_volume = true;
                }
                volume.annotations.color.for_each_text_value(|_, value, _| {
                    used.insert(value.to_vec());
                });
                if let Some(refinement) = &volume.annotations.refinement
                    && let Some(color) = refinement.get("color")
                {
                    match color {
                        crate::model::RefinementChannel::Compact(encoding) => {
                            encoding.visit_assigned_values(|value| {
                                if let crate::facets::PaintValue::Text(v) = value {
                                    used.insert(v.to_vec());
                                }
                            });
                        }
                        crate::model::RefinementChannel::Raw(raw) => {
                            visit_assigned_values(raw, |value| {
                                if let Value::String(value) = value {
                                    used.insert(value.clone());
                                }
                            });
                        }
                    }
                }
            } else if volume.role == VolumeRole::ParameterModifier
                && let Some(id) = &volume.filament_id
            {
                used.insert(id.as_utf16().to_vec());
            }
        }
        for range in object.layer_ranges.iter() {
            if let Some(id) =
                resolve_filament(object, Some(FilamentChild::LayerRange(range))).effective
            {
                used.insert(id.as_utf16().to_vec());
            }
        }
    }
    if let Some(tower) = &plate.wipe_tower
        && tower.enabled
        && let Some(id) = &tower.filament_id
    {
        used.insert(id.as_utf16().to_vec());
    }

    if printable_model_volume_count == 0 || has_unassigned_model_volume || used.len() != 1 {
        return None;
    }

    let sole_id = used.into_iter().next()?;
    let mut found: Option<(usize, &PhysicalFilament)> = None;
    for (index, candidate) in state.filaments.physical.iter().enumerate() {
        if candidate.id.as_utf16() == sole_id.as_slice() {
            found = Some((index, candidate.as_ref()));
        }
    }
    let (source_index, target) = found?;
    if target.tool_id.get() < 1.0 {
        return None;
    }

    let mut non_printable_refs = BTreeSet::new();
    for object in &non_printable_objects {
        collect_object_filament_ids(object, &mut non_printable_refs);
    }
    if non_printable_refs
        .iter()
        .any(|id| id.as_slice() != target.id.as_utf16())
    {
        return None;
    }

    let source_slot = (source_index + 1) as f64;
    if config_has_conflicting_slot(&state.config, SLOT_INDEX_CONFIG_KEYS, source_slot)
        || config_has_conflicting_slot(&plate.config, SLOT_INDEX_CONFIG_KEYS, source_slot)
    {
        return None;
    }
    if plate.wipe_tower.as_ref().is_some_and(|t| t.enabled)
        && (config_has_conflicting_slot(&state.config, &["wipe_tower_filament"], source_slot)
            || config_has_conflicting_slot(&plate.config, &["wipe_tower_filament"], source_slot))
    {
        return None;
    }
    for object in &printable_objects {
        if config_has_conflicting_slot(&object.config, SLOT_INDEX_CONFIG_KEYS, source_slot) {
            return None;
        }
        for volume in object.volumes.iter() {
            if config_has_conflicting_slot(&volume.config, SLOT_INDEX_CONFIG_KEYS, source_slot) {
                return None;
            }
        }
        for range in object.layer_ranges.iter() {
            if config_has_conflicting_slot(&range.config, SLOT_INDEX_CONFIG_KEYS, source_slot) {
                return None;
            }
        }
    }

    for entry in state.custom_gcode.iter() {
        if entry.scope != GcodeScope::Plate || entry.plate_id.as_ref() != Some(&plate.id) {
            continue;
        }
        let Some(event) = &entry.layer_event else {
            continue;
        };
        if event.kind == LayerEventType::ToolChange {
            return None;
        }
        if event
            .filament_id
            .as_ref()
            .is_some_and(|id| id.as_utf16() != target.id.as_utf16())
        {
            return None;
        }
        if event.kind == LayerEventType::ColorChange
            && let Some(tool_index) = event.tool_index
            && tool_index.get() >= 1.0
            && tool_index.get() != source_slot
        {
            return None;
        }
    }

    Some(SparseSingleExtruderRemap {
        filament_id: target.id.clone(),
        filament_name: target.name.clone(),
        source_index,
        source_tool_id: target.tool_id.get(),
    })
}

fn transform_config(
    config: &ConfigMap,
    mutate: impl FnOnce(&mut BTreeMap<Vec<u16>, Value>),
) -> ConfigMap {
    let Value::Object(map) = config.value() else {
        return config.clone();
    };
    let mut next = map.clone();
    mutate(&mut next);
    ConfigMap::from_value(Value::Object(next)).expect("a mutated config map remains an object")
}

fn slice_filament_vector_map(
    map: &mut BTreeMap<Vec<u16>, Value>,
    source_index: usize,
    target_config: Option<&BTreeMap<Vec<u16>, Value>>,
    override_keys: Option<&BTreeMap<Vec<u16>, Value>>,
) {
    let all_keys = filament_keys::KEYS
        .iter()
        .chain(EXTRA_FILAMENT_VECTOR_KEYS.iter());
    for &key in all_keys {
        let key_units = units(key);
        let Some(raw) = map.get(&key_units) else {
            continue;
        };
        let has_explicit_override = override_keys.is_some_and(|o| o.contains_key(&key_units));
        let target_value = if has_explicit_override {
            None
        } else {
            target_config.and_then(|t| t.get(&key_units))
        };
        let replacement = match raw {
            Value::Array(items) => {
                if items.is_empty() {
                    None
                } else if key == "filament_map" {
                    let elem = if matches!(items[0], Value::Number(_)) {
                        Value::Number(1.0)
                    } else {
                        Value::String(units("1"))
                    };
                    Some(Value::Array(vec![elem]))
                } else if let Some(tv) = target_value.filter(|v| !matches!(v, Value::Null)) {
                    let picked = match tv {
                        Value::Array(tv_items) if !tv_items.is_empty() => tv_items[0].clone(),
                        Value::Array(_) => items
                            .get(source_index)
                            .unwrap_or_else(|| items.last().unwrap())
                            .clone(),
                        other => other.clone(),
                    };
                    Some(Value::Array(vec![picked]))
                } else {
                    let picked = items
                        .get(source_index)
                        .unwrap_or_else(|| items.last().unwrap())
                        .clone();
                    Some(Value::Array(vec![picked]))
                }
            }
            Value::String(raw_units) if !UNSPLITTABLE_STRING_VECTOR_KEYS.contains(&key) => {
                let is_string_vector = STRING_VECTOR_KEYS.contains(&key);
                let delimiter = if is_string_vector {
                    Some(u16::from(b';'))
                } else if raw_units.contains(&u16::from(b',')) {
                    Some(u16::from(b','))
                } else if raw_units.contains(&u16::from(b';')) {
                    Some(u16::from(b';'))
                } else {
                    None
                };
                if let Some(delim) = delimiter
                    && raw_units.contains(&delim)
                {
                    let parts: Vec<&[u16]> = raw_units.split(|&u| u == delim).collect();
                    if parts.len() > 1 {
                        if key == "filament_map" {
                            Some(Value::String(units("1")))
                        } else if let Some(Value::String(tv_units)) = target_value
                            && !tv_units.is_empty()
                        {
                            Some(Value::String(tv_units.clone()))
                        } else {
                            let picked = parts
                                .get(source_index)
                                .copied()
                                .unwrap_or_else(|| *parts.last().unwrap());
                            Some(Value::String(picked.to_vec()))
                        }
                    } else {
                        None
                    }
                } else {
                    None
                }
            }
            _ => None,
        };
        if let Some(value) = replacement {
            map.insert(key_units, value);
        }
    }

    let matrix_key = units("flush_volumes_matrix");
    if let Some(raw) = map.get(&matrix_key) {
        let replacement = match raw {
            Value::Array(items) if !items.is_empty() => {
                let elem = if matches!(items[0], Value::Number(_)) {
                    Value::Number(0.0)
                } else {
                    Value::String(units("0"))
                };
                Some(Value::Array(vec![elem]))
            }
            Value::String(raw_units)
                if raw_units.contains(&u16::from(b',')) || raw_units.contains(&u16::from(b';')) =>
            {
                Some(Value::String(units("0")))
            }
            _ => None,
        };
        if let Some(value) = replacement {
            map.insert(matrix_key, value);
        }
    }

    let vector_key = units("flush_volumes_vector");
    if let Some(raw) = map.get(&vector_key) {
        let replacement = match raw {
            Value::Array(items) if items.len() >= 2 => {
                let pair_index = (source_index * 2).min(items.len() - 2);
                Some(Value::Array(vec![
                    items[pair_index].clone(),
                    items[pair_index + 1].clone(),
                ]))
            }
            Value::String(raw_units) if raw_units.contains(&u16::from(b',')) => {
                let parts: Vec<&[u16]> = raw_units.split(|&u| u == u16::from(b',')).collect();
                if parts.len() >= 2 {
                    let pair_index = (source_index * 2).min(parts.len() - 2);
                    let mut joined = parts[pair_index].to_vec();
                    joined.push(u16::from(b','));
                    joined.extend_from_slice(parts[pair_index + 1]);
                    Some(Value::String(joined))
                } else {
                    None
                }
            }
            _ => None,
        };
        if let Some(value) = replacement {
            map.insert(vector_key, value);
        }
    }
}

fn rewrite_matching_slot_map(map: &mut BTreeMap<Vec<u16>, Value>, source_slot: f64) {
    for &key in SLOT_INDEX_CONFIG_KEYS
        .iter()
        .chain(std::iter::once(&"wipe_tower_filament"))
    {
        let key_units = units(key);
        let Some(raw) = map.get(&key_units) else {
            continue;
        };
        if parse_positive_slot_index(raw) != Some(source_slot) {
            continue;
        }
        let replacement = match raw {
            Value::Number(_) => Value::Number(1.0),
            _ => Value::String(units("1")),
        };
        map.insert(key_units, replacement);
    }
}

fn rewrite_config_slots(config: &ConfigMap, source_slot: f64) -> ConfigMap {
    transform_config(config, |map| rewrite_matching_slot_map(map, source_slot))
}

fn slice_and_rewrite_config(
    config: &ConfigMap,
    source_index: usize,
    source_slot: f64,
    target_config: Option<&BTreeMap<Vec<u16>, Value>>,
    override_keys: Option<&BTreeMap<Vec<u16>, Value>>,
) -> ConfigMap {
    transform_config(config, |map| {
        slice_filament_vector_map(map, source_index, target_config, override_keys);
        rewrite_matching_slot_map(map, source_slot);
    })
}

/// Mutate a cloned one-plate `ProjectState` so that the sole used physical
/// filament at `remap.source_index` becomes tool 0 (`T0` / slot 1) while
/// preserving its ID, color, material, temperatures, flow, volumetric speed,
/// and every per-filament vector option.
pub fn apply_single_extruder_sparse_remap(
    state: &mut ProjectState,
    plate: &mut ProjectPlate,
    remap: &SparseSingleExtruderRemap,
) -> SparseSingleExtruderRemapNotice {
    let source_index = remap.source_index;
    let source_slot = (source_index + 1) as f64;
    let mut target = (*state.filaments.physical[source_index]).clone();
    target.tool_id = Number::new(0.0).expect("zero is a project number");

    state.printer.tool_count = Number::new(1.0).expect("one is a project number");
    state.filaments.physical = List::from(vec![Arc::new(target.clone())]);
    state.filaments.mixed = List::from(Vec::new());

    if let Some(tower) = &mut plate.wipe_tower
        && !tower.enabled
        && tower
            .filament_id
            .as_ref()
            .is_some_and(|id| id.as_utf16() != target.id.as_utf16())
    {
        Arc::make_mut(tower).filament_id = None;
    }

    let target_map = match target.config.value() {
        Value::Object(map) => Some(map),
        _ => None,
    };
    let overrides_map = state
        .settings_overrides
        .as_ref()
        .and_then(|o| match o.value() {
            Value::Object(map) => Some(map),
            _ => None,
        });
    state.config = slice_and_rewrite_config(
        &state.config,
        source_index,
        source_slot,
        target_map,
        overrides_map,
    );
    if let Some(base) = &state.settings_base_config {
        state.settings_base_config = Some(slice_and_rewrite_config(
            base,
            source_index,
            source_slot,
            target_map,
            overrides_map,
        ));
    }
    if let Some(overrides) = &state.settings_overrides {
        state.settings_overrides = Some(slice_and_rewrite_config(
            overrides,
            source_index,
            source_slot,
            None,
            None,
        ));
    }

    plate.config = rewrite_config_slots(&plate.config, source_slot);
    let objects: Vec<Arc<ProjectObject>> = plate
        .objects
        .iter()
        .map(|obj| {
            let mut next_obj = (**obj).clone();
            next_obj.config = rewrite_config_slots(&next_obj.config, source_slot);
            let volumes: Vec<Arc<ProjectVolume>> = next_obj
                .volumes
                .iter()
                .map(|vol| {
                    let mut next_vol = (**vol).clone();
                    next_vol.config = rewrite_config_slots(&next_vol.config, source_slot);
                    Arc::new(next_vol)
                })
                .collect();
            next_obj.volumes = List::from(volumes);
            let ranges: Vec<Arc<LayerRange>> = next_obj
                .layer_ranges
                .iter()
                .map(|range| {
                    let mut next_range = (**range).clone();
                    next_range.config = rewrite_config_slots(&next_range.config, source_slot);
                    Arc::new(next_range)
                })
                .collect();
            next_obj.layer_ranges = List::from(ranges);
            Arc::new(next_obj)
        })
        .collect();
    plate.objects = List::from(objects);

    let gcode: Vec<Arc<CustomGcode>> = state
        .custom_gcode
        .iter()
        .map(|entry| {
            if entry
                .layer_event
                .as_ref()
                .is_some_and(|e| e.tool_index.is_some_and(|n| n.get() == source_slot))
            {
                let mut next_entry = (**entry).clone();
                if let Some(event) = &mut next_entry.layer_event {
                    Arc::make_mut(event).tool_index =
                        Some(Number::new(1.0).expect("one is a project number"));
                }
                Arc::new(next_entry)
            } else {
                Arc::clone(entry)
            }
        })
        .collect();
    state.custom_gcode = List::from(gcode);

    SparseSingleExtruderRemapNotice {
        filament_id: remap.filament_id.clone(),
        filament_name: remap.filament_name.clone(),
        from_tool_id: remap.source_tool_id,
        to_tool_id: 0.0,
        warning: sparse_single_extruder_remap_warning(remap),
    }
}
