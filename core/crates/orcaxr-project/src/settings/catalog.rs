//! The flattened slicing profile catalog (`web/src/slicer/ProfileLoader.ts`):
//! every visible compatible machine/process/filament combination of a preset
//! graph, with its engine wire configuration. Profiles share their presets'
//! flattened configurations instead of storing one merged copy each.
use super::presets::{
    Assessment, BuildError, Collation, Issue, Kind, PresetGraph, PresetNode, Selection,
    SelectionRequest, Status,
};
use crate::{
    js_math::convert::{json_stringify, trim_utf16, value_to_string},
    slicing::profile::{WireConfig, collection_delimiter},
};
use orcaxr_contracts::canonical::Value;
use std::sync::Arc;

/// Preset metadata that never reaches the engine (`profileKeys.ts`), sorted.
pub const META_KEYS: &[&str] = &[
    "compatible_printers",
    "compatible_printers_condition",
    "compatible_prints",
    "compatible_prints_condition",
    "default_filament_profile",
    "default_print_profile",
    "filament_id",
    "from",
    "inherits",
    "instantiation",
    "is_custom_defined",
    "model_id",
    "name",
    "printer_notes",
    "printer_settings_id",
    "setting_id",
    "type",
    "version",
];
/// The engine keys a flattened profile may carry (`profileKeys.ts`), sorted.
/// Keys outside it can reach options whose enum tables only exist with a full
/// preset bundle loaded, which crashes the engine.
pub const SAFE_KEYS: &[&str] = &[
    "0",
    "1",
    "48x48/PNG, 300x300/PNG",
    "Auto For Flush",
    "ECC_{nozzle_diameter[0]}_{...}.gcode",
    "Manual",
    "Textured PEI Plate",
    "accel_to_decel_enable",
    "accel_to_decel_factor",
    "additional_cooling_fan_speed",
    "auxiliary_fan",
    "bed_exclude_area",
    "before_layer_change_gcode",
    "bottom_shell_layers",
    "bottom_shell_thickness",
    "bottom_surface_pattern",
    "bridge_acceleration",
    "bridge_density",
    "bridge_flow",
    "bridge_speed",
    "change_filament_gcode",
    "close_fan_the_first_x_layers",
    "cool_plate_temp",
    "cool_plate_temp_initial_layer",
    "curr_bed_type",
    "default_acceleration",
    "default_bed_type",
    "default_jerk",
    "default_nozzle_volume_type",
    "deretraction_speed",
    "detect_overhang_wall",
    "dithering_local_z_direct_multicolor",
    "dithering_local_z_infill",
    "dithering_local_z_mode",
    "dithering_local_z_whole_objects",
    "dithering_step_painted_zones_only",
    "dithering_z_step_size",
    "elefant_foot_compensation",
    "elegoolink",
    "enable_arc_fitting",
    "enable_infill_filament_override",
    "enable_pressure_advance",
    "enable_prime_tower",
    "enable_support",
    "eng_plate_temp",
    "eng_plate_temp_initial_layer",
    "extruder_colour",
    "extruder_offset",
    "extruder_type",
    "fan_cooling_layer_time",
    "fan_max_speed",
    "fan_min_speed",
    "fan_speedup_time",
    "filament_colour",
    "filament_cooling_final_speed",
    "filament_cooling_initial_speed",
    "filament_cooling_moves",
    "filament_density",
    "filament_diameter",
    "filament_end_gcode",
    "filament_flow_ratio",
    "filament_is_high_temperature",
    "filament_is_support",
    "filament_loading_speed",
    "filament_loading_speed_start",
    "filament_map",
    "filament_map_mode",
    "filament_max_volumetric_speed",
    "filament_minimal_purge_on_wipe_tower",
    "filament_multitool_ramming",
    "filament_multitool_ramming_flow",
    "filament_multitool_ramming_volume",
    "filament_soluble",
    "filament_start_gcode",
    "filament_toolchange_delay",
    "filament_type",
    "filament_unloading_speed",
    "filament_unloading_speed_start",
    "filename_format",
    "filter_out_gap_fill",
    "first_layer_height",
    "flush_multiplier",
    "flush_volumes_matrix",
    "framework",
    "gap_fill_target",
    "gap_infill_speed",
    "gcode_flavor",
    "host_type",
    "hot_plate_temp",
    "hot_plate_temp_initial_layer",
    "infill_direction",
    "infill_filament_use_base_first_layers",
    "infill_filament_use_base_last_layers",
    "infill_jerk",
    "infill_wall_overlap",
    "initial_layer_acceleration",
    "initial_layer_infill_speed",
    "initial_layer_jerk",
    "initial_layer_line_width",
    "initial_layer_print_height",
    "initial_layer_speed",
    "inner_wall_acceleration",
    "inner_wall_jerk",
    "inner_wall_line_width",
    "inner_wall_speed",
    "internal_bridge_flow",
    "internal_bridge_speed",
    "internal_solid_infill_line_width",
    "internal_solid_infill_pattern",
    "internal_solid_infill_speed",
    "layer_change_gcode",
    "layer_height",
    "line_width",
    "local_z_wipe_tower_purge_lines",
    "machine_end_gcode",
    "machine_load_filament_time",
    "machine_max_acceleration_e",
    "machine_max_acceleration_extruding",
    "machine_max_acceleration_retracting",
    "machine_max_acceleration_travel",
    "machine_max_acceleration_x",
    "machine_max_acceleration_y",
    "machine_max_acceleration_z",
    "machine_max_jerk_e",
    "machine_max_jerk_x",
    "machine_max_jerk_y",
    "machine_max_jerk_z",
    "machine_max_speed_e",
    "machine_max_speed_x",
    "machine_max_speed_y",
    "machine_max_speed_z",
    "machine_pause_gcode",
    "machine_start_gcode",
    "machine_unload_filament_time",
    "manual_filament_change",
    "min_width_top_surface",
    "mixed_color_layer_height_a",
    "mixed_color_layer_height_b",
    "mixed_filament_advanced_dithering",
    "mixed_filament_component_bias_enabled",
    "mixed_filament_definitions",
    "mixed_filament_gradient_mode",
    "mixed_filament_height_lower_bound",
    "mixed_filament_height_upper_bound",
    "mixed_filament_pointillism_line_gap",
    "mixed_filament_pointillism_pixel_size",
    "mixed_filament_region_collapse",
    "mixed_filament_surface_indentation",
    "no override",
    "nozzle_diameter",
    "nozzle_temperature",
    "nozzle_temperature_initial_layer",
    "nozzle_temperature_range_high",
    "nozzle_temperature_range_low",
    "nozzle_type",
    "nozzle_volume_type",
    "only_one_wall_top",
    "ooze_prevention",
    "outer_wall_acceleration",
    "outer_wall_jerk",
    "outer_wall_line_width",
    "outer_wall_speed",
    "overhang_1_4_speed",
    "overhang_2_4_speed",
    "overhang_3_4_speed",
    "overhang_4_4_speed",
    "overhang_fan_speed",
    "overhang_fan_threshold",
    "precise_outer_wall",
    "precise_z_height",
    "preheat_time",
    "pressure_advance",
    "prime_tower_brim_chamfer",
    "prime_tower_brim_chamfer_max_width",
    "prime_tower_brim_width",
    "prime_tower_enable_framework",
    "prime_tower_width",
    "prime_volume",
    "printable_area",
    "printable_height",
    "printer_model",
    "printer_variant",
    "purge_in_prime_tower",
    "reduce_crossing_wall",
    "reduce_fan_stop_start_freq",
    "reduce_infill_retraction",
    "requires_top_cover",
    "resolution",
    "retract_lift_above",
    "retract_lift_below",
    "retract_when_changing_layer",
    "retraction_length",
    "retraction_minimum_travel",
    "retraction_speed",
    "scan_first_layer",
    "seam_gap",
    "seam_position",
    "single_extruder_multi_material",
    "skirt_distance",
    "slow_down_layer_time",
    "slow_down_min_speed",
    "slowdown_for_curled_perimeters",
    "small_perimeter_speed",
    "small_perimeter_threshold",
    "sparse_infill_acceleration",
    "sparse_infill_density",
    "sparse_infill_line_width",
    "sparse_infill_pattern",
    "sparse_infill_speed",
    "standby_temperature_delta",
    "support_bottom_z_distance",
    "support_interface_bottom_layers",
    "support_interface_spacing",
    "support_interface_speed",
    "support_interface_top_layers",
    "support_line_width",
    "support_object_xy_distance",
    "support_speed",
    "support_threshold_angle",
    "support_top_z_distance",
    "support_type",
    "temperature_vitrification",
    "template_custom_gcode",
    "textured_plate_temp",
    "textured_plate_temp_initial_layer",
    "thumbnails",
    "thumbnails_format",
    "top_shell_layers",
    "top_shell_thickness",
    "top_surface_acceleration",
    "top_surface_jerk",
    "top_surface_line_width",
    "top_surface_pattern",
    "top_surface_speed",
    "travel_acceleration",
    "travel_jerk",
    "travel_speed",
    "wall_generator",
    "wall_loops",
    "wipe",
    "wipe_distance",
    "wipe_speed",
    "wipe_tower_cone_angle",
    "wipe_tower_extra_rib_length",
    "wipe_tower_extra_spacing",
    "wipe_tower_filament",
    "wipe_tower_no_sparse_layers",
    "wipe_tower_wall_type",
    "wipe_tower_x",
    "wipe_tower_y",
    "z_hop",
];

