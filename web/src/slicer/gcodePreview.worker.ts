/// <reference lib="webworker" />
import type { GcodePreviewController } from './GcodePreviewController';
import {
  createRustGcodePreview,
  createRustLivePrintPlan,
  createRustTwinExporter,
  createRustTwinSession,
  type RustLivePrintPlanHandle,
  type RustTwinExporterHandle,
  type RustTwinSessionHandle,
} from './core/RustGcodePreview';
import { GcodePreviewSession } from './GcodePreviewSession';
import { summarizeGcodeArtifact, type GcodeArtifactSummary } from './GcodeArtifactSummary';
import { scanWaveOverhangGcodeTs, type WaveScanReport } from './waveGcodeScan';
import { RICH_GCODE_HARD_CAPS } from './RichGcodeModel';
import {
  previewTransferBuffers,
  type PreviewAdapter,
  type PreviewWorkerRequest,
  type PreviewWorkerResponse,
} from './GcodePreviewWorkerProtocol';

const WORKER_PROTOCOL = 5 as const;
const MAX_TWIN_PLANS = 4;
const MAX_TWIN_SESSIONS = 2;

let session: GcodePreviewController | undefined;
let opening = false;
let adapter: PreviewAdapter;
let summary: GcodeArtifactSummary | undefined;
let waveScan: WaveScanReport | undefined;
let nextSessionId = 1;
const twinPlans = new Map<number, RustLivePrintPlanHandle>();
const twinSessions = new Map<number, RustTwinSessionHandle>();
let twinExporter: RustTwinExporterHandle | undefined;

function isTwinRequest(request: PreviewWorkerRequest): boolean {
  return request.type.startsWith('twin');
}

function ownedArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function handleTwinRequest(request: PreviewWorkerRequest): Promise<void> {
  try {
    switch (request.type) {
      case 'twinPlanOpen': {
        if (twinPlans.has(request.planId)) throw new Error('invalid_state');
        if (twinPlans.size >= MAX_TWIN_PLANS) throw new Error('resource_limit');
        const plan = await createRustLivePrintPlan(request.fileSize);
        twinPlans.set(request.planId, plan);
        self.postMessage({
          version: WORKER_PROTOCOL,
          id: request.id,
          type: 'twinAck',
          handle: request.planId,
        } satisfies PreviewWorkerResponse);
        return;
      }
      case 'twinPlanPush': {
        const plan = twinPlans.get(request.planId);
        if (!plan) throw new Error('closed');
        plan.push(request.bytes);
        self.postMessage({ version: WORKER_PROTOCOL, id: request.id, type: 'twinAck' } satisfies PreviewWorkerResponse);
        return;
      }
      case 'twinPlanFinish': {
        const plan = twinPlans.get(request.planId);
        if (!plan) throw new Error('closed');
        const json = plan.finish();
        self.postMessage({
          version: WORKER_PROTOCOL,
          id: request.id,
          type: 'twinJson',
          json,
        } satisfies PreviewWorkerResponse);
        return;
      }
      case 'twinPlanQueryLive': {
        const plan = twinPlans.get(request.planId);
        if (!plan) throw new Error('closed');
        const json = plan.queryLive(
          request.filePosition,
          request.printDurationS,
          request.progress,
          request.speedFactor,
          request.activeToolMapJson,
        );
        self.postMessage({
          version: WORKER_PROTOCOL,
          id: request.id,
          type: 'twinJson',
          json,
        } satisfies PreviewWorkerResponse);
        return;
      }
      case 'twinPlanLayerAtFilament': {
        const plan = twinPlans.get(request.planId);
        if (!plan) throw new Error('closed');
        const value = plan.layerAtFilamentMm(request.filamentUsedMm);
        self.postMessage({
          version: WORKER_PROTOCOL,
          id: request.id,
          type: 'twinInt',
          value,
        } satisfies PreviewWorkerResponse);
        return;
      }
      case 'twinPlanClose': {
        const plan = twinPlans.get(request.planId);
        if (plan) {
          twinPlans.delete(request.planId);
          plan.close();
          plan.free?.();
        }
        self.postMessage({ version: WORKER_PROTOCOL, id: request.id, type: 'twinAck' } satisfies PreviewWorkerResponse);
        return;
      }
      case 'twinSessionOpen': {
        if (twinSessions.size >= MAX_TWIN_SESSIONS) throw new Error('resource_limit');
        const plan = twinPlans.get(request.planId);
        if (!plan) throw new Error('closed');
        const twin = await createRustTwinSession(plan, request.paletteJson);
        const sessionId = nextSessionId++;
        twinSessions.set(sessionId, twin);
        self.postMessage({
          version: WORKER_PROTOCOL,
          id: request.id,
          type: 'twinAck',
          handle: sessionId,
        } satisfies PreviewWorkerResponse);
        return;
      }
      case 'twinSessionSetPalette': {
        const twin = twinSessions.get(request.sessionId);
        if (!twin) throw new Error('closed');
        twin.setPalette(request.paletteJson);
        self.postMessage({ version: WORKER_PROTOCOL, id: request.id, type: 'twinAck' } satisfies PreviewWorkerResponse);
        return;
      }
      case 'twinSessionAdvance': {
        const twin = twinSessions.get(request.sessionId);
        if (!twin) throw new Error('closed');
        const json = twin.advance(request.cursorJson);
        self.postMessage({
          version: WORKER_PROTOCOL,
          id: request.id,
          type: 'twinJson',
          json,
        } satisfies PreviewWorkerResponse);
        return;
      }
      case 'twinSessionPushWindow': {
        const twin = twinSessions.get(request.sessionId);
        if (!twin) throw new Error('closed');
        twin.pushWindow(request.startByte, new Uint8Array(request.chunk));
        self.postMessage({ version: WORKER_PROTOCOL, id: request.id, type: 'twinAck' } satisfies PreviewWorkerResponse);
        return;
      }
      case 'twinSessionLayerCutoff': {
        const twin = twinSessions.get(request.sessionId);
        if (!twin) throw new Error('closed');
        const json = twin.layerCutoff(request.targetLayer);
        self.postMessage({
          version: WORKER_PROTOCOL,
          id: request.id,
          type: 'twinJson',
          json,
        } satisfies PreviewWorkerResponse);
        return;
      }
      case 'twinGetPacket': {
        const twin = twinSessions.get(request.handleId);
        const plan = twinPlans.get(request.handleId);
        let bytes: Uint8Array;
        if (request.kind === 'ghost') {
          if (twin) bytes = twin.prepareGhost(request.maxVerts ?? 0);
          else if (plan?.prepareGhost) bytes = plan.prepareGhost(request.maxVerts ?? 0);
          else throw new Error('closed');
        } else if (request.kind === 'prisms') {
          if (twin) bytes = twin.prepareExcludePrisms();
          else if (plan?.prepareExcludePrisms) bytes = plan.prepareExcludePrisms();
          else throw new Error('closed');
        } else {
          if (!twin || request.chunkId === undefined) throw new Error('invalid_request');
          bytes = twin.prepareRibbonChunk(request.chunkId);
        }
        const buffer = ownedArrayBuffer(bytes);
        const response: PreviewWorkerResponse = {
          version: WORKER_PROTOCOL,
          id: request.id,
          type: 'twinPacket',
          buffer,
        };
        self.postMessage(response, { transfer: [buffer] });
        return;
      }
      case 'twinPickPrism': {
        const twin = twinSessions.get(request.sessionId);
        if (!twin) throw new Error('closed');
        const value = twin.pickPrism(new Float32Array(request.rayOrigin), new Float32Array(request.rayDir));
        self.postMessage({
          version: WORKER_PROTOCOL,
          id: request.id,
          type: 'twinInt',
          value,
        } satisfies PreviewWorkerResponse);
        return;
      }
      case 'twinSessionClose': {
        const twin = twinSessions.get(request.sessionId);
        if (twin) {
          twinSessions.delete(request.sessionId);
          twin.close();
          twin.free?.();
        }
        self.postMessage({ version: WORKER_PROTOCOL, id: request.id, type: 'twinAck' } satisfies PreviewWorkerResponse);
        return;
      }
      case 'twinExportOpen': {
        if (twinExporter) {
          twinExporter.close();
          twinExporter.free?.();
          twinExporter = undefined;
        }
        twinExporter = await createRustTwinExporter(request.paletteJson, request.maxSegments);
        self.postMessage({ version: WORKER_PROTOCOL, id: request.id, type: 'twinAck' } satisfies PreviewWorkerResponse);
        return;
      }
      case 'twinExportPush': {
        if (!twinExporter) throw new Error('closed');
        twinExporter.push(new Uint8Array(request.chunk));
        self.postMessage({ version: WORKER_PROTOCOL, id: request.id, type: 'twinAck' } satisfies PreviewWorkerResponse);
        return;
      }
      case 'twinExportFinish': {
        if (!twinExporter) throw new Error('closed');
        const value = twinExporter.finish();
        self.postMessage({
          version: WORKER_PROTOCOL,
          id: request.id,
          type: 'twinInt',
          value,
        } satisfies PreviewWorkerResponse);
        return;
      }
      case 'twinExportGetChunk': {
        if (!twinExporter) throw new Error('closed');
        const bytes = twinExporter.takeChunk(request.chunkIndex);
        if (!bytes) {
          self.postMessage({
            version: WORKER_PROTOCOL,
            id: request.id,
            type: 'twinPacket',
            buffer: null,
          } satisfies PreviewWorkerResponse);
          return;
        }
        const buffer = ownedArrayBuffer(bytes);
        const response: PreviewWorkerResponse = {
          version: WORKER_PROTOCOL,
          id: request.id,
          type: 'twinPacket',
          buffer,
        };
        self.postMessage(response, { transfer: [buffer] });
        return;
      }
      case 'twinExportClose': {
        if (twinExporter) {
          twinExporter.close();
          twinExporter.free?.();
          twinExporter = undefined;
        }
        self.postMessage({ version: WORKER_PROTOCOL, id: request.id, type: 'twinAck' } satisfies PreviewWorkerResponse);
        return;
      }
      default:
        throw new Error('invalid_request');
    }
  } catch (error) {
    // Scoped twin error handler: never disposes static preview `session`.
    const response: PreviewWorkerResponse = {
      version: WORKER_PROTOCOL,
      id: request.id,
      type: 'twinError',
      message: error instanceof Error ? error.message.slice(0, 512) : String(error).slice(0, 512),
    };
    self.postMessage(response);
  }
}

