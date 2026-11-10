import type { AssetRepository } from '../assets';
import type { InstanceId, VolumeId } from '../domain/ids';
import type { ProjectState, Quaternion, Transform, Vec3 } from '../domain/model';
import { findInstance } from '../domain/selectors';
import { decodeIndexedMeshAsset } from '../meshCodec';
import { computeCanonicalInstanceBounds } from './bounds';
import type { InstanceTransformChange } from './transformCommands';
import type { AabbXY } from './wipeTowerPlacement';

export type MirrorAxis = 'x' | 'y' | 'z';

export class TransformOperationError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'unknown-instance'
      | 'empty-selection'
      | 'invalid-axis'
      | 'invalid-normal'
      | 'invalid-bed'
      /** The selection has no measurable extent, so no factor would fit it. */
      | 'degenerate-selection'
      | 'duplicate-instance'
      /** The facet's volume is not part of the instance's object. */
      | 'unknown-volume'
      | 'invalid-facet',
  ) {
    super(message);
    this.name = 'TransformOperationError';
  }
}

/**
 * Mirror each instance across its own centre on one axis.
 *
 * Upstream stores a mirror as a negative scale component, so the operation is
 * exactly reversible and keeps rotation and position intact; the exporter's
 * winding fix already accounts for the flipped determinant.
 */
export function mirrorInstances(
  state: ProjectState,
  instanceIds: readonly InstanceId[],
  axis: MirrorAxis,
): InstanceTransformChange[] {
  const index = axisIndex(axis);
  return eachInstance(state, instanceIds, (transform) => {
    const scale = [...transform.scale] as [number, number, number];
    scale[index] = -scale[index];
    return { ...transform, scale: scale as unknown as Transform['scale'] };
  });
}

/** Clear rotation, matching upstream's per-object "Reset rotation". */
export function resetInstanceRotations(
  state: ProjectState,
  instanceIds: readonly InstanceId[],
): InstanceTransformChange[] {
  return eachInstance(state, instanceIds, (transform) => ({
    ...transform,
    rotation: [0, 0, 0, 1] as unknown as Transform['rotation'],
  }));
}

/** Clear non-uniform and mirrored scaling back to 1×. */
export function resetInstanceScales(
  state: ProjectState,
  instanceIds: readonly InstanceId[],
): InstanceTransformChange[] {
  return eachInstance(state, instanceIds, (transform) => ({
    ...transform,
    scale: [1, 1, 1] as unknown as Transform['scale'],
  }));
}

/** Clear rotation and scale together, keeping each instance's position. */
export function resetInstanceTransforms(
  state: ProjectState,
  instanceIds: readonly InstanceId[],
): InstanceTransformChange[] {
  return eachInstance(state, instanceIds, (transform) => ({
    ...transform,
    rotation: [0, 0, 0, 1] as unknown as Transform['rotation'],
    scale: [1, 1, 1] as unknown as Transform['scale'],
  }));
}

/**
 * Centre the selection's combined footprint on the printable area, moving
 * every instance by the same delta so their relative layout is preserved.
 * The area is a rectangle in printer millimetres (`WorkspaceBed.areaMm`): a
 * printer may offset it from the bed corner, so its centre is the midpoint of
 * its corners, never half its far corner.
 */
export function centerInstancesOnPlate(
  state: ProjectState,
  assets: AssetRepository,
  instanceIds: readonly InstanceId[],
  area: Readonly<AabbXY>,
): InstanceTransformChange[] {
  if (instanceIds.length === 0) throw new TransformOperationError('Nothing is selected', 'empty-selection');
  if (!validArea(area)) {
    throw new TransformOperationError('Centring needs a positive printable area', 'invalid-bed');
  }
  const bounds = computeCanonicalInstanceBounds(state, assets, [...new Set(instanceIds)], {
    volumeRoles: ['model'],
  });
  const deltaX = (area.xMin + area.xMax) / 2 - (bounds.min[0] + bounds.max[0]) / 2;
  const deltaY = (area.yMin + area.yMax) / 2 - (bounds.min[1] + bounds.max[1]) / 2;
  return eachInstance(state, instanceIds, (transform) => ({
    ...transform,
    translationMm: [
      transform.translationMm[0] + deltaX,
      transform.translationMm[1] + deltaY,
      transform.translationMm[2],
    ] as unknown as Transform['translationMm'],
  }));
}

