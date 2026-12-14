//! Standalone pure-Rust parametric CAD engine for OrcaXR (`orcaxr-cad`).
//!
//! Zero dependency on `orcaxr-project`, `orcaxr-archive`, or `orcaxr-contracts`.
//! Evaluates typed Z-up millimeter JSON Operation Graphs through `manifold-rust`
//! with deterministic `libm` + `BTreeMap` semantics, cooperative `CancelHandle`
//! checks, `original_id` node provenance, post-`f32` 2-manifold baking, structured
//! numeric inspection, and opt-in bounded 2D Z-section SVGs.

pub mod backend;
pub mod bake;
pub mod budget;
pub mod expr;
pub mod inspect;
pub mod ir;
pub mod manifold_backend;
pub mod svg_slice;

use backend::{CadBackend, ContourLoops2d};
use bake::{BakedBodyMesh, bake_watertight_f32};
use budget::{BudgetTracker, CadError, CancelHandle, DiagnosticCode, EvaluationBudget};
use inspect::{
    BodyInspection, ModelInspectionReport, PairwiseClearance, compute_bed_contact_area_mm2,
};
use ir::{NodeOp, OutputRole, ParametricRecipe, ScalarExpr};
use manifold_backend::ManifoldBackend;
use std::collections::BTreeMap;
use svg_slice::render_section_svg;

/// One evaluated & baked output body matching `recipe.outputs[i]`.
#[derive(Clone, Debug)]
pub struct EvaluatedBody {
    pub body_tag: String,
    pub node: String,
    pub role: OutputRole,
    pub filament_role: Option<String>,
    pub mesh: BakedBodyMesh,
}

/// Complete deterministic result of evaluating a `ParametricRecipe`.
#[derive(Clone, Debug)]
pub struct EvaluatedModel {
    pub recipe_hash: String,
    pub resolved_params: BTreeMap<String, f64>,
    pub node_id_table: Vec<String>,
    pub bodies: Vec<EvaluatedBody>,
    pub inspection: ModelInspectionReport,
    pub eval_steps_used: u64,
    /// Optional 2D Z-section SVG if `section_z_mm` was requested.
    pub section_svg: Option<String>,
}

/// Evaluation options passed to `evaluate_recipe`.
#[derive(Clone, Debug, Default)]
pub struct EvalOptions {
    pub param_overrides: Option<BTreeMap<String, f64>>,
    pub budget: EvaluationBudget,
    pub cancel: Option<CancelHandle>,
    pub section_z_mm: Option<f64>,
}

enum NodeValue<P, S> {
    Profile(P),
    Solid(S),
}

/// Parse and evaluate a raw JSON parametric recipe string in one deterministic call.
pub fn evaluate_recipe_json(
    recipe_json: &str,
    options: &EvalOptions,
) -> Result<EvaluatedModel, CadError> {
    let recipe = ParametricRecipe::parse_json(recipe_json, options.budget.max_recipe_bytes)?;
    evaluate_recipe(&recipe, options)
}

/// Evaluate a parsed `ParametricRecipe` using the pure-Rust `ManifoldBackend`.
pub fn evaluate_recipe(
    recipe: &ParametricRecipe,
    options: &EvalOptions,
) -> Result<EvaluatedModel, CadError> {
    let mut backend = ManifoldBackend::new();
    evaluate_with_backend(recipe, options, &mut backend)
}

