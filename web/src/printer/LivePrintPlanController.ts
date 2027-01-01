/**
 * Dynamically imported live-printer worker controller for single-pass
 * `LivePrintPlan` building and live ETA / upcoming-tool-change queries.
 *
 * Keeps `WorkerGcodePreviewSession` out of the main entry bundle by running
 * over the shared `gcodePreview.worker.ts` `v3` protocol.
 */
import { createGcodeWorker, type PreviewWorkerPort } from '../slicer/WorkerGcodePreviewSession';
import type { PreviewWorkerRequest, PreviewWorkerResponse } from '../slicer/GcodePreviewWorkerProtocol';
import type { ToolHeadMappingEntry } from './PrintJobStatus';

export interface LivePlanObjectSummary {
  readonly id: number;
  readonly name: string;
  readonly polygon: readonly (readonly [number, number])[];
  readonly minZ: number;
  readonly maxZ: number;
}

export interface LivePrintPlanSummary {
  readonly totalLayers: number;
  readonly totalFilamentMm: number;
  readonly perToolFilamentMm: readonly number[];
  readonly perToolFilamentG?: readonly number[];
  readonly layerZMm: readonly number[];
  readonly progressSegments: readonly number[];
  readonly objects: readonly LivePlanObjectSummary[];
  readonly warnings: readonly string[];
}

export interface UpcomingToolChange {
  readonly physicalHead: number;
  readonly layer: number;
  readonly etaS: number | null;
}

export interface LivePlanQueryResult {
  readonly etaS: number | null;
  readonly etaSource: 'm73' | 'filament' | 'progress' | 'none';
  readonly upcomingToolChanges: readonly UpcomingToolChange[];
}

interface PendingCall {
  readonly resolve: (response: PreviewWorkerResponse) => void;
  readonly reject: (error: Error) => void;
}

export class LivePrintPlanController {
  private worker: PreviewWorkerPort | null = null;
  private nextRequestId = 1;
  private nextPlanId = 1;
  private readonly pending = new Map<number, PendingCall>();
  private disposed = false;

  constructor(private readonly workerFactory: () => PreviewWorkerPort = createGcodeWorker) {}

  private ensureWorker(): PreviewWorkerPort {
    if (this.disposed) throw new Error('LivePrintPlanController has been disposed.');
    if (!this.worker) {
      const worker = this.workerFactory();
      worker.onmessage = (event) => this.onMessage(event.data);
      worker.onerror = () => this.failAll(new Error('Live print plan worker crashed.'));
      worker.onmessageerror = () => this.failAll(new Error('Live print plan worker returned unreadable data.'));
      this.worker = worker;
    }
    return this.worker;
  }

  private onMessage(response: PreviewWorkerResponse): void {
    if (response?.version !== 4 || !Number.isSafeInteger(response.id)) return;
    const call = this.pending.get(response.id);
    if (!call) return;
    this.pending.delete(response.id);
    if (response.type === 'twinError' || response.type === 'error') {
      call.reject(new Error(response.message));
    } else {
      call.resolve(response);
    }
  }

  private failAll(error: Error): void {
    const old = this.worker;
    this.worker = null;
    try {
      old?.terminate();
    } catch {
      // ignore
    }
    for (const call of this.pending.values()) call.reject(error);
    this.pending.clear();
  }

  private call(request: PreviewWorkerRequest, transfer?: Transferable[]): Promise<PreviewWorkerResponse> {
    const worker = this.ensureWorker();
    return new Promise((resolve, reject) => {
      this.pending.set(request.id, { resolve, reject });
      try {
        worker.postMessage(request, transfer);
      } catch (error) {
        this.pending.delete(request.id);
        reject(error instanceof Error ? error : new Error('Failed to post message to live print plan worker.'));
      }
    });
  }

  async openPlan(fileSize: number): Promise<number> {
    const planId = this.nextPlanId++;
    const id = this.nextRequestId++;
    await this.call({
      version: 4,
      id,
      type: 'twinPlanOpen',
      planId,
      fileSize: Number.isFinite(fileSize) && fileSize >= 0 ? Math.floor(fileSize) : 0,
    });
    return planId;
  }

  async pushChunk(planId: number, bytes: Uint8Array, transferBuffer = false): Promise<void> {
    if (bytes.byteLength === 0) return;
    const id = this.nextRequestId++;
    const payload = transferBuffer ? bytes : new Uint8Array(bytes);
    const transfer =
      payload.buffer instanceof ArrayBuffer &&
      payload.byteOffset === 0 &&
      payload.byteLength === payload.buffer.byteLength
        ? [payload.buffer]
        : undefined;
    await this.call({ version: 4, id, type: 'twinPlanPush', planId, bytes: payload }, transfer);
  }

  async finishPlan(planId: number): Promise<LivePrintPlanSummary> {
    const id = this.nextRequestId++;
    const res = await this.call({ version: 4, id, type: 'twinPlanFinish', planId });
    if (res.type !== 'twinJson') throw new Error('Unexpected worker response for twinPlanFinish.');
    return JSON.parse(res.json) as LivePrintPlanSummary;
  }

