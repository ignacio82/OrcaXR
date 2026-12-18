//! Deterministic geometry printability analyzer for active or requested plates
//! (`PrintabilityAuditRequest` → `PrintabilityReport`).
//!
//! Evaluates printable object instances (`VolumeRole::Model`) in plate space via
//! an $O(N)$ `1.0 mm × 1.0 mm` 2D XY Z-interval grid, resolving effective
//! process/plate/object settings to compute overhangs (over bed vs. over model),
//! severe overhangs, bridge spans, thin features, bed contact, floating parts,
//! slenderness ratios, and actionable setting remediations.

use crate::assets::AssetRepository;
use crate::js_math;
use crate::js_math::convert::{trim_utf16, utf16_number};
use crate::mesh::{IndexedMesh, decode_indexed};
use crate::model::{
    ConfigMap, Number, PhysicalFilament, ProjectObject, ProjectPlate, ProjectState, Transform,
    VolumeRole,
};
use crate::picking::{Matrix, apply, compose, multiply};
use crate::placement::{
    AutoOrientTriangle, candidate_pose_for_normal, cluster_orientation_normals, rotate_vector,
    score_orientation_normal,
};
use crate::settings::{ConfigResolutionRequest, resolve_config};
use orcaxr_contracts::canonical::Value;
use orcaxr_contracts::project_intent_types as wire;
use std::collections::{HashMap, VecDeque};

pub const RISK_NONE: u8 = 0x00;
pub const RISK_OVERHANG: u8 = 0x01;
pub const RISK_SEVERE_OVERHANG: u8 = 0x02;
pub const RISK_LONG_BRIDGE: u8 = 0x04;
pub const RISK_THIN_FEATURE: u8 = 0x08;
pub const RISK_FLOATING: u8 = 0x10;

const BED_CONTACT_TOL_MM: f64 = 0.15;
const SEVERE_OVERHANG_DEG: f64 = 15.0;
const BRIDGE_MAX_SLOPE_DEG: f64 = 20.0;
const LONG_BRIDGE_SPAN_MM: f64 = 12.0;
const DEFAULT_NOZZLE_DIAMETER_MM: f64 = 0.40;
const DEFAULT_LINE_WIDTH_RATIO: f64 = 1.05;
const THIN_FEATURE_MIN_FLOOR_MM: f64 = 0.45;
const THIN_FEATURE_MIN_MM: f64 = 0.05;
const MAX_AUDIT_FACETS: usize = 10_000_000;
const MAX_GRID_CELLS: usize = 2_097_152;
const DEFAULT_LAYER_HEIGHT_MM: f64 = 0.20;
const DEFAULT_SUPPORT_THRESHOLD_DEG: f64 = 30.0;
const SUPPORT_INTERFACE_MIN_OVERHANG_MM2: f64 = 25.0;
const SUPPORT_INTERFACE_MIN_SEVERE_PCT: f64 = 5.0;
const ORIENTATION_DEDUP_COS: f64 = 0.999;

fn units(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

fn refusal(
    code: wire::PrintabilityRefusalCode,
    message: impl AsRef<str>,
) -> wire::PrintabilityAuditRefusal {
    wire::PrintabilityAuditRefusal {
        code,
        message: units(message.as_ref()),
    }
}

fn refused(
    code: wire::PrintabilityRefusalCode,
    message: impl AsRef<str>,
) -> wire::PrintabilityReport {
    wire::PrintabilityReport::Refused(refusal(code, message))
}

fn fnv1a64_hex(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

fn single_override(key: &str, value: &str) -> Vec<wire::PrintabilitySettingOverride> {
    vec![wire::PrintabilitySettingOverride {
        setting_key: units(key),
        value: units(value),
    }]
}

fn affine_det(m: &Matrix) -> f64 {
    m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9])
        + m[8] * (m[1] * m[6] - m[2] * m[5])
}

fn config_lookup<'a>(
    resolved: Option<&crate::settings::ConfigView<'a>>,
    state: &'a ProjectState,
    plate: &'a ProjectPlate,
    object: Option<&'a ProjectObject>,
    key: &[u16],
) -> Option<&'a Value> {
    if let Some(view) = resolved
        && let Some(v) = view.get(key)
    {
        return Some(v);
    }
    let fallback_map = |map: &'a ConfigMap| -> Option<&'a Value> {
        match map.value() {
            Value::Object(entries) => entries.get(key),
            _ => None,
        }
    };
    if let Some(obj) = object
        && let Some(v) = fallback_map(&obj.config)
    {
        return Some(v);
    }
    if let Some(v) = fallback_map(&plate.config) {
        return Some(v);
    }
    if let Some(v) = fallback_map(&state.config) {
        return Some(v);
    }
    state.settings_base_config.as_ref().and_then(fallback_map)
}

