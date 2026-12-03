/**
 * Extruding closed 2D contours into a printable solid (P5.3.3, P5.3.4).
 *
 * Shared by text embossing and SVG parts: both arrive as a set of closed
 * contours in millimetres and need the same thing done to them — work out
 * which contours are holes, subtract those, and raise the result into a
 * watertight prism. Keeping one implementation means the SVG path inherits
 * every correctness property the font sweep proved, rather than growing a
 * second, less-tested extruder beside it.
 */

import type { Quaternion, Vec3 } from '../domain/model';
import { type Contour, signedArea, simplifyContour, triangulatePolygon } from './polygonTriangulation';
import { quaternionBetween, rotateVector } from './transformOperations';

export interface ExtrudedMesh {
  readonly positions: readonly number[];
  readonly indices: readonly number[];
  readonly triangleCount: number;
  /**
   * Edges belonging to exactly one triangle: an actual hole in the surface.
   *
   * A contour that touches itself in a way no ear clipper can resolve comes
   * out open, and a slicer will either repair it silently or print something
   * wrong. Reporting the count lets the caller say so instead.
   */
  readonly openEdgeCount: number;
  /**
   * Edges shared by more than two triangles.
   *
   * Distinct from an open edge and much less serious: two shapes whose
   * outlines touch exactly meet along a coincident face. The solid is still
   * closed, so this is reported apart from `openEdgeCount`.
   */
  readonly coincidentEdgeCount: number;
}

/**
 * Extrude closed contours from 0 to `depthMm` along +Z.
 *
 * Contours are classified by winding direction, which is the rule both fonts
 * and SVG's non-zero fill use: a contour wound against the dominant direction
 * is a hole in the shape enclosing it, and one wound with it is another solid
 * piece. Nesting alone misreads shapes whose parts merely touch.
 */
export function extrudeContours(contours: readonly Contour[], depthMm: number): ExtrudedMesh {
  const welder = new VertexWelder();
  const indices: number[] = [];
  for (const shape of groupContoursIntoShapes(contours)) {
    extrudeShape(shape, depthMm, welder, indices);
  }
  return Object.freeze({
    positions: Object.freeze(welder.positions),
    indices: Object.freeze(indices),
    triangleCount: indices.length / 3,
    ...auditEdges(indices),
  });
}

/** Axis-aligned bounds of an extruded mesh, in millimetres. */
export function extrudedBounds(mesh: { positions: readonly number[] }): { readonly min: Vec3; readonly max: Vec3 } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < mesh.positions.length; index += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = mesh.positions[index + axis];
      if (value < min[axis]) min[axis] = value;
      if (value > max[axis]) max[axis] = value;
    }
  }
  return { min: Object.freeze(min) as Vec3, max: Object.freeze(max) as Vec3 };
}

export { groupContoursIntoShapes as __groupContoursIntoShapes };

/** One filled outline with the counters that must stay open inside it. */
interface GlyphShape {
  readonly outer: Contour;
  readonly holes: Contour[];
}

/**
 * Sort a line's contours into filled shapes and their counters.
 *
 * TrueType fills by winding direction, not by nesting: an outline and its
 * counters run opposite ways. Classifying by nesting alone misreads glyphs
 * whose parts merely touch — the cedilla of ç, the bars of # — turning a
 * second solid piece into a hole and leaving the mesh open where it was cut.
 * So direction decides what is filled, and nesting only decides which shape a
 * counter belongs to.
 */
function groupContoursIntoShapes(contours: readonly Contour[]): GlyphShape[] {
  const cleaned = contours.map(simplifyContour).filter((contour) => contour.length >= 3);
  if (cleaned.length === 0) return [];
  const areas = cleaned.map(signedArea);

  // The largest contour is an outline by definition; its direction is "filled".
  let dominant = 0;
  let largest = 0;
  for (const area of areas) {
    if (Math.abs(area) <= largest) continue;
    largest = Math.abs(area);
    dominant = Math.sign(area);
  }

  const shapes: GlyphShape[] = [];
  const shapeIndexByContour = new Map<number, number>();
  for (const [index, contour] of cleaned.entries()) {
    if (Math.sign(areas[index]) !== dominant) continue;
    shapeIndexByContour.set(index, shapes.length);
    shapes.push({ outer: contour, holes: [] });
  }

  for (const [index, contour] of cleaned.entries()) {
    if (Math.sign(areas[index]) === dominant) continue;
    // Smallest enclosing outline wins, so a counter inside a counter's parent
    // attaches to the nearest one.
    let parent = -1;
    let parentArea = Infinity;
    const probe = interiorPoint(contour);
    for (const candidate of shapeIndexByContour.keys()) {
      if (!pointInPolygon(probe, cleaned[candidate])) continue;
      const enclosed = Math.abs(areas[candidate]);
      if (enclosed >= parentArea) continue;
      parentArea = enclosed;
      parent = candidate;
    }
    if (parent === -1) {
      // Wound like a counter but enclosed by nothing: the font is inconsistent,
      // so treat it as a solid piece rather than discarding it.
      shapes.push({ outer: contour, holes: [] });
      continue;
    }
    shapes[shapeIndexByContour.get(parent)!].holes.push(contour);
  }
  return shapes;
}

