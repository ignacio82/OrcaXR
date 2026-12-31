//! Single-authority Easy-Release Support Interface planner, material taxonomy,
//! thermal/nozzle compatibility checks, wipe-tower preconditions, and stateless
//! drift evaluator (`orcaxr-project::supports::interface`).
//!
//! All user-facing text lives in the platform UI l10n tables; this module emits
//! deterministic machine status, warning, conflict, and impact codes alongside
//! bounded wire commands (`SyncPhysicalFilaments`, `SetProjectSettingsOverrides`,
//! `SetScopedOverrides`, `SetPlateWipeTower`).

use crate::assets::AssetRepository;
use crate::filaments::usage::layer_event_filament_id;
use crate::js_math;
use crate::js_math::convert::{json_stringify, trim_utf16, utf16_number};
use crate::model::{
    ConfigMap, GcodeScope, PhysicalFilament, ProjectObject, ProjectPlate, ProjectState, VolumeRole,
};
use crate::placement::{bounds_with, wipe_tower};
use crate::settings::catalog::{
    MatchedCatalogFilament, ProfileCatalog, contains_word_phrase_ci, is_breakaway_support_text,
};
use crate::settings::{ConfigResolutionRequest, SettingScope, resolve_config};
use orcaxr_contracts::canonical::Value;
use orcaxr_contracts::project_intent_types as wire;
use std::collections::{BTreeMap, BTreeSet};

/// Project-only managed support-interface keys (always written at Project scope).
pub const MANAGED_PROJECT_KEYS: &[(&str, &str)] = &[("independent_support_layer_height", "0")];

/// Managed support-interface keys written at Project or Object scope.
pub const MANAGED_INTERFACE_KEYS: &[&str] = &[
    "enable_support",
    "support_filament",
    "support_interface_filament",
    "support_top_z_distance",
    "support_bottom_z_distance",
    "support_interface_spacing",
    "support_bottom_interface_spacing",
    "support_interface_top_layers",
    "support_interface_bottom_layers",
    "support_interface_pattern",
];

/// Pinned `libslic3r` enum values referenced by static policy (verified against
/// `web/src/settings/generated/engine-options.schema.json` in tests).
pub const SUPPORT_INTERFACE_PATTERN_INTERLACED: &str = "rectilinear_interlaced";
pub const PRINT_SEQUENCE_BY_OBJECT: &str = "by object";
pub const SUPPORT_TYPE_NORMAL_MANUAL: &str = "normal(manual)";
pub const SUPPORT_TYPE_TREE_MANUAL: &str = "tree(manual)";

const DEFAULT_LAYER_HEIGHT_MM: f64 = 0.20;
const MAX_BED_TEMP_DELTA_C: f64 = 35.0;
const SMALL_NOZZLE_THRESHOLD_MM: f64 = 0.25;
const NOZZLE_MISMATCH_EPS_MM: f64 = 1e-4;
const MAX_TOOL_COUNT: usize = 64;

fn u(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

fn s(units: &[u16]) -> String {
    String::from_utf16_lossy(units)
}

fn opt_text(v: &wire::OptionalText) -> Option<String> {
    match v {
        wire::OptionalText::Value(units) => Some(s(units)),
        wire::OptionalText::Absent(_) => None,
    }
}

fn to_opt_text(value: Option<&str>) -> wire::OptionalText {
    match value {
        Some(text) => wire::OptionalText::Value(u(text)),
        None => wire::OptionalText::Absent(wire::Empty {}),
    }
}

fn to_opt_counter(value: Option<u64>) -> wire::OptionalCounter {
    match value {
        Some(n) => wire::OptionalCounter::Value(n),
        None => wire::OptionalCounter::Absent(wire::Empty {}),
    }
}

fn to_opt_id(value: Option<&[u16]>) -> wire::OptionalId {
    match value {
        Some(units) => wire::OptionalId::Value(units.to_vec()),
        None => wire::OptionalId::Absent(wire::Empty {}),
    }
}

/// Sanitize untrusted Moonraker strings: strip control chars, collapse
/// whitespace, trim, and cap to 64 Unicode scalar values.
pub fn safe_label(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_space = true;
    for ch in raw.chars() {
        if ch.is_control() {
            continue;
        }
        if ch.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
        if out.chars().count() >= 64 {
            break;
        }
    }
    out.trim().to_owned()
}

// ---------------------------------------------------------------------------
// Material Taxonomy & Thermal Tiers
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum MaterialFamily {
    Pla,
    Petg,
    Abs,
    Asa,
    Pc,
    Pa,
    Pva,
    Bvoh,
    Hips,
    Other,
}

impl MaterialFamily {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pla => "PLA",
            Self::Petg => "PETG",
            Self::Abs => "ABS",
            Self::Asa => "ASA",
            Self::Pc => "PC",
            Self::Pa => "PA",
            Self::Pva => "PVA",
            Self::Bvoh => "BVOH",
            Self::Hips => "HIPS",
            Self::Other => "Other",
        }
    }

    pub fn is_model_polymer(self) -> bool {
        matches!(
            self,
            Self::Pla | Self::Petg | Self::Abs | Self::Asa | Self::Pc | Self::Pa
        )
    }

    fn default_bed_temp_c(self) -> f64 {
        match self {
            Self::Pla | Self::Pva | Self::Bvoh => 60.0,
            Self::Petg => 75.0,
            Self::Abs | Self::Asa | Self::Hips => 100.0,
            Self::Pc => 110.0,
            Self::Pa => 90.0,
            Self::Other => 60.0,
        }
    }

    fn default_vitrification_c(self) -> f64 {
        match self {
            Self::Pla => 55.0,
            Self::Petg => 70.0,
            Self::Abs | Self::Asa => 100.0,
            Self::Pc => 110.0,
            Self::Pa => 80.0,
            Self::Pva | Self::Bvoh => 45.0,
            Self::Hips => 90.0,
            Self::Other => 60.0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TempTier {
    LowTemp,
    HighLowCompatible,
    HighTemp,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum SupportMaterialClass {
    Bvoh,
    Pva,
    Hips,
    BreakawayForPla,
    GenericSoluble,
    DedicatedSupportUnknownTarget(Vec<MaterialFamily>),
    Polymer(MaterialFamily),
    Unknown,
}

impl SupportMaterialClass {
    fn family_label(&self) -> &'static str {
        match self {
            Self::Bvoh => "BVOH",
            Self::Pva => "PVA",
            Self::Hips => "HIPS",
            Self::BreakawayForPla => "BreakawayForPla",
            Self::GenericSoluble => "GenericSoluble",
            Self::DedicatedSupportUnknownTarget(_) => "DedicatedSupport",
            Self::Polymer(f) => f.as_str(),
            Self::Unknown => "UNKNOWN",
        }
    }

    fn temp_tier(&self) -> Option<TempTier> {
        match self {
            Self::Bvoh
            | Self::Pva
            | Self::BreakawayForPla
            | Self::GenericSoluble
            | Self::Polymer(MaterialFamily::Pla | MaterialFamily::Pva | MaterialFamily::Bvoh) => {
                Some(TempTier::LowTemp)
            }
            Self::Hips | Self::Polymer(MaterialFamily::Petg | MaterialFamily::Hips) => {
                Some(TempTier::HighLowCompatible)
            }
            Self::Polymer(
                MaterialFamily::Abs | MaterialFamily::Asa | MaterialFamily::Pc | MaterialFamily::Pa,
            ) => Some(TempTier::HighTemp),
            Self::DedicatedSupportUnknownTarget(targets) => {
                if targets.contains(&MaterialFamily::Pla) {
                    Some(TempTier::LowTemp)
                } else if targets.contains(&MaterialFamily::Petg) {
                    Some(TempTier::HighLowCompatible)
                } else if targets.iter().any(|t| {
                    matches!(
                        t,
                        MaterialFamily::Abs
                            | MaterialFamily::Asa
                            | MaterialFamily::Pc
                            | MaterialFamily::Pa
                    )
                }) {
                    Some(TempTier::HighTemp)
                } else {
                    None
                }
            }
            Self::Polymer(MaterialFamily::Other) | Self::Unknown => None,
        }
    }

    fn default_bed_temp_c(&self) -> f64 {
        match self {
            Self::Bvoh | Self::Pva | Self::BreakawayForPla | Self::GenericSoluble => 60.0,
            Self::Hips => 100.0,
            Self::Polymer(f) => f.default_bed_temp_c(),
            Self::DedicatedSupportUnknownTarget(_) | Self::Unknown => 60.0,
        }
    }

    fn default_vitrification_c(&self) -> f64 {
        match self {
            Self::Bvoh | Self::Pva | Self::GenericSoluble => 45.0,
            Self::BreakawayForPla => 55.0,
            Self::Hips => 90.0,
            Self::Polymer(f) => f.default_vitrification_c(),
            Self::DedicatedSupportUnknownTarget(_) | Self::Unknown => 55.0,
        }
    }

    fn is_dedicated_support(&self) -> bool {
        matches!(
            self,
            Self::Bvoh
                | Self::Pva
                | Self::Hips
                | Self::BreakawayForPla
                | Self::GenericSoluble
                | Self::DedicatedSupportUnknownTarget(_)
        )
    }

    fn is_moisture_sensitive(&self) -> bool {
        matches!(
            self,
            Self::Pva | Self::Bvoh | Self::Polymer(MaterialFamily::Petg)
        )
    }

    fn removal_method(&self) -> wire::SupportRemovalMethod {
        match self {
            Self::Bvoh | Self::Pva | Self::GenericSoluble => {
                wire::SupportRemovalMethod::WaterSoluble
            }
            Self::Hips => wire::SupportRemovalMethod::SolventSoluble,
            Self::BreakawayForPla
            | Self::DedicatedSupportUnknownTarget(_)
            | Self::Polymer(_)
            | Self::Unknown => wire::SupportRemovalMethod::PeelOff,
        }
    }

    fn priority(&self) -> u64 {
        if self.is_dedicated_support() { 1 } else { 2 }
    }

    /// Whether this interface class releases cleanly from `model`.
    fn releases_from(&self, model: MaterialFamily) -> bool {
        match self {
            Self::Bvoh => matches!(model, MaterialFamily::Pla | MaterialFamily::Petg),
            Self::Pva | Self::BreakawayForPla | Self::GenericSoluble => {
                model == MaterialFamily::Pla
            }
            Self::Hips => matches!(model, MaterialFamily::Abs | MaterialFamily::Asa),
            Self::DedicatedSupportUnknownTarget(targets) => targets.contains(&model),
            Self::Polymer(MaterialFamily::Petg) => model == MaterialFamily::Pla,
            Self::Polymer(MaterialFamily::Pla) => model == MaterialFamily::Petg,
            _ => false,
        }
    }
}

pub fn normalize_material_family(raw: &str) -> MaterialFamily {
    let upper = raw.trim().to_ascii_uppercase();
    if upper.is_empty() || upper == "UNKNOWN" {
        return MaterialFamily::Other;
    }
    if upper.contains("BVOH") {
        MaterialFamily::Bvoh
    } else if upper.contains("PVA") {
        MaterialFamily::Pva
    } else if upper.contains("HIPS") {
        MaterialFamily::Hips
    } else if upper.contains("PETG") || upper.contains("PET-G") {
        MaterialFamily::Petg
    } else if upper.contains("PLA") {
        MaterialFamily::Pla
    } else if upper.contains("ASA") {
        MaterialFamily::Asa
    } else if upper.contains("ABS") {
        MaterialFamily::Abs
    } else if contains_word_phrase_ci(&upper, "pc")
        || upper.starts_with("PC-")
        || upper.starts_with("PC ")
    {
        MaterialFamily::Pc
    } else if contains_word_phrase_ci(&upper, "pa")
        || upper.starts_with("PA6")
        || upper.starts_with("PA12")
        || upper.contains("NYLON")
    {
        MaterialFamily::Pa
    } else {
        MaterialFamily::Other
    }
}

fn parse_dedicated_support_targets(text: &str) -> Vec<MaterialFamily> {
    let mut targets = Vec::new();
    let lower = text.to_ascii_lowercase();
    let Some(pos) = lower.find("for ") else {
        return targets;
    };
    let tail = &text[pos + 4..];
    if contains_word_phrase_ci(tail, "pla") {
        targets.push(MaterialFamily::Pla);
    }
    if contains_word_phrase_ci(tail, "petg") || contains_word_phrase_ci(tail, "pet-g") {
        targets.push(MaterialFamily::Petg);
    }
    if contains_word_phrase_ci(tail, "abs") {
        targets.push(MaterialFamily::Abs);
    }
    if contains_word_phrase_ci(tail, "asa") {
        targets.push(MaterialFamily::Asa);
    }
    if contains_word_phrase_ci(tail, "pa") || contains_word_phrase_ci(tail, "nylon") {
        targets.push(MaterialFamily::Pa);
    }
    if contains_word_phrase_ci(tail, "pc") {
        targets.push(MaterialFamily::Pc);
    }
    targets
}

fn is_petg_matte(family: MaterialFamily, texts: &[&str]) -> bool {
    family == MaterialFamily::Petg && texts.iter().any(|t| contains_word_phrase_ci(t, "matte"))
}

fn is_excluded_mutual_variant(family: MaterialFamily, texts: &[&str]) -> bool {
    match family {
        MaterialFamily::Pla => texts.iter().any(|t| {
            contains_word_phrase_ci(t, "matte")
                || contains_word_phrase_ci(t, "silk")
                || contains_word_phrase_ci(t, "cf")
                || t.to_ascii_uppercase().contains("PLA-CF")
        }),
        MaterialFamily::Petg => texts.iter().any(|t| {
            contains_word_phrase_ci(t, "translucent")
                || contains_word_phrase_ci(t, "cf")
                || t.to_ascii_uppercase().contains("PETG-CF")
        }),
        _ => false,
    }
}

fn classify_slot_material(
    material: &str,
    name: &str,
    preset_id: Option<&str>,
    material_raw: Option<&str>,
    sub_type: Option<&str>,
    is_support_flag: bool,
    is_soluble_flag: bool,
) -> SupportMaterialClass {
    let mut family = normalize_material_family(material);
    if family == MaterialFamily::Other
        && let Some(raw) = material_raw
    {
        family = normalize_material_family(raw);
    }
    if family == MaterialFamily::Other {
        family = normalize_material_family(name);
    }
    if family == MaterialFamily::Other
        && let Some(pid) = preset_id
    {
        family = normalize_material_family(pid);
    }

    // Ordered top-to-bottom per Design Doc §3:
    // 1. BVOH
    if family == MaterialFamily::Bvoh {
        return SupportMaterialClass::Bvoh;
    }
    // 2. PVA
    if family == MaterialFamily::Pva {
        return SupportMaterialClass::Pva;
    }
    // 3. HIPS
    if family == MaterialFamily::Hips {
        return SupportMaterialClass::Hips;
    }
    // 4. BreakawayForPla
    let breakaway_text = is_breakaway_support_text(name)
        || preset_id.is_some_and(is_breakaway_support_text)
        || material_raw.is_some_and(is_breakaway_support_text)
        || sub_type.is_some_and(is_breakaway_support_text);
    if (is_support_flag && !is_soluble_flag && family == MaterialFamily::Pla) || breakaway_text {
        return SupportMaterialClass::BreakawayForPla;
    }
    // 5. GenericSoluble
    if is_soluble_flag {
        return SupportMaterialClass::GenericSoluble;
    }
    // 6. DedicatedSupportUnknownTarget
    if is_support_flag {
        let mut combined = String::new();
        combined.push_str(name);
        if let Some(p) = preset_id {
            combined.push(' ');
            combined.push_str(p);
        }
        if let Some(r) = material_raw {
            combined.push(' ');
            combined.push_str(r);
        }
        let targets = parse_dedicated_support_targets(&combined);
        return SupportMaterialClass::DedicatedSupportUnknownTarget(targets);
    }
    // 7. Standard polymers
    if family != MaterialFamily::Other {
        return SupportMaterialClass::Polymer(family);
    }
    SupportMaterialClass::Unknown
}

fn tiers_compatible(a: TempTier, b: TempTier) -> bool {
    !matches!(
        (a, b),
        (TempTier::LowTemp, TempTier::HighTemp) | (TempTier::HighTemp, TempTier::LowTemp)
    )
}

// ---------------------------------------------------------------------------
// Config Helpers
// ---------------------------------------------------------------------------

fn config_map_get<'a>(map: &'a ConfigMap, key: &str) -> Option<&'a Value> {
    match map.value() {
        Value::Object(entries) => entries.get(&u(key)),
        _ => None,
    }
}

