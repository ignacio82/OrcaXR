import assert from 'node:assert/strict';
import test from 'node:test';
import { createProjectFixture } from '../../__tests__/fixtures';
import { InMemoryAssetRepository } from '../../assets';
import { cloneJson } from '../../domain/canonical';
import type { FilamentId, ObjectId, VolumeId } from '../../domain/ids';
import { CommandBus } from '../../history/commandBus';
import { SelectionStore } from '../../selection';
import { ProjectStore } from '../../store';
import {
  RemapModelColorsCommand,
  RemovePhysicalFilamentCommand,
  computeModelColorUsage,
  computeVolumeFilamentBindings,
  createFullSpectrumMixedFilament,
} from '../index';

function setupFourHeadProject() {
  const fixture = createProjectFixture();
  const state = fixture.state;
  state.printer.toolCount = 5;
  state.sourceAssets[0].mesh!.triangleCount = 4;
  state.plates[0].objects[0].volumes[0].source.triangleCount = 4;
  const [f0, f1] = state.filaments.physical.map((f) => f.id);
  const f2 = 'import:filament:f2' as FilamentId;
  const f3 = 'import:filament:f3' as FilamentId;
  const disabled = 'import:filament:disabled' as FilamentId;
  state.filaments.physical.push(
    { id: f2 as any, name: 'Yellow PLA', toolId: 2, material: 'PLA', color: '#ffff00', config: {}, enabled: true },
    { id: f3 as any, name: 'White PLA', toolId: 3, material: 'PLA', color: '#ffffff', config: {}, enabled: true },
    {
      id: disabled as any,
      name: 'Off PETG',
      toolId: 4,
      material: 'PETG',
      color: '#222222',
      config: {},
      enabled: false,
    },
  );
  const mixed0 = state.filaments.mixed[0].id;
  const store = new ProjectStore(state);
  const bus = new CommandBus({
    project: store,
    selection: new SelectionStore(),
    assets: new InMemoryAssetRepository(),
  });
  return { fixture, store, bus, f0, f1, f2, f3, disabled, mixed0 };
}

void test('RemapModelColors executes full 4-way swap atomically and restores exact hash on Undo', () => {
  const { fixture, store, bus, f0, f1, f2, f3 } = setupFourHeadProject();
  const state = cloneJson(store.getSnapshot().state);
  const obj = state.plates[0].objects[0];
  obj.filamentId = f0;
  obj.volumes[0].filamentId = f1;
  obj.volumes[0].annotations.color = [
    { value: f2, triangles: [0, 1] },
    { value: f3, triangles: [2] },
  ];
  obj.volumes[0].annotations.refinement = {
    color: {
      version: 2,
      triangleCount: obj.volumes[0].source.triangleCount,
      splits: [
        {
          triangle: 3,
          node: {
            kind: 'split',
            splitSides: 3,
            specialSide: 0,
            children: [
              { kind: 'leaf', state: { kind: 'assigned', value: f0 } },
              { kind: 'leaf', state: { kind: 'assigned', value: f1 } },
              { kind: 'leaf', state: { kind: 'assigned', value: f2 } },
              { kind: 'leaf', state: { kind: 'assigned', value: f3 } },
            ],
          },
        },
      ],
    },
  };
  obj.layerRanges = [{ id: 'import:range:1' as any, minZMm: 0, maxZMm: 1, filamentId: f3, config: {} }];
  store.replaceState(state, { reason: 'test-setup', dirtyCategories: ['projectData'] });

  const beforeHash = store.getSnapshot().hash;
  const usageBefore = computeModelColorUsage(store.getSnapshot(), {
    kind: 'objects',
    objectIds: [fixture.ids.object],
  });
  assert.deepEqual(
    usageBefore.entries.map((e) => e.filamentId),
    [f0, f1, f2, f3],
  );
  assert.equal(usageBefore.entries[2].paintedFacetCount, 3); // 2 whole + 1 refined leaf

  const revBefore = store.getSnapshot().revision;
  bus.execute(
    new RemapModelColorsCommand({ kind: 'objects', objectIds: [fixture.ids.object] }, [
      { sourceFilamentId: f0, destinationFilamentId: f1 },
      { sourceFilamentId: f1, destinationFilamentId: f2 },
      { sourceFilamentId: f2, destinationFilamentId: f3 },
      { sourceFilamentId: f3, destinationFilamentId: f0 },
    ]),
  );
  assert.ok(store.getSnapshot().revision > revBefore);
  assert.equal(bus.getHistorySnapshot().undoCount, 1);
  assert.equal(bus.getHistorySnapshot().undoLabel, 'Change 4 model colors');

  const afterObj = store.getSnapshot().state.plates[0].objects[0];
  assert.equal(afterObj.filamentId, f1);
  assert.equal(afterObj.volumes[0].filamentId, f2);
  assert.equal(afterObj.layerRanges[0].filamentId, f0);

  bus.undo();
  assert.equal(store.getSnapshot().hash, beforeHash);
});