/** A rectangle with finite corners and a positive width and depth. */
function validArea(area: Readonly<AabbXY>): boolean {
  return (
    [area.xMin, area.yMin, area.xMax, area.yMax].every((value) => Number.isFinite(value)) &&
    area.xMax > area.xMin &&
    area.yMax > area.yMin
  );
}

/**
 * The printable box a selection is fitted into: its lowest and highest
 * corners in printer millimetres (`WorkspaceBed.volumeMm`, the box the slice
 * preflight checks).
 */
export interface PrintVolumeMm {
  readonly minMm: readonly [number, number, number];
  readonly maxMm: readonly [number, number, number];
}

/**
 * Upstream's tolerance: a hundredth of a millimetre on every side, so a model
 * scaled to fit is not then reported as out of bounds by floating-point noise.
 */
const FIT_TOLERANCE_MM = 0.02;

/**
 * Scale the selection to fill the printable volume, then sit it on the bed.
 *
 * The pinned outcome (`Selection::scale_to_fit_print_volume`): one uniform
 * factor, the smallest of the three axis ratios, applied about the selection's
 * own centre so a multi-model layout keeps its relative arrangement. It scales
 * **up** as readily as down — "fit" here means fill the volume, not merely stop
 * overflowing it — and it finishes by centring the result on the volume's
 * centre (`print_volume.center()`: the midpoint of its corners, which a
 * printer may offset from the bed corner) and resting it on the volume's
 * floor, because a model scaled about its centre would otherwise end up half
 * underground.
 *
 * A factor of exactly 1 produces no changes rather than a no-op transaction: an
 * undo entry that restores the same project teaches people that undo is
 * unreliable.
 */
export function scaleInstancesToFitPrintVolume(
  state: ProjectState,
  assets: AssetRepository,
  instanceIds: readonly InstanceId[],
  volume: PrintVolumeMm,
): InstanceTransformChange[] {
  if (instanceIds.length === 0) throw new TransformOperationError('Nothing is selected', 'empty-selection');
  const { minMm, maxMm } = volume;
  const span = [maxMm[0] - minMm[0], maxMm[1] - minMm[1], maxMm[2] - minMm[2]];
  if (
    ![...minMm, ...maxMm].every((corner) => Number.isFinite(corner)) ||
    !span.every((side) => Number.isFinite(side) && side > 0)
  ) {
    throw new TransformOperationError('Scaling to fit needs a positive printable volume', 'invalid-bed');
  }
  const unique = [...new Set(instanceIds)];
  const bounds = computeCanonicalInstanceBounds(state, assets, unique, { volumeRoles: ['model'] });
  const size = [
    bounds.max[0] - bounds.min[0] + FIT_TOLERANCE_MM,
    bounds.max[1] - bounds.min[1] + FIT_TOLERANCE_MM,
    bounds.max[2] - bounds.min[2] + FIT_TOLERANCE_MM,
  ];
  if (!size.every((extent) => Number.isFinite(extent) && extent > 0)) {
    throw new TransformOperationError('The selection has no measurable size', 'degenerate-selection');
  }
  const factor = Math.min(span[0] / size[0], span[1] / size[1], span[2] / size[2]);
  if (!Number.isFinite(factor) || factor <= 0) {
    throw new TransformOperationError('The selection cannot be scaled to this volume', 'degenerate-selection');
  }
  if (factor === 1) return [];

  const centre = [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ];
  // Where the scaled selection lands before it is placed: the same centre, with
  // every extent multiplied. Computed rather than re-measured, so this stays a
  // pure function of the bounds it already has.
  const scaledMinZ = centre[2] - ((bounds.max[2] - bounds.min[2]) * factor) / 2;
  const delta = [(minMm[0] + maxMm[0]) / 2 - centre[0], (minMm[1] + maxMm[1]) / 2 - centre[1], minMm[2] - scaledMinZ];

  return eachInstance(state, unique, (transform) => ({
    ...transform,
    translationMm: [
      centre[0] + (transform.translationMm[0] - centre[0]) * factor + delta[0],
      centre[1] + (transform.translationMm[1] - centre[1]) * factor + delta[1],
      centre[2] + (transform.translationMm[2] - centre[2]) * factor + delta[2],
    ] as unknown as Transform['translationMm'],
    scale: [
      transform.scale[0] * factor,
      transform.scale[1] * factor,
      transform.scale[2] * factor,
    ] as unknown as Transform['scale'],
  }));
}