/// Evaluate a `ParametricRecipe` against any `CadBackend` implementation.
pub fn evaluate_with_backend<B: CadBackend>(
    recipe: &ParametricRecipe,
    options: &EvalOptions,
    backend: &mut B,
) -> Result<EvaluatedModel, CadError> {
    let tracker = BudgetTracker::new(options.budget.clone(), options.cancel.clone());
    recipe.validate(&tracker)?;
    let resolved_params = recipe.resolve_params(options.param_overrides.as_ref())?;
    let recipe_hash = recipe.canonical_hash()?;

    let mut values: BTreeMap<String, NodeValue<B::Profile2d, B::Solid3d>> = BTreeMap::new();
    // 1-based node ID table (`node_id_table[ordinal - 1] == node.id`)
    let mut node_id_table = Vec::with_capacity(recipe.nodes.len());

    let eval_vec3 = |arr: &[ScalarExpr; 3], node_id: &str| -> Result<[f64; 3], CadError> {
        Ok([
            arr[0].eval(&resolved_params, node_id)?,
            arr[1].eval(&resolved_params, node_id)?,
            arr[2].eval(&resolved_params, node_id)?,
        ])
    };
    let eval_segments =
        |opt: Option<&ScalarExpr>, default_segs: u32, node_id: &str| -> Result<u32, CadError> {
            let raw = match opt {
                Some(expr) => expr.eval(&resolved_params, node_id)?,
                None => f64::from(default_segs),
            };
            let rounded = libm::round(raw);
            if !(rounded >= 3.0 && rounded <= f64::from(tracker.budget.max_curve_segments)) {
                return Err(CadError::new(
                    DiagnosticCode::BudgetExceeded,
                    format!(
                        "Curve segment count ({rounded}) must be in 3..={}",
                        tracker.budget.max_curve_segments
                    ),
                    Some(node_id),
                ));
            }
            Ok(rounded as u32)
        };

    for (idx, node) in recipe.nodes.iter().enumerate() {
        tracker.tick(10, Some(&node.id))?;
        let ordinal = (idx + 1) as u32;
        node_id_table.push(node.id.clone());

        let value = match &node.op {
            NodeOp::Rect2d {
                width,
                height,
                center,
            } => {
                let w = width.eval(&resolved_params, &node.id)?;
                let h = height.eval(&resolved_params, &node.id)?;
                NodeValue::Profile(backend.rect_2d(w, h, *center, &node.id)?)
            }
            NodeOp::Circle2d { radius, segments } => {
                let r = radius.eval(&resolved_params, &node.id)?;
                let segs = eval_segments(segments.as_ref(), 32, &node.id)?;
                NodeValue::Profile(backend.circle_2d(r, segs, &node.id)?)
            }
            NodeOp::Polygon2d { points } => {
                let mut pts = Vec::with_capacity(points.len());
                for pt in points {
                    pts.push([
                        pt[0].eval(&resolved_params, &node.id)?,
                        pt[1].eval(&resolved_params, &node.id)?,
                    ]);
                }
                NodeValue::Profile(backend.polygon_2d(&pts, &node.id)?)
            }
            NodeOp::Offset2d {
                input,
                delta,
                join,
                segments,
            } => {
                let prof = expect_profile(&values, input, &node.id)?;
                let d = delta.eval(&resolved_params, &node.id)?;
                let segs = eval_segments(segments.as_ref(), 24, &node.id)?;
                NodeValue::Profile(backend.offset_2d(prof, d, *join, segs, &node.id)?)
            }
            NodeOp::Fillet2d {
                input,
                radius,
                segments,
            } => {
                let prof = expect_profile(&values, input, &node.id)?;
                let r = radius.eval(&resolved_params, &node.id)?;
                let segs = eval_segments(segments.as_ref(), 24, &node.id)?;
                NodeValue::Profile(backend.fillet_2d(prof, r, segs, &node.id)?)
            }
            NodeOp::Boolean2d { mode, inputs } => {
                let mut refs = Vec::with_capacity(inputs.len());
                for dep in inputs {
                    refs.push(expect_profile(&values, dep, &node.id)?);
                }
                NodeValue::Profile(backend.boolean_2d(*mode, &refs, &node.id)?)
            }
            NodeOp::Box { size, anchor } => {
                let sz = eval_vec3(size, &node.id)?;
                NodeValue::Solid(backend.make_box(sz, *anchor, ordinal, &node.id)?)
            }
            NodeOp::Cylinder {
                height,
                radius,
                top_radius,
                segments,
                anchor,
            } => {
                let h = height.eval(&resolved_params, &node.id)?;
                let r0 = radius.eval(&resolved_params, &node.id)?;
                let r1 = match top_radius {
                    Some(tr) => tr.eval(&resolved_params, &node.id)?,
                    None => r0,
                };
                let segs = eval_segments(segments.as_ref(), 32, &node.id)?;
                NodeValue::Solid(
                    backend.make_cylinder(h, r0, r1, segs, *anchor, ordinal, &node.id)?,
                )
            }
            NodeOp::Extrude {
                profile,
                height,
                twist_deg,
                scale_top,
                divisions,
                anchor,
            } => {
                let prof = expect_profile(&values, profile, &node.id)?;
                let h = height.eval(&resolved_params, &node.id)?;
                let twist = match twist_deg {
                    Some(t) => t.eval(&resolved_params, &node.id)?,
                    None => 0.0,
                };
                let st = match scale_top {
                    Some(s) => [
                        s[0].eval(&resolved_params, &node.id)?,
                        s[1].eval(&resolved_params, &node.id)?,
                    ],
                    None => [1.0, 1.0],
                };
                let divs = match divisions {
                    Some(d) => {
                        let v = libm::round(d.eval(&resolved_params, &node.id)?);
                        if !(0.0..=f64::from(tracker.budget.max_curve_segments)).contains(&v) {
                            return Err(CadError::new(
                                DiagnosticCode::BudgetExceeded,
                                format!("extrude divisions ({v}) out of budget"),
                                Some(&node.id),
                            ));
                        }
                        v as u32
                    }
                    None => 0,
                };
                NodeValue::Solid(
                    backend.extrude(prof, h, divs, twist, st, *anchor, ordinal, &node.id)?,
                )
            }
            NodeOp::Transform {
                input,
                translate,
                rotate_deg,
                scale,
            } => {
                let solid = expect_solid(&values, input, &node.id)?;
                let tr = match translate {
                    Some(v) => eval_vec3(v, &node.id)?,
                    None => [0.0, 0.0, 0.0],
                };
                let rot = match rotate_deg {
                    Some(v) => eval_vec3(v, &node.id)?,
                    None => [0.0, 0.0, 0.0],
                };
                let sc = match scale {
                    Some(v) => eval_vec3(v, &node.id)?,
                    None => [1.0, 1.0, 1.0],
                };
                NodeValue::Solid(backend.transform_3d(solid, tr, rot, sc, &node.id)?)
            }
            NodeOp::Boolean { mode, inputs } => {
                let mut refs = Vec::with_capacity(inputs.len());
                for dep in inputs {
                    refs.push(expect_solid(&values, dep, &node.id)?);
                }
                NodeValue::Solid(backend.boolean_3d(*mode, &refs, &tracker, &node.id)?)
            }
            NodeOp::LinearPattern { input, count, step } => {
                let solid = expect_solid(&values, input, &node.id)?;
                let c_raw = libm::round(count.eval(&resolved_params, &node.id)?);
                if !(c_raw >= 1.0 && c_raw <= tracker.budget.max_pattern_instances as f64) {
                    return Err(CadError::new(
                        DiagnosticCode::BudgetExceeded,
                        format!(
                            "linear_pattern count ({c_raw}) exceeds max_pattern_instances ({})",
                            tracker.budget.max_pattern_instances
                        ),
                        Some(&node.id),
                    ));
                }
                let st = eval_vec3(step, &node.id)?;
                NodeValue::Solid(backend.linear_pattern(
                    solid,
                    c_raw as usize,
                    st,
                    &tracker,
                    &node.id,
                )?)
            }
            NodeOp::PolarPattern {
                input,
                count,
                angle_deg,
                radius,
            } => {
                let solid = expect_solid(&values, input, &node.id)?;
                let c_raw = libm::round(count.eval(&resolved_params, &node.id)?);
                if !(c_raw >= 1.0 && c_raw <= tracker.budget.max_pattern_instances as f64) {
                    return Err(CadError::new(
                        DiagnosticCode::BudgetExceeded,
                        format!(
                            "polar_pattern count ({c_raw}) exceeds max_pattern_instances ({})",
                            tracker.budget.max_pattern_instances
                        ),
                        Some(&node.id),
                    ));
                }
                let ang = match angle_deg {
                    Some(a) => a.eval(&resolved_params, &node.id)?,
                    None => 360.0,
                };
                let r = match radius {
                    Some(rad) => rad.eval(&resolved_params, &node.id)?,
                    None => 0.0,
                };
                NodeValue::Solid(backend.polar_pattern(
                    solid,
                    c_raw as usize,
                    ang,
                    r,
                    &tracker,
                    &node.id,
                )?)
            }
            NodeOp::Mirror { input, normal } => {
                let solid = expect_solid(&values, input, &node.id)?;
                let n = eval_vec3(normal, &node.id)?;
                NodeValue::Solid(backend.mirror_3d(solid, n, &node.id)?)
            }
        };

        values.insert(node.id.clone(), value);
    }

    // Bake outputs, verify global output triangle cap, and compute inspection metrics.
    let mut evaluated_bodies = Vec::with_capacity(recipe.outputs.len());
    let mut body_inspections = Vec::with_capacity(recipe.outputs.len());
    let mut output_solids: Vec<(&str, &B::Solid3d)> = Vec::with_capacity(recipe.outputs.len());
    let mut total_triangles = 0usize;
    let mut total_volume_mm3 = 0.0f64;
    let mut total_bed_contact_area_mm2 = 0.0f64;
    let mut overall_min = [f64::INFINITY; 3];
    let mut overall_max = [f64::NEG_INFINITY; 3];

    for out in &recipe.outputs {
        tracker.check_cancelled(Some(&out.node))?;
        let solid = expect_solid(&values, &out.node, &out.node)?;
        let raw = backend.export_mesh(solid, &out.node)?;
        let remaining = tracker
            .budget
            .max_output_triangles
            .saturating_sub(total_triangles);
        let baked = bake_watertight_f32(&raw, remaining, &out.node)?;
        total_triangles += baked.metrics.triangle_count;
        total_volume_mm3 += baked.metrics.signed_volume_mm3;
        let bed_contact = compute_bed_contact_area_mm2(&baked);
        total_bed_contact_area_mm2 += bed_contact;

        for axis in 0..3 {
            if baked.metrics.bounds_min_mm[axis] < overall_min[axis] {
                overall_min[axis] = baked.metrics.bounds_min_mm[axis];
            }
            if baked.metrics.bounds_max_mm[axis] > overall_max[axis] {
                overall_max[axis] = baked.metrics.bounds_max_mm[axis];
            }
        }

        body_inspections.push(BodyInspection {
            body_tag: out.body_tag.clone(),
            node: out.node.clone(),
            role: out.role,
            filament_role: out.filament_role.clone(),
            vertex_count: baked.metrics.vertex_count,
            triangle_count: baked.metrics.triangle_count,
            bounds_min_mm: baked.metrics.bounds_min_mm,
            bounds_max_mm: baked.metrics.bounds_max_mm,
            size_mm: [
                baked.metrics.bounds_max_mm[0] - baked.metrics.bounds_min_mm[0],
                baked.metrics.bounds_max_mm[1] - baked.metrics.bounds_min_mm[1],
                baked.metrics.bounds_max_mm[2] - baked.metrics.bounds_min_mm[2],
            ],
            volume_mm3: baked.metrics.signed_volume_mm3,
            surface_area_mm2: baked.metrics.surface_area_mm2,
            bed_contact_area_mm2: bed_contact,
            mesh_fnv1a64: baked.mesh_fnv1a64.clone(),
        });
        output_solids.push((out.body_tag.as_str(), solid));
        evaluated_bodies.push(EvaluatedBody {
            body_tag: out.body_tag.clone(),
            node: out.node.clone(),
            role: out.role,
            filament_role: out.filament_role.clone(),
            mesh: baked,
        });
    }

    // Pairwise clearances for multi-body assemblies
    let mut pairwise_clearances = Vec::new();
    for i in 0..output_solids.len() {
        for j in (i + 1)..output_solids.len() {
            tracker.tick(16, None)?;
            let gap = backend.min_gap(output_solids[i].1, output_solids[j].1, 50.0);
            pairwise_clearances.push(PairwiseClearance {
                body_a: output_solids[i].0.to_string(),
                body_b: output_solids[j].0.to_string(),
                min_gap_mm: gap,
            });
        }
    }

    // Optional Z-section SVG
    let section_svg = if let Some(z_mm) = options.section_z_mm {
        let mut owned_slices: Vec<(&str, ContourLoops2d)> = Vec::with_capacity(output_solids.len());
        for &(tag, solid) in &output_solids {
            owned_slices.push((tag, backend.slice_z(solid, z_mm)));
        }
        let borrowed: Vec<(&str, &ContourLoops2d)> =
            owned_slices.iter().map(|(t, c)| (*t, c)).collect();
        Some(render_section_svg(
            z_mm,
            &borrowed,
            tracker.budget.max_svg_bytes,
        )?)
    } else {
        None
    };

    let inspection = ModelInspectionReport {
        bounds_min_mm: overall_min,
        bounds_max_mm: overall_max,
        size_mm: [
            overall_max[0] - overall_min[0],
            overall_max[1] - overall_min[1],
            overall_max[2] - overall_min[2],
        ],
        total_volume_mm3,
        total_triangles,
        total_bed_contact_area_mm2,
        bodies: body_inspections,
        pairwise_clearances,
    };

    Ok(EvaluatedModel {
        recipe_hash,
        resolved_params,
        node_id_table,
        bodies: evaluated_bodies,
        inspection,
        eval_steps_used: tracker.steps_used(),
        section_svg,
    })
}

