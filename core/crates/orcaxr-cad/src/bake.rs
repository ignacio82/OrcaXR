use crate::backend::RawSolidMesh;
use crate::budget::{CadError, DiagnosticCode};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Deterministic vertex quantization grid (`1e-6 mm`) applied before `f32` cast and welding.
const WELD_GRID_MM: f64 = 1e-6;
const FNV1A_OFFSET: u64 = 0xcbf29ce484222325;
const FNV1A_PRIME: u64 = 0x100000001b3;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifoldMetrics {
    pub vertex_count: usize,
    pub triangle_count: usize,
    pub open_edges: usize,
    pub non_manifold_edges: usize,
    pub signed_volume_mm3: f64,
    pub surface_area_mm2: f64,
    pub bounds_min_mm: [f64; 3],
    pub bounds_max_mm: [f64; 3],
}

/// Raw watertight post-`f32` mesh ready for zero-copy transfer into `orcaxr-project`.
#[derive(Clone, Debug)]
pub struct BakedBodyMesh {
    pub positions: Vec<f32>,
    pub indices: Vec<u32>,
    pub face_node_ids: Vec<u32>,
    pub mesh_fnv1a64: String,
    pub metrics: ManifoldMetrics,
}

/// Performs deterministic `1e-6 mm` vertex welding, `f64 -> f32` bake, canonical vertex/triangle
/// ordering, and a strict post-`f32` 2-manifold audit (`open_edges == 0 && non_manifold_edges == 0
/// && signed_volume > 0`).
pub fn bake_watertight_f32(
    raw: &RawSolidMesh,
    max_output_triangles: usize,
    node_id: &str,
) -> Result<BakedBodyMesh, CadError> {
    if raw.indices.is_empty() {
        return Err(CadError::new(
            DiagnosticCode::EmptyGeometry,
            "Baked body contains zero triangles",
            Some(node_id),
        ));
    }
    if raw.indices.len() > max_output_triangles {
        return Err(CadError::new(
            DiagnosticCode::BudgetExceeded,
            format!(
                "Output triangle count ({}) exceeds max_output_triangles ({max_output_triangles})",
                raw.indices.len()
            ),
            Some(node_id),
        ));
    }

    // 1. Snap coordinates to deterministic 1e-6 mm grid and cast to f32, welding via BTreeMap.
    // Using snapped f32 bit patterns guarantees identical welded indices across targets.
    let mut vert_map: BTreeMap<[u32; 3], u32> = BTreeMap::new();
    let mut verts_f32: Vec<[f32; 3]> = Vec::new();
    let mut remap: Vec<u32> = Vec::with_capacity(raw.positions.len());

    for p in &raw.positions {
        if !(p[0].is_finite() && p[1].is_finite() && p[2].is_finite()) {
            return Err(CadError::new(
                DiagnosticCode::NonManifoldOutput,
                "Raw mesh contains non-finite vertex coordinates",
                Some(node_id),
            ));
        }
        let snapped = [
            canonical_f32((libm::round(p[0] / WELD_GRID_MM) * WELD_GRID_MM) as f32),
            canonical_f32((libm::round(p[1] / WELD_GRID_MM) * WELD_GRID_MM) as f32),
            canonical_f32((libm::round(p[2] / WELD_GRID_MM) * WELD_GRID_MM) as f32),
        ];
        let key = [
            snapped[0].to_bits(),
            snapped[1].to_bits(),
            snapped[2].to_bits(),
        ];
        let idx = *vert_map.entry(key).or_insert_with(|| {
            let id = verts_f32.len() as u32;
            verts_f32.push(snapped);
            id
        });
        remap.push(idx);
    }

    // 2. Canonicalize vertex ordering by lexicographic (x, y, z) for deterministic digests.
    let mut order: Vec<usize> = (0..verts_f32.len()).collect();
    order.sort_by(|&a, &b| {
        verts_f32[a][0]
            .total_cmp(&verts_f32[b][0])
            .then_with(|| verts_f32[a][1].total_cmp(&verts_f32[b][1]))
            .then_with(|| verts_f32[a][2].total_cmp(&verts_f32[b][2]))
    });
    let mut sorted_verts = Vec::with_capacity(verts_f32.len());
    let mut old_to_new = vec![0u32; verts_f32.len()];
    for (new_i, &old_i) in order.iter().enumerate() {
        sorted_verts.push(verts_f32[old_i]);
        old_to_new[old_i] = new_i as u32;
    }

    // 3. Remap triangles, drop exact-degenerate (collapsed-vertex) triangles, rotate each tri
    // to start at its smallest vertex index (preserving winding), and sort triangles canonically.
    let mut tris: Vec<([u32; 3], u32)> = Vec::with_capacity(raw.indices.len());
    for (ti, tri) in raw.indices.iter().enumerate() {
        let a = old_to_new[remap[tri[0] as usize] as usize];
        let b = old_to_new[remap[tri[1] as usize] as usize];
        let c = old_to_new[remap[tri[2] as usize] as usize];
        if a == b || b == c || c == a {
            continue;
        }
        let rot = if a < b && a < c {
            [a, b, c]
        } else if b < c {
            [b, c, a]
        } else {
            [c, a, b]
        };
        let node_ord = raw.face_node_ids.get(ti).copied().unwrap_or(0);
        tris.push((rot, node_ord));
    }

    if tris.is_empty() {
        return Err(CadError::new(
            DiagnosticCode::NonManifoldOutput,
            "All triangles collapsed after f32 quantization",
            Some(node_id),
        ));
    }

    tris.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));

    // Compact away any unreferenced vertices after degenerate removal
    let mut used_map: BTreeMap<u32, u32> = BTreeMap::new();
    let mut final_verts: Vec<[f32; 3]> = Vec::new();
    for (tri, _) in &mut tris {
        for v in tri.iter_mut() {
            let mapped = *used_map.entry(*v).or_insert_with(|| {
                let id = final_verts.len() as u32;
                final_verts.push(sorted_verts[*v as usize]);
                id
            });
            *v = mapped;
        }
    }

    // 4. Strict post-f32 2-manifold gate: directed edge matching + signed volume + AABB.
    let mut edge_counts: BTreeMap<(u32, u32), (u32, u32)> = BTreeMap::new();
    let mut signed_vol6 = 0.0f64;
    let mut surface_area = 0.0f64;
    let mut bmin = [f64::INFINITY; 3];
    let mut bmax = [f64::NEG_INFINITY; 3];

    for p in &final_verts {
        for axis in 0..3 {
            let v = f64::from(p[axis]);
            if v < bmin[axis] {
                bmin[axis] = v;
            }
            if v > bmax[axis] {
                bmax[axis] = v;
            }
        }
    }

    for &(tri, _) in &tris {
        let edges = [(tri[0], tri[1]), (tri[1], tri[2]), (tri[2], tri[0])];
        for (u, v) in edges {
            if u < v {
                edge_counts.entry((u, v)).or_default().0 += 1;
            } else {
                edge_counts.entry((v, u)).or_default().1 += 1;
            }
        }
        let p0 = [
            f64::from(final_verts[tri[0] as usize][0]),
            f64::from(final_verts[tri[0] as usize][1]),
            f64::from(final_verts[tri[0] as usize][2]),
        ];
        let p1 = [
            f64::from(final_verts[tri[1] as usize][0]),
            f64::from(final_verts[tri[1] as usize][1]),
            f64::from(final_verts[tri[1] as usize][2]),
        ];
        let p2 = [
            f64::from(final_verts[tri[2] as usize][0]),
            f64::from(final_verts[tri[2] as usize][1]),
            f64::from(final_verts[tri[2] as usize][2]),
        ];
        let cross12 = [
            p1[1] * p2[2] - p1[2] * p2[1],
            p1[2] * p2[0] - p1[0] * p2[2],
            p1[0] * p2[1] - p1[1] * p2[0],
        ];
        signed_vol6 += p0[0] * cross12[0] + p0[1] * cross12[1] + p0[2] * cross12[2];

        let e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
        let e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
        let cx = e1[1] * e2[2] - e1[2] * e2[1];
        let cy = e1[2] * e2[0] - e1[0] * e2[2];
        let cz = e1[0] * e2[1] - e1[1] * e2[0];
        surface_area += 0.5 * libm::sqrt(cx * cx + cy * cy + cz * cz);
    }

    let mut open_edges = 0usize;
    let mut non_manifold_edges = 0usize;
    let mut witness: Option<[f64; 3]> = None;

    for (&(u, v), &(fwd, rev)) in &edge_counts {
        if fwd == 1 && rev == 1 {
            continue;
        }
        if witness.is_none() {
            let pu = final_verts[u as usize];
            let pv = final_verts[v as usize];
            witness = Some([
                0.5 * (f64::from(pu[0]) + f64::from(pv[0])),
                0.5 * (f64::from(pu[1]) + f64::from(pv[1])),
                0.5 * (f64::from(pu[2]) + f64::from(pv[2])),
            ]);
        }
        if fwd + rev == 1 {
            open_edges += 1;
        } else {
            non_manifold_edges += 1;
        }
    }

    let signed_volume_mm3 = signed_vol6 / 6.0;
    if open_edges > 0
        || non_manifold_edges > 0
        || !signed_volume_mm3.is_finite()
        || signed_volume_mm3 <= 0.0
    {
        let mut err = CadError::new(
            DiagnosticCode::NonManifoldOutput,
            format!(
                "Post-f32 manifold gate failed: open_edges={open_edges}, non_manifold_edges={non_manifold_edges}, signed_volume_mm3={signed_volume_mm3:.6}"
            ),
            Some(node_id),
        )
        .with_hint(
            "Avoid razor-thin coplanar overlaps (< 0.01 mm) or extend cutting tools slightly past target faces.",
        );
        if let Some(w) = witness {
            err = err.with_witness(w);
        }
        return Err(err);
    }

    // 5. Pack flat buffers and compute deterministic FNV-1a64 digest.
    let mut positions = Vec::with_capacity(final_verts.len() * 3);
    for v in &final_verts {
        positions.extend_from_slice(v);
    }
    let mut indices = Vec::with_capacity(tris.len() * 3);
    let mut face_node_ids = Vec::with_capacity(tris.len());
    for (tri, node_ord) in &tris {
        indices.extend_from_slice(tri);
        face_node_ids.push(*node_ord);
    }

    let mesh_fnv1a64 = fnv1a64_mesh(&positions, &indices);
    Ok(BakedBodyMesh {
        positions,
        indices,
        face_node_ids,
        mesh_fnv1a64,
        metrics: ManifoldMetrics {
            vertex_count: final_verts.len(),
            triangle_count: tris.len(),
            open_edges,
            non_manifold_edges,
            signed_volume_mm3,
            surface_area_mm2: surface_area,
            bounds_min_mm: bmin,
            bounds_max_mm: bmax,
        },
    })
}

#[inline]
fn canonical_f32(v: f32) -> f32 {
    if v == 0.0 { 0.0 } else { v }
}

/// Deterministic FNV-1a64 digest over little-endian `positions` (`f32`) + `indices` (`u32`).
pub fn fnv1a64_mesh(positions: &[f32], indices: &[u32]) -> String {
    let mut hash = FNV1A_OFFSET;
    for &p in positions {
        for b in canonical_f32(p).to_le_bytes() {
            hash ^= u64::from(b);
            hash = hash.wrapping_mul(FNV1A_PRIME);
        }
    }
    for &idx in indices {
        for b in idx.to_le_bytes() {
            hash ^= u64::from(b);
            hash = hash.wrapping_mul(FNV1A_PRIME);
        }
    }
    format!("{hash:016x}")
}
