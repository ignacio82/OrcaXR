use crate::backend::{CadBackend, ContourLoops2d, RawSolidMesh};
use crate::budget::{BudgetTracker, CadError, DiagnosticCode};
use crate::ir::{Anchor, BooleanMode, JoinKind};
use manifold_rust::cross_section::CrossSection;
use manifold_rust::linalg::{Vec2, Vec3};
use manifold_rust::manifold::Manifold;
use manifold_rust::types::{Error as ManifoldError, OpType};
use std::collections::BTreeMap;

#[derive(Default)]
pub struct ManifoldBackend {
    orig_to_node: BTreeMap<u32, u32>,
}

impl ManifoldBackend {
    pub fn new() -> Self {
        Self::default()
    }

    fn tag_original(&mut self, solid: Manifold, node_ordinal: u32) -> Manifold {
        let tagged = solid.as_original();
        let oid = tagged.original_id();
        if oid >= 0 {
            self.orig_to_node.insert(oid as u32, node_ordinal);
        }
        tagged
    }

    fn check_status(solid: &Manifold, node_id: &str) -> Result<(), CadError> {
        match solid.status() {
            ManifoldError::NoError => Ok(()),
            ManifoldError::Cancelled => Err(CadError::new(
                DiagnosticCode::Cancelled,
                "Geometry evaluation cancelled inside boolean kernel",
                Some(node_id),
            )),
            err => Err(CadError::new(
                DiagnosticCode::NonManifoldOutput,
                format!("Manifold kernel reported error: {err:?}"),
                Some(node_id),
            )),
        }
    }

    fn apply_anchor(solid: Manifold, anchor: Anchor) -> Manifold {
        let bb = solid.bounding_box();
        let cx = 0.5 * (bb.min.x + bb.max.x);
        let cy = 0.5 * (bb.min.y + bb.max.y);
        let cz = 0.5 * (bb.min.z + bb.max.z);
        let shift = match anchor {
            Anchor::BottomCenter => Vec3::new(-cx, -cy, -bb.min.z),
            Anchor::Center => Vec3::new(-cx, -cy, -cz),
            Anchor::MinCorner => Vec3::new(-bb.min.x, -bb.min.y, -bb.min.z),
        };
        if shift.x == 0.0 && shift.y == 0.0 && shift.z == 0.0 {
            solid
        } else {
            solid.translate(shift)
        }
    }

    fn to_op_type(mode: BooleanMode) -> OpType {
        match mode {
            BooleanMode::Union => OpType::Add,
            BooleanMode::Difference => OpType::Subtract,
            BooleanMode::Intersection => OpType::Intersect,
        }
    }
}

impl CadBackend for ManifoldBackend {
    type Profile2d = CrossSection;
    type Solid3d = Manifold;

    fn rect_2d(
        &mut self,
        width: f64,
        height: f64,
        center: bool,
        node_id: &str,
    ) -> Result<Self::Profile2d, CadError> {
        if !(width > 0.0 && height > 0.0) {
            return Err(CadError::new(
                DiagnosticCode::InvalidRecipe,
                format!("rect_2d requires positive width and height, got ({width}, {height})"),
                Some(node_id),
            ));
        }
        Ok(CrossSection::square_vec2(Vec2::new(width, height), center))
    }

    fn circle_2d(
        &mut self,
        radius: f64,
        segments: u32,
        node_id: &str,
    ) -> Result<Self::Profile2d, CadError> {
        if !radius.is_finite() || radius <= 0.0 {
            return Err(CadError::new(
                DiagnosticCode::InvalidRecipe,
                format!("circle_2d requires positive radius, got {radius}"),
                Some(node_id),
            ));
        }
        Ok(CrossSection::circle(radius, segments as i32))
    }

    fn polygon_2d(
        &mut self,
        points: &[[f64; 2]],
        node_id: &str,
    ) -> Result<Self::Profile2d, CadError> {
        if points.len() < 3 {
            return Err(CadError::new(
                DiagnosticCode::InvalidRecipe,
                "polygon_2d requires at least 3 points",
                Some(node_id),
            ));
        }
        let contour: Vec<Vec2> = points.iter().map(|p| Vec2::new(p[0], p[1])).collect();
        let cs = CrossSection::new(vec![contour]);
        if cs.is_empty() || cs.area().abs() <= 1e-9 {
            return Err(CadError::new(
                DiagnosticCode::EmptyGeometry,
                "polygon_2d produced empty or zero-area cross section",
                Some(node_id),
            ));
        }
        Ok(cs)
    }

