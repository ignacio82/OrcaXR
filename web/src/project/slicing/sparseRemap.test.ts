import assert from 'node:assert/strict';

import { InMemoryAssetRepository, assetBundleFingerprint } from '../assets';
import { cloneProjectState, projectFingerprint } from '../domain/canonical';
import { entityId } from '../domain/ids';
import type { ProjectState } from '../domain/model';
import { Bbs3mfProjectSerializer } from '../serialization/Bbs3mfProjectSerializer';
import { readSafeZip } from '../serialization/deterministicZip';
import { createProjectFixture } from '../__tests__/fixtures';
import { projectPlateArchiveForSlice } from './plateProjection';
import { runCanonicalSlicePreflight } from './preflight';
import { CanonicalStateProfileResolver } from './profileResolver';
import { CanonicalSliceJobCoordinator } from './SliceJobCoordinator';
import type { CanonicalProjectSliceSnapshot, SliceRouteMetadata } from './types';

let passed = 0;
function test(name: string, run: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(run)
    .then(() => {
      passed += 1;
      console.log(`  ✓ ${name}`);
    });
}

function makeSparseMultiPlateFixture() {
  const fixture = createProjectFixture();
  const state = cloneProjectState(fixture.state);
  state.printer.toolCount = 4;

  const slot2Id = entityId<'physical-filament'>('import:sparse:physical-2');
  const slot3Id = entityId<'physical-filament'>('import:sparse:physical-3');
  state.filaments.physical[0].color = '#FF0000';
  state.filaments.physical[0].nozzleDiameterMm = 0.4;
  state.filaments.physical[1].color = '#0000FF';
  state.filaments.physical[1].material = 'PETG';
  state.filaments.physical[1].nozzleDiameterMm = 0.4;
  state.filaments.physical.push(
    {
      id: slot2Id,
      name: 'Green PLA Silk',
      toolId: 2,
      presetId: 'Elegoo PLA Silk @ECC',
      material: 'PLA',
      color: '#00FF00',
      nozzleDiameterMm: 0.4,
      config: {
        filament_type: 'PLA',
        nozzle_temperature_range_low: '200',
        nozzle_temperature_range_high: '230',
        filament_start_gcode: '; start comment; keep semicolons\nM106 S0',
      },
      enabled: true,
    },
    {
      id: slot3Id,
      name: 'White TPU',
      toolId: 3,
      material: 'TPU',
      color: '#FFFFFF',
      nozzleDiameterMm: 0.4,
      config: { filament_type: 'TPU' },
      enabled: true,
    },
  );

  // Single-extruder printer config (Elegoo Centauri Carbon style) with 4-slot vectors.
  state.config.nozzle_diameter = '0.4';
  state.config.filament_colour = '#FF0000;#0000FF;#00FF00;#FFFFFF';
  state.config.extruder_colour = '#FF0000;#0000FF;#00FF00;#FFFFFF';
  state.config.nozzle_temperature = ['220', '245', '215', '230'];
  state.config.nozzle_temperature_initial_layer = ['225', '250', '220', '235'];
  state.config.textured_plate_temp = ['60', '80', '55', '40'];
  state.config.filament_flow_ratio = ['0.98', '0.95', '1.02', '1.0'];
  state.config.filament_max_volumetric_speed = ['21', '12', '15', '4'];
  state.config.filament_start_gcode = [
    '; slot 1; gcode',
    '; slot 2; gcode',
    '; slot 3; green silk gcode',
    '; slot 4; gcode',
  ];
  state.config.flush_volumes_matrix = Array.from({ length: 16 }, (_, i) => String(i * 10));
  state.config.flush_volumes_vector = ['140', '140', '120', '120', '90', '110', '80', '80'];

  // Plate 1 (existing) stays multi-filament; Plate 2 uses ONLY slot 3 (Green PLA Silk, toolId 2).
  const plate2Id = entityId<'plate'>('import:sparse:plate-2');
  const plate2Obj = cloneProjectState(state).plates[0].objects[0];
  plate2Obj.id = entityId<'object'>('import:sparse:object-2');
  plate2Obj.name = 'Green Part';
  plate2Obj.filamentId = slot2Id;
  plate2Obj.config.wall_filament = '3';
  plate2Obj.volumes[0].id = entityId<'volume'>('import:sparse:volume-2');
  delete plate2Obj.volumes[0].filamentId;
  plate2Obj.volumes[0].annotations.color = [];
  plate2Obj.instances[0].id = entityId<'instance'>('import:sparse:instance-2');
  plate2Obj.layerRanges = [];

  state.plates.push({
    id: plate2Id,
    name: 'Plate 2',
    order: 1,
    printable: true,
    config: {},
    wipeTower: {
      enabled: false,
      positionMm: [100, 100],
      rotationDeg: 0,
      filamentId: fixture.ids.physical0,
    },
    objects: [plate2Obj],
  });

  const assets = new InMemoryAssetRepository();
  assets.put(fixture.asset.descriptor, fixture.asset.bytes);
  const snapshot: CanonicalProjectSliceSnapshot = {
    state,
    assets: [fixture.asset],
    sourceRevision: 3,
    sourceHash: projectFingerprint(state),
    sourceAssetHash: assetBundleFingerprint([fixture.asset]),
  };
  return { fixture, state, assets, snapshot, plate2Id, slot2Id, slot3Id };
}