void test('RemapModelColors collapses newly homogeneous subdivided refinement splits on merge', () => {
  const { fixture, store, bus, f0, f1 } = setupFourHeadProject();
  const state = cloneJson(store.getSnapshot().state);
  const vol = state.plates[0].objects[0].volumes[0];
  vol.annotations.color = [];
  vol.annotations.refinement = {
    color: {
      version: 2,
      triangleCount: vol.source.triangleCount,
      splits: [
        {
          triangle: 0,
          node: {
            kind: 'split',
            splitSides: 3,
            specialSide: 0,
            children: [
              { kind: 'leaf', state: { kind: 'assigned', value: f0 } },
              { kind: 'leaf', state: { kind: 'assigned', value: f1 } },
              { kind: 'leaf', state: { kind: 'assigned', value: f0 } },
              { kind: 'leaf', state: { kind: 'assigned', value: f1 } },
            ],
          },
        },
      ],
    },
  };
  store.replaceState(state, { reason: 'test-setup', dirtyCategories: ['projectData'] });

  bus.execute(
    new RemapModelColorsCommand({ kind: 'objects', objectIds: [fixture.ids.object] }, [
      { sourceFilamentId: f1, destinationFilamentId: f0 },
    ]),
  );
  const updatedVol = store.getSnapshot().state.plates[0].objects[0].volumes[0];
  assert.equal(updatedVol.annotations.refinement, undefined);
  assert.deepEqual(updatedVol.annotations.color, [{ value: f0, triangles: [0] }]);
});