fn listed(list: &[&str], key: &[u16]) -> bool {
    String::from_utf16(key).is_ok_and(|k| list.binary_search(&k.as_str()).is_ok())
}

/// `flatten`: a preset's effective configuration as engine wire strings,
/// restricted to the safe engine keys. `null` is the empty string.
pub fn flatten(node: &PresetNode) -> WireConfig {
    node.effective
        .iter()
        .filter(|(key, _)| {
            !listed(META_KEYS, key)
                && (listed(SAFE_KEYS, key)
                    || listed(super::wave_overhangs::generated::WAVE_OVERHANG_KEYS, key))
        })
        .map(|(key, value)| {
            let wire = match value {
                Value::Null => Vec::new(),
                Value::Array(items) => {
                    let mut out = Vec::new();
                    for (i, item) in items.iter().enumerate() {
                        if i > 0 {
                            out.push(collection_delimiter(key));
                        }
                        out.extend(value_to_string(item));
                    }
                    out
                }
                Value::Object(_) => json_stringify(value),
                other => value_to_string(other),
            };
            (key.clone(), wire)
        })
        .collect()
}

/// `SlicerProfile`. Its configuration is the machine, process and filament
/// flattenings overlaid in that order.
#[derive(Debug, Clone, PartialEq)]
pub struct Profile {
    pub id: Vec<u16>,
    pub display_name: Vec<u16>,
    pub machine_name: Vec<u16>,
    pub process_name: Vec<u16>,
    /// The filament preset name before its `@` qualifier.
    pub filament_name: Vec<u16>,
    pub filament_preset_name: Vec<u16>,
    pub filament_vendor: Option<Vec<u16>>,
    pub machine_preset_id: String,
    pub process_preset_id: String,
    pub filament_preset_id: String,
    parts: [Arc<WireConfig>; 3],
}
impl Profile {
    /// One key of [`Self::config`], without merging the whole configuration.
    pub fn config_value(&self, key: &str) -> Option<&[u16]> {
        let key: Vec<u16> = key.encode_utf16().collect();
        self.parts
            .iter()
            .rev()
            .find_map(|part| part.get(&key))
            .map(Vec::as_slice)
    }
    /// The machine, process and filament flattenings, in that order.
    pub fn parts(&self) -> &[Arc<WireConfig>; 3] {
        &self.parts
    }
    /// `{ ...machine, ...process, ...filament }`.
    pub fn config(&self) -> WireConfig {
        let mut merged = WireConfig::new();
        for part in &self.parts {
            merged.extend(part.iter().map(|(k, v)| (k.clone(), v.clone())));
        }
        merged
    }
}

