/// <reference lib="webworker" />
import initialize, { CadDraftSession, core_info } from '../../../core/browser/cad/orcaxr_core.js';
import { CORE_CAD_ASSET } from '../../../core/browser/cad/asset';
import { CAD_CORE_LOAD, checkCoreHandshake, fetchCoreAsset } from '../slicer/core/CoreAsset';

export type CadWorkerRequest =
  | {
      readonly kind: 'eval';
      readonly id: number;
      readonly draftId: string;
      readonly recipeJson: string;
      readonly paramsJson: string;
      readonly sectionZMm: number | null;
    }
  | {
      readonly kind: 'inspect';
      readonly id: number;
      readonly draftId: string;
      readonly sectionZMm: number | null;
    }
  | {
      readonly kind: 'extract';
      readonly id: number;
      readonly draftId: string;
      readonly bodyCount: number;
    }
  | { readonly kind: 'clear'; readonly id: number }
  | { readonly kind: 'stats'; readonly id: number };

export interface TransferredBodyBuffers {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  readonly faceNodeIds: Uint32Array;
}

export type CadWorkerReply =
  | { readonly kind: 'json'; readonly id: number; readonly text: string }
  | { readonly kind: 'bodies'; readonly id: number; readonly bodies: readonly TransferredBodyBuffers[] }
  | { readonly kind: 'ok'; readonly id: number }
  | { readonly kind: 'error'; readonly id: number; readonly message: string };

let sessionPromise: Promise<CadDraftSession> | undefined;
let queue: Promise<void> = Promise.resolve();

function boot(): Promise<CadDraftSession> {
  sessionPromise ??= (async () => {
    const base = new URL(import.meta.env.BASE_URL, self.location.origin);
    await fetchCoreAsset(CORE_CAD_ASSET.manifest, base, fetch, CAD_CORE_LOAD);
    const bytes = await fetchCoreAsset(CORE_CAD_ASSET.wasm, base, fetch, CAD_CORE_LOAD);
    await initialize({ module_or_path: bytes });
    checkCoreHandshake(core_info(), 'cad');
    return new CadDraftSession();
  })();
  return sessionPromise;
}

self.onmessage = (event: MessageEvent<CadWorkerRequest>) => {
  const req = event.data;
  queue = queue.then(async () => {
    try {
      const session = await boot();
      if (req.kind === 'eval') {
        const text = session.evalParametricDraft(
          req.draftId,
          req.recipeJson,
          req.paramsJson,
          req.sectionZMm ?? Number.NaN,
        );
        self.postMessage({ kind: 'json', id: req.id, text } satisfies CadWorkerReply);
      } else if (req.kind === 'inspect') {
        const text = session.inspectParametricDraft(req.draftId, req.sectionZMm ?? Number.NaN);
        self.postMessage({ kind: 'json', id: req.id, text } satisfies CadWorkerReply);
      } else if (req.kind === 'extract') {
        const bodies: TransferredBodyBuffers[] = [];
        const transfer: Transferable[] = [];
        for (let i = 0; i < req.bodyCount; i += 1) {
          const positions = session.bodyPositions(req.draftId, i);
          const indices = session.bodyIndices(req.draftId, i);
          const faceNodeIds = session.bodyFaceNodeIds(req.draftId, i);
          bodies.push({ positions, indices, faceNodeIds });
          transfer.push(positions.buffer, indices.buffer, faceNodeIds.buffer);
        }
        self.postMessage({ kind: 'bodies', id: req.id, bodies } satisfies CadWorkerReply, transfer);
      } else if (req.kind === 'clear') {
        session.clearDrafts();
        self.postMessage({ kind: 'ok', id: req.id } satisfies CadWorkerReply);
      } else if (req.kind === 'stats') {
        const text = session.cacheStats();
        self.postMessage({ kind: 'json', id: req.id, text } satisfies CadWorkerReply);
      }
    } catch (error) {
      const message = typeof error === 'string' ? error : error instanceof Error ? error.message : 'CAD worker error';
      self.postMessage({ kind: 'error', id: req.id, message } satisfies CadWorkerReply);
    }
  });
};
