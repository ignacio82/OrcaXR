import initialize, { core_info, GcodeSession } from '../../../../core/browser/orcaxr_core.js';
import * as coreModule from '../../../../core/browser/orcaxr_core.js';
import { CORE_BROWSER_ASSET } from '../../../../core/browser/asset';
import { checkCoreHandshake, fetchCoreAsset } from './CoreAsset';
import { GcodePreviewController, type GcodePreviewSessionSource } from '../GcodePreviewController';
import { CoreGcodeSource } from './CoreGcodeSource';
import type { GcodeSourceOptions } from './GcodeRequests';
import type { GcodeArtifactSummary } from '../GcodeArtifactSummary';
import { scanWaveOverhangGcodeTs, type WaveScanReport } from '../waveGcodeScan';

export { checkCoreHandshake, fetchCoreAsset } from './CoreAsset';

export interface RustLivePrintPlanHandle {
  push(bytes: Uint8Array): void;
  finish(): string;
  queryLive(
    filePosition: number,
    printDurationS: number,
    progress: number,
    speedFactor: number,
    activeToolMapJson: string,
  ): string;
  layerAtFilamentMm(filamentUsedMm: number): number;
  prepareGhost?(maxVerts: number): Uint8Array;
  prepareExcludePrisms?(): Uint8Array;
  close(): void;
  free?(): void;
}

export interface RustTwinSessionHandle {
  setPalette(paletteJson: string): void;
  advance(cursorJson: string): string;
  pushWindow(startByte: number, chunk: Uint8Array): void;
  layerCutoff(targetLayer: number): string;
  prepareGhost(maxVerts: number): Uint8Array;
  prepareExcludePrisms(): Uint8Array;
  prepareRibbonChunk(chunkId: number): Uint8Array;
  pickPrism(rayOrigin: Float32Array, rayDir: Float32Array): number;
  close(): void;
  free?(): void;
}

export interface RustTwinExporterHandle {
  push(bytes: Uint8Array): void;
  finish(): number;
  takeChunk(chunkIndex: number): Uint8Array | undefined;
  close(): void;
  free?(): void;
}

let coreInitPromise: Promise<void> | undefined;

export async function ensureRustCoreReady(): Promise<void> {
  if (!coreInitPromise) {
    coreInitPromise = (async () => {
      const base = new URL(import.meta.env.BASE_URL, globalThis.location.origin);
      await fetchCoreAsset(CORE_BROWSER_ASSET.manifest, base);
      const bytes = await fetchCoreAsset(CORE_BROWSER_ASSET.wasm, base);
      await initialize({ module_or_path: bytes });
      checkCoreHandshake(core_info());
    })();
  }
  await coreInitPromise;
}

export async function createRustLivePrintPlan(fileSize: number): Promise<RustLivePrintPlanHandle> {
  await ensureRustCoreReady();
  const Ctor = (coreModule as unknown as { LivePrintPlan?: new (size: number) => RustLivePrintPlanHandle })
    .LivePrintPlan;
  if (!Ctor) throw new Error('LivePrintPlan is unavailable in this core WASM build.');
  return new Ctor(fileSize);
}

export async function createRustTwinSession(
  plan: RustLivePrintPlanHandle,
  paletteJson: string,
): Promise<RustTwinSessionHandle> {
  await ensureRustCoreReady();
  const Ctor = (
    coreModule as unknown as {
      TwinSession?: { fromPlan(plan: RustLivePrintPlanHandle, paletteJson: string): RustTwinSessionHandle };
    }
  ).TwinSession;
  if (!Ctor?.fromPlan) throw new Error('TwinSession is unavailable in this core WASM build.');
  return Ctor.fromPlan(plan, paletteJson);
}

export async function createRustTwinExporter(
  paletteJson: string,
  maxSegments: number,
): Promise<RustTwinExporterHandle> {
  await ensureRustCoreReady();
  const Ctor = (
    coreModule as unknown as {
      TwinExporter?: new (paletteJson: string, maxSegments: number) => RustTwinExporterHandle;
    }
  ).TwinExporter;
  if (!Ctor) throw new Error('TwinExporter is unavailable in this core WASM build.');
  return new Ctor(paletteJson, maxSegments);
}

/** The preview over the shared core, and what the artifact states about
 * itself, from the same sealed source; none when the statement is past the
 * metadata bound. */
export async function createRustGcodePreview(
  gcode: string,
  source: GcodePreviewSessionSource,
  options: GcodeSourceOptions = {},
): Promise<{
  readonly preview: GcodePreviewController;
  readonly summary?: GcodeArtifactSummary;
  readonly waveScan?: WaveScanReport;
}> {
  await ensureRustCoreReady();
  const owner = new CoreGcodeSource(GcodeSession, gcode, options);
  try {
    const index = { ...owner.index, entries: [...owner.entries()] };
    let summary: GcodeArtifactSummary | undefined;
    try {
      summary = owner.summary().summary;
    } catch (error) {
      // wasm-bindgen throws the core's refusal code as a string.
      if (error !== 'resource_limit') throw error;
    }
    let waveScan: WaveScanReport | undefined;
    try {
      waveScan = owner.waveScan() ?? scanWaveOverhangGcodeTs(gcode);
    } catch (error) {
      if (error !== 'resource_limit' && error !== 'cancelled') throw error;
    }
    const preview = GcodePreviewController.fromComputation(
      index,
      (window) => owner.openWindow(window),
      source,
      () => owner.dispose(),
    );
    return { preview, summary, waveScan };
  } catch (error) {
    owner.dispose();
    throw error;
  }
}