    fn offset_2d(
        &mut self,
        input: &Self::Profile2d,
        delta: f64,
        join: JoinKind,
        segments: u32,
        node_id: &str,
    ) -> Result<Self::Profile2d, CadError> {
        let jt = match join {
            JoinKind::Round => 1,
            JoinKind::Miter => 2,
            JoinKind::Bevel => 3,
            JoinKind::Square => 0,
        };
        let out = input.offset_with_params(delta, jt, 2.0, segments as i32);
        if out.is_empty() {
            return Err(CadError::new(
                DiagnosticCode::EmptyGeometry,
                format!("offset_2d (delta={delta}) collapsed profile to empty geometry"),
                Some(node_id),
            ));
        }
        Ok(out)
    }

    fn fillet_2d(
        &mut self,
        input: &Self::Profile2d,
        radius: f64,
        segments: u32,
        node_id: &str,
    ) -> Result<Self::Profile2d, CadError> {
        if !radius.is_finite() || radius < 0.0 {
            return Err(CadError::new(
                DiagnosticCode::InvalidRecipe,
                format!("fillet_2d radius must be >= 0, got {radius}"),
                Some(node_id),
            ));
        }
        if radius == 0.0 {
            return Ok(input.clone());
        }
        // Morphological opening: inward miter offset by -r then outward round offset by +r.
        let eroded = input.offset_with_params(-radius, 2, 2.0, segments as i32);
        if eroded.is_empty() {
            return Err(CadError::new(
                DiagnosticCode::EmptyGeometry,
                format!("fillet_2d radius ({radius} mm) is too large for the 2D profile"),
                Some(node_id),
            )
            .with_hint("Reduce fillet_2d radius below half the minimum profile width."));
        }
        let rounded = eroded.offset_with_params(radius, 1, 2.0, segments as i32);
        if rounded.is_empty() {
            return Err(CadError::new(
                DiagnosticCode::EmptyGeometry,
                "fillet_2d produced empty profile",
                Some(node_id),
            ));
        }
        Ok(rounded)
    }

    fn boolean_2d(
        &mut self,
        mode: BooleanMode,
        inputs: &[&Self::Profile2d],
        node_id: &str,
    ) -> Result<Self::Profile2d, CadError> {
        if inputs.len() < 2 {
            return Err(CadError::new(
                DiagnosticCode::InvalidRecipe,
                "boolean_2d requires at least 2 inputs",
                Some(node_id),
            ));
        }
        let mut acc = inputs[0].clone();
        for other in &inputs[1..] {
            acc = match mode {
                BooleanMode::Union => acc.union(other),
                BooleanMode::Difference => acc.difference(other),
                BooleanMode::Intersection => acc.intersection(other),
            };
        }
        if acc.is_empty() {
            return Err(CadError::new(
                DiagnosticCode::EmptyGeometry,
                format!("boolean_2d ({mode:?}) produced empty profile"),
                Some(node_id),
            ));
        }
        Ok(acc)
    }

    fn make_box(
        &mut self,
        size: [f64; 3],
        anchor: Anchor,
        node_ordinal: u32,
        node_id: &str,
    ) -> Result<Self::Solid3d, CadError> {
        if !(size[0] > 0.0 && size[1] > 0.0 && size[2] > 0.0) {
            return Err(CadError::new(
                DiagnosticCode::InvalidRecipe,
                format!("box requires positive dimensions, got {size:?}"),
                Some(node_id),
            ));
        }
        let raw = Manifold::cube(Vec3::new(size[0], size[1], size[2]), false);
        Self::check_status(&raw, node_id)?;
        let positioned = Self::apply_anchor(raw, anchor);
        Ok(self.tag_original(positioned, node_ordinal))
    }