/** One instance dropped to the bed: where its lowest point was, and the move. */
export interface DropToBedResult {
  readonly instanceId: InstanceId;
  readonly minZBeforeMm: number;
  readonly deltaZMm: number;
}

/**
 * Rest each instance's lowest model point on Z = 0 independently, measured
 * from canonical bounds. An instance already on the bed moves by zero; the
 * selection must not repeat an instance.
 */
export function dropInstancesToBed(
  state: ProjectState,
  assets: AssetRepository,
  instanceIds: readonly InstanceId[],
): { readonly changes: InstanceTransformChange[]; readonly results: DropToBedResult[] } {
  if (instanceIds.length === 0) throw new TransformOperationError('Nothing is selected', 'empty-selection');
  const seen = new Set<InstanceId>();
  const changes: InstanceTransformChange[] = [];
  const results: DropToBedResult[] = [];
  for (const instanceId of instanceIds) {
    if (seen.has(instanceId)) {
      throw new TransformOperationError(`Drop to bed contains duplicate instance ${instanceId}`, 'duplicate-instance');
    }
    seen.add(instanceId);
    const found = findInstance(state, instanceId);
    if (!found) throw new TransformOperationError(`Unknown instance ${instanceId}`, 'unknown-instance');
    const bounds = computeCanonicalInstanceBounds(state, assets, [instanceId], { volumeRoles: ['model'] });
    const minZBeforeMm = bounds.min[2];
    const deltaZMm = minZBeforeMm === 0 ? 0 : -minZBeforeMm;
    results.push({ instanceId, minZBeforeMm, deltaZMm });
    const transform = found.instance.transform;
    changes.push({
      instanceId,
      transform: {
        ...transform,
        translationMm: [
          transform.translationMm[0],
          transform.translationMm[1],
          transform.translationMm[2] + deltaZMm,
        ] as unknown as Transform['translationMm'],
      },
    });
  }
  return { changes, results };
}

export interface LayOnFacetRequest {
  readonly instanceId: InstanceId;
  readonly volumeId: VolumeId;
  /** A facet of that volume's mesh, as a pick reports it. */
  readonly triangle: number;
}

/**
 * Lay an instance on one facet of one of its volumes, as the workspace lays a
 * picked facet: the facet's normal as three computes it (`Triangle.getNormal`
 * over the mesh's own vertices), turned by the volume's rotation into the
 * instance's space, then {@link layInstanceOnFace}.
 */
export function layInstanceOnFacet(
  state: ProjectState,
  assets: AssetRepository,
  request: LayOnFacetRequest,
): InstanceTransformChange[] {
  const found = findInstance(state, request.instanceId);
  if (!found) throw new TransformOperationError(`Unknown instance ${request.instanceId}`, 'unknown-instance');
  const volume = found.object.volumes.find((candidate) => candidate.id === request.volumeId);
  if (!volume) throw new TransformOperationError(`Unknown volume ${request.volumeId}`, 'unknown-volume');
  const payload = assets.peek(volume.source.assetId);
  if (!payload) throw new TransformOperationError(`Volume ${volume.id} has no readable mesh`, 'invalid-facet');
  const { positions, indices } = decodeIndexedMeshAsset(payload);
  const triangle = request.triangle;
  if (!Number.isInteger(triangle) || triangle < 0 || triangle * 3 + 2 >= indices.length) {
    throw new TransformOperationError(`Facet ${triangle} is not part of volume ${volume.id}`, 'invalid-facet');
  }
  const vertex = (corner: number): Vec3 => {
    const index = indices[triangle * 3 + corner];
    return [positions[index * 3], positions[index * 3 + 1], positions[index * 3 + 2]];
  };
  // `Triangle.getNormal(a, b, c)`: (c - b) × (a - b), scaled by 1 / length.
  const [a, b, c] = [vertex(0), vertex(1), vertex(2)];
  const cb: Vec3 = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
  const ab: Vec3 = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross: Vec3 = [cb[1] * ab[2] - cb[2] * ab[1], cb[2] * ab[0] - cb[0] * ab[2], cb[0] * ab[1] - cb[1] * ab[0]];
  const lengthSq = cross[0] * cross[0] + cross[1] * cross[1] + cross[2] * cross[2];
  const inverse = lengthSq > 0 ? 1 / Math.sqrt(lengthSq) : 0;
  const normal: Vec3 = [cross[0] * inverse, cross[1] * inverse, cross[2] * inverse];
  return layInstanceOnFace(state, assets, {
    instanceId: request.instanceId,
    localNormal: rotateVector(normal, volume.transform.rotation),
  });
}

