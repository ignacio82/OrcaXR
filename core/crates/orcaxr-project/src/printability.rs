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
use crate::model::{ConfigMap, ProjectObject, ProjectPlate, ProjectState, VolumeRole};
use crate::picking::{Matrix, apply, compose, multiply};
use crate::settings::{ConfigResolutionRequest, resolve_config};
use orcaxr_contracts::canonical::Value;
use orcaxr_contracts::project_intent_types as wire;
use std::collections::{HashMap, VecDeque};

const BED_CONTACT_TOL_MM: f64 = 0.15;
const SEVERE_OVERHANG_DEG: f64 = 15.0;
const BRIDGE_MAX_SLOPE_DEG: f64 = 20.0;
const THIN_FEATURE_MAX_MM: f64 = 1.0;
const THIN_FEATURE_MIN_MM: f64 = 0.05;
const MAX_AUDIT_FACETS: usize = 10_000_000;
const MAX_GRID_CELLS: usize = 2_097_152;
const DEFAULT_LAYER_HEIGHT_MM: f64 = 0.20;
const DEFAULT_SUPPORT_THRESHOLD_DEG: f64 = 30.0;

fn units(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

fn refused(code: wire::PrintabilityRefusalCode, message: impl AsRef<str>) -> wire::PrintabilityReport {
    wire::PrintabilityReport::Refused(wire::PrintabilityAuditRefusal {
        code,
        message: units(message.as_ref()),
    })
}

fn affine_det(m: &Matrix) -> f64 {
    m[0] * (m[5] * m[10] - m[6] * m[9])
        - m[4] * (m[1] * m[10] - m[2] * m[9])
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
    state
        .settings_base_config
        .as_ref()
        .and_then(fallback_map)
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
        Value::String(text) => Some(String::from_utf16_lossy(trim_utf16(text)).to_ascii_lowercase()),
        Value::Array(items) => items.first().and_then(value_as_ascii_lower),
        _ => None,
    }
}

struct EffectivePlateSettings {
    support_enabled: bool,
    brim_enabled: bool,
    support_threshold_deg: f64,
    layer_height_mm: f64,
    initial_layer_height_mm: f64,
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
    let key_support_angle = units("support_threshold_angle");
    let key_brim_type = units("brim_type");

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
        support_threshold_deg,
        layer_height_mm,
        initial_layer_height_mm,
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
}

#[inline]
fn edge2d(ax: f64, ay: f64, bx: f64, by: f64, px: f64, py: f64) -> f64 {
    (bx - ax) * (py - ay) - (by - ay) * (px - ax)
}