void test('RemapModelColors allows physical -> virtual without mutating recipe ingredients, wipeTower, or forbidden roles', () => {
  const { fixture, store, bus, f0, f2, disabled, mixed0 } = setupFourHeadProject();
  const state = cloneJson(store.getSnapshot().state);
  const obj = state.plates[0].objects[0];
  obj.filamentId = disabled; // overridden object default — must still be reported & remapped (preflight parity)
  obj.volumes[0].filamentId = f0;
  // Add a parameter-modifier (allowed filamentId) and negative-volume (forbidden filamentId)
  const topo = obj.volumes[0].annotations.topologyRevision;
  const modVol = cloneJson(obj.volumes[0]);
  modVol.id = 'import:volume:mod' as VolumeId;
  modVol.role = 'parameter-modifier';
  modVol.filamentId = f0;
  modVol.annotations = { topologyRevision: topo, color: [], support: [], seam: [], fuzzySkin: [], brim: [] };
  const negVol = cloneJson(obj.volumes[0]);
  negVol.id = 'import:volume:neg' as VolumeId;
  negVol.role = 'negative-volume';
  delete negVol.filamentId;
  negVol.annotations = { topologyRevision: topo, color: [], support: [], seam: [], fuzzySkin: [], brim: [] };
  obj.volumes.push(modVol, negVol);
  state.plates[0].wipeTower = { enabled: true, positionMm: [10, 10], rotationDeg: 0, filamentId: f0 };
  state.customGcode.push({
    id: 'import:gcode:1' as any,
    scope: 'plate',
    plateId: fixture.ids.plate,
    trigger: 'before-layer',
    code: '',
    layerEvent: { type: 'color-change', topZMm: 1, toolIndex: 1, filamentId: f0, color: '#ff0000' },
  });
  store.replaceState(state, { reason: 'test-setup', dirtyCategories: ['projectData'] });

  const usage = computeModelColorUsage(store.getSnapshot(), { kind: 'plate', plateId: fixture.ids.plate });
  const f0Entry = usage.entries.find((e) => e.filamentId === f0);
  const disabledEntry = usage.entries.find((e) => e.filamentId === disabled);
  assert.ok(f0Entry);
  assert.equal(f0Entry.referencedByWipeTower, true);
  assert.equal(f0Entry.layerEventCount, 1);
  assert.equal(f0Entry.referencedByLayerEventCount, 0);
  assert.ok(disabledEntry, 'overridden disabled object.filamentId must be reported for preflight');

  const mixedBefore = cloneJson(store.getSnapshot().state.filaments.mixed);
  bus.execute(
    new RemapModelColorsCommand({ kind: 'plate', plateId: fixture.ids.plate }, [
      { sourceFilamentId: f0, destinationFilamentId: mixed0 },
      { sourceFilamentId: disabled, destinationFilamentId: f2 },
    ]),
  );

  const after = store.getSnapshot().state;
  assert.deepEqual(after.filaments.mixed, mixedBefore, 'mixed recipe components must stay untouched');
  assert.equal(after.plates[0].objects[0].filamentId, f2);
  assert.equal(after.plates[0].objects[0].volumes[0].filamentId, mixed0);
  assert.equal(after.plates[0].objects[0].volumes[1].filamentId, mixed0);
  assert.equal(after.plates[0].objects[0].volumes[2].filamentId, undefined);
  assert.equal(after.plates[0].wipeTower?.filamentId, f0, 'wipeTower must never be remapped to virtual');
  assert.equal(after.customGcode[0].layerEvent?.filamentId, mixed0, 'in-scope plate layerEvent is remapped');
  assert.equal(after.customGcode[0].layerEvent?.toolIndex, 6, 'remapped layerEvent toolIndex tracks enabled slot');
  assert.equal(after.customGcode[0].layerEvent?.color, '#800080', 'remapped layerEvent color tracks destination');

  // Undo restores the original layerEvent, then add a second object and verify partial-plate
  // `objects` scope leaves the plate-wide layerEvent untouched and reports it as advisory.
  bus.undo();
  const partialState = cloneJson(store.getSnapshot().state);
  const secondObj = cloneJson(partialState.plates[0].objects[0]);
  secondObj.id = 'import:object:second' as ObjectId;
  secondObj.volumes = [cloneJson(secondObj.volumes[0])];
  secondObj.volumes[0].id = 'import:volume:second' as VolumeId;
  secondObj.instances[0].id = 'import:instance:second' as any;
  secondObj.layerRanges = [];
  partialState.plates[0].objects.push(secondObj);
  store.replaceState(partialState, { reason: 'test-partial', dirtyCategories: ['projectData'] });

  const partialUsage = computeModelColorUsage(store.getSnapshot(), {
    kind: 'objects',
    objectIds: [fixture.ids.object],
  });
  const partialF0 = partialUsage.entries.find((e) => e.filamentId === f0);
  assert.ok(partialF0);
  assert.equal(partialF0.layerEventCount, 0);
  assert.equal(partialF0.referencedByLayerEventCount, 1);

  bus.execute(
    new RemapModelColorsCommand({ kind: 'objects', objectIds: [fixture.ids.object] }, [
      { sourceFilamentId: f0, destinationFilamentId: mixed0 },
    ]),
  );
  assert.equal(
    store.getSnapshot().state.customGcode[0].layerEvent?.filamentId,
    f0,
    'partial-plate object scope keeps plate-wide layerEvent untouched',
  );

  const bindings = computeVolumeFilamentBindings(after, { kind: 'plate', plateId: fixture.ids.plate });
  assert.equal(bindings.get(obj.volumes[0].id), mixed0);
  assert.equal(bindings.get(modVol.id), mixed0);
  assert.equal(bindings.has(negVol.id), false);
});

