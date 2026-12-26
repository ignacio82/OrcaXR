//! Clearance-checked "Short Prime Tower (No Sparse Layers)" planner and policy.
//!
//! Single shared Rust authority for:
//! - Allowlisted CoreXY hardware kinematic envelopes (Snapmaker U1, Elegoo Centauri Carbon),
//!   including foreign `.3mf` printable-area / printable-height / `gcode_flavor` checks.
//! - Generated 9-hook whitespace-normalized SHA-256 G-code template validation + empty
//!   `state.custom_gcode` enforcement.
//! - Shared wipe-tower preconditions (FullSpectrum, print modes, max-Z ceiling, etc.).
//! - Conservative short-tower footprint calculation (`wtwRib` squaring, diagonal ear
//!   protrusion, brim, and `wipe_tower_rotation_angle` rotation).
//! - Single bounded `1.0 mm` max-Z heightfield + `row_max_z` engine over `VolumeRole::Model`
//!   with Layer-0-only brim / brim-ear / 1-layer skirt dilation.
//! - Feasible-Y-band perimeter + `0°`/`90°` auto-placement solver honoring `excludedCorners`
//!   (up to 4) with `5.0 mm` quantized bucket lexicographic scoring.
//! - Two-stage wire RPC (`ShortPrimeTowerRequest` -> `ShortPrimeTowerReply`) returning
//!   atomic single-undo command batches under `SettingsGuard`.
use super::short_tower_hooks_generated::{
    ELEGOO_CC_HOOK_HASHES, GUARDED_HOOK_KEYS, SNAPMAKER_U1_HOOK_HASHES,
};
use super::{multiply_quaternions, rotate_vector};
use crate::assets::{AssetRepository, AssetSnapshot};
use crate::js_math::{
    self,
    convert::{is_space, value_to_number, value_to_string},
};
use crate::mesh::{Limits as MeshLimits, Mesh};
use crate::model::{ConfigMap, ProjectPlate, ProjectState, Transform, VolumeRole, find_plate};
use orcaxr_contracts::{canonical::Value, project_intent_types as wire};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

const Z_MARGIN_MM: f64 = 1.0;
const SHROUD_XY_MARGIN_MM: f64 = 1.0;
const CELL_MM: f64 = 1.0;
const MAX_GRID_CELLS: usize = 262_144;
const BUCKET_EPS_MM: f64 = 5.0;
const SWEEP_STEP_MM: f64 = 5.0;
const DEFAULT_SUPPORT_THRESHOLD_DEG: f64 = 45.0;
const DEFAULT_INITIAL_LAYER_HEIGHT_MM: f64 = 0.2;
const DEFAULT_LINE_WIDTH_MM: f64 = 0.42;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x_min: f64,
    pub y_min: f64,
    pub x_max: f64,
    pub y_max: f64,
}

impl Rect {
    pub fn wire(self) -> wire::WipeTowerRect {
        wire::WipeTowerRect {
            x_min: self.x_min,
            y_min: self.y_min,
            x_max: self.x_max,
            y_max: self.y_max,
        }
    }
    pub fn intersects(self, other: Self) -> bool {
        self.x_min < other.x_max
            && self.x_max > other.x_min
            && self.y_min < other.y_max
            && self.y_max > other.y_min
    }
    pub fn contained_in(self, outer: Self, tol: f64) -> bool {
        self.x_min >= outer.x_min - tol
            && self.y_min >= outer.y_min - tol
            && self.x_max <= outer.x_max + tol
            && self.y_max <= outer.y_max + tol
    }
}

#[derive(Debug, Clone, Copy)]
pub struct HardwareProfile {
    pub id: &'static str,
    pub label: &'static str,
    pub bed_rect_mm: Rect,
    pub printable_height_mm: f64,
    pub max_safe_z_mm: f64,
    /// Asymmetric toolhead shroud extents `[-x, +x, -y, +y]` (mm).
    pub shroud_extents_mm: [f64; 4],
    pub gantry_rod_clearance_mm: f64,
    /// Asymmetric gantry Y-band `[-y, +y]` (mm).
    pub gantry_y_band_mm: [f64; 2],
    pub dock_macro_safe_z_margin_mm: f64,
    pub start_purge_keepouts_mm: &'static [Rect],
    pub bed_exclude_rects_mm: &'static [Rect],
    pub hook_hashes: &'static [(&'static str, &'static [&'static str])],
}

impl HardwareProfile {
    pub fn to_wire(&self, expected_tower_rect: Option<Rect>) -> wire::ClearanceEnvelope {
        wire::ClearanceEnvelope {
            bed_rect_mm: self.bed_rect_mm.wire(),
            max_safe_z_mm: self.max_safe_z_mm,
            shroud_extents_mm: wire::ShortTowerExtents {
                neg_x: self.shroud_extents_mm[0],
                pos_x: self.shroud_extents_mm[1],
                neg_y: self.shroud_extents_mm[2],
                pos_y: self.shroud_extents_mm[3],
            },
            gantry_rod_clearance_mm: self.gantry_rod_clearance_mm,
            gantry_y_band_mm: wire::GantryYBand {
                neg_y: self.gantry_y_band_mm[0],
                pos_y: self.gantry_y_band_mm[1],
            },
            dock_macro_safe_z_margin_mm: self.dock_macro_safe_z_margin_mm,
            start_purge_keepouts_mm: self
                .start_purge_keepouts_mm
                .iter()
                .map(|r| r.wire())
                .collect(),
            bed_exclude_rects_mm: self.bed_exclude_rects_mm.iter().map(|r| r.wire()).collect(),
            expected_tower_rect_mm: match expected_tower_rect {
                Some(r) => wire::OptionalWipeTowerRect::Value(r.wire()),
                None => wire::OptionalWipeTowerRect::Absent(wire::Empty {}),
            },
        }
    }
}

const U1_START_PURGE: [Rect; 1] = [Rect {
    x_min: 85.0,
    y_min: 0.0,
    x_max: 185.0,
    y_max: 6.0,
}];
const U1_EXCLUDE: [Rect; 0] = [];

const ECC_START_PURGE: [Rect; 2] = [
    Rect {
        x_min: 0.0,
        y_min: 0.0,
        x_max: 180.0,
        y_max: 6.0,
    },
    Rect {
        x_min: 0.0,
        y_min: 0.0,
        x_max: 6.0,
        y_max: 102.0,
    },
];
const ECC_EXCLUDE: [Rect; 1] = [Rect {
    x_min: 246.0,
    y_min: 0.0,
    x_max: 256.0,
    y_max: 20.0,
}];

pub const SNAPMAKER_U1_PROFILE: HardwareProfile = HardwareProfile {
    id: "snapmaker_u1",
    label: "Snapmaker U1",
    bed_rect_mm: Rect {
        x_min: 0.5,
        y_min: 1.0,
        x_max: 270.5,
        y_max: 271.0,
    },
    printable_height_mm: 270.05,
    max_safe_z_mm: 266.5,
    shroud_extents_mm: [72.5, 72.5, 72.5, 72.5],
    gantry_rod_clearance_mm: 27.5,
    gantry_y_band_mm: [72.5, 72.5],
    dock_macro_safe_z_margin_mm: 2.0,
    start_purge_keepouts_mm: &U1_START_PURGE,
    bed_exclude_rects_mm: &U1_EXCLUDE,
    hook_hashes: SNAPMAKER_U1_HOOK_HASHES,
};

pub const ELEGOO_CC_PROFILE: HardwareProfile = HardwareProfile {
    id: "elegoo_centauri_carbon",
    label: "Elegoo Centauri Carbon",
    bed_rect_mm: Rect {
        x_min: 0.0,
        y_min: 0.0,
        x_max: 256.0,
        y_max: 256.0,
    },
    printable_height_mm: 256.0,
    max_safe_z_mm: 254.0,
    shroud_extents_mm: [68.0, 68.0, 68.0, 68.0],
    gantry_rod_clearance_mm: 36.0,
    gantry_y_band_mm: [68.0, 68.0],
    dock_macro_safe_z_margin_mm: 2.0,
    start_purge_keepouts_mm: &ECC_START_PURGE,
    bed_exclude_rects_mm: &ECC_EXCLUDE,
    hook_hashes: ELEGOO_CC_HOOK_HASHES,
};

fn u16_key(name: &str) -> Vec<u16> {
    name.encode_utf16().collect()
}

fn config_lookup<'a>(config: &'a ConfigMap, key: &str) -> Option<&'a Value> {
    match config.value() {
        Value::Object(fields) => fields
            .get(&u16_key(key))
            .filter(|v| !matches!(v, Value::Null)),
        _ => None,
    }
}

fn merged_config<'a>(
    state: &'a ProjectState,
    plate: &'a ProjectPlate,
    key: &str,
) -> Option<&'a Value> {
    config_lookup(&plate.config, key).or_else(|| config_lookup(&state.config, key))
}

pub fn truthy_flag(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => *n != 0.0 && !n.is_nan(),
        Some(Value::String(u)) => {
            let s = String::from_utf16_lossy(u);
            let t = s.trim_matches(is_space).to_ascii_lowercase();
            matches!(t.as_str(), "1" | "true" | "yes" | "on")
        }
        Some(Value::Array(items)) => truthy_flag(items.first()),
        Some(Value::Object(_)) => false,
    }
}

