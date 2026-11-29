import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  PROJECT_INTENT_VERSION,
  type ProjectBatchWire,
  type ProjectGenerationWire,
  type ProjectIntentWire,
} from '../../../../contracts/generated/project-intents';
import { AsyncEditorSession } from '../AsyncEditorSession';
import { InMemoryAssetRepository } from '../assets';
import { canonicalStringify } from '../domain/canonical';
import type { ProjectState } from '../domain/model';
import { LocalProjectSessionTransport } from '../LocalProjectSessionTransport';
import {
  DEFAULT_BROWSER_SESSION_LIMITS,
  PROJECT_CORE_PREFERENCE,
  projectCoreChoice,
  ProjectSessionBridge,
  type ProjectCoreStatus,
} from '../ProjectCoreAuthority';
import { ProjectSessionEndpoint } from '../ProjectSessionEndpoint';
import {
  ProjectSessionSupervisor,
  type SessionCheckpoint,
  type SessionWorkerPort,
  type SessionWorkerReply,
  type SessionWorkerRequest,
} from '../ProjectSessionWorker';
import { hostRustProjectSession, type RustProjectCore } from '../RustProjectSessionHost';
import { CORE_PROJECT_ASSET } from '../../../../core/browser/project/asset';
import { EditorSession } from '../session';
import { captureSmallIntent, singleStagedWork } from '../StagedProjectCommands';
import { createProjectFixture } from './fixtures';