void test('RemapModelColors discovers and remaps layer-swap-only tool-change bands atomically', () => {
  const { fixture, store, bus, f0, f1, f2, f3 } = setupFourHeadProject();
  const state = cloneJson(store.getSnapshot().state);
  const obj = state.plates[0].objects[0];
  obj.filamentId = f0;
  delete obj.volumes[0].filamentId;
  obj.volumes[0].annotations.color = [];
  delete obj.volumes[0].annotations.refinement;
  obj.layerRanges = [];
  state.customGcode = [
    {
      id: 'import:gcode:band1' as any,
      scope: 'plate',
      plateId: fixture.ids.plate,
      trigger: 'before-layer',
      code: '',
      layerEvent: { type: 'tool-change', topZMm: 23.56, toolIndex: 2, color: '#ff66cc' },
    },
    {
      id: 'import:gcode:band2' as any,
      scope: 'plate',
      plateId: fixture.ids.plate,
      trigger: 'before-layer',
      code: '',
      layerEvent: { type: 'tool-change', topZMm: 46.92, toolIndex: 3, color: '#ffff00' },
    },
  ];
  store.replaceState(state, { reason: 'test-layer-bands', dirtyCategories: ['projectData'] });

  const usage = computeModelColorUsage(store.getSnapshot(), { kind: 'plate', plateId: fixture.ids.plate });
  assert.deepEqual(
    usage.entries.map((e) => [e.filamentId, e.objectCount, e.layerEventCount]),
    [
      [f0, 1, 0],
      [f1, 0, 1],
      [f2, 0, 1],
    ],
  );

  const beforeHash = store.getSnapshot().hash;
  bus.execute(
    new RemapModelColorsCommand({ kind: 'objects', objectIds: [fixture.ids.object] }, [
      { sourceFilamentId: f1, destinationFilamentId: f3 },
      { sourceFilamentId: f2, destinationFilamentId: f1 },
    ]),
  );
  const after = store.getSnapshot().state;
  assert.equal(after.customGcode[0].layerEvent?.filamentId, f3);
  assert.equal(after.customGcode[0].layerEvent?.toolIndex, 4);
  assert.equal(after.customGcode[0].layerEvent?.color, '#ffffff');
  assert.equal(after.customGcode[1].layerEvent?.filamentId, f1);
  assert.equal(after.customGcode[1].layerEvent?.toolIndex, 2);
  assert.equal(after.customGcode[1].layerEvent?.color, '#0000ff');

  bus.undo();
  assert.equal(store.getSnapshot().hash, beforeHash);
});

void test('RemovePhysicalFilament removes unused middle slot without shifting IDs and remaps in-use slot atomically', () => {
  const { fixture, store, bus, f0, f1, f2, f3 } = setupFourHeadProject();
  const state = cloneJson(store.getSnapshot().state);
  const obj = state.plates[0].objects[0];
  obj.filamentId = f0;
  delete obj.volumes[0].filamentId;
  obj.volumes[0].annotations.color = [];
  delete obj.volumes[0].annotations.refinement;
  obj.layerRanges = [];
  state.filaments.mixed = [];
  state.customGcode = [
    {
      id: 'import:gcode:band' as any,
      scope: 'plate',
      plateId: fixture.ids.plate,
      trigger: 'before-layer',
      code: '',
      layerEvent: { type: 'tool-change', topZMm: 20, toolIndex: 4, color: '#ffffff' },
    },
  ];
  store.replaceState(state, { reason: 'test-remove-physical', dirtyCategories: ['projectData'] });
  const initialHash = store.getSnapshot().hash;

  // 1. Remove unused middle filament f1 -> f2 & f3 keep their IDs, layerEvent toolIndex shifts 4 -> 3.
  bus.execute(new RemovePhysicalFilamentCommand(f1 as any));
  let cur = store.getSnapshot().state;
  assert.deepEqual(
    cur.filaments.physical.map((f) => [f.id, f.toolId]),
    [
      [f0, 0],
      [f2, 1],
      [f3, 2],
      ['import:filament:disabled', 3],
    ],
  );
  assert.equal(cur.customGcode[0].layerEvent?.toolIndex, 3);

  // 2. Removing in-use f3 without a replacement refuses cleanly.
  assert.throws(() => bus.execute(new RemovePhysicalFilamentCommand(f3 as any)), /still used/i);

  // 3. Removing in-use f3 with replacement f0 remaps the layer event atomically.
  bus.execute(new RemovePhysicalFilamentCommand(f3 as any, f0));
  cur = store.getSnapshot().state;
  assert.equal(
    cur.filaments.physical.some((f) => f.id === f3),
    false,
  );
  assert.equal(cur.customGcode[0].layerEvent?.filamentId, f0);
  assert.equal(cur.customGcode[0].layerEvent?.toolIndex, 1);

  // 4. Undo both steps restores exact initial hash.
  bus.undo();
  bus.undo();
  assert.equal(store.getSnapshot().hash, initialHash);
});

