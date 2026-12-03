//! `extrudeContours` (`extrude.ts`): closed 2-D contours in millimetres
//! raised into a watertight prism from 0 to a depth along +Z, shared by text
//! embossing and SVG parts.
//!
//! Contours are classified by winding direction (the non-zero rule fonts and
//! SVG both use): one wound against the largest contour is a hole in the
//! smallest enclosing outline. Walls follow the triangulated cap's own
//! boundary, so a vertex the triangulator drops cannot leave the solid open.
use super::triangulate::{P2, signed_area, simplify_contour, triangulate};
use crate::js_math;
use crate::placement::{quaternion_between, rotate_vector};
use std::collections::HashMap;

pub struct Extruded {
    pub positions: Vec<f64>,
    pub indices: Vec<u32>,
    /// Edges of exactly one triangle: a hole in the surface.
    pub open_edges: u64,
    /// Edges of more than two triangles: solids meeting on a face.
    pub coincident_edges: u64,
}

struct Shape {
    outer: Vec<P2>,
    holes: Vec<Vec<P2>>,
}

/// `VertexWelder`: coincident vertices (to 1e-6 mm) merge into one.
#[derive(Default)]
struct Welder {
    positions: Vec<f64>,
    by_key: HashMap<[u64; 3], u32>,
}
impl Welder {
    fn add(&mut self, x: f64, y: f64, z: f64) -> u32 {
        // The browser keys on the decimal spelling of each rounded value, so
        // -0 and 0 (and every NaN) are one key.
        let part = |value: f64| {
            let rounded = js_math::round(value * 1e6);
            if rounded == 0.0 {
                0
            } else if rounded.is_nan() {
                f64::NAN.to_bits()
            } else {
                rounded.to_bits()
            }
        };
        let key = [part(x), part(y), part(z)];
        if let Some(&existing) = self.by_key.get(&key) {
            return existing;
        }
        let index = (self.positions.len() / 3) as u32;
        self.positions.extend([x, y, z]);
        self.by_key.insert(key, index);
        index
    }
}

/// Extrude closed contours from 0 to `depth_mm` along +Z.
pub fn extrude(contours: &[Vec<P2>], depth_mm: f64) -> Extruded {
    let mut welder = Welder::default();
    let mut indices = Vec::new();
    for shape in group(contours) {
        extrude_shape(&shape, depth_mm, &mut welder, &mut indices);
    }
    let (open_edges, coincident_edges) = audit(&indices);
    Extruded {
        positions: welder.positions,
        indices,
        open_edges,
        coincident_edges,
    }
}

/// `groupContoursIntoShapes`: direction decides what is filled; nesting only
/// which outline a counter belongs to.
fn group(contours: &[Vec<P2>]) -> Vec<Shape> {
    let cleaned: Vec<Vec<P2>> = contours
        .iter()
        .map(|contour| simplify_contour(contour))
        .filter(|contour| contour.len() >= 3)
        .collect();
    if cleaned.is_empty() {
        return Vec::new();
    }
    let areas: Vec<f64> = cleaned.iter().map(|contour| signed_area(contour)).collect();
    // The largest contour is an outline by definition.
    let mut dominant = 0.0f64;
    let mut largest = 0.0f64;
    for &area in &areas {
        if area.abs() <= largest {
            continue;
        }
        largest = area.abs();
        dominant = js_math::sign(area);
    }
    let mut shapes: Vec<Shape> = Vec::new();
    // Outline contours by index, in insertion order, with their shapes.
    let mut outlines: Vec<(usize, usize)> = Vec::new();
    for (index, contour) in cleaned.iter().enumerate() {
        if js_math::sign(areas[index]) != dominant {
            continue;
        }
        outlines.push((index, shapes.len()));
        shapes.push(Shape {
            outer: contour.clone(),
            holes: Vec::new(),
        });
    }
    for (index, contour) in cleaned.iter().enumerate() {
        if js_math::sign(areas[index]) == dominant {
            continue;
        }
        // The smallest enclosing outline wins.
        let mut parent: Option<usize> = None;
        let mut parent_area = f64::INFINITY;
        let probe = interior_point(contour);
        for &(candidate, shape) in &outlines {
            if !point_in_polygon(probe, &cleaned[candidate]) {
                continue;
            }
            let enclosed = areas[candidate].abs();
            if enclosed >= parent_area {
                continue;
            }
            parent_area = enclosed;
            parent = Some(shape);
        }
        match parent {
            // Wound like a counter but enclosed by nothing: a solid piece.
            None => shapes.push(Shape {
                outer: contour.clone(),
                holes: Vec::new(),
            }),
            Some(shape) => shapes[shape].holes.push(contour.clone()),
        }
    }
    shapes
}

