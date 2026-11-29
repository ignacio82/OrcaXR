import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as THREE from 'three';

import { CORE_PROJECT_ASSET } from '../../../../core/browser/project/asset';
import { entityId, type EntityId, type IdSource } from '../../project/domain/ids';
import { BbsProjectImportParser } from '../../project/import/BbsProjectImportParser';
import { type ProjectCoreStatus } from '../../project/ProjectCoreAuthority';
import type { SessionWorkerPort } from '../../project/ProjectSessionWorker';
import { hostRustProjectSession, type RustProjectCore } from '../../project/RustProjectSessionHost';
import { CanonicalWorkspaceController } from '../CanonicalWorkspaceController';

const NOW = '2026-11-29T12:00:00.000Z';
const MAPPING = { bedSizeMm: [270, 270] as const, worldUnitsPerMm: 0.00175 };

let passed = 0;
async function test(name: string, run: () => Promise<void>): Promise<void> {
  await run();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

class SequenceIdSource implements IdSource {
  private nextNumber = 1;

  next<Kind extends string>(kind: Kind): EntityId<Kind> {
    const id = `import:authority-controller:${kind}-${this.nextNumber}` as EntityId<Kind>;
    this.nextNumber += 1;
    return id;
  }
}

function createController(): CanonicalWorkspaceController {
  return CanonicalWorkspaceController.createEmpty({
    idSource: new SequenceIdSource(),
    clock: () => NOW,
    parent: new THREE.Scene(),
    mapping: MAPPING,
    projectName: 'Workspace Authority Test',
    toolCount: 4,
    projectImportParser: new BbsProjectImportParser(),
    fullSpectrumAutoPairPreferences: { enabled: true },
  });
}

async function createRealWorkerFactory(): Promise<() => SessionWorkerPort> {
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

  return () => {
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
}

await test('CanonicalWorkspaceController enables real Rust WASM core, syncs asset checkpoints, and preserves undo/redo', async () => {
  const spawnRealWorker = await createRealWorkerFactory();
  const controller = createController();
  const statuses: ProjectCoreStatus[] = [];
  const fallbacks: string[] = [];
  const unsubscribe = controller.subscribeProjectCoreStatus((status) => statuses.push(status));

  try {
    assert.equal(controller.getProjectCoreStatus().authority, 'typescript-forced');
    assert.equal(statuses.at(-1)?.authority, 'typescript-forced');

    let nonce = 1;
    await controller.enableRustProjectCore(spawnRealWorker, {
      generation: () => [42, ++nonce, 0, 1],
      onFallback: (reason) => fallbacks.push(reason),
    });
    assert.equal(controller.getProjectCoreStatus().authority, 'rust-wasm');
    assert.equal(statuses.at(-1)?.authority, 'rust-wasm');

    const plate2 = await controller.addPlate('Plate Two');
    await controller.renamePlate(plate2, 'Renamed Plate');
    assert.equal(controller.getSummary().plates.length, 2);
    assert.equal(controller.getSummary().plates.find((p) => p.id === plate2)?.name, 'Renamed Plate');

    assert.equal(await controller.undoAsync(), true);
    assert.equal(controller.getSummary().plates.find((p) => p.id === plate2)?.name, 'Plate Two');
    assert.equal(await controller.redoAsync(), true);
    assert.equal(controller.getSummary().plates.find((p) => p.id === plate2)?.name, 'Renamed Plate');

    // Staged import with a real binary source asset triggers checkpoint sync on the next Rust edit.
    const noteBytes = new TextEncoder().encode('Aux asset through controller');
    await controller.importAuxiliary('Auxiliaries/note.txt', noteBytes);
    assert.equal(controller.getProjectCoreStatus().authority, 'rust-wasm');

    await controller.renamePlate(plate2, 'After Asset Sync');
    assert.equal(controller.getSummary().plates.find((p) => p.id === plate2)?.name, 'After Asset Sync');
    assert.equal(await controller.undoAsync(), true);
    assert.equal(controller.getSummary().plates.find((p) => p.id === plate2)?.name, 'Renamed Plate');
    assert.deepEqual(fallbacks, []);

    controller.markProjectCoreFallback('Simulated worker failure');
    assert.equal(controller.getProjectCoreStatus().authority, 'typescript-fallback');
    assert.equal(controller.getProjectCoreStatus().fallbackReason, 'Simulated worker failure');
    controller.setProjectCoreForcedTypescript();
    assert.equal(controller.getProjectCoreStatus().authority, 'typescript-forced');
    assert.ok(controller.getSummary().plates.find((p) => p.id === entityId<'plate'>(plate2)));
  } finally {
    unsubscribe();
    controller.dispose();
  }
});

console.log(`workspace project core authority tests passed: ${passed}`);