fn value_as_bool(value: &Value) -> Option<bool> {
    match value {
        Value::Bool(b) => Some(*b),
        Value::Number(n) => Some(*n != 0.0),
        Value::String(text) => {
            let trimmed = trim_utf16(text);
            let eq = |word: &str| {
                trimmed.len() == word.len()
                    && trimmed
                        .iter()
                        .zip(word.bytes())
                        .all(|(u, b)| *u < 0x80 && (*u as u8).eq_ignore_ascii_case(&b))
            };
            if eq("1") || eq("true") {
                Some(true)
            } else if eq("0") || eq("false") {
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

fn value_as_ascii_lower(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => {
            Some(String::from_utf16_lossy(trim_utf16(text)).to_ascii_lowercase())
        }
        Value::Array(items) => items.first().and_then(value_as_ascii_lower),
        _ => None,
    }
}

fn value_as_line_width_mm(value: &Value, nozzle_diameter_mm: f64) -> Option<f64> {
    match value {
        Value::Number(n) if n.is_finite() => {
            if *n <= 0.0 {
                Some(nozzle_diameter_mm * DEFAULT_LINE_WIDTH_RATIO)
            } else {
                Some(*n)
            }
        }
        Value::String(text) => {
            let trimmed = trim_utf16(text);
            if trimmed.is_empty() {
                return None;
            }
            if trimmed.last() == Some(&(b'%' as u16)) {
                let pct_slice = trim_utf16(&trimmed[..trimmed.len() - 1]);
                let pct = utf16_number(pct_slice);
                if pct.is_finite() && pct > 0.0 {
                    return Some(nozzle_diameter_mm * (pct / 100.0));
                }
                return None;
            }
            let parsed = utf16_number(trimmed);
            if !parsed.is_finite() {
                return None;
            }
            if parsed <= 0.0 {
                Some(nozzle_diameter_mm * DEFAULT_LINE_WIDTH_RATIO)
            } else {
                Some(parsed)
            }
        }
        Value::Array(items) => items
            .first()
            .and_then(|item| value_as_line_width_mm(item, nozzle_diameter_mm)),
        _ => None,
    }
}

struct EffectivePlateSettings {
    support_enabled: bool,
    brim_enabled: bool,
    wave_overhangs_enabled: bool,
    support_threshold_deg: f64,
    layer_height_mm: f64,
    initial_layer_height_mm: f64,
    nozzle_diameter_mm: f64,
    line_width_mm: f64,
    thin_wall_threshold_mm: f64,
}

struct EffectiveObjectSettings {
    support_threshold_deg: f64,
}

fn resolve_plate_settings(state: &ProjectState, plate: &ProjectPlate) -> EffectivePlateSettings {
    let resolved = resolve_config(
        state,
        ConfigResolutionRequest {
            plate_id: &plate.id,
            object_id: None,
            volume_id: None,
            layer_range_id: None,
        },
    )
    .ok();
    let view = resolved.as_ref().map(|r| &r.effective);

    let key_layer = units("layer_height");
    let key_init_layer = units("initial_layer_print_height");
    let key_first_layer = units("first_layer_height");
    let key_enable_support = units("enable_support");
    let key_wave_overhangs = units("wave_overhangs");
    let key_support_angle = units("support_threshold_angle");
    let key_brim_type = units("brim_type");
    let key_nozzle = units("nozzle_diameter");
    let key_line_width = units("line_width");
    let key_outer_wall_line_width = units("outer_wall_line_width");

    let nozzle_diameter_mm = config_lookup(view, state, plate, None, &key_nozzle)
        .and_then(value_as_f64)
        .filter(|v| *v > 0.0)
        .or_else(|| {
            state
                .filaments
                .physical
                .iter()
                .find(|f| f.enabled)
                .and_then(|f| f.nozzle_diameter_mm.map(|n| n.get()))
                .filter(|v| v.is_finite() && *v > 0.0)
        })
        .map(|v| js_math::max(0.15, js_math::min(2.0, v)))
        .unwrap_or(DEFAULT_NOZZLE_DIAMETER_MM);

    let line_width_mm = config_lookup(view, state, plate, None, &key_line_width)
        .and_then(|v| value_as_line_width_mm(v, nozzle_diameter_mm))
        .or_else(|| {
            config_lookup(view, state, plate, None, &key_outer_wall_line_width)
                .and_then(|v| value_as_line_width_mm(v, nozzle_diameter_mm))
        })
        .map(|v| js_math::max(0.15, js_math::min(3.0, v)))
        .unwrap_or_else(|| nozzle_diameter_mm * DEFAULT_LINE_WIDTH_RATIO);

    let thin_wall_threshold_mm = js_math::max(2.0 * line_width_mm, THIN_FEATURE_MIN_FLOOR_MM);

    let layer_height_mm = config_lookup(view, state, plate, None, &key_layer)
        .and_then(value_as_f64)
        .map(|v| js_math::max(0.04, js_math::min(1.2, v)))
        .unwrap_or(DEFAULT_LAYER_HEIGHT_MM);

    let initial_layer_height_mm = config_lookup(view, state, plate, None, &key_init_layer)
        .or_else(|| config_lookup(view, state, plate, None, &key_first_layer))
        .and_then(value_as_f64)
        .map(|v| js_math::max(0.04, js_math::min(1.5, v)))
        .unwrap_or_else(|| js_math::max(0.20, layer_height_mm));

    let support_threshold_deg = config_lookup(view, state, plate, None, &key_support_angle)
        .and_then(value_as_f64)
        .map(|v| js_math::max(0.0, js_math::min(90.0, v)))
        .unwrap_or(DEFAULT_SUPPORT_THRESHOLD_DEG);

    let plate_support = config_lookup(view, state, plate, None, &key_enable_support)
        .and_then(value_as_bool)
        .unwrap_or(false);
    let plate_wave_overhangs = config_lookup(view, state, plate, None, &key_wave_overhangs)
        .and_then(value_as_bool)
        .unwrap_or(false);

    let is_explicit_brim = |val: Option<String>| {
        matches!(
            val.as_deref(),
            Some("outer_only" | "inner_only" | "outer_and_inner" | "brim_ears")
        )
    };
    let plate_brim = is_explicit_brim(
        config_lookup(view, state, plate, None, &key_brim_type).and_then(value_as_ascii_lower),
    );

    let mut any_obj_support = plate_support;
    let mut any_obj_brim = plate_brim;
    for obj in plate.objects.iter() {
        if !obj.instances.iter().any(|inst| inst.printable) {
            continue;
        }
        let obj_resolved = resolve_config(
            state,
            ConfigResolutionRequest {
                plate_id: &plate.id,
                object_id: Some(&obj.id),
                volume_id: None,
                layer_range_id: None,
            },
        )
        .ok();
        let obj_view = obj_resolved.as_ref().map(|r| &r.effective);
        if config_lookup(obj_view, state, plate, Some(obj), &key_enable_support)
            .and_then(value_as_bool)
            .unwrap_or(false)
        {
            any_obj_support = true;
        }
        if is_explicit_brim(
            config_lookup(obj_view, state, plate, Some(obj), &key_brim_type)
                .and_then(value_as_ascii_lower),
        ) {
            any_obj_brim = true;
        }
    }

    EffectivePlateSettings {
        support_enabled: any_obj_support,
        brim_enabled: any_obj_brim,
        wave_overhangs_enabled: plate_wave_overhangs,
        support_threshold_deg,
        layer_height_mm,
        initial_layer_height_mm,
        nozzle_diameter_mm,
        line_width_mm,
        thin_wall_threshold_mm,
    }
}

fn resolve_object_settings(
    state: &ProjectState,
    plate: &ProjectPlate,
    object: &ProjectObject,
    plate_default_threshold: f64,
) -> EffectiveObjectSettings {
    let resolved = resolve_config(
        state,
        ConfigResolutionRequest {
            plate_id: &plate.id,
            object_id: Some(&object.id),
            volume_id: None,
            layer_range_id: None,
        },
    )
    .ok();
    let view = resolved.as_ref().map(|r| &r.effective);
    let key_support_angle = units("support_threshold_angle");
    let support_threshold_deg = config_lookup(view, state, plate, Some(object), &key_support_angle)
        .and_then(value_as_f64)
        .map(|v| js_math::max(0.0, js_math::min(90.0, v)))
        .unwrap_or(plate_default_threshold);
    EffectiveObjectSettings {
        support_threshold_deg,
    }
}

struct TransformedVolume {
    indices: Vec<u32>,
    positions: Vec<[f64; 3]>,
    mirrored: bool,
    support_threshold_deg: f64,
    instance_idx: usize,
    object_idx: usize,
    instance_id: Vec<u16>,
    object_id: Vec<u16>,
    volume_id: Vec<u16>,
}

#[derive(Default)]
struct ObjectOverhangStats {
    total_surface_area: f64,
    overhang_over_bed_area_mm2: f64,
    overhang_over_model_area_mm2: f64,
    severe_overhang_area: f64,
}

#[derive(Default)]
struct InstanceStats {
    min: [f64; 3],
    max: [f64; 3],
    bed_contact_area_mm2: f64,
    has_geometry: bool,
}

impl InstanceStats {
    fn new() -> Self {
        Self {
            min: [f64::INFINITY; 3],
            max: [f64::NEG_INFINITY; 3],
            bed_contact_area_mm2: 0.0,
            has_geometry: false,
        }
    }
}

#[derive(Clone, Copy)]
struct Crossing {
    z: f64,
    upward: bool,
    slope_deg: f64,
}

#[derive(Clone, Copy)]
struct ZInterval {
    z_bot: f64,
    z_top: f64,
    bot_slope: f64,
}

#[derive(Clone, Copy)]
struct WallSample {
    coord: f64,
    pos_normal: bool,
    z_min: f64,
    z_max: f64,
}

#[derive(Default)]
struct GridCell {
    crossings: Vec<Crossing>,
    intervals: Vec<ZInterval>,
    x_walls: Vec<WallSample>,
    y_walls: Vec<WallSample>,
    fallback_min_z: f64,
    fallback_max_z: f64,
    has_fallback: bool,
}

struct OverhangTri {
    ix0: usize,
    ix1: usize,
    iy0: usize,
    iy1: usize,
    ax: f64,
    ay: f64,
    bx: f64,
    by: f64,
    cx_2d: f64,
    cy_2d: f64,
    centroid: [f64; 3],
    area: f64,
    object_idx: usize,
}

#[inline]
fn edge2d(ax: f64, ay: f64, bx: f64, by: f64, px: f64, py: f64) -> f64 {
    (bx - ax) * (py - ay) - (by - ay) * (px - ax)
}

fn pair_intervals(crossings: &mut [Crossing]) -> Vec<ZInterval> {
    if crossings.is_empty() {
        return Vec::new();
    }
    crossings.sort_by(|a, b| a.z.total_cmp(&b.z));
    let mut intervals = Vec::with_capacity(crossings.len() / 2 + 1);
    let mut open: Option<(f64, f64)> = None;
    for &c in crossings.iter() {
        if !c.upward {
            if open.is_none() {
                open = Some((c.z, c.slope_deg));
            }
        } else if let Some((z_bot, bot_slope)) = open.take() {
            let z_top = js_math::max(z_bot, c.z);
            if let Some(last) = intervals.last_mut()
                && z_bot - last_top(last) <= 1e-4
            {
                last.z_top = js_math::max(last.z_top, z_top);
            } else {
                intervals.push(ZInterval {
                    z_bot,
                    z_top,
                    bot_slope,
                });
            }
        }
    }
    if let Some((z_bot, bot_slope)) = open {
        intervals.push(ZInterval {
            z_bot,
            z_top: z_bot,
            bot_slope,
        });
    }
    intervals
}

#[inline]
fn last_top(interval: &ZInterval) -> f64 {
    interval.z_top
}

fn cell_has_model_below(cell: &GridCell, cz: f64) -> bool {
    if !cell.intervals.is_empty() {
        return cell
            .intervals
            .iter()
            .any(|iv| iv.z_bot < cz - 0.05 && iv.z_top > BED_CONTACT_TOL_MM);
    }
    cell.has_fallback && cell.fallback_min_z < cz - 0.15 && cell.fallback_max_z > BED_CONTACT_TOL_MM
}

fn cell_supports_height(cell: &GridCell, z_level: f64) -> bool {
    cell.intervals
        .iter()
        .any(|iv| iv.z_bot <= z_level - 0.5 && iv.z_top >= z_level - 0.5)
}

fn compute_max_bridge_span(
    cells: &[GridCell],
    nx: usize,
    ny: usize,
    mut long_bridge_cells: Option<&mut Vec<bool>>,
) -> f64 {
    let total = nx * ny;
    if let Some(ref mut mask) = long_bridge_cells {
        mask.clear();
        mask.resize(total, false);
    }
    // Identify cells that have an unsupported steep overhang above bed or air gap.
    let mut overhang_z = vec![f64::NAN; total];
    let mut has_bridge_candidate = false;
    for (idx, cell) in cells.iter().enumerate() {
        for (iv_idx, iv) in cell.intervals.iter().enumerate() {
            if iv.z_bot <= BED_CONTACT_TOL_MM + 0.05 || iv.bot_slope > BRIDGE_MAX_SLOPE_DEG {
                continue;
            }
            let lower_z = if iv_idx > 0 {
                cell.intervals[iv_idx - 1].z_top
            } else {
                0.0
            };
            if iv.z_bot - lower_z >= 0.20 {
                overhang_z[idx] = iv.z_bot;
                has_bridge_candidate = true;
                break;
            }
        }
    }
    if !has_bridge_candidate {
        return 0.0;
    }

    let mut comp_id = vec![0u32; total];
    let mut next_comp = 1u32;
    let mut queue = VecDeque::new();
    let mut max_bridge_span_mm = 0.0;

    let dirs: [(isize, isize); 4] = [(-1, 0), (1, 0), (0, -1), (0, 1)];

    for start in 0..total {
        if overhang_z[start].is_nan() || comp_id[start] != 0 {
            continue;
        }
        let cid = next_comp;
        next_comp += 1;
        comp_id[start] = cid;
        queue.push_back(start);

        let mut comp_cells = Vec::new();
        while let Some(u) = queue.pop_front() {
            comp_cells.push(u);
            let ux = (u % nx) as isize;
            let uy = (u / nx) as isize;
            let uz = overhang_z[u];
            for &(dx, dy) in &dirs {
                let vx = ux + dx;
                let vy = uy + dy;
                if vx < 0 || vy < 0 || vx >= nx as isize || vy >= ny as isize {
                    continue;
                }
                let v = vy as usize * nx + vx as usize;
                if comp_id[v] == 0 && !overhang_z[v].is_nan() && (overhang_z[v] - uz).abs() <= 2.0 {
                    comp_id[v] = cid;
                    queue.push_back(v);
                }
            }
        }

        // Multi-source BFS from adjacent column-supported neighbor cells into this component.
        let mut dist = vec![i32::MAX; total];
        let mut src = vec![(0isize, 0isize); total];
        let mut bfs = VecDeque::new();

        for &u in &comp_cells {
            let ux = (u % nx) as isize;
            let uy = (u / nx) as isize;
            let uz = overhang_z[u];
            for &(dx, dy) in &dirs {
                let vx = ux + dx;
                let vy = uy + dy;
                if vx < 0 || vy < 0 || vx >= nx as isize || vy >= ny as isize {
                    continue;
                }
                let v = vy as usize * nx + vx as usize;
                if comp_id[v] != cid && cell_supports_height(&cells[v], uz) && dist[u] == i32::MAX {
                    dist[u] = 1;
                    src[u] = (vx, vy);
                    bfs.push_back(u);
                    break;
                }
            }
        }
        if bfs.is_empty() {
            continue;
        }

        while let Some(u) = bfs.pop_front() {
            let ux = (u % nx) as isize;
            let uy = (u / nx) as isize;
            let du = dist[u];
            for &(dx, dy) in &dirs {
                let vx = ux + dx;
                let vy = uy + dy;
                if vx < 0 || vy < 0 || vx >= nx as isize || vy >= ny as isize {
                    continue;
                }
                let v = vy as usize * nx + vx as usize;
                if comp_id[v] == cid && dist[v] > du + 1 {
                    dist[v] = du + 1;
                    src[v] = src[u];
                    bfs.push_back(v);
                }
            }
        }

        // Measure Voronoi meet across opposing support sources (dot < 0 distinguishes a bridge
        // spanning between supports from a free one-sided cantilever).
        let mut comp_max_span = 0.0;
        for &u in &comp_cells {
            if dist[u] == i32::MAX {
                continue;
            }
            let ux = (u % nx) as isize;
            let uy = (u / nx) as isize;
            let (sx_u, sy_u) = src[u];
            let dir_ux = sx_u - ux;
            let dir_uy = sy_u - uy;
            for &(dx, dy) in &dirs {
                let vx = ux + dx;
                let vy = uy + dy;
                if vx < 0 || vy < 0 || vx >= nx as isize || vy >= ny as isize {
                    continue;
                }
                let v = vy as usize * nx + vx as usize;
                if comp_id[v] != cid || dist[v] == i32::MAX {
                    continue;
                }
                let (sx_v, sy_v) = src[v];
                let dir_vx = sx_v - ux;
                let dir_vy = sy_v - uy;
                if dir_ux * dir_vx + dir_uy * dir_vy < 0 {
                    let span = ((dist[u] + dist[v]) as f64 - 1.0).max(1.0);
                    if span > comp_max_span {
                        comp_max_span = span;
                    }
                    if span > max_bridge_span_mm {
                        max_bridge_span_mm = span;
                    }
                }
            }
        }
        if comp_max_span >= LONG_BRIDGE_SPAN_MM
            && let Some(ref mut mask) = long_bridge_cells
        {
            for &u in &comp_cells {
                mask[u] = true;
            }
        }
    }

    max_bridge_span_mm
}

fn measure_thin_features(
    cells: &[GridCell],
    nx: usize,
    ny: usize,
    default_thickness_mm: f64,
    thin_max_mm: f64,
    mut thin_cells: Option<&mut Vec<bool>>,
) -> (f64, u64) {
    let total = nx * ny;
    let mut cell_min_thick = vec![f64::INFINITY; total];
    if let Some(ref mut mask) = thin_cells {
        mask.clear();
        mask.resize(total, false);
    }

    let step_max = (thin_max_mm.ceil() as usize).max(1);

    // Check opposing horizontal wall pairs in each cell and +X/+Y neighbor cells up to ceil(thin_max_mm).
    let scan_axis = |samples_a: &[WallSample], samples_b: &[WallSample], out: &mut f64| {
        for sa in samples_a {
            if sa.pos_normal {
                continue;
            }
            for sb in samples_b {
                if !sb.pos_normal {
                    continue;
                }
                let overlap_z = js_math::min(sa.z_max, sb.z_max) - js_math::max(sa.z_min, sb.z_min);
                if overlap_z < 0.4 {
                    continue;
                }
                let d = sb.coord - sa.coord;
                if d > THIN_FEATURE_MIN_MM && d < thin_max_mm && d < *out {
                    *out = d;
                }
            }
        }
    };

    for iy in 0..ny {
        for ix in 0..nx {
            let idx = iy * nx + ix;
            let cell = &cells[idx];
            let mut local_min = f64::INFINITY;

            scan_axis(&cell.x_walls, &cell.x_walls, &mut local_min);
            scan_axis(&cell.y_walls, &cell.y_walls, &mut local_min);
            for dx in 1..=step_max {
                if ix + dx < nx {
                    scan_axis(&cell.x_walls, &cells[idx + dx].x_walls, &mut local_min);
                }
            }
            for dy in 1..=step_max {
                if iy + dy < ny {
                    scan_axis(&cell.y_walls, &cells[idx + dy * nx].y_walls, &mut local_min);
                }
            }

            // Also check thin Z sheets where interior neighbors share shallow vertical thickness.
            for iv in &cell.intervals {
                let dz = iv.z_top - iv.z_bot;
                if dz > THIN_FEATURE_MIN_MM && dz < thin_max_mm {
                    let is_interior = ix > 0
                        && ix + 1 < nx
                        && iy > 0
                        && iy + 1 < ny
                        && !cells[idx - 1].intervals.is_empty()
                        && !cells[idx + 1].intervals.is_empty()
                        && !cells[idx - nx].intervals.is_empty()
                        && !cells[idx + nx].intervals.is_empty();
                    if is_interior && dz < local_min {
                        local_min = dz;
                    }
                }
            }

            if local_min < f64::INFINITY {
                cell_min_thick[idx] = local_min;
            }
        }
    }

    let mut min_thickness = default_thickness_mm;
    let mut thin_count = 0u64;
    let mut visited = vec![false; total];
    let mut queue = VecDeque::new();
    let dirs: [(isize, isize); 4] = [(-1, 0), (1, 0), (0, -1), (0, 1)];

    for start in 0..total {
        if cell_min_thick[start] >= thin_max_mm || visited[start] {
            continue;
        }
        thin_count += 1;
        visited[start] = true;
        queue.push_back(start);
        while let Some(u) = queue.pop_front() {
            if let Some(ref mut mask) = thin_cells {
                mask[u] = true;
            }
            if cell_min_thick[u] < min_thickness {
                min_thickness = cell_min_thick[u];
            }
            let ux = (u % nx) as isize;
            let uy = (u / nx) as isize;
            for &(dx, dy) in &dirs {
                let vx = ux + dx;
                let vy = uy + dy;
                if vx < 0 || vy < 0 || vx >= nx as isize || vy >= ny as isize {
                    continue;
                }
                let v = vy as usize * nx + vx as usize;
                if !visited[v] && cell_min_thick[v] < thin_max_mm {
                    visited[v] = true;
                    queue.push_back(v);
                }
            }
        }
    }

    (min_thickness, thin_count)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum MaterialFamily {
    Pla,
    Petg,
    Abs,
    Asa,
    Hips,
    Pva,
    Bvoh,
    Other,
}

impl MaterialFamily {
    fn label(self) -> &'static str {
        match self {
            Self::Pla => "PLA",
            Self::Petg => "PETG",
            Self::Abs => "ABS",
            Self::Asa => "ASA",
            Self::Hips => "HIPS",
            Self::Pva => "PVA",
            Self::Bvoh => "BVOH",
            Self::Other => "Other",
        }
    }

    fn default_bed_temp_range(self) -> (f64, f64) {
        match self {
            Self::Pla => (35.0, 65.0),
            Self::Petg => (60.0, 85.0),
            Self::Abs | Self::Asa | Self::Hips => (90.0, 115.0),
            Self::Pva | Self::Bvoh => (45.0, 65.0),
            Self::Other => (40.0, 90.0),
        }
    }
}

fn normalize_material_family_str(raw: &str) -> MaterialFamily {
    let upper = raw.to_ascii_uppercase();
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
    } else {
        MaterialFamily::Other
    }
}

fn filament_family(filament: &PhysicalFilament) -> MaterialFamily {
    let mat = String::from_utf16_lossy(filament.material.units());
    let fam = normalize_material_family_str(&mat);
    if fam != MaterialFamily::Other {
        return fam;
    }
    let name = String::from_utf16_lossy(filament.name.units());
    let fam = normalize_material_family_str(&name);
    if fam != MaterialFamily::Other {
        return fam;
    }
    if let Some(preset) = filament.preset_id.as_ref() {
        let p = String::from_utf16_lossy(preset.units());
        return normalize_material_family_str(&p);
    }
    MaterialFamily::Other
}

fn is_compatible_interface_pair(model: MaterialFamily, interface: MaterialFamily) -> bool {
    matches!(
        (model, interface),
        (
            MaterialFamily::Pla,
            MaterialFamily::Petg | MaterialFamily::Pva | MaterialFamily::Bvoh
        ) | (MaterialFamily::Petg, MaterialFamily::Pla)
            | (
                MaterialFamily::Abs | MaterialFamily::Asa,
                MaterialFamily::Hips
            )
    )
}

fn filament_config_f64(filament: &PhysicalFilament, keys: &[&str]) -> Option<f64> {
    let Value::Object(entries) = filament.config.value() else {
        return None;
    };
    for key in keys {
        let u = units(key);
        if let Some(val) = entries.get(&u).and_then(value_as_f64)
            && val > 0.0
        {
            return Some(val);
        }
    }
    None
}

fn filament_bed_temp_range(filament: &PhysicalFilament, family: MaterialFamily) -> (f64, f64) {
    if let Some(t) = filament_config_f64(
        filament,
        &[
            "textured_plate_temp",
            "hot_plate_temp",
            "eng_plate_temp",
            "cool_plate_temp",
            "bed_temperature",
        ],
    ) {
        return (t - 10.0, t + 10.0);
    }
    family.default_bed_temp_range()
}

fn thermal_ranges_compatible(
    model: &PhysicalFilament,
    model_fam: MaterialFamily,
    interface: &PhysicalFilament,
    interface_fam: MaterialFamily,
) -> bool {
    let (m_lo, m_hi) = filament_bed_temp_range(model, model_fam);
    let (i_lo, i_hi) = filament_bed_temp_range(interface, interface_fam);
    if js_math::max(m_lo, i_lo) > js_math::min(m_hi, i_hi) + 15.0 {
        return false;
    }
    if let (Some(m_noz), Some(i_noz)) = (
        filament_config_f64(
            model,
            &["nozzle_temperature", "nozzle_temperature_initial_layer"],
        ),
        filament_config_f64(
            interface,
            &["nozzle_temperature", "nozzle_temperature_initial_layer"],
        ),
    ) && (m_noz - i_noz).abs() > 70.0
    {
        return false;
    }
    true
}

fn effective_extruder_count(state: &ProjectState, plate: &ProjectPlate) -> usize {
    let mut count = state.printer.tool_count.get().round().max(0.0) as usize;
    let key = units("nozzle_diameter");
    if let Some(Value::Array(items)) = config_lookup(None, state, plate, None, &key) {
        count = count.max(items.len());
    }
    count
}

fn object_primary_filament<'a>(
    state: &'a ProjectState,
    obj: &ProjectObject,
) -> Option<&'a PhysicalFilament> {
    let find_id = |fid: &[u16]| {
        state
            .filaments
            .physical
            .iter()
            .find(|f| f.id.as_utf16() == fid)
            .map(std::sync::Arc::as_ref)
    };
    if let Some(fid) = obj.filament_id.as_ref()
        && let Some(found) = find_id(fid.as_utf16())
    {
        return Some(found);
    }
    for vol in obj.volumes.iter() {
        if vol.role == VolumeRole::Model
            && let Some(fid) = vol.filament_id.as_ref()
            && let Some(found) = find_id(fid.as_utf16())
        {
            return Some(found);
        }
    }
    state
        .filaments
        .physical
        .iter()
        .filter(|f| f.enabled)
        .min_by(|a, b| a.tool_id.get().total_cmp(&b.tool_id.get()))
        .map(std::sync::Arc::as_ref)
}