fn extrude_shape(shape: &Shape, depth: f64, welder: &mut Welder, indices: &mut Vec<u32>) {
    let triangles = triangulate(&shape.outer, &shape.holes);
    if triangles.is_empty() {
        return;
    }
    let flat: Vec<P2> = shape
        .outer
        .iter()
        .chain(shape.holes.iter().flatten())
        .copied()
        .collect();
    let bottom: Vec<u32> = flat.iter().map(|p| welder.add(p[0], p[1], 0.0)).collect();
    let top: Vec<u32> = flat.iter().map(|p| welder.add(p[0], p[1], depth)).collect();

    // Directed cap edges in welded index space, in first-seen order.
    let mut order: Vec<(u32, u32)> = Vec::new();
    let mut directed: HashMap<(u32, u32), i64> = HashMap::new();
    let mut capped: Vec<[u32; 3]> = Vec::new();
    for [a, b, c] in triangles {
        let triangle = [bottom[a as usize], bottom[b as usize], bottom[c as usize]];
        if triangle[0] == triangle[1] || triangle[1] == triangle[2] || triangle[0] == triangle[2] {
            continue;
        }
        capped.push(triangle);
        for edge in [
            (triangle[0], triangle[1]),
            (triangle[1], triangle[2]),
            (triangle[2], triangle[0]),
        ] {
            let count = directed.entry(edge).or_insert_with(|| {
                order.push(edge);
                0
            });
            *count += 1;
        }
    }
    let top_of: HashMap<u32, u32> = bottom.iter().copied().zip(top.iter().copied()).collect();
    for &[a, b, c] in &capped {
        // The bottom cap faces -Z.
        indices.extend([a, c, b]);
        push_triangle(indices, top_of[&a], top_of[&b], top_of[&c]);
    }
    // An edge with no opposite is on the boundary; walk it upward.
    for (from, to) in order {
        let count = directed[&(from, to)];
        let opposite = directed.get(&(to, from)).copied().unwrap_or(0);
        for _ in 0..(count - opposite).max(0) {
            push_triangle(indices, from, to, top_of[&to]);
            push_triangle(indices, from, top_of[&to], top_of[&from]);
        }
    }
}

fn push_triangle(indices: &mut Vec<u32>, a: u32, b: u32, c: u32) {
    if a == b || b == c || a == c {
        return;
    }
    indices.extend([a, b, c]);
}

/// `auditEdges`: open and coincident undirected edges.
fn audit(indices: &[u32]) -> (u64, u64) {
    let mut uses: HashMap<(u32, u32), u32> = HashMap::new();
    for t in indices.chunks_exact(3) {
        for (first, second) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            *uses
                .entry(if first < second {
                    (first, second)
                } else {
                    (second, first)
                })
                .or_default() += 1;
        }
    }
    let open = uses.values().filter(|&&count| count == 1).count() as u64;
    let coincident = uses.values().filter(|&&count| count > 2).count() as u64;
    (open, coincident)
}

/// `interiorPoint`: the centroid of the contour's first own triangle.
fn interior_point(contour: &[P2]) -> P2 {
    let triangles = triangulate(contour, &[]);
    let Some(&[a, b, c]) = triangles.first() else {
        return contour[0];
    };
    let (a, b, c) = (
        contour[a as usize],
        contour[b as usize],
        contour[c as usize],
    );
    [(a[0] + b[0] + c[0]) / 3.0, (a[1] + b[1] + c[1]) / 3.0]
}

fn point_in_polygon(point: P2, polygon: &[P2]) -> bool {
    let mut inside = false;
    let mut previous = polygon.len() - 1;
    for index in 0..polygon.len() {
        let (a, b) = (polygon[index], polygon[previous]);
        if (a[1] > point[1]) != (b[1] > point[1]) {
            let x = ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0];
            if point[0] < x {
                inside = !inside;
            }
        }
        previous = index;
    }
    inside
}

const MAX_SURFACE_EDGE_MM: f64 = 2.0;
const MAX_SUBDIVIDED_CAP_VERTICES: usize = 32_768;
const MAX_EDGE_SEGMENTS: usize = 256;
const MITER_LIMIT: f64 = 2.0;
const GRID_CELL_MM: f64 = 4.0;

pub struct ExtrudeOptions<'a> {
    pub depth_mm: f64,
    pub boldness_mm: f64,
    pub per_glyph: bool,
    pub use_surface: bool,
    pub surface_triangles: Option<&'a [[[f64; 3]; 3]]>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExtrudeRefusal {
    NoSurfaceHit,
}