names!(DiagnosticCode {
    ProfileCorpusPinnedOverlay => "profile-corpus-pinned-overlay",
    InvalidPresetGraph => "invalid-preset-graph",
    NoCompatibleProcess => "no-compatible-process",
    NoCompatibleFilament => "no-compatible-filament",
    UnresolvedCompatibility => "unresolved-compatibility",
});
/// `ProfileCatalogDiagnostic`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Diagnostic {
    pub code: DiagnosticCode,
    /// `warning` for the provenance note, otherwise `error`.
    pub error: bool,
    pub message: Vec<u16>,
    pub machine_name: Option<Vec<u16>>,
    pub process_name: Option<Vec<u16>>,
    pub preset_id: Option<String>,
}

/// `ProfileCatalogLoadError`: the graph diagnostics of a refused catalog.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CatalogError<E> {
    Invalid(Vec<Diagnostic>),
    Collation(E),
}

/// A validated preset graph and its compiled profiles.
#[derive(Debug, Clone, PartialEq)]
pub struct ProfileCatalog {
    graph: PresetGraph,
    profiles: Vec<Profile>,
    diagnostics: Vec<Diagnostic>,
}

fn units(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}
fn concat(parts: &[&[u16]]) -> Vec<u16> {
    parts.concat()
}
/// `name.split('@')[0].trim()`.
fn short(name: &[u16]) -> Vec<u16> {
    let head = name.split(|u| *u == u16::from(b'@')).next().unwrap_or(&[]);
    trim_utf16(head).to_vec()
}
/// `filamentVendorOf`: the declared `filament_vendor`, trimmed.
fn filament_vendor(node: &PresetNode) -> Option<Vec<u16>> {
    let declared = node.effective.get(&units("filament_vendor"));
    let first = match declared {
        Some(Value::Array(items)) => items.first(),
        other => other,
    };
    match first {
        Some(Value::String(text)) => {
            let trimmed = trim_utf16(text);
            (!trimmed.is_empty()).then(|| trimmed.to_vec())
        }
        _ => None,
    }
}
fn error(code: DiagnosticCode, message: Vec<u16>) -> Diagnostic {
    Diagnostic {
        code,
        error: true,
        message,
        machine_name: None,
        process_name: None,
        preset_id: None,
    }
}
fn graph_diagnostics(issues: &[Issue]) -> Vec<Diagnostic> {
    issues
        .iter()
        .map(|i| {
            error(
                DiagnosticCode::InvalidPresetGraph,
                concat(&[&i.path, &units(": "), &i.message]),
            )
        })
        .collect()
}

