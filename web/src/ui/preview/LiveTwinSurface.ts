import * as THREE from 'three';
import {
  align4,
  LIVE_TWIN_GHOST_BITS,
  LIVE_TWIN_HEADER_BYTES,
  LIVE_TWIN_KIND,
  LIVE_TWIN_STRIDE,
  readLiveTwinHeader,
} from '../../../../contracts/generated/live-twin-layout';

/** 256-entry sRGB byte -> linear [0..1] LUT (prevents gamma washout & avoids per-vertex pow()). */
export const SRGB_U8_TO_LINEAR_LUT: Float32Array = (() => {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i += 1) {
    const s = i / 255;
    lut[i] = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  }
  return lut;
})();

/** Converts sRGB u8 RGB into linear Float32 RGBA with alpha forced to `1.0` (255) for WebXR passthrough safety. */
export function decodeRibbonColorLinearRgba(
  rSrgb: number,
  gSrgb: number,
  bSrgb: number,
  out: Float32Array,
  offset: number,
): void {
  out[offset] = SRGB_U8_TO_LINEAR_LUT[rSrgb & 255];
  out[offset + 1] = SRGB_U8_TO_LINEAR_LUT[gSrgb & 255];
  out[offset + 2] = SRGB_U8_TO_LINEAR_LUT[bSrgb & 255];
  out[offset + 3] = 1.0; // a = 255 / 1.0 prevents WebXR passthrough transparency
}

/**
 * Bed-centered Live Twin coordinate transform matching `GcodePreviewSurface.ts`:
 * `Rx(-90°) * S(0.001 * worldScale) * T(-bedCenterXMm, -bedCenterYMm, 0)`
 */
export function printerMmToWorld(
  xMm: number,
  yMm: number,
  zMm: number,
  bedCenterXMm: number,
  bedCenterYMm: number,
  worldScale = 1,
): [number, number, number] {
  const s = 0.001 * worldScale;
  return [(xMm - bedCenterXMm) * s, zMm * s, -(yMm - bedCenterYMm) * s];
}

/**
 * Inverse pick ray transform from Three.js world space (Y-up) back into G-code Z-up mm
 * with normalized direction, for `twinPickPrism(rayOrigin, rayDir)`.
 */
export function worldRayToPrinterMm(
  originWorld: readonly [number, number, number],
  dirWorld: readonly [number, number, number],
  bedCenterXMm: number,
  bedCenterYMm: number,
  worldScale = 1,
): { readonly originMm: [number, number, number]; readonly dirMm: [number, number, number] } {
  const invS = 1000 / (worldScale || 1);
  const ox = originWorld[0] * invS + bedCenterXMm;
  const oy = -originWorld[2] * invS + bedCenterYMm;
  const oz = originWorld[1] * invS;
  const dx = dirWorld[0];
  const dy = -dirWorld[2];
  const dz = dirWorld[1];
  const len = Math.hypot(dx, dy, dz) || 1;
  return {
    originMm: [ox, oy, oz],
    dirMm: [dx / len || 0, dy / len || 0, dz / len || 0],
  };
}

/** 128-bit excluded-object mask (`Uint32Array(4)`) + per-object stop layers (`0` = unknown). */
export class LiveTwinExclusionMask {
  readonly bits = new Uint32Array(4);
  readonly stopLayers = new Uint32Array(128);

  clear(): void {
    this.bits.fill(0);
    this.stopLayers.fill(0);
  }

  setExcluded(objectId: number, excluded: boolean, stopLayer = 0): void {
    if (objectId < 0 || objectId > 127) return;
    const word = objectId >>> 5;
    const bit = 1 << (objectId & 31);
    if (excluded) {
      this.bits[word] |= bit;
      this.stopLayers[objectId] = Math.max(0, Math.floor(stopLayer));
    } else {
      this.bits[word] &= ~bit;
      this.stopLayers[objectId] = 0;
    }
  }