fn config_lookup<'a>(
    resolved: Option<&crate::settings::ConfigView<'a>>,
    state: &'a ProjectState,
    plate: &'a ProjectPlate,
    object: Option<&'a ProjectObject>,
    key: &str,
) -> Option<&'a Value> {
    let ku = u(key);
    if let Some(view) = resolved
        && let Some(v) = view.get(&ku)
    {
        return Some(v);
    }
    if let Some(obj) = object
        && let Some(v) = config_map_get(&obj.config, key)
    {
        return Some(v);
    }
    if let Some(v) = config_map_get(&plate.config, key) {
        return Some(v);
    }
    if let Some(v) = config_map_get(&state.config, key) {
        return Some(v);
    }
    state
        .settings_base_config
        .as_ref()
        .and_then(|base| config_map_get(base, key))
}

fn value_as_bool(value: &Value) -> Option<bool> {
    match value {
        Value::Bool(b) => Some(*b),
        Value::Number(n) => Some(*n != 0.0),
        Value::String(text) => {
            let trimmed = trim_utf16(text);
            let st = s(trimmed);
            if st == "1" || st.eq_ignore_ascii_case("true") {
                Some(true)
            } else if st == "0" || st.eq_ignore_ascii_case("false") {
                Some(false)
            } else {
                None
            }
        }
        Value::Array(items) => items.first().and_then(value_as_bool),
        _ => None,
    }
}

fn value_as_f64(value: &Value) -> Option<f64> {
    match value {
        Value::Number(n) if n.is_finite() => Some(*n),
        Value::String(text) => {
            let trimmed = trim_utf16(text);
            let parsed = utf16_number(trimmed);
            (!trimmed.is_empty() && parsed.is_finite()).then_some(parsed)
        }
        Value::Array(items) => items.first().and_then(value_as_f64),
        _ => None,
    }
}

fn value_as_u64(value: &Value) -> Option<u64> {
    value_as_f64(value).and_then(|v| (v >= 0.0 && v.fract() == 0.0).then_some(v as u64))
}

fn value_as_string(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(s(trim_utf16(text))),
        Value::Array(items) => items.first().and_then(value_as_string),
        Value::Number(n) if n.is_finite() => Some(n.to_string()),
        Value::Bool(b) => Some(if *b { "1" } else { "0" }.to_owned()),
        _ => None,
    }
}

fn nozzle_diameters(state: &ProjectState, plate: &ProjectPlate) -> Vec<f64> {
    let val = config_lookup(None, state, plate, None, "nozzle_diameter");
    match val {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(value_as_f64)
            .filter(|v| *v > 0.0)
            .collect(),
        Some(Value::String(text)) => s(trim_utf16(text))
            .split([',', ';'])
            .filter_map(|part| part.trim().parse::<f64>().ok())
            .filter(|v| v.is_finite() && *v > 0.0)
            .collect(),
        Some(Value::Number(n)) if n.is_finite() && *n > 0.0 => vec![*n],
        _ => Vec::new(),
    }
}

/// Two-way Phase 1 hardware classifier:
/// `MultiHeadToolchanger`: `nozzle_diameter.len() >= 2 && single_extruder_multi_material == "0"`.
/// All other machines (including Elegoo Centauri Carbon and SEMM `.3mf`) are `UnsupportedHardware`.
pub fn classify_hardware(
    state: &ProjectState,
    plate: &ProjectPlate,
) -> wire::MachineSupportCapability {
    let nozzles = nozzle_diameters(state, plate);
    let semm = config_lookup(None, state, plate, None, "single_extruder_multi_material")
        .and_then(value_as_bool)
        .unwrap_or(false);
    if nozzles.len() >= 2 && !semm {
        wire::MachineSupportCapability::MultiHeadToolchanger
    } else {
        wire::MachineSupportCapability::UnsupportedHardware
    }
}

/// Shared effective extruder count helper (reused by `printability.rs`).
pub fn effective_extruder_count(state: &ProjectState, plate: &ProjectPlate) -> usize {
    let mut count = state.printer.tool_count.get().round().max(0.0) as usize;
    count = count.max(nozzle_diameters(state, plate).len());
    count
}

/// Whether `obj` has a non-zero `support_interface_filament` configured.
pub fn object_has_support_interface_configured(
    state: &ProjectState,
    plate: &ProjectPlate,
    obj: &ProjectObject,
) -> bool {
    let resolved = resolve_config(
        state,
        ConfigResolutionRequest {
            plate_id: &plate.id,
            object_id: Some(&obj.id),
            volume_id: None,
            layer_range_id: None,
        },
    )
    .ok();
    let view = resolved.as_ref().map(|r| &r.effective);
    config_lookup(view, state, plate, Some(obj), "support_interface_filament")
        .and_then(value_as_u64)
        .is_some_and(|slot| slot > 0)
}

/// Primary model polymer family for an object (used by Printability Audit's
/// Wave Overhangs PLA suppression check).
pub fn object_primary_material_family(
    state: &ProjectState,
    plate: &ProjectPlate,
    obj: &ProjectObject,
) -> MaterialFamily {
    let op = discover_object_polymers(state, plate, obj);
    if op.polymers.len() == 1 {
        op.polymers[0]
    } else if let Some(first) = op.model_slots.first() {
        first.base_family
    } else {
        MaterialFamily::Other
    }
}

fn active_bed_temp_key(state: &ProjectState, plate: &ProjectPlate) -> &'static str {
    let bed_type = config_lookup(None, state, plate, None, "curr_bed_type")
        .or_else(|| config_lookup(None, state, plate, None, "default_bed_type"))
        .and_then(value_as_string)
        .unwrap_or_default()
        .to_ascii_lowercase();
    if bed_type.contains("textured") {
        "textured_plate_temp"
    } else if bed_type.contains("engineering") || bed_type.contains("eng") {
        "eng_plate_temp"
    } else if bed_type.contains("cool") {
        "cool_plate_temp"
    } else if bed_type.contains("supertack") {
        "supertack_plate_temp"
    } else {
        "hot_plate_temp"
    }
}

fn config_pos_f64_at(map: &ConfigMap, key: &str, tool_index: Option<usize>) -> Option<f64> {
    let val = config_map_get(map, key)?;
    match val {
        Value::Array(items) => {
            if let Some(idx) = tool_index
                && let Some(item) = items.get(idx)
                && let Some(n) = value_as_f64(item)
                && n > 0.0
            {
                return Some(n);
            }
            items.first().and_then(value_as_f64).filter(|v| *v > 0.0)
        }
        other => value_as_f64(other).filter(|v| *v > 0.0),
    }
}

fn resolve_bed_temp_c(
    state: &ProjectState,
    plate: &ProjectPlate,
    config: Option<&ConfigMap>,
    tool_index: Option<usize>,
    class: &SupportMaterialClass,
) -> f64 {
    let active_key = active_bed_temp_key(state, plate);
    let keys = [active_key, "hot_plate_temp", "bed_temperature"];
    for key in keys {
        if let Some(cfg) = config
            && let Some(v) = config_pos_f64_at(cfg, key, None)
        {
            return v;
        }
        if let Some(v) = config_pos_f64_at(&state.config, key, tool_index) {
            return v;
        }
    }
    class.default_bed_temp_c()
}

fn resolve_vitrification_c(
    state: &ProjectState,
    config: Option<&ConfigMap>,
    tool_index: Option<usize>,
    class: &SupportMaterialClass,
) -> f64 {
    if let Some(cfg) = config
        && let Some(v) = config_pos_f64_at(cfg, "temperature_vitrification", None)
    {
        return v;
    }
    if let Some(v) = config_pos_f64_at(&state.config, "temperature_vitrification", tool_index) {
        return v;
    }
    class.default_vitrification_c()
}

fn resolve_nozzle_mm(
    state: &ProjectState,
    plate: &ProjectPlate,
    filament: Option<&PhysicalFilament>,
    tool_index: usize,
    matched: Option<&MatchedCatalogFilament>,
) -> Option<f64> {
    if let Some(f) = filament
        && let Some(n) = f.nozzle_diameter_mm.map(|v| v.get())
        && n.is_finite()
        && n > 0.0
    {
        return Some(n);
    }
    let nozzles = nozzle_diameters(state, plate);
    if let Some(&n) = nozzles.get(tool_index) {
        return Some(n);
    }
    if let Some(m) = matched
        && let Some(n) = m.nozzle_diameter_mm
    {
        return Some(n);
    }
    nozzles.first().copied()
}

// ---------------------------------------------------------------------------
// Internal Slot Representation
// ---------------------------------------------------------------------------

#[derive(Clone)]
struct ResolvedSlot {
    tool_id: u64, // 0-based
    slot: u64,    // 1-based
    filament_id: Option<Vec<u16>>,
    source: wire::SupportCandidateSource,
    adoptable: bool,
    matched_preset_id: Option<String>,
    matched_catalog: Option<MatchedCatalogFilament>,
    external_slot: Option<wire::MoonrakerFilamentSlot>,
    class: SupportMaterialClass,
    base_family: MaterialFamily,
    display_name: String,
    bed_temp_c: f64,
    vitrification_c: f64,
    nozzle_mm: Option<f64>,
    is_petg_matte: bool,
    is_excluded_variant: bool,
    unmatched_reason: Option<&'static str>,
}