function decoder(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

async function runAll(): Promise<void> {
  await test('remaps a sparse slot-3 plate to tool 0 on a single-extruder printer and preserves all filament settings in BBS 3MF', async () => {
    const { state, snapshot, plate2Id, slot2Id } = makeSparseMultiPlateFixture();
    const beforeFingerprint = projectFingerprint(state);

    const projection = projectPlateArchiveForSlice(snapshot, plate2Id);
    assert.ok(projection.sparseFilamentRemap, 'expected sparse remap notice');
    assert.equal(projection.sparseFilamentRemap.filamentId, slot2Id);
    assert.equal(projection.sparseFilamentRemap.fromToolId, 2);
    assert.equal(projection.sparseFilamentRemap.toToolId, 0);
    assert.match(projection.sparseFilamentRemap.warning, /Green PLA Silk.*tool 3.*remap it to tool 1/);

    const projected = projection.archive.state;
    assert.equal(projected.printer.toolCount, 1);
    assert.equal(projected.filaments.physical.length, 1);
    assert.equal(projected.filaments.mixed.length, 0);
    assert.equal(projected.filaments.physical[0].id, slot2Id);
    assert.equal(projected.filaments.physical[0].toolId, 0);
    assert.equal(projected.filaments.physical[0].color, '#00FF00');
    assert.equal(projected.plates[0].objects[0].config.wall_filament, '1');
    assert.equal(projected.plates[0].wipeTower?.filamentId, undefined);
    assert.deepEqual(projected.config.nozzle_temperature, ['215']);
    assert.deepEqual(projected.config.filament_flow_ratio, ['1.02']);
    assert.deepEqual(projected.config.filament_max_volumetric_speed, ['15']);
    assert.deepEqual(projected.config.filament_start_gcode, ['; start comment; keep semicolons\nM106 S0']);
    assert.deepEqual(projected.config.flush_volumes_matrix, ['0']);
    assert.deepEqual(projected.config.flush_volumes_vector, ['90', '110']);

    // Canonical multi-plate project remains completely untouched.
    assert.equal(projectFingerprint(state), beforeFingerprint);
    assert.equal(state.filaments.physical.length, 4);
    assert.equal(state.filaments.physical[2].toolId, 2);

    // Serialized BBS 3MF writes extruder=1 (T0) with Green PLA Silk's exact settings.
    const serialized = await new Bbs3mfProjectSerializer().serialize(projection.archive);
    const files = readSafeZip(serialized.bytes);
    const modelSettings = decoder(files.get('Metadata/model_settings.config')!);
    assert.match(modelSettings, /<metadata key="extruder" value="1"\/>/);
    assert.match(modelSettings, /<metadata key="wall_filament" value="1"\/>/);

    const projectSettings = JSON.parse(decoder(files.get('Metadata/project_settings.config')!)) as Record<
      string,
      unknown
    >;
    assert.deepEqual(projectSettings.filament_colour, ['#00FF00']);
    assert.deepEqual(projectSettings.filament_type, ['PLA']);
    assert.deepEqual(projectSettings.filament_settings_id, ['Elegoo PLA Silk @ECC']);
    assert.deepEqual(projectSettings.nozzle_diameter, ['0.4']);
    assert.deepEqual(projectSettings.nozzle_temperature, ['215']);
    assert.deepEqual(projectSettings.nozzle_temperature_initial_layer, ['220']);
    assert.deepEqual(projectSettings.textured_plate_temp, ['55']);
    assert.deepEqual(projectSettings.filament_flow_ratio, ['1.02']);
    assert.deepEqual(projectSettings.filament_max_volumetric_speed, ['15']);
    assert.deepEqual(projectSettings.filament_start_gcode, ['; start comment; keep semicolons\nM106 S0']);
  });

  await test('never remaps a sparse slot-3 plate on a multi-extruder printer like Snapmaker U1', () => {
    const { state, snapshot, plate2Id } = makeSparseMultiPlateFixture();
    state.config.nozzle_diameter = ['0.4', '0.4', '0.4', '0.4'];
    const multiSnapshot: CanonicalProjectSliceSnapshot = {
      ...snapshot,
      state,
      sourceHash: projectFingerprint(state),
    };
    const projection = projectPlateArchiveForSlice(multiSnapshot, plate2Id);
    assert.equal(projection.sparseFilamentRemap, undefined);
    assert.equal(projection.archive.state.printer.toolCount, 4);
    assert.equal(projection.archive.state.filaments.physical.length, 4);
    assert.equal(projection.archive.state.filaments.physical[2].toolId, 2);
  });

  await test('does not guess single-extruder when nozzle_diameter is absent, unless explicit physicalToolCount=1 is given', () => {
    const { state, snapshot, plate2Id } = makeSparseMultiPlateFixture();
    delete state.config.nozzle_diameter;
    const undeclared: CanonicalProjectSliceSnapshot = {
      ...snapshot,
      state,
      sourceHash: projectFingerprint(state),
    };
    const noGuess = projectPlateArchiveForSlice(undeclared, plate2Id);
    assert.equal(noGuess.sparseFilamentRemap, undefined);
    assert.equal(noGuess.archive.state.filaments.physical.length, 4);

    const explicit = projectPlateArchiveForSlice(undeclared, plate2Id, { physicalToolCount: 1 });
    assert.ok(explicit.sparseFilamentRemap);
    assert.equal(explicit.archive.state.filaments.physical.length, 1);
    assert.equal(explicit.archive.state.filaments.physical[0].toolId, 0);
  });

  await test('refuses to remap plates with multi-color paint, mixed filaments, conflicting slot overrides, layer tool changes, or unassigned volumes', () => {
    const scenarios: Array<[string, (s: ProjectState, plate2Id: string, slot3Id: string) => void]> = [
      [
        'multi-color paint referencing a second filament',
        (s, plate2Id, slot3Id) => {
          const p2 = s.plates.find((p) => p.id === plate2Id)!;
          p2.objects[0].volumes[0].annotations.color = [{ value: slot3Id as never, triangles: [0] }];
        },
      ],
      [
        'conflicting support_interface_filament slot override',
        (s, plate2Id) => {
          const p2 = s.plates.find((p) => p.id === plate2Id)!;
          p2.objects[0].config.support_interface_filament = '2';
        },
      ],
      [
        'plate-scoped tool-change layer event',
        (s, plate2Id) => {
          s.customGcode.push({
            id: entityId<'custom-gcode'>('import:sparse:tool-change'),
            scope: 'plate',
            plateId: plate2Id as never,
            trigger: 'tool-change',
            code: '',
            layerEvent: { type: 'tool-change', topZMm: 1.2, toolIndex: 2 },
          });
        },
      ],
      [
        'unassigned model volume alongside slot 3',
        (s, plate2Id) => {
          const p2 = s.plates.find((p) => p.id === plate2Id)!;
          const extra = cloneProjectState(s).plates[1].objects[0];
          extra.id = entityId<'object'>('import:sparse:unassigned-obj');
          delete extra.filamentId;
          extra.volumes[0].id = entityId<'volume'>('import:sparse:unassigned-vol');
          delete extra.volumes[0].filamentId;
          extra.instances[0].id = entityId<'instance'>('import:sparse:unassigned-inst');
          p2.objects.push(extra);
        },
      ],
      [
        'non-printable object on the same plate referencing another filament',
        (s, plate2Id, slot3Id) => {
          const p2 = s.plates.find((p) => p.id === plate2Id)!;
          const hidden = cloneProjectState(s).plates[1].objects[0];
          hidden.id = entityId<'object'>('import:sparse:hidden-obj');
          hidden.filamentId = slot3Id as never;
          hidden.volumes[0].id = entityId<'volume'>('import:sparse:hidden-vol');
          hidden.instances[0].id = entityId<'instance'>('import:sparse:hidden-inst');
          hidden.instances[0].printable = false;
          p2.objects.push(hidden);
        },
      ],
    ];

    for (const [label, mutate] of scenarios) {
      const { state, snapshot, plate2Id, slot3Id } = makeSparseMultiPlateFixture();
      mutate(state, plate2Id, slot3Id);
      const nextSnapshot: CanonicalProjectSliceSnapshot = {
        ...snapshot,
        state,
        sourceHash: projectFingerprint(state),
      };
      const projection = projectPlateArchiveForSlice(nextSnapshot, plate2Id);
      assert.equal(projection.sparseFilamentRemap, undefined, `expected no remap for: ${label}`);
      assert.equal(projection.archive.state.filaments.physical.length, 4, `expected 4 slots kept for: ${label}`);
    }
  });

  await test('CanonicalSliceJobCoordinator surfaces the single-extruder remap warning on the sliced plate', async () => {
    const { state, snapshot, plate2Id } = makeSparseMultiPlateFixture();
    state.activePlateId = plate2Id;
    const activeSnapshot: CanonicalProjectSliceSnapshot = {
      ...snapshot,
      state,
      sourceHash: projectFingerprint(state),
    };
    const routeMetadata: SliceRouteMetadata = {
      id: 'test-route',
      kind: 'browser-wasm',
      protocolVersion: 1,
      engine: { commit: '761718a5eaf6f52b818af236653f3807d091a613', artifactHash: 'sha256:test' },
    };
    const coordinator = new CanonicalSliceJobCoordinator({
      source: {
        capture: () => activeSnapshot,
        isCurrent: () => true,
      },
      serializer: new Bbs3mfProjectSerializer(),
      profiles: new CanonicalStateProfileResolver(),
      preflight: {
        evaluate: (snap, pid) =>
          runCanonicalSlicePreflight({
            state: snap.state,
            assets: (() => {
              const repo = new InMemoryAssetRepository();
              for (const a of snap.assets) repo.put(a.descriptor, a.bytes);
              return repo;
            })(),
            plateId: pid,
          }),
      },
      route: {
        metadata: routeMetadata,
        cancellation: { mode: 'confirmed-cleanup', cleanupTimeoutMs: 1000 },
        execute: async (request) => ({
          protocolVersion: 1,
          jobId: request.jobId,
          plateId: request.plateId,
          inputHash: request.project.inputHash,
          engine: routeMetadata.engine,
          gcode: new TextEncoder().encode('; G-code\nT0\n'),
          warnings: [],
          statistics: { route: 'browser-wasm', gcodeBytes: 13 },
        }),
      },
    });
    const result = await coordinator.startCurrentPlate().completion;
    assert.ok(
      result.warnings.some((w) => /Green PLA Silk.*tool 3.*remap it to tool 1/.test(w)),
      `expected remap warning, got: ${JSON.stringify(result.warnings)}`,
    );
  });

  console.log(`\nSingle-extruder sparse-slot remap: ${passed} tests passed.`);
}

void runAll();