fn object_has_support_interface_configured(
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
    let key = units("support_interface_filament");
    config_lookup(view, state, plate, Some(obj), &key)
        .and_then(value_as_f64)
        .is_some_and(|v| v >= 1.0)
}

struct EvaluatedPlate {
    plate_settings: EffectivePlateSettings,
    object_count: u64,
    facet_count: u64,
    overhang_over_bed_area_mm2: f64,
    overhang_over_model_area_mm2: f64,
    overhang_percent: f64,
    severe_overhang_percent: f64,
    max_bridge_span_mm: f64,
    min_feature_thickness_mm: f64,
    bed_contact_area_mm2: f64,
    slenderness_ratio: f64,
    tallest_object_mm: f64,
    floating_part_count: u64,
    thin_feature_count: u64,
    object_stats: Vec<(usize, ObjectOverhangStats)>,
    mask_entries: Vec<wire::PrintabilityVolumeMaskEntry>,
    mask_bytes: Vec<u8>,
}

fn evaluate_plate_grid(
    state: &ProjectState,
    assets: &AssetRepository,
    plate: &ProjectPlate,
    revision: u64,
    build_masks: bool,
) -> Result<EvaluatedPlate, wire::PrintabilityAuditRefusal> {
    let plate_settings = resolve_plate_settings(state, plate);

    let mut mesh_cache: HashMap<Vec<u16>, IndexedMesh> = HashMap::new();
    let mut object_count = 0u64;
    let mut instance_count = 0usize;
    let mut planned_facets = 0usize;

    for obj in plate.objects.iter() {
        let printable_instances: Vec<_> =
            obj.instances.iter().filter(|inst| inst.printable).collect();
        if printable_instances.is_empty() {
            continue;
        }
        let mut obj_has_model = false;
        let mut obj_facets_per_instance = 0usize;
        for vol in obj.volumes.iter() {
            if vol.role != VolumeRole::Model {
                continue;
            }
            obj_has_model = true;
            let key = vol.source.asset_id.as_utf16().to_vec();
            if !mesh_cache.contains_key(&key) {
                let Some(lease) = assets.peek(&vol.source.asset_id) else {
                    return Err(refusal(
                        wire::PrintabilityRefusalCode::MissingAsset,
                        "One or more model mesh assets are missing from the repository",
                    ));
                };
                match decode_indexed(&lease) {
                    Ok(decoded) => {
                        mesh_cache.insert(key.clone(), decoded);
                    }
                    Err(msg) => {
                        return Err(refusal(wire::PrintabilityRefusalCode::InvalidGeometry, msg));
                    }
                }
            }
            let decoded = &mesh_cache[&key];
            obj_facets_per_instance =
                obj_facets_per_instance.saturating_add(decoded.indices.len() / 3);
        }
        if obj_has_model && obj_facets_per_instance > 0 {
            object_count += 1;
            let inst_n = printable_instances.len();
            instance_count += inst_n;
            planned_facets =
                planned_facets.saturating_add(obj_facets_per_instance.saturating_mul(inst_n));
            if planned_facets > MAX_AUDIT_FACETS {
                return Err(refusal(
                    wire::PrintabilityRefusalCode::BudgetExceeded,
                    "Plate facet count exceeds printability audit budget",
                ));
            }
        }
    }

    if object_count == 0 || instance_count == 0 || planned_facets == 0 {
        return Err(refusal(
            wire::PrintabilityRefusalCode::EmptyPlate,
            "Active build plate contains no printable models",
        ));
    }

    let mut volumes = Vec::new();
    let mut inst_stats = (0..instance_count)
        .map(|_| InstanceStats::new())
        .collect::<Vec<_>>();
    let mut object_stats: Vec<(usize, ObjectOverhangStats)> = Vec::new();
    let mut plate_min_x = f64::INFINITY;
    let mut plate_max_x = f64::NEG_INFINITY;
    let mut plate_min_y = f64::INFINITY;
    let mut plate_max_y = f64::NEG_INFINITY;

    let mut next_inst_idx = 0usize;
    for (plate_obj_idx, obj) in plate.objects.iter().enumerate() {
        let printable_instances: Vec<_> =
            obj.instances.iter().filter(|inst| inst.printable).collect();
        if printable_instances.is_empty() {
            continue;
        }
        let model_vols: Vec<_> = obj
            .volumes
            .iter()
            .filter(|v| v.role == VolumeRole::Model)
            .collect();
        if model_vols.is_empty() {
            continue;
        }
        let obj_stat_idx = object_stats.len();
        object_stats.push((plate_obj_idx, ObjectOverhangStats::default()));
        let obj_settings =
            resolve_object_settings(state, plate, obj, plate_settings.support_threshold_deg);
        for inst in printable_instances {
            let inst_idx = next_inst_idx;
            next_inst_idx += 1;
            let inst_mat = compose(&inst.transform);
            let stats = &mut inst_stats[inst_idx];
            for vol in &model_vols {
                let decoded = &mesh_cache[vol.source.asset_id.as_utf16()];
                if decoded.indices.len() < 3 {
                    continue;
                }
                let vol_mat = compose(&vol.transform);
                let world_mat = multiply(&inst_mat, &vol_mat);
                let mirrored = affine_det(&world_mat) < 0.0;
                let mut positions = Vec::with_capacity(decoded.positions.len());
                for p in &decoded.positions {
                    let wp = apply(p, &world_mat);
                    if !wp.iter().all(|v| v.is_finite()) {
                        return Err(refusal(
                            wire::PrintabilityRefusalCode::InvalidGeometry,
                            "Model geometry contains non-finite coordinates",
                        ));
                    }
                    stats.has_geometry = true;
                    stats.min[0] = js_math::min(stats.min[0], wp[0]);
                    stats.min[1] = js_math::min(stats.min[1], wp[1]);
                    stats.min[2] = js_math::min(stats.min[2], wp[2]);
                    stats.max[0] = js_math::max(stats.max[0], wp[0]);
                    stats.max[1] = js_math::max(stats.max[1], wp[1]);
                    stats.max[2] = js_math::max(stats.max[2], wp[2]);
                    plate_min_x = js_math::min(plate_min_x, wp[0]);
                    plate_max_x = js_math::max(plate_max_x, wp[0]);
                    plate_min_y = js_math::min(plate_min_y, wp[1]);
                    plate_max_y = js_math::max(plate_max_y, wp[1]);
                    positions.push(wp);
                }
                volumes.push(TransformedVolume {
                    indices: decoded.indices.clone(),
                    positions,
                    mirrored,
                    support_threshold_deg: obj_settings.support_threshold_deg,
                    instance_idx: inst_idx,
                    object_idx: obj_stat_idx,
                    instance_id: inst.id.as_utf16().to_vec(),
                    object_id: obj.id.as_utf16().to_vec(),
                    volume_id: vol.id.as_utf16().to_vec(),
                });
            }
        }
    }

    if !plate_min_x.is_finite() || !plate_min_y.is_finite() {
        return Err(refusal(
            wire::PrintabilityRefusalCode::EmptyPlate,
            "Active build plate contains no bounded geometry",
        ));
    }

    let origin_x = plate_min_x.floor();
    let origin_y = plate_min_y.floor();
    let nx = ((plate_max_x.floor() - origin_x) as isize + 1).max(1) as usize;
    let ny = ((plate_max_y.floor() - origin_y) as isize + 1).max(1) as usize;
    let total_cells = nx.saturating_mul(ny);
    if total_cells > MAX_GRID_CELLS {
        return Err(refusal(
            wire::PrintabilityRefusalCode::BudgetExceeded,
            "Plate footprint exceeds 1.0 mm XY audit grid capacity",
        ));
    }

    let mut cells: Vec<GridCell> = (0..total_cells).map(|_| GridCell::default()).collect();
    let mut overhang_tris = Vec::new();
    let mut facet_count = 0u64;
    let mut total_surface_area = 0.0;
    let mut bed_contact_area_mm2 = 0.0;
    let mut severe_overhang_area = 0.0;
    let rad_to_deg = 180.0 / std::f64::consts::PI;

    let mut vol_masks: Vec<Vec<u8>> = if build_masks {
        volumes
            .iter()
            .map(|v| vec![RISK_NONE; v.indices.len() / 3])
            .collect()
    } else {
        Vec::new()
    };

    for (vol_idx, vol) in volumes.iter().enumerate() {
        let tri_count = vol.indices.len() / 3;
        let is_floating = inst_stats[vol.instance_idx].min[2] > BED_CONTACT_TOL_MM;
        #[allow(clippy::needless_range_loop)]
        for t in 0..tri_count {
            let i0 = vol.indices[t * 3] as usize;
            let (i1, i2) = if vol.mirrored {
                (
                    vol.indices[t * 3 + 2] as usize,
                    vol.indices[t * 3 + 1] as usize,
                )
            } else {
                (
                    vol.indices[t * 3 + 1] as usize,
                    vol.indices[t * 3 + 2] as usize,
                )
            };
            let a = vol.positions[i0];
            let b = vol.positions[i1];
            let c = vol.positions[i2];
            let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
            let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
            let cross = [
                ab[1] * ac[2] - ab[2] * ac[1],
                ab[2] * ac[0] - ab[0] * ac[2],
                ab[0] * ac[1] - ab[1] * ac[0],
            ];
            let double_area = js_math::hypot(&cross);
            if !double_area.is_finite() {
                return Err(refusal(
                    wire::PrintabilityRefusalCode::InvalidGeometry,
                    "Model geometry contains non-finite facet area",
                ));
            }
            if double_area <= 1e-9 {
                continue;
            }
            facet_count += 1;
            let area = 0.5 * double_area;
            total_surface_area += area;
            object_stats[vol.object_idx].1.total_surface_area += area;
            let nx_v = cross[0] / double_area;
            let ny_v = cross[1] / double_area;
            let nz_v = cross[2] / double_area;

            let tri_min_z = js_math::min(a[2], js_math::min(b[2], c[2]));
            let tri_max_z = js_math::max(a[2], js_math::max(b[2], c[2]));

            let is_bed_contact =
                tri_min_z >= -BED_CONTACT_TOL_MM && tri_max_z <= BED_CONTACT_TOL_MM && nz_v < -0.85;
            if is_bed_contact {
                bed_contact_area_mm2 += area;
                inst_stats[vol.instance_idx].bed_contact_area_mm2 += area;
            }

            let centroid = [
                (a[0] + b[0] + c[0]) / 3.0,
                (a[1] + b[1] + c[1]) / 3.0,
                (a[2] + b[2] + c[2]) / 3.0,
            ];
            let ix_c =
                ((centroid[0] - origin_x).floor() as isize).clamp(0, nx as isize - 1) as usize;
            let iy_c =
                ((centroid[1] - origin_y).floor() as isize).clamp(0, ny as isize - 1) as usize;
            let c_cell = &mut cells[iy_c * nx + ix_c];
            if !c_cell.has_fallback {
                c_cell.has_fallback = true;
                c_cell.fallback_min_z = tri_min_z;
                c_cell.fallback_max_z = tri_max_z;
            } else {
                c_cell.fallback_min_z = js_math::min(c_cell.fallback_min_z, tri_min_z);
                c_cell.fallback_max_z = js_math::max(c_cell.fallback_max_z, tri_max_z);
            }

            if nx_v.abs() > 0.85 && tri_max_z - tri_min_z > 0.2 {
                c_cell.x_walls.push(WallSample {
                    coord: centroid[0],
                    pos_normal: nx_v > 0.0,
                    z_min: tri_min_z,
                    z_max: tri_max_z,
                });
            }
            if ny_v.abs() > 0.85 && tri_max_z - tri_min_z > 0.2 {
                c_cell.y_walls.push(WallSample {
                    coord: centroid[1],
                    pos_normal: ny_v > 0.0,
                    z_min: tri_min_z,
                    z_max: tri_max_z,
                });
            }

            let tri_min_x = js_math::min(a[0], js_math::min(b[0], c[0]));
            let tri_max_x = js_math::max(a[0], js_math::max(b[0], c[0]));
            let tri_min_y = js_math::min(a[1], js_math::min(b[1], c[1]));
            let tri_max_y = js_math::max(a[1], js_math::max(b[1], c[1]));
            let ix0 =
                ((tri_min_x - origin_x - 0.5).floor() as isize).clamp(0, nx as isize - 1) as usize;
            let ix1 =
                ((tri_max_x - origin_x - 0.5).ceil() as isize).clamp(0, nx as isize - 1) as usize;
            let iy0 =
                ((tri_min_y - origin_y - 0.5).floor() as isize).clamp(0, ny as isize - 1) as usize;
            let iy1 =
                ((tri_max_y - origin_y - 0.5).ceil() as isize).clamp(0, ny as isize - 1) as usize;

            let slope_deg = if nz_v < 0.0 {
                js_math::acos(js_math::min(1.0, js_math::max(0.0, -nz_v))) * rad_to_deg
            } else {
                90.0
            };

            if nz_v.abs() > 1e-4 {
                let area2d = edge2d(a[0], a[1], b[0], b[1], c[0], c[1]);
                if area2d.abs() > 1e-10 {
                    let sign = if area2d > 0.0 { 1.0 } else { -1.0 };
                    let eps = -1e-6 * area2d.abs();
                    for iy in iy0..=iy1 {
                        let py = origin_y + iy as f64 + 0.5;
                        for ix in ix0..=ix1 {
                            let px = origin_x + ix as f64 + 0.5;
                            let e0 = sign * edge2d(b[0], b[1], c[0], c[1], px, py);
                            if e0 < eps {
                                continue;
                            }
                            let e1 = sign * edge2d(c[0], c[1], a[0], a[1], px, py);
                            if e1 < eps {
                                continue;
                            }
                            let e2 = sign * edge2d(a[0], a[1], b[0], b[1], px, py);
                            if e2 < eps {
                                continue;
                            }
                            let z = (e0 * a[2] + e1 * b[2] + e2 * c[2]) / area2d.abs();
                            cells[iy * nx + ix].crossings.push(Crossing {
                                z,
                                upward: nz_v > 0.0,
                                slope_deg,
                            });
                        }
                    }
                }
            }

            let mut facet_flags = if is_floating {
                RISK_FLOATING
            } else {
                RISK_NONE
            };
            if nz_v < -1e-4 && !is_bed_contact && tri_max_z > BED_CONTACT_TOL_MM {
                if slope_deg <= vol.support_threshold_deg {
                    facet_flags |= RISK_OVERHANG;
                    overhang_tris.push(OverhangTri {
                        ix0,
                        ix1,
                        iy0,
                        iy1,
                        ax: a[0],
                        ay: a[1],
                        bx: b[0],
                        by: b[1],
                        cx_2d: c[0],
                        cy_2d: c[1],
                        centroid,
                        area,
                        object_idx: vol.object_idx,
                    });
                }
                if slope_deg <= SEVERE_OVERHANG_DEG {
                    facet_flags |= RISK_SEVERE_OVERHANG | RISK_OVERHANG;
                    severe_overhang_area += area;
                    object_stats[vol.object_idx].1.severe_overhang_area += area;
                }
            }
            if build_masks {
                vol_masks[vol_idx][t] = facet_flags;
            }
        }
    }

    if facet_count == 0 || total_surface_area <= 0.0 {
        return Err(refusal(
            wire::PrintabilityRefusalCode::EmptyPlate,
            "Active build plate contains no non-degenerate printable facets",
        ));
    }

    for cell in &mut cells {
        cell.intervals = pair_intervals(&mut cell.crossings);
    }

    let mut overhang_over_bed_area_mm2 = 0.0;
    let mut overhang_over_model_area_mm2 = 0.0;
    for tri in &overhang_tris {
        let area2d = edge2d(tri.ax, tri.ay, tri.bx, tri.by, tri.cx_2d, tri.cy_2d);
        let mut hit_count = 0u32;
        let mut model_hits = 0u32;
        if area2d.abs() > 1e-10 {
            let sign = if area2d > 0.0 { 1.0 } else { -1.0 };
            let eps = -1e-6 * area2d.abs();
            for iy in tri.iy0..=tri.iy1 {
                let py = origin_y + iy as f64 + 0.5;
                for ix in tri.ix0..=tri.ix1 {
                    let px = origin_x + ix as f64 + 0.5;
                    if sign * edge2d(tri.bx, tri.by, tri.cx_2d, tri.cy_2d, px, py) >= eps
                        && sign * edge2d(tri.cx_2d, tri.cy_2d, tri.ax, tri.ay, px, py) >= eps
                        && sign * edge2d(tri.ax, tri.ay, tri.bx, tri.by, px, py) >= eps
                    {
                        hit_count += 1;
                        if cell_has_model_below(&cells[iy * nx + ix], tri.centroid[2]) {
                            model_hits += 1;
                        }
                    }
                }
            }
        }
        let (over_model, over_bed) = if hit_count == 0 {
            let ix =
                ((tri.centroid[0] - origin_x).floor() as isize).clamp(0, nx as isize - 1) as usize;
            let iy =
                ((tri.centroid[1] - origin_y).floor() as isize).clamp(0, ny as isize - 1) as usize;
            if cell_has_model_below(&cells[iy * nx + ix], tri.centroid[2]) {
                (tri.area, 0.0)
            } else {
                (0.0, tri.area)
            }
        } else {
            let model_frac = f64::from(model_hits) / f64::from(hit_count);
            (tri.area * model_frac, tri.area * (1.0 - model_frac))
        };
        overhang_over_model_area_mm2 += over_model;
        overhang_over_bed_area_mm2 += over_bed;
        object_stats[tri.object_idx].1.overhang_over_model_area_mm2 += over_model;
        object_stats[tri.object_idx].1.overhang_over_bed_area_mm2 += over_bed;
    }

    let mut floating_part_count = 0u64;
    let mut tallest_object_mm = 0.0;
    let mut slenderness_ratio = 0.0;
    for stats in &inst_stats {
        if !stats.has_geometry {
            continue;
        }
        let dx = js_math::max(0.0, stats.max[0] - stats.min[0]);
        let dy = js_math::max(0.0, stats.max[1] - stats.min[1]);
        let dz = js_math::max(0.0, stats.max[2] - stats.min[2]);
        tallest_object_mm = js_math::max(tallest_object_mm, js_math::max(dz, stats.max[2]));
        if stats.min[2] > BED_CONTACT_TOL_MM {
            floating_part_count += 1;
        } else {
            let base_width = if stats.bed_contact_area_mm2 > 0.01 {
                stats.bed_contact_area_mm2.sqrt()
            } else {
                js_math::max(1.0, js_math::min(dx, dy))
            };
            let ratio = dz / js_math::max(0.5, base_width);
            if ratio > slenderness_ratio {
                slenderness_ratio = ratio;
            }
        }
    }

    let overhang_total = overhang_over_bed_area_mm2 + overhang_over_model_area_mm2;
    let overhang_percent = (overhang_total / total_surface_area) * 100.0;
    let severe_overhang_percent = (severe_overhang_area / total_surface_area) * 100.0;

    let mut long_bridge_cells = Vec::new();
    let max_bridge_span_mm = compute_max_bridge_span(
        &cells,
        nx,
        ny,
        build_masks.then_some(&mut long_bridge_cells),
    );
    let default_thick = js_math::min(
        plate_max_x - plate_min_x,
        js_math::min(plate_max_y - plate_min_y, tallest_object_mm),
    );
    let mut thin_cells = Vec::new();
    let (min_feature_thickness_mm, thin_feature_count) = measure_thin_features(
        &cells,
        nx,
        ny,
        js_math::max(0.0, default_thick),
        plate_settings.thin_wall_threshold_mm,
        build_masks.then_some(&mut thin_cells),
    );

    let mut mask_entries = Vec::new();
    let mut mask_bytes = Vec::new();
    if build_masks {
        let has_long_bridge = long_bridge_cells.iter().any(|&v| v);
        let has_thin = thin_cells.iter().any(|&v| v);
        if has_long_bridge || has_thin {
            for (vol_idx, vol) in volumes.iter().enumerate() {
                let tri_count = vol.indices.len() / 3;
                let mask = &mut vol_masks[vol_idx];
                #[allow(clippy::needless_range_loop)]
                for t in 0..tri_count {
                    let i0 = vol.indices[t * 3] as usize;
                    let (i1, i2) = if vol.mirrored {
                        (
                            vol.indices[t * 3 + 2] as usize,
                            vol.indices[t * 3 + 1] as usize,
                        )
                    } else {
                        (
                            vol.indices[t * 3 + 1] as usize,
                            vol.indices[t * 3 + 2] as usize,
                        )
                    };
                    let a = vol.positions[i0];
                    let b = vol.positions[i1];
                    let c = vol.positions[i2];
                    let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
                    let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
                    let cross = [
                        ab[1] * ac[2] - ab[2] * ac[1],
                        ab[2] * ac[0] - ab[0] * ac[2],
                        ab[0] * ac[1] - ab[1] * ac[0],
                    ];
                    let double_area = js_math::hypot(&cross);
                    if !double_area.is_finite() || double_area <= 1e-9 {
                        continue;
                    }
                    let nx_v = cross[0] / double_area;
                    let ny_v = cross[1] / double_area;
                    let nz_v = cross[2] / double_area;
                    let centroid = [
                        (a[0] + b[0] + c[0]) / 3.0,
                        (a[1] + b[1] + c[1]) / 3.0,
                        (a[2] + b[2] + c[2]) / 3.0,
                    ];
                    let ix_c = ((centroid[0] - origin_x).floor() as isize).clamp(0, nx as isize - 1)
                        as usize;
                    let iy_c = ((centroid[1] - origin_y).floor() as isize).clamp(0, ny as isize - 1)
                        as usize;
                    let c_idx = iy_c * nx + ix_c;
                    if has_long_bridge && nz_v < -1e-4 {
                        let slope_deg =
                            js_math::acos(js_math::min(1.0, js_math::max(0.0, -nz_v))) * rad_to_deg;
                        let tri_max_z = js_math::max(a[2], js_math::max(b[2], c[2]));
                        if slope_deg <= BRIDGE_MAX_SLOPE_DEG
                            && tri_max_z > BED_CONTACT_TOL_MM
                            && long_bridge_cells[c_idx]
                        {
                            mask[t] |= RISK_LONG_BRIDGE;
                        }
                    }
                    if has_thin
                        && thin_cells[c_idx]
                        && (nx_v.abs() > 0.7 || ny_v.abs() > 0.7 || nz_v.abs() > 0.7)
                    {
                        mask[t] |= RISK_THIN_FEATURE;
                    }
                }
            }
        }

        let total_len: usize = vol_masks.iter().map(Vec::len).sum();
        mask_bytes.reserve(total_len);
        for (vol, mask) in volumes.iter().zip(vol_masks.iter()) {
            let offset = mask_bytes.len() as u64;
            let len = mask.len() as u64;
            let hash = fnv1a64_hex(mask);
            mask_bytes.extend_from_slice(mask);
            mask_entries.push(wire::PrintabilityVolumeMaskEntry {
                plate_id: plate.id.as_utf16().to_vec(),
                instance_id: vol.instance_id.clone(),
                object_id: vol.object_id.clone(),
                volume_id: vol.volume_id.clone(),
                revision,
                facet_count: len,
                mask_offset: offset,
                mask_length: len,
                mask_hash: units(&hash),
            });
        }
    }

    Ok(EvaluatedPlate {
        plate_settings,
        object_count,
        facet_count,
        overhang_over_bed_area_mm2,
        overhang_over_model_area_mm2,
        overhang_percent,
        severe_overhang_percent,
        max_bridge_span_mm,
        min_feature_thickness_mm,
        bed_contact_area_mm2,
        slenderness_ratio,
        tallest_object_mm,
        floating_part_count,
        thin_feature_count,
        object_stats,
        mask_entries,
        mask_bytes,
    })
}