fn build_physical_slot(
    state: &ProjectState,
    plate: &ProjectPlate,
    f: &PhysicalFilament,
) -> ResolvedSlot {
    let tool_id = f.tool_id.get().round().max(0.0) as u64;
    let material = s(f.material.units());
    let name = s(f.name.units());
    let preset_id = f.preset_id.as_ref().map(|p| s(p.units()));
    let is_support_flag = config_map_get(&f.config, "filament_is_support")
        .or_else(|| config_array_at(&state.config, "filament_is_support", tool_id as usize))
        .and_then(value_as_bool)
        .unwrap_or(false);
    let is_soluble_flag = config_map_get(&f.config, "filament_soluble")
        .or_else(|| config_array_at(&state.config, "filament_soluble", tool_id as usize))
        .and_then(value_as_bool)
        .unwrap_or(false);
    let class = classify_slot_material(
        &material,
        &name,
        preset_id.as_deref(),
        None,
        None,
        is_support_flag,
        is_soluble_flag,
    );
    let mut base_family = normalize_material_family(&material);
    if base_family == MaterialFamily::Other {
        base_family = normalize_material_family(&name);
    }
    if base_family == MaterialFamily::Other
        && let Some(pid) = preset_id.as_deref()
    {
        base_family = normalize_material_family(pid);
    }
    let texts: Vec<&str> = [
        Some(material.as_str()),
        Some(name.as_str()),
        preset_id.as_deref(),
    ]
    .into_iter()
    .flatten()
    .collect();
    let bed_temp_c = resolve_bed_temp_c(
        state,
        plate,
        Some(&f.config),
        Some(tool_id as usize),
        &class,
    );
    let vitrification_c =
        resolve_vitrification_c(state, Some(&f.config), Some(tool_id as usize), &class);
    let nozzle_mm = resolve_nozzle_mm(state, plate, Some(f), tool_id as usize, None);
    let display = safe_label(if !name.trim().is_empty() {
        &name
    } else {
        &material
    });
    let is_petg_matte_flag = is_petg_matte(base_family, &texts);
    let is_excluded_variant_flag = is_excluded_mutual_variant(base_family, &texts);
    ResolvedSlot {
        tool_id,
        slot: tool_id + 1,
        filament_id: Some(f.id.as_utf16().to_vec()),
        source: wire::SupportCandidateSource::InProject,
        adoptable: true,
        matched_preset_id: preset_id,
        matched_catalog: None,
        external_slot: None,
        class,
        base_family,
        display_name: display,
        bed_temp_c,
        vitrification_c,
        nozzle_mm,
        is_petg_matte: is_petg_matte_flag,
        is_excluded_variant: is_excluded_variant_flag,
        unmatched_reason: None,
    }
}

fn config_array_at<'a>(map: &'a ConfigMap, key: &str, idx: usize) -> Option<&'a Value> {
    match config_map_get(map, key)? {
        Value::Array(items) => items.get(idx),
        other if idx == 0 => Some(other),
        _ => None,
    }
}

fn build_external_slot(
    state: &ProjectState,
    plate: &ProjectPlate,
    catalog: Option<&ProfileCatalog>,
    ext: &wire::MoonrakerFilamentSlot,
) -> Option<ResolvedSlot> {
    if ext.slot_index >= MAX_TOOL_COUNT as u64 {
        return None;
    }
    let material = s(&ext.material);
    let material_trimmed = material.trim();
    if material_trimmed.is_empty() || material_trimmed.eq_ignore_ascii_case("UNKNOWN") {
        return None;
    }
    let sub_type = opt_text(&ext.sub_type);
    let vendor_owned = s(&ext.vendor);
    let vendor = (!vendor_owned.trim().is_empty()).then_some(vendor_owned);
    let material_raw = opt_text(&ext.material_raw);
    let matched = catalog.and_then(|c| c.match_filament_for_project(state, ext));
    let matched_preset_id = matched.as_ref().map(|m| m.preset_id.clone());
    let matched_name = matched.as_ref().map(|m| m.preset_name.clone());
    let is_support_flag = matched
        .as_ref()
        .and_then(|m| config_map_get(&m.config, "filament_is_support"))
        .and_then(value_as_bool)
        .unwrap_or(false);
    let is_soluble_flag = matched
        .as_ref()
        .and_then(|m| config_map_get(&m.config, "filament_soluble"))
        .and_then(value_as_bool)
        .unwrap_or(false);

    let fallback_name = {
        let mut parts: Vec<&str> = Vec::new();
        if let Some(v) = vendor.as_deref()
            && !v.trim().is_empty()
        {
            parts.push(v.trim());
        }
        parts.push(material_trimmed);
        if let Some(st) = sub_type.as_deref()
            && !st.trim().is_empty()
        {
            parts.push(st.trim());
        }
        parts.join(" ")
    };
    let name_for_class = matched_name.as_deref().unwrap_or(&fallback_name);
    let class = classify_slot_material(
        material_trimmed,
        name_for_class,
        matched_preset_id.as_deref(),
        material_raw.as_deref(),
        sub_type.as_deref(),
        is_support_flag,
        is_soluble_flag,
    );
    let mut base_family = normalize_material_family(material_trimmed);
    if base_family == MaterialFamily::Other
        && let Some(raw) = material_raw.as_deref()
    {
        base_family = normalize_material_family(raw);
    }
    let texts: Vec<&str> = [
        Some(material_trimmed),
        Some(name_for_class),
        matched_preset_id.as_deref(),
        material_raw.as_deref(),
        sub_type.as_deref(),
    ]
    .into_iter()
    .flatten()
    .collect();
    let cfg = matched.as_ref().map(|m| &m.config);
    let bed_temp_c = resolve_bed_temp_c(state, plate, cfg, Some(ext.slot_index as usize), &class);
    let vitrification_c =
        resolve_vitrification_c(state, cfg, Some(ext.slot_index as usize), &class);
    let nozzle_mm = resolve_nozzle_mm(
        state,
        plate,
        None,
        ext.slot_index as usize,
        matched.as_ref(),
    );
    let adoptable = matched.is_some();
    let unmatched_reason = if adoptable {
        None
    } else {
        Some("UnmatchedCatalogPreset")
    };
    let is_petg_matte_flag = is_petg_matte(base_family, &texts);
    let is_excluded_variant_flag = is_excluded_mutual_variant(base_family, &texts);
    Some(ResolvedSlot {
        tool_id: ext.slot_index,
        slot: ext.slot_index + 1,
        filament_id: None,
        source: wire::SupportCandidateSource::PrinterUnsynced,
        adoptable,
        matched_preset_id,
        matched_catalog: matched,
        external_slot: Some(ext.clone()),
        class,
        base_family,
        display_name: safe_label(name_for_class),
        bed_temp_c,
        vitrification_c,
        nozzle_mm,
        is_petg_matte: is_petg_matte_flag,
        is_excluded_variant: is_excluded_variant_flag,
        unmatched_reason,
    })
}

fn collect_all_slots(
    state: &ProjectState,
    plate: &ProjectPlate,
    catalog: Option<&ProfileCatalog>,
    external_slots: &[wire::MoonrakerFilamentSlot],
) -> Vec<ResolvedSlot> {
    let extruder_limit = effective_extruder_count(state, plate).clamp(1, MAX_TOOL_COUNT);
    let mut slots: Vec<ResolvedSlot> = Vec::new();
    let mut occupied_tools = BTreeSet::new();
    for f in state.filaments.physical.iter() {
        if !f.enabled {
            continue;
        }
        let tool_id = f.tool_id.get().round().max(0.0) as u64;
        if (tool_id as usize) >= MAX_TOOL_COUNT {
            continue;
        }
        occupied_tools.insert(tool_id);
        slots.push(build_physical_slot(state, plate, f));
    }
    for ext in external_slots {
        if ext.present == wire::OptionalFlag::Value(false) {
            continue;
        }
        if (ext.slot_index as usize) >= extruder_limit {
            continue;
        }
        if occupied_tools.contains(&ext.slot_index) {
            continue;
        }
        if let Some(resolved) = build_external_slot(state, plate, catalog, ext) {
            occupied_tools.insert(resolved.tool_id);
            slots.push(resolved);
        }
    }
    slots.sort_by_key(|s| s.tool_id);
    slots
}

// ---------------------------------------------------------------------------
// Stateless Per-Object Polymer Discovery
// ---------------------------------------------------------------------------

fn collect_refinement_filament_ids(node: &Value, out: &mut BTreeSet<Vec<u16>>) {
    let Value::Object(fields) = node else {
        return;
    };
    let kind_key = u("kind");
    let Some(Value::String(kind)) = fields.get(&kind_key) else {
        return;
    };
    if kind.as_slice() == u("leaf").as_slice() {
        if let Some(Value::Object(st)) = fields.get(&u("state"))
            && matches!(st.get(&kind_key), Some(Value::String(k)) if k.as_slice() == u("assigned").as_slice())
            && let Some(Value::String(val)) = st.get(&u("value"))
            && !val.is_empty()
        {
            out.insert(val.clone());
        }
        return;
    }
    if kind.as_slice() == u("split").as_slice()
        && let Some(Value::Array(children)) = fields.get(&u("children"))
    {
        for child in children {
            collect_refinement_filament_ids(child, out);
        }
    }
}

fn expand_to_physical_filaments<'a>(
    state: &'a ProjectState,
    filament_id: &[u16],
    out: &mut Vec<&'a PhysicalFilament>,
) {
    if let Some(phys) = state
        .filaments
        .physical
        .iter()
        .find(|f| f.id.as_utf16() == filament_id)
    {
        out.push(phys);
        return;
    }
    if let Some(mixed) = state
        .filaments
        .mixed
        .iter()
        .find(|m| m.id.as_utf16() == filament_id)
    {
        for comp in mixed.components.iter() {
            if let Some(phys) = state
                .filaments
                .physical
                .iter()
                .find(|f| f.id == comp.filament_id)
            {
                out.push(phys);
            }
        }
    }
}

struct ObjectPolymers {
    object_id: Vec<u16>,
    model_slots: Vec<ResolvedSlot>,
    polymers: Vec<MaterialFamily>,
    primary_physical_id: Option<Vec<u16>>,
    has_manual_enforcers: bool,
}

fn discover_object_polymers(
    state: &ProjectState,
    plate: &ProjectPlate,
    obj: &ProjectObject,
) -> ObjectPolymers {
    let mut raw_ids: BTreeSet<Vec<u16>> = BTreeSet::new();
    let mut has_manual_enforcers = false;
    if let Some(fid) = obj.filament_id.as_ref() {
        raw_ids.insert(fid.as_utf16().to_vec());
    }
    for vol in obj.volumes.iter() {
        if vol.role == VolumeRole::SupportEnforcer {
            has_manual_enforcers = true;
        }
        if matches!(vol.role, VolumeRole::Model | VolumeRole::ParameterModifier)
            && let Some(fid) = vol.filament_id.as_ref()
        {
            raw_ids.insert(fid.as_utf16().to_vec());
        }
        if vol.role == VolumeRole::Model {
            vol.annotations
                .color
                .for_each_text_value(|_, val, non_empty| {
                    if non_empty {
                        raw_ids.insert(val.to_vec());
                    }
                });
            if let Some(refinement) = vol.annotations.refinement.as_ref()
                && let Some(color_ref) = refinement.get("color")
            {
                match color_ref {
                    crate::model::RefinementChannel::Compact(encoding) => {
                        encoding.visit_assigned_values(|pv| {
                            if let crate::facets::PaintValue::Text(val) = pv
                                && !val.is_empty()
                            {
                                raw_ids.insert(val.to_vec());
                            }
                        });
                    }
                    crate::model::RefinementChannel::Raw(raw) => {
                        if let Value::Object(color_enc) = raw.as_ref()
                            && let Some(Value::Array(splits)) = color_enc.get(&u("splits"))
                        {
                            for split in splits {
                                if let Value::Object(s_fields) = split
                                    && let Some(node) = s_fields.get(&u("node"))
                                {
                                    collect_refinement_filament_ids(node, &mut raw_ids);
                                }
                            }
                        }
                    }
                }
            }
            if !vol.annotations.support.is_empty() {
                has_manual_enforcers = true;
            }
        }
    }
    for range in obj.layer_ranges.iter() {
        if let Some(fid) = range.filament_id.as_ref() {
            raw_ids.insert(fid.as_utf16().to_vec());
        }
    }
    for entry in state.custom_gcode.iter() {
        if entry.scope == GcodeScope::Plate
            && entry.plate_id.as_ref() == Some(&plate.id)
            && let Some(event) = entry.layer_event.as_deref()
            && let Some(fid) = layer_event_filament_id(state, event)
        {
            raw_ids.insert(fid.to_vec());
        }
    }

    let mut physicals: Vec<&PhysicalFilament> = Vec::new();
    for fid in &raw_ids {
        expand_to_physical_filaments(state, fid, &mut physicals);
    }
    if physicals.is_empty()
        && let Some(default_phys) = state
            .filaments
            .physical
            .iter()
            .filter(|f| f.enabled)
            .min_by(|a, b| a.tool_id.get().total_cmp(&b.tool_id.get()))
    {
        physicals.push(default_phys);
    }

    let mut seen_phys = BTreeSet::new();
    let mut model_slots = Vec::new();
    let mut polymer_set = BTreeSet::new();
    for p in physicals {
        if seen_phys.insert(p.id.as_utf16().to_vec()) {
            let resolved = build_physical_slot(state, plate, p);
            if resolved.base_family != MaterialFamily::Other {
                polymer_set.insert(resolved.base_family);
            }
            model_slots.push(resolved);
        }
    }
    model_slots.sort_by_key(|sl| sl.tool_id);
    let primary_physical_id = obj
        .filament_id
        .as_ref()
        .and_then(|fid| {
            let mut tmp = Vec::new();
            expand_to_physical_filaments(state, fid.as_utf16(), &mut tmp);
            tmp.first().map(|p| p.id.as_utf16().to_vec())
        })
        .or_else(|| model_slots.first().and_then(|sl| sl.filament_id.clone()));

    ObjectPolymers {
        object_id: obj.id.as_utf16().to_vec(),
        model_slots,
        polymers: polymer_set.into_iter().collect(),
        primary_physical_id,
        has_manual_enforcers,
    }
}