  isExcluded(objectId: number): boolean {
    if (objectId < 0 || objectId > 127) return false;
    return (this.bits[objectId >>> 5] & (1 << (objectId & 31))) !== 0;
  }

  hasUnknownStopLayer(): boolean {
    for (let id = 0; id < 128; id += 1) {
      if (this.isExcluded(id) && this.stopLayers[id] === 0) return true;
    }
    return false;
  }
}

/** Masks ribbon `Uint16Array` triangles (`> stopLayer`) into degenerate `(0,0,0)` triples in-place. */
export function maskRibbonChunkIndices(
  original: Uint16Array,
  segmentObjectIds: Uint8Array,
  segmentLayers: Uint32Array,
  mask: LiveTwinExclusionMask,
  out: Uint16Array,
): void {
  out.set(original);
  const segCount = Math.min(segmentObjectIds.length, segmentLayers.length);
  const stride = LIVE_TWIN_STRIDE.ribbonIndicesPerSegment;
  for (let s = 0; s < segCount; s += 1) {
    const objId = segmentObjectIds[s];
    if (objId >= 128 || !mask.isExcluded(objId)) continue;
    const stopLayer = mask.stopLayers[objId];
    if (stopLayer > 0 && segmentLayers[s] > stopLayer) {
      const base = s * stride;
      const end = Math.min(base + stride, out.length);
      for (let i = base; i < end; i += 1) out[i] = 0;
    }
  }
}

/** Masks ghost `Uint32Array` line pairs into degenerate `(0,0)` pairs in-place. */
export function maskGhostLineIndices(
  original: Uint32Array,
  vertexObjectIds: Uint8Array,
  vertexZMm: Float32Array,
  layerZMm: readonly number[],
  mask: LiveTwinExclusionMask,
  out: Uint32Array,
): void {
  out.set(original);
  for (let i = 0; i + 1 < out.length; i += 2) {
    const v1 = original[i + 1];
    const objId = v1 < vertexObjectIds.length ? vertexObjectIds[v1] : 255;
    if (objId >= 128 || !mask.isExcluded(objId)) continue;
    const stopLayer = mask.stopLayers[objId];
    let hide = stopLayer === 0;
    if (!hide) {
      const stopZ = layerZMm.length > 0 ? layerZMm[Math.min(stopLayer, layerZMm.length) - 1] : 0;
      const vz = v1 < vertexZMm.length ? vertexZMm[v1] : 0;
      hide = vz > stopZ + 0.01;
    }
    if (hide) {
      out[i] = 0;
      out[i + 1] = 0;
    }
  }
}

export interface MotionSample {
  readonly eventtime: number;
  readonly state: string;
  readonly liveLayer: number;
  readonly activePhysicalHead: number;
  readonly arcPoints: readonly (readonly [number, number, number, number])[];
}

/**
 * Render-thread `MotionTimeline` (`<= 40` samples, zero Worker latency, zero per-frame allocations).
 */
export class WebMotionTimeline {
  private readonly samples: MotionSample[] = [];
  private clockOffsetInit = false;
  private clockOffsetS = 0;
  private highLagStreak = 0;
  private lastEventtime = -Infinity;
  private lastLocalS = 0;
  private prevTPlayS = -Infinity;
  private readonly lastXyz: [number, number, number] = [0, 0, 0];

  constructor(
    private readonly maxSamples = 40,
    private readonly playoutBufferS = 0.4,
  ) {}

  reset(): void {
    this.samples.length = 0;
    this.clockOffsetInit = false;
    this.clockOffsetS = 0;
    this.highLagStreak = 0;
    this.lastEventtime = -Infinity;
    this.lastLocalS = 0;
    this.prevTPlayS = -Infinity;
  }