/// Extrude glyph-grouped contours with optional `boldness_mm`, `per_glyph`
/// tangent alignment, and `use_surface` watertight lockstep subdivision.
pub fn extrude_grouped(
    glyph_contours: &[Vec<Vec<P2>>],
    options: &ExtrudeOptions<'_>,
) -> Result<Extruded, ExtrudeRefusal> {
    if options.boldness_mm == 0.0 && !options.per_glyph && !options.use_surface {
        let all: Vec<Vec<P2>> = glyph_contours
            .iter()
            .flat_map(|glyph| glyph.iter().cloned())
            .collect();
        return Ok(extrude(&all, options.depth_mm));
    }

    if !options.per_glyph && !options.use_surface {
        let all: Vec<Vec<P2>> = glyph_contours
            .iter()
            .flat_map(|glyph| glyph.iter().cloned())
            .collect();
        let shapes = offset_shapes(group(&all), options.boldness_mm);
        let mut positions = Vec::new();
        let mut indices = Vec::new();
        for shape in &shapes {
            let (pts, tris) = cap_mesh_2d(&shape.outer, &shape.holes, None);
            if tris.is_empty() {
                continue;
            }
            let back: Vec<[f64; 3]> = pts.iter().map(|&[x, y]| [x, y, 0.0]).collect();
            let front: Vec<[f64; 3]> = pts.iter().map(|&[x, y]| [x, y, options.depth_mm]).collect();
            emit_displaced_shape(&back, &front, &tris, &mut positions, &mut indices);
        }
        let (open_edges, coincident_edges) = audit(&indices);
        return Ok(Extruded {
            positions,
            indices,
            open_edges,
            coincident_edges,
        });
    }

    let surface_tris = options.surface_triangles.unwrap_or(&[]);
    if surface_tris.is_empty() {
        return Err(ExtrudeRefusal::NoSurfaceHit);
    }
    let world_grid = SurfaceGrid::new(surface_tris);

    if !options.per_glyph {
        let all: Vec<Vec<P2>> = glyph_contours
            .iter()
            .flat_map(|glyph| glyph.iter().cloned())
            .collect();
        let shapes = offset_shapes(group(&all), options.boldness_mm);
        let mut caps = Vec::with_capacity(shapes.len());
        let mut hits: Vec<([f64; 2], f64)> = Vec::new();
        for shape in &shapes {
            let (pts, tris) = cap_mesh_2d(&shape.outer, &shape.holes, Some(MAX_SURFACE_EDGE_MM));
            if tris.is_empty() {
                continue;
            }
            let mut z_samples = Vec::with_capacity(pts.len());
            for &[x, y] in &pts {
                if let Some((z, _)) = world_grid.raycast_z(surface_tris, x, y) {
                    hits.push(([x, y], z));
                    z_samples.push(Some(z));
                } else {
                    z_samples.push(None);
                }
            }
            caps.push((pts, tris, z_samples));
        }
        if hits.is_empty() {
            return Err(ExtrudeRefusal::NoSurfaceHit);
        }
        let half = options.depth_mm * 0.5;
        let mut positions = Vec::new();
        let mut indices = Vec::new();
        for (pts, tris, z_samples) in caps {
            let mut back = Vec::with_capacity(pts.len());
            let mut front = Vec::with_capacity(pts.len());
            for (idx, &[x, y]) in pts.iter().enumerate() {
                let sz = z_samples[idx].unwrap_or_else(|| nearest_hit_z(&hits, x, y));
                back.push([x, y, sz - half]);
                front.push([x, y, sz + half]);
            }
            emit_displaced_shape(&back, &front, &tris, &mut positions, &mut indices);
        }
        let (open_edges, coincident_edges) = audit(&indices);
        return Ok(Extruded {
            positions,
            indices,
            open_edges,
            coincident_edges,
        });
    }

    // `per_glyph`: subdivide each glyph independently, raycast its frame,
    // clamp missed glyphs/vertices to the nearest valid surface hit, and tilt.
    struct PreparedGlyph {
        center: P2,
        radius: f64,
        center_hit: Option<(f64, [f64; 3])>,
        caps: Vec<(Vec<P2>, Vec<[u32; 3]>)>,
    }

    let mut prepared_glyphs = Vec::with_capacity(glyph_contours.len());
    let mut global_hits: Vec<([f64; 2], f64, [f64; 3])> = Vec::new();

    for glyph in glyph_contours {
        let shapes = offset_shapes(group(glyph), options.boldness_mm);
        if shapes.is_empty() {
            continue;
        }
        let mut caps = Vec::with_capacity(shapes.len());
        let mut min_x = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for shape in &shapes {
            let (pts, tris) = cap_mesh_2d(&shape.outer, &shape.holes, Some(MAX_SURFACE_EDGE_MM));
            if tris.is_empty() {
                continue;
            }
            for &[x, y] in &pts {
                min_x = js_math::min(min_x, x);
                max_x = js_math::max(max_x, x);
                min_y = js_math::min(min_y, y);
                max_y = js_math::max(max_y, y);
                if let Some((z, n)) = world_grid.raycast_z(surface_tris, x, y) {
                    global_hits.push(([x, y], z, n));
                }
            }
            caps.push((pts, tris));
        }
        if caps.is_empty() {
            continue;
        }
        let cx = (min_x + max_x) * 0.5;
        let cy = (min_y + max_y) * 0.5;
        let radius = js_math::hypot(&[max_x - cx, max_y - cy]) + 1.0;
        let center_hit = world_grid.raycast_z(surface_tris, cx, cy);
        if let Some((z, n)) = center_hit {
            global_hits.push(([cx, cy], z, n));
        }
        prepared_glyphs.push(PreparedGlyph {
            center: [cx, cy],
            radius,
            center_hit,
            caps,
        });
    }

    if prepared_glyphs.is_empty() {
        return Ok(Extruded {
            positions: Vec::new(),
            indices: Vec::new(),
            open_edges: 0,
            coincident_edges: 0,
        });
    }
    if global_hits.is_empty() {
        return Err(ExtrudeRefusal::NoSurfaceHit);
    }

    let half = options.depth_mm * 0.5;
    let mut positions = Vec::new();
    let mut indices = Vec::new();

    for glyph in prepared_glyphs {
        let [cx, cy] = glyph.center;
        let (glyph_z, glyph_normal) = glyph
            .center_hit
            .unwrap_or_else(|| nearest_hit_zn(&global_hits, cx, cy));
        let normal = normalize_upward_normal(glyph_normal);
        let q_align = quaternion_between([0.0, 0.0, 1.0], normal);
        let q_inv = [-q_align[0], -q_align[1], -q_align[2], q_align[3]];

        if !options.use_surface {
            for (pts, tris) in glyph.caps {
                let mut back = Vec::with_capacity(pts.len());
                let mut front = Vec::with_capacity(pts.len());
                for &[px, py] in &pts {
                    let rot = rotate_vector([px - cx, py - cy, 0.0], q_align);
                    let base = [cx + rot[0], cy + rot[1], glyph_z + rot[2]];
                    back.push([
                        base[0] - half * normal[0],
                        base[1] - half * normal[1],
                        base[2] - half * normal[2],
                    ]);
                    front.push([
                        base[0] + half * normal[0],
                        base[1] + half * normal[1],
                        base[2] + half * normal[2],
                    ]);
                }
                emit_displaced_shape(&back, &front, &tris, &mut positions, &mut indices);
            }
            continue;
        }

        // Combined `per_glyph` + `use_surface`: raycast along `-normal` in the
        // glyph's aligned frame so tangential tilt and local surface curvature
        // compose without double-tilting.
        let origin = [cx, cy, glyph_z];
        let local_radius = glyph.radius + MAX_SURFACE_EDGE_MM * 2.0;
        let mut local_tris = Vec::new();
        for &tri in surface_tris {
            let ta = tri[0];
            let tb = tri[1];
            let tc = tri[2];
            let tri_cx = (ta[0] + tb[0] + tc[0]) / 3.0 - origin[0];
            let tri_cy = (ta[1] + tb[1] + tc[1]) / 3.0 - origin[1];
            let tri_cz = (ta[2] + tb[2] + tc[2]) / 3.0 - origin[2];
            let tri_r = js_math::max(
                js_math::hypot(&[ta[0] - tb[0], ta[1] - tb[1], ta[2] - tb[2]]),
                js_math::max(
                    js_math::hypot(&[tb[0] - tc[0], tb[1] - tc[1], tb[2] - tc[2]]),
                    js_math::hypot(&[tc[0] - ta[0], tc[1] - ta[1], tc[2] - ta[2]]),
                ),
            );
            let along = tri_cx * normal[0] + tri_cy * normal[1] + tri_cz * normal[2];
            let px = tri_cx - along * normal[0];
            let py = tri_cy - along * normal[1];
            let pz = tri_cz - along * normal[2];
            if js_math::hypot(&[px, py, pz]) > local_radius + tri_r {
                continue;
            }
            let la = rotate_vector(
                [ta[0] - origin[0], ta[1] - origin[1], ta[2] - origin[2]],
                q_inv,
            );
            let lb = rotate_vector(
                [tb[0] - origin[0], tb[1] - origin[1], tb[2] - origin[2]],
                q_inv,
            );
            let lc = rotate_vector(
                [tc[0] - origin[0], tc[1] - origin[1], tc[2] - origin[2]],
                q_inv,
            );
            local_tris.push([la, lb, lc]);
        }

        let local_grid = SurfaceGrid::new(&local_tris);
        let mut local_hits: Vec<([f64; 2], f64)> = Vec::new();
        let mut per_cap_dz = Vec::with_capacity(glyph.caps.len());
        for (pts, _) in &glyph.caps {
            let mut dzs = Vec::with_capacity(pts.len());
            for &[px, py] in pts {
                let lx = px - cx;
                let ly = py - cy;
                if let Some((dz, _)) = local_grid.raycast_z(&local_tris, lx, ly) {
                    local_hits.push(([lx, ly], dz));
                    dzs.push(Some(dz));
                } else {
                    dzs.push(None);
                }
            }
            per_cap_dz.push(dzs);
        }

        for ((pts, tris), dzs) in glyph.caps.into_iter().zip(per_cap_dz.into_iter()) {
            let mut back = Vec::with_capacity(pts.len());
            let mut front = Vec::with_capacity(pts.len());
            for (idx, &[px, py]) in pts.iter().enumerate() {
                let lx = px - cx;
                let ly = py - cy;
                let dz = dzs[idx].unwrap_or_else(|| {
                    if !local_hits.is_empty() {
                        nearest_hit_z(&local_hits, lx, ly)
                    } else {
                        let rot = rotate_vector([lx, ly, 0.0], q_align);
                        let (hz, _) = nearest_hit_zn(&global_hits, cx + rot[0], cy + rot[1]);
                        hz - glyph_z
                    }
                });
                let b_rot = rotate_vector([lx, ly, dz - half], q_align);
                let f_rot = rotate_vector([lx, ly, dz + half], q_align);
                back.push([
                    origin[0] + b_rot[0],
                    origin[1] + b_rot[1],
                    origin[2] + b_rot[2],
                ]);
                front.push([
                    origin[0] + f_rot[0],
                    origin[1] + f_rot[1],
                    origin[2] + f_rot[2],
                ]);
            }
            emit_displaced_shape(&back, &front, &tris, &mut positions, &mut indices);
        }
    }

    let (open_edges, coincident_edges) = audit(&indices);
    Ok(Extruded {
        positions,
        indices,
        open_edges,
        coincident_edges,
    })
}