impl ProfileCatalog {
    /// `ProfileCatalog.fromRaw`: build the graph, then compile every visible
    /// compatible combination. A refused graph exposes no partial catalog.
    pub fn build<C: Collation>(
        input: &Value,
        collation: &mut C,
    ) -> Result<Self, CatalogError<C::Error>> {
        let graph = match PresetGraph::build(input, collation) {
            Ok(graph) => graph,
            Err(BuildError::Collation(e)) => return Err(CatalogError::Collation(e)),
            Err(BuildError::Graph(issues)) => {
                return Err(CatalogError::Invalid(graph_diagnostics(&issues)));
            }
            Err(BuildError::MalformedUri) => {
                return Err(CatalogError::Invalid(vec![error(
                    DiagnosticCode::InvalidPresetGraph,
                    units("URI malformed"),
                )]));
            }
        };
        let (profiles, diagnostics) = compile(&graph);
        Ok(Self {
            graph,
            profiles,
            diagnostics,
        })
    }
    pub fn graph(&self) -> &PresetGraph {
        &self.graph
    }
    pub fn profiles(&self) -> &[Profile] {
        &self.profiles
    }
    pub fn diagnostics(&self) -> &[Diagnostic] {
        &self.diagnostics
    }
    /// `reconcileSelection`: the pinned selection policy, or why it cannot run.
    pub fn reconcile(&self, request: &SelectionRequest) -> Result<Selection, &'static str> {
        self.graph.resolve_selection(request).map_err(|_| {
            "The selected printer preset is no longer available in the validated profile catalog."
        })
    }
}

fn compile(graph: &PresetGraph) -> (Vec<Profile>, Vec<Diagnostic>) {
    let mut profiles = Vec::new();
    let mut diagnostics = vec![Diagnostic {
        code: DiagnosticCode::ProfileCorpusPinnedOverlay,
        error: false,
        message: units(
            "Profile corpus uses exact same-path blobs from the pinned engine tree plus SHA-256-locked OrcaXR target-printer adaptations.",
        ),
        machine_name: None,
        process_name: None,
        preset_id: None,
    }];
    let unresolved = |what: &str,
                      candidate: &PresetNode,
                      machine: &PresetNode,
                      process: &PresetNode,
                      tail: &[u16]| {
        Diagnostic {
            code: DiagnosticCode::UnresolvedCompatibility,
            error: true,
            message: concat(&[
                &units(&format!("Compatibility for {what} ")),
                &candidate.name,
                tail,
                &units(
                    " depends on an engine expression that the browser catalog cannot evaluate.",
                ),
            ]),
            machine_name: Some(machine.name.clone()),
            process_name: Some(process.name.clone()),
            preset_id: Some(candidate.id.clone()),
        }
    };
    let compatible = |a: &Assessment| a.status == Status::Compatible;
    for machine in graph.selectable(Kind::Machine, None) {
        let mut processes = Vec::new();
        for process in graph.selectable(Kind::Process, None) {
            let assessment = graph.assess_printer(process, machine);
            if compatible(&assessment) {
                processes.push(process);
            } else if assessment.status == Status::Unresolved {
                diagnostics.push(unresolved(
                    "process",
                    process,
                    machine,
                    process,
                    &concat(&[&units(" on "), &machine.name]),
                ));
            }
        }
        if processes.is_empty() {
            diagnostics.push(Diagnostic {
                machine_name: Some(machine.name.clone()),
                ..error(
                    DiagnosticCode::NoCompatibleProcess,
                    concat(&[
                        &machine.name,
                        &units(" has no visible compatible process preset in the installed profile corpus."),
                    ]),
                )
            });
            continue;
        }
        let machine_config = Arc::new(flatten(machine));
        for process in processes {
            let mut filaments = Vec::new();
            for filament in graph.selectable(Kind::Filament, None) {
                let printer = graph.assess_printer(filament, machine);
                let print =
                    compatible(&printer).then(|| graph.assess_print(filament, process, machine));
                if compatible(&printer) && print.as_ref().is_some_and(compatible) {
                    filaments.push(filament);
                } else if printer.status == Status::Unresolved
                    || print
                        .as_ref()
                        .is_some_and(|p| p.status == Status::Unresolved)
                {
                    diagnostics.push(unresolved(
                        "filament",
                        filament,
                        machine,
                        process,
                        &concat(&[
                            &units(" with "),
                            &machine.name,
                            &units(" / "),
                            &process.name,
                        ]),
                    ));
                }
            }
            if filaments.is_empty() {
                diagnostics.push(Diagnostic {
                    machine_name: Some(machine.name.clone()),
                    process_name: Some(process.name.clone()),
                    ..error(
                        DiagnosticCode::NoCompatibleFilament,
                        concat(&[
                            &machine.name,
                            &units(" / "),
                            &process.name,
                            &units(" has no visible compatible filament preset in the installed profile corpus."),
                        ]),
                    )
                });
                continue;
            }
            let process_config = Arc::new(flatten(process));
            let process_short = short(&process.name);
            for filament in filaments {
                let filament_short = short(&filament.name);
                let separator = units(" \u{b7} ");
                profiles.push(Profile {
                    id: concat(&[
                        &machine.name,
                        &units("|"),
                        &process.name,
                        &units("|"),
                        &filament.name,
                    ]),
                    display_name: concat(&[
                        &machine.name,
                        &separator,
                        &process_short,
                        &separator,
                        &filament_short,
                    ]),
                    machine_name: machine.name.clone(),
                    process_name: process.name.clone(),
                    filament_name: filament_short,
                    filament_preset_name: filament.name.clone(),
                    filament_vendor: filament_vendor(filament),
                    machine_preset_id: machine.id.clone(),
                    process_preset_id: process.id.clone(),
                    filament_preset_id: filament.id.clone(),
                    parts: [
                        machine_config.clone(),
                        process_config.clone(),
                        Arc::new(flatten(filament)),
                    ],
                });
            }
        }
    }
    (profiles, deduplicate(diagnostics))
}
/// `deduplicateDiagnostics`: keyed by the `|`-joined code, machine, process
/// and preset; the first position keeps the last value.
fn deduplicate(diagnostics: Vec<Diagnostic>) -> Vec<Diagnostic> {
    let key = |d: &Diagnostic| {
        let bar = units("|");
        concat(&[
            &units(d.code.as_str()),
            &bar,
            d.machine_name.as_deref().unwrap_or(&[]),
            &bar,
            d.process_name.as_deref().unwrap_or(&[]),
            &bar,
            &units(d.preset_id.as_deref().unwrap_or("")),
        ])
    };
    let mut unique: Vec<(Vec<u16>, Diagnostic)> = Vec::new();
    for diagnostic in diagnostics {
        let k = key(&diagnostic);
        match unique.iter_mut().find(|(existing, _)| *existing == k) {
            Some((_, slot)) => *slot = diagnostic,
            None => unique.push((k, diagnostic)),
        }
    }
    unique.into_iter().map(|(_, d)| d).collect()
}

