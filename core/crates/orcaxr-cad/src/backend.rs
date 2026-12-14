use crate::budget::{BudgetTracker, CadError};
use crate::ir::{Anchor, BooleanMode, JoinKind};
use std::collections::BTreeMap;

/// Raw f64 mesh extracted from a backend solid prior to canonical `f32` bake.
#[derive(Clone, Debug)]
pub struct RawSolidMesh {
    pub positions: Vec<[f64; 3]>,
    pub indices: Vec<[u32; 3]>,
    /// 1-based deterministic DAG node ordinal (`1..=nodes.len()`) per triangle, or `0` if unknown.
    pub face_node_ids: Vec<u32>,
}

/// 2D contour list produced by slicing a solid at a given Z height (mm).
pub type ContourLoops2d = Vec<Vec<[f64; 2]>>;

/// Kernel-agnostic CAD geometry backend boundary.
/// Decouples IR validation/bake/inspection from the concrete CSG implementation (`manifold-rust`).
pub trait CadBackend {
    type Profile2d: Clone;
    type Solid3d: Clone;

    fn rect_2d(
        &mut self,
        width: f64,
        height: f64,
        center: bool,
        node_id: &str,
    ) -> Result<Self::Profile2d, CadError>;
    fn circle_2d(
        &mut self,
        radius: f64,
        segments: u32,
        node_id: &str,
    ) -> Result<Self::Profile2d, CadError>;
    fn polygon_2d(
        &mut self,
        points: &[[f64; 2]],
        node_id: &str,
    ) -> Result<Self::Profile2d, CadError>;
    fn offset_2d(
        &mut self,
        input: &Self::Profile2d,
        delta: f64,
        join: JoinKind,
        segments: u32,
        node_id: &str,
    ) -> Result<Self::Profile2d, CadError>;
    fn fillet_2d(
        &mut self,
        input: &Self::Profile2d,
        radius: f64,
        segments: u32,
        node_id: &str,
    ) -> Result<Self::Profile2d, CadError>;
    fn boolean_2d(
        &mut self,
        mode: BooleanMode,
        inputs: &[&Self::Profile2d],
        node_id: &str,
    ) -> Result<Self::Profile2d, CadError>;

    fn make_box(
        &mut self,
        size: [f64; 3],
        anchor: Anchor,
        node_ordinal: u32,
        node_id: &str,
    ) -> Result<Self::Solid3d, CadError>;
    #[allow(clippy::too_many_arguments)]
    fn make_cylinder(
        &mut self,
        height: f64,
        radius_bottom: f64,
        radius_top: f64,
        segments: u32,
        anchor: Anchor,
        node_ordinal: u32,
        node_id: &str,
    ) -> Result<Self::Solid3d, CadError>;
    #[allow(clippy::too_many_arguments)]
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
    ) -> Result<Self::Solid3d, CadError>;

    fn transform_3d(
        &mut self,
        input: &Self::Solid3d,
        translate: [f64; 3],
        rotate_deg: [f64; 3],
        scale: [f64; 3],
        node_id: &str,
    ) -> Result<Self::Solid3d, CadError>;

    fn boolean_3d(
        &mut self,
        mode: BooleanMode,
        inputs: &[&Self::Solid3d],
        tracker: &BudgetTracker,
        node_id: &str,
    ) -> Result<Self::Solid3d, CadError>;

    fn linear_pattern(
        &mut self,
        input: &Self::Solid3d,
        count: usize,
        step: [f64; 3],
        tracker: &BudgetTracker,
        node_id: &str,
    ) -> Result<Self::Solid3d, CadError>;

    fn polar_pattern(
        &mut self,
        input: &Self::Solid3d,
        count: usize,
        total_angle_deg: f64,
        radius: f64,
        tracker: &BudgetTracker,
        node_id: &str,
    ) -> Result<Self::Solid3d, CadError>;

    fn mirror_3d(
        &mut self,
        input: &Self::Solid3d,
        normal: [f64; 3],
        node_id: &str,
    ) -> Result<Self::Solid3d, CadError>;

    fn export_mesh(&self, solid: &Self::Solid3d, node_id: &str) -> Result<RawSolidMesh, CadError>;

    fn slice_z(&self, solid: &Self::Solid3d, z_mm: f64) -> ContourLoops2d;

    fn min_gap(&self, a: &Self::Solid3d, b: &Self::Solid3d, search_length: f64) -> f64;

    fn original_id_to_node_ordinal(&self) -> &BTreeMap<u32, u32>;
}