// ---------------------------------------------------------------------------
// Pair Compatibility Check
// ---------------------------------------------------------------------------

struct PairEval {
    compatible: bool,
    blocked_reason: Option<&'static str>,
    venting_advisory: bool,
    variant_advisory: bool,
    small_nozzle_advisory: bool,
    mixed_nozzle_advisory: bool,
    moisture_advisory: bool,
}

fn evaluate_pair(model_slots: &[ResolvedSlot], candidate: &ResolvedSlot) -> PairEval {
    let mut res = PairEval {
        compatible: false,
        blocked_reason: None,
        venting_advisory: false,
        variant_advisory: false,
        small_nozzle_advisory: false,
        mixed_nozzle_advisory: false,
        moisture_advisory: candidate.class.is_moisture_sensitive(),
    };
    if model_slots.is_empty() {
        return res;
    }
    if matches!(
        candidate.class,
        SupportMaterialClass::DedicatedSupportUnknownTarget(ref t) if t.is_empty()
    ) {
        res.blocked_reason = Some("DedicatedSupportUnknownTarget");
        return res;
    }

    let Some(cand_tier) = candidate.class.temp_tier() else {
        return res;
    };

    for m in model_slots {
        // Cannot use the exact same toolhead as both model and support interface.
        if m.tool_id == candidate.tool_id {
            return res;
        }
        // Check PETG Matte hard block on PLA.
        if (m.base_family == MaterialFamily::Pla && candidate.is_petg_matte)
            || (m.is_petg_matte && candidate.base_family == MaterialFamily::Pla)
        {
            res.blocked_reason = Some("PetgMatteBondingHazard");
            return res;
        }
        if !candidate.class.releases_from(m.base_family) {
            return res;
        }
        let Some(m_tier) = m.class.temp_tier() else {
            return res;
        };
        if !tiers_compatible(m_tier, cand_tier) {
            res.blocked_reason = Some("ThermalTierIncompatible");
            return res;
        }
        if (m.bed_temp_c - candidate.bed_temp_c).abs() > MAX_BED_TEMP_DELTA_C {
            res.blocked_reason = Some("BedTemperatureRangeIncompatible");
            return res;
        }
        // Bidirectional bed/vitrification check: libslic3r heats bed to max(m_bed, i_bed).
        let max_bed = js_math::max(m.bed_temp_c, candidate.bed_temp_c);
        let min_vit = js_math::min(m.vitrification_c, candidate.vitrification_c);
        if max_bed > min_vit {
            res.venting_advisory = true;
        }
        // Variant advisory for PLA ↔ PETG mutual pairs.
        if !candidate.class.is_dedicated_support()
            && (m.is_excluded_variant || candidate.is_excluded_variant)
        {
            res.variant_advisory = true;
        }
        // Nozzle checks.
        if m.nozzle_mm.is_some_and(|n| n <= SMALL_NOZZLE_THRESHOLD_MM)
            || candidate
                .nozzle_mm
                .is_some_and(|n| n <= SMALL_NOZZLE_THRESHOLD_MM)
        {
            res.small_nozzle_advisory = true;
        }
        if let (Some(mn), Some(cn)) = (m.nozzle_mm, candidate.nozzle_mm)
            && (mn - cn).abs() > NOZZLE_MISMATCH_EPS_MM
        {
            res.mixed_nozzle_advisory = true;
        }
    }

    if !candidate.adoptable {
        res.blocked_reason = candidate
            .unmatched_reason
            .or(Some("UnmatchedCatalogPreset"));
    }
    res.compatible = true;
    res
}

fn rank_candidates(
    model_slots: &[ResolvedSlot],
    all_slots: &[ResolvedSlot],
) -> Vec<(ResolvedSlot, PairEval)> {
    let mut ranked: Vec<(ResolvedSlot, PairEval)> = Vec::new();
    for slot in all_slots {
        let eval = evaluate_pair(model_slots, slot);
        if eval.compatible || eval.blocked_reason == Some("PetgMatteBondingHazard") {
            ranked.push((slot.clone(), eval));
        }
    }
    ranked.sort_by(|(a, ea), (b, eb)| {
        let a_selectable = ea.compatible && a.adoptable && ea.blocked_reason.is_none();
        let b_selectable = eb.compatible && b.adoptable && eb.blocked_reason.is_none();
        b_selectable
            .cmp(&a_selectable)
            .then_with(|| a.class.priority().cmp(&b.class.priority()))
            .then_with(|| {
                let sa = matches!(a.source, wire::SupportCandidateSource::InProject);
                let sb = matches!(b.source, wire::SupportCandidateSource::InProject);
                sb.cmp(&sa)
            })
            .then_with(|| a.tool_id.cmp(&b.tool_id))
    });
    ranked
}

fn to_wire_candidate(slot: &ResolvedSlot, eval: &PairEval) -> wire::SupportInterfaceCandidate {
    let adoptable = eval.compatible && slot.adoptable && eval.blocked_reason.is_none();
    wire::SupportInterfaceCandidate {
        slot: slot.slot,
        filament_id: to_opt_id(slot.filament_id.as_deref()),
        source: slot.source,
        adoptable,
        matched_preset_id: to_opt_text(slot.matched_preset_id.as_deref()),
        material_family: u(slot.class.family_label()),
        display_name: u(&slot.display_name),
        removal_method: slot.class.removal_method(),
        priority: slot.class.priority(),
        blocked_reason_code: to_opt_text(eval.blocked_reason),
    }
}

// ---------------------------------------------------------------------------
// Engine Preconditions & Active-State Inspection
// ---------------------------------------------------------------------------

struct EffectiveSupportState {
    enable_support: bool,
    support_filament: u64,
    interface_slot: u64,
    top_z: f64,
    bottom_z: f64,
    top_layers: u64,
    bottom_layers: u64,
    top_spacing: f64,
    bottom_spacing: f64,
    pattern: String,
    support_type: String,
    raft_layers: u64,
    wave_overhangs: bool,
    layer_height: f64,
    has_object_interface_override: bool,
}

fn resolve_object_support_state(
    state: &ProjectState,
    plate: &ProjectPlate,
    obj: &ProjectObject,
) -> EffectiveSupportState {
    let resolved = resolve_config(
        state,
        ConfigResolutionRequest {
            plate_id: &plate.id,
            object_id: Some(&obj.id),
            volume_id: None,
            layer_range_id: None,
        },
    )
    .ok();
    let view = resolved.as_ref().map(|r| &r.effective);
    let get = |k: &str| config_lookup(view, state, plate, Some(obj), k);

    let enable_support = get("enable_support")
        .and_then(value_as_bool)
        .unwrap_or(false);
    let support_filament = get("support_filament").and_then(value_as_u64).unwrap_or(0);
    let interface_slot = get("support_interface_filament")
        .and_then(value_as_u64)
        .unwrap_or(0);
    let layer_height = get("layer_height")
        .and_then(value_as_f64)
        .filter(|v| *v > 0.0)
        .unwrap_or(DEFAULT_LAYER_HEIGHT_MM);
    let top_z = get("support_top_z_distance")
        .and_then(value_as_f64)
        .unwrap_or(DEFAULT_LAYER_HEIGHT_MM);
    let bottom_z = get("support_bottom_z_distance")
        .and_then(value_as_f64)
        .unwrap_or(DEFAULT_LAYER_HEIGHT_MM);
    let top_layers = get("support_interface_top_layers")
        .and_then(value_as_u64)
        .unwrap_or(2);
    let bottom_layers = get("support_interface_bottom_layers")
        .and_then(value_as_u64)
        .unwrap_or(2);
    let top_spacing = get("support_interface_spacing")
        .and_then(value_as_f64)
        .unwrap_or(0.5);
    let bottom_spacing = get("support_bottom_interface_spacing")
        .and_then(value_as_f64)
        .unwrap_or(0.5);
    let pattern = get("support_interface_pattern")
        .and_then(value_as_string)
        .unwrap_or_default();
    let support_type = get("support_type")
        .and_then(value_as_string)
        .unwrap_or_default();
    let raft_layers = get("raft_layers").and_then(value_as_u64).unwrap_or(0);
    let wave_overhangs = get("wave_overhangs")
        .and_then(value_as_bool)
        .unwrap_or(false);
    let has_object_interface_override = MANAGED_INTERFACE_KEYS
        .iter()
        .any(|k| *k != "enable_support" && config_map_get(&obj.config, k).is_some());

    EffectiveSupportState {
        enable_support,
        support_filament,
        interface_slot,
        top_z,
        bottom_z,
        top_layers,
        bottom_layers,
        top_spacing,
        bottom_spacing,
        pattern,
        support_type,
        raft_layers,
        wave_overhangs,
        layer_height,
        has_object_interface_override,
    }
}

fn check_plate_engine_preconditions(
    state: &ProjectState,
    plate: &ProjectPlate,
    printable_objects: &[&ProjectObject],
    obj_states: &[EffectiveSupportState],
) -> Vec<(&'static str, Vec<Vec<u16>>)> {
    let mut issues: Vec<(&'static str, Vec<Vec<u16>>)> = Vec::new();
    let plate_resolved = resolve_config(
        state,
        ConfigResolutionRequest {
            plate_id: &plate.id,
            object_id: None,
            volume_id: None,
            layer_range_id: None,
        },
    )
    .ok();
    let pview = plate_resolved.as_ref().map(|r| &r.effective);

    if config_lookup(pview, state, plate, None, "use_relative_e_distances").and_then(value_as_bool)
        == Some(false)
    {
        issues.push(("UseRelativeEDistancesRequired", Vec::new()));
    }
    if printable_objects.len() > 1
        && config_lookup(pview, state, plate, None, "print_sequence")
            .and_then(value_as_string)
            .is_some_and(|v| v.eq_ignore_ascii_case(PRINT_SEQUENCE_BY_OBJECT))
    {
        issues.push(("PrintSequenceByObjectConflict", Vec::new()));
    }
    if config_lookup(pview, state, plate, None, "spiral_mode").and_then(value_as_bool) == Some(true)
    {
        issues.push(("SpiralModeConflict", Vec::new()));
    }

    // Mismatched layer_height or raft_layers across printable objects on plate.
    if let Some(first) = obj_states.first() {
        let mut mismatch_lh = false;
        let mut mismatch_raft = false;
        for st in obj_states.iter().skip(1) {
            if (st.layer_height - first.layer_height).abs() > 1e-4 {
                mismatch_lh = true;
            }
            if st.raft_layers != first.raft_layers {
                mismatch_raft = true;
            }
        }
        if mismatch_lh || mismatch_raft {
            issues.push(("MismatchedLayerHeightConflict", Vec::new()));
        }
    }

    // Variable layer height profile or layer_ranges overriding layer_height.
    let mut vlh_objects = Vec::new();
    for obj in printable_objects {
        let has_profile = obj
            .layer_height_profile
            .as_ref()
            .is_some_and(|p| !p.is_empty());
        let has_range_lh = obj
            .layer_ranges
            .iter()
            .any(|r| config_map_get(&r.config, "layer_height").is_some());
        if has_profile || has_range_lh {
            vlh_objects.push(obj.id.as_utf16().to_vec());
        }
    }
    if !vlh_objects.is_empty() {
        issues.push(("VariableLayerHeightConflict", vlh_objects));
    }

    // Raft and Wave Overhangs conflicts.
    let mut raft_objects = Vec::new();
    let mut wave_objects = Vec::new();
    for (obj, st) in printable_objects.iter().zip(obj_states.iter()) {
        if st.raft_layers > 0 {
            raft_objects.push(obj.id.as_utf16().to_vec());
        }
        if st.wave_overhangs {
            wave_objects.push(obj.id.as_utf16().to_vec());
        }
    }
    if !raft_objects.is_empty() {
        issues.push(("RaftWeldConflict", raft_objects));
    }
    if !wave_objects.is_empty() {
        issues.push(("WaveOverhangsConflict", wave_objects));
    }

    issues
}

fn find_plate<'a>(state: &'a ProjectState, plate_id: Option<&[u16]>) -> Option<&'a ProjectPlate> {
    let target = plate_id.unwrap_or_else(|| state.active_plate_id.as_utf16());
    state
        .plates
        .iter()
        .find(|p| p.id.as_utf16() == target)
        .map(std::sync::Arc::as_ref)
}

fn printable_objects_on(plate: &ProjectPlate) -> Vec<&ProjectObject> {
    plate
        .objects
        .iter()
        .filter(|obj| obj.instances.iter().any(|i| i.printable))
        .map(std::sync::Arc::as_ref)
        .collect()
}

fn diag(
    code: &str,
    severity: &str,
    target_slot: Option<u64>,
    object_ids: Vec<Vec<u16>>,
) -> wire::SupportInterfaceDiagnostic {
    wire::SupportInterfaceDiagnostic {
        code: u(code),
        severity: u(severity),
        target_slot: to_opt_counter(target_slot),
        object_ids: object_ids.into_iter().take(2048).collect(),
    }
}

fn push_unique_diag(
    list: &mut Vec<wire::SupportInterfaceDiagnostic>,
    item: wire::SupportInterfaceDiagnostic,
) {
    if list.len() >= 64 {
        return;
    }
    if !list
        .iter()
        .any(|d| d.code == item.code && d.target_slot == item.target_slot)
    {
        list.push(item);
    }
}