/// Evaluates printability of one plate (active plate when `request.plate_id` is
/// absent) against effective settings and world-space `VolumeRole::Model` meshes.
pub fn audit_wire(
    state: &ProjectState,
    assets: &AssetRepository,
    request: &wire::PrintabilityAuditRequest,
) -> wire::PrintabilityReport {
    let plate = match &request.plate_id {
        wire::OptionalId::Value(id) => state
            .plates
            .iter()
            .find(|p| p.id.as_utf16() == id.as_slice()),
        wire::OptionalId::Absent(_) => state.plates.iter().find(|p| p.id == state.active_plate_id),
    };
    let Some(plate) = plate else {
        return refused(
            wire::PrintabilityRefusalCode::EmptyPlate,
            "Requested build plate does not exist",
        );
    };

    let eval = match evaluate_plate_grid(state, assets, plate, 0, false) {
        Ok(eval) => eval,
        Err(err) => return wire::PrintabilityReport::Refused(err),
    };

    let plate_settings = &eval.plate_settings;
    let overhang_total = eval.overhang_over_bed_area_mm2 + eval.overhang_over_model_area_mm2;
    let mut remediations = Vec::new();

    let plate_wave_pla_compatible = plate_settings.wave_overhangs_enabled
        && eval.floating_part_count == 0
        && eval.object_stats.iter().all(|(plate_obj_idx, _)| {
            let obj = &plate.objects[*plate_obj_idx];
            match object_primary_filament(state, obj) {
                Some(fil) => filament_family(fil) == MaterialFamily::Pla,
                None => true,
            }
        });

    if !plate_settings.support_enabled
        && !plate_wave_pla_compatible
        && (eval.severe_overhang_percent >= 1.0
            || eval.overhang_percent >= 5.0
            || eval.max_bridge_span_mm >= LONG_BRIDGE_SPAN_MM
            || overhang_total >= 16.0)
    {
        let reason = if eval.max_bridge_span_mm >= LONG_BRIDGE_SPAN_MM {
            format!(
                "Longest unsupported bridge ({:.1} mm) and overhangs ({overhang_total:.1} mm²) need supports",
                eval.max_bridge_span_mm
            )
        } else {
            format!(
                "Downward overhangs ({:.1}% surface, {overhang_total:.1} mm²) exceed threshold",
                eval.overhang_percent
            )
        };
        remediations.push(wire::PrintabilityRemediation {
            kind: wire::PrintabilityRemediationKind::EnableSupports,
            setting_key: units("enable_support"),
            recommended_value: units("1"),
            title: units("Enable Tree Supports"),
            reason: units(&reason),
            target_object_id: wire::OptionalId::Absent(wire::Empty {}),
            extruder_slot: wire::OptionalCounter::Absent(wire::Empty {}),
            requires_wipe_tower: false,
            overrides: single_override("enable_support", "1"),
        });
    }

    if !plate_settings.brim_enabled
        && (eval.slenderness_ratio >= 8.0
            || (eval.tallest_object_mm >= 25.0
                && eval.bed_contact_area_mm2 > 0.0
                && eval.bed_contact_area_mm2 <= 100.0))
    {
        let reason = format!(
            "Tall slender geometry (ratio {:.1}, bed contact {:.1} mm²) risks detaching or tipping",
            eval.slenderness_ratio, eval.bed_contact_area_mm2
        );
        remediations.push(wire::PrintabilityRemediation {
            kind: wire::PrintabilityRemediationKind::EnableBrim,
            setting_key: units("brim_type"),
            recommended_value: units("brim_ears"),
            title: units("Enable Brim Ears"),
            reason: units(&reason),
            target_object_id: wire::OptionalId::Absent(wire::Empty {}),
            extruder_slot: wire::OptionalCounter::Absent(wire::Empty {}),
            requires_wipe_tower: false,
            overrides: single_override("brim_type", "brim_ears"),
        });
    }

    if plate_settings.support_enabled
        && plate_settings.support_threshold_deg < DEFAULT_SUPPORT_THRESHOLD_DEG
        && eval.overhang_percent >= 3.0
    {
        remediations.push(wire::PrintabilityRemediation {
            kind: wire::PrintabilityRemediationKind::AdjustSupportAngle,
            setting_key: units("support_threshold_angle"),
            recommended_value: units("35"),
            title: units("Raise Support Angle to 35°"),
            reason: units(&format!(
                "Threshold {:.0}° misses sloped overhangs ({:.1}%)",
                plate_settings.support_threshold_deg, eval.overhang_percent
            )),
            target_object_id: wire::OptionalId::Absent(wire::Empty {}),
            extruder_slot: wire::OptionalCounter::Absent(wire::Empty {}),
            requires_wipe_tower: false,
            overrides: single_override("support_threshold_angle", "35"),
        });
    }

    if plate_settings.layer_height_mm > 0.16
        && (eval.thin_feature_count > 0
            || (!plate_settings.support_enabled
                && eval.severe_overhang_percent >= 1.0
                && plate_settings.layer_height_mm >= 0.24))
    {
        let target = if plate_settings.layer_height_mm > 0.18 {
            "0.16"
        } else {
            "0.12"
        };
        remediations.push(wire::PrintabilityRemediation {
            kind: wire::PrintabilityRemediationKind::ReduceLayerHeight,
            setting_key: units("layer_height"),
            recommended_value: units(target),
            title: units(&format!("{target} mm Layer Height")),
            reason: units(if eval.thin_feature_count > 0 {
                "Finer layers improve vertical resolution across thin walls"
            } else {
                "Smaller layer steps reduce unsupported overhang curl"
            }),
            target_object_id: wire::OptionalId::Absent(wire::Empty {}),
            extruder_slot: wire::OptionalCounter::Absent(wire::Empty {}),
            requires_wipe_tower: false,
            overrides: single_override("layer_height", target),
        });
    }

    // Track 3C: Object-scoped multi-material support-interface remediation (e.g. Snapmaker U1).
    let extruder_count = effective_extruder_count(state, plate);
    let enabled_filaments: Vec<&PhysicalFilament> = state
        .filaments
        .physical
        .iter()
        .filter(|f| f.enabled)
        .map(std::sync::Arc::as_ref)
        .collect();
    if extruder_count >= 2 && enabled_filaments.len() >= 2 {
        for (plate_obj_idx, obj_stat) in &eval.object_stats {
            if remediations.len() >= 32 {
                break;
            }
            let obj = &plate.objects[*plate_obj_idx];
            let obj_severe_pct = if obj_stat.total_surface_area > 0.0 {
                (obj_stat.severe_overhang_area / obj_stat.total_surface_area) * 100.0
            } else {
                0.0
            };
            if obj_stat.overhang_over_bed_area_mm2 <= SUPPORT_INTERFACE_MIN_OVERHANG_MM2
                && obj_severe_pct < SUPPORT_INTERFACE_MIN_SEVERE_PCT
            {
                continue;
            }
            if object_has_support_interface_configured(state, plate, obj) {
                continue;
            }
            let Some(model_fil) = object_primary_filament(state, obj) else {
                continue;
            };
            let model_fam = filament_family(model_fil);
            if model_fam == MaterialFamily::Other {
                continue;
            }
            if plate_settings.wave_overhangs_enabled
                && eval.floating_part_count == 0
                && model_fam == MaterialFamily::Pla
            {
                continue;
            }
            let mut candidates: Vec<&PhysicalFilament> = enabled_filaments
                .iter()
                .copied()
                .filter(|cand| {
                    let tool = cand.tool_id.get();
                    cand.id != model_fil.id
                        && tool >= 0.0
                        && (tool.round() as usize) < extruder_count
                        && {
                            let cand_fam = filament_family(cand);
                            is_compatible_interface_pair(model_fam, cand_fam)
                                && thermal_ranges_compatible(model_fil, model_fam, cand, cand_fam)
                        }
                })
                .collect();
            candidates.sort_by(|a, b| a.tool_id.get().total_cmp(&b.tool_id.get()));
            let Some(iface_fil) = candidates.first().copied() else {
                continue;
            };
            let iface_fam = filament_family(iface_fil);
            let slot = (iface_fil.tool_id.get().round() as u64).saturating_add(1);
            let slot_str = slot.to_string();
            let obj_name = String::from_utf16_lossy(obj.name.units());
            let mut overrides = Vec::with_capacity(7);
            if !plate_settings.support_enabled {
                overrides.push(wire::PrintabilitySettingOverride {
                    setting_key: units("enable_support"),
                    value: units("1"),
                });
            }
            overrides.push(wire::PrintabilitySettingOverride {
                setting_key: units("support_interface_filament"),
                value: units(&slot_str),
            });
            overrides.push(wire::PrintabilitySettingOverride {
                setting_key: units("support_interface_pattern"),
                value: units("rectilinear"),
            });
            overrides.push(wire::PrintabilitySettingOverride {
                setting_key: units("support_top_z_distance"),
                value: units("0"),
            });
            overrides.push(wire::PrintabilitySettingOverride {
                setting_key: units("support_bottom_z_distance"),
                value: units("0"),
            });
            overrides.push(wire::PrintabilitySettingOverride {
                setting_key: units("support_interface_spacing"),
                value: units("0"),
            });
            overrides.push(wire::PrintabilitySettingOverride {
                setting_key: units("support_interface_top_layers"),
                value: units("2"),
            });
            remediations.push(wire::PrintabilityRemediation {
                kind: wire::PrintabilityRemediationKind::ConfigureSupportInterface,
                setting_key: units("support_interface_filament"),
                recommended_value: units(&slot_str),
                title: units(&format!(
                    "Use {} (Head {slot}) Breakaway Interface",
                    iface_fam.label()
                )),
                reason: units(&format!(
                    "{obj_name} ({}) has {:.1} mm² overhangs and Head {slot} has compatible {} loaded for zero-gap breakaway support interfaces",
                    model_fam.label(),
                    obj_stat.overhang_over_bed_area_mm2,
                    iface_fam.label(),
                )),
                target_object_id: wire::OptionalId::Value(obj.id.as_utf16().to_vec()),
                extruder_slot: wire::OptionalCounter::Value(slot),
                requires_wipe_tower: true,
                overrides,
            });
        }
    }

    let ready_to_slice = eval.floating_part_count == 0 && remediations.is_empty();
    let headline = if eval.floating_part_count > 0 {
        format!(
            "{} floating part(s) sit above the build plate — drop to bed before slicing",
            eval.floating_part_count
        )
    } else if !remediations.is_empty() {
        format!(
            "{} recommendation(s) before slicing ({:.1}% overhang, {:.0} mm² bed contact)",
            remediations.len(),
            eval.overhang_percent,
            eval.bed_contact_area_mm2
        )
    } else {
        format!(
            "Ready to slice: {:.0} mm² bed contact, {:.1}% overhangs",
            eval.bed_contact_area_mm2, eval.overhang_percent
        )
    };

    wire::PrintabilityReport::Summary(wire::PrintabilitySummary {
        plate_id: plate.id.as_utf16().to_vec(),
        plate_name: plate.name.units().to_vec(),
        object_count: eval.object_count,
        facet_count: eval.facet_count,
        overhang_over_bed_area_mm2: eval.overhang_over_bed_area_mm2,
        overhang_over_model_area_mm2: eval.overhang_over_model_area_mm2,
        overhang_percent: eval.overhang_percent,
        severe_overhang_percent: eval.severe_overhang_percent,
        max_bridge_span_mm: eval.max_bridge_span_mm,
        min_feature_thickness_mm: eval.min_feature_thickness_mm,
        bed_contact_area_mm2: eval.bed_contact_area_mm2,
        slenderness_ratio: eval.slenderness_ratio,
        tallest_object_mm: eval.tallest_object_mm,
        floating_part_count: eval.floating_part_count,
        thin_feature_count: eval.thin_feature_count,
        support_enabled: plate_settings.support_enabled,
        brim_enabled: plate_settings.brim_enabled,
        support_threshold_deg: plate_settings.support_threshold_deg,
        layer_height_mm: plate_settings.layer_height_mm,
        initial_layer_height_mm: plate_settings.initial_layer_height_mm,
        ready_to_slice,
        headline: units(&headline),
        remediations,
    })
}