impl ProfileCatalog {
    /// `catalogPreflightTarget`: the exact profile of the selected machine,
    /// process and primary filament, then per physical tool the profile with
    /// that machine and process and the head's filament. An inexact or missing
    /// preset leaves its slot unbound for preflight to report. A target with
    /// more than `max_tools` tools is refused instead of allocated.
    pub fn preflight_target(
        &self,
        machine: &str,
        process: &str,
        filament: &str,
        heads: &[Option<String>],
        tool_count: f64,
        max_tools: usize,
    ) -> Result<crate::slicing::profile::Target, crate::slicing::preflight::Error> {
        use crate::slicing::profile::{Profile as TargetProfile, Source, Target};
        // `Array.from({ length })` applies ToLength.
        let length = if tool_count.is_nan() || tool_count <= 0.0 {
            0.0
        } else {
            tool_count.floor()
        };
        if length > max_tools as f64 {
            return Err(crate::slicing::preflight::Error::Limits);
        }
        let find = |filament: &str| {
            self.profiles.iter().find(|p| {
                p.machine_preset_id == machine
                    && p.process_preset_id == process
                    && p.filament_preset_id == filament
            })
        };
        let exact = (!machine.is_empty() && !process.is_empty() && !filament.is_empty())
            .then(|| find(filament))
            .flatten();
        let target = |p: &Profile| TargetProfile {
            machine_preset_id: Some(crate::model::Text::from_utf8(&p.machine_preset_id)),
            process_preset_id: Some(crate::model::Text::from_utf8(&p.process_preset_id)),
            filament_preset_id: Some(crate::model::Text::from_utf8(&p.filament_preset_id)),
            config: p.config(),
        };
        let filaments = (0..length as usize)
            .map(|tool| {
                let head = heads
                    .get(tool)
                    .cloned()
                    .flatten()
                    .filter(|h| !h.is_empty())?;
                exact?;
                find(&head).map(target)
            })
            .collect();
        Ok(Target {
            primary: exact.map(target),
            filaments,
            tool_count,
            source: Source::Catalog,
        })
    }