fn expect_profile<'a, P, S>(
    values: &'a BTreeMap<String, NodeValue<P, S>>,
    name: &str,
    node_id: &str,
) -> Result<&'a P, CadError> {
    match values.get(name) {
        Some(NodeValue::Profile(p)) => Ok(p),
        Some(NodeValue::Solid(_)) => Err(CadError::new(
            DiagnosticCode::InvalidRecipe,
            format!("Node `{node_id}` expected 2D profile input `{name}`, found 3D solid"),
            Some(node_id),
        )),
        None => Err(CadError::new(
            DiagnosticCode::InvalidRecipe,
            format!("Node `{node_id}` references missing input `{name}`"),
            Some(node_id),
        )),
    }
}

fn expect_solid<'a, P, S>(
    values: &'a BTreeMap<String, NodeValue<P, S>>,
    name: &str,
    node_id: &str,
) -> Result<&'a S, CadError> {
    match values.get(name) {
        Some(NodeValue::Solid(s)) => Ok(s),
        Some(NodeValue::Profile(_)) => Err(CadError::new(
            DiagnosticCode::InvalidRecipe,
            format!("Node `{node_id}` expected 3D solid input `{name}`, found 2D profile"),
            Some(node_id),
        )),
        None => Err(CadError::new(
            DiagnosticCode::InvalidRecipe,
            format!("Node `{node_id}` references missing input `{name}`"),
            Some(node_id),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sensor_bracket_json() -> &'static str {
        r#"{
          "schemaVersion": 1,
          "name": "Sensor Bracket",
          "units": "mm",
          "upAxis": "Z",
          "params": {
            "w": { "value": 60, "min": 20, "max": 200, "unit": "mm" },
            "d": { "value": 30, "min": 15, "max": 120, "unit": "mm" },
            "h": { "value": 6, "min": 2, "max": 30, "unit": "mm" },
            "hole_d": { "value": 4.2, "min": 2, "max": 12, "unit": "mm" },
            "fillet_r": { "value": 4, "min": 0, "max": 10, "unit": "mm" }
          },
          "nodes": [
            { "id": "base_rect", "op": "rect_2d", "width": "w", "height": "d", "center": true },
            { "id": "base_fillet", "op": "fillet_2d", "input": "base_rect", "radius": "fillet_r", "segments": 16 },
            { "id": "plate", "op": "extrude", "profile": "base_fillet", "height": "h", "anchor": "bottom_center" },
            { "id": "hole_raw", "op": "cylinder", "height": "h + 2", "radius": "hole_d / 2", "segments": 24, "anchor": "center" },
            { "id": "hole_left", "op": "transform", "input": "hole_raw", "translate": ["-w/2 + 8", 0, "h/2"] },
            { "id": "hole_right", "op": "transform", "input": "hole_raw", "translate": ["w/2 - 8", 0, "h/2"] },
            { "id": "bracket_solid", "op": "boolean", "mode": "difference", "inputs": ["plate", "hole_left", "hole_right"] },
            { "id": "label_bar", "op": "box", "size": [24, 8, 1.2], "anchor": "bottom_center" },
            { "id": "label_placed", "op": "transform", "input": "label_bar", "translate": [0, 0, "h"] }
          ],
          "outputs": [
            { "bodyTag": "bracket", "node": "bracket_solid", "role": "model", "filamentRole": "primary" },
            { "bodyTag": "label", "node": "label_placed", "role": "model", "filamentRole": "accent" }
          ]
        }"#
    }

    #[test]
    fn evaluates_multi_body_bracket_watertight_with_provenance_and_svg() {
        let opts = EvalOptions {
            section_z_mm: Some(3.0),
            ..Default::default()
        };

        let a = evaluate_recipe_json(sensor_bracket_json(), &opts).expect("first eval succeeds");
        let b = evaluate_recipe_json(sensor_bracket_json(), &opts).expect("second eval succeeds");

        assert_eq!(a.bodies.len(), 2);
        assert_eq!(a.bodies[0].body_tag, "bracket");
        assert_eq!(a.bodies[1].body_tag, "label");
        // Bit-exact same-target determinism
        assert_eq!(a.bodies[0].mesh.mesh_fnv1a64, b.bodies[0].mesh.mesh_fnv1a64);
        assert_eq!(a.bodies[1].mesh.mesh_fnv1a64, b.bodies[1].mesh.mesh_fnv1a64);
        assert_eq!(a.bodies[0].mesh.metrics.open_edges, 0);
        assert_eq!(a.bodies[0].mesh.metrics.non_manifold_edges, 0);
        assert!(a.bodies[0].mesh.metrics.signed_volume_mm3 > 8000.0);
        assert!(a.bodies[0].mesh.face_node_ids.iter().any(|&id| id > 0));
        assert!(a.inspection.total_bed_contact_area_mm2 > 1400.0);

        let svg = a.section_svg.as_deref().expect("section SVG requested");
        assert!(svg.starts_with("<svg "));
        assert!(svg.contains("data-body=\"bracket\""));
        assert!(svg.len() <= 64 * 1024);
    }

    #[test]
    fn chained_coplanar_and_tangent_boolean_stress_stays_watertight() {
        // Exact coplanar top/bottom Z faces and touching inner pockets
        let json = r#"{
          "schemaVersion": 1,
          "nodes": [
            { "id": "outer", "op": "box", "size": [40, 40, 20], "anchor": "bottom_center" },
            { "id": "cut1", "op": "box", "size": [16, 16, 20], "anchor": "bottom_center" },
            { "id": "cut1_shifted", "op": "transform", "input": "cut1", "translate": [-8, 0, 0] },
            { "id": "cut2_shifted", "op": "transform", "input": "cut1", "translate": [8, 0, 0] },
            { "id": "s1", "op": "boolean", "mode": "difference", "inputs": ["outer", "cut1_shifted"] },
            { "id": "s2", "op": "boolean", "mode": "difference", "inputs": ["s1", "cut2_shifted"] },
            { "id": "boss", "op": "cylinder", "height": 20, "radius": 5, "segments": 32, "anchor": "bottom_center" },
            { "id": "s3", "op": "boolean", "mode": "union", "inputs": ["s2", "boss"] }
          ],
          "outputs": [{ "bodyTag": "main", "node": "s3" }]
        }"#;
        let model = evaluate_recipe_json(json, &EvalOptions::default())
            .expect("coplanar chained booleans should stay watertight");
        let m = &model.bodies[0].mesh.metrics;
        assert_eq!(m.open_edges, 0);
        assert_eq!(m.non_manifold_edges, 0);
        // 40*40*20 - 32*16*20 + pi*25*20 (all intersecting cleanly)
        assert!(m.signed_volume_mm3 > 20_000.0);
    }

    #[test]
    fn adversarial_256_instance_pattern_succeeds_within_budget_and_257_rejected() {
        let make_pattern = |count: usize| {
            format!(
                r#"{{
                  "schemaVersion": 1,
                  "nodes": [
                    {{ "id": "pin", "op": "box", "size": [2, 2, 4], "anchor": "bottom_center" }},
                    {{ "id": "grid", "op": "linear_pattern", "input": "pin", "count": {count}, "step": [3, 0, 0] }}
                  ],
                  "outputs": [{{ "bodyTag": "pins", "node": "grid" }}]
                }}"#
            )
        };
        let ok = evaluate_recipe_json(&make_pattern(256), &EvalOptions::default())
            .expect("256-instance linear pattern must succeed within default budget");
        assert_eq!(ok.bodies[0].mesh.metrics.open_edges, 0);
        assert_eq!(ok.bodies[0].mesh.metrics.triangle_count, 256 * 12);

        let err = evaluate_recipe_json(&make_pattern(257), &EvalOptions::default())
            .expect_err("257 instances must be rejected by budget");
        assert_eq!(err.code, DiagnosticCode::BudgetExceeded);
    }

    #[test]
    fn cooperative_cancel_and_negative_volume_filament_role_checks() {
        let cancel = CancelHandle::new();
        cancel.cancel();
        let opts = EvalOptions {
            cancel: Some(cancel),
            ..Default::default()
        };
        let err = evaluate_recipe_json(sensor_bracket_json(), &opts).expect_err("cancelled");
        assert_eq!(err.code, DiagnosticCode::Cancelled);

        let bad_neg = r#"{
          "schemaVersion": 1,
          "nodes": [{ "id": "b", "op": "box", "size": [10, 10, 10] }],
          "outputs": [{ "bodyTag": "cut", "node": "b", "role": "negative_volume", "filamentRole": "accent" }]
        }"#;
        let err2 = evaluate_recipe_json(bad_neg, &EvalOptions::default()).expect_err("invalid");
        assert_eq!(err2.code, DiagnosticCode::InvalidRecipe);
    }
}
