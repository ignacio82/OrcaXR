import assert from 'node:assert/strict';
import {
  AUXILIARY_FOLDERS_KEY,
  Bbs3mfProjectSerializer,
  CommandBus,
  CreateAuxiliaryFolderCommand,
  DeleteAuxiliaryCommand,
  ImportAuxiliaryCommand,
  InMemoryAssetRepository,
  MAX_AUXILIARY_ENTRIES,
  ProjectStore,
  RenameAuxiliaryCommand,
  SelectionStore,
  buildStagedAuxiliaryPayload,
  contentDigest,
  exportAuxiliaryBytes,
  listAuxiliaries,
  normalizeAuxiliaryPath,
  projectFingerprint,
  readSafeZip,
} from '..';
import { createProjectFixture } from './fixtures';

let passed = 0;
function test(name: string, run: () => void | Promise<void>): Promise<void> | void {
  const result = run();
  if (result instanceof Promise) {
    return result.then(() => {
      passed += 1;
      console.log(`  ✓ ${name}`);
    });
  }
  passed += 1;
  console.log(`  ✓ ${name}`);
}

function makeBus() {
  const fixture = createProjectFixture();
  const project = new ProjectStore(fixture.state);
  const selection = new SelectionStore();
  const assets = new InMemoryAssetRepository();
  assets.put(fixture.asset.descriptor, fixture.asset.bytes);
  const bus = new CommandBus({ project, selection, assets });
  return { bus, project, selection, assets };
}

test('normalizes valid Auxiliaries/ paths and rejects traversal/illegal forms', () => {
  assert.equal(normalizeAuxiliaryPath('  Auxiliaries/Docs/guide.pdf  '), 'Auxiliaries/Docs/guide.pdf');
  for (const bad of [
    '',
    '   ',
    '/Auxiliaries/a.txt',
    'Auxiliaries/',
    'Auxiliaries/Docs/',
    'Metadata/notes.txt',
    'Auxiliaries\\a.txt',
    'Auxiliaries/../a.txt',
    'Auxiliaries/./a.txt',
    'Auxiliaries//a.txt',
    'Auxiliaries/bad\u0000name.txt',
    'Auxiliaries/bad\uD800name.txt',
  ]) {
    assert.throws(() => normalizeAuxiliaryPath(bad), `Expected rejection for ${JSON.stringify(bad)}`);
  }
});

test('enforces OPC case-insensitive collisions, folder-into-self move rejection, and undo/redo lifecycle', () => {
  const { bus, project, assets } = makeBus();

  bus.execute(new CreateAuxiliaryFolderCommand('Auxiliaries/Docs'));
  assert.throws(
    () => bus.execute(new CreateAuxiliaryFolderCommand('Auxiliaries/docs')),
    /already exists/i,
  );
  assert.throws(() => bus.execute(new CreateAuxiliaryFolderCommand('Auxiliaries/Docs/sub/..')));

  const readmeBytes = new TextEncoder().encode('# Fixture Notes\n');
  const staged = buildStagedAuxiliaryPayload(
    project.getSnapshot().state,
    assets,
    'Auxiliaries/Docs/readme.md',
    readmeBytes,
  );
  bus.execute(new ImportAuxiliaryCommand(staged.path, staged.payload, { label: staged.label, blobId: staged.blobId }));

  // Case-insensitive OPC file conflict
  const conflictBytes = new TextEncoder().encode('duplicate');
  assert.throws(
    () =>
      buildStagedAuxiliaryPayload(
        project.getSnapshot().state,
        assets,
        'Auxiliaries/docs/README.MD',
        conflictBytes,
      ),
    /OPC conflict/i,
  );

  // Move folder under itself must reject
  assert.throws(
    () => new RenameAuxiliaryCommand('Auxiliaries/Docs', 'Auxiliaries/Docs/Nested'),
    /into itself/i,
  );

  // Folder rename cascades child blobs + folders
  bus.execute(new RenameAuxiliaryCommand('Auxiliaries/Docs', 'Auxiliaries/Manuals'));
  const listed = listAuxiliaries(project.getSnapshot().state, assets);
  assert.deepEqual(
    listed.entries.map((entry) => `${entry.kind}:${entry.path}`),
    ['folder:Auxiliaries/Manuals', 'file:Auxiliaries/Manuals/readme.md'],
  );
  assert.deepEqual(
    exportAuxiliaryBytes(project.getSnapshot().state, assets, 'Auxiliaries/Manuals/readme.md'),
    readmeBytes,
  );

  // Undo rename restores Auxiliaries/Docs paths cleanly
  bus.undo();
  assert.deepEqual(
    listAuxiliaries(project.getSnapshot().state, assets).entries.map((entry) => entry.path),
    ['Auxiliaries/Docs', 'Auxiliaries/Docs/readme.md'],
  );

  // Redo rename, then delete cleans up orphan asset and undo restores it
  bus.redo();
  const assetCountBeforeDelete = project.getSnapshot().state.sourceAssets.length;
  const importedAssetId = listAuxiliaries(project.getSnapshot().state, assets).entries.find(
    (entry) => entry.kind === 'file',
  )!.assetId!;
  assert.ok(assets.has(importedAssetId));

  bus.execute(new DeleteAuxiliaryCommand('Auxiliaries/Manuals'));
  assert.equal(listAuxiliaries(project.getSnapshot().state, assets).entries.length, 0);
  assert.equal(project.getSnapshot().state.sourceAssets.length, assetCountBeforeDelete - 1);
  assert.equal(assets.has(importedAssetId), false);

  bus.undo();
  assert.equal(assets.has(importedAssetId), true);
  assert.deepEqual(
    exportAuxiliaryBytes(project.getSnapshot().state, assets, 'Auxiliaries/Manuals/readme.md'),
    readmeBytes,
  );
});