/// Evaluates per-instance, per-volume exact `1:1` facet risk bitmasks for
/// 3D heat-map visualization (`PrintabilityRiskOverlayRequest` →
/// `(PrintabilityRiskOverlayReply, Vec<u8>)`).
pub fn audit_risk_overlay_wire(
    state: &ProjectState,
    assets: &AssetRepository,
    revision: u64,
    request: &wire::PrintabilityRiskOverlayRequest,
) -> (wire::PrintabilityRiskOverlayReply, Vec<u8>) {
    let plate = match &request.plate_id {
        wire::OptionalId::Value(id) => state
            .plates
            .iter()
            .find(|p| p.id.as_utf16() == id.as_slice()),
        wire::OptionalId::Absent(_) => state.plates.iter().find(|p| p.id == state.active_plate_id),
    };
    let Some(plate) = plate else {
        return (
            wire::PrintabilityRiskOverlayReply::Refused(refusal(
                wire::PrintabilityRefusalCode::EmptyPlate,
                "Requested build plate does not exist",
            )),
            Vec::new(),
        );
    };
    match evaluate_plate_grid(state, assets, plate, revision, true) {
        Ok(eval) => {
            let total_facets = eval.mask_bytes.len() as u64;
            (
                wire::PrintabilityRiskOverlayReply::Ready(wire::PrintabilityRiskOverlaySummary {
                    plate_id: plate.id.as_utf16().to_vec(),
                    revision,
                    total_facets,
                    entries: eval.mask_entries,
                }),
                eval.mask_bytes,
            )
        }
        Err(err) => (wire::PrintabilityRiskOverlayReply::Refused(err), Vec::new()),
    }
}