  push(sample: MotionSample, localNowS = performance.now() / 1e3): void {
    if (!Number.isFinite(sample.eventtime)) return;
    if (sample.eventtime + 0.01 < this.lastEventtime) {
      this.reset();
    }
    const observed = sample.eventtime - localNowS;
    if (!this.clockOffsetInit) {
      this.clockOffsetS = observed;
      this.clockOffsetInit = true;
      this.highLagStreak = 0;
    } else if (observed > this.clockOffsetS) {
      this.clockOffsetS = observed;
      this.highLagStreak = 0;
    } else {
      const lag = this.clockOffsetS - observed;
      if (lag > 2.0) {
        this.highLagStreak += 1;
        if (this.highLagStreak >= 20) {
          const dt = Math.min(Math.max(localNowS - this.lastLocalS, 0), 1.0);
          this.clockOffsetS = Math.max(observed, this.clockOffsetS - 0.05 * dt);
        }
      } else {
        this.highLagStreak = 0;
      }
    }
    this.lastEventtime = sample.eventtime;
    this.lastLocalS = localNowS;
    if (this.samples.length >= this.maxSamples) this.samples.shift();
    this.samples.push(sample);
    const lastPt = sample.arcPoints[sample.arcPoints.length - 1];
    if (lastPt) {
      this.lastXyz[0] = lastPt[0];
      this.lastXyz[1] = lastPt[1];
      this.lastXyz[2] = lastPt[2];
    }
  }

  sample(out: [number, number, number], localNowS = performance.now() / 1e3): boolean {
    if (this.samples.length === 0) return false;
    const latest = this.samples[this.samples.length - 1];
    if (latest.state === 'paused' || latest.state === 'error' || latest.state === 'complete') {
      out[0] = this.lastXyz[0];
      out[1] = this.lastXyz[1];
      out[2] = this.lastXyz[2];
      return true;
    }
    const rawPlay = localNowS + this.clockOffsetS - this.playoutBufferS;
    const tPlay = Number.isFinite(this.prevTPlayS) ? Math.max(this.prevTPlayS, rawPlay) : rawPlay;
    this.prevTPlayS = tPlay;

    let prev: MotionSample | undefined;
    let next: MotionSample | undefined;
    for (const s of this.samples) {
      if (s.eventtime <= tPlay) prev = s;
      else {
        next = s;
        break;
      }
    }
    const target = next ?? prev ?? latest;
    if (!prev || !next || next.eventtime <= prev.eventtime) {
      const end = target.arcPoints[target.arcPoints.length - 1];
      out[0] = end ? end[0] : this.lastXyz[0];
      out[1] = end ? end[1] : this.lastXyz[1];
      out[2] = end ? end[2] : this.lastXyz[2];
      return true;
    }

    const frac = Math.min(1, Math.max(0, (tPlay - prev.eventtime) / (next.eventtime - prev.eventtime)));
    const pts = next.arcPoints;
    if (pts.length === 0) {
      out[0] = this.lastXyz[0];
      out[1] = this.lastXyz[1];
      out[2] = this.lastXyz[2];
      return true;
    }
    if (pts.length === 1) {
      out[0] = pts[0][0];
      out[1] = pts[0][1];
      out[2] = pts[0][2];
      return true;
    }
    const d0 = pts[0][3];
    const dEnd = pts[pts.length - 1][3];
    const span = dEnd - d0;
    if (Math.abs(span) <= 1e-6) {
      const idx = Math.min(Math.floor(frac * (pts.length - 1)), pts.length - 1);
      out[0] = pts[idx][0];
      out[1] = pts[idx][1];
      out[2] = pts[idx][2];
      return true;
    }
    const targetD = d0 + frac * span;
    for (let i = 1; i < pts.length; i += 1) {
      const p1 = pts[i];
      if (p1[3] >= targetD || i === pts.length - 1) {
        const p0 = pts[i - 1];
        const segSpan = p1[3] - p0[3];
        const u = segSpan > 1e-6 ? Math.min(1, Math.max(0, (targetD - p0[3]) / segSpan)) : 1;
        out[0] = p0[0] + u * (p1[0] - p0[0]);
        out[1] = p0[1] + u * (p1[1] - p0[1]);
        out[2] = p0[2] + u * (p1[2] - p0[2]);
        return true;
      }
    }
    return true;
  }
}

