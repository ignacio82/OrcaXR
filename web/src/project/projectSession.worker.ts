/// <reference lib="webworker" />
import initialize, { core_info, ProjectUpload } from '../../../core/browser/project/orcaxr_core.js';
import { CORE_PROJECT_ASSET } from '../../../core/browser/project/asset';
import projectHostLayout from '../../../contracts/project-host.json';
import { checkCoreHandshake, fetchCoreAsset, PROJECT_CORE_LOAD } from '../slicer/core/CoreAsset';
import type { SessionWorkerRequest } from './ProjectSessionWorker';
import { hostRustProjectSession } from './RustProjectSessionHost';

type Handler = (request: SessionWorkerRequest) => void;

let bootPromise: Promise<Handler> | undefined;
let queue: Promise<void> = Promise.resolve();

function boot(): Promise<Handler> {
  bootPromise ??= (async () => {
    const base = new URL(import.meta.env.BASE_URL, self.location.origin);
    await fetchCoreAsset(CORE_PROJECT_ASSET.manifest, base, fetch, PROJECT_CORE_LOAD);
    const bytes = await fetchCoreAsset(CORE_PROJECT_ASSET.wasm, base, fetch, PROJECT_CORE_LOAD);
    await initialize({ module_or_path: bytes });
    checkCoreHandshake(core_info(), 'project');
    return hostRustProjectSession({ ProjectUpload }, projectHostLayout, (reply, transfer) =>
      self.postMessage(reply, transfer),
    );
  })();
  return bootPromise;
}

self.onmessage = (event: MessageEvent<SessionWorkerRequest>) => {
  const request = event.data;
  queue = queue.then(async () => {
    try {
      const handle = await boot();
      handle(request);
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 512) : 'The shared project core failed to start.';
      self.postMessage({
        kind: 'failed',
        incarnation: typeof request?.incarnation === 'number' ? request.incarnation : -1,
        message,
      });
    }
  });
};