/**
 * Extrude one shape into a closed prism.
 *
 * The walls follow the *cap's own boundary*, not the contours that were fed
 * in. The triangulator is entitled to drop a collinear or coincident vertex,
 * and a wall built from the original outline would then run along edges the
 * cap no longer has, leaving the solid open. Deriving one from the other makes
 * the mesh watertight by construction.
 */
function extrudeShape(shape: GlyphShape, depth: number, welder: VertexWelder, indices: number[]): void {
  const triangles = triangulatePolygon(shape.outer, shape.holes);
  if (triangles.length === 0) return;
  // The triangulator indexes a flat list of the outer contour then each hole.
  const flat = [...shape.outer, ...shape.holes.flat()];
  const bottom = flat.map(([x, y]) => welder.add(x, y, 0));
  const top = flat.map(([x, y]) => welder.add(x, y, depth));

  // Count directed cap edges in welded index space, so coincident vertices
  // cancel out before the boundary is read off.
  const directed = new Map<string, number>();
  const capped: [number, number, number][] = [];
  for (const [a, b, c] of triangles) {
    const triangle: [number, number, number] = [bottom[a], bottom[b], bottom[c]];
    if (triangle[0] === triangle[1] || triangle[1] === triangle[2] || triangle[0] === triangle[2]) continue;
    capped.push(triangle);
    for (const [from, to] of [
      [triangle[0], triangle[1]],
      [triangle[1], triangle[2]],
      [triangle[2], triangle[0]],
    ]) {
      const key = `${from}_${to}`;
      directed.set(key, (directed.get(key) ?? 0) + 1);
    }
  }

  // The bottom cap faces -Z, so its winding is reversed relative to the top.
  const topOf = new Map<number, number>();
  for (const [index, welded] of bottom.entries()) topOf.set(welded, top[index]);
  for (const [a, b, c] of capped) {
    indices.push(a, c, b);
    pushTriangle(indices, topOf.get(a)!, topOf.get(b)!, topOf.get(c)!);
  }

  // An edge with no opposite is on the boundary; walk it upward.
  for (const [key, count] of directed) {
    const [fromText, toText] = key.split('_');
    const from = Number(fromText);
    const to = Number(toText);
    const opposite = directed.get(`${to}_${from}`) ?? 0;
    for (let repeat = 0; repeat < count - opposite; repeat += 1) {
      // Interior lies to the left of a cap edge, so the wall's outward face is
      // to its right — which is the winding below.
      pushTriangle(indices, from, to, topOf.get(to)!);
      pushTriangle(indices, from, topOf.get(to)!, topOf.get(from)!);
    }
  }
}

