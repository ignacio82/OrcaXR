/// <reference lib="webworker" />
import type { GcodePreviewController } from './GcodePreviewController';
import { createRustGcodePreview, createRustLivePrintPlan, type RustLivePrintPlanHandle } from './core/RustGcodePreview';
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

const MAX_TWIN_PLANS = 4;

let session: GcodePreviewController | undefined;
let opening = false;
let adapter: PreviewAdapter;
let summary: GcodeArtifactSummary | undefined;
let waveScan: WaveScanReport | undefined;
const twinPlans = new Map<number, RustLivePrintPlanHandle>();

function isTwinRequest(request: PreviewWorkerRequest): boolean {
  return request.type.startsWith('twin');
}

async function handleTwinRequest(request: PreviewWorkerRequest): Promise<void> {
  try {
    switch (request.type) {
      case 'twinPlanOpen': {
        if (twinPlans.has(request.planId)) throw new Error('invalid_state');
        if (twinPlans.size >= MAX_TWIN_PLANS) throw new Error('resource_limit');
        const plan = await createRustLivePrintPlan(request.fileSize);
        twinPlans.set(request.planId, plan);
        self.postMessage({ version: 3, id: request.id, type: 'twinAck' } satisfies PreviewWorkerResponse);
        return;
      }
      case 'twinPlanPush': {
        const plan = twinPlans.get(request.planId);
        if (!plan) throw new Error('closed');
        plan.push(request.bytes);
        self.postMessage({ version: 3, id: request.id, type: 'twinAck' } satisfies PreviewWorkerResponse);
        return;
      }
      case 'twinPlanFinish': {
        const plan = twinPlans.get(request.planId);
        if (!plan) throw new Error('closed');
        const json = plan.finish();
        self.postMessage({ version: 3, id: request.id, type: 'twinJson', json } satisfies PreviewWorkerResponse);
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
        self.postMessage({ version: 3, id: request.id, type: 'twinJson', json } satisfies PreviewWorkerResponse);
        return;
      }
      case 'twinPlanLayerAtFilament': {
        const plan = twinPlans.get(request.planId);
        if (!plan) throw new Error('closed');
        const value = plan.layerAtFilamentMm(request.filamentUsedMm);
        self.postMessage({ version: 3, id: request.id, type: 'twinInt', value } satisfies PreviewWorkerResponse);
        return;
      }
      case 'twinPlanClose': {
        const plan = twinPlans.get(request.planId);
        if (plan) {
          twinPlans.delete(request.planId);
          plan.close();
          plan.free?.();
        }
        self.postMessage({ version: 3, id: request.id, type: 'twinAck' } satisfies PreviewWorkerResponse);
        return;
      }
      default:
        throw new Error('invalid_request');
    }
  } catch (error) {
    // Scoped twin error handler: never disposes static preview `session`.
    const response: PreviewWorkerResponse = {
      version: 3,
      id: request.id,
      type: 'twinError',
      message: error instanceof Error ? error.message.slice(0, 512) : String(error).slice(0, 512),
    };
    self.postMessage(response);
  }
}

self.onmessage = async (event: MessageEvent<PreviewWorkerRequest>) => {
  const request = event.data;
  if (request?.version !== 3 || !Number.isSafeInteger(request.id)) return;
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
    const response: PreviewWorkerResponse = { version: 3, id: request.id, type: 'ready', snapshot };
    self.postMessage(response, { transfer: previewTransferBuffers(snapshot) });
    if (adapter === 'rust') session.releaseFrame();
  } catch (error) {
    session?.dispose();
    const response: PreviewWorkerResponse = {
      version: 3,
      id: request.id,
      type: 'error',
      message: error instanceof Error ? error.message.slice(0, 512) : 'G-code preview could not be read.',
    };
    self.postMessage(response);
  }
};