test('enforces 256 auxiliary entry cap and deduplicates identical content digests', () => {
  const { bus, project, assets } = makeBus();
  for (let index = 0; index < MAX_AUXILIARY_ENTRIES; index += 1) {
    bus.execute(new CreateAuxiliaryFolderCommand(`Auxiliaries/F${String(index).padStart(3, '0')}`));
  }
  assert.throws(
    () => bus.execute(new CreateAuxiliaryFolderCommand('Auxiliaries/Overflow')),
    /256 auxiliary entry limit/i,
  );

  const bus2 = makeBus();
  const payloadBytes = new Uint8Array([1, 2, 3, 4, 5]);
  const stagedA = buildStagedAuxiliaryPayload(bus2.project.getSnapshot().state, bus2.assets, 'Auxiliaries/a.bin', payloadBytes);
  bus2.bus.execute(new ImportAuxiliaryCommand(stagedA.path, stagedA.payload, { blobId: stagedA.blobId }));
  const stagedB = buildStagedAuxiliaryPayload(bus2.project.getSnapshot().state, bus2.assets, 'Auxiliaries/b.bin', payloadBytes);
  assert.equal(stagedB.payload.descriptor.id, stagedA.payload.descriptor.id);
  assert.equal(stagedB.payload.descriptor.digest, contentDigest(payloadBytes));
});

await test('round-trips Auxiliaries files and empty folders through BBS .3mf export and reopen', async () => {
  const { bus, project, assets } = makeBus();
  const docBytes = new TextEncoder().encode('Manufacturing spec v1');
  const staged = buildStagedAuxiliaryPayload(
    project.getSnapshot().state,
    assets,
    'Auxiliaries/Docs/spec.txt',
    docBytes,
  );
  bus.execute(new ImportAuxiliaryCommand(staged.path, staged.payload, { label: staged.label, blobId: staged.blobId }));
  bus.execute(new CreateAuxiliaryFolderCommand('Auxiliaries/EmptyFolder'));

  const serializer = new Bbs3mfProjectSerializer();
  const beforeState = project.getSnapshot().state;
  assert.ok(Array.isArray(beforeState.extensionData?.[AUXILIARY_FOLDERS_KEY]));

  const exported = await serializer.serialize({
    state: beforeState,
    assets: assets.list(),
    sourceRevision: project.getSnapshot().revision,
    sourceHash: projectFingerprint(beforeState),
  });
  const archiveFiles = readSafeZip(exported.bytes);
  assert.deepEqual(archiveFiles.get('Auxiliaries/Docs/spec.txt'), docBytes);

  const imported = await serializer.deserialize(exported.bytes);
  const reopenedAssets = new InMemoryAssetRepository();
  imported.assets.forEach((entry) => reopenedAssets.put(entry.descriptor, entry.bytes));

  const listed = listAuxiliaries(imported.state, reopenedAssets);
  assert.deepEqual(
    listed.entries.map((entry) => `${entry.kind}:${entry.path}`),
    ['folder:Auxiliaries/Docs', 'file:Auxiliaries/Docs/spec.txt', 'folder:Auxiliaries/EmptyFolder'],
  );
  assert.deepEqual(
    exportAuxiliaryBytes(imported.state, reopenedAssets, 'Auxiliaries/Docs/spec.txt'),
    docBytes,
  );
});

console.log(`auxiliaries.test.ts: ${passed} passed`);
