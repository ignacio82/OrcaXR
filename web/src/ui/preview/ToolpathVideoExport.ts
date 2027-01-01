/**
 * Dynamically imported offscreen growth-video exporter for Web (Wave 5 Item 31).
 *
 * Streams raw G-code bytes (`Blob` / `File` / `Uint8Array`) into a transient
 * worker spawned via `createGcodeWorker()` (`twinExport*` protocol v5), renders
 * beveled `OXTW` v1 `kind = 2` ribbon chunks directly into a dedicated hidden
 * portrait `<canvas>` owned by a transient `THREE.WebGLRenderer`, captures via
 * `canvas.captureStream(30)` + `MediaRecorder`, and tears down every worker,
 * GPU buffer, and `WEBGL_lose_context` handle inside `finally`.
 */
import * as THREE from 'three';
import {
  LIVE_TWIN_HEADER_BYTES,
  LIVE_TWIN_KIND,
  LIVE_TWIN_OFFSETS,
  LIVE_TWIN_STRIDE,
} from '../../../../contracts/generated/live-twin-layout';
import type { PreviewWorkerRequest, PreviewWorkerResponse } from '../../slicer/GcodePreviewWorkerProtocol';

export const WEB_VIDEO_MAX_DURATION_S = 10;
export const WEB_VIDEO_MAX_BYTES = 50 * 1024 * 1024;
export const WEB_VIDEO_DEFAULT_MAX_SEGMENTS = 120_000;
const EXPORT_PUSH_CHUNK_BYTES = 256 * 1024;

export const VIDEO_MIME_CANDIDATES = [
  'video/mp4;codecs=avc1',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
] as const;

export interface GrowthVideoExportOptions {
  readonly source: Blob | Uint8Array;
  readonly filenameBase: string;
  readonly paletteJson?: string;
  readonly maxSegments?: number;
  readonly bedCenterXMm?: number;
  readonly bedCenterYMm?: number;
  readonly fps?: number;
  readonly growthSeconds?: number;
  readonly holdSeconds?: number;
  readonly yawRadPerSec?: number;
  readonly preferredWidth?: number;
  readonly preferredHeight?: number;
  readonly fallbackWidth?: number;
  readonly fallbackHeight?: number;
  readonly createWorker?: () => Worker;
  readonly signal?: AbortSignal;
  readonly onProgress?: (fraction: number, statusMessage: string) => void;
}

export interface GrowthVideoExportOutcome {
  readonly blob: Blob;
  readonly mimeType: string;
  readonly filename: string;
  readonly width: number;
  readonly height: number;
  readonly frameCount: number;
}

