use crate::bake::BakedBodyMesh;
use crate::ir::OutputRole;
use serde::{Deserialize, Serialize};

const BED_CONTACT_Z_TOL_MM: f64 = 0.05;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BodyInspection {
    pub body_tag: String,
    pub node: String,
    pub role: OutputRole,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filament_role: Option<String>,
    pub vertex_count: usize,
    pub triangle_count: usize,
    pub bounds_min_mm: [f64; 3],
    pub bounds_max_mm: [f64; 3],
    pub size_mm: [f64; 3],
    pub volume_mm3: f64,
    pub surface_area_mm2: f64,
    pub bed_contact_area_mm2: f64,
    pub mesh_fnv1a64: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairwiseClearance {
    pub body_a: String,
    pub body_b: String,
    pub min_gap_mm: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInspectionReport {
    pub bounds_min_mm: [f64; 3],
    pub bounds_max_mm: [f64; 3],
    pub size_mm: [f64; 3],
    pub total_volume_mm3: f64,
    pub total_triangles: usize,
    pub total_bed_contact_area_mm2: f64,
    pub bodies: Vec<BodyInspection>,
    pub pairwise_clearances: Vec<PairwiseClearance>,
}

/// Computes Z=0 bed contact area (mm²) for a baked body mesh.
pub fn compute_bed_contact_area_mm2(mesh: &BakedBodyMesh) -> f64 {
    let mut area = 0.0f64;
    let tri_count = mesh.indices.len() / 3;
    for t in 0..tri_count {
        let i0 = mesh.indices[t * 3] as usize;
        let i1 = mesh.indices[t * 3 + 1] as usize;
        let i2 = mesh.indices[t * 3 + 2] as usize;
        let p0 = [
            f64::from(mesh.positions[i0 * 3]),
            f64::from(mesh.positions[i0 * 3 + 1]),
            f64::from(mesh.positions[i0 * 3 + 2]),
        ];
        let p1 = [
            f64::from(mesh.positions[i1 * 3]),
            f64::from(mesh.positions[i1 * 3 + 1]),
            f64::from(mesh.positions[i1 * 3 + 2]),
        ];
        let p2 = [
            f64::from(mesh.positions[i2 * 3]),
            f64::from(mesh.positions[i2 * 3 + 1]),
            f64::from(mesh.positions[i2 * 3 + 2]),
        ];
        if p0[2].abs() <= BED_CONTACT_Z_TOL_MM
            && p1[2].abs() <= BED_CONTACT_Z_TOL_MM
            && p2[2].abs() <= BED_CONTACT_Z_TOL_MM
        {
            let e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
            let e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
            let nz = e1[0] * e2[1] - e1[1] * e2[0];
            if nz < 0.0 {
                // Downward-facing triangle on the build plate
                area += 0.5 * (-nz);
            }
        }
    }
    area
}