fn push_unique_label(list: &mut Vec<Vec<u16>>, text: &str, max_len: usize) {
    if list.len() >= max_len {
        return;
    }
    let encoded = u(text);
    if !list.contains(&encoded) {
        list.push(encoded);
    }
}

// ---------------------------------------------------------------------------
// Stateless Metadata Evaluation
// ---------------------------------------------------------------------------

/// Stateless metadata evaluation (`wipe_tower_clearance_mm: None`, zero mesh
/// decoding, `< 1 ms` on a 10-object painted plate).
pub fn evaluate_support_interface(
    state: &ProjectState,
    catalog: Option<&ProfileCatalog>,
    plate_id: Option<&[u16]>,
    external_slots: &[wire::MoonrakerFilamentSlot],
) -> wire::SupportInterfacePlanReport {
    let Some(plate) = find_plate(state, plate_id) else {
        return wire::SupportInterfacePlanReport {
            status: wire::SupportInterfaceStatus::EmptyPlate,
            customized: false,
            scope: wire::OptionalSupportInterfaceScope::Absent(wire::Empty {}),
            hardware_class: wire::MachineSupportCapability::UnsupportedHardware,
            groups: Vec::new(),
            skipped_objects: Vec::new(),
            eligible_uncovered_count: 0,
            warnings: Vec::new(),
            conflicts: Vec::new(),
            impact_codes: Vec::new(),
            wipe_tower_clearance_mm: wire::OptionalFinite::Absent(wire::Empty {}),
        };
    };

    let hardware_class = classify_hardware(state, plate);
    let printable = printable_objects_on(plate);
    if printable.is_empty() {
        return wire::SupportInterfacePlanReport {
            status: wire::SupportInterfaceStatus::EmptyPlate,
            customized: false,
            scope: wire::OptionalSupportInterfaceScope::Absent(wire::Empty {}),
            hardware_class,
            groups: Vec::new(),
            skipped_objects: Vec::new(),
            eligible_uncovered_count: 0,
            warnings: Vec::new(),
            conflicts: Vec::new(),
            impact_codes: Vec::new(),
            wipe_tower_clearance_mm: wire::OptionalFinite::Absent(wire::Empty {}),
        };
    }

    let all_slots = collect_all_slots(state, plate, catalog, external_slots);
    let obj_polymers: Vec<ObjectPolymers> = printable
        .iter()
        .map(|obj| discover_object_polymers(state, plate, obj))
        .collect();
    let obj_states: Vec<EffectiveSupportState> = printable
        .iter()
        .map(|obj| resolve_object_support_state(state, plate, obj))
        .collect();

    let mut warnings: Vec<wire::SupportInterfaceDiagnostic> = Vec::new();
    let mut conflicts: Vec<wire::SupportInterfaceDiagnostic> = Vec::new();
    let mut impact_codes: Vec<Vec<u16>> = Vec::new();
    let mut skipped_objects: Vec<wire::SupportInterfaceSkippedObject> = Vec::new();

    // Flag unknown-target dedicated support slots (non-blocking advisory).
    for slot in &all_slots {
        if matches!(
            slot.class,
            SupportMaterialClass::DedicatedSupportUnknownTarget(ref t) if t.is_empty()
        ) {
            push_unique_diag(
                &mut warnings,
                diag(
                    "DedicatedSupportUnknownTargetAdvisory",
                    "warning",
                    Some(slot.slot),
                    Vec::new(),
                ),
            );
        }
    }

    // Build polymer groups + skipped objects.
    // Key: group polymer label ("PLA", "PETG", or "PLA+PETG" when shared support exists).
    type PolymerGroupEntry = (
        Vec<Vec<u16>>,
        Vec<ResolvedSlot>,
        Option<u64>,
        Vec<(ResolvedSlot, PairEval)>,
    );
    let mut group_map: BTreeMap<String, PolymerGroupEntry> = BTreeMap::new();
    let mut eligible_object_ids: BTreeSet<Vec<u16>> = BTreeSet::new();

    for (idx, op) in obj_polymers.iter().enumerate() {
        let ranked = rank_candidates(&op.model_slots, &all_slots);
        let has_adoptable = ranked
            .iter()
            .any(|(sl, ev)| ev.compatible && sl.adoptable && ev.blocked_reason.is_none());

        if op.polymers.is_empty() {
            if skipped_objects.len() < 2048 {
                skipped_objects.push(wire::SupportInterfaceSkippedObject {
                    object_id: op.object_id.clone(),
                    reason_code: u("UnknownModelPolymer"),
                    polymers: Vec::new(),
                });
            }
            continue;
        }
        if op.polymers.len() > 1 && !has_adoptable {
            if skipped_objects.len() < 2048 {
                skipped_objects.push(wire::SupportInterfaceSkippedObject {
                    object_id: op.object_id.clone(),
                    reason_code: u("MultiPolymerNoSharedRelease"),
                    polymers: op.polymers.iter().map(|p| u(p.as_str())).take(16).collect(),
                });
            }
            continue;
        }

        let group_key = op
            .polymers
            .iter()
            .map(|p| p.as_str())
            .collect::<Vec<_>>()
            .join("+");
        let active_slot = (obj_states[idx].enable_support
            && obj_states[idx].interface_slot > 0
            && (obj_states[idx].top_z == 0.0 || obj_states[idx].bottom_z == 0.0))
            .then_some(obj_states[idx].interface_slot);
        if has_adoptable {
            eligible_object_ids.insert(op.object_id.clone());
        }

        let entry = group_map
            .entry(group_key)
            .or_insert_with(|| (Vec::new(), op.model_slots.clone(), active_slot, ranked));
        entry.0.push(op.object_id.clone());
        if entry.2.is_none() && active_slot.is_some() {
            entry.2 = active_slot;
        }
    }

    // Active zero-gap conflict checks across active-plate printable objects.
    let mut any_zero_gap = false;
    let mut any_active_interface_slot = false;
    let mut covered_count: usize = 0;
    let mut customized = false;
    let mut any_object_override = false;
    let mut any_manual_without_enforcers = false;
    let mut any_enforcer_on_plate = obj_polymers.iter().any(|op| op.has_manual_enforcers);
    if !any_enforcer_on_plate {
        any_enforcer_on_plate = plate.objects.iter().any(|o| {
            o.volumes
                .iter()
                .any(|v| v.role == VolumeRole::SupportEnforcer)
        });
    }

    for (idx, (obj, st)) in printable.iter().zip(obj_states.iter()).enumerate() {
        let op = &obj_polymers[idx];
        if st.has_object_interface_override {
            any_object_override = true;
        }
        let zero_gap = st.enable_support && (st.top_z == 0.0 || st.bottom_z == 0.0);
        if !zero_gap {
            continue;
        }
        any_zero_gap = true;
        if st.interface_slot > 0 {
            any_active_interface_slot = true;
        }

        if (st
            .support_type
            .eq_ignore_ascii_case(SUPPORT_TYPE_NORMAL_MANUAL)
            || st
                .support_type
                .eq_ignore_ascii_case(SUPPORT_TYPE_TREE_MANUAL))
            && !any_enforcer_on_plate
        {
            any_manual_without_enforcers = true;
        }

        // UnsupportedHardwareConflict
        if hardware_class == wire::MachineSupportCapability::UnsupportedHardware {
            push_unique_diag(
                &mut conflicts,
                diag(
                    "UnsupportedHardwareConflict",
                    "conflict",
                    (st.interface_slot > 0).then_some(st.interface_slot),
                    vec![obj.id.as_utf16().to_vec()],
                ),
            );
            continue;
        }

        // ZeroInterfaceLayersWeld
        if (st.top_z == 0.0 && st.top_layers == 0) || (st.bottom_z == 0.0 && st.bottom_layers == 0)
        {
            push_unique_diag(
                &mut conflicts,
                diag(
                    "ZeroInterfaceLayersWeld",
                    "conflict",
                    (st.interface_slot > 0).then_some(st.interface_slot),
                    vec![obj.id.as_utf16().to_vec()],
                ),
            );
            continue;
        }

        // SamePolymerZeroGap when interface_slot == 0 with 0mm Z-gap
        if st.interface_slot == 0 {
            push_unique_diag(
                &mut conflicts,
                diag(
                    "SamePolymerZeroGap",
                    "conflict",
                    None,
                    vec![obj.id.as_utf16().to_vec()],
                ),
            );
            continue;
        }

        // DanglingSupportSlot check (strict tool_id == slot - 1)
        let active_phys = state.filaments.physical.iter().find(|f| {
            f.enabled && (f.tool_id.get().round().max(0.0) as u64) + 1 == st.interface_slot
        });
        let Some(active_phys) = active_phys else {
            push_unique_diag(
                &mut conflicts,
                diag(
                    "DanglingSupportSlot",
                    "conflict",
                    Some(st.interface_slot),
                    vec![obj.id.as_utf16().to_vec()],
                ),
            );
            continue;
        };

        // Also check dangling support_filament if explicitly set > 0
        if st.support_filament > 0 {
            let support_body_exists = state.filaments.physical.iter().any(|f| {
                f.enabled && (f.tool_id.get().round().max(0.0) as u64) + 1 == st.support_filament
            });
            if !support_body_exists {
                push_unique_diag(
                    &mut conflicts,
                    diag(
                        "DanglingSupportSlot",
                        "conflict",
                        Some(st.support_filament),
                        vec![obj.id.as_utf16().to_vec()],
                    ),
                );
                continue;
            }
        }

        let iface_slot = build_physical_slot(state, plate, active_phys);
        let pair = evaluate_pair(&op.model_slots, &iface_slot);
        if !pair.compatible {
            let code = if pair.blocked_reason == Some("PetgMatteBondingHazard") {
                "BondingVariantHazard"
            } else {
                "SamePolymerZeroGap"
            };
            push_unique_diag(
                &mut conflicts,
                diag(
                    code,
                    "conflict",
                    Some(st.interface_slot),
                    vec![obj.id.as_utf16().to_vec()],
                ),
            );
            continue;
        }

        // Validly covered object!
        if st.top_z == 0.0 && st.bottom_z == 0.0 && st.top_layers >= 1 {
            covered_count += 1;
        }
        // Check customized flag & thin/thick interface layer advisories.
        if st.top_layers == 1 || st.bottom_layers == 1 {
            customized = true;
            push_unique_diag(
                &mut warnings,
                diag(
                    "ThinInterfaceLayersAdvisory",
                    "warning",
                    Some(st.interface_slot),
                    vec![obj.id.as_utf16().to_vec()],
                ),
            );
        } else if st.top_layers == 3 || st.bottom_layers == 3 {
            customized = true;
        } else if st.top_layers >= 4 || st.bottom_layers >= 4 {
            customized = true;
            push_unique_diag(
                &mut warnings,
                diag(
                    "ThickInterfaceLayersAdvisory",
                    "warning",
                    Some(st.interface_slot),
                    vec![obj.id.as_utf16().to_vec()],
                ),
            );
        }
        if st.pattern != SUPPORT_INTERFACE_PATTERN_INTERLACED
            || st.top_spacing != 0.0
            || st.bottom_spacing != 0.0
            || st.support_filament != 0
        {
            customized = true;
        }

        // Emit pair advisories for active slot.
        emit_pair_advisories(&mut warnings, &pair, st.interface_slot);
    }

    // Cross-plate Project-scope mismatch check: if Project-scope sets support_interface_filament > 0
    // with zero-gap, verify every other non-empty plate's printable objects don't weld!
    let proj_iface_slot = config_map_get(&state.config, "support_interface_filament")
        .and_then(value_as_u64)
        .unwrap_or(0);
    let proj_zero_gap = config_map_get(&state.config, "enable_support")
        .and_then(value_as_bool)
        .unwrap_or(false)
        && proj_iface_slot > 0
        && (config_map_get(&state.config, "support_top_z_distance")
            .and_then(value_as_f64)
            .is_some_and(|v| v == 0.0)
            || config_map_get(&state.config, "support_bottom_z_distance")
                .and_then(value_as_f64)
                .is_some_and(|v| v == 0.0));
    if proj_zero_gap
        && hardware_class == wire::MachineSupportCapability::MultiHeadToolchanger
        && let Some(proj_phys) =
            state.filaments.physical.iter().find(|f| {
                f.enabled && (f.tool_id.get().round().max(0.0) as u64) + 1 == proj_iface_slot
            })
    {
        for other_plate in state.plates.iter() {
            if other_plate.id == plate.id {
                continue;
            }
            let iface_slot = build_physical_slot(state, other_plate, proj_phys);
            for other_obj in printable_objects_on(other_plate) {
                let ost = resolve_object_support_state(state, other_plate, other_obj);
                if !ost.enable_support
                    || ost.interface_slot != proj_iface_slot
                    || (ost.top_z != 0.0 && ost.bottom_z != 0.0)
                {
                    continue;
                }
                let oop = discover_object_polymers(state, other_plate, other_obj);
                let pair = evaluate_pair(&oop.model_slots, &iface_slot);
                if !pair.compatible {
                    push_unique_diag(
                        &mut conflicts,
                        diag(
                            "SamePolymerZeroGap",
                            "conflict",
                            Some(proj_iface_slot),
                            vec![other_obj.id.as_utf16().to_vec()],
                        ),
                    );
                }
            }
        }
    }

    // Engine precondition conflicts when zero-gap interface is active.
    if any_zero_gap && any_active_interface_slot {
        for (code, obj_ids) in
            check_plate_engine_preconditions(state, plate, &printable, &obj_states)
        {
            let mapped = match code {
                "RaftWeldConflict" => "RaftWeldConflict",
                "WaveOverhangsConflict" => "WaveOverhangsConflict",
                _ => "PrimeTowerPreconditionConflict",
            };
            push_unique_diag(&mut conflicts, diag(mapped, "conflict", None, obj_ids));
        }
    }

    if any_manual_without_enforcers {
        push_unique_diag(
            &mut warnings,
            diag(
                "ManualSupportNoEnforcersAdvisory",
                "warning",
                None,
                Vec::new(),
            ),
        );
    }

    // Emit advisories for top-ranked candidate when Off (so UI surfaces upfront notices).
    if covered_count == 0 && conflicts.is_empty() {
        for (_, _, _, ranked) in group_map.values() {
            if let Some((best_slot, best_eval)) = ranked
                .iter()
                .find(|(sl, ev)| ev.compatible && sl.adoptable && ev.blocked_reason.is_none())
            {
                emit_pair_advisories(&mut warnings, best_eval, best_slot.slot);
                if matches!(
                    best_slot.source,
                    wire::SupportCandidateSource::PrinterUnsynced
                ) {
                    push_unique_label(&mut impact_codes, "AdoptsPrinterSpool", 32);
                }
            }
        }
    }

    if group_map.len() > 1 {
        push_unique_diag(
            &mut warnings,
            diag(
                "MixedPlateWipeTowerCohesionAdvisory",
                "warning",
                None,
                Vec::new(),
            ),
        );
    }
    if !plate.wipe_tower.as_deref().is_some_and(|w| w.enabled) {
        push_unique_label(&mut impact_codes, "EnablesWipeTower", 32);
    }

    let groups: Vec<wire::SupportInterfacePolymerGroup> = group_map
        .into_iter()
        .take(16)
        .map(|(polymer_family, (object_ids, _, active_slot, ranked))| {
            wire::SupportInterfacePolymerGroup {
                polymer_family: u(&polymer_family),
                active_slot: to_opt_counter(active_slot),
                object_ids: object_ids.into_iter().take(2048).collect(),
                candidates: ranked
                    .iter()
                    .take(64)
                    .map(|(sl, ev)| to_wire_candidate(sl, ev))
                    .collect(),
            }
        })
        .collect();

    let any_adoptable_group = groups
        .iter()
        .any(|g| g.candidates.iter().any(|c| c.adoptable));

    // Eligible uncovered count excludes skipped objects (those with no adoptable candidate).
    let eligible_uncovered_count = eligible_object_ids.len().saturating_sub(covered_count) as u64;

    // Strict precedence: Conflict > Partial > Active > Off / Unavailable / EmptyPlate.
    let status = if !conflicts.is_empty() {
        wire::SupportInterfaceStatus::Conflict
    } else if hardware_class == wire::MachineSupportCapability::UnsupportedHardware {
        push_unique_diag(
            &mut warnings,
            diag("UnsupportedHardware", "blocker", None, Vec::new()),
        );
        wire::SupportInterfaceStatus::Unavailable
    } else if covered_count > 0 {
        if covered_count == printable.len() && skipped_objects.is_empty() {
            wire::SupportInterfaceStatus::Active
        } else {
            wire::SupportInterfaceStatus::Partial
        }
    } else if !any_adoptable_group {
        push_unique_diag(
            &mut warnings,
            diag("NoCompatibleFilament", "blocker", None, Vec::new()),
        );
        wire::SupportInterfaceStatus::Unavailable
    } else {
        wire::SupportInterfaceStatus::Off
    };

    let scope = if covered_count > 0 || any_zero_gap {
        if any_object_override {
            wire::OptionalSupportInterfaceScope::Value(wire::SupportInterfaceScope::PerObject)
        } else {
            wire::OptionalSupportInterfaceScope::Value(wire::SupportInterfaceScope::Project)
        }
    } else {
        wire::OptionalSupportInterfaceScope::Absent(wire::Empty {})
    };

    wire::SupportInterfacePlanReport {
        status,
        customized,
        scope,
        hardware_class,
        groups,
        skipped_objects,
        eligible_uncovered_count,
        warnings,
        conflicts,
        impact_codes,
        wipe_tower_clearance_mm: wire::OptionalFinite::Absent(wire::Empty {}),
    }
}

