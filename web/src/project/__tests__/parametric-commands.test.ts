import assert from 'node:assert/strict';
import { InMemoryAssetRepository } from '../assets';
import { entityId, type AssetId, type FilamentId, type ObjectId, type PlateId, type VolumeId } from '../domain/ids';
import { emptyFacetAnnotations, type ProjectObject, type ProjectState } from '../domain/model';
import { CommandBus } from '../history/commandBus';
import { encodeIndexedMeshAsset } from '../meshCodec';
import {
  DetachParametricObjectCommand,
  PARAMETRIC_BINDING_KEY,
  PARAMETRIC_BODY_TAG_KEY,
  UpsertParametricObjectCommand,
  checkParametricConflicts,
  readParametricBinding,
  readVolumeBodyTag,
} from '../objects/parametricCommands';
import {
  SeparateObjectVolumesCommand,
  captureObjectVolumeSeparationGuard,
  hasUndistributedObjectExtension,
} from '../objects/splitToObjectsCommands';
import { SelectionStore } from '../selection';
import { ProjectStore } from '../store';

function boxMesh(min: [number, number, number], max: [number, number, number]) {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const positions = new Float32Array([
    x0,
    y0,
    z0,
    x1,
    y0,
    z0,
    x1,
    y1,
    z0,
    x0,
    y1,
    z0,
    x0,
    y0,
    z1,
    x1,
    y0,
    z1,
    x1,
    y1,
    z1,
    x0,
    y1,
    z1,
  ]);
  const indices = new Uint32Array([
    0, 3, 2, 0, 2, 1, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
  ]);
  return { positions, indices };
}

function makeBus() {
  const plateId = entityId('078bfd75-9aa9-410f-816e-690593e4a91f') as PlateId;
  const state: ProjectState = {
    schemaVersion: 1,
    id: entityId('324e21ba-312f-42c8-a131-6cd33a2da2a3'),
    name: 'Parametric TS Test',
    createdAt: '2026-07-17T00:00:00.000Z',
    updatedAt: '2026-07-17T00:00:00.000Z',
    activePlateId: plateId,
    config: { layer_height: 0.2 },
    customGcode: [],
    extensionBlobs: [],
    thumbnails: [],
    sourceAssets: [],
    printer: { profileId: 'snapmaker-u1', toolCount: 1 },
    filaments: {
      physical: [
        {
          id: entityId('0c792039-0d6d-4a46-93e8-2bbf4ca9af1e'),
          name: 'PLA Red',
          material: 'PLA',
          color: '#ff0000',
          toolId: 0,
          enabled: true,
          config: {},
        },
      ],
      mixed: [],
    },
    plates: [
      {
        id: plateId,
        name: 'Plate 1',
        order: 0,
        printable: true,
        config: {},
        objects: [],
      },
    ],
  };
  const store = new ProjectStore(state);
  const assets = new InMemoryAssetRepository();
  const selection = new SelectionStore();
  const bus = new CommandBus({ project: store, assets, selection });
  return { bus, store, assets, selection, plateId };
}