// 256-entry sRGB -> linear float32 LUT matching LiveTwinSurface.ts (a = 1.0).
const SRGB_TO_LINEAR_LUT = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LINEAR_LUT[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function negotiateVideoMime(
  isTypeSupported: (mime: string) => boolean = (m) =>
    typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function'
      ? MediaRecorder.isTypeSupported(m)
      : false,
): string | null {
  for (const candidate of VIDEO_MIME_CANDIDATES) {
    if (isTypeSupported(candidate)) return candidate;
  }
  return null;
}

export function videoExtensionForMime(mime: string): 'mp4' | 'webm' {
  return mime.toLowerCase().startsWith('video/mp4') ? 'mp4' : 'webm';
}

export function selectWebExportSize(
  preferredWidth = 1072,
  preferredHeight = 1344,
  fallbackWidth = 720,
  fallbackHeight = 896,
  maxTextureSize = 4096,
): readonly [number, number] {
  if (preferredWidth <= maxTextureSize && preferredHeight <= maxTextureSize) {
    return [preferredWidth, preferredHeight];
  }
  return [fallbackWidth, fallbackHeight];
}

export function growthExportFraction(frameIndex: number, fps: number, growthSeconds: number): number {
  const growthFrames = Math.max(1, Math.round(fps * growthSeconds));
  return Math.max(0, Math.min(1, frameIndex / growthFrames));
}

export function visibleIndicesPerExportChunk(chunkSegments: readonly number[], fraction: number): number[] {
  const total = chunkSegments.reduce((acc, n) => acc + n, 0);
  let remaining = Math.max(0, Math.min(total, Math.round(total * Math.max(0, Math.min(1, fraction)))));
  return chunkSegments.map((count) => {
    const segs = Math.min(count, remaining);
    remaining -= segs;
    return segs * LIVE_TWIN_STRIDE.ribbonIndicesPerSegment;
  });
}

function defaultCreateGcodeWorker(): Worker {
  return new Worker(new URL('../../slicer/gcodePreview.worker.ts', import.meta.url), { type: 'module' });
}

interface UploadedWebChunk {
  readonly mesh: THREE.Mesh;
  readonly geometry: THREE.BufferGeometry;
  readonly segmentCount: number;
}

function buildRibbonMesh(
  buffer: ArrayBuffer,
  material: THREE.MeshBasicMaterial,
  bedCenterXMm: number,
  bedCenterYMm: number,
): { chunk: UploadedWebChunk; bounds: THREE.Box3 } | null {
  if (buffer.byteLength < LIVE_TWIN_HEADER_BYTES) return null;
  const view = new DataView(buffer);
  if (view.getUint16(LIVE_TWIN_OFFSETS.kind, true) !== LIVE_TWIN_KIND.ribbonChunk) return null;
  const vCount = view.getUint32(LIVE_TWIN_OFFSETS.vertexCount, true);
  const iCount = view.getUint32(LIVE_TWIN_OFFSETS.indexCount, true);
  const sCount = view.getUint32(LIVE_TWIN_OFFSETS.segmentCount, true);
  if (vCount === 0 || iCount === 0 || sCount === 0) return null;

  const positions = new Float32Array(vCount * 3);
  const colors = new Float32Array(vCount * 3);
  const bounds = new THREE.Box3();
  const pt = new THREE.Vector3();
  let off: number = LIVE_TWIN_HEADER_BYTES;
  for (let v = 0; v < vCount; v++) {
    const xMm = view.getFloat32(off, true);
    const yMm = view.getFloat32(off + 4, true);
    const zMm = view.getFloat32(off + 8, true);
    const r = view.getUint8(off + 12);
    const g = view.getUint8(off + 13);
    const b = view.getUint8(off + 14);
    const wx = (xMm - bedCenterXMm) * 0.001;
    const wy = zMm * 0.001;
    const wz = -(yMm - bedCenterYMm) * 0.001;
    positions[v * 3] = wx;
    positions[v * 3 + 1] = wy;
    positions[v * 3 + 2] = wz;
    colors[v * 3] = SRGB_TO_LINEAR_LUT[r];
    colors[v * 3 + 1] = SRGB_TO_LINEAR_LUT[g];
    colors[v * 3 + 2] = SRGB_TO_LINEAR_LUT[b];
    pt.set(wx, wy, wz);
    bounds.expandByPoint(pt);
    off += LIVE_TWIN_STRIDE.ribbonVertex;
  }

  const idxStart = LIVE_TWIN_HEADER_BYTES + vCount * LIVE_TWIN_STRIDE.ribbonVertex;
  const indices = new Uint16Array(iCount);
  for (let i = 0; i < iCount; i++) {
    indices[i] = view.getUint16(idxStart + i * 2, true);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.setDrawRange(0, 0);

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return { chunk: { mesh, geometry, segmentCount: sCount }, bounds };
}

/**
 * Runs a complete offscreen Web growth-video export and returns the recorded
 * `Blob` + suggested filename. Disposes the transient worker, Three.js
 * `WebGLRenderer`, and WebGL context strictly inside `finally`.
 */
export async function exportGrowthVideo(options: GrowthVideoExportOptions): Promise<GrowthVideoExportOutcome> {
  const mimeType = negotiateVideoMime();
  if (!mimeType) {
    throw new Error('This browser does not support MediaRecorder video export.');
  }
  const fps = Math.max(15, Math.min(60, options.fps ?? 30));
  const growthSeconds = Math.max(1, Math.min(8, options.growthSeconds ?? 8));
  const holdSeconds = Math.max(0, Math.min(WEB_VIDEO_MAX_DURATION_S - growthSeconds, options.holdSeconds ?? 2));
  const totalSeconds = Math.min(WEB_VIDEO_MAX_DURATION_S, growthSeconds + holdSeconds);
  const totalFrames = Math.max(1, Math.round(totalSeconds * fps));
  const yawRadPerSec = options.yawRadPerSec ?? 0.16;
  const bedCenterXMm = options.bedCenterXMm ?? 135;
  const bedCenterYMm = options.bedCenterYMm ?? 135;

  const worker = (options.createWorker ?? defaultCreateGcodeWorker)();
  let seq = 0;
  const callWorker = (
    payload: Omit<PreviewWorkerRequest, 'version' | 'id'>,
    transfer: Transferable[] = [],
  ): Promise<PreviewWorkerResponse> =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const onMessage = (ev: MessageEvent<PreviewWorkerResponse>): void => {
        const msg = ev.data;
        if (msg?.version !== 5 || msg.id !== id) return;
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        if (msg.type === 'twinError' || msg.type === 'error') {
          reject(new Error(msg.message));
        } else {
          resolve(msg);
        }
      };
      const onError = (ev: ErrorEvent): void => {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        reject(new Error(ev.message || 'Growth video worker failed.'));
      };
      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);
      worker.postMessage({ version: 5, id, ...payload } as PreviewWorkerRequest, transfer);
    });

  let renderer: THREE.WebGLRenderer | null = null;
  let material: THREE.MeshBasicMaterial | null = null;
  const uploaded: UploadedWebChunk[] = [];
  let hiddenAbort = false;
  const onVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.hidden) {
      hiddenAbort = true;
    }
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  try {
    options.onProgress?.(0.02, 'Preparing toolpath ribbons… Keep tab visible');
    await callWorker({
      type: 'twinExportOpen',
      paletteJson: options.paletteJson ?? '{}',
      maxSegments: options.maxSegments ?? WEB_VIDEO_DEFAULT_MAX_SEGMENTS,
    } as Omit<PreviewWorkerRequest, 'version' | 'id'>);

    if (options.source instanceof Uint8Array) {
      for (let off = 0; off < options.source.byteLength; off += EXPORT_PUSH_CHUNK_BYTES) {
        if (options.signal?.aborted || hiddenAbort) throw new Error('Growth video export cancelled.');
        const slice = options.source.subarray(off, Math.min(options.source.byteLength, off + EXPORT_PUSH_CHUNK_BYTES));
        const copy = new Uint8Array(slice.byteLength);
        copy.set(slice);
        await callWorker(
          { type: 'twinExportPush', chunk: copy.buffer } as Omit<PreviewWorkerRequest, 'version' | 'id'>,
          [copy.buffer],
        );
      }
    } else {
      const size = options.source.size;
      for (let off = 0; off < size; off += EXPORT_PUSH_CHUNK_BYTES) {
        if (options.signal?.aborted || hiddenAbort) throw new Error('Growth video export cancelled.');
        const chunkBuf = await options.source.slice(off, Math.min(size, off + EXPORT_PUSH_CHUNK_BYTES)).arrayBuffer();
        await callWorker({ type: 'twinExportPush', chunk: chunkBuf } as Omit<PreviewWorkerRequest, 'version' | 'id'>, [
          chunkBuf,
        ]);
      }
    }

    const fin = await callWorker({ type: 'twinExportFinish' } as Omit<PreviewWorkerRequest, 'version' | 'id'>);
    const chunkCount = fin.type === 'twinInt' ? fin.value : 0;
    if (chunkCount <= 0) {
      throw new Error('No extrusions found in this G-code file.');
    }

    const chunkBuffers: ArrayBuffer[] = [];
    for (let i = 0; i < chunkCount; i++) {
      if (options.signal?.aborted || hiddenAbort) throw new Error('Growth video export cancelled.');
      const res = await callWorker({
        type: 'twinExportGetChunk',
        chunkIndex: i,
      } as Omit<PreviewWorkerRequest, 'version' | 'id'>);
      if (res.type === 'twinPacket' && res.buffer) {
        chunkBuffers.push(res.buffer);
      }
    }
    await callWorker({ type: 'twinExportClose' } as Omit<PreviewWorkerRequest, 'version' | 'id'>);

    const canvas = document.createElement('canvas');
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      preserveDrawingBuffer: false,
    });
    const maxTex = renderer.capabilities.maxTextureSize || 4096;
    const [width, height] = selectWebExportSize(
      options.preferredWidth ?? 1072,
      options.preferredHeight ?? 1344,
      options.fallbackWidth ?? 720,
      options.fallbackHeight ?? 896,
      maxTex,
    );
    canvas.width = width;
    canvas.height = height;
    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);
    renderer.setClearColor(0x0e1116, 1);

    const scene = new THREE.Scene();
    material = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
    const worldBounds = new THREE.Box3();
    for (const buf of chunkBuffers) {
      const built = buildRibbonMesh(buf, material, bedCenterXMm, bedCenterYMm);
      if (!built) continue;
      uploaded.push(built.chunk);
      worldBounds.union(built.bounds);
      scene.add(built.chunk.mesh);
    }
    if (uploaded.length === 0) {
      throw new Error('No renderable ribbon chunks produced.');
    }

    const center = new THREE.Vector3();
    const sizeVec = new THREE.Vector3();
    worldBounds.getCenter(center);
    worldBounds.getSize(sizeVec);
    const diag = Math.max(0.06, sizeVec.length());
    const radius = diag * 1.45;
    const camera = new THREE.PerspectiveCamera(38, width / height, 0.005, Math.max(5, diag * 20));

    const stream = canvas.captureStream(fps);
    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: width >= 1000 ? 8_000_000 : 4_500_000,
    });
    const recordedChunks: Blob[] = [];
    let recordedBytes = 0;
    let byteCapExceeded = false;
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        recordedBytes += ev.data.size;
        if (recordedBytes > WEB_VIDEO_MAX_BYTES) {
          byteCapExceeded = true;
          if (recorder.state === 'recording') recorder.stop();
          return;
        }
        recordedChunks.push(ev.data);
      }
    };
    const stopped = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
    });
    recorder.start(250);

    const segCounts = uploaded.map((c) => c.segmentCount);
    const frameIntervalMs = 1000 / fps;
    for (let frame = 0; frame < totalFrames; frame++) {
      if (options.signal?.aborted || hiddenAbort || byteCapExceeded) {
        if (recorder.state === 'recording') recorder.stop();
        await stopped;
        throw new Error(
          byteCapExceeded
            ? 'Growth video exceeded the 50 MB web export limit.'
            : hiddenAbort
              ? 'Growth video export stopped because the tab became hidden.'
              : 'Growth video export cancelled.',
        );
      }
      const frac = growthExportFraction(frame, fps, growthSeconds);
      const counts = visibleIndicesPerExportChunk(segCounts, frac);
      for (let i = 0; i < uploaded.length; i++) {
        uploaded[i].geometry.setDrawRange(0, counts[i]);
      }
      const tSec = frame / fps;
      const yaw = 0.65 + tSec * yawRadPerSec;
      const horiz = radius * Math.cos(Math.PI * 0.22);
      camera.position.set(
        center.x + horiz * Math.sin(yaw),
        center.y + radius * Math.sin(Math.PI * 0.22),
        center.z + horiz * Math.cos(yaw),
      );
      camera.lookAt(center);
      renderer.render(scene, camera);

      options.onProgress?.(
        0.1 + 0.85 * ((frame + 1) / totalFrames),
        `Rendering growth video (${Math.round(((frame + 1) / totalFrames) * 100)}%) — Keep tab visible`,
      );
      await new Promise<void>((resolve) => setTimeout(resolve, frameIntervalMs));
    }

    if (recorder.state === 'recording') recorder.stop();
    await stopped;
    stream.getTracks().forEach((track) => track.stop());

    const blob = new Blob(recordedChunks, { type: mimeType });
    const ext = videoExtensionForMime(mimeType);
    const safeBase = options.filenameBase.replace(/[^A-Za-z0-9._-]/g, '_').replace(/\.gcode$/i, '');
    return {
      blob,
      mimeType,
      filename: `${safeBase || 'orcaxr_print'}_growth.${ext}`,
      width,
      height,
      frameCount: totalFrames,
    };
  } finally {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    for (const item of uploaded) {
      item.geometry.dispose();
    }
    material?.dispose();
    if (renderer) {
      try {
        const gl = renderer.getContext();
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      } catch {
        // ignore WebGL teardown failures in headless/lost-context environments
      }
      renderer.dispose();
    }
    worker.terminate();
  }
}

export function triggerGrowthVideoDownload(outcome: GrowthVideoExportOutcome): void {
  const url = URL.createObjectURL(outcome.blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = outcome.filename;
  link.rel = 'noopener';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Runs end-to-end growth video export from raw G-code text and triggers browser download. */
export async function exportAndDownloadGrowthVideo(
  gcode: string,
  onStatus: (message: string) => void,
): Promise<GrowthVideoExportOutcome> {
  const outcome = await exportGrowthVideo({
    source: new Blob([gcode], { type: 'text/plain' }),
    filenameBase: 'orcaxr_print',
    onProgress: (_frac, msg) => onStatus(msg),
  });
  triggerGrowthVideoDownload(outcome);
  return outcome;
}