struct PoseMetrics {
    overhang_area_mm2: f64,
    severe_overhang_percent: f64,
    bed_contact_area_mm2: f64,
    height_mm: f64,
    score: f64,
}

fn evaluate_instance_pose(
    volumes: &[(&IndexedMesh, Matrix)],
    inst_transform: &Transform,
    support_threshold_deg: f64,
) -> Result<PoseMetrics, wire::PrintabilityAuditRefusal> {
    let inst_mat = compose(inst_transform);
    let mut transformed = Vec::with_capacity(volumes.len());
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut min_z = f64::INFINITY;
    let mut max_z = f64::NEG_INFINITY;

    for (mesh, vol_mat) in volumes {
        let world_mat = multiply(&inst_mat, vol_mat);
        let mirrored = affine_det(&world_mat) < 0.0;
        let mut positions = Vec::with_capacity(mesh.positions.len());
        for p in &mesh.positions {
            let wp = apply(p, &world_mat);
            if !wp.iter().all(|v| v.is_finite()) {
                return Err(refusal(
                    wire::PrintabilityRefusalCode::InvalidGeometry,
                    "Candidate orientation produced non-finite coordinates",
                ));
            }
            min_x = js_math::min(min_x, wp[0]);
            max_x = js_math::max(max_x, wp[0]);
            min_y = js_math::min(min_y, wp[1]);
            max_y = js_math::max(max_y, wp[1]);
            min_z = js_math::min(min_z, wp[2]);
            max_z = js_math::max(max_z, wp[2]);
            positions.push(wp);
        }
        transformed.push((&mesh.indices, positions, mirrored));
    }

    if !min_x.is_finite() || !min_y.is_finite() || !min_z.is_finite() {
        return Err(refusal(
            wire::PrintabilityRefusalCode::EmptyPlate,
            "Selected instance has no bounded geometry",
        ));
    }

    let origin_x = min_x.floor();
    let origin_y = min_y.floor();
    let nx = ((max_x.floor() - origin_x) as isize + 1).max(1) as usize;
    let ny = ((max_y.floor() - origin_y) as isize + 1).max(1) as usize;
    let total_cells = nx.saturating_mul(ny);
    if total_cells > MAX_GRID_CELLS {
        return Err(refusal(
            wire::PrintabilityRefusalCode::BudgetExceeded,
            "Candidate orientation footprint exceeds 1.0 mm grid capacity",
        ));
    }

    let mut cells: Vec<GridCell> = (0..total_cells).map(|_| GridCell::default()).collect();
    let mut overhang_tris = Vec::new();
    let mut total_surface_area = 0.0;
    let mut bed_contact_area_mm2 = 0.0;
    let mut severe_overhang_area = 0.0;
    let rad_to_deg = 180.0 / std::f64::consts::PI;

    for (indices, positions, mirrored) in &transformed {
        let tri_count = indices.len() / 3;
        #[allow(clippy::needless_range_loop)]
        for t in 0..tri_count {
            let i0 = indices[t * 3] as usize;
            let (i1, i2) = if *mirrored {
                (indices[t * 3 + 2] as usize, indices[t * 3 + 1] as usize)
            } else {
                (indices[t * 3 + 1] as usize, indices[t * 3 + 2] as usize)
            };
            let a = positions[i0];
            let b = positions[i1];
            let c = positions[i2];
            let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
            let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
            let cross = [
                ab[1] * ac[2] - ab[2] * ac[1],
                ab[2] * ac[0] - ab[0] * ac[2],
                ab[0] * ac[1] - ab[1] * ac[0],
            ];
            let double_area = js_math::hypot(&cross);
            if !double_area.is_finite() || double_area <= 1e-9 {
                continue;
            }
            let area = 0.5 * double_area;
            total_surface_area += area;
            let nz_v = cross[2] / double_area;
            let tri_min_z = js_math::min(a[2], js_math::min(b[2], c[2]));
            let tri_max_z = js_math::max(a[2], js_math::max(b[2], c[2]));
            let is_bed_contact =
                tri_min_z >= -BED_CONTACT_TOL_MM && tri_max_z <= BED_CONTACT_TOL_MM && nz_v < -0.85;
            if is_bed_contact {
                bed_contact_area_mm2 += area;
            }

            let centroid = [
                (a[0] + b[0] + c[0]) / 3.0,
                (a[1] + b[1] + c[1]) / 3.0,
                (a[2] + b[2] + c[2]) / 3.0,
            ];
            let tri_min_x = js_math::min(a[0], js_math::min(b[0], c[0]));
            let tri_max_x = js_math::max(a[0], js_math::max(b[0], c[0]));
            let tri_min_y = js_math::min(a[1], js_math::min(b[1], c[1]));
            let tri_max_y = js_math::max(a[1], js_math::max(b[1], c[1]));
            let ix0 =
                ((tri_min_x - origin_x - 0.5).floor() as isize).clamp(0, nx as isize - 1) as usize;
            let ix1 =
                ((tri_max_x - origin_x - 0.5).ceil() as isize).clamp(0, nx as isize - 1) as usize;
            let iy0 =
                ((tri_min_y - origin_y - 0.5).floor() as isize).clamp(0, ny as isize - 1) as usize;
            let iy1 =
                ((tri_max_y - origin_y - 0.5).ceil() as isize).clamp(0, ny as isize - 1) as usize;

            let slope_deg = if nz_v < 0.0 {
                js_math::acos(js_math::min(1.0, js_math::max(0.0, -nz_v))) * rad_to_deg
            } else {
                90.0
            };

            if nz_v.abs() > 1e-4 {
                let area2d = edge2d(a[0], a[1], b[0], b[1], c[0], c[1]);
                if area2d.abs() > 1e-10 {
                    let sign = if area2d > 0.0 { 1.0 } else { -1.0 };
                    let eps = -1e-6 * area2d.abs();
                    for iy in iy0..=iy1 {
                        let py = origin_y + iy as f64 + 0.5;
                        for ix in ix0..=ix1 {
                            let px = origin_x + ix as f64 + 0.5;
                            let e0 = sign * edge2d(b[0], b[1], c[0], c[1], px, py);
                            if e0 < eps {
                                continue;
                            }
                            let e1 = sign * edge2d(c[0], c[1], a[0], a[1], px, py);
                            if e1 < eps {
                                continue;
                            }
                            let e2 = sign * edge2d(a[0], a[1], b[0], b[1], px, py);
                            if e2 < eps {
                                continue;
                            }
                            let z = (e0 * a[2] + e1 * b[2] + e2 * c[2]) / area2d.abs();
                            cells[iy * nx + ix].crossings.push(Crossing {
                                z,
                                upward: nz_v > 0.0,
                                slope_deg,
                            });
                        }
                    }
                }
            }

            if nz_v < -1e-4 && !is_bed_contact && tri_max_z > BED_CONTACT_TOL_MM {
                if slope_deg <= support_threshold_deg {
                    overhang_tris.push(OverhangTri {
                        ix0,
                        ix1,
                        iy0,
                        iy1,
                        ax: a[0],
                        ay: a[1],
                        bx: b[0],
                        by: b[1],
                        cx_2d: c[0],
                        cy_2d: c[1],
                        centroid,
                        area,
                        object_idx: 0,
                    });
                }
                if slope_deg <= SEVERE_OVERHANG_DEG {
                    severe_overhang_area += area;
                }
            }
        }
    }

    if total_surface_area <= 0.0 {
        return Err(refusal(
            wire::PrintabilityRefusalCode::EmptyPlate,
            "Selected instance contains no non-degenerate facets",
        ));
    }

    for cell in &mut cells {
        cell.intervals = pair_intervals(&mut cell.crossings);
    }

    let mut overhang_area_mm2 = 0.0;
    for tri in &overhang_tris {
        overhang_area_mm2 += tri.area;
    }

    let height_mm = js_math::max(0.0, max_z - min_z);
    let severe_overhang_percent = (severe_overhang_area / total_surface_area) * 100.0;
    let area_scale = total_surface_area.sqrt();
    let score = 2.5 * overhang_area_mm2 + 1.5 * severe_overhang_area - 1.0 * bed_contact_area_mm2
        + 0.15 * height_mm * area_scale;

    Ok(PoseMetrics {
        overhang_area_mm2,
        severe_overhang_percent,
        bed_contact_area_mm2,
        height_mm,
        score,
    })
}

fn transform_with_pose(
    base: &Transform,
    rotation: [f64; 4],
    translation: [f64; 3],
) -> Option<Transform> {
    let mut next = base.clone();
    for (k, &v) in translation.iter().enumerate() {
        next.translation_mm[k] = Number::new(v).ok()?;
    }
    for (k, &v) in rotation.iter().enumerate() {
        next.rotation[k] = Number::new(v).ok()?;
    }
    Some(next)
}