    /// Resolve an attested bundled filament preset for a Moonraker slot against
    /// the current project's printer profile and nozzle diameter.
    pub fn match_filament_for_project(
        &self,
        state: &crate::model::ProjectState,
        slot: &orcaxr_contracts::project_intent_types::MoonrakerFilamentSlot,
    ) -> Option<MatchedCatalogFilament> {
        let target_machine_id = state
            .printer
            .profile_id
            .as_ref()
            .map(|t| String::from_utf16_lossy(t.units()));
        let target_model = match state.config.value() {
            Value::Object(entries) => entries.get(&units("printer_model")).and_then(|v| match v {
                Value::String(s) => Some(String::from_utf16_lossy(trim_utf16(s))),
                Value::Array(a) => a.first().and_then(|x| match x {
                    Value::String(s) => Some(String::from_utf16_lossy(trim_utf16(s))),
                    _ => None,
                }),
                _ => None,
            }),
            _ => None,
        };

        let mut seen = std::collections::BTreeSet::new();
        let mut profiles: Vec<&Profile> = Vec::new();
        for profile in &self.profiles {
            let machine_matches = target_machine_id.as_deref().is_some_and(|id| {
                !id.is_empty()
                    && (profile.machine_preset_id == id
                        || String::from_utf16_lossy(&profile.machine_name) == id
                        || String::from_utf16_lossy(&profile.id) == id)
            }) || target_model.as_deref().is_some_and(|model| {
                !model.is_empty()
                    && profile
                        .config_value("printer_model")
                        .is_some_and(|pm| String::from_utf16_lossy(trim_utf16(pm)) == model)
            });
            if !machine_matches {
                continue;
            }
            if seen.insert(profile.filament_preset_id.clone()) {
                profiles.push(profile);
            }
        }
        if profiles.is_empty() {
            return None;
        }

        let candidates: Vec<FilamentPresetCandidate> = profiles
            .iter()
            .map(|profile| {
                let filament_part = &profile.parts()[2];
                let get = |k: &str| {
                    filament_part
                        .get(&units(k))
                        .map(|v| String::from_utf16_lossy(trim_utf16(v)))
                };
                let material = get("filament_type").unwrap_or_default();
                let is_support = get("filament_is_support")
                    .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
                let is_soluble = get("filament_soluble")
                    .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
                FilamentPresetCandidate {
                    preset_id: profile.filament_preset_id.clone(),
                    preset_name: String::from_utf16_lossy(&profile.filament_preset_name),
                    material,
                    vendor: profile
                        .filament_vendor
                        .as_ref()
                        .map(|v| String::from_utf16_lossy(v)),
                    is_support,
                    is_soluble,
                }
            })
            .collect();

        let material_str = String::from_utf16_lossy(&slot.material);
        let sub_type_str = match &slot.sub_type {
            orcaxr_contracts::project_intent_types::OptionalText::Value(v) => {
                Some(String::from_utf16_lossy(v))
            }
            orcaxr_contracts::project_intent_types::OptionalText::Absent(_) => None,
        };
        let vendor_owned = String::from_utf16_lossy(&slot.vendor);
        let vendor_str = (!vendor_owned.trim().is_empty()).then_some(vendor_owned);
        let material_raw_str = match &slot.material_raw {
            orcaxr_contracts::project_intent_types::OptionalText::Value(v) => {
                Some(String::from_utf16_lossy(v))
            }
            orcaxr_contracts::project_intent_types::OptionalText::Absent(_) => None,
        };
        let reported = ReportedFilamentSlot {
            material: &material_str,
            sub_type: sub_type_str.as_deref(),
            vendor: vendor_str.as_deref(),
            material_raw: material_raw_str.as_deref(),
        };
        let matched = match_filament_preset(&candidates, &reported)?;
        let profile = profiles
            .into_iter()
            .find(|p| p.filament_preset_id == matched.preset_id)?;
        let mut config_map = std::collections::BTreeMap::new();
        for (k, v) in profile.parts()[2].iter() {
            config_map.insert(k.clone(), Value::String(v.clone()));
        }
        let config_value = Value::Object(config_map);
        let config_json = json_stringify(&config_value);
        let preset_hash = format!("fnv1a64:{}", super::library::fnv1a64_text(&config_json));
        let config = crate::model::JsonObject::new(config_value).ok()?;
        let nozzle_diameter_mm = profile
            .config_value("nozzle_diameter")
            .and_then(|v| {
                let s = String::from_utf16_lossy(trim_utf16(v));
                s.split([',', ';']).next()?.trim().parse::<f64>().ok()
            })
            .filter(|v| v.is_finite() && *v > 0.0);

        Some(MatchedCatalogFilament {
            preset_id: profile.filament_preset_id.clone(),
            preset_name: String::from_utf16_lossy(&profile.filament_preset_name),
            vendor: profile
                .filament_vendor
                .as_ref()
                .map(|v| String::from_utf16_lossy(v)),
            preset_hash,
            nozzle_diameter_mm,
            config,
        })
    }
}

#[derive(Debug, Clone)]
pub struct MatchedCatalogFilament {
    pub preset_id: String,
    pub preset_name: String,
    pub vendor: Option<String>,
    pub preset_hash: String,
    pub nozzle_diameter_mm: Option<f64>,
    pub config: crate::model::ConfigMap,
}

#[derive(Debug, Clone)]
pub struct ReportedFilamentSlot<'a> {
    pub material: &'a str,
    pub sub_type: Option<&'a str>,
    pub vendor: Option<&'a str>,
    pub material_raw: Option<&'a str>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FilamentPresetCandidate {
    pub preset_id: String,
    pub preset_name: String,
    pub material: String,
    pub vendor: Option<String>,
    pub is_support: bool,
    pub is_soluble: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FilamentPresetMatch {
    pub preset_id: String,
    pub vendor_matched: bool,
    pub grade_matched: bool,
}

fn fold_alnum(value: &str) -> String {
    value
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

fn split_words(value: &str) -> Vec<&str> {
    value.split_whitespace().filter(|w| !w.is_empty()).collect()
}

fn preset_head(preset_name: &str) -> &str {
    preset_name.split('@').next().unwrap_or("").trim()
}

/// Word-boundary ASCII case-insensitive token/phrase check.
pub fn contains_word_phrase_ci(haystack: &str, phrase: &str) -> bool {
    let h: Vec<u8> = haystack
        .bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() {
                b.to_ascii_lowercase()
            } else {
                b' '
            }
        })
        .collect();
    let p: Vec<u8> = phrase
        .bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() {
                b.to_ascii_lowercase()
            } else {
                b' '
            }
        })
        .collect();
    let h_words: Vec<&[u8]> = h.split(|&b| b == b' ').filter(|w| !w.is_empty()).collect();
    let p_words: Vec<&[u8]> = p.split(|&b| b == b' ').filter(|w| !w.is_empty()).collect();
    if p_words.is_empty() || p_words.len() > h_words.len() {
        return false;
    }
    h_words
        .windows(p_words.len())
        .any(|win| win == p_words.as_slice())
}