interface RibbonChunkEntry {
  readonly chunkId: number;
  readonly mesh: THREE.Mesh;
  readonly originalIndices: Uint16Array;
  readonly maskedIndices: Uint16Array;
  readonly segmentObjectIds: Uint8Array;
  readonly segmentLayers: Uint32Array;
  readonly indexCount: number;
}

interface GhostEntry {
  readonly lines: THREE.LineSegments;
  readonly originalIndices: Uint32Array;
  readonly maskedIndices: Uint32Array;
  readonly vertexObjectIds: Uint8Array;
  readonly vertexZMm: Float32Array;
}

interface PrismRecord {
  readonly vertices: Float32Array;
  readonly indices: Uint16Array;
  readonly triangleObjectIds: Uint8Array;
}

const NOOP_RAYCAST = () => {};

/**
 * Three.js Live 3D Print Twin sibling layer over the shared `WebGLRenderer`.
 * Preserves `raycast = () => {}` on all meshes/lines so workspace selection & paint rays never collide.
 */
export class LiveTwinSurface {
  readonly group = new THREE.Group();
  readonly exclusion = new LiveTwinExclusionMask();
  readonly timeline = new WebMotionTimeline();

  private bedCenterXMm = 135;
  private bedCenterYMm = 135;
  private worldScale = 1;
  private layerZMm: number[] = [];