/** Separate a hole in the surface from two solids that merely meet on a face. */
function auditEdges(indices: readonly number[]): { openEdgeCount: number; coincidentEdgeCount: number } {
  const uses = new Map<string, number>();
  for (let index = 0; index < indices.length; index += 3) {
    for (const [first, second] of [
      [indices[index], indices[index + 1]],
      [indices[index + 1], indices[index + 2]],
      [indices[index + 2], indices[index]],
    ]) {
      const key = first < second ? `${first}_${second}` : `${second}_${first}`;
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
  }
  let openEdgeCount = 0;
  let coincidentEdgeCount = 0;
  for (const count of uses.values()) {
    if (count === 1) openEdgeCount += 1;
    else if (count > 2) coincidentEdgeCount += 1;
  }
  return { openEdgeCount, coincidentEdgeCount };
}

/** Drop triangles that collapsed onto a single welded vertex. */
function pushTriangle(indices: number[], a: number, b: number, c: number): void {
  if (a === b || b === c || a === c) return;
  indices.push(a, b, c);
}

/**
 * Merges coincident vertices. Capping and walling both revisit the same
 * corners, and a slicer needs those to be one vertex: an unwelded prism has
 * doubled boundary edges and is not a closed solid.
 */
class VertexWelder {
  readonly positions: number[] = [];
  private readonly byKey = new Map<string, number>();

  add(x: number, y: number, z: number): number {
    // 1e-6 mm is far below any printable feature and far above float noise.
    const key = `${Math.round(x * 1e6)},${Math.round(y * 1e6)},${Math.round(z * 1e6)}`;
    const existing = this.byKey.get(key);
    if (existing !== undefined) return existing;
    const index = this.positions.length / 3;
    this.positions.push(x, y, z);
    this.byKey.set(key, index);
    return index;
  }
}

/**
 * A point strictly inside the contour, taken from the centroid of one of its
 * own triangles.
 *
 * A raw vertex will not do: a counter's corner often sits exactly on the
 * outline's own coordinate grid — the centre of a # is the standard case — and
 * a crossing test evaluated on the boundary answers arbitrarily, which strands
 * the counter outside its parent and fills it back in.
 */
function interiorPoint(contour: Contour): readonly [number, number] {
  const triangles = triangulatePolygon(contour);
  if (triangles.length === 0) return contour[0];
  const [a, b, c] = triangles[0];
  return [(contour[a][0] + contour[b][0] + contour[c][0]) / 3, (contour[a][1] + contour[b][1] + contour[c][1]) / 3];
}

function pointInPolygon(point: readonly [number, number], polygon: Contour): boolean {
  let inside = false;
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const a = polygon[index];
    const b = polygon[previous];
    if (a[1] > point[1] !== b[1] > point[1]) {
      const x = ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0];
      if (point[0] < x) inside = !inside;
    }
  }
  return inside;
}

const MAX_SURFACE_EDGE_MM = 2.0;
const MAX_SUBDIVIDED_CAP_VERTICES = 32_768;
const MAX_EDGE_SEGMENTS = 256;
const MITER_LIMIT = 2.0;
const GRID_CELL_MM = 4.0;

export type SurfaceTriangle = readonly [Vec3, Vec3, Vec3];

export interface ExtrudeGroupedOptions {
  readonly depthMm: number;
  readonly boldnessMm: number;
  readonly useSurface: boolean;
  readonly perGlyph: boolean;
  readonly surfaceTriangles?: readonly SurfaceTriangle[];
}

/**
 * Extrude glyph-grouped contours with optional `boldnessMm`, `perGlyph`
 * tangent frame alignment, and `useSurface` watertight lockstep subdivision.
 */