    fn make_cylinder(
        &mut self,
        height: f64,
        radius_bottom: f64,
        radius_top: f64,
        segments: u32,
        anchor: Anchor,
        node_ordinal: u32,
        node_id: &str,
    ) -> Result<Self::Solid3d, CadError> {
        if !(height > 0.0
            && radius_bottom >= 0.0
            && radius_top >= 0.0
            && (radius_bottom > 0.0 || radius_top > 0.0))
        {
            return Err(CadError::new(
                DiagnosticCode::InvalidRecipe,
                format!(
                    "cylinder requires positive height and at least one positive radius, got h={height}, r0={radius_bottom}, r1={radius_top}"
                ),
                Some(node_id),
            ));
        }
        let raw =
            Manifold::cylinder_centered(height, radius_bottom, radius_top, segments as i32, false);
        Self::check_status(&raw, node_id)?;
        let positioned = Self::apply_anchor(raw, anchor);
        Ok(self.tag_original(positioned, node_ordinal))
    }

    fn extrude(
        &mut self,
        profile: &Self::Profile2d,
        height: f64,
        divisions: u32,
        twist_deg: f64,
        scale_top: [f64; 2],
        anchor: Anchor,
        node_ordinal: u32,
        node_id: &str,
    ) -> Result<Self::Solid3d, CadError> {
        if !height.is_finite() || height <= 0.0 {
            return Err(CadError::new(
                DiagnosticCode::InvalidRecipe,
                format!("extrude requires positive height, got {height}"),
                Some(node_id),
            ));
        }
        if !(scale_top[0] > 0.0 && scale_top[1] > 0.0) {
            return Err(CadError::new(
                DiagnosticCode::InvalidRecipe,
                format!("extrude scaleTop must be positive, got {scale_top:?}"),
                Some(node_id),
            ));
        }
        let polys = profile.to_polygons();
        if polys.is_empty() {
            return Err(CadError::new(
                DiagnosticCode::EmptyGeometry,
                "extrude input profile is empty",
                Some(node_id),
            ));
        }
        let raw = Manifold::extrude(
            &polys,
            height,
            divisions as i32,
            twist_deg,
            Vec2::new(scale_top[0], scale_top[1]),
        );
        Self::check_status(&raw, node_id)?;
        let positioned = Self::apply_anchor(raw, anchor);
        Ok(self.tag_original(positioned, node_ordinal))
    }

    fn transform_3d(
        &mut self,
        input: &Self::Solid3d,
        translate: [f64; 3],
        rotate_deg: [f64; 3],
        scale: [f64; 3],
        node_id: &str,
    ) -> Result<Self::Solid3d, CadError> {
        if !(scale[0] > 0.0 && scale[1] > 0.0 && scale[2] > 0.0) {
            return Err(CadError::new(
                DiagnosticCode::InvalidRecipe,
                format!(
                    "transform scale must be strictly positive (use mirror for reflections), got {scale:?}"
                ),
                Some(node_id),
            ));
        }
        let mut s = input.clone();
        if scale != [1.0, 1.0, 1.0] {
            s = s.scale(Vec3::new(scale[0], scale[1], scale[2]));
        }
        if rotate_deg != [0.0, 0.0, 0.0] {
            s = s.rotate(rotate_deg[0], rotate_deg[1], rotate_deg[2]);
        }
        if translate != [0.0, 0.0, 0.0] {
            s = s.translate(Vec3::new(translate[0], translate[1], translate[2]));
        }
        Self::check_status(&s, node_id)?;
        Ok(s)
    }

    fn boolean_3d(
        &mut self,
        mode: BooleanMode,
        inputs: &[&Self::Solid3d],
        tracker: &BudgetTracker,
        node_id: &str,
    ) -> Result<Self::Solid3d, CadError> {
        if inputs.len() < 2 {
            return Err(CadError::new(
                DiagnosticCode::InvalidRecipe,
                "boolean requires at least 2 inputs",
                Some(node_id),
            ));
        }
        let op = Self::to_op_type(mode);
        let mut acc = inputs[0].clone();
        if acc.num_tri() > tracker.budget.max_boolean_operand_triangles {
            return Err(CadError::new(
                DiagnosticCode::BudgetExceeded,
                format!(
                    "Boolean operand triangle count ({}) exceeds max_boolean_operand_triangles ({})",
                    acc.num_tri(),
                    tracker.budget.max_boolean_operand_triangles
                ),
                Some(node_id),
            ));
        }

        for other in &inputs[1..] {
            tracker.tick(64, Some(node_id))?;
            if acc.num_tri() > tracker.budget.max_boolean_operand_triangles
                || other.num_tri() > tracker.budget.max_boolean_operand_triangles
            {
                return Err(CadError::new(
                    DiagnosticCode::BudgetExceeded,
                    format!(
                        "Boolean operand triangle count ({} / {}) exceeds max_boolean_operand_triangles ({})",
                        acc.num_tri(),
                        other.num_tri(),
                        tracker.budget.max_boolean_operand_triangles
                    ),
                    Some(node_id),
                ));
            }
            acc = acc.boolean_with_token(other, op, tracker.manifold_token());
            Self::check_status(&acc, node_id)?;
            if acc.num_tri() > tracker.budget.max_intermediate_triangles {
                return Err(CadError::new(
                    DiagnosticCode::BudgetExceeded,
                    format!(
                        "Intermediate boolean triangle count ({}) exceeds max_intermediate_triangles ({})",
                        acc.num_tri(),
                        tracker.budget.max_intermediate_triangles
                    ),
                    Some(node_id),
                ));
            }
        }
        if acc.is_empty() {
            return Err(CadError::new(
                DiagnosticCode::EmptyGeometry,
                format!("boolean ({mode:?}) produced empty geometry"),
                Some(node_id),
            ));
        }
        Ok(acc)
    }