fn offset_shapes(shapes: Vec<Shape>, boldness_mm: f64) -> Vec<Shape> {
    if boldness_mm == 0.0 {
        return shapes;
    }
    let mut result = Vec::with_capacity(shapes.len());
    for shape in shapes {
        let Some(outer) = offset_contour(&shape.outer, boldness_mm) else {
            continue;
        };
        // Positive boldness widens strokes by shrinking holes inward.
        let holes = shape
            .holes
            .iter()
            .filter_map(|hole| offset_contour(hole, -boldness_mm))
            .collect();
        result.push(Shape { outer, holes });
    }
    result
}

fn offset_contour(contour: &[P2], signed_offset: f64) -> Option<Vec<P2>> {
    let clean = simplify_contour(contour);
    if clean.len() < 3 {
        return None;
    }
    let area = signed_area(&clean);
    let orient = js_math::sign(area);
    if orient == 0.0 || area.abs() <= 1e-12 {
        return None;
    }
    let mut ring = Vec::with_capacity(clean.len());
    for p in clean {
        if ring
            .last()
            .is_some_and(|prev: &P2| js_math::hypot(&[p[0] - prev[0], p[1] - prev[1]]) <= 1e-9)
        {
            continue;
        }
        ring.push(p);
    }
    while ring.len() >= 2
        && js_math::hypot(&[
            ring[0][0] - ring[ring.len() - 1][0],
            ring[0][1] - ring[ring.len() - 1][1],
        ]) <= 1e-9
    {
        ring.pop();
    }
    let n = ring.len();
    if n < 3 {
        return None;
    }

    let mut tangents = Vec::with_capacity(n);
    let mut normals = Vec::with_capacity(n);
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        let dx = b[0] - a[0];
        let dy = b[1] - a[1];
        let len = js_math::hypot(&[dx, dy]);
        if len <= 1e-12 {
            return None;
        }
        let tx = dx / len;
        let ty = dy / len;
        tangents.push([tx, ty]);
        normals.push([orient * ty, -orient * tx]);
    }

    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let prev = (i + n - 1) % n;
        let t1 = tangents[prev];
        let t2 = tangents[i];
        let n1 = normals[prev];
        let n2 = normals[i];
        let p = ring[i];

        let bx = n1[0] + n2[0];
        let by = n1[1] + n2[1];
        let blen = js_math::hypot(&[bx, by]);
        if blen <= 1e-9 {
            out.push([p[0] + n1[0] * signed_offset, p[1] + n1[1] * signed_offset]);
            out.push([p[0] + n2[0] * signed_offset, p[1] + n2[1] * signed_offset]);
            continue;
        }
        let ux = bx / blen;
        let uy = by / blen;
        let denom = n1[0] * ux + n1[1] * uy;
        let miter_scale = if denom > 1e-6 {
            1.0 / denom
        } else {
            f64::INFINITY
        };
        let turn = t1[0] * t2[1] - t1[1] * t2[0];
        let is_diverging = turn * orient * signed_offset > 0.0;
        if is_diverging && miter_scale > MITER_LIMIT {
            out.push([p[0] + n1[0] * signed_offset, p[1] + n1[1] * signed_offset]);
            out.push([p[0] + n2[0] * signed_offset, p[1] + n2[1] * signed_offset]);
        } else {
            let clamped = js_math::min(miter_scale, MITER_LIMIT);
            out.push([
                p[0] + ux * (signed_offset * clamped),
                p[1] + uy * (signed_offset * clamped),
            ]);
        }
    }

    let simplified = simplify_contour(&out);
    if simplified.len() < 3 {
        return None;
    }
    let out_area = signed_area(&simplified);
    if js_math::sign(out_area) != orient || out_area.abs() <= 1e-9 {
        return None;
    }
    Some(simplified)
}