/// Whether `text` explicitly names a breakaway/dedicated PLA support grade.
pub fn is_breakaway_support_text(text: &str) -> bool {
    contains_word_phrase_ci(text, "breakaway")
        || contains_word_phrase_ci(text, "support for pla")
        || contains_word_phrase_ci(text, "pla s")
        || contains_word_phrase_ci(text, "pla-s")
}

/// Whether a reported slot carries a support-material grade/tag.
pub fn is_support_slot_tagged(
    material: &str,
    sub_type: Option<&str>,
    material_raw: Option<&str>,
) -> bool {
    let mat = fold_alnum(material);
    if matches!(mat.as_str(), "pva" | "bvoh" | "hips") {
        return true;
    }
    let check = |s: &str| {
        is_breakaway_support_text(s)
            || contains_word_phrase_ci(s, "support")
            || contains_word_phrase_ci(s, "soluble")
    };
    check(material) || sub_type.is_some_and(check) || material_raw.is_some_and(check)
}

fn canonical_support_grade(text: &str) -> Option<&'static str> {
    let f = fold_alnum(text);
    if f.is_empty() {
        return None;
    }
    if f == "breakaway"
        || f == "breakawaysupport"
        || f == "breakawaysupportforpla"
        || f == "supportforpla"
        || f == "plas"
        || f == "support"
        || f == "supportw"
        || f == "supportg"
    {
        return Some("breakaway");
    }
    if f == "soluble" || f == "watersoluble" {
        return Some("soluble");
    }
    None
}

pub fn filament_preset_vendor(candidate: &FilamentPresetCandidate) -> String {
    if let Some(vendor) = candidate.vendor.as_deref() {
        let trimmed = vendor.trim();
        if !trimmed.is_empty() {
            return trimmed.to_owned();
        }
    }
    split_words(preset_head(&candidate.preset_name))
        .first()
        .copied()
        .unwrap_or("")
        .to_owned()
}

pub fn filament_preset_grade(candidate: &FilamentPresetCandidate) -> String {
    let mut remaining = split_words(preset_head(&candidate.preset_name));
    let vendor_str = filament_preset_vendor(candidate);
    let vendor_words = split_words(&vendor_str);
    if !vendor_words.is_empty()
        && remaining.len() >= vendor_words.len()
        && vendor_words
            .iter()
            .enumerate()
            .all(|(i, w)| fold_alnum(remaining[i]) == fold_alnum(w))
    {
        remaining = remaining[vendor_words.len()..].to_vec();
    }
    if !remaining.is_empty() && fold_alnum(remaining[0]) == fold_alnum(&candidate.material) {
        remaining = remaining[1..].to_vec();
    }
    remaining.join(" ")
}

fn candidate_is_support(candidate: &FilamentPresetCandidate) -> bool {
    candidate.is_support
        || candidate.is_soluble
        || is_breakaway_support_text(&candidate.preset_name)
        || matches!(
            fold_alnum(&candidate.material).as_str(),
            "pva" | "bvoh" | "hips"
        )
}

fn material_and_support_compatible(
    candidate: &FilamentPresetCandidate,
    slot: &ReportedFilamentSlot<'_>,
) -> bool {
    let wanted = fold_alnum(slot.material);
    if wanted.is_empty() || fold_alnum(&candidate.material) != wanted {
        return false;
    }
    let slot_support = is_support_slot_tagged(slot.material, slot.sub_type, slot.material_raw);
    let cand_support = candidate_is_support(candidate);
    // Support-tagged slots must NEVER fall back to plain non-support presets,
    // and plain non-support slots must NEVER pick dedicated support presets.
    slot_support == cand_support
}

fn grades_match(preset_grade: &str, wanted_grade: &str, support_tagged: bool) -> bool {
    let fp = fold_alnum(preset_grade);
    let fw = fold_alnum(wanted_grade);
    if fp == fw {
        return true;
    }
    if support_tagged
        && let (Some(cp), Some(cw)) = (
            canonical_support_grade(preset_grade),
            canonical_support_grade(wanted_grade),
        )
    {
        return cp == cw;
    }
    false
}

/// Support-aware preset agreement check matching `filamentPresetAgreesWithSlot`.
pub fn filament_preset_agrees_with_slot(
    candidate: &FilamentPresetCandidate,
    slot: &ReportedFilamentSlot<'_>,
) -> bool {
    if !material_and_support_compatible(candidate, slot) {
        return false;
    }
    let vendor = fold_alnum(slot.vendor.unwrap_or(""));
    if !vendor.is_empty() && fold_alnum(&filament_preset_vendor(candidate)) != vendor {
        return false;
    }
    let grade = slot.sub_type.unwrap_or("");
    let folded_grade = fold_alnum(grade);
    if !folded_grade.is_empty() {
        let preset_grade = filament_preset_grade(candidate);
        let support_tagged =
            is_support_slot_tagged(slot.material, slot.sub_type, slot.material_raw);
        if !grades_match(&preset_grade, grade, support_tagged) {
            return false;
        }
    }
    true
}