  async queryLive(
    planId: number,
    params: {
      readonly filePosition: number;
      readonly printDurationS: number;
      readonly progress: number;
      readonly speedFactor: number;
      readonly activeToolMap?: readonly ToolHeadMappingEntry[];
    },
  ): Promise<LivePlanQueryResult> {
    const id = this.nextRequestId++;
    const activeToolMapJson =
      params.activeToolMap && params.activeToolMap.length > 0 ? JSON.stringify(params.activeToolMap) : '[]';
    const res = await this.call({
      version: 4,
      id,
      type: 'twinPlanQueryLive',
      planId,
      filePosition: params.filePosition,
      printDurationS: params.printDurationS,
      progress: params.progress,
      speedFactor: params.speedFactor,
      activeToolMapJson,
    });
    if (res.type !== 'twinJson') throw new Error('Unexpected worker response for twinPlanQueryLive.');
    return JSON.parse(res.json) as LivePlanQueryResult;
  }

  async layerAtFilamentMm(planId: number, filamentUsedMm: number): Promise<number> {
    const id = this.nextRequestId++;
    const res = await this.call({
      version: 4,
      id,
      type: 'twinPlanLayerAtFilament',
      planId,
      filamentUsedMm,
    });
    if (res.type !== 'twinInt') throw new Error('Unexpected worker response for twinPlanLayerAtFilament.');
    return res.value;
  }

  async closePlan(planId: number): Promise<void> {
    if (!this.worker || this.disposed) return;
    const id = this.nextRequestId++;
    try {
      await this.call({ version: 4, id, type: 'twinPlanClose', planId });
    } catch {
      // Best-effort cleanup on close.
    }
  }

  // --- Wave 4 TwinSession RPCs sharing the same dedicated live-printer worker ---

  async openTwinSession(planId: number, paletteJson: string): Promise<number> {
    const id = this.nextRequestId++;
    const res = await this.call({ version: 4, id, type: 'twinSessionOpen', planId, paletteJson });
    if (res.type !== 'twinAck' || typeof res.handle !== 'number') {
      throw new Error('Unexpected worker response for twinSessionOpen.');
    }
    return res.handle;
  }

  async setTwinPalette(sessionId: number, paletteJson: string): Promise<void> {
    const id = this.nextRequestId++;
    await this.call({ version: 4, id, type: 'twinSessionSetPalette', sessionId, paletteJson });
  }

  async advanceTwinSession(sessionId: number, cursorJson: string): Promise<string> {
    const id = this.nextRequestId++;
    const res = await this.call({ version: 4, id, type: 'twinSessionAdvance', sessionId, cursorJson });
    if (res.type !== 'twinJson') throw new Error('Unexpected worker response for twinSessionAdvance.');
    return res.json;
  }

  async pushTwinWindow(sessionId: number, startByte: number, chunk: ArrayBuffer): Promise<void> {
    const id = this.nextRequestId++;
    await this.call({ version: 4, id, type: 'twinSessionPushWindow', sessionId, startByte, chunk }, [chunk]);
  }

  async layerCutoffTwinSession(sessionId: number, targetLayer: number): Promise<string> {
    const id = this.nextRequestId++;
    const res = await this.call({ version: 4, id, type: 'twinSessionLayerCutoff', sessionId, targetLayer });
    if (res.type !== 'twinJson') throw new Error('Unexpected worker response for twinSessionLayerCutoff.');
    return res.json;
  }

  async getTwinPacket(
    handleId: number,
    kind: 'ghost' | 'prisms' | 'ribbonChunk',
    opts: { chunkId?: number; maxVerts?: number } = {},
  ): Promise<ArrayBuffer | null> {
    const id = this.nextRequestId++;
    const res = await this.call({
      version: 4,
      id,
      type: 'twinGetPacket',
      handleId,
      kind,
      chunkId: opts.chunkId,
      maxVerts: opts.maxVerts,
    });
    if (res.type !== 'twinPacket') throw new Error('Unexpected worker response for twinGetPacket.');
    return res.buffer;
  }

  async pickTwinPrism(
    sessionId: number,
    rayOrigin: readonly [number, number, number],
    rayDir: readonly [number, number, number],
  ): Promise<number> {
    const id = this.nextRequestId++;
    const res = await this.call({ version: 4, id, type: 'twinPickPrism', sessionId, rayOrigin, rayDir });
    if (res.type !== 'twinInt') throw new Error('Unexpected worker response for twinPickPrism.');
    return res.value;
  }

  async closeTwinSession(sessionId: number): Promise<void> {
    if (!this.worker || this.disposed) return;
    const id = this.nextRequestId++;
    try {
      await this.call({ version: 4, id, type: 'twinSessionClose', sessionId });
    } catch {
      // Best-effort cleanup on close.
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.failAll(new Error('LivePrintPlanController disposed.'));
  }
}