let passed = 0;
async function test(name: string, run: () => Promise<void>): Promise<void> {
  await run();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

function encodeText(value: string): number[] {
  return Array.from(value, (char) => char.charCodeAt(0));
}

function makeHarness(name = 'Authority Harness') {
  const fixture = createProjectFixture();
  const state: ProjectState = { ...fixture.state, name };
  const assets = new InMemoryAssetRepository();
  assets.put(fixture.asset.descriptor, fixture.asset.bytes);
  const session = new EditorSession({
    initialState: state,
    assets,
    serializer: {
      serialize: () => Promise.reject(new Error('unused')),
      deserialize: () => Promise.reject(new Error('unused')),
    },
  });
  const asyncSession = new AsyncEditorSession(session);
  const generation: ProjectGenerationWire = [1, 2, 3, 4];
  const local = new LocalProjectSessionTransport(asyncSession, generation, state.schemaVersion);
  local.configureStaging({ maxResources: 8, maxCommands: 32, maxUnits: 1024 * 1024, maxAssetBytes: 16 * 1024 * 1024 });
  const bridge = new ProjectSessionBridge(local);
  const captureCheckpoint = (): SessionCheckpoint => {
    const snap = session.project.getSnapshot();
    return {
      revision: snap.revision,
      semanticHash: snap.hash,
      assetFingerprint: assets.bundleFingerprint(),
      stateJson: canonicalStringify(snap.state),
      assets: snap.state.sourceAssets.map((descriptor) => assets.peek(descriptor.id)!.bytes.slice()),
    };
  };
  session.project.subscribe(() => bridge.notifyExternalMutation());
  return {
    fixture,
    assets,
    session,
    asyncSession,
    local,
    bridge,
    host: {
      captureCheckpoint,
      isLocalGuardCurrent: (guard: ReturnType<AsyncEditorSession['captureGuard']>) => asyncSession.isCurrent(guard),
    },
  };
}

class MockProjectWorker implements SessionWorkerPort {
  mode: 'normal' | 'reject-rename' | 'crash-next' = 'normal';
  terminated = 0;
  openCount = 0;
  resetCount = 0;
  exchangeCount = 0;
  private listener?: Parameters<SessionWorkerPort['listen']>[0];
  private session?: EditorSession;
  private endpoint?: ProjectSessionEndpoint;
  private generation?: ProjectGenerationWire;
  private incarnation = -1;
  private stopped = false;
  private queue = Promise.resolve();

  postMessage(request: SessionWorkerRequest): void {
    this.queue = this.queue.then(() => this.handle(request));
  }

  listen(listener: Parameters<SessionWorkerPort['listen']>[0]): void {
    this.listener = listener;
  }

  terminate(): void {
    this.stopped = true;
    this.terminated += 1;
  }

  private emit(reply: SessionWorkerReply): void {
    if (!this.stopped) this.listener?.message(reply);
  }

  private lastClientRequestId = 0;

  private async handle(request: SessionWorkerRequest): Promise<void> {
    if (this.stopped) return;
    if (request.kind === 'open' || request.kind === 'reset') {
      if (request.kind === 'open') {
        this.openCount += 1;
        this.generation = request.generation;
      } else {
        this.resetCount += 1;
      }
      const state = JSON.parse(request.checkpoint.stateJson) as ProjectState;
      const assets = new InMemoryAssetRepository();
      state.sourceAssets.forEach((descriptor, index) => assets.put(descriptor, request.checkpoint.assets[index]));
      this.session = new EditorSession({
        initialState: state,
        assets,
        history: { maxEntries: request.limits.historyEntries, maxEstimatedBytes: request.limits.historyBytes },
        serializer: {
          serialize: () => Promise.reject(new Error('unused')),
          deserialize: () => Promise.reject(new Error('unused')),
        },
      });
      this.endpoint = new ProjectSessionEndpoint(new AsyncEditorSession(this.session), this.generation!, 1);
      if (request.kind === 'reset') {
        await this.endpoint.handle(
          JSON.stringify({
            protocolVersion: 1,
            generation: this.generation!,
            requestId: Math.max(1, this.lastClientRequestId),
            operation: {
              hello: {
                minProtocolVersion: 1,
                maxProtocolVersion: 1,
                projectSchemaVersion: 1,
                intentVersion: PROJECT_INTENT_VERSION,
              },
            },
          }),
        );
      }
      this.incarnation = request.incarnation;
      this.emit({ kind: request.kind === 'open' ? 'opened' : 'reset', incarnation: this.incarnation, id: request.id });
      return;
    }
    if (request.kind === 'exchange') {
      this.exchangeCount += 1;
      if (this.mode === 'crash-next') {
        this.emit({ kind: 'failed', incarnation: this.incarnation, message: 'mock worker crashed' });
        return;
      }
      if (this.mode === 'reject-rename' && request.text.includes('renameProject')) {
        const parsed = JSON.parse(request.text) as {
          protocolVersion: number;
          generation: ProjectGenerationWire;
          requestId: number;
        };
        this.emit({
          kind: 'exchange',
          incarnation: this.incarnation,
          id: request.id,
          text: JSON.stringify({
            protocolVersion: parsed.protocolVersion,
            generation: parsed.generation,
            requestId: parsed.requestId,
            result: { error: 'commandFailed' },
          }),
        });
        return;
      }
      const parsed = JSON.parse(request.text) as { requestId?: number };
      this.lastClientRequestId = Math.max(this.lastClientRequestId, parsed.requestId ?? 0);
      const text = await this.endpoint!.handle(request.text);
      this.emit({ kind: 'exchange', incarnation: this.incarnation, id: request.id, text });
    }
  }
}

await test('projectCoreChoice defaults to rust and respects explicit typescript override or preference', async () => {
  assert.equal(PROJECT_CORE_PREFERENCE, 'orcaxr.projectCore');
  assert.equal(projectCoreChoice('', null), 'rust');
  assert.equal(projectCoreChoice('?foo=bar', null), 'rust');
  assert.equal(projectCoreChoice('?project-core=rust', 'typescript'), 'rust');
  assert.equal(projectCoreChoice('?project-core=typescript', null), 'typescript');
  assert.equal(projectCoreChoice('', 'typescript'), 'typescript');
});

await test('ProjectSessionBridge routes wire edits and undo/redo via worker first and resyncs after staged edits', async () => {
  const harness = makeHarness('Start');
  const workers: MockProjectWorker[] = [];
  const supervisor = new ProjectSessionSupervisor({
    spawn: () => {
      const worker = new MockProjectWorker();
      workers.push(worker);
      return worker;
    },
    schemaVersion: 1,
    limits: DEFAULT_BROWSER_SESSION_LIMITS,
    generation: () => [5, 6, 7, 8],
  });
  const statuses: ProjectCoreStatus[] = [];
  const unsubscribe = harness.bridge.subscribeStatus((status) => statuses.push(status));
  assert.equal(statuses.at(-1)?.authority, 'typescript-forced');

  await harness.bridge.adoptWorker(supervisor, harness.host);
  assert.equal(harness.bridge.status.authority, 'rust-wasm');
  assert.equal(workers[0].openCount, 1);

  const renameIntent = (title: string): ProjectIntentWire => ({
    version: PROJECT_INTENT_VERSION,
    command: { renameProject: { name: encodeText(title) } },
  });
  await harness.bridge.executeIntent(renameIntent('Wire Edited'), { guard: harness.asyncSession.captureGuard() });
  assert.equal(harness.session.project.getSnapshot().state.name, 'Wire Edited');

  const batch: ProjectBatchWire = {
    version: PROJECT_INTENT_VERSION,
    label: encodeText('rename batch'),
    commands: [{ renameProject: { name: encodeText('Batch Edited') } }],
  };
  await harness.bridge.transactionIntents(batch, { guard: harness.asyncSession.captureGuard() });
  assert.equal(harness.session.project.getSnapshot().state.name, 'Batch Edited');

  assert.equal((await harness.bridge.undo()).value, true);
  assert.equal(harness.session.project.getSnapshot().state.name, 'Wire Edited');
  assert.equal((await harness.bridge.redo()).value, true);
  assert.equal(harness.session.project.getSnapshot().state.name, 'Batch Edited');

  // A staged local edit dirties the worker without breaking rust-wasm authority.
  await harness.bridge.executeStaged(
    singleStagedWork(
      captureSmallIntent(
        { version: PROJECT_INTENT_VERSION, command: { renameProject: { name: encodeText('Staged Local') } } },
        16_384,
      ),
    ),
    { guard: harness.asyncSession.captureGuard() },
  );
  assert.equal(harness.session.project.getSnapshot().state.name, 'Staged Local');
  assert.equal(harness.bridge.status.authority, 'rust-wasm');

  // Undoing across the staged boundary runs locally, keeping worker marked dirty.
  assert.equal((await harness.bridge.undo()).value, true);
  assert.equal(harness.session.project.getSnapshot().state.name, 'Batch Edited');

  // The next wire edit resets the existing worker cleanly before applying.
  const resetsBefore = workers[0].resetCount;
  await harness.bridge.executeIntent(renameIntent('Resynced'), { guard: harness.asyncSession.captureGuard() });
  assert.equal(workers[0].resetCount, resetsBefore + 1);
  assert.equal(workers.length, 1);
  assert.equal(harness.session.project.getSnapshot().state.name, 'Resynced');

  unsubscribe();
  harness.bridge.dispose();
  harness.asyncSession.dispose();
  harness.session.dispose();
});

await test('ProjectSessionBridge falls back to TypeScript on commandFailed or crash without losing mirror state', async () => {
  const harness = makeHarness('Fallback Initial');
  const workers: MockProjectWorker[] = [];
  const fallbacks: string[] = [];
  const spawnSupervisor = () =>
    new ProjectSessionSupervisor({
      spawn: () => {
        const worker = new MockProjectWorker();
        workers.push(worker);
        return worker;
      },
      schemaVersion: 1,
      limits: DEFAULT_BROWSER_SESSION_LIMITS,
      generation: () => [9, 8, 7, 6],
    });

  await harness.bridge.adoptWorker(spawnSupervisor(), harness.host, (reason) => fallbacks.push(reason));
  workers[0].mode = 'reject-rename';

  await harness.bridge.executeIntent(
    { version: PROJECT_INTENT_VERSION, command: { renameProject: { name: encodeText('Kept In Mirror') } } },
    { guard: harness.asyncSession.captureGuard() },
  );
  assert.equal(harness.session.project.getSnapshot().state.name, 'Kept In Mirror');
  assert.equal(harness.bridge.status.authority, 'typescript-fallback');
  assert.equal(fallbacks.length, 1);
  assert.equal(workers[0].terminated, 1);

  // Re-adopting after a fallback recovers rust-wasm from the live mirror state.
  await harness.bridge.adoptWorker(spawnSupervisor(), harness.host, (reason) => fallbacks.push(reason));
  assert.equal(harness.bridge.status.authority, 'rust-wasm');
  workers[1].mode = 'crash-next';
  await assert.rejects(() =>
    harness.bridge.executeIntent(
      { version: PROJECT_INTENT_VERSION, command: { renameProject: { name: encodeText('Crash Target') } } },
      { guard: harness.asyncSession.captureGuard() },
    ),
  );
  assert.equal(harness.bridge.status.authority, 'typescript-fallback');
  assert.equal(fallbacks.length, 2);

  harness.bridge.dispose();
  harness.asyncSession.dispose();
  harness.session.dispose();
});

await test('ProjectSessionBridge runs real core/browser/project WASM across edits, undo/redo, and reset_document', async () => {
  const root = new URL('../../../../', import.meta.url);
  const wasmJs = await readFile(new URL('core/browser/project/orcaxr_core.js', root));
  const coreModule = (await import(
    'data:text/javascript;base64,' + Buffer.from(wasmJs).toString('base64')
  )) as RustProjectCore & {
    readonly default: (options: { readonly module_or_path: Buffer }) => Promise<unknown>;
  };
  await coreModule.default({
    module_or_path: await readFile(new URL(`web/public/${CORE_PROJECT_ASSET.wasm.path.replace(/^\//, '')}`, root)),
  });
  const layout = JSON.parse(await readFile(new URL('contracts/project-host.json', root), 'utf8'));

  const harness = makeHarness('Real WASM Project');
  const fallbacks: string[] = [];
  const spawnRealWorker = (): SessionWorkerPort => {
    let listener: Parameters<SessionWorkerPort['listen']>[0] | undefined;
    let disposed = false;
    let queue = Promise.resolve();
    const handle = hostRustProjectSession(coreModule, layout, (reply) => {
      if (!disposed) queueMicrotask(() => listener?.message(reply));
    });
    return {
      postMessage: (request) => {
        if (disposed) return;
        queue = queue.then(() => {
          if (!disposed) handle(request);
        });
      },
      listen: (cb) => {
        listener = cb;
      },
      terminate: () => {
        disposed = true;
        listener = undefined;
      },
    };
  };

  const supervisor = new ProjectSessionSupervisor({
    spawn: spawnRealWorker,
    schemaVersion: 1,
    limits: DEFAULT_BROWSER_SESSION_LIMITS,
    generation: () => [11, 22, 33, 44],
  });
  await harness.bridge.adoptWorker(supervisor, harness.host, (reason) => fallbacks.push(reason));
  assert.equal(harness.bridge.status.authority, 'rust-wasm');

  const renameIntent = (title: string): ProjectIntentWire => ({
    version: PROJECT_INTENT_VERSION,
    command: { renameProject: { name: encodeText(title) } },
  });
  await harness.bridge.executeIntent(renameIntent('Real WASM One'), { guard: harness.asyncSession.captureGuard() });
  assert.equal(harness.session.project.getSnapshot().state.name, 'Real WASM One');
  await harness.bridge.executeIntent(renameIntent('Real WASM Two'), { guard: harness.asyncSession.captureGuard() });
  assert.equal((await harness.bridge.undo()).value, true);
  assert.equal(harness.session.project.getSnapshot().state.name, 'Real WASM One');
  assert.equal((await harness.bridge.redo()).value, true);
  assert.equal(harness.session.project.getSnapshot().state.name, 'Real WASM Two');

  // External staged edit followed by wire edit must reset_document in real WASM without hash mismatch.
  await harness.bridge.executeStaged(
    singleStagedWork(
      captureSmallIntent(
        { version: PROJECT_INTENT_VERSION, command: { renameProject: { name: encodeText('External Staged') } } },
        16_384,
      ),
    ),
    { guard: harness.asyncSession.captureGuard() },
  );
  await harness.bridge.executeIntent(renameIntent('After Real Reset'), { guard: harness.asyncSession.captureGuard() });
  assert.equal(harness.session.project.getSnapshot().state.name, 'After Real Reset');
  assert.equal((await harness.bridge.undo()).value, true);
  assert.equal(harness.session.project.getSnapshot().state.name, 'External Staged');
  assert.deepEqual(fallbacks, []);
  assert.equal(harness.bridge.status.authority, 'rust-wasm');

  harness.bridge.dispose();
  harness.asyncSession.dispose();
  harness.session.dispose();
});

console.log(`project core authority tests passed: ${passed}`);