#[derive(Default)]
struct Welder2 {
    points: Vec<P2>,
    by_key: HashMap<[u64; 2], u32>,
}
impl Welder2 {
    fn key(x: f64, y: f64) -> [u64; 2] {
        let part = |value: f64| {
            let rounded = js_math::round(value * 1e6);
            if rounded == 0.0 {
                0
            } else if rounded.is_nan() {
                f64::NAN.to_bits()
            } else {
                rounded.to_bits()
            }
        };
        [part(x), part(y)]
    }
    fn add(&mut self, p: P2) -> u32 {
        let key = Self::key(p[0], p[1]);
        if let Some(&existing) = self.by_key.get(&key) {
            return existing;
        }
        let index = self.points.len() as u32;
        self.points.push(p);
        self.by_key.insert(key, index);
        index
    }
}

fn subdivide_ring(ring: &[P2], max_edge_mm: f64) -> Vec<P2> {
    let mut out = Vec::with_capacity(ring.len());
    for i in 0..ring.len() {
        let a = ring[i];
        let b = ring[(i + 1) % ring.len()];
        let dx = b[0] - a[0];
        let dy = b[1] - a[1];
        let len = js_math::hypot(&[dx, dy]);
        let steps = ((len / max_edge_mm).ceil().max(1.0) as usize).min(MAX_EDGE_SEGMENTS);
        for s in 0..steps {
            if s == 0 {
                out.push(a);
            } else {
                let t = s as f64 / steps as f64;
                out.push([a[0] + dx * t, a[1] + dy * t]);
            }
        }
    }
    out
}