export function extrudeGroupedContours(
  glyphContours: readonly (readonly Contour[])[],
  options: ExtrudeGroupedOptions,
): ExtrudedMesh {
  if (options.boldnessMm === 0 && !options.perGlyph && !options.useSurface) {
    const all: Contour[] = [];
    for (const glyph of glyphContours) {
      for (const contour of glyph) all.push(contour);
    }
    return extrudeContours(all, options.depthMm);
  }

  if (!options.perGlyph && !options.useSurface) {
    const all: Contour[] = [];
    for (const glyph of glyphContours) {
      for (const contour of glyph) all.push(contour);
    }
    const shapes = offsetShapes(groupContoursIntoShapes(all), options.boldnessMm);
    const positions: number[] = [];
    const indices: number[] = [];
    for (const shape of shapes) {
      const { points, tris } = capMesh2d(shape.outer, shape.holes, undefined);
      if (tris.length === 0) continue;
      const back: [number, number, number][] = points.map(([x, y]) => [x, y, 0]);
      const front: [number, number, number][] = points.map(([x, y]) => [x, y, options.depthMm]);
      emitDisplacedShape(back, front, tris, positions, indices);
    }
    return Object.freeze({
      positions: Object.freeze(positions),
      indices: Object.freeze(indices),
      triangleCount: indices.length / 3,
      ...auditEdges(indices),
    });
  }

  const surfaceTris = options.surfaceTriangles ?? [];
  if (surfaceTris.length === 0) {
    throw new Error('Text does not intersect the target surface along -Z.');
  }
  const worldGrid = new SurfaceGrid(surfaceTris);

  if (!options.perGlyph) {
    const all: Contour[] = [];
    for (const glyph of glyphContours) {
      for (const contour of glyph) all.push(contour);
    }
    const shapes = offsetShapes(groupContoursIntoShapes(all), options.boldnessMm);
    const caps: {
      points: readonly (readonly [number, number])[];
      tris: readonly [number, number, number][];
      zSamples: (number | undefined)[];
    }[] = [];
    const hits: { xy: readonly [number, number]; z: number }[] = [];
    for (const shape of shapes) {
      const { points, tris } = capMesh2d(shape.outer, shape.holes, MAX_SURFACE_EDGE_MM);
      if (tris.length === 0) continue;
      const zSamples: (number | undefined)[] = [];
      for (const [x, y] of points) {
        const hit = worldGrid.raycastZ(surfaceTris, x, y);
        if (hit) {
          hits.push({ xy: [x, y], z: hit.z });
          zSamples.push(hit.z);
        } else {
          zSamples.push(undefined);
        }
      }
      caps.push({ points, tris, zSamples });
    }
    if (caps.length === 0) {
      return Object.freeze({
        positions: Object.freeze([]),
        indices: Object.freeze([]),
        triangleCount: 0,
        openEdgeCount: 0,
        coincidentEdgeCount: 0,
      });
    }
    if (hits.length === 0) {
      throw new Error('Text does not intersect the target surface along -Z.');
    }
    const half = options.depthMm * 0.5;
    const positions: number[] = [];
    const indices: number[] = [];
    for (const { points, tris, zSamples } of caps) {
      const back: [number, number, number][] = [];
      const front: [number, number, number][] = [];
      for (let idx = 0; idx < points.length; idx += 1) {
        const [x, y] = points[idx];
        const sz = zSamples[idx] ?? nearestHitZ(hits, x, y);
        back.push([x, y, sz - half]);
        front.push([x, y, sz + half]);
      }
      emitDisplacedShape(back, front, tris, positions, indices);
    }
    return Object.freeze({
      positions: Object.freeze(positions),
      indices: Object.freeze(indices),
      triangleCount: indices.length / 3,
      ...auditEdges(indices),
    });
  }

  // `perGlyph`: subdivide each glyph independently, raycast its frame, clamp misses, and tilt.
  interface PreparedGlyph {
    readonly center: readonly [number, number];
    readonly radius: number;
    readonly centerHit?: { readonly z: number; readonly normal: Vec3 };
    readonly caps: { points: readonly (readonly [number, number])[]; tris: readonly [number, number, number][] }[];
  }
  const preparedGlyphs: PreparedGlyph[] = [];
  const globalHits: { xy: readonly [number, number]; z: number; normal: Vec3 }[] = [];

  for (const glyph of glyphContours) {
    const shapes = offsetShapes(groupContoursIntoShapes(glyph), options.boldnessMm);
    if (shapes.length === 0) continue;
    const caps: { points: readonly (readonly [number, number])[]; tris: readonly [number, number, number][] }[] = [];
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const shape of shapes) {
      const { points, tris } = capMesh2d(shape.outer, shape.holes, MAX_SURFACE_EDGE_MM);
      if (tris.length === 0) continue;
      for (const [x, y] of points) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
        const hit = worldGrid.raycastZ(surfaceTris, x, y);
        if (hit) {
          globalHits.push({ xy: [x, y], z: hit.z, normal: hit.normal });
        }
      }
      caps.push({ points, tris });
    }
    if (caps.length === 0) continue;
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const radius = Math.hypot(maxX - cx, maxY - cy) + 1.0;
    const centerHit = worldGrid.raycastZ(surfaceTris, cx, cy);
    if (centerHit) {
      globalHits.push({ xy: [cx, cy], z: centerHit.z, normal: centerHit.normal });
    }
    preparedGlyphs.push({ center: [cx, cy], radius, centerHit, caps });
  }

  if (preparedGlyphs.length === 0) {
    return Object.freeze({
      positions: Object.freeze([]),
      indices: Object.freeze([]),
      triangleCount: 0,
      openEdgeCount: 0,
      coincidentEdgeCount: 0,
    });
  }
  if (globalHits.length === 0) {
    throw new Error('Text does not intersect the target surface along -Z.');
  }

  const half = options.depthMm * 0.5;
  const positions: number[] = [];
  const indices: number[] = [];

  for (const glyph of preparedGlyphs) {
    const [cx, cy] = glyph.center;
    const hit = glyph.centerHit ?? nearestHitZN(globalHits, cx, cy);
    const glyphZ = hit.z;
    const normal = normalizeUpwardNormal(hit.normal);
    const qAlign = quaternionBetween([0, 0, 1], normal);
    const qInv: Quaternion = [-qAlign[0], -qAlign[1], -qAlign[2], qAlign[3]];

    if (!options.useSurface) {
      for (const { points, tris } of glyph.caps) {
        const back: [number, number, number][] = [];
        const front: [number, number, number][] = [];
        for (const [px, py] of points) {
          const rot = rotateVector([px - cx, py - cy, 0], qAlign);
          const bx = cx + rot[0];
          const by = cy + rot[1];
          const bz = glyphZ + rot[2];
          back.push([bx - half * normal[0], by - half * normal[1], bz - half * normal[2]]);
          front.push([bx + half * normal[0], by + half * normal[1], bz + half * normal[2]]);
        }
        emitDisplacedShape(back, front, tris, positions, indices);
      }
      continue;
    }

    const origin: Vec3 = [cx, cy, glyphZ];
    const localRadius = glyph.radius + MAX_SURFACE_EDGE_MM * 2.0;
    const localTris: SurfaceTriangle[] = [];
    for (const [ta, tb, tc] of surfaceTris) {
      const triCx = (ta[0] + tb[0] + tc[0]) / 3 - origin[0];
      const triCy = (ta[1] + tb[1] + tc[1]) / 3 - origin[1];
      const triCz = (ta[2] + tb[2] + tc[2]) / 3 - origin[2];
      const triR = Math.max(
        Math.hypot(ta[0] - tb[0], ta[1] - tb[1], ta[2] - tb[2]),
        Math.max(
          Math.hypot(tb[0] - tc[0], tb[1] - tc[1], tb[2] - tc[2]),
          Math.hypot(tc[0] - ta[0], tc[1] - ta[1], tc[2] - ta[2]),
        ),
      );
      const along = triCx * normal[0] + triCy * normal[1] + triCz * normal[2];
      const px = triCx - along * normal[0];
      const py = triCy - along * normal[1];
      const pz = triCz - along * normal[2];
      if (Math.hypot(px, py, pz) > localRadius + triR) continue;
      const la = rotateVector([ta[0] - origin[0], ta[1] - origin[1], ta[2] - origin[2]], qInv);
      const lb = rotateVector([tb[0] - origin[0], tb[1] - origin[1], tb[2] - origin[2]], qInv);
      const lc = rotateVector([tc[0] - origin[0], tc[1] - origin[1], tc[2] - origin[2]], qInv);
      localTris.push([la, lb, lc]);
    }

    const localGrid = new SurfaceGrid(localTris);
    const localHits: { xy: readonly [number, number]; z: number }[] = [];
    const perCapDz: (number | undefined)[][] = [];
    for (const { points } of glyph.caps) {
      const dzs: (number | undefined)[] = [];
      for (const [px, py] of points) {
        const lx = px - cx;
        const ly = py - cy;
        const lhit = localGrid.raycastZ(localTris, lx, ly);
        if (lhit) {
          localHits.push({ xy: [lx, ly], z: lhit.z });
          dzs.push(lhit.z);
        } else {
          dzs.push(undefined);
        }
      }
      perCapDz.push(dzs);
    }

    for (let capIdx = 0; capIdx < glyph.caps.length; capIdx += 1) {
      const { points, tris } = glyph.caps[capIdx];
      const dzs = perCapDz[capIdx];
      const back: [number, number, number][] = [];
      const front: [number, number, number][] = [];
      for (let idx = 0; idx < points.length; idx += 1) {
        const [px, py] = points[idx];
        const lx = px - cx;
        const ly = py - cy;
        let dz = dzs[idx];
        if (dz === undefined) {
          if (localHits.length > 0) {
            dz = nearestHitZ(localHits, lx, ly);
          } else {
            const rot = rotateVector([lx, ly, 0], qAlign);
            const hz = nearestHitZN(globalHits, cx + rot[0], cy + rot[1]).z;
            dz = hz - glyphZ;
          }
        }
        const bRot = rotateVector([lx, ly, dz - half], qAlign);
        const fRot = rotateVector([lx, ly, dz + half], qAlign);
        back.push([origin[0] + bRot[0], origin[1] + bRot[1], origin[2] + bRot[2]]);
        front.push([origin[0] + fRot[0], origin[1] + fRot[1], origin[2] + fRot[2]]);
      }
      emitDisplacedShape(back, front, tris, positions, indices);
    }
  }

  return Object.freeze({
    positions: Object.freeze(positions),
    indices: Object.freeze(indices),
    triangleCount: indices.length / 3,
    ...auditEdges(indices),
  });
}

