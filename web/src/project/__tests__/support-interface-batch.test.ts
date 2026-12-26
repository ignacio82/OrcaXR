/**
 * Real Rust WASM + TypeScript `ProjectSessionBridge` hash-parity tests for
 * Easy-Release Support Interface batched apply (including `SyncPhysicalFilaments`),
 * clear (`keepStandardSupports` true/false), single-step Undo, and Redo.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { PROJECT_INTENT_VERSION, type ProjectGenerationWire } from '../../../../contracts/generated/project-intents';
import { CORE_PROJECT_ASSET } from '../../../../core/browser/project/asset';
import { AsyncEditorSession } from '../AsyncEditorSession';
import { InMemoryAssetRepository } from '../assets';
import { canonicalStringify } from '../domain/canonical';
import type { ProjectState } from '../domain/model';
import { LocalProjectSessionTransport } from '../LocalProjectSessionTransport';
import { DEFAULT_BROWSER_SESSION_LIMITS, ProjectSessionBridge } from '../ProjectCoreAuthority';
import { ProjectSessionSupervisor, type SessionCheckpoint, type SessionWorkerPort } from '../ProjectSessionWorker';
import { hostRustProjectSession, type RustProjectCore } from '../RustProjectSessionHost';
import { EditorSession } from '../session';
import {
  decodeSupportInterfaceReply,
  encodeSupportInterfaceEvaluateRequest,
  encodeSupportInterfacePlanApplyRequest,
  encodeSupportInterfacePlanClearRequest,
} from '../supports/supportInterface';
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

async function loadRealWasmCore() {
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
  const catalogBytes = new Uint8Array(await readFile(new URL('web/public/profiles/catalog.json', root)));
  return { coreModule, layout, catalogBytes };
}

async function createRealBridge(state: ProjectState, assetFixture: ReturnType<typeof createProjectFixture>['asset']) {
  const { coreModule, layout, catalogBytes } = await loadRealWasmCore();
  const assets = new InMemoryAssetRepository();
  assets.put(assetFixture.descriptor, assetFixture.bytes);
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
  local.configureStaging({
    maxResources: 8,
    maxCommands: 64,
    maxUnits: 4 * 1024 * 1024,
    maxAssetBytes: 16 * 1024 * 1024,
  });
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
    generation: () => [91, 92, 93, 94],
  });
  await bridge.adoptWorker(
    supervisor,
    {
      captureCheckpoint,
      isLocalGuardCurrent: (guard) => asyncSession.isCurrent(guard),
    },
    (reason) => fallbacks.push(reason),
  );
  assert.equal(bridge.status.authority, 'rust-wasm');
  const catalogLoaded = await bridge.loadCatalog(catalogBytes);
  assert.equal(catalogLoaded, true, 'profile catalog loads into Rust project worker');

  return {
    bridge,
    session,
    asyncSession,
    fallbacks,
    dispose: () => {
      bridge.dispose();
      asyncSession.dispose();
      session.dispose();
    },
  };
}

function makeU1State(includeSecondSpool: boolean) {
  const fixture = createProjectFixture();
  const basePhysical = fixture.state.filaments.physical[0]!;
  const plaSpool = {
    ...basePhysical,
    toolId: 0,
    material: 'PLA',
    name: 'Snapmaker PLA',
    config: {
      filament_type: ['PLA'],
      nozzle_temperature: ['220'],
      textured_plate_temp: ['60'],
      filament_vitrification_temperature: ['55'],
    },
  };
  const petgSpool = {
    ...fixture.state.filaments.physical[1]!,
    toolId: 1,
    material: 'PETG',
    name: 'Snapmaker PETG',
    config: {
      filament_type: ['PETG'],
      nozzle_temperature: ['250'],
      textured_plate_temp: ['70'],
      filament_vitrification_temperature: ['75'],
    },
  };
  const state: ProjectState = {
    ...fixture.state,
    printer: {
      ...fixture.state.printer,
      profileId: 'Snapmaker U1 (0.4 nozzle)',
      toolCount: 4,
    },
    config: {
      ...fixture.state.config,
      nozzle_diameter: ['0.4', '0.4', '0.4', '0.4'],
      single_extruder_multi_material: '0',
      printable_area: ['0x0', '270x0', '270x270', '0x270'],
      printable_height: '270',
      layer_height: '0.2',
      support_top_z_distance: '0.2',
    },
    filaments: {
      ...fixture.state.filaments,
      physical: includeSecondSpool ? [plaSpool, petgSpool] : [plaSpool],
      mixed: [],
    },
    plates: fixture.state.plates.map((plate) => ({
      ...plate,
      objects: plate.objects.map((obj) => ({
        ...obj,
        filamentId: plaSpool.id,
        layerRanges: [],
        volumes: obj.volumes.map((vol) => ({
          ...vol,
          annotations: { ...vol.annotations, color: [] },
        })),
      })),
    })),
  };
  return { state, asset: fixture.asset };
}

await test('batched apply with unsynced Moonraker spool, single-step undo, and redo maintain exact Rust/TS semanticHash parity', async () => {
  const { state, asset } = makeU1State(false);
  const env = await createRealBridge(state, asset);
  try {
    const hashBefore = env.session.project.getSnapshot().hash;
    const externalSlots = [
      { slotIndex: 0, colorHex: '#ffffff', material: 'PLA', vendor: 'Snapmaker' },
      { slotIndex: 2, colorHex: '#00aaff', material: 'PETG', materialRaw: 'PETG', vendor: 'Snapmaker' },
    ];

    const evalJson = await env.bridge.supportInterface(encodeSupportInterfaceEvaluateRequest({ externalSlots }));
    assert.ok(evalJson);
    const evalReply = decodeSupportInterfaceReply(evalJson);
    assert.equal(evalReply.kind, 'evaluated');
    assert.equal(evalReply.report.status, 'off');
    assert.equal(evalReply.report.groups.length, 1);
    const candidate = evalReply.report.groups[0]!.candidates.find((c) => c.slot === 3);
    assert.ok(candidate, 'Head 3 unsynced PETG spool should be discovered');
    assert.equal(candidate.source, 'printerUnsynced');
    assert.equal(candidate.adoptable, true);

    const planJson = await env.bridge.supportInterface(
      encodeSupportInterfacePlanApplyRequest({ externalSlots, candidateSlot: 3 }),
    );
    assert.ok(planJson);
    const planReply = decodeSupportInterfaceReply(planJson);
    assert.equal(
      planReply.kind,
      'planned',
      `expected planned, got ${planReply.kind}${planReply.kind === 'refused' ? ` (${planReply.reasonCode})` : ''}`,
    );
    assert.equal(planReply.requiresPrinterConfirm, true);
    assert.equal(planReply.confirmSlot, 3);
    assert.ok(
      planReply.commands.some((cmd) => 'syncPhysicalFilaments' in cmd),
      'plan must prepend SyncPhysicalFilaments for unsynced Moonraker spool',
    );

    await env.bridge.transactionIntents({
      version: PROJECT_INTENT_VERSION,
      label: encodeText(planReply.undoLabel),
      commands: planReply.commands,
    });
    assert.equal(env.fallbacks.length, 0, 'Rust WASM and TS mirror must agree bit-exact on semanticHash');
    assert.equal(env.bridge.status.authority, 'rust-wasm');
    const hashAfterApply = env.session.project.getSnapshot().hash;
    assert.notEqual(hashAfterApply, hashBefore);
    assert.equal(env.session.project.getSnapshot().state.filaments.physical.length, 2);

    // Single-step Undo restores original hash AND removes adopted spool atomically
    const undoAck = await env.bridge.undo();
    assert.equal(undoAck.value, true);
    assert.equal(env.fallbacks.length, 0, 'Undo must preserve exact Rust/TS parity');
    assert.equal(env.session.project.getSnapshot().hash, hashBefore);
    assert.equal(env.session.project.getSnapshot().state.filaments.physical.length, 1);

    // Single-step Redo restores applied state atomically
    const redoAck = await env.bridge.redo();
    assert.equal(redoAck.value, true);
    assert.equal(env.fallbacks.length, 0, 'Redo must preserve exact Rust/TS parity');
    assert.equal(env.session.project.getSnapshot().hash, hashAfterApply);
    assert.equal(env.session.project.getSnapshot().state.filaments.physical.length, 2);
  } finally {
    env.dispose();
  }
});

await test('clear keepStandardSupports true and false execute atomically with exact Rust/TS hash parity', async () => {
  const { state, asset } = makeU1State(true);
  const env = await createRealBridge(state, asset);
  try {
    const planJson = await env.bridge.supportInterface(encodeSupportInterfacePlanApplyRequest({}));
    assert.ok(planJson);
    const planReply = decodeSupportInterfaceReply(planJson);
    assert.equal(
      planReply.kind,
      'planned',
      `expected planned, got ${planReply.kind}${planReply.kind === 'refused' ? ` (${planReply.reasonCode})` : ''}`,
    );
    await env.bridge.transactionIntents({
      version: PROJECT_INTENT_VERSION,
      label: encodeText(planReply.undoLabel),
      commands: planReply.commands,
    });
    assert.equal(env.fallbacks.length, 0);

    // Clear keeping standard supports
    const clearStdJson = await env.bridge.supportInterface(
      encodeSupportInterfacePlanClearRequest({ keepStandardSupports: true }),
    );
    assert.ok(clearStdJson);
    const clearStdReply = decodeSupportInterfaceReply(clearStdJson);
    assert.equal(clearStdReply.kind, 'planned');
    await env.bridge.transactionIntents({
      version: PROJECT_INTENT_VERSION,
      label: encodeText(clearStdReply.undoLabel),
      commands: clearStdReply.commands,
    });
    assert.equal(env.fallbacks.length, 0, 'Clear(keepStandardSupports=true) must preserve Rust/TS parity');
    const afterStd = env.session.project.getSnapshot().state;
    assert.equal(afterStd.settingsOverrides?.['enable_support'], '1');
    assert.equal(afterStd.settingsOverrides?.['support_interface_filament'], undefined);

    // Undo back to active interface, then Clear turning supports off completely
    await env.bridge.undo();
    assert.equal(env.fallbacks.length, 0);

    const clearOffJson = await env.bridge.supportInterface(
      encodeSupportInterfacePlanClearRequest({ keepStandardSupports: false }),
    );
    assert.ok(clearOffJson);
    const clearOffReply = decodeSupportInterfaceReply(clearOffJson);
    assert.equal(clearOffReply.kind, 'planned');
    await env.bridge.transactionIntents({
      version: PROJECT_INTENT_VERSION,
      label: encodeText(clearOffReply.undoLabel),
      commands: clearOffReply.commands,
    });
    assert.equal(env.fallbacks.length, 0, 'Clear(keepStandardSupports=false) must preserve Rust/TS parity');
    const afterOff = env.session.project.getSnapshot().state;
    assert.equal(afterOff.settingsOverrides?.['enable_support'], '0');
  } finally {
    env.dispose();
  }
});

console.log(`support-interface-batch tests: ${passed} passed`);
