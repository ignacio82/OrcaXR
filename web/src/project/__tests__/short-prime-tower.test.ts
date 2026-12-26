import assert from 'node:assert/strict';
import { PINNED_ENGINE_PROVENANCE, engineSupports } from '../../slicer/pinnedEngineProvenance';
import { effectivePlateNoSparseLayers, fallbackEvaluation, cornerOfTowerPosition } from '../objects/shortPrimeTower';
import { createEmptyProject } from '../domain/model';
import { UuidIdSource, seededRandom, type PlateId } from '../domain/ids';
import { SetPlateWipeTowerCommand } from '../commands';
import { EditorSession, type ProjectSerializerPort } from '../index';
import { InMemoryAssetRepository } from '../assets';
import { buildBbsCore } from '../serialization/bbsCore';

async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  console.log(`  ✓ ${name}`);
}

function makeProject() {
  return createEmptyProject({
    idSource: new UuidIdSource(seededRandom(42)),
    now: '2026-01-01T00:00:00.000Z',
    toolCount: 4,
  });
}

await test('pinned provenance pins patch 0005 and advertises safe-no-sparse-tower on wasm and cli', () => {
  assert.ok(
    '0005-safe-no-sparse-prime-tower.patch' in PINNED_ENGINE_PROVENANCE.cliPatches,
    '0005 patch must be pinned in cliPatches',
  );
  assert.equal(engineSupports('wasm', 'safe-no-sparse-tower'), true);
  assert.equal(engineSupports('cli', 'safe-no-sparse-tower'), true);
});

await test('semanticHash distinguishes noSparseLayers undefined, false, and true and PatchFlag preserves/sets/clears', () => {
  const base = makeProject();
  const plateId = base.activePlateId;
  const session = new EditorSession({
    initialState: base,
    assets: new InMemoryAssetRepository(),
    serializer: {} as ProjectSerializerPort,
  });

  session.execute(
    new SetPlateWipeTowerCommand(
      plateId,
      { enabled: true, positionMm: [20, 200], rotationDeg: 0 },
      'Enable short tower',
      true,
    ),
  );
  const snapTrue = session.project.getSnapshot();
  assert.equal(snapTrue.state.plates[0].wipeTower?.noSparseLayers, true);

  // PatchFlag keep preserves true
  session.execute(
    new SetPlateWipeTowerCommand(
      plateId,
      { enabled: true, positionMm: [30, 200], rotationDeg: 0 },
      'Move tower',
      'keep',
    ),
  );
  assert.equal(session.project.getSnapshot().state.plates[0].wipeTower?.noSparseLayers, true);

  // PatchFlag value(false) switches to false with distinct hash
  session.execute(
    new SetPlateWipeTowerCommand(
      plateId,
      { enabled: true, positionMm: [30, 200], rotationDeg: 0 },
      'Disable short tower',
      false,
    ),
  );
  const snapFalse = session.project.getSnapshot();
  assert.equal(snapFalse.state.plates[0].wipeTower?.noSparseLayers, false);
  assert.notEqual(snapTrue.hash, snapFalse.hash);

  // PatchFlag clear clears to undefined
  session.execute(
    new SetPlateWipeTowerCommand(
      plateId,
      { enabled: true, positionMm: [30, 200], rotationDeg: 0 },
      'Clear override',
      'clear',
    ),
  );
  assert.equal(session.project.getSnapshot().state.plates[0].wipeTower?.noSparseLayers, undefined);

  // Undo restores false
  session.undo();
  assert.equal(session.project.getSnapshot().state.plates[0].wipeTower?.noSparseLayers, false);
});

await test('multi-plate BBS 3MF export fails closed to 0 when plates disagree and overwrites stale 1', () => {
  const state = makeProject();
  state.config = { ...state.config, wipe_tower_no_sparse_layers: '1' };
  const p1 = state.plates[0];
  p1.wipeTower = { enabled: true, positionMm: [10, 200], rotationDeg: 0, noSparseLayers: true };
  state.plates.push({
    ...p1,
    id: 'plate:2' as PlateId,
    name: 'Plate 2',
    order: 1,
    objects: [],
    wipeTower: { enabled: true, positionMm: [10, 200], rotationDeg: 0, noSparseLayers: false },
  });

  const projected = buildBbsCore(state, new Map());
  const settingsRaw = projected.files.get('Metadata/project_settings.config');
  assert.ok(settingsRaw, 'Metadata/project_settings.config must be written');
  const settings = JSON.parse(new TextDecoder().decode(settingsRaw)) as Record<string, unknown>;
  assert.equal(settings.wipe_tower_no_sparse_layers, '0');
  assert.ok(
    projected.warnings.some((w) => w.toLowerCase().includes('short prime tower')),
    'expected multi-plate no-sparse-layers warning',
  );
});

await test('degraded TypeScript fallback evaluation and corner classification', () => {
  const fb = fallbackEvaluation('plate:1' as PlateId);
  assert.equal(fb.status, 'unavailableTypescriptFallback');
  const bed = { xMin: 0.5, yMin: 1.0, xMax: 270.5, yMax: 271.0 };
  assert.equal(cornerOfTowerPosition(bed, [15, 220]), 'backLeft');
  assert.equal(cornerOfTowerPosition(bed, [220, 220]), 'backRight');
  assert.equal(cornerOfTowerPosition(bed, [15, 20]), 'frontLeft');
  assert.equal(cornerOfTowerPosition(bed, [220, 20]), 'frontRight');

  const state = makeProject();
  state.config = { ...state.config, wipe_tower_no_sparse_layers: '1' };
  state.plates[0].wipeTower = { enabled: true, positionMm: [10, 10], rotationDeg: 0, noSparseLayers: false };
  assert.equal(effectivePlateNoSparseLayers(state, state.plates[0]), false);
});