/// Evaluates candidate orientations for a single object instance by reusing
/// `placement`'s coplanar-normal clustering (`dot >= 0.998`), analytically
/// pre-scoring candidates, and running exact `1.0 mm`-grid printability audits
/// only on the top 3–4 survivors + current baseline.
pub fn suggest_orientations_wire(
    state: &ProjectState,
    assets: &AssetRepository,
    request: &wire::BestOrientationRequest,
) -> wire::BestOrientationReply {
    let refuse_orient = |code, msg: &str| wire::BestOrientationReply::Refused(refusal(code, msg));

    let mut target = None;
    for plate in state.plates.iter() {
        if let wire::OptionalId::Value(ref req_plate) = request.plate_id
            && plate.id.as_utf16() != req_plate.as_slice()
        {
            continue;
        }
        for obj in plate.objects.iter() {
            for inst in obj.instances.iter() {
                if inst.id.as_utf16() == request.instance_id.as_slice() {
                    target = Some((plate, obj, inst));
                    break;
                }
            }
            if target.is_some() {
                break;
            }
        }
        if target.is_some() {
            break;
        }
    }
    let Some((plate, obj, inst)) = target else {
        return refuse_orient(
            wire::PrintabilityRefusalCode::EmptyPlate,
            "Requested object instance does not exist",
        );
    };

    let inst_scale = inst.transform.scale.map(|n| n.get());
    if !inst_scale.iter().all(|v| v.is_finite() && v.abs() > 1e-9) {
        return refuse_orient(
            wire::PrintabilityRefusalCode::InvalidGeometry,
            "Instance scale must be finite and non-zero",
        );
    }

    let plate_settings = resolve_plate_settings(state, plate);
    let obj_settings =
        resolve_object_settings(state, plate, obj, plate_settings.support_threshold_deg);

    let mut decoded_meshes = Vec::new();
    let mut vol_mats = Vec::new();
    let mut triangles = Vec::new();
    let mut local_points = Vec::new();
    let mut total_area = 0.0;
    let mut planned_facets = 0usize;

    for vol in obj.volumes.iter() {
        if vol.role != VolumeRole::Model {
            continue;
        }
        let Some(lease) = assets.peek(&vol.source.asset_id) else {
            return refuse_orient(
                wire::PrintabilityRefusalCode::MissingAsset,
                "Model mesh asset is missing from repository",
            );
        };
        let decoded = match decode_indexed(&lease) {
            Ok(d) => d,
            Err(msg) => {
                return refuse_orient(wire::PrintabilityRefusalCode::InvalidGeometry, &msg);
            }
        };
        let tri_count = decoded.indices.len() / 3;
        planned_facets = planned_facets.saturating_add(tri_count);
        if planned_facets > MAX_AUDIT_FACETS {
            return refuse_orient(
                wire::PrintabilityRefusalCode::BudgetExceeded,
                "Instance facet count exceeds orientation suggestion budget",
            );
        }
        let vol_mat = compose(&vol.transform);
        let mirrored = affine_det(&vol_mat) * inst_scale[0] * inst_scale[1] * inst_scale[2] < 0.0;
        let vol_scale = vol.transform.scale.map(|n| n.get());
        let vol_rot = vol.transform.rotation.map(|n| n.get());
        let vol_rot_len = js_math::hypot(&vol_rot);
        if !vol_rot_len.is_finite() || vol_rot_len == 0.0 {
            return refuse_orient(
                wire::PrintabilityRefusalCode::InvalidGeometry,
                "Volume rotation quaternion is zero or non-finite",
            );
        }
        let vol_quat = vol_rot.map(|v| v / vol_rot_len);
        let vol_trans = vol.transform.translation_mm.map(|n| n.get());
        let transform_local = |p: [f64; 3]| -> Option<[f64; 3]> {
            let scaled = [
                p[0] * vol_scale[0],
                p[1] * vol_scale[1],
                p[2] * vol_scale[2],
            ];
            let rotated = rotate_vector(scaled, vol_quat);
            let out = [
                (rotated[0] + vol_trans[0]) * inst_scale[0],
                (rotated[1] + vol_trans[1]) * inst_scale[1],
                (rotated[2] + vol_trans[2]) * inst_scale[2],
            ];
            out.iter().all(|v| v.is_finite()).then_some(out)
        };
        for p in &decoded.positions {
            let Some(lp) = transform_local(*p) else {
                return refuse_orient(
                    wire::PrintabilityRefusalCode::InvalidGeometry,
                    "Model contains non-finite vertex coordinates",
                );
            };
            local_points.push(lp);
        }
        #[allow(clippy::needless_range_loop)]
        for t in 0..tri_count {
            let i0 = decoded.indices[t * 3] as usize;
            let (i1, i2) = if mirrored {
                (
                    decoded.indices[t * 3 + 2] as usize,
                    decoded.indices[t * 3 + 1] as usize,
                )
            } else {
                (
                    decoded.indices[t * 3 + 1] as usize,
                    decoded.indices[t * 3 + 2] as usize,
                )
            };
            let Some(a) = transform_local(decoded.positions[i0]) else {
                continue;
            };
            let Some(b) = transform_local(decoded.positions[i1]) else {
                continue;
            };
            let Some(c) = transform_local(decoded.positions[i2]) else {
                continue;
            };
            let cb = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
            let ab = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
            let cross = [
                cb[1] * ab[2] - cb[2] * ab[1],
                cb[2] * ab[0] - cb[0] * ab[2],
                cb[0] * ab[1] - cb[1] * ab[0],
            ];
            let double_area = js_math::hypot(&cross);
            if !double_area.is_finite() || double_area <= 1e-9 {
                continue;
            }
            let area = 0.5 * double_area;
            let normal = cross.map(|v| v / double_area);
            let centroid = [
                (a[0] + b[0] + c[0]) / 3.0,
                (a[1] + b[1] + c[1]) / 3.0,
                (a[2] + b[2] + c[2]) / 3.0,
            ];
            total_area += area;
            triangles.push(AutoOrientTriangle {
                normal,
                centroid,
                vertices: [a, b, c],
                area,
            });
        }
        decoded_meshes.push(decoded);
        vol_mats.push(vol_mat);
    }

    if triangles.is_empty() || total_area <= 0.0 {
        return refuse_orient(
            wire::PrintabilityRefusalCode::EmptyPlate,
            "Selected instance has no printable model geometry",
        );
    }

    let vol_refs: Vec<(&IndexedMesh, Matrix)> = decoded_meshes
        .iter()
        .zip(vol_mats.iter().copied())
        .collect();

    let baseline = match evaluate_instance_pose(
        &vol_refs,
        &inst.transform,
        obj_settings.support_threshold_deg,
    ) {
        Ok(m) => m,
        Err(err) => return wire::BestOrientationReply::Refused(err),
    };

    // Inverse-rotate world -Z into local space to identify the baseline orientation normal.
    let base_rot = inst.transform.rotation.map(|n| n.get());
    let base_rot_len = js_math::hypot(&base_rot);
    let base_quat = if base_rot_len.is_finite() && base_rot_len > 1e-9 {
        base_rot.map(|v| v / base_rot_len)
    } else {
        [0.0, 0.0, 0.0, 1.0]
    };
    let inv_base_quat = [-base_quat[0], -base_quat[1], -base_quat[2], base_quat[3]];
    let baseline_local_down = rotate_vector([0.0, 0.0, -1.0], inv_base_quat);

    // Analytic clustering + scoring via `placement` helpers, deduplicating rotated +Z within dot >= 0.999.
    let raw_normals = cluster_orientation_normals(&triangles);
    let mut deduped: Vec<[f64; 3]> = Vec::new();
    for n in raw_normals {
        let len = js_math::hypot(&n);
        if !len.is_finite() || len <= 1e-9 {
            continue;
        }
        let unit = n.map(|v| v / len);
        let duplicate = deduped.iter().any(|prev| {
            prev[0] * unit[0] + prev[1] * unit[1] + prev[2] * unit[2] >= ORIENTATION_DEDUP_COS
        });
        if !duplicate {
            deduped.push(unit);
        }
    }
    let has_baseline = deduped.iter().any(|prev| {
        prev[0] * baseline_local_down[0]
            + prev[1] * baseline_local_down[1]
            + prev[2] * baseline_local_down[2]
            >= ORIENTATION_DEDUP_COS
    });
    if !has_baseline {
        deduped.push(baseline_local_down);
    }

    let mut pre_scored: Vec<([f64; 3], f64)> = deduped
        .into_iter()
        .map(|n| (n, score_orientation_normal(&triangles, total_area, n)))
        .collect();
    pre_scored.sort_by(|a, b| a.1.total_cmp(&b.1));

    // Exact 1.0 mm-grid printability audit ONLY on the top 4 analytic survivors.
    struct AuditedCandidate {
        rotation: [f64; 4],
        translation: [f64; 3],
        metrics: PoseMetrics,
        is_baseline: bool,
    }
    let mut audited = Vec::new();
    for (cand_normal, _) in pre_scored.into_iter().take(4) {
        let is_baseline = cand_normal[0] * baseline_local_down[0]
            + cand_normal[1] * baseline_local_down[1]
            + cand_normal[2] * baseline_local_down[2]
            >= ORIENTATION_DEDUP_COS;
        if is_baseline {
            let base_trans = inst.transform.translation_mm.map(|n| n.get());
            audited.push(AuditedCandidate {
                rotation: base_quat,
                translation: base_trans,
                metrics: PoseMetrics {
                    overhang_area_mm2: baseline.overhang_area_mm2,
                    severe_overhang_percent: baseline.severe_overhang_percent,
                    bed_contact_area_mm2: baseline.bed_contact_area_mm2,
                    height_mm: baseline.height_mm,
                    score: baseline.score,
                },
                is_baseline: true,
            });
            continue;
        }
        let Some((rotation, translation)) =
            candidate_pose_for_normal(&inst.transform, cand_normal, &local_points)
        else {
            continue;
        };
        let Some(cand_transform) = transform_with_pose(&inst.transform, rotation, translation)
        else {
            continue;
        };
        if let Ok(metrics) = evaluate_instance_pose(
            &vol_refs,
            &cand_transform,
            obj_settings.support_threshold_deg,
        ) {
            audited.push(AuditedCandidate {
                rotation,
                translation,
                metrics,
                is_baseline: false,
            });
        }
    }

    audited.sort_by(|a, b| {
        a.metrics
            .score
            .total_cmp(&b.metrics.score)
            .then_with(|| {
                a.metrics
                    .overhang_area_mm2
                    .total_cmp(&b.metrics.overhang_area_mm2)
            })
            .then_with(|| a.metrics.height_mm.total_cmp(&b.metrics.height_mm))
    });
    audited.truncate(3);

    let baseline_already_best = audited
        .first()
        .is_some_and(|best| best.is_baseline || best.metrics.score >= baseline.score - 1e-3);

    let mut candidates = Vec::with_capacity(audited.len());
    for (idx, item) in audited.into_iter().enumerate() {
        let support_reduction_percent = if baseline.overhang_area_mm2 > 1e-6 {
            ((baseline.overhang_area_mm2 - item.metrics.overhang_area_mm2)
                / baseline.overhang_area_mm2)
                * 100.0
        } else {
            0.0
        };
        let bed_contact_gain_mm2 =
            item.metrics.bed_contact_area_mm2 - baseline.bed_contact_area_mm2;
        let height_delta_mm = item.metrics.height_mm - baseline.height_mm;
        let already_optimal = item.is_baseline
            || (baseline_already_best && baseline.overhang_area_mm2 <= 1e-6 && idx == 0);
        let label = if item.is_baseline {
            "Current Orientation"
        } else if idx == 0 {
            "Best Overall"
        } else if support_reduction_percent >= 20.0 {
            "Lowest Support"
        } else if bed_contact_gain_mm2 > 5.0 {
            "Largest Bed Contact"
        } else if height_delta_mm < -1.0 {
            "Lowest Profile"
        } else {
            "Alternative"
        };
        candidates.push(wire::OrientationCandidate {
            rank: (idx + 1) as u64,
            label: units(label),
            rotation: item.rotation.to_vec(),
            translation_mm: item.translation.to_vec(),
            overhang_area_mm2: item.metrics.overhang_area_mm2,
            severe_overhang_percent: item.metrics.severe_overhang_percent,
            bed_contact_area_mm2: item.metrics.bed_contact_area_mm2,
            height_mm: item.metrics.height_mm,
            support_reduction_percent,
            bed_contact_gain_mm2,
            height_delta_mm,
            score: item.metrics.score,
            already_optimal,
        });
    }

    let has_layer_range_warning = !obj.layer_ranges.is_empty();
    let warning_message = if has_layer_range_warning {
        wire::OptionalText::Value(units(
            "Object has height-range modifiers that remain at their original Z heights after rotation.",
        ))
    } else {
        wire::OptionalText::Absent(wire::Empty {})
    };

    wire::BestOrientationReply::Ready(wire::BestOrientationSummary {
        plate_id: plate.id.as_utf16().to_vec(),
        instance_id: inst.id.as_utf16().to_vec(),
        object_id: obj.id.as_utf16().to_vec(),
        baseline_overhang_area_mm2: baseline.overhang_area_mm2,
        baseline_bed_contact_area_mm2: baseline.bed_contact_area_mm2,
        baseline_height_mm: baseline.height_mm,
        has_layer_range_warning,
        warning_message,
        candidates,
    })
}

/// One candidate mesh body submitted for non-mutating single-object printability auditing.
#[derive(Debug, Clone)]
pub struct CandidateMeshBody<'a> {
    pub body_tag: &'a str,
    /// Interleaved `[x0, y0, z0, x1, y1, z1, ...]` local coordinates in mm.
    pub positions: &'a [f32],
    /// Triangle vertex indices (`len() % 3 == 0`).
    pub indices: &'a [u32],
    /// Optional 1-based authoring node ID per triangle (`len() == indices.len() / 3`).
    pub face_node_ids: Option<&'a [u32]>,
}

/// Feature-attributed printability defect summary for a single authoring node.
#[derive(Debug, Clone, PartialEq)]
pub struct CandidateNodeDefect {
    pub node_id: u32,
    pub body_tag: String,
    pub kind: &'static str,
    pub measured_mm: f64,
    pub threshold_mm: f64,
    pub triangle_count: u64,
    pub bounds_min_mm: [f64; 3],
    pub bounds_max_mm: [f64; 3],
}

/// Non-mutating printability report for candidate meshes audited in plate orientation.
#[derive(Debug, Clone)]
pub struct CandidatePrintabilityReport {
    pub nozzle_diameter_mm: f64,
    pub line_width_mm: f64,
    pub thin_wall_threshold_mm: f64,
    pub layer_height_mm: f64,
    pub support_threshold_deg: f64,
    pub fits_build_volume: bool,
    pub bed_area_min_mm: [f64; 2],
    pub bed_area_max_mm: [f64; 2],
    pub printable_height_mm: Option<f64>,
    pub bounds_min_mm: [f64; 3],
    pub bounds_max_mm: [f64; 3],
    pub facet_count: u64,
    pub overhang_area_mm2: f64,
    pub overhang_percent: f64,
    pub severe_overhang_percent: f64,
    pub bed_contact_area_mm2: f64,
    pub floating: bool,
    pub min_feature_thickness_mm: f64,
    pub thin_feature_count: u64,
    pub node_defects: Vec<CandidateNodeDefect>,
    pub warnings: Vec<String>,
}

fn ray_triangle_hit(
    origin: [f64; 3],
    dir: [f64; 3],
    v0: [f64; 3],
    v1: [f64; 3],
    v2: [f64; 3],
) -> Option<f64> {
    let e1 = [v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2]];
    let e2 = [v2[0] - v0[0], v2[1] - v0[1], v2[2] - v0[2]];
    let p = [
        dir[1] * e2[2] - dir[2] * e2[1],
        dir[2] * e2[0] - dir[0] * e2[2],
        dir[0] * e2[1] - dir[1] * e2[0],
    ];
    let det = e1[0] * p[0] + e1[1] * p[1] + e1[2] * p[2];
    if det.abs() < 1e-11 {
        return None;
    }
    let inv_det = 1.0 / det;
    let tvec = [origin[0] - v0[0], origin[1] - v0[1], origin[2] - v0[2]];
    let u = (tvec[0] * p[0] + tvec[1] * p[1] + tvec[2] * p[2]) * inv_det;
    if !(0.0..=1.0).contains(&u) {
        return None;
    }
    let q = [
        tvec[1] * e1[2] - tvec[2] * e1[1],
        tvec[2] * e1[0] - tvec[0] * e1[2],
        tvec[0] * e1[1] - tvec[1] * e1[0],
    ];
    let v = (dir[0] * q[0] + dir[1] * q[1] + dir[2] * q[2]) * inv_det;
    if v < 0.0 || u + v > 1.0 {
        return None;
    }
    let t = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) * inv_det;
    (t > THIN_FEATURE_MIN_MM).then_some(t)
}