fn emit_pair_advisories(
    warnings: &mut Vec<wire::SupportInterfaceDiagnostic>,
    pair: &PairEval,
    slot: u64,
) {
    if pair.venting_advisory {
        push_unique_diag(
            warnings,
            diag(
                "BedVitrificationVentingAdvisory",
                "warning",
                Some(slot),
                Vec::new(),
            ),
        );
    }
    if pair.variant_advisory {
        push_unique_diag(
            warnings,
            diag("VariantAdvisory", "warning", Some(slot), Vec::new()),
        );
    }
    if pair.moisture_advisory {
        push_unique_diag(
            warnings,
            diag(
                "MoistureSensitiveSupportAdvisory",
                "warning",
                Some(slot),
                Vec::new(),
            ),
        );
    }
    if pair.small_nozzle_advisory {
        push_unique_diag(
            warnings,
            diag("SmallNozzleAdvisory", "warning", Some(slot), Vec::new()),
        );
    }
    if pair.mixed_nozzle_advisory {
        push_unique_diag(
            warnings,
            diag("MixedNozzleAdvisory", "warning", Some(slot), Vec::new()),
        );
    }
}

// ---------------------------------------------------------------------------
// Click-Time Apply Planner
// ---------------------------------------------------------------------------

fn config_to_json_units(map: &BTreeMap<Vec<u16>, Value>) -> Vec<u16> {
    json_stringify(&Value::Object(map.clone()))
}

fn config_map_entries(map: &ConfigMap) -> BTreeMap<Vec<u16>, Value> {
    match map.value() {
        Value::Object(entries) => entries.clone(),
        _ => BTreeMap::new(),
    }
}

fn deterministic_adopted_filament_id(
    state: &ProjectState,
    source_hash: &str,
    tool_id: u64,
    preset_id: &str,
) -> Vec<u16> {
    let fnv = |seed: u64, input: &str| -> u64 {
        let mut h = seed;
        for b in input.as_bytes() {
            h ^= u64::from(*b);
            h = h.wrapping_mul(0x0100_0000_01b3);
        }
        h
    };
    let mut attempt = 0u64;
    loop {
        let key_a =
            format!("support-interface-adopt-a:{source_hash}:{tool_id}:{preset_id}:{attempt}");
        let key_b =
            format!("support-interface-adopt-b:{source_hash}:{tool_id}:{preset_id}:{attempt}");
        let hi = fnv(0xcbf2_9ce4_8422_2325, &key_a);
        let lo = fnv(0x8422_2325_cbf2_9ce4, &key_b);
        let b0 = (hi >> 32) as u32;
        let b1 = ((hi >> 16) & 0xffff) as u16;
        let b2 = ((hi & 0x0fff) as u16) | 0x4000;
        let b3 = (((lo >> 48) as u16) & 0x3fff) | 0x8000;
        let b4 = lo & 0xffff_ffff_ffff;
        let uuid = format!("{b0:08x}-{b1:04x}-{b2:04x}-{b3:04x}-{b4:012x}");
        let units = u(&uuid);
        let exists = state
            .filaments
            .physical
            .iter()
            .any(|f| f.id.as_utf16() == units.as_slice())
            || state
                .filaments
                .mixed
                .iter()
                .any(|m| m.id.as_utf16() == units.as_slice());
        if !exists {
            return units;
        }
        attempt += 1;
    }
}

fn select_cohesive_wipe_tower_filament(
    state: &ProjectState,
    assets: &AssetRepository,
    _plate: &ProjectPlate,
    printable: &[&ProjectObject],
    obj_polymers: &[ObjectPolymers],
) -> Option<Vec<u16>> {
    let snapshot = assets.capture_internal();
    let mut volume_by_filament: BTreeMap<Vec<u16>, (f64, u64)> = BTreeMap::new();
    for (obj, op) in printable.iter().zip(obj_polymers.iter()) {
        let Some(primary_id) = op.primary_physical_id.as_ref() else {
            continue;
        };
        let tool_id = state
            .filaments
            .physical
            .iter()
            .find(|f| f.id.as_utf16() == primary_id.as_slice())
            .map(|f| f.tool_id.get().round().max(0.0) as u64)
            .unwrap_or(u64::MAX);
        let mut obj_vol = 0.0f64;
        for inst in obj.instances.iter() {
            if !inst.printable {
                continue;
            }
            if let Ok(b) = bounds_with(
                state,
                &snapshot,
                &[inst.id.as_utf16().to_vec()],
                None,
                &[VolumeRole::Model],
            ) {
                let dx = (b.max[0] - b.min[0]).max(0.0);
                let dy = (b.max[1] - b.min[1]).max(0.0);
                let dz = (b.max[2] - b.min[2]).max(0.0);
                obj_vol += dx * dy * dz;
            }
        }
        if obj_vol <= 0.0 {
            obj_vol = 1.0;
        }
        let entry = volume_by_filament
            .entry(primary_id.clone())
            .or_insert((0.0, tool_id));
        entry.0 += obj_vol;
    }
    volume_by_filament
        .into_iter()
        .max_by(|(_, (vol_a, tool_a)), (_, (vol_b, tool_b))| {
            vol_a.total_cmp(vol_b).then_with(|| tool_b.cmp(tool_a))
        })
        .map(|(id, _)| id)
        .or_else(|| {
            state
                .filaments
                .physical
                .iter()
                .filter(|f| f.enabled)
                .min_by(|a, b| a.tool_id.get().total_cmp(&b.tool_id.get()))
                .map(|f| f.id.as_utf16().to_vec())
        })
}

fn write_managed_interface_keys(target: &mut BTreeMap<Vec<u16>, Value>, interface_slot: u64) {
    target.insert(u("enable_support"), Value::String(u("1")));
    target.insert(u("support_filament"), Value::String(u("0")));
    target.insert(
        u("support_interface_filament"),
        Value::String(u(&interface_slot.to_string())),
    );
    target.insert(u("support_top_z_distance"), Value::String(u("0")));
    target.insert(u("support_bottom_z_distance"), Value::String(u("0")));
    target.insert(u("support_interface_spacing"), Value::String(u("0")));
    target.insert(u("support_bottom_interface_spacing"), Value::String(u("0")));
    target.insert(u("support_interface_top_layers"), Value::String(u("2")));
    target.insert(u("support_interface_bottom_layers"), Value::String(u("2")));
    target.insert(
        u("support_interface_pattern"),
        Value::String(u(SUPPORT_INTERFACE_PATTERN_INTERLACED)),
    );
}

fn remove_managed_interface_keys(target: &mut BTreeMap<Vec<u16>, Value>) {
    for key in MANAGED_INTERFACE_KEYS {
        target.remove(&u(key));
    }
}