function offsetShapes(shapes: GlyphShape[], boldnessMm: number): GlyphShape[] {
  if (boldnessMm === 0) return shapes;
  const result: GlyphShape[] = [];
  for (const shape of shapes) {
    const outer = offsetContour(shape.outer, boldnessMm);
    if (!outer) continue;
    const holes: Contour[] = [];
    for (const hole of shape.holes) {
      const offsetHole = offsetContour(hole, -boldnessMm);
      if (offsetHole) holes.push(offsetHole);
    }
    result.push({ outer, holes });
  }
  return result;
}

function offsetContour(contour: Contour, signedOffset: number): Contour | undefined {
  const clean = simplifyContour(contour);
  if (clean.length < 3) return undefined;
  const area = signedArea(clean);
  const orient = Math.sign(area);
  if (orient === 0 || Math.abs(area) <= 1e-12) return undefined;

  const ring: [number, number][] = [];
  for (const p of clean) {
    const prev = ring[ring.length - 1];
    if (prev && Math.hypot(p[0] - prev[0], p[1] - prev[1]) <= 1e-9) continue;
    ring.push([p[0], p[1]]);
  }
  while (
    ring.length >= 2 &&
    Math.hypot(ring[0][0] - ring[ring.length - 1][0], ring[0][1] - ring[ring.length - 1][1]) <= 1e-9
  ) {
    ring.pop();
  }
  const n = ring.length;
  if (n < 3) return undefined;

  const tangents: [number, number][] = [];
  const normals: [number, number][] = [];
  for (let i = 0; i < n; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len <= 1e-12) return undefined;
    const tx = dx / len;
    const ty = dy / len;
    tangents.push([tx, ty]);
    normals.push([orient * ty, -orient * tx]);
  }

  const out: [number, number][] = [];
  for (let i = 0; i < n; i += 1) {
    const prev = (i + n - 1) % n;
    const t1 = tangents[prev];
    const t2 = tangents[i];
    const n1 = normals[prev];
    const n2 = normals[i];
    const p = ring[i];

    const bx = n1[0] + n2[0];
    const by = n1[1] + n2[1];
    const blen = Math.hypot(bx, by);
    if (blen <= 1e-9) {
      out.push([p[0] + n1[0] * signedOffset, p[1] + n1[1] * signedOffset]);
      out.push([p[0] + n2[0] * signedOffset, p[1] + n2[1] * signedOffset]);
      continue;
    }
    const ux = bx / blen;
    const uy = by / blen;
    const denom = n1[0] * ux + n1[1] * uy;
    const miterScale = denom > 1e-6 ? 1.0 / denom : Infinity;
    const turn = t1[0] * t2[1] - t1[1] * t2[0];
    const isDiverging = turn * orient * signedOffset > 0.0;
    if (isDiverging && miterScale > MITER_LIMIT) {
      out.push([p[0] + n1[0] * signedOffset, p[1] + n1[1] * signedOffset]);
      out.push([p[0] + n2[0] * signedOffset, p[1] + n2[1] * signedOffset]);
    } else {
      const clamped = Math.min(miterScale, MITER_LIMIT);
      out.push([p[0] + ux * (signedOffset * clamped), p[1] + uy * (signedOffset * clamped)]);
    }
  }

  const simplified = simplifyContour(out);
  if (simplified.length < 3) return undefined;
  const outArea = signedArea(simplified);
  if (Math.sign(outArea) !== orient || Math.abs(outArea) <= 1e-9) return undefined;
  return simplified;
}