fn cap_mesh_2d(
    outer: &[P2],
    holes: &[Vec<P2>],
    max_edge_mm: Option<f64>,
) -> (Vec<P2>, Vec<[u32; 3]>) {
    let (sub_outer, sub_holes): (Vec<P2>, Vec<Vec<P2>>) = match max_edge_mm {
        Some(limit) => (
            subdivide_ring(outer, limit),
            holes.iter().map(|h| subdivide_ring(h, limit)).collect(),
        ),
        None => (outer.to_vec(), holes.to_vec()),
    };
    let raw_tris = triangulate(&sub_outer, &sub_holes);
    if raw_tris.is_empty() {
        return (Vec::new(), Vec::new());
    }
    let mut welder = Welder2::default();
    let flat_map: Vec<u32> = sub_outer
        .iter()
        .chain(sub_holes.iter().flatten())
        .map(|&p| welder.add(p))
        .collect();
    let mut tris = Vec::with_capacity(raw_tris.len());
    for [a, b, c] in raw_tris {
        let ta = flat_map[a as usize];
        let tb = flat_map[b as usize];
        let tc = flat_map[c as usize];
        if ta == tb || tb == tc || ta == tc {
            continue;
        }
        tris.push([ta, tb, tc]);
    }
    if let Some(limit) = max_edge_mm
        && !tris.is_empty()
    {
        bisect_2d_mesh(&mut welder.points, &mut tris, limit);
    }
    (welder.points, tris)
}

