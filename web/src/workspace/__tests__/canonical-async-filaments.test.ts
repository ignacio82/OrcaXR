/**
 * Filament assignment, filament remapping and wipe-tower placement through the
 * guarded asynchronous session route: each waits for acknowledgement, keeps
 * exact undo, and a queued edit refuses a competing one instead of rebasing.
 */
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { AsyncSessionError } from '../../project/AsyncEditorSession';
import { entityId, seededRandom, UuidIdSource } from '../../project/domain/ids';
import { identityTransform, type PhysicalFilament } from '../../project/domain/model';
import { BbsProjectImportParser } from '../../project/import/BbsProjectImportParser';
import { ReplaceProjectCommand } from '../../project/commands';
import { cloneProjectState } from '../../project/domain/canonical';
import { CanonicalWorkspaceController } from '../CanonicalWorkspaceController';

function setup() {
  const controller = CanonicalWorkspaceController.createEmpty({
    idSource: new UuidIdSource(seededRandom(0xf11a)),
    clock: () => '2026-10-08T00:00:00.000Z',
    parent: new THREE.Scene(),
    mapping: { bedSizeMm: [270, 270], worldUnitsPerMm: 0.00175 },
    projectImportParser: new BbsProjectImportParser(),
    toolCount: 2,
  });
  const geometry = new THREE.BoxGeometry(10, 10, 10);
  const imported = controller.importBufferGeometry(geometry, { name: 'Cube', transform: identityTransform() });
  geometry.dispose();
  const filament = (key: string, toolId: number, color: string): PhysicalFilament => ({
    id: entityId<'physical-filament'>(`import:async-filaments:${key}`),
    name: `${key} PLA`,
    toolId,
    material: 'PLA',
    color,
    config: {},
    enabled: true,
  });
  const physical = [filament('first', 0, '#FF0000'), filament('second', 1, '#0000FF')];
  controller.setSlicingConfiguration({
    printer: { profileId: 'snapmaker-u1', toolCount: 2 },
    config: {},
    filaments: { physical, mixed: [] },
  });
  const [first, second] = physical.map((entry) => entry.id);
  return { controller, imported, first, second };
}
const footprint = (controller: CanonicalWorkspaceController) => ({
  summary: controller.getSummary(),
  identity: controller.captureProjectExportGuard(),
});
const stale = (error: unknown) => error instanceof AsyncSessionError && error.code === 'stale';
let passed = 0;
async function test(name: string, run: () => Promise<void>) {
  await run();
  passed++;
  console.log(`  ✓ ${name}`);
}

await test('assignment and remap wait for acknowledgement and undo exactly', async () => {
  const { controller, imported, first, second } = setup();
  try {
    const object = { kind: 'object' as const, id: imported.objectId };
    const local = () => controller.getFilamentAssignmentSnapshot([object]).scopes[0].localFilamentId;
    const before = footprint(controller);
    const pending = controller.setFilamentAssignments(
      [object],
      second,
      controller.getFilamentAssignmentSnapshot([object]),
    );
    assert.deepEqual(footprint(controller), before, 'nothing applies before acknowledgement');
    assert.equal(await pending, true);
    assert.equal(local(), second);
    assert.equal(
      await controller.setFilamentAssignments([object], second, controller.getFilamentAssignmentSnapshot([object])),
      false,
      'an exact repeat changes nothing',
    );

    const remapping = controller.remapFilaments([second], first);
    assert.equal(local(), second);
    await remapping;
    assert.equal(local(), first);
    assert.equal(await controller.undoAsync(), true);
    assert.equal(local(), second);
    assert.equal(await controller.undoAsync(), true);
    assert.equal(controller.captureProjectExportGuard().semanticHash, before.identity.semanticHash);
  } finally {
    controller.dispose();
  }
});

await test('wipe-tower placement waits for acknowledgement and refuses a competing edit', async () => {
  const { controller } = setup();
  try {
    const plateId = controller.getSummary().activePlateId;
    const before = footprint(controller);
    const placing = controller.autoPlaceWipeTower(plateId, { bedSizeMm: [256, 256] });
    assert.deepEqual(footprint(controller), before);
    const pick = await placing;
    assert.deepEqual(controller.getPlateWipeTower(plateId)?.positionMm, [pick.xMm, pick.yMm]);
    await controller.setPlateWipeTower(plateId, undefined);
    assert.equal(controller.getPlateWipeTower(plateId), undefined);

    const competing = controller.autoPlaceWipeTower(plateId, { bedSizeMm: [256, 256] });
    controller.setProjectConfig({ edit_probe: 'newer' });
    const newer = footprint(controller);
    await assert.rejects(competing, stale);
    assert.deepEqual(footprint(controller), newer);
    assert.equal(controller.getPlateWipeTower(plateId), undefined);
  } finally {
    controller.dispose();
  }
});