export interface LayOnFaceRequest {
  readonly instanceId: InstanceId;
  /** Facet normal in the instance's own local space, any non-zero length. */
  readonly localNormal: Vec3;
}

/**
 * Rotate an instance so the chosen facet faces the bed, then rest it on Z=0 —
 * the pinned "place on face" outcome. Rotation composes with the instance's
 * existing orientation instead of replacing it, so a laid face stays flat
 * after further edits.
 */
export function layInstanceOnFace(
  state: ProjectState,
  assets: AssetRepository,
  request: LayOnFaceRequest,
): InstanceTransformChange[] {
  const found = findInstance(state, request.instanceId);
  if (!found) throw new TransformOperationError(`Unknown instance ${request.instanceId}`, 'unknown-instance');
  const length = Math.hypot(request.localNormal[0], request.localNormal[1], request.localNormal[2]);
  if (!Number.isFinite(length) || length < 1e-9) {
    throw new TransformOperationError('The chosen facet has no usable normal', 'invalid-normal');
  }
  const normal: Vec3 = [
    request.localNormal[0] / length,
    request.localNormal[1] / length,
    request.localNormal[2] / length,
  ];
  // The facet normal must end up pointing straight down at the bed.
  const worldNormal = rotateVector(normal, found.instance.transform.rotation);
  const alignment = quaternionBetween(worldNormal, [0, 0, -1]);
  const rotation = multiplyQuaternions(alignment, found.instance.transform.rotation);
  const rotated: Transform = { ...found.instance.transform, rotation };

  const probe: ProjectState = replaceInstanceTransform(state, request.instanceId, rotated);
  const bounds = computeCanonicalInstanceBounds(probe, assets, [request.instanceId], { volumeRoles: ['model'] });
  return [
    {
      instanceId: request.instanceId,
      transform: {
        ...rotated,
        translationMm: [
          rotated.translationMm[0],
          rotated.translationMm[1],
          rotated.translationMm[2] - bounds.min[2],
        ] as unknown as Transform['translationMm'],
      },
    },
  ];
}

/**
 * Automatically orient each selected instance (`tool_face_detector`) to
 * minimize 45-degree overhang area, maximize flat bed contact area, and lower
 * center of mass, resting on Z=0.
 */