/// Support-aware preset matcher (`matchFilamentPreset`), prohibiting fallback
/// from support-tagged slots to plain non-support presets.
pub fn match_filament_preset(
    candidates: &[FilamentPresetCandidate],
    slot: &ReportedFilamentSlot<'_>,
) -> Option<FilamentPresetMatch> {
    let wanted_vendor = fold_alnum(slot.vendor.unwrap_or(""));
    let wanted_grade_raw = slot.sub_type.unwrap_or("");
    let wanted_grade = fold_alnum(wanted_grade_raw);
    let support_tagged = is_support_slot_tagged(slot.material, slot.sub_type, slot.material_raw);
    let mut best: Option<(&FilamentPresetCandidate, u32, bool, bool)> = None;
    for candidate in candidates {
        if !material_and_support_compatible(candidate, slot) {
            continue;
        }
        let vendor_matched = !wanted_vendor.is_empty()
            && fold_alnum(&filament_preset_vendor(candidate)) == wanted_vendor;
        let preset_grade_raw = filament_preset_grade(candidate);
        let preset_grade = fold_alnum(&preset_grade_raw);
        let grade_matched = if wanted_grade.is_empty() {
            preset_grade.is_empty()
        } else {
            grades_match(&preset_grade_raw, wanted_grade_raw, support_tagged)
        };
        let score = (if vendor_matched { 8 } else { 0 })
            + (if grade_matched { 4 } else { 0 })
            + (if preset_grade.is_empty() { 1 } else { 0 });
        let better = match best {
            None => true,
            Some((prev, prev_score, _, _)) => {
                score > prev_score
                    || (score == prev_score
                        && shorter_name(&candidate.preset_name, &prev.preset_name))
            }
        };
        if better {
            best = Some((candidate, score, vendor_matched, grade_matched));
        }
    }
    best.map(
        |(candidate, _, vendor_matched, grade_matched)| FilamentPresetMatch {
            preset_id: candidate.preset_id.clone(),
            vendor_matched,
            grade_matched,
        },
    )
}

fn shorter_name(left: &str, right: &str) -> bool {
    let l_len = left.encode_utf16().count();
    let r_len = right.encode_utf16().count();
    if l_len != r_len {
        return l_len < r_len;
    }
    left.to_ascii_lowercase()
        .cmp(&right.to_ascii_lowercase())
        .then_with(|| left.cmp(right))
        .is_lt()
}

/// Wire entrypoint for `FilamentPresetMatchRequest` → `FilamentPresetMatchReply`.
pub fn match_filament_preset_wire(
    request: &orcaxr_contracts::project_intent_types::FilamentPresetMatchRequest,
) -> orcaxr_contracts::project_intent_types::FilamentPresetMatchReply {
    use orcaxr_contracts::project_intent_types as wire;
    let opt = |v: &wire::OptionalText| match v {
        wire::OptionalText::Value(u) => Some(String::from_utf16_lossy(u)),
        wire::OptionalText::Absent(_) => None,
    };
    let to_candidate = |c: &wire::FilamentPresetMatchCandidate| FilamentPresetCandidate {
        preset_id: String::from_utf16_lossy(&c.preset_id),
        preset_name: String::from_utf16_lossy(&c.preset_name),
        material: String::from_utf16_lossy(&c.material),
        vendor: opt(&c.vendor),
        is_support: c.is_support,
        is_soluble: c.is_soluble,
    };
    match request {
        wire::FilamentPresetMatchRequest::Match(lookup) => {
            let candidates: Vec<FilamentPresetCandidate> =
                lookup.candidates.iter().map(to_candidate).collect();
            let material = String::from_utf16_lossy(&lookup.slot.material);
            let sub_type = opt(&lookup.slot.sub_type);
            let vendor = opt(&lookup.slot.vendor);
            let material_raw = opt(&lookup.slot.material_raw);
            let slot = ReportedFilamentSlot {
                material: &material,
                sub_type: sub_type.as_deref(),
                vendor: vendor.as_deref(),
                material_raw: material_raw.as_deref(),
            };
            match match_filament_preset(&candidates, &slot) {
                Some(m) => {
                    wire::FilamentPresetMatchReply::Matched(wire::FilamentPresetMatchResult {
                        preset_id: m.preset_id.encode_utf16().collect(),
                        vendor_matched: m.vendor_matched,
                        grade_matched: m.grade_matched,
                    })
                }
                None => wire::FilamentPresetMatchReply::Unmatched(wire::Empty {}),
            }
        }
        wire::FilamentPresetMatchRequest::Agrees(lookup) => {
            let candidate = to_candidate(&lookup.candidate);
            let material = String::from_utf16_lossy(&lookup.slot.material);
            let sub_type = opt(&lookup.slot.sub_type);
            let vendor = opt(&lookup.slot.vendor);
            let material_raw = opt(&lookup.slot.material_raw);
            let slot = ReportedFilamentSlot {
                material: &material,
                sub_type: sub_type.as_deref(),
                vendor: vendor.as_deref(),
                material_raw: material_raw.as_deref(),
            };
            wire::FilamentPresetMatchReply::Agrees(filament_preset_agrees_with_slot(
                &candidate, &slot,
            ))
        }
    }
}