    fn linear_pattern(
        &mut self,
        input: &Self::Solid3d,
        count: usize,
        step: [f64; 3],
        tracker: &BudgetTracker,
        node_id: &str,
    ) -> Result<Self::Solid3d, CadError> {
        if count == 0 || count > tracker.budget.max_pattern_instances {
            return Err(CadError::new(
                DiagnosticCode::BudgetExceeded,
                format!(
                    "linear_pattern count ({count}) must be in 1..={}",
                    tracker.budget.max_pattern_instances
                ),
                Some(node_id),
            ));
        }
        let est_tris = input.num_tri().saturating_mul(count);
        if est_tris > tracker.budget.max_pattern_total_triangles {
            return Err(CadError::new(
                DiagnosticCode::BudgetExceeded,
                format!(
                    "linear_pattern estimated triangles ({est_tris}) exceeds max_pattern_total_triangles ({})",
                    tracker.budget.max_pattern_total_triangles
                ),
                Some(node_id),
            ));
        }
        let mut instances = Vec::with_capacity(count);
        for i in 0..count {
            tracker.tick(8, Some(node_id))?;
            let f = i as f64;
            let shifted = if i == 0 {
                input.clone()
            } else {
                input.translate(Vec3::new(step[0] * f, step[1] * f, step[2] * f))
            };
            instances.push(shifted);
        }
        let mut acc = instances[0].clone();
        for inst in &instances[1..] {
            tracker.tick(32, Some(node_id))?;
            acc = acc.boolean_with_token(inst, OpType::Add, tracker.manifold_token());
            Self::check_status(&acc, node_id)?;
            if acc.num_tri() > tracker.budget.max_intermediate_triangles {
                return Err(CadError::new(
                    DiagnosticCode::BudgetExceeded,
                    format!(
                        "linear_pattern triangle count ({}) exceeds max_intermediate_triangles ({})",
                        acc.num_tri(),
                        tracker.budget.max_intermediate_triangles
                    ),
                    Some(node_id),
                ));
            }
        }
        Ok(acc)
    }

    fn polar_pattern(
        &mut self,
        input: &Self::Solid3d,
        count: usize,
        total_angle_deg: f64,
        radius: f64,
        tracker: &BudgetTracker,
        node_id: &str,
    ) -> Result<Self::Solid3d, CadError> {
        if count == 0 || count > tracker.budget.max_pattern_instances {
            return Err(CadError::new(
                DiagnosticCode::BudgetExceeded,
                format!(
                    "polar_pattern count ({count}) must be in 1..={}",
                    tracker.budget.max_pattern_instances
                ),
                Some(node_id),
            ));
        }
        let est_tris = input.num_tri().saturating_mul(count);
        if est_tris > tracker.budget.max_pattern_total_triangles {
            return Err(CadError::new(
                DiagnosticCode::BudgetExceeded,
                format!(
                    "polar_pattern estimated triangles ({est_tris}) exceeds max_pattern_total_triangles ({})",
                    tracker.budget.max_pattern_total_triangles
                ),
                Some(node_id),
            ));
        }
        let base = if radius != 0.0 {
            input.translate(Vec3::new(radius, 0.0, 0.0))
        } else {
            input.clone()
        };
        let step_deg = if (total_angle_deg - 360.0).abs() < 1e-9 || count == 1 {
            total_angle_deg / (count as f64)
        } else {
            total_angle_deg / ((count - 1) as f64)
        };
        let mut acc = base.clone();
        for i in 1..count {
            tracker.tick(32, Some(node_id))?;
            let inst = base.rotate(0.0, 0.0, step_deg * (i as f64));
            acc = acc.boolean_with_token(&inst, OpType::Add, tracker.manifold_token());
            Self::check_status(&acc, node_id)?;
            if acc.num_tri() > tracker.budget.max_intermediate_triangles {
                return Err(CadError::new(
                    DiagnosticCode::BudgetExceeded,
                    format!(
                        "polar_pattern triangle count ({}) exceeds max_intermediate_triangles ({})",
                        acc.num_tri(),
                        tracker.budget.max_intermediate_triangles
                    ),
                    Some(node_id),
                ));
            }
        }
        Ok(acc)
    }