export function autoOrientInstances(
  state: ProjectState,
  assets: AssetRepository,
  instanceIds: readonly InstanceId[],
): InstanceTransformChange[] {
  if (instanceIds.length === 0) throw new TransformOperationError('Nothing is selected', 'empty-selection');
  const seen = new Set<InstanceId>();
  const changes: InstanceTransformChange[] = [];
  for (const instanceId of instanceIds) {
    if (seen.has(instanceId)) continue;
    seen.add(instanceId);
    const found = findInstance(state, instanceId);
    if (!found) throw new TransformOperationError(`Unknown instance ${instanceId}`, 'unknown-instance');

    interface FacetSample {
      readonly normal: Vec3;
      readonly area: number;
      readonly centroid: Vec3;
    }
    const facets: FacetSample[] = [];
    for (const volume of found.object.volumes) {
      if (volume.role !== 'model') continue;
      const payload = assets.peek(volume.source.assetId);
      if (!payload) throw new TransformOperationError(`Volume ${volume.id} has no readable mesh`, 'invalid-facet');
      const { positions, indices } = decodeIndexedMeshAsset(payload);
      const [sx, sy, sz] = volume.transform.scale;
      const [tx, ty, tz] = volume.transform.translationMm;
      const vtx = (idx: number): Vec3 => {
        const scaled: Vec3 = [positions[idx * 3] * sx, positions[idx * 3 + 1] * sy, positions[idx * 3 + 2] * sz];
        const rot = rotateVector(scaled, volume.transform.rotation);
        return [rot[0] + tx, rot[1] + ty, rot[2] + tz];
      };
      for (let t = 0; t + 2 < indices.length; t += 3) {
        const a = vtx(indices[t]);
        const b = vtx(indices[t + 1]);
        const c = vtx(indices[t + 2]);
        const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const ac: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        const cross: Vec3 = [
          ab[1] * ac[2] - ab[2] * ac[1],
          ab[2] * ac[0] - ab[0] * ac[2],
          ab[0] * ac[1] - ab[1] * ac[0],
        ];
        const len = Math.hypot(cross[0], cross[1], cross[2]);
        if (len <= 1e-9) continue;
        facets.push({
          normal: [cross[0] / len, cross[1] / len, cross[2] / len],
          area: 0.5 * len,
          centroid: [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3],
        });
      }
    }
    if (facets.length === 0) {
      throw new TransformOperationError(`Object ${found.object.id} has no model facets`, 'invalid-facet');
    }

    const clusters: { sum: Vec3; area: number }[] = [];
    for (const f of facets) {
      let matched = false;
      for (const c of clusters) {
        const len = Math.hypot(c.sum[0], c.sum[1], c.sum[2]);
        if (len > 1e-9) {
          const dir: Vec3 = [c.sum[0] / len, c.sum[1] / len, c.sum[2] / len];
          const dot = dir[0] * f.normal[0] + dir[1] * f.normal[1] + dir[2] * f.normal[2];
          if (dot >= 0.996194698) {
            c.sum = [
              c.sum[0] + f.normal[0] * f.area,
              c.sum[1] + f.normal[1] * f.area,
              c.sum[2] + f.normal[2] * f.area,
            ];
            c.area += f.area;
            matched = true;
            break;
          }
        }
      }
      if (!matched) {
        clusters.push({
          sum: [f.normal[0] * f.area, f.normal[1] * f.area, f.normal[2] * f.area],
          area: f.area,
        });
      }
    }
    clusters.sort((a, b) => b.area - a.area);
    const candidates: Vec3[] = [
      [0, 0, -1],
      [0, 0, 1],
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
    ];
    for (const c of clusters.slice(0, 24)) {
      const len = Math.hypot(c.sum[0], c.sum[1], c.sum[2]);
      if (len > 1e-9) candidates.push([c.sum[0] / len, c.sum[1] / len, c.sum[2] / len]);
    }

    const overhangCos = -0.7071067811865476;
    let bestNormal: Vec3 = [0, 0, -1];
    let bestScore = Number.POSITIVE_INFINITY;
    for (const cand of candidates) {
      const down: Vec3 = [-cand[0], -cand[1], -cand[2]];
      let minZ = Number.POSITIVE_INFINITY;
      let totalArea = 0;
      let weightedZ = 0;
      for (const f of facets) {
        const z = f.centroid[0] * down[0] + f.centroid[1] * down[1] + f.centroid[2] * down[2];
        if (z < minZ) minZ = z;
        totalArea += f.area;
        weightedZ += z * f.area;
      }
      const comHeight = totalArea > 0 ? weightedZ / totalArea - minZ : 0;
      let overhangPenalty = 0;
      let contactArea = 0;
      for (const f of facets) {
        const dotUp = f.normal[0] * down[0] + f.normal[1] * down[1] + f.normal[2] * down[2];
        const z = f.centroid[0] * down[0] + f.centroid[1] * down[1] + f.centroid[2] * down[2] - minZ;
        if (dotUp <= -0.995 && z <= 0.25) {
          contactArea += f.area;
        } else if (dotUp < overhangCos && z > 0.25) {
          overhangPenalty += f.area * (-dotUp - 0.7071067811865476);
        }
      }
      const score = overhangPenalty * 3.0 - contactArea * 1.5 + comHeight * 0.25;
      if (score < bestScore) {
        bestScore = score;
        bestNormal = cand;
      }
    }
    changes.push(...layInstanceOnFace(state, assets, { instanceId, localNormal: bestNormal }));
  }
  return changes;
}

