import type { GcodeArtifactSummary } from './GcodeArtifactSummary';
import type { WaveScanReport } from './waveGcodeScan';
import type { GcodeInspectionState } from './GcodeInspectionModel';
import type { GcodePreviewProjection } from './GcodePreviewModel';
import type {
  GcodePreviewSessionSource,
  GcodePreviewViewPatch,
  GcodePreviewViewState,
  GcodePreviewWindowState,
} from './GcodePreviewSession';
import type { RichGcodeModel, RichGcodeParseOptions } from './RichGcodeModel';

export type PreviewAdapter = 'rust' | 'typescript';
export type PreviewWorkerRequest = {
  readonly version: 5;
  readonly id: number;
} & (
  | {
      readonly type: 'open';
      readonly adapter: PreviewAdapter;
      readonly gcode: string;
      readonly source: GcodePreviewSessionSource;
      readonly options?: RichGcodeParseOptions;
    }
  | { readonly type: 'view'; readonly patch: GcodePreviewViewPatch }
  | { readonly type: 'twinPlanOpen'; readonly planId: number; readonly fileSize: number }
  | { readonly type: 'twinPlanPush'; readonly planId: number; readonly bytes: Uint8Array }
  | { readonly type: 'twinPlanFinish'; readonly planId: number }
  | {
      readonly type: 'twinPlanQueryLive';
      readonly planId: number;
      readonly filePosition: number;
      readonly printDurationS: number;
      readonly progress: number;
      readonly speedFactor: number;
      readonly activeToolMapJson: string;
    }
  | { readonly type: 'twinPlanLayerAtFilament'; readonly planId: number; readonly filamentUsedMm: number }
  | { readonly type: 'twinPlanClose'; readonly planId: number }
  | { readonly type: 'twinSessionOpen'; readonly planId: number; readonly paletteJson: string }
  | { readonly type: 'twinSessionSetPalette'; readonly sessionId: number; readonly paletteJson: string }
  | { readonly type: 'twinSessionAdvance'; readonly sessionId: number; readonly cursorJson: string }
  | {
      readonly type: 'twinSessionPushWindow';
      readonly sessionId: number;
      readonly startByte: number;
      readonly chunk: ArrayBuffer;
    }
  | { readonly type: 'twinSessionLayerCutoff'; readonly sessionId: number; readonly targetLayer: number }
  | {
      readonly type: 'twinGetPacket';
      readonly handleId: number;
      readonly kind: 'ghost' | 'prisms' | 'ribbonChunk';
      readonly chunkId?: number;
      readonly maxVerts?: number;
    }
  | {
      readonly type: 'twinPickPrism';
      readonly sessionId: number;
      readonly rayOrigin: readonly [number, number, number];
      readonly rayDir: readonly [number, number, number];
    }
  | { readonly type: 'twinSessionClose'; readonly sessionId: number }
  | { readonly type: 'twinExportOpen'; readonly paletteJson: string; readonly maxSegments: number }
  | { readonly type: 'twinExportPush'; readonly chunk: ArrayBuffer }
  | { readonly type: 'twinExportFinish' }
  | { readonly type: 'twinExportGetChunk'; readonly chunkIndex: number }
  | { readonly type: 'twinExportClose' }
);

export interface PreviewWorkerSnapshot {
  readonly adapter: PreviewAdapter;
  readonly model: RichGcodeModel;
  readonly view: GcodePreviewViewState;
  readonly layerBounds: readonly [number, number];
  readonly window?: GcodePreviewWindowState;
  readonly notice?: string;
  readonly summary?: GcodeArtifactSummary;
  readonly waveScan?: WaveScanReport;
  readonly projection: GcodePreviewProjection;
  readonly inspection: GcodeInspectionState;
}
export type PreviewWorkerResponse = { readonly version: 5; readonly id: number } & (
  | { readonly type: 'ready'; readonly snapshot: PreviewWorkerSnapshot }
  | { readonly type: 'error'; readonly message: string }
  | { readonly type: 'twinAck'; readonly handle?: number }
  | { readonly type: 'twinJson'; readonly json: string }
  | { readonly type: 'twinInt'; readonly value: number }
  | { readonly type: 'twinPacket'; readonly buffer: ArrayBuffer | null }
  | { readonly type: 'twinError'; readonly message: string }
);

/** Unique owned buffers, including subarray backing stores; never clone G-code text back. */
export function previewTransferBuffers(value: unknown): ArrayBuffer[] {
  const buffers = new Set<ArrayBuffer>();
  const visit = (entry: unknown): void => {
    if (!entry || typeof entry !== 'object') return;
    if (ArrayBuffer.isView(entry)) {
      if (entry.buffer instanceof ArrayBuffer) buffers.add(entry.buffer);
    } else if (Array.isArray(entry)) entry.forEach(visit);
    else Object.values(entry).forEach(visit);
  };
  visit(value);
  return [...buffers];
}