/// Click-time planning with `&AssetRepository` wipe-tower placement validation,
/// engine precondition checks, catalog-attested `SyncPhysicalFilaments` prepending,
/// and Project vs. Per-Object scope selection (including Project-to-Object demotion).
#[allow(clippy::too_many_arguments)]
pub fn plan_apply_support_interface(
    state: &ProjectState,
    assets: &AssetRepository,
    catalog: Option<&ProfileCatalog>,
    source_revision: u64,
    source_hash: &str,
    plate_id: Option<&[u16]>,
    external_slots: &[wire::MoonrakerFilamentSlot],
    candidate_slot: Option<u64>,
    polymer_family: Option<&str>,
    target_object_id: Option<&[u16]>,
) -> wire::SupportInterfaceReply {
    let mut report = evaluate_support_interface(state, catalog, plate_id, external_slots);
    let refuse = |rep: wire::SupportInterfacePlanReport, code: &str| {
        wire::SupportInterfaceReply::Refused(wire::SupportInterfaceRefusedReply {
            report: rep,
            reason_code: u(code),
        })
    };

    let Some(plate) = find_plate(state, plate_id) else {
        return refuse(report, "UnknownPlate");
    };
    let printable = printable_objects_on(plate);
    if printable.is_empty() {
        return refuse(report, "EmptyPlate");
    }
    if report.hardware_class == wire::MachineSupportCapability::UnsupportedHardware {
        return refuse(report, "UnsupportedHardware");
    }

    let obj_states: Vec<EffectiveSupportState> = printable
        .iter()
        .map(|obj| resolve_object_support_state(state, plate, obj))
        .collect();
    let preconditions = check_plate_engine_preconditions(state, plate, &printable, &obj_states);
    if let Some((first_code, _)) = preconditions.first() {
        return refuse(report, first_code);
    }

    let all_slots = collect_all_slots(state, plate, catalog, external_slots);
    let obj_polymers: Vec<ObjectPolymers> = printable
        .iter()
        .map(|obj| discover_object_polymers(state, plate, obj))
        .collect();

    // Determine which active-plate objects are targeted by this apply request.
    let mut assignments: Vec<(usize, ResolvedSlot)> = Vec::new();
    for (idx, op) in obj_polymers.iter().enumerate() {
        if let Some(tid) = target_object_id
            && op.object_id.as_slice() != tid
        {
            continue;
        }
        let group_key = op
            .polymers
            .iter()
            .map(|p| p.as_str())
            .collect::<Vec<_>>()
            .join("+");
        if let Some(pf) = polymer_family
            && !group_key.eq_ignore_ascii_case(pf)
        {
            continue;
        }
        if op.polymers.is_empty() {
            continue;
        }
        let ranked = rank_candidates(&op.model_slots, &all_slots);
        let chosen = if let Some(req_slot) = candidate_slot {
            match ranked.into_iter().find(|(sl, _)| sl.slot == req_slot) {
                Some((sl, ev)) if ev.compatible && sl.adoptable && ev.blocked_reason.is_none() => {
                    Some(sl)
                }
                Some((_, ev)) => {
                    return refuse(report, ev.blocked_reason.unwrap_or("CandidateNotAdoptable"));
                }
                None => return refuse(report, "CandidateNotFound"),
            }
        } else {
            ranked
                .into_iter()
                .find(|(sl, ev)| ev.compatible && sl.adoptable && ev.blocked_reason.is_none())
                .map(|(sl, _)| sl)
        };
        if let Some(slot) = chosen {
            assignments.push((idx, slot));
        }
    }

    if assignments.is_empty() {
        return refuse(report, "NoCompatibleFilament");
    }

    // Preflight wipe-tower placement BEFORE emitting any commands (virtual target slot check).
    let cohesive_filament_id =
        select_cohesive_wipe_tower_filament(state, assets, plate, &printable, &obj_polymers);
    let existing_enabled_tower = plate.wipe_tower.as_deref().filter(|t| t.enabled);
    let mut wipe_tower_cmd: Option<wire::Command> = None;
    if let Some(existing) = existing_enabled_tower {
        if existing.filament_id.is_none()
            && let Some(cohesive_id) = cohesive_filament_id.as_ref()
        {
            wipe_tower_cmd = Some(wire::Command::SetPlateWipeTower(wire::SetPlateWipeTower {
                plate_id: plate.id.as_utf16().to_vec(),
                wipe_tower: wire::OptionalWipeTower::Value(wire::WipeTowerInput {
                    enabled: true,
                    position_mm: vec![existing.position_mm[0].get(), existing.position_mm[1].get()],
                    rotation_deg: existing.rotation_deg.get(),
                    filament_id: wire::OptionalId::Value(cohesive_id.clone()),
                    no_sparse_layers: wire::PatchFlag::Keep(wire::Empty {}),
                }),
                label: wire::OptionalText::Value(u("Bind wipe tower filament")),
            }));
        }
    } else {
        let req = wire::WipeTowerRequest {
            plate_id: plate.id.as_utf16().to_vec(),
            bed_rect_mm: wire::OptionalWipeTowerRect::Absent(wire::Empty {}),
            bed_size_mm: wire::OptionalPlanarPosition::Absent(wire::Empty {}),
            tower_w: wire::OptionalFinite::Absent(wire::Empty {}),
            tower_d: wire::OptionalFinite::Absent(wire::Empty {}),
            safety_mm: wire::OptionalFinite::Absent(wire::Empty {}),
            margin_mm: wire::OptionalFinite::Absent(wire::Empty {}),
            bias: wire::OptionalWipeTowerBias::Absent(wire::Empty {}),
            volume_roles: wire::OptionalVolumeRoleNames::Absent(wire::Empty {}),
        };
        match wipe_tower::plan(state, assets, &req) {
            wire::WipeTowerReply::Refused(_) => return refuse(report, "WipeTowerInvalidBed"),
            wire::WipeTowerReply::Plan(plan) => {
                let mut wt = plan.wipe_tower;
                if let wire::OptionalFinite::Value(clearance) = plan.pick.clearance_mm {
                    report.wipe_tower_clearance_mm = wire::OptionalFinite::Value(clearance);
                    if clearance < 0.0 {
                        let snapshot = assets.capture_internal();
                        if let Some((mesh_pos, mesh_clearance)) =
                            crate::placement::short_tower::find_mesh_clear_wipe_tower_position(
                                state, &snapshot, plate,
                            )
                        {
                            report.wipe_tower_clearance_mm =
                                wire::OptionalFinite::Value(mesh_clearance);
                            wt.position_mm = vec![mesh_pos[0], mesh_pos[1]];
                        } else {
                            return refuse(report, "WipeTowerNoClearance");
                        }
                    }
                }
                if let Some(cohesive_id) = cohesive_filament_id.as_ref() {
                    wt.filament_id = wire::OptionalId::Value(cohesive_id.clone());
                }
                wipe_tower_cmd = Some(wire::Command::SetPlateWipeTower(wire::SetPlateWipeTower {
                    plate_id: plate.id.as_utf16().to_vec(),
                    wipe_tower: wire::OptionalWipeTower::Value(wt),
                    label: wire::OptionalText::Value(u("Enable wipe tower")),
                }));
            }
        }
    }

    // Check Project vs. PerObject scope.
    let single_chosen_slot = {
        let first_slot = assignments[0].1.slot;
        assignments
            .iter()
            .all(|(_, sl)| sl.slot == first_slot)
            .then_some(first_slot)
    };
    let all_non_empty_plates_same_single_polymer = {
        let mut plate_polymers = BTreeSet::new();
        let mut any_multi_or_unknown = false;
        for p in state.plates.iter() {
            for obj in printable_objects_on(p) {
                let op = discover_object_polymers(state, p, obj);
                if op.polymers.len() != 1 {
                    any_multi_or_unknown = true;
                } else {
                    plate_polymers.insert(op.polymers[0]);
                }
            }
        }
        !any_multi_or_unknown && plate_polymers.len() == 1
    };
    let use_project_scope = target_object_id.is_none()
        && polymer_family.is_none()
        && single_chosen_slot.is_some()
        && assignments.len() == printable.len()
        && report.skipped_objects.is_empty()
        && all_non_empty_plates_same_single_polymer;

    let guard = wire::SettingsGuard {
        source_revision,
        source_hash: u(source_hash),
    };

    let mut commands: Vec<wire::Command> = Vec::new();
    let mut requires_printer_confirm = false;
    let mut confirm_slot: Option<u64> = None;
    let mut confirm_preset_name: Option<String> = None;

    // 1. Optional prepended catalog-attested SyncPhysicalFilaments for PrinterUnsynced slots.
    let mut adopted_slots: BTreeMap<u64, &ResolvedSlot> = BTreeMap::new();
    for (_, sl) in &assignments {
        if matches!(sl.source, wire::SupportCandidateSource::PrinterUnsynced) {
            adopted_slots.entry(sl.tool_id).or_insert(sl);
        }
    }
    if !adopted_slots.is_empty() {
        let mut printer_slots = Vec::new();
        let mut new_ids = Vec::new();
        for (&tool_id, sl) in &adopted_slots {
            let Some(matched) = sl.matched_catalog.as_ref() else {
                return refuse(report, "CandidateNotAdoptable");
            };
            let Some(ext) = sl.external_slot.as_ref() else {
                return refuse(report, "CandidateNotAdoptable");
            };
            let cfg_json = json_stringify(matched.config.value());
            let new_id =
                deterministic_adopted_filament_id(state, source_hash, tool_id, &matched.preset_id);
            new_ids.push(new_id);
            let color = if ext.color_hex.is_empty() {
                u("#ffffff")
            } else {
                ext.color_hex.clone()
            };
            let ext_vendor_opt = if ext.vendor.is_empty() {
                wire::OptionalText::Absent(wire::Empty {})
            } else {
                wire::OptionalText::Value(ext.vendor.clone())
            };
            printer_slots.push(wire::PrinterSlot {
                tool_id,
                color,
                material: ext.material.clone(),
                sub_type: ext.sub_type.clone(),
                vendor: matched
                    .vendor
                    .as_deref()
                    .map(|v| wire::OptionalText::Value(u(v)))
                    .unwrap_or(ext_vendor_opt),
                preset_id: wire::OptionalText::Value(u(&matched.preset_id)),
                preset_hash: wire::OptionalText::Value(u(&matched.preset_hash)),
                nozzle_diameter_mm: matched
                    .nozzle_diameter_mm
                    .map(wire::OptionalFinite::Value)
                    .unwrap_or(wire::OptionalFinite::Absent(wire::Empty {})),
                config: wire::OptionalJsonText::Value(cfg_json),
            });
            if !requires_printer_confirm {
                requires_printer_confirm = true;
                confirm_slot = Some(sl.slot);
                confirm_preset_name = Some(safe_label(&matched.preset_name));
            }
        }
        commands.push(wire::Command::SyncPhysicalFilaments(
            wire::SyncPhysicalFilaments {
                slots: printer_slots,
                new_filament_ids: wire::OptionalIds::Value(new_ids),
            },
        ));
    }

    // 2. Project-scope overrides (`MANAGED_PROJECT_KEYS`, plus `MANAGED_INTERFACE_KEYS` if Project scope,
    //    or Project-to-Object demotion if Project previously held interface keys).
    let inherited_map = state
        .settings_base_config
        .as_ref()
        .map(config_map_entries)
        .unwrap_or_else(|| config_map_entries(&state.config));
    let mut next_project_overrides = state
        .settings_overrides
        .as_ref()
        .map(config_map_entries)
        .unwrap_or_default();

    for &(k, v) in MANAGED_PROJECT_KEYS {
        next_project_overrides.insert(u(k), Value::String(u(v)));
    }

    let proj_had_interface = next_project_overrides
        .get(&u("support_interface_filament"))
        .and_then(value_as_u64)
        .is_some_and(|n| n > 0);
    let prior_proj_iface_slot = next_project_overrides
        .get(&u("support_interface_filament"))
        .and_then(value_as_u64);

    if use_project_scope {
        let slot = single_chosen_slot.unwrap();
        write_managed_interface_keys(&mut next_project_overrides, slot);
    } else if proj_had_interface {
        // Project-to-Object demotion: strip managed interface keys from Project scope.
        remove_managed_interface_keys(&mut next_project_overrides);
    }

    commands.push(wire::Command::SetProjectSettingsOverrides(
        wire::SetProjectSettingsOverrides {
            guard: guard.clone(),
            inherited_config_json: config_to_json_units(&inherited_map),
            overrides_json: config_to_json_units(&next_project_overrides),
        },
    ));

    // 3. Object-scope overrides.
    if use_project_scope {
        // Clear shadowed lower-scope managed interface keys on active-plate objects.
        for obj in &printable {
            let mut obj_overrides = config_map_entries(&obj.config);
            let before_len = obj_overrides.len();
            remove_managed_interface_keys(&mut obj_overrides);
            // Retain only Object-allowed keys when submitting SetScopedOverrides (out-of-scope keys are preserved by the command).
            if obj_overrides.len() != before_len {
                let in_scope: BTreeMap<Vec<u16>, Value> = obj_overrides
                    .into_iter()
                    .filter(|(k, _)| SettingScope::Object.allows(k))
                    .collect();
                commands.push(wire::Command::SetScopedOverrides(
                    wire::SetScopedOverrides {
                        guard: guard.clone(),
                        target: wire::ScopedTarget::Object(wire::ObjectTarget {
                            object_id: obj.id.as_utf16().to_vec(),
                        }),
                        overrides_json: config_to_json_units(&in_scope),
                    },
                ));
            }
        }
    } else {
        // If demoting from Project scope, preserve valid per-object overrides on OTHER plates
        // whose objects were relying on the prior Project-scope interface slot.
        if proj_had_interface && let Some(prior_slot) = prior_proj_iface_slot {
            for other_plate in state.plates.iter() {
                if other_plate.id == plate.id {
                    continue;
                }
                for other_obj in printable_objects_on(other_plate) {
                    if config_map_get(&other_obj.config, "support_interface_filament").is_some() {
                        continue;
                    }
                    let mut in_scope: BTreeMap<Vec<u16>, Value> =
                        config_map_entries(&other_obj.config)
                            .into_iter()
                            .filter(|(k, _)| SettingScope::Object.allows(k))
                            .collect();
                    write_managed_interface_keys(&mut in_scope, prior_slot);
                    commands.push(wire::Command::SetScopedOverrides(
                        wire::SetScopedOverrides {
                            guard: guard.clone(),
                            target: wire::ScopedTarget::Object(wire::ObjectTarget {
                                object_id: other_obj.id.as_utf16().to_vec(),
                            }),
                            overrides_json: config_to_json_units(&in_scope),
                        },
                    ));
                }
            }
        }

        // Write managed interface keys on each targeted active-plate object.
        for (idx, sl) in &assignments {
            let obj = printable[*idx];
            let mut in_scope: BTreeMap<Vec<u16>, Value> = config_map_entries(&obj.config)
                .into_iter()
                .filter(|(k, _)| SettingScope::Object.allows(k))
                .collect();
            write_managed_interface_keys(&mut in_scope, sl.slot);
            commands.push(wire::Command::SetScopedOverrides(
                wire::SetScopedOverrides {
                    guard: guard.clone(),
                    target: wire::ScopedTarget::Object(wire::ObjectTarget {
                        object_id: obj.id.as_utf16().to_vec(),
                    }),
                    overrides_json: config_to_json_units(&in_scope),
                },
            ));
        }
    }

    // 4. Cohesive wipe tower command (if enabling or binding filamentId).
    if let Some(wt_cmd) = wipe_tower_cmd {
        commands.push(wt_cmd);
    }

    if commands.len() > 2048 {
        return refuse(report, "BatchLimitExceeded");
    }

    report.scope = wire::OptionalSupportInterfaceScope::Value(if use_project_scope {
        wire::SupportInterfaceScope::Project
    } else {
        wire::SupportInterfaceScope::PerObject
    });

    wire::SupportInterfaceReply::Planned(wire::SupportInterfacePlannedReply {
        report,
        commands,
        undo_label: u("Apply easy-release support interface"),
        requires_printer_confirm,
        confirm_slot: to_opt_counter(confirm_slot),
        confirm_preset_name: to_opt_text(confirm_preset_name.as_deref()),
    })
}