class VertexWelder2D {
  readonly points: [number, number][] = [];
  private readonly byKey = new Map<string, number>();

  add(x: number, y: number): number {
    const key = `${Math.round(x * 1e6)},${Math.round(y * 1e6)}`;
    const existing = this.byKey.get(key);
    if (existing !== undefined) return existing;
    const index = this.points.length;
    this.points.push([x, y]);
    this.byKey.set(key, index);
    return index;
  }
}

function subdivideRing(ring: Contour, maxEdgeMm: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    const steps = Math.min(Math.max(Math.ceil(len / maxEdgeMm), 1), MAX_EDGE_SEGMENTS);
    for (let s = 0; s < steps; s += 1) {
      if (s === 0) {
        out.push([a[0], a[1]]);
      } else {
        const t = s / steps;
        out.push([a[0] + dx * t, a[1] + dy * t]);
      }
    }
  }
  return out;
}

function capMesh2d(
  outer: Contour,
  holes: readonly Contour[],
  maxEdgeMm: number | undefined,
): { points: [number, number][]; tris: [number, number, number][] } {
  const subOuter = maxEdgeMm !== undefined ? subdivideRing(outer, maxEdgeMm) : outer;
  const subHoles = maxEdgeMm !== undefined ? holes.map((h) => subdivideRing(h, maxEdgeMm)) : holes;
  const rawTris = triangulatePolygon(subOuter, subHoles);
  if (rawTris.length === 0) return { points: [], tris: [] };

  const welder = new VertexWelder2D();
  const flatMap: number[] = [];
  for (const [x, y] of subOuter) flatMap.push(welder.add(x, y));
  for (const hole of subHoles) {
    for (const [x, y] of hole) flatMap.push(welder.add(x, y));
  }
  let tris: [number, number, number][] = [];
  for (const [a, b, c] of rawTris) {
    const ta = flatMap[a];
    const tb = flatMap[b];
    const tc = flatMap[c];
    if (ta === tb || tb === tc || ta === tc) continue;
    tris.push([ta, tb, tc]);
  }
  if (maxEdgeMm !== undefined && tris.length > 0) {
    tris = bisect2dMesh(welder.points, tris, maxEdgeMm);
  }
  return { points: welder.points, tris };
}