    fn mirror_3d(
        &mut self,
        input: &Self::Solid3d,
        normal: [f64; 3],
        node_id: &str,
    ) -> Result<Self::Solid3d, CadError> {
        let len_sq = normal[0] * normal[0] + normal[1] * normal[1] + normal[2] * normal[2];
        if !len_sq.is_finite() || len_sq <= 1e-12 {
            return Err(CadError::new(
                DiagnosticCode::InvalidRecipe,
                "mirror requires a non-zero normal vector",
                Some(node_id),
            ));
        }
        let out = input.mirror(Vec3::new(normal[0], normal[1], normal[2]));
        Self::check_status(&out, node_id)?;
        Ok(out)
    }

    fn export_mesh(&self, solid: &Self::Solid3d, node_id: &str) -> Result<RawSolidMesh, CadError> {
        Self::check_status(solid, node_id)?;
        if solid.is_empty() {
            return Err(CadError::new(
                DiagnosticCode::EmptyGeometry,
                "Output solid is empty",
                Some(node_id),
            ));
        }
        let gl = solid.get_mesh_gl64(-1);
        let num_prop = gl.num_prop.max(3) as usize;
        let num_verts = gl.vert_properties.len() / num_prop;
        let mut positions = Vec::with_capacity(num_verts);
        for v in 0..num_verts {
            let base = v * num_prop;
            positions.push([
                gl.vert_properties[base],
                gl.vert_properties[base + 1],
                gl.vert_properties[base + 2],
            ]);
        }
        let num_tris = gl.tri_verts.len() / 3;
        let mut indices = Vec::with_capacity(num_tris);
        for t in 0..num_tris {
            indices.push([
                gl.tri_verts[t * 3] as u32,
                gl.tri_verts[t * 3 + 1] as u32,
                gl.tri_verts[t * 3 + 2] as u32,
            ]);
        }

        // Map run_original_id -> deterministic 1-based DAG node ordinal
        let mut face_node_ids = vec![0u32; num_tris];
        if !gl.run_index.is_empty() && !gl.run_original_id.is_empty() {
            for (r, &oid) in gl.run_original_id.iter().enumerate() {
                if r + 1 >= gl.run_index.len() {
                    break;
                }
                let start_tri = (gl.run_index[r] as usize) / 3;
                let end_tri = ((gl.run_index[r + 1] as usize) / 3).min(num_tris);
                let node_ord = self.orig_to_node.get(&oid).copied().unwrap_or(0);
                for slot in &mut face_node_ids[start_tri..end_tri] {
                    *slot = node_ord;
                }
            }
        }

        Ok(RawSolidMesh {
            positions,
            indices,
            face_node_ids,
        })
    }

    fn slice_z(&self, solid: &Self::Solid3d, z_mm: f64) -> ContourLoops2d {
        let cs = solid.slice(z_mm);
        let polys = cs.to_polygons();
        polys
            .into_iter()
            .map(|loop_pts| loop_pts.into_iter().map(|p| [p.x, p.y]).collect())
            .collect()
    }

    fn min_gap(&self, a: &Self::Solid3d, b: &Self::Solid3d, search_length: f64) -> f64 {
        a.min_gap(b, search_length)
    }

    fn original_id_to_node_ordinal(&self) -> &BTreeMap<u32, u32> {
        &self.orig_to_node
    }
}