fn pair_intervals(crossings: &mut Vec<Crossing>) -> Vec<ZInterval> {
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

fn compute_max_bridge_span(cells: &[GridCell], nx: usize, ny: usize) -> f64 {
    let total = nx * ny;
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
                if comp_id[v] == 0
                    && !overhang_z[v].is_nan()
                    && (overhang_z[v] - uz).abs() <= 2.0
                {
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
                    if span > max_bridge_span_mm {
                        max_bridge_span_mm = span;
                    }
                }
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
) -> (f64, u64) {
    let total = nx * ny;
    let mut cell_min_thick = vec![f64::INFINITY; total];

    // Check opposing horizontal wall pairs in each cell and direct +X/+Y neighbor cells.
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
                if d > THIN_FEATURE_MIN_MM && d < THIN_FEATURE_MAX_MM && d < *out {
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
            if ix + 1 < nx {
                scan_axis(&cell.x_walls, &cells[idx + 1].x_walls, &mut local_min);
            }
            if iy + 1 < ny {
                scan_axis(&cell.y_walls, &cells[idx + nx].y_walls, &mut local_min);
            }

            // Also check thin Z sheets where interior neighbors share shallow vertical thickness.
            for iv in &cell.intervals {
                let dz = iv.z_top - iv.z_bot;
                if dz > THIN_FEATURE_MIN_MM && dz < THIN_FEATURE_MAX_MM {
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
        if cell_min_thick[start] >= THIN_FEATURE_MAX_MM || visited[start] {
            continue;
        }
        thin_count += 1;
        visited[start] = true;
        queue.push_back(start);
        while let Some(u) = queue.pop_front() {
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
                if !visited[v] && cell_min_thick[v] < THIN_FEATURE_MAX_MM {
                    visited[v] = true;
                    queue.push_back(v);
                }
            }
        }
    }

    (min_thickness, thin_count)
}

/// Evaluates printability of one plate (active plate when `request.plate_id` is
/// absent) against effective settings and world-space `VolumeRole::Model` meshes.
pub fn audit_wire(
    state: &ProjectState,
    assets: &AssetRepository,
    request: &wire::PrintabilityAuditRequest,
) -> wire::PrintabilityReport {
    let plate = match &request.plate_id {
        wire::OptionalId::Value(id) => state.plates.iter().find(|p| p.id.as_utf16() == id.as_slice()),
        wire::OptionalId::Absent(_) => state.plates.iter().find(|p| p.id == state.active_plate_id),
    };
    let Some(plate) = plate else {
        return refused(
            wire::PrintabilityRefusalCode::EmptyPlate,
            "Requested build plate does not exist",
        );
    };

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
                    return refused(
                        wire::PrintabilityRefusalCode::MissingAsset,
                        "One or more model mesh assets are missing from the repository",
                    );
                };
                match decode_indexed(&lease) {
                    Ok(decoded) => {
                        mesh_cache.insert(key.clone(), decoded);
                    }
                    Err(msg) => {
                        return refused(wire::PrintabilityRefusalCode::InvalidGeometry, msg);
                    }
                }
            }
            let decoded = &mesh_cache[&key];
            obj_facets_per_instance = obj_facets_per_instance
                .saturating_add(decoded.indices.len() / 3);
        }
        if obj_has_model && obj_facets_per_instance > 0 {
            object_count += 1;
            let inst_n = printable_instances.len();
            instance_count += inst_n;
            planned_facets = planned_facets
                .saturating_add(obj_facets_per_instance.saturating_mul(inst_n));
            if planned_facets > MAX_AUDIT_FACETS {
                return refused(
                    wire::PrintabilityRefusalCode::BudgetExceeded,
                    "Plate facet count exceeds printability audit budget",
                );
            }
        }
    }

    if object_count == 0 || instance_count == 0 || planned_facets == 0 {
        return refused(
            wire::PrintabilityRefusalCode::EmptyPlate,
            "Active build plate contains no printable models",
        );
    }

    let mut volumes = Vec::new();
    let mut inst_stats = (0..instance_count)
        .map(|_| InstanceStats::new())
        .collect::<Vec<_>>();
    let mut plate_min_x = f64::INFINITY;
    let mut plate_max_x = f64::NEG_INFINITY;
    let mut plate_min_y = f64::INFINITY;
    let mut plate_max_y = f64::NEG_INFINITY;

    let mut next_inst_idx = 0usize;
    for obj in plate.objects.iter() {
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
        let obj_settings = resolve_object_settings(
            state,
            plate,
            obj,
            plate_settings.support_threshold_deg,
        );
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
                        return refused(
                            wire::PrintabilityRefusalCode::InvalidGeometry,
                            "Model geometry contains non-finite coordinates",
                        );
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
                });
            }
        }
    }

    if !plate_min_x.is_finite() || !plate_min_y.is_finite() {
        return refused(
            wire::PrintabilityRefusalCode::EmptyPlate,
            "Active build plate contains no bounded geometry",
        );
    }

    let origin_x = plate_min_x.floor();
    let origin_y = plate_min_y.floor();
    let nx = ((plate_max_x.floor() - origin_x) as isize + 1).max(1) as usize;
    let ny = ((plate_max_y.floor() - origin_y) as isize + 1).max(1) as usize;
    let total_cells = nx.saturating_mul(ny);
    if total_cells > MAX_GRID_CELLS {
        return refused(
            wire::PrintabilityRefusalCode::BudgetExceeded,
            "Plate footprint exceeds 1.0 mm XY audit grid capacity",
        );
    }

    let mut cells: Vec<GridCell> = (0..total_cells).map(|_| GridCell::default()).collect();
    let mut overhang_tris = Vec::new();
    let mut facet_count = 0u64;
    let mut total_surface_area = 0.0;
    let mut bed_contact_area_mm2 = 0.0;
    let mut severe_overhang_area = 0.0;
    let rad_to_deg = 180.0 / std::f64::consts::PI;

    for vol in &volumes {
        let tri_count = vol.indices.len() / 3;
        for t in 0..tri_count {
            let i0 = vol.indices[t * 3] as usize;
            let (i1, i2) = if vol.mirrored {
                (vol.indices[t * 3 + 2] as usize, vol.indices[t * 3 + 1] as usize)
            } else {
                (vol.indices[t * 3 + 1] as usize, vol.indices[t * 3 + 2] as usize)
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
                return refused(
                    wire::PrintabilityRefusalCode::InvalidGeometry,
                    "Model geometry contains non-finite facet area",
                );
            }
            if double_area <= 1e-9 {
                continue;
            }
            facet_count += 1;
            let area = 0.5 * double_area;
            total_surface_area += area;
            let nx_v = cross[0] / double_area;
            let ny_v = cross[1] / double_area;
            let nz_v = cross[2] / double_area;

            let tri_min_z = js_math::min(a[2], js_math::min(b[2], c[2]));
            let tri_max_z = js_math::max(a[2], js_math::max(b[2], c[2]));

            let is_bed_contact = tri_min_z >= -BED_CONTACT_TOL_MM
                && tri_max_z <= BED_CONTACT_TOL_MM
                && nz_v < -0.85;
            if is_bed_contact {
                bed_contact_area_mm2 += area;
                inst_stats[vol.instance_idx].bed_contact_area_mm2 += area;
            }

            let centroid = [
                (a[0] + b[0] + c[0]) / 3.0,
                (a[1] + b[1] + c[1]) / 3.0,
                (a[2] + b[2] + c[2]) / 3.0,
            ];
            let ix_c = ((centroid[0] - origin_x).floor() as isize).clamp(0, nx as isize - 1) as usize;
            let iy_c = ((centroid[1] - origin_y).floor() as isize).clamp(0, ny as isize - 1) as usize;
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
            let ix0 = ((tri_min_x - origin_x - 0.5).floor() as isize).clamp(0, nx as isize - 1) as usize;
            let ix1 = ((tri_max_x - origin_x - 0.5).ceil() as isize).clamp(0, nx as isize - 1) as usize;
            let iy0 = ((tri_min_y - origin_y - 0.5).floor() as isize).clamp(0, ny as isize - 1) as usize;
            let iy1 = ((tri_max_y - origin_y - 0.5).ceil() as isize).clamp(0, ny as isize - 1) as usize;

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
                if slope_deg <= vol.support_threshold_deg {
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
                    });
                }
                if slope_deg <= SEVERE_OVERHANG_DEG {
                    severe_overhang_area += area;
                }
            }
        }
    }

    if facet_count == 0 || total_surface_area <= 0.0 {
        return refused(
            wire::PrintabilityRefusalCode::EmptyPlate,
            "Active build plate contains no non-degenerate printable facets",
        );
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
        if hit_count == 0 {
            let ix = ((tri.centroid[0] - origin_x).floor() as isize).clamp(0, nx as isize - 1) as usize;
            let iy = ((tri.centroid[1] - origin_y).floor() as isize).clamp(0, ny as isize - 1) as usize;
            if cell_has_model_below(&cells[iy * nx + ix], tri.centroid[2]) {
                overhang_over_model_area_mm2 += tri.area;
            } else {
                overhang_over_bed_area_mm2 += tri.area;
            }
        } else {
            let model_frac = f64::from(model_hits) / f64::from(hit_count);
            overhang_over_model_area_mm2 += tri.area * model_frac;
            overhang_over_bed_area_mm2 += tri.area * (1.0 - model_frac);
        }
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
    let max_bridge_span_mm = compute_max_bridge_span(&cells, nx, ny);
    let default_thick = js_math::min(
        plate_max_x - plate_min_x,
        js_math::min(plate_max_y - plate_min_y, tallest_object_mm),
    );
    let (min_feature_thickness_mm, thin_feature_count) =
        measure_thin_features(&cells, nx, ny, js_math::max(0.0, default_thick));

    let mut remediations = Vec::new();
    if !plate_settings.support_enabled
        && (severe_overhang_percent >= 1.0
            || overhang_percent >= 5.0
            || max_bridge_span_mm >= 12.0
            || overhang_total >= 16.0)
    {
        let reason = if max_bridge_span_mm >= 12.0 {
            format!(
                "Longest unsupported bridge ({max_bridge_span_mm:.1} mm) and overhangs ({overhang_total:.1} mm²) need supports"
            )
        } else {
            format!(
                "Downward overhangs ({overhang_percent:.1}% surface, {overhang_total:.1} mm²) exceed threshold"
            )
        };
        remediations.push(wire::PrintabilityRemediation {
            kind: wire::PrintabilityRemediationKind::EnableSupports,
            setting_key: units("enable_support"),
            recommended_value: units("1"),
            title: units("Enable Tree Supports"),
            reason: units(&reason),
        });
    }

    if !plate_settings.brim_enabled
        && (slenderness_ratio >= 8.0
            || (tallest_object_mm >= 25.0
                && bed_contact_area_mm2 > 0.0
                && bed_contact_area_mm2 <= 100.0))
    {
        let reason = format!(
            "Tall slender geometry (ratio {slenderness_ratio:.1}, bed contact {bed_contact_area_mm2:.1} mm²) risks detaching or tipping"
        );
        remediations.push(wire::PrintabilityRemediation {
            kind: wire::PrintabilityRemediationKind::EnableBrim,
            setting_key: units("brim_type"),
            recommended_value: units("brim_ears"),
            title: units("Enable Brim Ears"),
            reason: units(&reason),
        });
    }

    if plate_settings.support_enabled
        && plate_settings.support_threshold_deg < DEFAULT_SUPPORT_THRESHOLD_DEG
        && overhang_percent >= 3.0
    {
        remediations.push(wire::PrintabilityRemediation {
            kind: wire::PrintabilityRemediationKind::AdjustSupportAngle,
            setting_key: units("support_threshold_angle"),
            recommended_value: units("35"),
            title: units("Raise Support Angle to 35°"),
            reason: units(&format!(
                "Threshold {:.0}° misses sloped overhangs ({overhang_percent:.1}%)",
                plate_settings.support_threshold_deg
            )),
        });
    }

    if plate_settings.layer_height_mm > 0.16
        && (thin_feature_count > 0
            || (!plate_settings.support_enabled
                && severe_overhang_percent >= 1.0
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
            reason: units(if thin_feature_count > 0 {
                "Finer layers improve vertical resolution across thin walls"
            } else {
                "Smaller layer steps reduce unsupported overhang curl"
            }),
        });
    }

    let ready_to_slice = floating_part_count == 0 && remediations.is_empty();
    let headline = if floating_part_count > 0 {
        format!(
            "{floating_part_count} floating part(s) sit above the build plate — drop to bed before slicing"
        )
    } else if !remediations.is_empty() {
        format!(
            "{} recommendation(s) before slicing ({overhang_percent:.1}% overhang, {bed_contact_area_mm2:.0} mm² bed contact)",
            remediations.len()
        )
    } else {
        format!(
            "Ready to slice: {bed_contact_area_mm2:.0} mm² bed contact, {overhang_percent:.1}% overhangs"
        )
    };

    wire::PrintabilityReport::Summary(wire::PrintabilitySummary {
        plate_id: plate.id.as_utf16().to_vec(),
        plate_name: plate.name.units().to_vec(),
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