{
  const { bus, store, plateId } = makeBus();
  const objId = entityId('60c4270b-c049-442a-8313-7564f4cad7cf') as ObjectId;
  const volId1 = entityId('22222222-2222-4222-8222-000000000001') as VolumeId;
  const volId2 = entityId('22222222-2222-4222-8222-000000000002') as VolumeId;
  const filId = entityId('0c792039-0d6d-4a46-93e8-2bbf4ca9af1e');

  const m1 = boxMesh([0, 0, 0], [20, 20, 6]);
  const a1 = encodeIndexedMeshAsset({
    id: entityId('33333333-3333-4333-8333-000000000001') as AssetId,
    positions: m1.positions,
    indices: m1.indices,
  });
  const m2 = boxMesh([0, 0, 6], [10, 10, 8]);
  const a2 = encodeIndexedMeshAsset({
    id: entityId('33333333-3333-4333-8333-000000000002') as AssetId,
    positions: m2.positions,
    indices: m2.indices,
  });

  const record: ProjectObject = {
    id: objId,
    name: 'TS Bracket',
    config: {},
    instances: [
      {
        id: entityId('11111111-1111-4111-8111-000000000001'),
        printable: true,
        transform: { translationMm: [40, 40, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
      },
    ],
    layerRanges: [],
    volumes: [
      {
        id: volId1,
        name: 'Bracket',
        role: 'model',
        filamentId: filId as FilamentId,
        config: {},
        transform: { translationMm: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
        source: { assetId: a1.descriptor.id, triangleCount: 12, topologyRevision: 0 },
        annotations: emptyFacetAnnotations(),
        extensionData: { [PARAMETRIC_BODY_TAG_KEY]: 'bracket' },
      },
      {
        id: volId2,
        name: 'Label',
        role: 'model',
        config: {},
        transform: { translationMm: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
        source: { assetId: a2.descriptor.id, triangleCount: 12, topologyRevision: 0 },
        annotations: emptyFacetAnnotations(),
        extensionData: { [PARAMETRIC_BODY_TAG_KEY]: 'label' },
      },
    ],
    extensionData: {
      [PARAMETRIC_BINDING_KEY]: {
        schemaVersion: 1,
        recipeHash: 'abc123',
        recipe: { schemaVersion: 1, nodes: [], outputs: [] },
        bakedVolumes: [
          {
            bodyTag: 'bracket',
            assetId: a1.descriptor.id,
            assetDigest: a1.descriptor.digest,
            topologyRevision: 0,
            role: 'model',
          },
          {
            bodyTag: 'label',
            assetId: a2.descriptor.id,
            assetDigest: a2.descriptor.digest,
            topologyRevision: 0,
            role: 'model',
          },
        ],
      },
    },
  };

  bus.execute(new UpsertParametricObjectCommand(plateId, record, [a1, a2], null, false));
  const stored = store.getSnapshot().state.plates[0].objects[0];
  assert.ok(readParametricBinding(stored));
  assert.equal(readVolumeBodyTag(stored.volumes[0]), 'bracket');
  assert.equal(
    hasUndistributedObjectExtension(stored),
    false,
    'parametric-binding must be recognized and dropped on split',
  );
  assert.equal(checkParametricConflicts(store.getSnapshot().state, stored).hasConflicts, false);

  // Split to objects drops parametric-binding and bodyTag cleanly
  const guard = captureObjectVolumeSeparationGuard(store.getSnapshot().state, objId);
  bus.execute(
    new SeparateObjectVolumesCommand(guard, [
      {
        sourceVolumeId: volId1,
        objectId: entityId('60c4270b-c049-442a-8313-7564f4cad7e1') as ObjectId,
        instanceIds: [entityId('11111111-1111-4111-8111-000000000011')],
      },
      {
        sourceVolumeId: volId2,
        objectId: entityId('60c4270b-c049-442a-8313-7564f4cad7e2') as ObjectId,
        instanceIds: [entityId('11111111-1111-4111-8111-000000000012')],
      },
    ]),
  );
  const splitObjs = store.getSnapshot().state.plates[0].objects;
  assert.equal(splitObjs.length, 2);
  assert.equal(readParametricBinding(splitObjs[0]), null);
  assert.equal(readVolumeBodyTag(splitObjs[0].volumes[0]), null);

  // Undo restores parametric multi-body object, then detach strips binding
  bus.undo();
  assert.ok(readParametricBinding(store.getSnapshot().state.plates[0].objects[0]));
  bus.execute(new DetachParametricObjectCommand(objId));
  assert.equal(readParametricBinding(store.getSnapshot().state.plates[0].objects[0]), null);
  assert.equal(readVolumeBodyTag(store.getSnapshot().state.plates[0].objects[0].volumes[0]), null);
}

console.log('parametric-commands tests passed');