void test('RemapModelColors handles unassigned (null) + inline mix atomically and skips orphan mixes on no-op', () => {
  const { fixture, store, bus, f0, f1, f2 } = setupFourHeadProject();
  const state = cloneJson(store.getSnapshot().state);
  const obj = state.plates[0].objects[0];
  delete obj.filamentId;
  delete obj.volumes[0].filamentId;
  obj.volumes[0].annotations.color = [];
  store.replaceState(state, { reason: 'test-setup', dirtyCategories: ['projectData'] });

  const usage = computeModelColorUsage(store.getSnapshot(), { kind: 'project' });
  assert.deepEqual(
    usage.entries.map((e) => e.filamentId),
    [null],
  );

  const inlineMix = createFullSpectrumMixedFilament('import:mixed:new1' as any, state.filaments.physical, {
    mode: 'ratio',
    name: 'New Mix',
    displayColor: '#ff8800',
    componentFilamentIds: [f0, f1],
    mixBPercent: 50,
  });
  // No-op mapping on unused f2 must NOT insert orphan inlineMix
  const revBeforeNoop = store.getSnapshot().revision;
  bus.execute(
    new RemapModelColorsCommand(
      { kind: 'objects', objectIds: [fixture.ids.object] },
      [{ sourceFilamentId: f2, destinationFilamentId: inlineMix.id }],
      [inlineMix],
    ),
  );
  assert.equal(store.getSnapshot().revision, revBeforeNoop);
  assert.equal(bus.getHistorySnapshot().undoCount, 0);
  assert.equal(
    store.getSnapshot().state.filaments.mixed.some((m) => m.id === inlineMix.id),
    false,
  );

  // Mapping unassigned null -> inlineMix inserts inlineMix and assigns object atomically
  bus.execute(
    new RemapModelColorsCommand(
      { kind: 'objects', objectIds: [fixture.ids.object] },
      [{ sourceFilamentId: null, destinationFilamentId: inlineMix.id }],
      [inlineMix],
    ),
  );
  assert.ok(store.getSnapshot().revision > revBeforeNoop);
  assert.equal(store.getSnapshot().state.plates[0].objects[0].filamentId, inlineMix.id);
  assert.equal(
    store.getSnapshot().state.filaments.mixed.some((m) => m.id === inlineMix.id),
    true,
  );

  bus.undo();
  assert.equal(store.getSnapshot().state.plates[0].objects[0].filamentId, undefined);
  assert.equal(
    store.getSnapshot().state.filaments.mixed.some((m) => m.id === inlineMix.id),
    false,
  );
});

void test('RemapModelColors allows remapping over-limit >64 filament projects when newMixedFilaments is empty', () => {
  const { fixture, store, bus, f0, f1 } = setupFourHeadProject();
  const state = cloneJson(store.getSnapshot().state);
  state.printer.toolCount = 66;
  for (let i = state.filaments.physical.length; i < 66; i += 1) {
    state.filaments.physical.push({
      id: `import:filament:extra${i}` as any,
      name: `Extra ${i}`,
      toolId: i,
      material: 'PLA',
      color: '#cccccc',
      config: {},
      enabled: true,
    });
  }
  state.plates[0].objects[0].filamentId = f0;
  store.replaceState(state, { reason: 'test-setup', dirtyCategories: ['projectData'] });

  const usage = computeModelColorUsage(store.getSnapshot(), { kind: 'plate', plateId: fixture.ids.plate });
  assert.equal(usage.remainingFilamentBudget, 0);

  // Remapping without inline mixes succeeds even over 64
  const revOver64 = store.getSnapshot().revision;
  bus.execute(
    new RemapModelColorsCommand({ kind: 'objects', objectIds: [fixture.ids.object] }, [
      { sourceFilamentId: f0, destinationFilamentId: f1 },
    ]),
  );
  assert.ok(store.getSnapshot().revision > revOver64);

  // Adding a new inline mix when over 64 is rejected
  const blockedMix = createFullSpectrumMixedFilament(
    'import:mixed:over64' as any,
    state.filaments.physical.slice(0, 4),
    {
      mode: 'ratio',
      name: 'Over 64',
      displayColor: '#ff00ff',
      componentFilamentIds: [f0, f1],
      mixBPercent: 50,
    },
  );
  assert.throws(
    () =>
      bus.execute(
        new RemapModelColorsCommand(
          { kind: 'objects', objectIds: [fixture.ids.object] },
          [{ sourceFilamentId: f1, destinationFilamentId: blockedMix.id }],
          [blockedMix],
        ),
      ),
    /64-filament engine limit/,
  );
});