fn edge_key(u: u32, v: u32) -> (u32, u32) {
    if u < v { (u, v) } else { (v, u) }
}

fn bisect_2d_mesh(pts: &mut Vec<P2>, tris: &mut Vec<[u32; 3]>, max_edge_mm: f64) {
    for _ in 0..8 {
        let mut midpoints: HashMap<(u32, u32), u32> = HashMap::new();
        for &[a, b, c] in tris.iter() {
            for (u, v) in [(a, b), (b, c), (c, a)] {
                if pts.len() >= MAX_SUBDIVIDED_CAP_VERTICES {
                    break;
                }
                let key = edge_key(u, v);
                if midpoints.contains_key(&key) {
                    continue;
                }
                let pu = pts[u as usize];
                let pv = pts[v as usize];
                if js_math::hypot(&[pv[0] - pu[0], pv[1] - pu[1]]) > max_edge_mm {
                    let mid = pts.len() as u32;
                    pts.push([(pu[0] + pv[0]) * 0.5, (pu[1] + pv[1]) * 0.5]);
                    midpoints.insert(key, mid);
                }
            }
        }
        if midpoints.is_empty() {
            break;
        }
        let mut next = Vec::with_capacity(tris.len() * 2);
        for &[a, b, c] in tris.iter() {
            let mab = midpoints.get(&edge_key(a, b)).copied();
            let mbc = midpoints.get(&edge_key(b, c)).copied();
            let mca = midpoints.get(&edge_key(c, a)).copied();
            match (mab, mbc, mca) {
                (None, None, None) => next.push([a, b, c]),
                (Some(m), None, None) => {
                    next.push([a, m, c]);
                    next.push([m, b, c]);
                }
                (None, Some(m), None) => {
                    next.push([b, m, a]);
                    next.push([m, c, a]);
                }
                (None, None, Some(m)) => {
                    next.push([c, m, b]);
                    next.push([m, a, b]);
                }
                (Some(m_ab), None, Some(m_ca)) => {
                    next.push([a, m_ab, m_ca]);
                    next.push([m_ab, b, c]);
                    next.push([m_ab, c, m_ca]);
                }
                (Some(m_ab), Some(m_bc), None) => {
                    next.push([b, m_bc, m_ab]);
                    next.push([m_bc, c, a]);
                    next.push([m_bc, a, m_ab]);
                }
                (None, Some(m_bc), Some(m_ca)) => {
                    next.push([c, m_ca, m_bc]);
                    next.push([m_ca, a, b]);
                    next.push([m_ca, b, m_bc]);
                }
                (Some(m_ab), Some(m_bc), Some(m_ca)) => {
                    next.push([a, m_ab, m_ca]);
                    next.push([m_ab, b, m_bc]);
                    next.push([m_bc, c, m_ca]);
                    next.push([m_ab, m_bc, m_ca]);
                }
            }
        }
        *tris = next;
    }
}

fn emit_displaced_shape(
    back: &[[f64; 3]],
    front: &[[f64; 3]],
    cap_tris: &[[u32; 3]],
    positions: &mut Vec<f64>,
    indices: &mut Vec<u32>,
) {
    let n = back.len();
    let base_back = (positions.len() / 3) as u32;
    for p in back {
        positions.extend_from_slice(p);
    }
    let base_front = (positions.len() / 3) as u32;
    for p in front {
        positions.extend_from_slice(p);
    }
    debug_assert_eq!(front.len(), n);

    let mut order: Vec<(u32, u32)> = Vec::new();
    let mut directed: HashMap<(u32, u32), i64> = HashMap::new();
    for &[a, b, c] in cap_tris {
        if a == b || b == c || a == c {
            continue;
        }
        indices.extend([base_back + a, base_back + c, base_back + b]);
        indices.extend([base_front + a, base_front + b, base_front + c]);
        for edge in [(a, b), (b, c), (c, a)] {
            let count = directed.entry(edge).or_insert_with(|| {
                order.push(edge);
                0
            });
            *count += 1;
        }
    }
    for (u, v) in order {
        let count = directed[&(u, v)];
        let opposite = directed.get(&(v, u)).copied().unwrap_or(0);
        for _ in 0..(count - opposite).max(0) {
            push_triangle(indices, base_back + u, base_back + v, base_front + v);
            push_triangle(indices, base_back + u, base_front + v, base_front + u);
        }
    }
}

struct SurfaceGrid {
    cells: HashMap<(i64, i64), Vec<usize>>,
    large_tris: Vec<usize>,
}