await test('a recreate plan applies as one guarded intent: slots adopted, a recipe assigned, exact undo', async () => {
  const { controller } = setup();
  try {
    // A volume whose source colour no loaded filament matches.
    const session = controller['session'];
    const state = cloneProjectState(session.project.getSnapshot().state);
    const volume = state.plates[0].objects[0].volumes[0];
    volume.extensionData = { 'orcaxr:sourceMaterial': { color: '#FF8000', name: 'Orange part' } };
    delete state.plates[0].objects[0].filamentId;
    delete volume.filamentId;
    session.execute(new ReplaceProjectCommand(state));
    const before = footprint(controller);
    const printerSlots = [
      { toolId: 0, color: '#FF0000', material: 'PLA', subType: 'Matte', vendor: 'Snapmaker' },
      { toolId: 1, color: '#FFFF00', material: 'PLA' },
      { toolId: 2, color: '#FFFFFF', material: 'PLA', vendor: 'Snapmaker' },
      { toolId: 3, color: '#000000', material: 'PLA', subType: 'Matte' },
    ];
    const plan = controller.planRecreateModelColors({ printerSlots, allowNewFullSpectrumRecipes: true });
    assert.equal(plan.matches.length, 1);
    const pending = controller.recreateModelColors(plan);
    assert.deepEqual(footprint(controller), before, 'nothing applies before acknowledgement');
    assert.equal(await pending, true);

    const after = session.project.getSnapshot().state;
    assert.deepEqual(
      after.filaments.physical.map((filament) => [filament.toolId, filament.color]),
      printerSlots.map((slot) => [slot.toolId, slot.color]),
    );
    assert.equal(after.printer.toolCount, 4);
    assert.equal(after.filaments.mixed.length, 1);
    assert.equal(after.plates[0].objects[0].volumes[0].filamentId, after.filaments.mixed[0].id);
    const physicalIds = new Set(after.filaments.physical.map((filament) => filament.id));
    assert.ok(after.filaments.mixed[0].components.every((component) => physicalIds.has(component.filamentId as never)));
    const summary = controller.getSummary();
    assert.equal(summary.history.undoCount, before.summary.history.undoCount + 1);
    assert.equal(summary.history.undoLabel, 'Recreate 1 model color');

    // A plan read before a newer edit refuses before anything is submitted.
    assert.equal(await controller.undoAsync(), true);
    assert.equal(controller.captureProjectExportGuard().semanticHash, before.identity.semanticHash);
    controller.setProjectConfig({ edit_probe: 'newer' });
    await assert.rejects(controller.recreateModelColors(plan), /stale|changed/i);
  } finally {
    controller.dispose();
  }
});

await test('remapModelColors swaps atomically and ThreeProjectSurface live preview isolates previewMaterials', async () => {
  const { controller } = setup();
  try {
    const snapshotInitial = controller.getProjectSnapshot();
    const [f0, f1] = snapshotInitial.state.filaments.physical.map((f) => f.id);
    const objectId = snapshotInitial.state.plates[0].objects[0].id;
    const instanceId = snapshotInitial.state.plates[0].objects[0].instances[0].id;
    const volumeId = snapshotInitial.state.plates[0].objects[0].volumes[0].id;
    await controller.remapModelColors({ kind: 'objects', objectIds: [objectId] }, [
      { sourceFilamentId: null, destinationFilamentId: f0 },
    ]);
    const snapshotBefore = controller.getProjectSnapshot();

    const usage = await controller.getModelColorUsage({ kind: 'objects', objectIds: [objectId] });
    assert.equal(usage.scopeObjectCount, 1);
    assert.ok(usage.entries.some((e) => e.filamentId === f0));

    // Live preview swaps material without mutating canonical filamentMaterials or assertProjectionCurrent.
    const mesh = controller.surface.getVolumeMesh(instanceId, volumeId)!;
    const canonicalMaterial = mesh.material;
    controller.surface.setColorRemapPreview(snapshotBefore.revision, new Set([objectId]), new Map([[f0, '#00ff88']]));
    assert.notEqual(mesh.material, canonicalMaterial);
    assert.equal(controller.surface.hasColorRemapPreview, true);
    controller.surface.assertProjectionCurrent(snapshotBefore);

    // Clearing restores exact canonical material instance.
    controller.surface.clearColorRemapPreview();
    assert.equal(mesh.material, canonicalMaterial);
    assert.equal(controller.surface.hasColorRemapPreview, false);

    // Preview automatically clears on revision bump via atomic remapModelColors.
    controller.surface.setColorRemapPreview(snapshotBefore.revision, new Set([objectId]), new Map([[f0, '#00ff88']]));
    const receipt = await controller.remapModelColors({ kind: 'objects', objectIds: [objectId] }, [
      { sourceFilamentId: f0, destinationFilamentId: f1 },
      { sourceFilamentId: f1, destinationFilamentId: f0 },
    ]);
    assert.equal(receipt.changed, true);
    assert.equal(receipt.emptyEffectiveDelta, false);
    assert.equal(controller.surface.hasColorRemapPreview, false);

    // Undo restores exact hash.
    assert.equal(await controller.undoAsync(), true);
    assert.equal(controller.getProjectSnapshot().hash, snapshotBefore.hash);
  } finally {
    controller.dispose();
  }
});

console.log(`canonical async filament tests passed: ${passed}`);
