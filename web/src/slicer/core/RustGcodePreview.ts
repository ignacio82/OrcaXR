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