function eachInstance(
  state: ProjectState,
  instanceIds: readonly InstanceId[],
  map: (transform: Transform) => Transform,
): InstanceTransformChange[] {
  if (instanceIds.length === 0) throw new TransformOperationError('Nothing is selected', 'empty-selection');
  const seen = new Set<InstanceId>();
  const changes: InstanceTransformChange[] = [];
  for (const instanceId of instanceIds) {
    if (seen.has(instanceId)) continue;
    seen.add(instanceId);
    const found = findInstance(state, instanceId);
    if (!found) throw new TransformOperationError(`Unknown instance ${instanceId}`, 'unknown-instance');
    changes.push({ instanceId, transform: map(found.instance.transform) });
  }
  return changes;
}

function axisIndex(axis: MirrorAxis): 0 | 1 | 2 {
  if (axis === 'x') return 0;
  if (axis === 'y') return 1;
  if (axis === 'z') return 2;
  throw new TransformOperationError(`Unknown mirror axis ${String(axis)}`, 'invalid-axis');
}

/** Structural clone with one instance transform replaced, for probe bounds. */
function replaceInstanceTransform(state: ProjectState, instanceId: InstanceId, transform: Transform): ProjectState {
  return {
    ...state,
    plates: state.plates.map((plate) => ({
      ...plate,
      objects: plate.objects.map((object) => ({
        ...object,
        instances: object.instances.map((instance) =>
          instance.id === instanceId ? { ...instance, transform } : instance,
        ),
      })),
    })),
  };
}

export function rotateVector(vector: Vec3, quaternion: Quaternion): Vec3 {
  const [x, y, z, w] = quaternion;
  const [vx, vy, vz] = vector;
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [vx + w * tx + (y * tz - z * ty), vy + w * ty + (z * tx - x * tz), vz + w * tz + (x * ty - y * tx)];
}

export function multiplyQuaternions(left: Quaternion, right: Quaternion): Quaternion {
  const [lx, ly, lz, lw] = left;
  const [rx, ry, rz, rw] = right;
  return [
    lw * rx + lx * rw + ly * rz - lz * ry,
    lw * ry - lx * rz + ly * rw + lz * rx,
    lw * rz + lx * ry - ly * rx + lz * rw,
    lw * rw - lx * rx - ly * ry - lz * rz,
  ] as unknown as Quaternion;
}

/** Shortest-arc rotation taking `from` to `to`; both must be unit length. */
export function quaternionBetween(from: Vec3, to: Vec3): Quaternion {
  const dot = from[0] * to[0] + from[1] * to[1] + from[2] * to[2];
  if (dot >= 1 - 1e-9) return [0, 0, 0, 1] as unknown as Quaternion;
  if (dot <= -1 + 1e-9) {
    // Opposite vectors: any perpendicular axis gives a deterministic 180° turn.
    const axis: Vec3 = Math.abs(from[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const perpendicular: Vec3 = [
      from[1] * axis[2] - from[2] * axis[1],
      from[2] * axis[0] - from[0] * axis[2],
      from[0] * axis[1] - from[1] * axis[0],
    ];
    const length = Math.hypot(perpendicular[0], perpendicular[1], perpendicular[2]);
    return [
      perpendicular[0] / length,
      perpendicular[1] / length,
      perpendicular[2] / length,
      0,
    ] as unknown as Quaternion;
  }
  const cross: Vec3 = [
    from[1] * to[2] - from[2] * to[1],
    from[2] * to[0] - from[0] * to[2],
    from[0] * to[1] - from[1] * to[0],
  ];
  const w = 1 + dot;
  const length = Math.hypot(cross[0], cross[1], cross[2], w);
  return [cross[0] / length, cross[1] / length, cross[2] / length, w / length] as unknown as Quaternion;
}