fn config_string(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(Value::Array(items)) => config_string(items.first()),
        Some(v) => String::from_utf16_lossy(&value_to_string(v))
            .trim_matches(is_space)
            .to_owned(),
    }
}

fn config_number(value: Option<&Value>) -> Option<f64> {
    let parsed = match value {
        Some(Value::Number(n)) => *n,
        Some(Value::Array(items)) => value_to_number(items.first()),
        other => value_to_number(other),
    };
    parsed.is_finite().then_some(parsed)
}

/// Effective per-plate `wipe_tower_no_sparse_layers` resolution:
/// `plate.wipe_tower.no_sparse_layers.unwrap_or(truthy(state.config["wipe_tower_no_sparse_layers"]))`.
pub fn effective_no_sparse_layers(state: &ProjectState, plate: &ProjectPlate) -> bool {
    let plate_override = plate.wipe_tower.as_deref().and_then(|t| t.no_sparse_layers);
    plate_override
        .unwrap_or_else(|| truthy_flag(config_lookup(&state.config, "wipe_tower_no_sparse_layers")))
}

fn parse_printable_area(value: Option<&Value>) -> Option<Rect> {
    let Value::Array(entries) = value? else {
        return None;
    };
    let mut x_min = f64::INFINITY;
    let mut y_min = f64::INFINITY;
    let mut x_max = f64::NEG_INFINITY;
    let mut y_max = f64::NEG_INFINITY;
    let mut count = 0usize;
    for entry in entries {
        let text = config_string(Some(entry));
        let (xs, ys) = text.split_once(['x', 'X'])?;
        let x: f64 = xs.trim().parse().ok()?;
        let y: f64 = ys.trim().parse().ok()?;
        if !x.is_finite() || !y.is_finite() {
            return None;
        }
        x_min = x_min.min(x);
        y_min = y_min.min(y);
        x_max = x_max.max(x);
        y_max = y_max.max(y);
        count += 1;
    }
    if count >= 3 && x_max > x_min && y_max > y_min {
        Some(Rect {
            x_min,
            y_min,
            x_max,
            y_max,
        })
    } else {
        None
    }
}

/// Resolve the allowlisted CoreXY hardware profile, validating `printable_area`,
/// `printable_height`, and `gcode_flavor == "klipper"` against spoofing on foreign `.3mf`s.
pub fn resolve_hardware_profile(
    state: &ProjectState,
    plate: &ProjectPlate,
) -> Result<&'static HardwareProfile, &'static str> {
    let model = config_string(merged_config(state, plate, "printer_model"));
    let settings_id = config_string(merged_config(state, plate, "printer_settings_id"));
    let profile_id = state
        .printer
        .profile_id
        .as_ref()
        .map(|p| String::from_utf16_lossy(p.units()))
        .unwrap_or_default();
    let probe = format!("{model} | {settings_id} | {profile_id}").to_ascii_lowercase();

    let profile = if probe.contains("snapmaker u1") {
        &SNAPMAKER_U1_PROFILE
    } else if probe.contains("elegoo centauri carbon") || probe.contains("@elegoo cc") {
        &ELEGOO_CC_PROFILE
    } else {
        return Err("unverified_printer");
    };

    // Guard against foreign .3mf files that spoof `printer_model` with incompatible machine geometry or flavor.
    let flavor = config_string(merged_config(state, plate, "gcode_flavor")).to_ascii_lowercase();
    if !flavor.is_empty() && flavor != "klipper" {
        return Err("unverified_printer_flavor");
    }
    if let Some(area) = parse_printable_area(merged_config(state, plate, "printable_area"))
        && !area.contained_in(profile.bed_rect_mm, 1.5)
    {
        return Err("unverified_printer_area");
    }
    if let Some(h) = config_number(merged_config(state, plate, "printable_height"))
        && (h > profile.printable_height_mm + 1.0 || h <= 0.0)
    {
        return Err("unverified_printer_height");
    }
    Ok(profile)
}