function edgeKey2d(u: number, v: number): string {
  return u < v ? `${u}_${v}` : `${v}_${u}`;
}

function bisect2dMesh(
  pts: [number, number][],
  initialTris: [number, number, number][],
  maxEdgeMm: number,
): [number, number, number][] {
  let tris = initialTris;
  for (let pass = 0; pass < 8; pass += 1) {
    const midpoints = new Map<string, number>();
    for (const [a, b, c] of tris) {
      for (const [u, v] of [
        [a, b],
        [b, c],
        [c, a],
      ] as const) {
        const key = edgeKey2d(u, v);
        if (midpoints.has(key)) continue;
        const pu = pts[u];
        const pv = pts[v];
        if (Math.hypot(pv[0] - pu[0], pv[1] - pu[1]) > maxEdgeMm) {
          if (pts.length >= MAX_SUBDIVIDED_CAP_VERTICES) {
            throw new Error('Emboss surface subdivision exceeded the vertex budget.');
          }
          const mid = pts.length;
          pts.push([(pu[0] + pv[0]) * 0.5, (pu[1] + pv[1]) * 0.5]);
          midpoints.set(key, mid);
        }
      }
    }
    if (midpoints.size === 0) break;
    const next: [number, number, number][] = [];
    for (const [a, b, c] of tris) {
      const mab = midpoints.get(edgeKey2d(a, b));
      const mbc = midpoints.get(edgeKey2d(b, c));
      const mca = midpoints.get(edgeKey2d(c, a));
      if (mab === undefined && mbc === undefined && mca === undefined) {
        next.push([a, b, c]);
      } else if (mab !== undefined && mbc === undefined && mca === undefined) {
        next.push([a, mab, c], [mab, b, c]);
      } else if (mab === undefined && mbc !== undefined && mca === undefined) {
        next.push([b, mbc, a], [mbc, c, a]);
      } else if (mab === undefined && mbc === undefined && mca !== undefined) {
        next.push([c, mca, b], [mca, a, b]);
      } else if (mab !== undefined && mbc === undefined && mca !== undefined) {
        next.push([a, mab, mca], [mab, b, c], [mab, c, mca]);
      } else if (mab !== undefined && mbc !== undefined && mca === undefined) {
        next.push([b, mbc, mab], [mbc, c, a], [mbc, a, mab]);
      } else if (mab === undefined && mbc !== undefined && mca !== undefined) {
        next.push([c, mca, mbc], [mca, a, b], [mca, b, mbc]);
      } else if (mab !== undefined && mbc !== undefined && mca !== undefined) {
        next.push([a, mab, mca], [mab, b, mbc], [mbc, c, mca], [mab, mbc, mca]);
      }
    }
    tris = next;
  }
  return tris;
}

function emitDisplacedShape(
  back: readonly Vec3[],
  front: readonly Vec3[],
  capTris: readonly [number, number, number][],
  positions: number[],
  indices: number[],
): void {
  const baseBack = positions.length / 3;
  for (const [x, y, z] of back) positions.push(x, y, z);
  const baseFront = positions.length / 3;
  for (const [x, y, z] of front) positions.push(x, y, z);

  const directed = new Map<string, number>();
  for (const [a, b, c] of capTris) {
    if (a === b || b === c || a === c) continue;
    indices.push(baseBack + a, baseBack + c, baseBack + b);
    indices.push(baseFront + a, baseFront + b, baseFront + c);
    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const key = `${u}_${v}`;
      directed.set(key, (directed.get(key) ?? 0) + 1);
    }
  }
  for (const [key, count] of directed) {
    const [uStr, vStr] = key.split('_');
    const u = Number(uStr);
    const v = Number(vStr);
    const opposite = directed.get(`${v}_${u}`) ?? 0;
    for (let repeat = 0; repeat < count - opposite; repeat += 1) {
      pushTriangle(indices, baseBack + u, baseBack + v, baseFront + v);
      pushTriangle(indices, baseBack + u, baseFront + v, baseFront + u);
    }
  }
}

class SurfaceGrid {
  private readonly cells = new Map<string, number[]>();
  private readonly largeTris: number[] = [];