/// Evaluates printability of candidate meshes against the requested (or active) plate's
/// resolved nozzle diameter, line width, support angle, and `WorkspaceBed` build volume,
/// without modifying `ProjectState` or decoding unrelated plate meshes.
pub fn audit_candidate_meshes(
    state: &ProjectState,
    plate_id: Option<&[u16]>,
    bodies: &[CandidateMeshBody<'_>],
    placement_transform: Option<&Transform>,
) -> Result<CandidatePrintabilityReport, &'static str> {
    let plate = match plate_id {
        Some(id) => state
            .plates
            .iter()
            .find(|p| p.id.as_utf16() == id)
            .ok_or("Requested build plate does not exist")?,
        None => state
            .plates
            .iter()
            .find(|p| p.id == state.active_plate_id)
            .or_else(|| state.plates.first())
            .ok_or("Project has no build plates")?,
    };

    let settings = resolve_plate_settings(state, plate);
    let bed = crate::placement::bed::workspace_bed(crate::placement::bed::workspace_config(state));
    let mat = placement_transform.map(compose).unwrap_or([
        1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
    ]);
    let det = mat[0] * (mat[5] * mat[10] - mat[6] * mat[9])
        - mat[4] * (mat[1] * mat[10] - mat[2] * mat[9])
        + mat[8] * (mat[1] * mat[6] - mat[2] * mat[5]);
    let mirrored = det < 0.0;

    let mut total_facets = 0usize;
    for body in bodies {
        if body.positions.len() % 3 != 0 || body.indices.len() % 3 != 0 {
            return Err("Invalid candidate mesh buffer alignment");
        }
        let tri_count = body.indices.len() / 3;
        total_facets = total_facets.saturating_add(tri_count);
        if total_facets > MAX_AUDIT_FACETS {
            return Err("Candidate mesh exceeds printability facet cap");
        }
    }
    if total_facets == 0 {
        return Err("Candidate mesh has no triangles");
    }

    struct WorldTri {
        body_idx: usize,
        node_id: u32,
        a: [f64; 3],
        b: [f64; 3],
        c: [f64; 3],
        normal: [f64; 3],
        centroid: [f64; 3],
        min: [f64; 3],
        max: [f64; 3],
    }

    let mut tris = Vec::with_capacity(total_facets);
    let mut bmin = [f64::INFINITY; 3];
    let mut bmax = [f64::NEG_INFINITY; 3];
    let mut total_surface_area = 0.0;
    let mut overhang_area_mm2 = 0.0;
    let mut severe_overhang_area = 0.0;
    let mut bed_contact_area_mm2 = 0.0;

    let rad_to_deg = 180.0 / std::f64::consts::PI;
    let cos_overhang =
        js_math::cos((90.0 - settings.support_threshold_deg) * std::f64::consts::PI / 180.0);
    let cos_severe = js_math::cos((90.0 - SEVERE_OVERHANG_DEG) * std::f64::consts::PI / 180.0);

    // Deterministic node defect accumulator keyed by (node_id, body_idx, kind).
    let mut node_acc: std::collections::BTreeMap<(u32, usize, &'static str), CandidateNodeDefect> =
        std::collections::BTreeMap::new();

    let mut record_defect = |node_id: u32,
                             body_idx: usize,
                             body_tag: &str,
                             kind: &'static str,
                             measured_mm: f64,
                             threshold_mm: f64,
                             t_min: [f64; 3],
                             t_max: [f64; 3]| {
        if node_id == 0 {
            return;
        }
        let entry = node_acc
            .entry((node_id, body_idx, kind))
            .or_insert_with(|| CandidateNodeDefect {
                node_id,
                body_tag: body_tag.to_string(),
                kind,
                measured_mm,
                threshold_mm,
                triangle_count: 0,
                bounds_min_mm: t_min,
                bounds_max_mm: t_max,
            });
        entry.triangle_count += 1;
        if measured_mm < entry.measured_mm {
            entry.measured_mm = measured_mm;
        }
        for axis in 0..3 {
            entry.bounds_min_mm[axis] = js_math::min(entry.bounds_min_mm[axis], t_min[axis]);
            entry.bounds_max_mm[axis] = js_math::max(entry.bounds_max_mm[axis], t_max[axis]);
        }
    };

    for (body_idx, body) in bodies.iter().enumerate() {
        let vert_count = body.positions.len() / 3;
        let mut world_pos = Vec::with_capacity(vert_count);
        for v in 0..vert_count {
            let p = apply(
                &[
                    f64::from(body.positions[v * 3]),
                    f64::from(body.positions[v * 3 + 1]),
                    f64::from(body.positions[v * 3 + 2]),
                ],
                &mat,
            );
            for axis in 0..3 {
                if !p[axis].is_finite() {
                    return Err("Candidate mesh contains non-finite coordinates");
                }
                bmin[axis] = js_math::min(bmin[axis], p[axis]);
                bmax[axis] = js_math::max(bmax[axis], p[axis]);
            }
            world_pos.push(p);
        }

        let tri_count = body.indices.len() / 3;
        for t in 0..tri_count {
            let i0 = body.indices[t * 3] as usize;
            let (i1, i2) = if mirrored {
                (
                    body.indices[t * 3 + 2] as usize,
                    body.indices[t * 3 + 1] as usize,
                )
            } else {
                (
                    body.indices[t * 3 + 1] as usize,
                    body.indices[t * 3 + 2] as usize,
                )
            };
            if i0 >= vert_count || i1 >= vert_count || i2 >= vert_count {
                return Err("Candidate mesh index out of bounds");
            }
            let a = world_pos[i0];
            let b = world_pos[i1];
            let c = world_pos[i2];
            let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
            let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
            let cross = [
                ab[1] * ac[2] - ab[2] * ac[1],
                ab[2] * ac[0] - ab[0] * ac[2],
                ab[0] * ac[1] - ab[1] * ac[0],
            ];
            let double_area = js_math::hypot(&cross);
            if !double_area.is_finite() || double_area <= 1e-9 {
                continue;
            }
            let area = 0.5 * double_area;
            total_surface_area += area;
            let normal = [
                cross[0] / double_area,
                cross[1] / double_area,
                cross[2] / double_area,
            ];
            let centroid = [
                (a[0] + b[0] + c[0]) / 3.0,
                (a[1] + b[1] + c[1]) / 3.0,
                (a[2] + b[2] + c[2]) / 3.0,
            ];
            let t_min = [
                js_math::min(a[0], js_math::min(b[0], c[0])),
                js_math::min(a[1], js_math::min(b[1], c[1])),
                js_math::min(a[2], js_math::min(b[2], c[2])),
            ];
            let t_max = [
                js_math::max(a[0], js_math::max(b[0], c[0])),
                js_math::max(a[1], js_math::max(b[1], c[1])),
                js_math::max(a[2], js_math::max(b[2], c[2])),
            ];
            let node_id = body
                .face_node_ids
                .and_then(|ids| ids.get(t).copied())
                .unwrap_or(0);

            if normal[2] < -0.5 && t_max[2] <= BED_CONTACT_TOL_MM && t_min[2] >= -BED_CONTACT_TOL_MM
            {
                bed_contact_area_mm2 += area;
            } else if normal[2] < -cos_overhang && t_min[2] > BED_CONTACT_TOL_MM {
                overhang_area_mm2 += area;
                let angle_from_horiz = 90.0
                    - js_math::acos(js_math::min(1.0, js_math::max(0.0, -normal[2]))) * rad_to_deg;
                if normal[2] < -cos_severe {
                    severe_overhang_area += area;
                }
                record_defect(
                    node_id,
                    body_idx,
                    body.body_tag,
                    "overhang",
                    angle_from_horiz,
                    settings.support_threshold_deg,
                    t_min,
                    t_max,
                );
            }

            tris.push(WorldTri {
                body_idx,
                node_id,
                a,
                b,
                c,
                normal,
                centroid,
                min: t_min,
                max: t_max,
            });
        }
    }

    if total_surface_area <= 0.0 || tris.is_empty() {
        return Err("Candidate mesh has zero surface area");
    }

    // Normal-opposed ray thickness sampling on bounded spatial hash cells (BTreeMap for determinism)
    // catches axis-aligned, diagonal, and cylindrical thin walls against nozzle-derived threshold.
    let cell_size = js_math::max(settings.thin_wall_threshold_mm, 1.0);
    let mut spatial: std::collections::BTreeMap<(i32, i32, i32), Vec<usize>> =
        std::collections::BTreeMap::new();
    let mut large_tris: Vec<usize> = Vec::new();
    for (ti, tri) in tris.iter().enumerate() {
        let gx0 = (tri.min[0] / cell_size).floor() as i32;
        let gx1 = (tri.max[0] / cell_size).floor() as i32;
        let gy0 = (tri.min[1] / cell_size).floor() as i32;
        let gy1 = (tri.max[1] / cell_size).floor() as i32;
        let gz0 = (tri.min[2] / cell_size).floor() as i32;
        let gz1 = (tri.max[2] / cell_size).floor() as i32;
        if (gx1 - gx0 + 1)
            .saturating_mul(gy1 - gy0 + 1)
            .saturating_mul(gz1 - gz0 + 1)
            <= 64
        {
            for gx in gx0..=gx1 {
                for gy in gy0..=gy1 {
                    for gz in gz0..=gz1 {
                        spatial.entry((gx, gy, gz)).or_default().push(ti);
                    }
                }
            }
        } else if large_tris.len() < 512 {
            large_tris.push(ti);
        }
    }

    let default_thick = js_math::min(
        bmax[0] - bmin[0],
        js_math::min(bmax[1] - bmin[1], bmax[2] - bmin[2]),
    );
    let mut min_feature_thickness_mm = js_math::max(0.0, default_thick);
    let mut thin_feature_count = 0u64;
    let sample_stride = (tris.len() / 4096).max(1);
    let search_r = (settings.thin_wall_threshold_mm / cell_size).ceil() as i32;

    for ti in (0..tris.len()).step_by(sample_stride) {
        let tri = &tris[ti];
        let dir = [-tri.normal[0], -tri.normal[1], -tri.normal[2]];
        let origin = [
            tri.centroid[0] + dir[0] * 1e-4,
            tri.centroid[1] + dir[1] * 1e-4,
            tri.centroid[2] + dir[2] * 1e-4,
        ];
        let gx = (origin[0] / cell_size).floor() as i32;
        let gy = (origin[1] / cell_size).floor() as i32;
        let gz = (origin[2] / cell_size).floor() as i32;
        let mut closest = f64::INFINITY;
        let mut test_candidate = |other_idx: usize| {
            if other_idx == ti {
                return;
            }
            let other = &tris[other_idx];
            if other.body_idx != tri.body_idx {
                return;
            }
            // Opposing wall normal check.
            let dot = tri.normal[0] * other.normal[0]
                + tri.normal[1] * other.normal[1]
                + tri.normal[2] * other.normal[2];
            if dot > -0.5 {
                return;
            }
            if let Some(hit_t) = ray_triangle_hit(origin, dir, other.a, other.b, other.c)
                && hit_t < closest
            {
                closest = hit_t;
            }
        };

        for dx in -search_r..=search_r {
            for dy in -search_r..=search_r {
                for dz in -search_r..=search_r {
                    let Some(bucket) = spatial.get(&(gx + dx, gy + dy, gz + dz)) else {
                        continue;
                    };
                    for &other_idx in bucket {
                        test_candidate(other_idx);
                    }
                }
            }
        }
        for &other_idx in &large_tris {
            test_candidate(other_idx);
        }

        if closest > THIN_FEATURE_MIN_MM && closest < settings.thin_wall_threshold_mm {
            thin_feature_count += 1;
            if closest < min_feature_thickness_mm {
                min_feature_thickness_mm = closest;
            }
            record_defect(
                tri.node_id,
                tri.body_idx,
                bodies[tri.body_idx].body_tag,
                "thin_wall",
                closest,
                settings.thin_wall_threshold_mm,
                tri.min,
                tri.max,
            );
        }
    }

    let area = bed.area_mm;
    let printable_height_mm = bed.volume_mm.map(|v| v.max[2]);
    let fits_xy = bmin[0] >= area.x_min - 0.05
        && bmax[0] <= area.x_max + 0.05
        && bmin[1] >= area.y_min - 0.05
        && bmax[1] <= area.y_max + 0.05;
    let fits_z =
        bmin[2] >= -BED_CONTACT_TOL_MM && printable_height_mm.is_none_or(|h| bmax[2] <= h + 0.05);
    let fits_build_volume = fits_xy && fits_z;
    let floating = bmin[2] > BED_CONTACT_TOL_MM;

    let mut warnings = Vec::new();
    if !fits_build_volume {
        warnings.push(format!(
            "Model bounds ({:.1}x{:.1}x{:.1} mm) exceed active build volume ({:.0}..{:.0}, {:.0}..{:.0} mm)",
            bmax[0] - bmin[0],
            bmax[1] - bmin[1],
            bmax[2] - bmin[2],
            area.x_min,
            area.x_max,
            area.y_min,
            area.y_max,
        ));
    }
    if floating {
        warnings.push(format!(
            "Model floats {:.2} mm above build plate (Z = 0)",
            bmin[2]
        ));
    }
    if thin_feature_count > 0 {
        warnings.push(format!(
            "Thin wall {:.2} mm is below {:.2} mm minimum (2x {:.2} mm line width for {:.2} mm nozzle)",
            min_feature_thickness_mm,
            settings.thin_wall_threshold_mm,
            settings.line_width_mm,
            settings.nozzle_diameter_mm,
        ));
    }
    let overhang_percent = (overhang_area_mm2 / total_surface_area) * 100.0;
    let severe_overhang_percent = (severe_overhang_area / total_surface_area) * 100.0;
    if overhang_percent >= 5.0 || severe_overhang_percent >= 1.0 {
        warnings.push(format!(
            "Overhangs cover {:.1}% of surface ({:.1} mm²) above {:.0}° threshold",
            overhang_percent, overhang_area_mm2, settings.support_threshold_deg
        ));
    }

    Ok(CandidatePrintabilityReport {
        nozzle_diameter_mm: settings.nozzle_diameter_mm,
        line_width_mm: settings.line_width_mm,
        thin_wall_threshold_mm: settings.thin_wall_threshold_mm,
        layer_height_mm: settings.layer_height_mm,
        support_threshold_deg: settings.support_threshold_deg,
        fits_build_volume,
        bed_area_min_mm: [area.x_min, area.y_min],
        bed_area_max_mm: [area.x_max, area.y_max],
        printable_height_mm,
        bounds_min_mm: bmin,
        bounds_max_mm: bmax,
        facet_count: total_facets as u64,
        overhang_area_mm2,
        overhang_percent,
        severe_overhang_percent,
        bed_contact_area_mm2,
        floating,
        min_feature_thickness_mm,
        thin_feature_count,
        node_defects: node_acc.into_values().collect(),
        warnings,
    })
}
