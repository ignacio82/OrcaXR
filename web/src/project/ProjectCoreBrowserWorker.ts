import type { SessionWorkerPort, SessionWorkerReply } from './ProjectSessionWorker';

/** Browser worker factory for the off-thread Rust `orcaxr-project` session. */
export function spawnBrowserProjectWorker(): SessionWorkerPort {
  const worker = new Worker(new URL('./projectSession.worker.ts', import.meta.url), { type: 'module' });
  return {
    postMessage: (message, transfer) => worker.postMessage(message, transfer),
    listen: ({ message, failure }) => {
      worker.onmessage = (event: MessageEvent<SessionWorkerReply>) => message(event.data);
      worker.onerror = (event: ErrorEvent) =>
        failure(event.message || 'The shared project worker encountered an unexpected error.');
      worker.onmessageerror = () => failure('The shared project worker returned unreadable data.');
    },
    terminate: () => worker.terminate(),
  };
}