self.onmessage = async (event: MessageEvent<PreviewWorkerRequest>) => {
  const request = event.data;
  if (request?.version !== WORKER_PROTOCOL || !Number.isSafeInteger(request.id)) return;
  if (isTwinRequest(request)) {
    await handleTwinRequest(request);
    return;
  }
  try {
    if (request.type === 'open') {
      if (session || opening) throw new Error('A preview worker owns only one G-code source.');
      if (typeof request.gcode !== 'string' || request.gcode.length > RICH_GCODE_HARD_CAPS.inputCharacters)
        throw new Error('This G-code exceeds the bounded preview input size.');
      opening = true;
      adapter = request.adapter;
      if (adapter === 'rust') {
        // The shared core states the summary and wave scan from the source it sealed.
        ({
          preview: session,
          summary,
          waveScan,
        } = await createRustGcodePreview(request.gcode, request.source, request.options));
      } else if (adapter === 'typescript') {
        session = GcodePreviewSession.fromGcode(request.gcode, request.source, request.options);
        summary = summarizeGcodeArtifact(request.gcode);
        waveScan = scanWaveOverhangGcodeTs(request.gcode);
      } else throw new Error('Invalid preview adapter');
    } else if (request.type === 'view' && session) session.updateView(request.patch);
    else throw new Error('Open G-code before requesting a preview window.');
    // Rust owns its parsed window and returns independent packed host bytes.
    // The reference implementation retains its model and transfers a clone.
    const snapshot = {
      adapter,
      model: adapter === 'rust' ? session.model : structuredClone(session.model),
      view: session.getView(),
      layerBounds: session.layerBounds,
      window: session.windowState,
      notice: session.windowNotice(),
      summary,
      waveScan,
      projection: session.project(),
      inspection: session.inspect(),
    };
    const response: PreviewWorkerResponse = { version: WORKER_PROTOCOL, id: request.id, type: 'ready', snapshot };
    self.postMessage(response, { transfer: previewTransferBuffers(snapshot) });
    if (adapter === 'rust') session.releaseFrame();
  } catch (error) {
    session?.dispose();
    const response: PreviewWorkerResponse = {
      version: WORKER_PROTOCOL,
      id: request.id,
      type: 'error',
      message: error instanceof Error ? error.message.slice(0, 512) : 'G-code preview could not be read.',
    };
    self.postMessage(response);
  }
};