  private ghost: GhostEntry | null = null;
  private readonly chunks = new Map<number, RibbonChunkEntry>();
  private prismData: PrismRecord | null = null;
  private hatchedCage: THREE.LineSegments | null = null;
  private slicePlane: THREE.Mesh | null = null;
  private heatHalo: THREE.Mesh | null = null;
  private readonly headProxies: THREE.Mesh[] = [];
  private readonly ribbonMat: THREE.MeshBasicMaterial;
  private readonly ghostMat: THREE.LineBasicMaterial;
  private readonly cageMat: THREE.LineBasicMaterial;
  private readonly sliceMat: THREE.MeshBasicMaterial;
  private readonly haloMat: THREE.MeshBasicMaterial;
  private readonly clipPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), Infinity);
  private readonly nozzlePosBuf: [number, number, number] = [0, 0, 0];

  constructor(parent: THREE.Object3D) {
    this.group.name = 'live-twin-surface';
    this.group.visible = false;
    parent.add(this.group);

    this.ribbonMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
    });
    this.ghostMat = new THREE.LineBasicMaterial({
      color: 0xc8d4e0,
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
      clippingPlanes: [this.clipPlane],
    });
    this.cageMat = new THREE.LineBasicMaterial({
      color: 0xf59e0b,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
    });
    this.sliceMat = new THREE.MeshBasicMaterial({
      color: 0x4fc3f7,
      transparent: true,
      opacity: 0.25,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.haloMat = new THREE.MeshBasicMaterial({
      color: 0xff5c18,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
  }

  setBedConfig(bedCenterXMm: number, bedCenterYMm: number, worldScale = 1): void {
    this.bedCenterXMm = bedCenterXMm;
    this.bedCenterYMm = bedCenterYMm;
    this.worldScale = worldScale;
  }

  setLayerZMm(zMm: readonly number[]): void {
    this.layerZMm = [...zMm];
  }

  setVisible(visible: boolean): void {
    this.group.visible = visible;
  }

  worldRayToPrinterMm(ray: THREE.Ray): {
    readonly originMm: [number, number, number];
    readonly dirMm: [number, number, number];
  } {
    // Undo any parent/group world transform first (e.g. WebXR tabletop placement).
    const inv = new THREE.Matrix4().copy(this.group.matrixWorld).invert();
    const localRay = ray.clone().applyMatrix4(inv);
    return worldRayToPrinterMm(
      [localRay.origin.x, localRay.origin.y, localRay.origin.z],
      [localRay.direction.x, localRay.direction.y, localRay.direction.z],
      this.bedCenterXMm,
      this.bedCenterYMm,
      this.worldScale,
    );
  }

  uploadGhostPacket(buffer: ArrayBuffer): void {
    this.clearGhost();
    const header = readLiveTwinHeader(buffer);
    if (header.kind !== LIVE_TWIN_KIND.ghostLines || header.vertexCount === 0 || header.indexCount === 0) return;

    const view = new DataView(buffer);
    const base = LIVE_TWIN_HEADER_BYTES;
    const vCount = header.vertexCount;
    const iCount = header.indexCount;
    const scale = header.quantScale > 0 ? header.quantScale : 100;
    const positions = new Float32Array(vCount * 3);
    const objIds = new Uint8Array(vCount);
    const zMmArr = new Float32Array(vCount);

    for (let v = 0; v < vCount; v += 1) {
      const off = base + v * LIVE_TWIN_STRIDE.ghostVertex;
      const xMm = header.originMm[0] + view.getInt16(off, true) / scale;
      const yMm = header.originMm[1] + view.getInt16(off + 2, true) / scale;
      const zMm = header.originMm[2] + view.getInt16(off + 4, true) / scale;
      const flags = view.getUint16(off + 6, true);
      objIds[v] = (flags >>> LIVE_TWIN_GHOST_BITS.objectIdShift) & LIVE_TWIN_GHOST_BITS.objectIdMask;
      zMmArr[v] = zMm;
      const [wx, wy, wz] = printerMmToWorld(xMm, yMm, zMm, this.bedCenterXMm, this.bedCenterYMm, this.worldScale);
      positions[v * 3] = wx;
      positions[v * 3 + 1] = wy;
      positions[v * 3 + 2] = wz;
    }

    const idxBase = base + vCount * LIVE_TWIN_STRIDE.ghostVertex;
    const origIdx = new Uint32Array(iCount);
    for (let i = 0; i < iCount; i += 1) origIdx[i] = view.getUint32(idxBase + i * 4, true);
    const maskedIdx = new Uint32Array(iCount);
    maskGhostLineIndices(origIdx, objIds, zMmArr, this.layerZMm, this.exclusion, maskedIdx);

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setIndex(new THREE.BufferAttribute(maskedIdx, 1));
    geom.computeBoundingSphere();

    const lines = new THREE.LineSegments(geom, this.ghostMat);
    lines.name = 'live-twin-ghost';
    lines.raycast = NOOP_RAYCAST;
    this.group.add(lines);
    this.ghost = {
      lines,
      originalIndices: origIdx,
      maskedIndices: maskedIdx,
      vertexObjectIds: objIds,
      vertexZMm: zMmArr,
    };
  }

  uploadRibbonChunk(buffer: ArrayBuffer): void {
    const header = readLiveTwinHeader(buffer);
    if (header.kind !== LIVE_TWIN_KIND.ribbonChunk) return;
    this.evictRibbonChunk(header.chunkId);
    if (header.vertexCount === 0 || header.indexCount === 0) return;

    const view = new DataView(buffer);
    const base = LIVE_TWIN_HEADER_BYTES;
    const vCount = header.vertexCount;
    const iCount = header.indexCount;
    const segCount = header.segmentCount;

    const positions = new Float32Array(vCount * 3);
    const colors = new Float32Array(vCount * 4);
    for (let v = 0; v < vCount; v += 1) {
      const off = base + v * LIVE_TWIN_STRIDE.ribbonVertex;
      const xMm = view.getFloat32(off, true);
      const yMm = view.getFloat32(off + 4, true);
      const zMm = view.getFloat32(off + 8, true);
      const [wx, wy, wz] = printerMmToWorld(xMm, yMm, zMm, this.bedCenterXMm, this.bedCenterYMm, this.worldScale);
      positions[v * 3] = wx;
      positions[v * 3 + 1] = wy;
      positions[v * 3 + 2] = wz;
      decodeRibbonColorLinearRgba(
        view.getUint8(off + 12),
        view.getUint8(off + 13),
        view.getUint8(off + 14),
        colors,
        v * 4,
      );
    }

    const idxBase = base + vCount * LIVE_TWIN_STRIDE.ribbonVertex;
    const origIdx = new Uint16Array(iCount);
    for (let i = 0; i < iCount; i += 1) origIdx[i] = view.getUint16(idxBase + i * 2, true);
    const objBase = idxBase + align4(iCount * 2);
    const segObjIds = new Uint8Array(buffer.slice(objBase, objBase + segCount));
    const layerBase = objBase + align4(segCount);
    const segLayers = new Uint32Array(segCount);
    for (let s = 0; s < segCount; s += 1) segLayers[s] = view.getUint32(layerBase + s * 4, true);

    const maskedIdx = new Uint16Array(iCount);
    maskRibbonChunkIndices(origIdx, segObjIds, segLayers, this.exclusion, maskedIdx);

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 4));
    geom.setIndex(new THREE.BufferAttribute(maskedIdx, 1));
    geom.computeBoundingSphere();

    const mesh = new THREE.Mesh(geom, this.ribbonMat);
    mesh.name = `live-twin-ribbon-${header.chunkId}`;
    mesh.raycast = NOOP_RAYCAST;
    this.group.add(mesh);
    this.chunks.set(header.chunkId, {
      chunkId: header.chunkId,
      mesh,
      originalIndices: origIdx,
      maskedIndices: maskedIdx,
      segmentObjectIds: segObjIds,
      segmentLayers: segLayers,
      indexCount: iCount,
    });
  }

  evictRibbonChunk(chunkId: number): void {
    const existing = this.chunks.get(chunkId);
    if (!existing) return;
    this.chunks.delete(chunkId);
    this.group.remove(existing.mesh);
    existing.mesh.geometry.dispose();
  }

  uploadExcludePrisms(buffer: ArrayBuffer): void {
    const header = readLiveTwinHeader(buffer);
    if (header.kind !== LIVE_TWIN_KIND.excludePrisms) return;
    const view = new DataView(buffer);
    const base = LIVE_TWIN_HEADER_BYTES;
    const verts = new Float32Array(header.vertexCount * 3);
    for (let i = 0; i < verts.length; i += 1) verts[i] = view.getFloat32(base + i * 4, true);
    const idxBase = base + header.vertexCount * LIVE_TWIN_STRIDE.prismVertex;
    const indices = new Uint16Array(header.indexCount);
    for (let i = 0; i < indices.length; i += 1) indices[i] = view.getUint16(idxBase + i * 2, true);
    const objBase = idxBase + align4(header.indexCount * 2);
    const triObjIds = new Uint8Array(buffer.slice(objBase, objBase + header.segmentCount));
    this.prismData = { vertices: verts, indices, triangleObjectIds: triObjIds };
    this.rebuildHatchedCages();
  }

  applyExclusionMask(): void {
    for (const chunk of this.chunks.values()) {
      maskRibbonChunkIndices(
        chunk.originalIndices,
        chunk.segmentObjectIds,
        chunk.segmentLayers,
        this.exclusion,
        chunk.maskedIndices,
      );
      const indexAttr = chunk.mesh.geometry.getIndex();
      if (indexAttr) indexAttr.needsUpdate = true;
    }
    if (this.ghost) {
      maskGhostLineIndices(
        this.ghost.originalIndices,
        this.ghost.vertexObjectIds,
        this.ghost.vertexZMm,
        this.layerZMm,
        this.exclusion,
        this.ghost.maskedIndices,
      );
      const indexAttr = this.ghost.lines.geometry.getIndex();
      if (indexAttr) indexAttr.needsUpdate = true;
    }
    this.rebuildHatchedCages();
  }

  applyTimeMachine(opts: {
    readonly cutoffChunkId: number | null;
    readonly cutoffIndexCount: number;
    readonly preWindowOnly: boolean;
    readonly ghostClipZMm: number | null;
    readonly slicePlaneZMm: number | null;
  }): void {
    for (const chunk of this.chunks.values()) {
      let drawCount = chunk.indexCount;
      if (opts.preWindowOnly) drawCount = 0;
      else if (opts.cutoffChunkId !== null) {
        if (chunk.chunkId < opts.cutoffChunkId) drawCount = chunk.indexCount;
        else if (chunk.chunkId === opts.cutoffChunkId) {
          drawCount = Math.min(chunk.indexCount, Math.max(0, opts.cutoffIndexCount));
        } else {
          drawCount = 0;
        }
      }
      chunk.mesh.geometry.setDrawRange(0, drawCount);
    }
    this.clipPlane.constant =
      opts.ghostClipZMm !== null ? opts.ghostClipZMm * 0.001 * this.worldScale + 0.0005 : Infinity;
    this.updateSlicePlane(opts.slicePlaneZMm);
  }

  stepFrame(headTempC: number, headCount: number, activeHead: number, nowS = performance.now() / 1e3): void {
    if (!this.group.visible) return;
    if (!this.timeline.sample(this.nozzlePosBuf, nowS)) return;
    this.updateToolheads(
      this.nozzlePosBuf[0],
      this.nozzlePosBuf[1],
      this.nozzlePosBuf[2],
      headTempC,
      headCount,
      activeHead,
    );
  }

  private updateToolheads(
    xMm: number,
    yMm: number,
    zMm: number,
    headTempC: number,
    headCount: number,
    activeHead: number,
  ): void {
    const count = Math.min(4, Math.max(1, Math.floor(headCount)));
    const active = Math.min(count - 1, Math.max(0, Math.floor(activeHead)));
    this.ensureToolheadMeshes(count);

    const [wx, wy, wz] = printerMmToWorld(xMm, yMm, zMm, this.bedCenterXMm, this.bedCenterYMm, this.worldScale);
    for (let i = 0; i < this.headProxies.length; i += 1) {
      const proxy = this.headProxies[i];
      if (i === active || count === 1) {
        proxy.position.set(wx, wy, wz);
      } else {
        const [dx, dy, dz] = printerMmToWorld(
          45 + i * 60,
          this.bedCenterYMm * 2 + 25,
          15,
          this.bedCenterXMm,
          this.bedCenterYMm,
          this.worldScale,
        );
        proxy.position.set(dx, dy, dz);
      }
    }
    if (this.heatHalo) {
      this.heatHalo.position.set(wx, wy + 0.0005 * this.worldScale, wz);
      this.haloMat.opacity = Math.min(0.75, Math.max(0, (headTempC - 60) / 170));
    }
  }

  private ensureToolheadMeshes(count: number): void {
    const colors = [0xff6b35, 0x3b9eff, 0x22c55e, 0xec4899];
    while (this.headProxies.length > count) {
      const m = this.headProxies.pop()!;
      this.group.remove(m);
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    while (this.headProxies.length < count) {
      const idx = this.headProxies.length;
      const cone = new THREE.ConeGeometry(0.007 * this.worldScale, 0.028 * this.worldScale, 10);
      // Point apex downward at local origin.
      cone.rotateX(Math.PI);
      cone.translate(0, 0.014 * this.worldScale, 0);
      const mat = new THREE.MeshBasicMaterial({ color: colors[idx % colors.length] });
      const mesh = new THREE.Mesh(cone, mat);
      mesh.name = `live-twin-head-${idx}`;
      mesh.raycast = NOOP_RAYCAST;
      this.group.add(mesh);
      this.headProxies.push(mesh);
    }
    if (!this.heatHalo) {
      const disc = new THREE.CircleGeometry(0.012 * this.worldScale, 16);
      disc.rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(disc, this.haloMat);
      mesh.name = 'live-twin-heat-halo';
      mesh.raycast = NOOP_RAYCAST;
      this.group.add(mesh);
      this.heatHalo = mesh;
    }
  }

  private updateSlicePlane(zMm: number | null): void {
    if (this.slicePlane) {
      this.group.remove(this.slicePlane);
      this.slicePlane.geometry.dispose();
      this.slicePlane = null;
    }
    if (zMm === null || !Number.isFinite(zMm)) return;
    const size = Math.max(this.bedCenterXMm, this.bedCenterYMm, 100) * 2 * 0.001 * this.worldScale;
    const geom = new THREE.PlaneGeometry(size, size);
    geom.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geom, this.sliceMat);
    mesh.position.set(0, zMm * 0.001 * this.worldScale, 0);
    mesh.name = 'live-twin-slice-plane';
    mesh.raycast = NOOP_RAYCAST;
    this.group.add(mesh);
    this.slicePlane = mesh;
  }

  private rebuildHatchedCages(): void {
    if (this.hatchedCage) {
      this.group.remove(this.hatchedCage);
      this.hatchedCage.geometry.dispose();
      this.hatchedCage = null;
    }
    const prisms = this.prismData;
    if (!prisms || !this.exclusion.hasUnknownStopLayer()) return;

    const pts: number[] = [];
    for (let t = 0; t < prisms.triangleObjectIds.length; t += 1) {
      const objId = prisms.triangleObjectIds[t];
      if (!this.exclusion.isExcluded(objId) || this.exclusion.stopLayers[objId] !== 0) continue;
      const i0 = prisms.indices[t * 3] * 3;
      const i1 = prisms.indices[t * 3 + 1] * 3;
      const i2 = prisms.indices[t * 3 + 2] * 3;
      const edges: [number, number][] = [
        [i0, i1],
        [i1, i2],
        [i2, i0],
      ];
      for (const [a, b] of edges) {
        const pa = printerMmToWorld(
          prisms.vertices[a],
          prisms.vertices[a + 1],
          prisms.vertices[a + 2],
          this.bedCenterXMm,
          this.bedCenterYMm,
          this.worldScale,
        );
        const pb = printerMmToWorld(
          prisms.vertices[b],
          prisms.vertices[b + 1],
          prisms.vertices[b + 2],
          this.bedCenterXMm,
          this.bedCenterYMm,
          this.worldScale,
        );
        pts.push(pa[0], pa[1], pa[2], pb[0], pb[1], pb[2]);
      }
    }
    if (pts.length === 0) return;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pts), 3));
    const lines = new THREE.LineSegments(geom, this.cageMat);
    lines.name = 'live-twin-hatched-cage';
    lines.raycast = NOOP_RAYCAST;
    this.group.add(lines);
    this.hatchedCage = lines;
  }

  private clearGhost(): void {
    if (!this.ghost) return;
    this.group.remove(this.ghost.lines);
    this.ghost.lines.geometry.dispose();
    this.ghost = null;
  }

  clearGeometry(): void {
    this.clearGhost();
    for (const chunkId of [...this.chunks.keys()]) this.evictRibbonChunk(chunkId);
    if (this.hatchedCage) {
      this.group.remove(this.hatchedCage);
      this.hatchedCage.geometry.dispose();
      this.hatchedCage = null;
    }
    if (this.slicePlane) {
      this.group.remove(this.slicePlane);
      this.slicePlane.geometry.dispose();
      this.slicePlane = null;
    }
    this.prismData = null;
    this.exclusion.clear();
    this.timeline.reset();
  }

  dispose(): void {
    this.clearGeometry();
    for (const m of this.headProxies) {
      this.group.remove(m);
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    this.headProxies.length = 0;
    if (this.heatHalo) {
      this.group.remove(this.heatHalo);
      this.heatHalo.geometry.dispose();
      this.heatHalo = null;
    }
    this.ribbonMat.dispose();
    this.ghostMat.dispose();
    this.cageMat.dispose();
    this.sliceMat.dispose();
    this.haloMat.dispose();
    this.group.removeFromParent();
  }
}