impl SurfaceGrid {
    fn new(tris: &[[[f64; 3]; 3]]) -> Self {
        let mut cells: HashMap<(i64, i64), Vec<usize>> = HashMap::new();
        let mut large_tris = Vec::new();
        for (ti, [a, b, c]) in tris.iter().enumerate() {
            let det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
            if !det.is_finite() || det.abs() <= 1e-12 {
                continue;
            }
            let min_x = js_math::min(a[0], js_math::min(b[0], c[0]));
            let max_x = js_math::max(a[0], js_math::max(b[0], c[0]));
            let min_y = js_math::min(a[1], js_math::min(b[1], c[1]));
            let max_y = js_math::max(a[1], js_math::max(b[1], c[1]));
            let ix0 = (min_x / GRID_CELL_MM).floor() as i64;
            let ix1 = (max_x / GRID_CELL_MM).floor() as i64;
            let iy0 = (min_y / GRID_CELL_MM).floor() as i64;
            let iy1 = (max_y / GRID_CELL_MM).floor() as i64;
            if (ix1 - ix0) > 64 || (iy1 - iy0) > 64 {
                large_tris.push(ti);
                continue;
            }
            for ix in ix0..=ix1 {
                for iy in iy0..=iy1 {
                    cells.entry((ix, iy)).or_default().push(ti);
                }
            }
        }
        Self { cells, large_tris }
    }

    fn raycast_z(&self, tris: &[[[f64; 3]; 3]], x: f64, y: f64) -> Option<(f64, [f64; 3])> {
        let ix = (x / GRID_CELL_MM).floor() as i64;
        let iy = (y / GRID_CELL_MM).floor() as i64;
        let mut best: Option<(f64, [f64; 3])> = None;
        let cell = self
            .cells
            .get(&(ix, iy))
            .map(|v| v.as_slice())
            .unwrap_or(&[]);
        for &ti in cell.iter().chain(self.large_tris.iter()) {
            let [a, b, c] = tris[ti];
            let v0x = b[0] - a[0];
            let v0y = b[1] - a[1];
            let v1x = c[0] - a[0];
            let v1y = c[1] - a[1];
            let px = x - a[0];
            let py = y - a[1];
            let det = v0x * v1y - v1x * v0y;
            if det.abs() <= 1e-12 {
                continue;
            }
            let inv = 1.0 / det;
            let v = (px * v1y - v1x * py) * inv;
            let w = (v0x * py - px * v0y) * inv;
            let u = 1.0 - v - w;
            if u < -1e-7 || v < -1e-7 || w < -1e-7 {
                continue;
            }
            let z = u * a[2] + v * b[2] + w * c[2];
            if !z.is_finite() {
                continue;
            }
            if best.is_some_and(|(best_z, _)| z <= best_z) {
                continue;
            }
            let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
            let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
            let cross = [
                ab[1] * ac[2] - ab[2] * ac[1],
                ab[2] * ac[0] - ab[0] * ac[2],
                ab[0] * ac[1] - ab[1] * ac[0],
            ];
            let nlen = js_math::hypot(&cross);
            let n = if nlen > 1e-12 && nlen.is_finite() {
                [cross[0] / nlen, cross[1] / nlen, cross[2] / nlen]
            } else {
                [0.0, 0.0, 1.0]
            };
            best = Some((z, n));
        }
        best
    }
}

fn normalize_upward_normal(n: [f64; 3]) -> [f64; 3] {
    let len = js_math::hypot(&n);
    if !len.is_finite() || len <= 1e-12 {
        return [0.0, 0.0, 1.0];
    }
    let unit = [n[0] / len, n[1] / len, n[2] / len];
    if unit[2] < 0.0 {
        [-unit[0], -unit[1], -unit[2]]
    } else {
        unit
    }
}

fn nearest_hit_z(hits: &[([f64; 2], f64)], x: f64, y: f64) -> f64 {
    let mut best_d2 = f64::INFINITY;
    let mut best_z = hits[0].1;
    for &(xy, z) in hits {
        let dx = x - xy[0];
        let dy = y - xy[1];
        let d2 = dx * dx + dy * dy;
        if d2 < best_d2 {
            best_d2 = d2;
            best_z = z;
        }
    }
    best_z
}

fn nearest_hit_zn(hits: &[([f64; 2], f64, [f64; 3])], x: f64, y: f64) -> (f64, [f64; 3]) {
    let mut best_d2 = f64::INFINITY;
    let mut best = (hits[0].1, hits[0].2);
    for &(xy, z, n) in hits {
        let dx = x - xy[0];
        let dy = y - xy[1];
        let d2 = dx * dx + dy * dy;
        if d2 < best_d2 {
            best_d2 = d2;
            best = (z, n);
        }
    }
    best
}
