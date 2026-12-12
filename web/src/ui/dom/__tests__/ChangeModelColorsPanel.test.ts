import assert from 'node:assert/strict';
import test from 'node:test';
import { createProjectFixture } from '../../../project/__tests__/fixtures';
import { AsyncSessionError, type AsyncSessionGuard } from '../../../project/AsyncEditorSession';
import { ProjectReceiptUnavailableError } from '../../../project/LocalProjectSessionTransport';
import type { FilamentId } from '../../../project/domain/ids';
import { computeModelColorUsage } from '../../../project/filaments/colorUsage';
import {
  ChangeModelColorsController,
  type ChangeModelColorsHost,
} from '../../../workspace/ChangeModelColorsController';

function setupController() {
  const fixture = createProjectFixture();
  const state = fixture.state;
  const [f0, f1] = state.filaments.physical.map((f) => f.id);
  state.filaments.physical[1].material = 'PETG';
  state.plates[0].objects[0].filamentId = f0;
  state.plates[0].objects[0].volumes[0].filamentId = f1;
  state.plates[0].objects[0].instances.push({
    ...state.plates[0].objects[0].instances[0],
    id: 'import:instance:2' as any,
  });
  state.plates[0].wipeTower = {
    enabled: true,
    positionMm: [10, 10],
    rotationDeg: 0,
    filamentId: f0,
  };
  let revision = 1;
  const hash = 'hash-1';
  const previewCalls: Array<ReadonlyMap<FilamentId | null, string>> = [];
  let previewCleared = 0;
  let applyMode: 'ok' | 'noop' | 'stale' | 'unavailable' = 'ok';
  let lastAppliedMappings: readonly { sourceFilamentId: FilamentId | null; destinationFilamentId: FilamentId }[] = [];
  const guard: AsyncSessionGuard = {
    generation: Symbol('test'),
    project: { projectId: fixture.ids.project, revision: 1, semanticHash: hash, assetFingerprint: 'assets' },
    historyRevision: 0,
  };

  const host: ChangeModelColorsHost = {
    getProjectState: () => ({ revision, hash, state }),
    captureSessionGuard: () => guard,
    getSelectedObjectIds: () => [fixture.ids.object],
    getActivePlateId: () => fixture.ids.plate,
    getModelColorUsage: async (scope) => computeModelColorUsage({ state, revision, hash } as any, scope),
    remapModelColors: async (_scope, mappings) => {
      lastAppliedMappings = mappings;
      if (applyMode === 'stale') throw new AsyncSessionError('stale');
      if (applyMode === 'unavailable') throw new ProjectReceiptUnavailableError(true);
      if (applyMode === 'noop') return { changed: false, emptyEffectiveDelta: true, revision };
      revision += 1;
      return { changed: true, emptyEffectiveDelta: false, revision };
    },
    setColorRemapPreview: (_rev, _scope, map) => {
      previewCalls.push(new Map(map));
    },
    clearColorRemapPreview: () => {
      previewCleared += 1;
    },
  };
  return {
    fixture,
    f0,
    f1,
    controller: new ChangeModelColorsController(host),
    previewCalls,
    getPreviewCleared: () => previewCleared,
    setApplyMode: (m: typeof applyMode) => {
      applyMode = m;
    },
    bumpRevision: () => {
      revision += 1;
    },
    getLastAppliedMappings: () => lastAppliedMappings,
  };
}

void test('ChangeModelColorsController supports simultaneous swap, warnings, live preview, and apply', async () => {
  const { controller, f0, f1, previewCalls, getLastAppliedMappings } = setupController();
  await controller.open();
  let st = controller.getState();
  assert.equal(st.isOpen, true);
  assert.equal(st.scopeMode, 'selected');
  assert.ok((st.usage?.entries.length ?? 0) >= 2);

  // One-tap swap stages both f0 -> f1 and f1 -> f0 simultaneously + pushes live preview.
  controller.swapFirstTwo();
  st = controller.getState();
  assert.equal(st.activeChangeCount, 2);
  assert.equal(st.draftDestinations.get(f0), f1);
  assert.equal(st.draftDestinations.get(f1), f0);
  assert.equal(st.warnings.mergeConflict, false);
  assert.equal(st.warnings.materialMismatch, true);
  assert.equal(st.warnings.sharedCopyInstanceCount, 2);
  assert.equal(st.warnings.wipeTowerUntouched, true);
  assert.ok(previewCalls.length >= 1);

  // Merging both into f1 triggers mergeConflict warning.
  controller.setDestination(f1, f1); // clears f1 -> f0, leaving f0 -> f1 while f1 stays f1
  st = controller.getState();
  assert.equal(st.warnings.mergeConflict, true);

  // Restore swap and apply.
  controller.setDestination(f1, f0);
  const applied = await controller.apply();
  assert.equal(applied, true);
  assert.equal(controller.getState().isOpen, false);
  assert.equal(getLastAppliedMappings().length, 2);
});

void test('ChangeModelColorsController preserves draft on stale error and fails closed on receiptUnavailable', async () => {
  const { controller, f0, f1, setApplyMode, bumpRevision } = setupController();
  await controller.open();
  controller.setDestination(f0, f1);

  setApplyMode('stale');
  const ok1 = await controller.apply();
  assert.equal(ok1, false);
  assert.equal(controller.getState().stale, true);
  assert.equal(controller.getState().draftDestinations.get(f0), f1);

  bumpRevision();
  await controller.reloadAfterStale();
  assert.equal(controller.getState().stale, false);
  assert.equal(controller.getState().draftDestinations.get(f0), f1);

  setApplyMode('unavailable');
  const ok2 = await controller.apply();
  assert.equal(ok2, false);
  assert.equal(controller.getState().unknownOutcome, true);
});