  constructor(tris: readonly SurfaceTriangle[]) {
    for (let ti = 0; ti < tris.length; ti += 1) {
      const [a, b, c] = tris[ti];
      const det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
      if (!Number.isFinite(det) || Math.abs(det) <= 1e-12) continue;
      const minX = Math.min(a[0], b[0], c[0]);
      const maxX = Math.max(a[0], b[0], c[0]);
      const minY = Math.min(a[1], b[1], c[1]);
      const maxY = Math.max(a[1], b[1], c[1]);
      const ix0 = Math.floor(minX / GRID_CELL_MM);
      const ix1 = Math.floor(maxX / GRID_CELL_MM);
      const iy0 = Math.floor(minY / GRID_CELL_MM);
      const iy1 = Math.floor(maxY / GRID_CELL_MM);
      if (ix1 - ix0 > 64 || iy1 - iy0 > 64) {
        this.largeTris.push(ti);
        continue;
      }
      for (let ix = ix0; ix <= ix1; ix += 1) {
        for (let iy = iy0; iy <= iy1; iy += 1) {
          const key = `${ix}_${iy}`;
          let bucket = this.cells.get(key);
          if (!bucket) {
            bucket = [];
            this.cells.set(key, bucket);
          }
          bucket.push(ti);
        }
      }
    }
  }

  raycastZ(tris: readonly SurfaceTriangle[], x: number, y: number): { z: number; normal: Vec3 } | undefined {
    const ix = Math.floor(x / GRID_CELL_MM);
    const iy = Math.floor(y / GRID_CELL_MM);
    const cell = this.cells.get(`${ix}_${iy}`) ?? [];
    let bestZ = -Infinity;
    let bestNormal: Vec3 | undefined;

    const testTri = (ti: number) => {
      const [a, b, c] = tris[ti];
      const v0x = b[0] - a[0];
      const v0y = b[1] - a[1];
      const v1x = c[0] - a[0];
      const v1y = c[1] - a[1];
      const px = x - a[0];
      const py = y - a[1];
      const det = v0x * v1y - v1x * v0y;
      if (Math.abs(det) <= 1e-12) return;
      const inv = 1.0 / det;
      const v = (px * v1y - v1x * py) * inv;
      const w = (v0x * py - px * v0y) * inv;
      const u = 1.0 - v - w;
      if (u < -1e-7 || v < -1e-7 || w < -1e-7) return;
      const z = u * a[2] + v * b[2] + w * c[2];
      if (!Number.isFinite(z) || z <= bestZ) return;
      const abx = b[0] - a[0];
      const aby = b[1] - a[1];
      const abz = b[2] - a[2];
      const acx = c[0] - a[0];
      const acy = c[1] - a[1];
      const acz = c[2] - a[2];
      const cx = aby * acz - abz * acy;
      const cy = abz * acx - abx * acz;
      const cz = abx * acy - aby * acx;
      const nlen = Math.hypot(cx, cy, cz);
      bestZ = z;
      bestNormal = nlen > 1e-12 && Number.isFinite(nlen) ? [cx / nlen, cy / nlen, cz / nlen] : [0, 0, 1];
    };

    for (const ti of cell) testTri(ti);
    for (const ti of this.largeTris) testTri(ti);
    return bestNormal !== undefined ? { z: bestZ, normal: bestNormal } : undefined;
  }
}

function normalizeUpwardNormal(n: Vec3): Vec3 {
  const len = Math.hypot(n[0], n[1], n[2]);
  if (!Number.isFinite(len) || len <= 1e-12) return [0, 0, 1];
  const ux = n[0] / len;
  const uy = n[1] / len;
  const uz = n[2] / len;
  return uz < 0 ? [-ux, -uy, -uz] : [ux, uy, uz];
}

function nearestHitZ(hits: readonly { xy: readonly [number, number]; z: number }[], x: number, y: number): number {
  let bestD2 = Infinity;
  let bestZ = hits[0].z;
  for (const hit of hits) {
    const dx = x - hit.xy[0];
    const dy = y - hit.xy[1];
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestZ = hit.z;
    }
  }
  return bestZ;
}

function nearestHitZN(
  hits: readonly { xy: readonly [number, number]; z: number; normal: Vec3 }[],
  x: number,
  y: number,
): { z: number; normal: Vec3 } {
  let bestD2 = Infinity;
  let best = hits[0];
  for (const hit of hits) {
    const dx = x - hit.xy[0];
    const dy = y - hit.xy[1];
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = hit;
    }
  }
  return { z: best.z, normal: best.normal };
}