fn normalize_gcode_text(raw: &str) -> String {
    raw.replace("\r\n", "\n")
        .replace('\r', "\n")
        .split('\n')
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn sha256_hex(text: &str) -> String {
    let digest = Sha256::digest(text.as_bytes());
    let mut out = String::with_capacity(64);
    for b in digest {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

fn hook_values(value: Option<&Value>) -> Vec<String> {
    match value {
        None | Some(Value::Null) => vec![String::new()],
        Some(Value::Array(items)) => {
            if items.is_empty() {
                vec![String::new()]
            } else {
                items.iter().map(|item| config_string(Some(item))).collect()
            }
        }
        Some(other) => vec![config_string(Some(other))],
    }
}

/// Verify all 9 guarded G-code hooks match the generated per-printer bundled hash set,
/// and verify `state.custom_gcode` is empty.
pub fn validate_custom_gcode_hooks(
    state: &ProjectState,
    profile: &HardwareProfile,
) -> Result<(), &'static str> {
    if !state.custom_gcode.is_empty() {
        return Err("custom_gcode_entries");
    }
    for key in GUARDED_HOOK_KEYS {
        let allowed = profile
            .hook_hashes
            .iter()
            .find(|(k, _)| *k == key)
            .map(|(_, hashes)| *hashes)
            .unwrap_or(&[]);
        let values = hook_values(config_lookup(&state.config, key));
        for raw in values {
            let norm = normalize_gcode_text(&raw);
            let digest = sha256_hex(&norm);
            if !allowed.iter().any(|h| *h == digest) {
                return Err(key);
            }
        }
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PreconditionFailure {
    NotNeededSingleMaterial,
    IncompatibleMode(&'static str),
    IndependentSupportLayerHeight,
}

fn has_supports_enabled(state: &ProjectState, plate: &ProjectPlate) -> bool {
    if truthy_flag(merged_config(state, plate, "enable_support")) {
        return true;
    }
    plate.objects.iter().any(|obj| {
        truthy_flag(config_lookup(&obj.config, "enable_support"))
            || obj
                .volumes
                .iter()
                .any(|v| v.role == VolumeRole::SupportEnforcer || !v.annotations.support.is_empty())
    })
}

pub fn needs_independent_support_layer_height_fix(
    state: &ProjectState,
    plate: &ProjectPlate,
) -> bool {
    if !has_supports_enabled(state, plate) {
        return false;
    }
    // OrcaSlicer defaults `independent_support_layer_height` to true (1) when omitted.
    match merged_config(state, plate, "independent_support_layer_height") {
        None => true,
        Some(v) => truthy_flag(Some(v)),
    }
}

fn has_nonzero_extruder_offset(state: &ProjectState, plate: &ProjectPlate) -> bool {
    let Some(Value::Array(items)) = merged_config(state, plate, "extruder_offset") else {
        return false;
    };
    for item in items {
        let s = config_string(Some(item));
        if let Some((xs, ys)) = s.split_once(['x', 'X']) {
            let x = xs.trim().parse::<f64>().unwrap_or(0.0);
            let y = ys.trim().parse::<f64>().unwrap_or(0.0);
            if x.abs() > 1e-4 || y.abs() > 1e-4 {
                return true;
            }
        }
    }
    false
}

fn count_active_physical_filaments(state: &ProjectState, plate: &ProjectPlate) -> usize {
    let mut ids: BTreeSet<Vec<u16>> = BTreeSet::new();
    let default_phys = state
        .filaments
        .physical
        .first()
        .map(|f| f.id.as_utf16().to_vec());
    for obj in plate.objects.iter() {
        if !obj.instances.iter().any(|i| i.printable) {
            continue;
        }
        if let Some(fid) = &obj.filament_id {
            ids.insert(fid.as_utf16().to_vec());
        } else if let Some(d) = &default_phys {
            ids.insert(d.clone());
        }
        for vol in obj.volumes.iter() {
            if let Some(fid) = &vol.filament_id {
                ids.insert(fid.as_utf16().to_vec());
            }
            vol.annotations
                .color
                .for_each_text_value(|_, text_units, _| {
                    ids.insert(text_units.to_vec());
                });
        }
        for range in obj.layer_ranges.iter() {
            if let Some(fid) = &range.filament_id {
                ids.insert(fid.as_utf16().to_vec());
            }
        }
    }
    // Check support / support interface slots referencing distinct physical filaments.
    for key in ["support_filament", "support_interface_filament"] {
        if let Some(slot) = config_number(merged_config(state, plate, key)) {
            let idx = slot as isize;
            if idx >= 1
                && let Some(f) = state.filaments.physical.get((idx - 1) as usize)
            {
                ids.insert(f.id.as_utf16().to_vec());
            }
        }
        for obj in plate.objects.iter() {
            if let Some(slot) = config_number(config_lookup(&obj.config, key)) {
                let idx = slot as isize;
                if idx >= 1
                    && let Some(f) = state.filaments.physical.get((idx - 1) as usize)
                {
                    ids.insert(f.id.as_utf16().to_vec());
                }
            }
        }
    }
    ids.len()
}

/// Shared wipe-tower preconditions checked identically by preflight, Easy-Release,
/// and Short Prime Tower evaluation/planning.
pub fn check_shared_wipe_tower_preconditions(
    state: &ProjectState,
    plate: &ProjectPlate,
    allow_auto_fix_support_layer_height: bool,
) -> Result<(), PreconditionFailure> {
    // FullSpectrum / mixed filament / dithering Local-Z hard block.
    if !state.filaments.mixed.is_empty()
        || truthy_flag(merged_config(state, plate, "dithering_local_z_infill"))
    {
        // Only block if a mixed filament is actually referenced on this plate or dithering is enabled.
        let mixed_ids: BTreeSet<&[u16]> = state
            .filaments
            .mixed
            .iter()
            .map(|m| m.id.as_utf16())
            .collect();
        let uses_mixed = truthy_flag(merged_config(state, plate, "dithering_local_z_infill"))
            || plate.objects.iter().any(|o| {
                o.filament_id
                    .as_ref()
                    .is_some_and(|f| mixed_ids.contains(f.as_utf16()))
                    || o.volumes.iter().any(|v| {
                        let mut painted_mixed = false;
                        v.annotations.color.for_each_text_value(|_, text_units, _| {
                            if mixed_ids.contains(text_units) {
                                painted_mixed = true;
                            }
                        });
                        painted_mixed
                            || v.filament_id
                                .as_ref()
                                .is_some_and(|f| mixed_ids.contains(f.as_utf16()))
                    })
            });
        if uses_mixed {
            return Err(PreconditionFailure::IncompatibleMode(
                "fullspectrum_mixed_filament",
            ));
        }
    }

    if config_string(merged_config(state, plate, "print_sequence"))
        .eq_ignore_ascii_case("by object")
    {
        return Err(PreconditionFailure::IncompatibleMode(
            "print_sequence_by_object",
        ));
    }
    if truthy_flag(merged_config(state, plate, "spiral_mode"))
        || truthy_flag(merged_config(state, plate, "spiral_vase"))
    {
        return Err(PreconditionFailure::IncompatibleMode("spiral_mode"));
    }
    if config_string(merged_config(state, plate, "timelapse_type")).eq_ignore_ascii_case("smooth") {
        return Err(PreconditionFailure::IncompatibleMode("timelapse_smooth"));
    }
    if truthy_flag(merged_config(state, plate, "adaptive_layer_height"))
        || plate.objects.iter().any(|o| {
            o.layer_height_profile
                .as_ref()
                .is_some_and(|p| !p.is_empty())
        })
    {
        return Err(PreconditionFailure::IncompatibleMode(
            "variable_layer_height",
        ));
    }
    if let Some(rel_e) = merged_config(state, plate, "use_relative_e_distances")
        && !truthy_flag(Some(rel_e))
    {
        return Err(PreconditionFailure::IncompatibleMode(
            "absolute_e_distances",
        ));
    }
    if truthy_flag(merged_config(
        state,
        plate,
        "single_extruder_multi_material_priming",
    )) {
        return Err(PreconditionFailure::IncompatibleMode("semm_priming"));
    }
    if has_nonzero_extruder_offset(state, plate) {
        return Err(PreconditionFailure::IncompatibleMode(
            "nonzero_extruder_offset",
        ));
    }
    if config_number(merged_config(state, plate, "raft_layers")).unwrap_or(0.0) > 0.0 {
        return Err(PreconditionFailure::IncompatibleMode("raft_layers"));
    }
    let skirt_loops = config_number(merged_config(state, plate, "skirt_loops")).unwrap_or(0.0);
    let skirt_height = config_number(merged_config(state, plate, "skirt_height")).unwrap_or(1.0);
    if skirt_loops > 0.0 && skirt_height > 1.0 {
        return Err(PreconditionFailure::IncompatibleMode("tall_skirt"));
    }
    let draft_shield = config_string(merged_config(state, plate, "draft_shield"));
    if !draft_shield.is_empty() && !draft_shield.eq_ignore_ascii_case("disabled") {
        return Err(PreconditionFailure::IncompatibleMode("draft_shield"));
    }
    if !allow_auto_fix_support_layer_height
        && needs_independent_support_layer_height_fix(state, plate)
    {
        return Err(PreconditionFailure::IndependentSupportLayerHeight);
    }
    if count_active_physical_filaments(state, plate) < 2 {
        return Err(PreconditionFailure::NotNeededSingleMaterial);
    }
    Ok(())
}

/// Conservative short-tower footprint AABB in plate coordinates, accounting for
/// `wtwRib` squaring (`align_ceil(sqrt(depth * width), perimeter_width)`), diagonal
/// ear protrusion, `prime_tower_brim_width`, and `wipe_tower_rotation_angle`.
pub fn conservative_tower_footprint(
    state: &ProjectState,
    plate: &ProjectPlate,
    origin_x: f64,
    origin_y: f64,
    rotation_deg: f64,
) -> Rect {
    let base_width = config_number(merged_config(state, plate, "prime_tower_width"))
        .or_else(|| config_number(merged_config(state, plate, "wipe_tower_width")))
        .filter(|v| *v > 1.0)
        .unwrap_or(60.0);
    let prime_vol = config_number(merged_config(state, plate, "prime_volume"))
        .filter(|v| *v > 0.0)
        .unwrap_or(45.0);
    let layer_h = config_number(merged_config(state, plate, "layer_height"))
        .filter(|v| *v > 0.01)
        .unwrap_or(0.2);
    let perim_w = config_number(merged_config(state, plate, "line_width"))
        .filter(|v| *v > 0.1)
        .unwrap_or(DEFAULT_LINE_WIDTH_MM);
    let active_tools = count_active_physical_filaments(state, plate).max(2) as f64;
    let est_depth = js_math::max(
        15.0,
        (prime_vol * (active_tools - 1.0)) / js_math::max(1.0, base_width * layer_h)
            + 4.0 * perim_w,
    );

    let wall_type =
        config_string(merged_config(state, plate, "wipe_tower_wall_type")).to_ascii_lowercase();
    let is_rib = wall_type.is_empty() || wall_type == "rib";
    let (body_w, body_d) = if is_rib {
        let sq = ((est_depth * base_width).sqrt() / perim_w).ceil() * perim_w;
        let side = js_math::max(base_width, sq);
        (side, js_math::max(est_depth, side))
    } else {
        (base_width, est_depth)
    };

    let brim = js_math::max(
        0.0,
        config_number(merged_config(state, plate, "prime_tower_brim_width")).unwrap_or(3.0),
    );
    let rib_margin = if is_rib {
        let rib_w = js_math::max(
            0.0,
            config_number(merged_config(state, plate, "wipe_tower_rib_width")).unwrap_or(10.0),
        );
        let extra_rib = js_math::max(
            0.0,
            config_number(merged_config(state, plate, "wipe_tower_extra_rib_length"))
                .unwrap_or(0.0),
        );
        rib_w / 2.0 + extra_rib / 2.0
    } else {
        0.0
    };
    let margin = brim + rib_margin;

    let rad = rotation_deg * std::f64::consts::PI / 180.0;
    let cos_a = js_math::cos(rad);
    let sin_a = js_math::sin(rad);
    let corners = [
        (-margin, -margin),
        (body_w + margin, -margin),
        (body_w + margin, body_d + margin),
        (-margin, body_d + margin),
    ];
    let mut x_min = f64::INFINITY;
    let mut y_min = f64::INFINITY;
    let mut x_max = f64::NEG_INFINITY;
    let mut y_max = f64::NEG_INFINITY;
    for (lx, ly) in corners {
        let wx = origin_x + cos_a * lx - sin_a * ly;
        let wy = origin_y + sin_a * lx + cos_a * ly;
        x_min = x_min.min(wx);
        y_min = y_min.min(wy);
        x_max = x_max.max(wx);
        y_max = y_max.max(wy);
    }
    Rect {
        x_min,
        y_min,
        x_max,
        y_max,
    }
}

/// Bounded `1.0 mm` max-Z heightfield + `1D` Y-row max-Z ceiling over `VolumeRole::Model`.
pub struct PlateHeightfield {
    pub bed: Rect,
    pub cols: usize,
    pub rows: usize,
    pub max_z: Vec<f32>,
    pub row_max_z: Vec<f32>,
    pub cell_owner: Vec<u16>,
    pub object_ids: Vec<Vec<u16>>,
    pub overhang_cells: Vec<(f32, f32)>,
    pub plate_max_z: f64,
}

fn transform_point(p: [f64; 3], t: &Transform) -> [f64; 3] {
    let scaled = [
        p[0] * t.scale[0].get(),
        p[1] * t.scale[1].get(),
        p[2] * t.scale[2].get(),
    ];
    let rot = rotate_vector(scaled, t.rotation.map(|n| n.get()));
    [
        rot[0] + t.translation_mm[0].get(),
        rot[1] + t.translation_mm[1].get(),
        rot[2] + t.translation_mm[2].get(),
    ]
}

fn compose_world_point(local: [f64; 3], vol: &Transform, inst: &Transform) -> [f64; 3] {
    transform_point(transform_point(local, vol), inst)
}

impl PlateHeightfield {
    pub fn build(
        state: &ProjectState,
        assets: &AssetSnapshot,
        plate: &ProjectPlate,
        bed: Rect,
    ) -> Result<Self, &'static str> {
        let cols = ((bed.x_max - bed.x_min) / CELL_MM).ceil().max(1.0) as usize;
        let rows = ((bed.y_max - bed.y_min) / CELL_MM).ceil().max(1.0) as usize;
        let total = cols.checked_mul(rows).ok_or("grid_overflow")?;
        if total > MAX_GRID_CELLS {
            return Err("grid_limit");
        }
        let mut max_z = vec![0.0f32; total];
        let mut row_max_z = vec![0.0f32; rows];
        let mut cell_owner = vec![u16::MAX; total];
        let mut object_ids: Vec<Vec<u16>> = Vec::new();
        let mut overhang_cells: Vec<(f32, f32)> = Vec::new();
        let mut overhang_seen = vec![false; total];
        let mut plate_max_z = 0.0f64;

        let init_layer_h = config_number(merged_config(state, plate, "initial_layer_print_height"))
            .filter(|v| *v > 0.0)
            .unwrap_or(DEFAULT_INITIAL_LAYER_HEIGHT_MM);
        let threshold_deg = config_number(merged_config(state, plate, "support_threshold_angle"))
            .filter(|v| *v > 0.0 && *v < 90.0)
            .unwrap_or(DEFAULT_SUPPORT_THRESHOLD_DEG);
        // Horizontal-angle convention: overhang when angle from horizontal < threshold_deg => nz < -cos(threshold_rad).
        let overhang_nz_limit = -js_math::cos(threshold_deg * std::f64::consts::PI / 180.0);

        let mut decoded_meshes: BTreeMap<Vec<u16>, Mesh> = BTreeMap::new();
        for object in plate.objects.iter() {
            if !object.instances.iter().any(|i| i.printable) {
                continue;
            }
            let owner_idx = object_ids.len().min(u16::MAX as usize - 1) as u16;
            object_ids.push(object.id.as_utf16().to_vec());

            let obj_brim_type = config_string(
                config_lookup(&object.config, "brim_type")
                    .or_else(|| merged_config(state, plate, "brim_type")),
            )
            .to_ascii_lowercase();
            let obj_brim_w = if obj_brim_type == "no_brim" {
                0.0
            } else {
                js_math::max(
                    0.0,
                    config_number(
                        config_lookup(&object.config, "brim_width")
                            .or_else(|| merged_config(state, plate, "brim_width")),
                    )
                    .unwrap_or(0.0),
                )
            };
            let obj_brim_gap = js_math::max(
                0.0,
                config_number(
                    config_lookup(&object.config, "brim_object_gap")
                        .or_else(|| merged_config(state, plate, "brim_object_gap")),
                )
                .unwrap_or(0.1),
            );
            let skirt_loops =
                config_number(merged_config(state, plate, "skirt_loops")).unwrap_or(0.0);
            let skirt_dist = js_math::max(
                0.0,
                config_number(merged_config(state, plate, "skirt_distance")).unwrap_or(2.0),
            );
            let layer0_dilation_mm = {
                let brim_d = if obj_brim_w > 0.0 {
                    obj_brim_w + obj_brim_gap
                } else {
                    0.0
                };
                let skirt_d = if skirt_loops > 0.0 {
                    skirt_dist + skirt_loops * DEFAULT_LINE_WIDTH_MM
                } else {
                    0.0
                };
                js_math::max(brim_d, skirt_d)
            };

            let mut layer0_cells: Vec<(usize, usize)> = Vec::new();
            for instance in object.instances.iter().filter(|i| i.printable) {
                // Rasterize manual brim ears at Layer 0.
                if let Some(ears) = &object.brim_ears {
                    for ear in ears.iter() {
                        let wp = transform_point(
                            [ear.position_mm[0].get(), ear.position_mm[1].get(), 0.0],
                            &instance.transform,
                        );
                        let r = js_math::max(0.0, ear.head_front_radius_mm.get());
                        let cx0 = (((wp[0] - r - bed.x_min) / CELL_MM).floor() as isize)
                            .clamp(0, cols as isize - 1) as usize;
                        let cx1 = (((wp[0] + r - bed.x_min) / CELL_MM).floor() as isize)
                            .clamp(0, cols as isize - 1) as usize;
                        let cy0 = (((wp[1] - r - bed.y_min) / CELL_MM).floor() as isize)
                            .clamp(0, rows as isize - 1) as usize;
                        let cy1 = (((wp[1] + r - bed.y_min) / CELL_MM).floor() as isize)
                            .clamp(0, rows as isize - 1) as usize;
                        for (cy, row_max) in
                            row_max_z.iter_mut().enumerate().take(cy1 + 1).skip(cy0)
                        {
                            for cx in cx0..=cx1 {
                                let idx = cy * cols + cx;
                                let h = init_layer_h as f32;
                                if h > max_z[idx] {
                                    max_z[idx] = h;
                                    cell_owner[idx] = owner_idx;
                                }
                                if h > *row_max {
                                    *row_max = h;
                                }
                            }
                        }
                    }
                }

                for volume in object
                    .volumes
                    .iter()
                    .filter(|v| v.role == VolumeRole::Model)
                {
                    let asset_key = volume.source.asset_id.as_utf16().to_vec();
                    if !decoded_meshes.contains_key(&asset_key) {
                        let lease = assets
                            .peek(&volume.source.asset_id)
                            .ok_or("missing_asset")?;
                        let mesh = Mesh::open(
                            lease,
                            MeshLimits {
                                asset_bytes: usize::MAX,
                                vertices: usize::MAX,
                                indices: usize::MAX,
                            },
                            || false,
                        )
                        .map_err(|_| "unreadable_mesh")?;
                        decoded_meshes.insert(asset_key.clone(), mesh);
                    }
                    let mesh = &decoded_meshes[&asset_key];
                    let tri_count = mesh.triangle_count();
                    let combined_rot = multiply_quaternions(
                        instance.transform.rotation.map(|n| n.get()),
                        volume.transform.rotation.map(|n| n.get()),
                    );
                    for t in 0..tri_count {
                        let Some([i0, i1, i2]) = mesh.triangle(t) else {
                            continue;
                        };
                        let (Some(a0), Some(a1), Some(a2)) = (
                            mesh.position(i0 as usize),
                            mesh.position(i1 as usize),
                            mesh.position(i2 as usize),
                        ) else {
                            continue;
                        };
                        let p0 = [a0[0] as f64, a0[1] as f64, a0[2] as f64];
                        let p1 = [a1[0] as f64, a1[1] as f64, a1[2] as f64];
                        let p2 = [a2[0] as f64, a2[1] as f64, a2[2] as f64];
                        let w0 = compose_world_point(p0, &volume.transform, &instance.transform);
                        let w1 = compose_world_point(p1, &volume.transform, &instance.transform);
                        let w2 = compose_world_point(p2, &volume.transform, &instance.transform);
                        let tri_max_z = w0[2].max(w1[2]).max(w2[2]);
                        let tri_min_z = w0[2].min(w1[2]).min(w2[2]);
                        if tri_max_z <= 0.0 || !tri_max_z.is_finite() {
                            continue;
                        }
                        if tri_max_z > plate_max_z {
                            plate_max_z = tri_max_z;
                        }
                        let tx0 = w0[0].min(w1[0]).min(w2[0]);
                        let tx1 = w0[0].max(w1[0]).max(w2[0]);
                        let ty0 = w0[1].min(w1[1]).min(w2[1]);
                        let ty1 = w0[1].max(w1[1]).max(w2[1]);
                        if tx1 < bed.x_min || tx0 > bed.x_max || ty1 < bed.y_min || ty0 > bed.y_max
                        {
                            continue;
                        }
                        let cx0 = (((tx0 - bed.x_min) / CELL_MM).floor() as isize)
                            .clamp(0, cols as isize - 1) as usize;
                        let cx1 = (((tx1 - bed.x_min) / CELL_MM).floor() as isize)
                            .clamp(0, cols as isize - 1) as usize;
                        let cy0 = (((ty0 - bed.y_min) / CELL_MM).floor() as isize)
                            .clamp(0, rows as isize - 1) as usize;
                        let cy1 = (((ty1 - bed.y_min) / CELL_MM).floor() as isize)
                            .clamp(0, rows as isize - 1) as usize;
                        let hz = tri_max_z as f32;
                        let touches_bed = tri_min_z <= init_layer_h + 0.05;

                        // Check downward overhang facet above Layer 0.
                        let is_overhang = if tri_max_z > init_layer_h + 0.1 {
                            let e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
                            let e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
                            let n_local = [
                                e1[1] * e2[2] - e1[2] * e2[1],
                                e1[2] * e2[0] - e1[0] * e2[2],
                                e1[0] * e2[1] - e1[1] * e2[0],
                            ];
                            let n_world = rotate_vector(n_local, combined_rot);
                            let len = (n_world[0] * n_world[0]
                                + n_world[1] * n_world[1]
                                + n_world[2] * n_world[2])
                                .sqrt();
                            len > 1e-9 && (n_world[2] / len) < overhang_nz_limit
                        } else {
                            false
                        };

                        for (cy, row_max) in
                            row_max_z.iter_mut().enumerate().take(cy1 + 1).skip(cy0)
                        {
                            if hz > *row_max {
                                *row_max = hz;
                            }
                            let base = cy * cols;
                            for cx in cx0..=cx1 {
                                let idx = base + cx;
                                if hz > max_z[idx] {
                                    max_z[idx] = hz;
                                    cell_owner[idx] = owner_idx;
                                }
                                if touches_bed && layer0_dilation_mm > 0.0 {
                                    layer0_cells.push((cx, cy));
                                }
                                if is_overhang && !overhang_seen[idx] {
                                    overhang_seen[idx] = true;
                                    overhang_cells.push((
                                        (bed.x_min + cx as f64 + 0.5) as f32,
                                        (bed.y_min + cy as f64 + 0.5) as f32,
                                    ));
                                }
                            }
                        }
                    }
                }
            }

            // Layer-0-only brim / 1-layer skirt dilation (never widens upper Tier-2 geometry).
            if layer0_dilation_mm > 0.0 && !layer0_cells.is_empty() {
                let rad_cells = (layer0_dilation_mm / CELL_MM).ceil() as isize;
                let h = init_layer_h as f32;
                let mut dilated = BTreeSet::new();
                for (cx, cy) in layer0_cells {
                    let x0 = (cx as isize - rad_cells).max(0) as usize;
                    let x1 = (cx as isize + rad_cells).min(cols as isize - 1) as usize;
                    let y0 = (cy as isize - rad_cells).max(0) as usize;
                    let y1 = (cy as isize + rad_cells).min(rows as isize - 1) as usize;
                    for (ny, row_max) in row_max_z.iter_mut().enumerate().take(y1 + 1).skip(y0) {
                        for nx in x0..=x1 {
                            if dilated.insert(ny * cols + nx) {
                                let idx = ny * cols + nx;
                                if h > max_z[idx] {
                                    max_z[idx] = h;
                                    cell_owner[idx] = owner_idx;
                                }
                                if h > *row_max {
                                    *row_max = h;
                                }
                            }
                        }
                    }
                }
            }
        }

        Ok(Self {
            bed,
            cols,
            rows,
            max_z,
            row_max_z,
            cell_owner,
            object_ids,
            overhang_cells,
            plate_max_z,
        })
    }

    fn col_range(&self, x0: f64, x1: f64) -> Option<(usize, usize)> {
        if x1 <= self.bed.x_min || x0 >= self.bed.x_max {
            return None;
        }
        let c0 = (((x0 - self.bed.x_min) / CELL_MM).floor() as isize)
            .clamp(0, self.cols as isize - 1) as usize;
        let c1 = (((x1 - self.bed.x_min) / CELL_MM).ceil() as isize - 1)
            .clamp(0, self.cols as isize - 1) as usize;
        (c0 <= c1).then_some((c0, c1))
    }

    fn row_range(&self, y0: f64, y1: f64) -> Option<(usize, usize)> {
        if y1 <= self.bed.y_min || y0 >= self.bed.y_max {
            return None;
        }
        let r0 = (((y0 - self.bed.y_min) / CELL_MM).floor() as isize)
            .clamp(0, self.rows as isize - 1) as usize;
        let r1 = (((y1 - self.bed.y_min) / CELL_MM).ceil() as isize - 1)
            .clamp(0, self.rows as isize - 1) as usize;
        (r0 <= r1).then_some((r0, r1))
    }
}

#[derive(Debug, Clone)]
pub struct CandidateEval {
    pub clear: bool,
    pub shroud_clearance_mm: f64,
    pub gantry_y_margin_mm: f64,
    pub overhang_dist_mm: f64,
    pub deficit_mm: f64,
    pub blocking_object_ids: Vec<Vec<u16>>,
    pub reason: &'static str,
}

pub fn evaluate_candidate(
    hf: &PlateHeightfield,
    profile: &HardwareProfile,
    footprint: Rect,
    z_offset: f64,
) -> CandidateEval {
    let mut blocking: BTreeSet<Vec<u16>> = BTreeSet::new();
    let mut deficit = 0.0f64;
    let mut reason = "ok";

    let max_z_limit = profile.max_safe_z_mm - js_math::max(0.0, z_offset);
    if hf.plate_max_z > max_z_limit {
        return CandidateEval {
            clear: false,
            shroud_clearance_mm: 0.0,
            gantry_y_margin_mm: 0.0,
            overhang_dist_mm: 0.0,
            deficit_mm: hf.plate_max_z - max_z_limit,
            blocking_object_ids: hf.object_ids.iter().take(64).cloned().collect(),
            reason: "exceeds_max_safe_z",
        };
    }

    if !footprint.contained_in(profile.bed_rect_mm, 1e-4) {
        return CandidateEval {
            clear: false,
            shroud_clearance_mm: 0.0,
            gantry_y_margin_mm: 0.0,
            overhang_dist_mm: 0.0,
            deficit_mm: 1.0,
            blocking_object_ids: Vec::new(),
            reason: "outside_bed",
        };
    }
    for rect in profile
        .bed_exclude_rects_mm
        .iter()
        .chain(profile.start_purge_keepouts_mm.iter())
    {
        if footprint.intersects(*rect) {
            return CandidateEval {
                clear: false,
                shroud_clearance_mm: 0.0,
                gantry_y_margin_mm: 0.0,
                overhang_dist_mm: 0.0,
                deficit_mm: 1.0,
                blocking_object_ids: Vec::new(),
                reason: "keepout_overlap",
            };
        }
    }

    // Tier 1: Local toolhead shroud box.
    let shroud_box = Rect {
        x_min: footprint.x_min - profile.shroud_extents_mm[0] - SHROUD_XY_MARGIN_MM,
        y_min: footprint.y_min - profile.shroud_extents_mm[2] - SHROUD_XY_MARGIN_MM,
        x_max: footprint.x_max + profile.shroud_extents_mm[1] + SHROUD_XY_MARGIN_MM,
        y_max: footprint.y_max + profile.shroud_extents_mm[3] + SHROUD_XY_MARGIN_MM,
    };
    if let (Some((c0, c1)), Some((r0, r1))) = (
        hf.col_range(shroud_box.x_min, shroud_box.x_max),
        hf.row_range(shroud_box.y_min, shroud_box.y_max),
    ) {
        for r in r0..=r1 {
            let base = r * hf.cols;
            for c in c0..=c1 {
                let idx = base + c;
                if hf.max_z[idx] > 0.0 {
                    let owner = hf.cell_owner[idx] as usize;
                    if let Some(id) = hf.object_ids.get(owner) {
                        blocking.insert(id.clone());
                    }
                    let px = hf.bed.x_min + c as f64 + 0.5;
                    let py = hf.bed.y_min + r as f64 + 0.5;
                    let pen_x = (px - shroud_box.x_min).min(shroud_box.x_max - px);
                    let pen_y = (py - shroud_box.y_min).min(shroud_box.y_max - py);
                    deficit = deficit.max(pen_x.min(pen_y).max(0.5));
                    reason = "toolhead_shroud_conflict";
                }
            }
        }
    }

    // Tier 2: CoreXY full-X gantry beam sweep across tower Y-band.
    let gantry_y0 = footprint.y_min - profile.gantry_y_band_mm[0];
    let gantry_y1 = footprint.y_max + profile.gantry_y_band_mm[1];
    let ceiling_z = (profile.gantry_rod_clearance_mm - Z_MARGIN_MM) as f32;
    if let Some((r0, r1)) = hf.row_range(gantry_y0, gantry_y1) {
        for r in r0..=r1 {
            if hf.row_max_z[r] > ceiling_z {
                let base = r * hf.cols;
                for c in 0..hf.cols {
                    let idx = base + c;
                    if hf.max_z[idx] > ceiling_z {
                        let owner = hf.cell_owner[idx] as usize;
                        if let Some(id) = hf.object_ids.get(owner) {
                            blocking.insert(id.clone());
                        }
                    }
                }
                let py = hf.bed.y_min + r as f64 + 0.5;
                let pen = (py - gantry_y0).min(gantry_y1 - py).max(0.5);
                deficit = deficit.max(pen);
                if reason == "ok" {
                    reason = "gantry_rod_band_conflict";
                }
            }
        }
    }

    if !blocking.is_empty() || reason != "ok" {
        return CandidateEval {
            clear: false,
            shroud_clearance_mm: 0.0,
            gantry_y_margin_mm: 0.0,
            overhang_dist_mm: 0.0,
            deficit_mm: deficit.max(0.5),
            blocking_object_ids: blocking.into_iter().take(64).collect(),
            reason,
        };
    }

    // Compute ranking metrics for feasible candidates.
    let mut min_shroud_clear = f64::INFINITY;
    for r in 0..hf.rows {
        if hf.row_max_z[r] <= 0.0 {
            continue;
        }
        let py = hf.bed.y_min + r as f64 + 0.5;
        let base = r * hf.cols;
        for c in 0..hf.cols {
            if hf.max_z[base + c] <= 0.0 {
                continue;
            }
            let px = hf.bed.x_min + c as f64 + 0.5;
            let dx = (shroud_box.x_min - px).max(px - shroud_box.x_max).max(0.0);
            let dy = (shroud_box.y_min - py).max(py - shroud_box.y_max).max(0.0);
            let dist = dx.max(dy);
            if dist < min_shroud_clear {
                min_shroud_clear = dist;
            }
        }
    }
    if !min_shroud_clear.is_finite() {
        min_shroud_clear = 270.0;
    }

    let mut min_gantry_y = f64::INFINITY;
    for r in 0..hf.rows {
        if hf.row_max_z[r] > ceiling_z {
            let py = hf.bed.y_min + r as f64 + 0.5;
            let dy = (gantry_y0 - py).max(py - gantry_y1).max(0.0);
            if dy < min_gantry_y {
                min_gantry_y = dy;
            }
        }
    }
    if !min_gantry_y.is_finite() {
        min_gantry_y = 270.0;
    }

    let cx = (footprint.x_min + footprint.x_max) * 0.5;
    let cy = (footprint.y_min + footprint.y_max) * 0.5;
    let mut min_overhang_dist = f64::INFINITY;
    for &(ox, oy) in &hf.overhang_cells {
        let d = ((ox as f64 - cx).powi(2) + (oy as f64 - cy).powi(2)).sqrt();
        if d < min_overhang_dist {
            min_overhang_dist = d;
        }
    }
    if !min_overhang_dist.is_finite() {
        min_overhang_dist = 270.0;
    }

    CandidateEval {
        clear: true,
        shroud_clearance_mm: min_shroud_clear,
        gantry_y_margin_mm: min_gantry_y,
        overhang_dist_mm: min_overhang_dist,
        deficit_mm: 0.0,
        blocking_object_ids: Vec::new(),
        reason: "ok",
    }
}

fn corner_of_point(bed: Rect, x: f64, y: f64) -> wire::WipeTowerBiasName {
    let mid_x = (bed.x_min + bed.x_max) * 0.5;
    let mid_y = (bed.y_min + bed.y_max) * 0.5;
    match (x < mid_x, y >= mid_y) {
        (true, true) => wire::WipeTowerBiasName::BackLeft,
        (false, true) => wire::WipeTowerBiasName::BackRight,
        (true, false) => wire::WipeTowerBiasName::FrontLeft,
        (false, false) => wire::WipeTowerBiasName::FrontRight,
    }
}

#[derive(Debug, Clone)]
pub struct PlacementPick {
    pub x_mm: f64,
    pub y_mm: f64,
    pub rotation_deg: f64,
    pub footprint: Rect,
}

fn bucket(v: f64) -> i64 {
    (v / BUCKET_EPS_MM).floor() as i64
}

/// Sweep feasible bed perimeter positions at `0°` and `90°`, honoring `excluded_corners` (up to 4).
pub fn plan_best_placement(
    state: &ProjectState,
    plate: &ProjectPlate,
    hf: &PlateHeightfield,
    profile: &HardwareProfile,
    excluded_corners: &[wire::WipeTowerBiasName],
) -> Option<PlacementPick> {
    let z_offset = config_number(merged_config(state, plate, "z_offset")).unwrap_or(0.0);
    let current_corner = plate.wipe_tower.as_deref().map(|t| {
        corner_of_point(
            profile.bed_rect_mm,
            t.position_mm[0].get(),
            t.position_mm[1].get(),
        )
    });

    type PlacementScore = (i64, i64, i64, u8, u8);
    let mut best: Option<(PlacementPick, PlacementScore)> = None;

    for rot in [0.0, 90.0] {
        // Measure local AABB offset at origin (0,0) for this rotation.
        let sample = conservative_tower_footprint(state, plate, 0.0, 0.0, rot);
        let x_lo = profile.bed_rect_mm.x_min - sample.x_min;
        let x_hi = profile.bed_rect_mm.x_max - sample.x_max;
        let y_lo = profile.bed_rect_mm.y_min - sample.y_min;
        let y_hi = profile.bed_rect_mm.y_max - sample.y_max;
        if x_lo > x_hi || y_lo > y_hi {
            continue;
        }

        let mut xs = Vec::new();
        let mut x = x_lo;
        while x < x_hi - 0.1 {
            xs.push(x);
            x += SWEEP_STEP_MM;
        }
        xs.push(x_hi);

        let mut ys = Vec::new();
        let mut y = y_lo;
        while y < y_hi - 0.1 {
            ys.push(y);
            y += SWEEP_STEP_MM;
        }
        ys.push(y_hi);

        // Perimeter sweep: bottom & top edges across all X, left & right edges across all Y.
        let mut coords: Vec<(f64, f64)> = Vec::new();
        for &cx in &xs {
            coords.push((cx, y_lo));
            coords.push((cx, y_hi));
        }
        for &cy in &ys {
            coords.push((x_lo, cy));
            coords.push((x_hi, cy));
        }

        for (ox, oy) in coords {
            let fp = Rect {
                x_min: sample.x_min + ox,
                y_min: sample.y_min + oy,
                x_max: sample.x_max + ox,
                y_max: sample.y_max + oy,
            };
            let corner = corner_of_point(
                profile.bed_rect_mm,
                (fp.x_min + fp.x_max) * 0.5,
                (fp.y_min + fp.y_max) * 0.5,
            );
            if excluded_corners.contains(&corner) {
                continue;
            }
            let eval = evaluate_candidate(hf, profile, fp, z_offset);
            if !eval.clear {
                continue;
            }
            let same_corner_bonus = u8::from(current_corner == Some(corner));
            let back_left_bonus = u8::from(corner == wire::WipeTowerBiasName::BackLeft);
            let score = (
                bucket(eval.shroud_clearance_mm),
                bucket(eval.gantry_y_margin_mm),
                bucket(eval.overhang_dist_mm),
                same_corner_bonus,
                back_left_bonus,
            );
            if best.as_ref().is_none_or(|(_, s)| score > *s) {
                best = Some((
                    PlacementPick {
                        x_mm: ox,
                        y_mm: oy,
                        rotation_deg: rot,
                        footprint: fp,
                    },
                    score,
                ));
            }
        }
    }

    best.map(|(pick, _)| pick)
}

fn opt_text(s: Option<&str>) -> wire::OptionalText {
    match s {
        Some(t) => wire::OptionalText::Value(t.encode_utf16().collect()),
        None => wire::OptionalText::Absent(wire::Empty {}),
    }
}

/// Build the progressive-disclosure 3D clearance envelope for `WipeTowerGhost`.
pub fn short_tower_envelope_for_ghost(
    state: &ProjectState,
    plate: &ProjectPlate,
) -> Option<wire::ShortTowerEnvelope> {
    if !effective_no_sparse_layers(state, plate) {
        return None;
    }
    let tower = plate.wipe_tower.as_deref().filter(|t| t.enabled)?;
    let profile = resolve_hardware_profile(state, plate).ok()?;
    let fp = conservative_tower_footprint(
        state,
        plate,
        tower.position_mm[0].get(),
        tower.position_mm[1].get(),
        tower.rotation_deg.get(),
    );
    let shroud_box = Rect {
        x_min: (fp.x_min - profile.shroud_extents_mm[0] - SHROUD_XY_MARGIN_MM)
            .max(profile.bed_rect_mm.x_min),
        y_min: (fp.y_min - profile.shroud_extents_mm[2] - SHROUD_XY_MARGIN_MM)
            .max(profile.bed_rect_mm.y_min),
        x_max: (fp.x_max + profile.shroud_extents_mm[1] + SHROUD_XY_MARGIN_MM)
            .min(profile.bed_rect_mm.x_max),
        y_max: (fp.y_max + profile.shroud_extents_mm[3] + SHROUD_XY_MARGIN_MM)
            .min(profile.bed_rect_mm.y_max),
    };
    let gantry_band = Rect {
        x_min: profile.bed_rect_mm.x_min,
        y_min: (fp.y_min - profile.gantry_y_band_mm[0]).max(profile.bed_rect_mm.y_min),
        x_max: profile.bed_rect_mm.x_max,
        y_max: (fp.y_max + profile.gantry_y_band_mm[1]).min(profile.bed_rect_mm.y_max),
    };
    Some(wire::ShortTowerEnvelope {
        shroud_box_mm: shroud_box.wire(),
        gantry_band_box_mm: gantry_band.wire(),
        safe_height_ceiling_mm: profile.gantry_rod_clearance_mm - Z_MARGIN_MM,
        witness: wire::OptionalShortTowerWitness::Absent(wire::Empty {}),
    })
}

pub fn evaluate_plate(
    state: &ProjectState,
    assets: &AssetSnapshot,
    plate_id: &[u16],
    excluded_corners: &[wire::WipeTowerBiasName],
) -> wire::ShortPrimeTowerEvaluation {
    let empty_eval =
        |status, reason: Option<&str>, hw: Option<&str>, env: Option<wire::ClearanceEnvelope>| {
            wire::ShortPrimeTowerEvaluation {
                status,
                reason_code: opt_text(reason),
                plate_id: plate_id.to_vec(),
                blocking_object_ids: Vec::new(),
                clearance_deficit_mm: wire::OptionalFinite::Absent(wire::Empty {}),
                suggested_position_mm: wire::OptionalPlanarPosition::Absent(wire::Empty {}),
                suggested_rotation_deg: wire::OptionalFinite::Absent(wire::Empty {}),
                hardware_profile_label: opt_text(hw),
                envelope: match env {
                    Some(e) => wire::OptionalClearanceEnvelope::Value(e),
                    None => wire::OptionalClearanceEnvelope::Absent(wire::Empty {}),
                },
            }
        };

    let Some(plate) = crate::ids::PlateId::try_from_utf16(plate_id.to_vec())
        .ok()
        .and_then(|pid| find_plate(state, &pid))
    else {
        return empty_eval(
            wire::ShortPrimeTowerStatus::Blocked,
            Some("unknown_plate"),
            None,
            None,
        );
    };

    let currently_enabled = effective_no_sparse_layers(state, plate)
        && plate.wipe_tower.as_deref().is_some_and(|t| t.enabled);

    let profile = match resolve_hardware_profile(state, plate) {
        Ok(p) => p,
        Err(code) => {
            return empty_eval(
                wire::ShortPrimeTowerStatus::UnavailableUnverifiedPrinter,
                Some(code),
                None,
                None,
            );
        }
    };

    if let Err(hook_key) = validate_custom_gcode_hooks(state, profile) {
        return empty_eval(
            wire::ShortPrimeTowerStatus::UnavailableCustomToolchangeGcode,
            Some(hook_key),
            Some(profile.label),
            Some(profile.to_wire(None)),
        );
    }

    match check_shared_wipe_tower_preconditions(state, plate, true) {
        Ok(()) => {}
        Err(PreconditionFailure::NotNeededSingleMaterial) => {
            return empty_eval(
                wire::ShortPrimeTowerStatus::NotNeededSingleMaterial,
                Some("single_material"),
                Some(profile.label),
                Some(profile.to_wire(None)),
            );
        }
        Err(PreconditionFailure::IncompatibleMode(code)) => {
            return empty_eval(
                wire::ShortPrimeTowerStatus::UnavailableIncompatibleMode,
                Some(code),
                Some(profile.label),
                Some(profile.to_wire(None)),
            );
        }
        Err(PreconditionFailure::IndependentSupportLayerHeight) => unreachable!(),
    }

    let Ok(hf) = PlateHeightfield::build(state, assets, plate, profile.bed_rect_mm) else {
        return empty_eval(
            wire::ShortPrimeTowerStatus::Blocked,
            Some("unreadable_plate_geometry"),
            Some(profile.label),
            Some(profile.to_wire(None)),
        );
    };

    let z_offset = config_number(merged_config(state, plate, "z_offset")).unwrap_or(0.0);

    // Check current tower placement first if enabled.
    let current_check = plate.wipe_tower.as_deref().filter(|t| t.enabled).map(|t| {
        let fp = conservative_tower_footprint(
            state,
            plate,
            t.position_mm[0].get(),
            t.position_mm[1].get(),
            t.rotation_deg.get(),
        );
        let corner = corner_of_point(
            profile.bed_rect_mm,
            (fp.x_min + fp.x_max) * 0.5,
            (fp.y_min + fp.y_max) * 0.5,
        );
        let excluded = excluded_corners.contains(&corner);
        (fp, excluded, evaluate_candidate(&hf, profile, fp, z_offset))
    });

    if let Some((fp, excluded, ref check)) = current_check
        && check.clear
        && !excluded
    {
        let status = if currently_enabled {
            wire::ShortPrimeTowerStatus::EnabledSafe
        } else {
            wire::ShortPrimeTowerStatus::Available
        };
        return wire::ShortPrimeTowerEvaluation {
            status,
            reason_code: opt_text(None),
            plate_id: plate_id.to_vec(),
            blocking_object_ids: Vec::new(),
            clearance_deficit_mm: wire::OptionalFinite::Absent(wire::Empty {}),
            suggested_position_mm: wire::OptionalPlanarPosition::Value(vec![
                plate.wipe_tower.as_ref().unwrap().position_mm[0].get(),
                plate.wipe_tower.as_ref().unwrap().position_mm[1].get(),
            ]),
            suggested_rotation_deg: wire::OptionalFinite::Value(
                plate.wipe_tower.as_ref().unwrap().rotation_deg.get(),
            ),
            hardware_profile_label: opt_text(Some(profile.label)),
            envelope: wire::OptionalClearanceEnvelope::Value(profile.to_wire(Some(fp))),
        };
    }

    // Current placement is blocked, disabled, or excluded — search for a clear edge placement.
    if let Some(pick) = plan_best_placement(state, plate, &hf, profile, excluded_corners) {
        let status = if currently_enabled {
            wire::ShortPrimeTowerStatus::EnabledNeedsRelocation
        } else {
            wire::ShortPrimeTowerStatus::AvailableWithRelocation
        };
        let (blocking_ids, deficit, reason) = match current_check {
            Some((_, _, ref check)) if !check.clear => (
                check.blocking_object_ids.clone(),
                wire::OptionalFinite::Value(check.deficit_mm),
                Some(check.reason),
            ),
            _ => (
                Vec::new(),
                wire::OptionalFinite::Absent(wire::Empty {}),
                None,
            ),
        };
        return wire::ShortPrimeTowerEvaluation {
            status,
            reason_code: opt_text(reason),
            plate_id: plate_id.to_vec(),
            blocking_object_ids: blocking_ids,
            clearance_deficit_mm: deficit,
            suggested_position_mm: wire::OptionalPlanarPosition::Value(vec![pick.x_mm, pick.y_mm]),
            suggested_rotation_deg: wire::OptionalFinite::Value(pick.rotation_deg),
            hardware_profile_label: opt_text(Some(profile.label)),
            envelope: wire::OptionalClearanceEnvelope::Value(profile.to_wire(Some(pick.footprint))),
        };
    }

    // No legal clear placement exists anywhere on the plate.
    let (blocking_ids, deficit, reason, fp_opt) = match current_check {
        Some((fp, _, check)) => (
            check.blocking_object_ids,
            check.deficit_mm,
            check.reason,
            Some(fp),
        ),
        None => {
            let fallback_fp = conservative_tower_footprint(
                state,
                plate,
                profile.bed_rect_mm.x_min + 10.0,
                profile.bed_rect_mm.y_min + 10.0,
                0.0,
            );
            let check = evaluate_candidate(&hf, profile, fallback_fp, z_offset);
            (
                check.blocking_object_ids,
                check.deficit_mm,
                check.reason,
                Some(fallback_fp),
            )
        }
    };

    wire::ShortPrimeTowerEvaluation {
        status: if currently_enabled {
            wire::ShortPrimeTowerStatus::EnabledBlocked
        } else {
            wire::ShortPrimeTowerStatus::Blocked
        },
        reason_code: opt_text(Some(reason)),
        plate_id: plate_id.to_vec(),
        blocking_object_ids: blocking_ids,
        clearance_deficit_mm: wire::OptionalFinite::Value(deficit),
        suggested_position_mm: wire::OptionalPlanarPosition::Absent(wire::Empty {}),
        suggested_rotation_deg: wire::OptionalFinite::Absent(wire::Empty {}),
        hardware_profile_label: opt_text(Some(profile.label)),
        envelope: wire::OptionalClearanceEnvelope::Value(profile.to_wire(fp_opt)),
    }
}

fn config_map_to_json_units(value: &Value) -> Vec<u16> {
    let mut bytes = Vec::new();
    let _ = value.write_canonical(&mut bytes);
    String::from_utf8_lossy(&bytes).encode_utf16().collect()
}

/// Top-level wire entry point (`ShortPrimeTowerRequest` -> `ShortPrimeTowerReply`).
pub fn short_prime_tower_wire(
    state: &ProjectState,
    assets: &AssetRepository,
    request: &wire::ShortPrimeTowerRequest,
) -> wire::ShortPrimeTowerReply {
    let snapshot = assets.capture_internal();
    match request {
        wire::ShortPrimeTowerRequest::Evaluate(req) => wire::ShortPrimeTowerReply::Evaluation(
            evaluate_plate(state, &snapshot, &req.plate_id, &req.excluded_corners),
        ),
        wire::ShortPrimeTowerRequest::PlanEnable(req) => {
            let eval = evaluate_plate(state, &snapshot, &req.plate_id, &req.excluded_corners);
            let can_enable = matches!(
                eval.status,
                wire::ShortPrimeTowerStatus::Available
                    | wire::ShortPrimeTowerStatus::AvailableWithRelocation
                    | wire::ShortPrimeTowerStatus::EnabledSafe
                    | wire::ShortPrimeTowerStatus::EnabledNeedsRelocation
            );
            if !can_enable {
                let code = match &eval.reason_code {
                    wire::OptionalText::Value(u) => u.clone(),
                    wire::OptionalText::Absent(_) => "blocked".encode_utf16().collect(),
                };
                return wire::ShortPrimeTowerReply::Refused(wire::ShortPrimeTowerRefusedReply {
                    code,
                    evaluation: eval,
                });
            }
            let Some(plate) = crate::ids::PlateId::try_from_utf16(req.plate_id.clone())
                .ok()
                .and_then(|pid| find_plate(state, &pid))
            else {
                return wire::ShortPrimeTowerReply::Refused(wire::ShortPrimeTowerRefusedReply {
                    code: "unknown_plate".encode_utf16().collect(),
                    evaluation: eval,
                });
            };
            let pos = match &eval.suggested_position_mm {
                wire::OptionalPlanarPosition::Value(p) if p.len() == 2 => p.clone(),
                _ => plate
                    .wipe_tower
                    .as_deref()
                    .map(|t| vec![t.position_mm[0].get(), t.position_mm[1].get()])
                    .unwrap_or_else(|| vec![25.0, 25.0]),
            };
            let rot = match &eval.suggested_rotation_deg {
                wire::OptionalFinite::Value(r) => *r,
                _ => plate
                    .wipe_tower
                    .as_deref()
                    .map_or(0.0, |t| t.rotation_deg.get()),
            };
            let filament_id = match plate
                .wipe_tower
                .as_deref()
                .and_then(|t| t.filament_id.as_ref())
            {
                Some(id) => wire::OptionalId::Value(id.as_utf16().to_vec()),
                None => wire::OptionalId::Absent(wire::Empty {}),
            };
            let mut commands = vec![wire::Command::SetPlateWipeTower(wire::SetPlateWipeTower {
                plate_id: req.plate_id.clone(),
                wipe_tower: wire::OptionalWipeTower::Value(wire::WipeTowerInput {
                    enabled: true,
                    position_mm: pos,
                    rotation_deg: rot,
                    filament_id,
                    no_sparse_layers: wire::PatchFlag::Value(true),
                }),
                label: wire::OptionalText::Value(
                    "Enable Short Prime Tower".encode_utf16().collect(),
                ),
            })];
            if needs_independent_support_layer_height_fix(state, plate) {
                let inherited = state
                    .settings_base_config
                    .as_ref()
                    .unwrap_or(&state.config)
                    .value();
                let mut overrides = match state.settings_overrides.as_ref().map(|c| c.value()) {
                    Some(Value::Object(map)) => map.clone(),
                    _ => BTreeMap::new(),
                };
                overrides.insert(
                    u16_key("independent_support_layer_height"),
                    Value::String("0".encode_utf16().collect()),
                );
                commands.push(wire::Command::SetProjectSettingsOverrides(
                    wire::SetProjectSettingsOverrides {
                        guard: req.guard.clone(),
                        inherited_config_json: config_map_to_json_units(inherited),
                        overrides_json: config_map_to_json_units(&Value::Object(overrides)),
                    },
                ));
            }
            wire::ShortPrimeTowerReply::Plan(wire::ShortPrimeTowerPlannedReply {
                evaluation: eval,
                commands,
                undo_label: "Enable Short Prime Tower (No Sparse Layers)"
                    .encode_utf16()
                    .collect(),
            })
        }
        wire::ShortPrimeTowerRequest::PlanDisable(req) => {
            let eval = evaluate_plate(state, &snapshot, &req.plate_id, &[]);
            let Some(plate) = crate::ids::PlateId::try_from_utf16(req.plate_id.clone())
                .ok()
                .and_then(|pid| find_plate(state, &pid))
            else {
                return wire::ShortPrimeTowerReply::Refused(wire::ShortPrimeTowerRefusedReply {
                    code: "unknown_plate".encode_utf16().collect(),
                    evaluation: eval,
                });
            };
            let wt = plate.wipe_tower.as_deref();
            let cmd = wire::Command::SetPlateWipeTower(wire::SetPlateWipeTower {
                plate_id: req.plate_id.clone(),
                wipe_tower: wire::OptionalWipeTower::Value(wire::WipeTowerInput {
                    enabled: wt.is_none_or(|t| t.enabled),
                    position_mm: wt
                        .map(|t| vec![t.position_mm[0].get(), t.position_mm[1].get()])
                        .unwrap_or_else(|| vec![25.0, 25.0]),
                    rotation_deg: wt.map_or(0.0, |t| t.rotation_deg.get()),
                    filament_id: match wt.and_then(|t| t.filament_id.as_ref()) {
                        Some(id) => wire::OptionalId::Value(id.as_utf16().to_vec()),
                        None => wire::OptionalId::Absent(wire::Empty {}),
                    },
                    no_sparse_layers: wire::PatchFlag::Value(false),
                }),
                label: wire::OptionalText::Value(
                    "Use Full-Height Prime Tower".encode_utf16().collect(),
                ),
            });
            wire::ShortPrimeTowerReply::Plan(wire::ShortPrimeTowerPlannedReply {
                evaluation: eval,
                commands: vec![cmd],
                undo_label: "Use Full-Height Prime Tower".encode_utf16().collect(),
            })
        }
    }
}

/// Evaluates the 8 canonical bed corners and edge midpoints against the exact
/// 1.0 mm triangle-rasterized `PlateHeightfield` for a standard prime tower
/// footprint. Used by Easy-Release Support Interface when coarse 2D AABB
/// placement reports overlap on concave, curved, or diagonal models that leave
/// genuinely empty corners on the build plate.
pub(crate) fn find_mesh_clear_wipe_tower_position(
    state: &ProjectState,
    assets: &AssetSnapshot,
    plate: &ProjectPlate,
) -> Option<([f64; 2], f64)> {
    let bed_arr = super::wipe_tower::printable_area(merged_config(state, plate, "printable_area"))
        .or_else(|| {
            resolve_hardware_profile(state, plate).ok().map(|p| {
                [
                    p.bed_rect_mm.x_min,
                    p.bed_rect_mm.y_min,
                    p.bed_rect_mm.x_max,
                    p.bed_rect_mm.y_max,
                ]
            })
        })?;
    let bed = Rect {
        x_min: bed_arr[0],
        y_min: bed_arr[1],
        x_max: bed_arr[2],
        y_max: bed_arr[3],
    };
    let exclude_rect =
        super::wipe_tower::printable_area(merged_config(state, plate, "bed_exclude_area")).map(
            |r| Rect {
                x_min: r[0],
                y_min: r[1],
                x_max: r[2],
                y_max: r[3],
            },
        );
    let (width_mm, margin_mm) = crate::slicing::preflight::wipe_tower_footprint(state, plate);
    let tower_w = width_mm.max(1.0);
    let tower_d = tower_w;
    let margin = margin_mm.max(0.0);
    let safety_mm = 5.0;
    let span_w = tower_w + 2.0 * margin;
    let span_d = tower_d + 2.0 * margin;
    let inset = 1.0_f64;
    let slack_x = (bed.x_max - bed.x_min - span_w).max(0.0);
    let slack_y = (bed.y_max - bed.y_min - span_d).max(0.0);
    if bed.x_max - bed.x_min < span_w || bed.y_max - bed.y_min < span_d {
        return None;
    }
    let min_x = bed.x_min + inset.min(slack_x);
    let max_x = bed.x_min + (slack_x - inset).max(0.0);
    let min_y = bed.y_min + inset.min(slack_y);
    let max_y = bed.y_min + (slack_y - inset).max(0.0);

    let hf = PlateHeightfield::build(state, assets, plate, bed).ok()?;
    let mid_x = bed.x_min + slack_x / 2.0;
    let mid_y = bed.y_min + slack_y / 2.0;
    let candidates = [
        (min_x, max_y), // back-left
        (max_x, max_y), // back-right
        (min_x, min_y), // front-left
        (max_x, min_y), // front-right
        (mid_x, max_y), // back-mid
        (mid_x, min_y), // front-mid
        (min_x, mid_y), // left-mid
        (max_x, mid_y), // right-mid
    ];

    let mut best: Option<([f64; 2], f64)> = None;
    for (fx, fy) in candidates {
        let fp = Rect {
            x_min: fx,
            y_min: fy,
            x_max: fx + span_w,
            y_max: fy + span_d,
        };
        if let Some(ex) = exclude_rect {
            let ex_dx = (fp.x_min - ex.x_max).max(ex.x_min - fp.x_max);
            let ex_dy = (fp.y_min - ex.y_max).max(ex.y_min - fp.y_max);
            if ex_dx.max(ex_dy) < 0.0 {
                continue;
            }
        }
        let guard = Rect {
            x_min: fp.x_min - safety_mm,
            y_min: fp.y_min - safety_mm,
            x_max: fp.x_max + safety_mm,
            y_max: fp.y_max + safety_mm,
        };
        let mut min_clearance = f64::INFINITY;
        let mut collides = false;
        'scan: for row in 0..hf.rows {
            if hf.row_max_z[row] <= 0.0 {
                continue;
            }
            let cy0 = bed.y_min + (row as f64) * CELL_MM;
            let cy1 = cy0 + CELL_MM;
            let dy = (guard.y_min - cy1).max(cy0 - guard.y_max);
            let base = row * hf.cols;
            for col in 0..hf.cols {
                if hf.max_z[base + col] <= 0.0 {
                    continue;
                }
                let cx0 = bed.x_min + (col as f64) * CELL_MM;
                let cx1 = cx0 + CELL_MM;
                let dx = (guard.x_min - cx1).max(cx0 - guard.x_max);
                let gap = dx.max(dy);
                if gap < 0.0 {
                    collides = true;
                    break 'scan;
                }
                if gap < min_clearance {
                    min_clearance = gap;
                }
            }
        }
        if collides {
            continue;
        }
        let clearance = if min_clearance.is_finite() {
            min_clearance
        } else {
            (bed.x_max - bed.x_min).max(bed.y_max - bed.y_min)
        };
        let pos = [fx + margin, fy + margin];
        match best {
            None => best = Some((pos, clearance)),
            Some((_, best_c)) if clearance > best_c + 5.0 => best = Some((pos, clearance)),
            _ => {}
        }
    }
    best
}