// ---------------------------------------------------------------------------
// Stateless Clear Planner (with Complete Imported-.3mf Base-Config Reset Guard)
// ---------------------------------------------------------------------------

fn count_non_support_filaments_on_plate(state: &ProjectState, plate: &ProjectPlate) -> usize {
    let mut ids = BTreeSet::new();
    for obj in printable_objects_on(plate) {
        let op = discover_object_polymers(state, plate, obj);
        for sl in &op.model_slots {
            if !sl.class.is_dedicated_support() {
                ids.insert(sl.tool_id);
            }
        }
    }
    ids.len()
}

fn format_two_decimals(value: f64) -> String {
    format!("{value:.2}")
}

/// Stateless Clear (`keep_standard_supports = true` -> Standard supports; `false` -> Off).
/// Safely no-ops when already off with no active interface overrides or base-config zero-gap keys.
pub fn plan_clear_support_interface(
    state: &ProjectState,
    source_revision: u64,
    source_hash: &str,
    plate_id: Option<&[u16]>,
    keep_standard_supports: bool,
) -> wire::SupportInterfaceReply {
    let report = evaluate_support_interface(state, None, plate_id, &[]);
    let refuse = |rep: wire::SupportInterfacePlanReport, code: &str| {
        wire::SupportInterfaceReply::Refused(wire::SupportInterfaceRefusedReply {
            report: rep,
            reason_code: u(code),
        })
    };

    let Some(plate) = find_plate(state, plate_id) else {
        return refuse(report, "UnknownPlate");
    };

    let inherited_map = state
        .settings_base_config
        .as_ref()
        .map(config_map_entries)
        .unwrap_or_else(|| config_map_entries(&state.config));
    let current_overrides = state
        .settings_overrides
        .as_ref()
        .map(config_map_entries)
        .unwrap_or_default();

    let base_has_interface_slot = inherited_map
        .get(&u("support_interface_filament"))
        .and_then(value_as_u64)
        .is_some_and(|v| v > 0);
    let base_has_zero_top_z = inherited_map
        .get(&u("support_top_z_distance"))
        .and_then(value_as_f64)
        .is_some_and(|v| v == 0.0);
    let base_has_zero_bot_z = inherited_map
        .get(&u("support_bottom_z_distance"))
        .and_then(value_as_f64)
        .is_some_and(|v| v == 0.0);
    let base_has_zero_top_spacing = inherited_map
        .get(&u("support_interface_spacing"))
        .and_then(value_as_f64)
        .is_some_and(|v| v == 0.0);
    let base_has_zero_bot_spacing = inherited_map
        .get(&u("support_bottom_interface_spacing"))
        .and_then(value_as_f64)
        .is_some_and(|v| v == 0.0);
    let base_has_indep_off = inherited_map
        .get(&u("independent_support_layer_height"))
        .and_then(value_as_bool)
        == Some(false);
    let base_has_prime_tower = inherited_map
        .get(&u("enable_prime_tower"))
        .and_then(value_as_bool)
        == Some(true);
    let base_has_support_on = inherited_map
        .get(&u("enable_support"))
        .and_then(value_as_bool)
        == Some(true);

    let base_has_zero_gap_or_iface = base_has_interface_slot
        || base_has_zero_top_z
        || base_has_zero_bot_z
        || base_has_zero_top_spacing
        || base_has_zero_bot_spacing
        || base_has_indep_off;

    let proj_has_managed_overrides = MANAGED_INTERFACE_KEYS
        .iter()
        .any(|k| *k != "enable_support" && current_overrides.contains_key(&u(k)))
        || current_overrides.contains_key(&u("independent_support_layer_height"));

    let active_objects = printable_objects_on(plate);
    let any_active_obj_has_iface = active_objects.iter().any(|obj| {
        MANAGED_INTERFACE_KEYS
            .iter()
            .any(|k| *k != "enable_support" && config_map_get(&obj.config, k).is_some())
    });
    let any_support_enabled = config_map_get(&state.config, "enable_support")
        .and_then(value_as_bool)
        .unwrap_or(false)
        || active_objects
            .iter()
            .any(|obj| resolve_object_support_state(state, plate, obj).enable_support);

    // No-op when no active support-interface overrides/base keys exist and supports
    // already match the requested keep_standard_supports target.
    if !proj_has_managed_overrides
        && !any_active_obj_has_iface
        && !base_has_zero_gap_or_iface
        && (keep_standard_supports || !any_support_enabled)
    {
        return wire::SupportInterfaceReply::Planned(wire::SupportInterfacePlannedReply {
            report,
            commands: Vec::new(),
            undo_label: u(if keep_standard_supports {
                "Switch to standard supports"
            } else {
                "Disable supports"
            }),
            requires_printer_confirm: false,
            confirm_slot: wire::OptionalCounter::Absent(wire::Empty {}),
            confirm_preset_name: wire::OptionalText::Absent(wire::Empty {}),
        });
    }

    let guard = wire::SettingsGuard {
        source_revision,
        source_hash: u(source_hash),
    };
    let mut commands: Vec<wire::Command> = Vec::new();
    let effective_layer_height = config_lookup(None, state, plate, None, "layer_height")
        .and_then(value_as_f64)
        .filter(|v| *v > 0.0)
        .unwrap_or(DEFAULT_LAYER_HEIGHT_MM);
    let safe_z_str = format_two_decimals(js_math::max(0.2, effective_layer_height));

    let clearing_project_scope =
        proj_has_managed_overrides || base_has_zero_gap_or_iface || !any_active_obj_has_iface;

    // Decide which plates will have wipe towers disabled (only when <= 1 non-support filament).
    let mut disabled_tower_plates = BTreeSet::new();
    let plates_to_check: Vec<&ProjectPlate> = if clearing_project_scope {
        state.plates.iter().map(std::sync::Arc::as_ref).collect()
    } else {
        vec![plate]
    };
    for p in &plates_to_check {
        if p.wipe_tower.as_deref().is_some_and(|w| w.enabled)
            && count_non_support_filaments_on_plate(state, p) <= 1
        {
            disabled_tower_plates.insert(p.id.as_utf16().to_vec());
        }
    }
    let all_towers_disabled_after = state.plates.iter().all(|p| {
        !p.wipe_tower.as_deref().is_some_and(|w| w.enabled)
            || disabled_tower_plates.contains(p.id.as_utf16())
    });

    // 1. Update Project-scope overrides.
    let mut next_proj = current_overrides.clone();
    remove_managed_interface_keys(&mut next_proj);
    next_proj.remove(&u("independent_support_layer_height"));

    // Complete imported-.3mf base-config reset guard.
    if base_has_interface_slot {
        next_proj.insert(u("support_interface_filament"), Value::String(u("0")));
    }
    if base_has_zero_top_z {
        next_proj.insert(u("support_top_z_distance"), Value::String(u(&safe_z_str)));
    }
    if base_has_zero_bot_z {
        next_proj.insert(
            u("support_bottom_z_distance"),
            Value::String(u(&safe_z_str)),
        );
    }
    if base_has_zero_top_spacing {
        next_proj.insert(u("support_interface_spacing"), Value::String(u("0.5")));
    }
    if base_has_zero_bot_spacing {
        next_proj.insert(
            u("support_bottom_interface_spacing"),
            Value::String(u("0.5")),
        );
    }
    if base_has_indep_off {
        next_proj.insert(u("independent_support_layer_height"), Value::String(u("1")));
    }
    if base_has_prime_tower && all_towers_disabled_after && !disabled_tower_plates.is_empty() {
        next_proj.insert(u("enable_prime_tower"), Value::String(u("0")));
    }

    if keep_standard_supports {
        if clearing_project_scope && any_support_enabled {
            next_proj.insert(u("enable_support"), Value::String(u("1")));
        }
    } else if base_has_support_on || any_support_enabled {
        next_proj.insert(u("enable_support"), Value::String(u("0")));
    }

    if next_proj != current_overrides {
        commands.push(wire::Command::SetProjectSettingsOverrides(
            wire::SetProjectSettingsOverrides {
                guard: guard.clone(),
                inherited_config_json: config_to_json_units(&inherited_map),
                overrides_json: config_to_json_units(&next_proj),
            },
        ));
    }

    // 2. Clear managed object overrides on affected plate(s).
    let target_plates: Vec<&ProjectPlate> = if clearing_project_scope {
        state.plates.iter().map(std::sync::Arc::as_ref).collect()
    } else {
        vec![plate]
    };
    for p in target_plates {
        for obj in p.objects.iter() {
            let stored = config_map_entries(&obj.config);
            let mut in_scope: BTreeMap<Vec<u16>, Value> = stored
                .iter()
                .filter(|(k, _)| SettingScope::Object.allows(k))
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            let before = in_scope.clone();
            let had_obj_support = in_scope
                .get(&u("enable_support"))
                .and_then(value_as_bool)
                .unwrap_or(false);
            remove_managed_interface_keys(&mut in_scope);
            if keep_standard_supports && !clearing_project_scope && had_obj_support {
                in_scope.insert(u("enable_support"), Value::String(u("1")));
            }
            if in_scope != before {
                commands.push(wire::Command::SetScopedOverrides(
                    wire::SetScopedOverrides {
                        guard: guard.clone(),
                        target: wire::ScopedTarget::Object(wire::ObjectTarget {
                            object_id: obj.id.as_utf16().to_vec(),
                        }),
                        overrides_json: config_to_json_units(&in_scope),
                    },
                ));
            }
        }
    }

    // 3. Disable wipe tower on affected plates that dropped to <= 1 non-support filament.
    for p in &plates_to_check {
        if disabled_tower_plates.contains(p.id.as_utf16())
            && let Some(wt) = p.wipe_tower.as_deref()
        {
            commands.push(wire::Command::SetPlateWipeTower(wire::SetPlateWipeTower {
                plate_id: p.id.as_utf16().to_vec(),
                wipe_tower: wire::OptionalWipeTower::Value(wire::WipeTowerInput {
                    enabled: false,
                    position_mm: vec![wt.position_mm[0].get(), wt.position_mm[1].get()],
                    rotation_deg: wt.rotation_deg.get(),
                    filament_id: to_opt_id(wt.filament_id.as_ref().map(|id| id.as_utf16())),
                    no_sparse_layers: wire::PatchFlag::Keep(wire::Empty {}),
                }),
                label: wire::OptionalText::Value(u("Disable wipe tower")),
            }));
        }
    }

    if commands.len() > 2048 {
        return refuse(report, "BatchLimitExceeded");
    }

    wire::SupportInterfaceReply::Planned(wire::SupportInterfacePlannedReply {
        report,
        commands,
        undo_label: u(if keep_standard_supports {
            "Switch to standard supports"
        } else {
            "Disable supports"
        }),
        requires_printer_confirm: false,
        confirm_slot: wire::OptionalCounter::Absent(wire::Empty {}),
        confirm_preset_name: wire::OptionalText::Absent(wire::Empty {}),
    })
}

// ---------------------------------------------------------------------------
// Single Tagged Wire Entrypoint
// ---------------------------------------------------------------------------

pub fn support_interface_wire(
    state: &ProjectState,
    assets: &AssetRepository,
    catalog: Option<&ProfileCatalog>,
    source_revision: u64,
    source_hash: &str,
    request: &wire::SupportInterfaceRequest,
) -> wire::SupportInterfaceReply {
    fn opt_id(v: &wire::OptionalId) -> Option<&[u16]> {
        match v {
            wire::OptionalId::Value(units) => Some(units.as_slice()),
            wire::OptionalId::Absent(_) => None,
        }
    }
    match request {
        wire::SupportInterfaceRequest::Evaluate(req) => {
            let report = evaluate_support_interface(
                state,
                catalog,
                opt_id(&req.plate_id),
                &req.external_slots,
            );
            wire::SupportInterfaceReply::Evaluated(wire::SupportInterfaceEvaluatedReply { report })
        }
        wire::SupportInterfaceRequest::PlanApply(req) => {
            let candidate_slot = match req.candidate_slot {
                wire::OptionalCounter::Value(v) => Some(v),
                wire::OptionalCounter::Absent(_) => None,
            };
            let polymer_family = opt_text(&req.polymer_family);
            plan_apply_support_interface(
                state,
                assets,
                catalog,
                source_revision,
                source_hash,
                opt_id(&req.plate_id),
                &req.external_slots,
                candidate_slot,
                polymer_family.as_deref(),
                opt_id(&req.target_object_id),
            )
        }
        wire::SupportInterfaceRequest::PlanClear(req) => plan_clear_support_interface(
            state,
            source_revision,
            source_hash,
            opt_id(&req.plate_id),
            req.keep_standard_supports,
        ),
    }
}
