import { compareCanonicalText, cloneJson, cloneProjectState } from './domain/canonical';
import type { AssetPayload } from './assets';
import type { ExtensionBlobId } from './domain/ids';
import type { ExtensionBlob, JsonValue, ProjectState, SourceAssetDescriptor } from './domain/model';
import {
  auxiliaryAncestorFolders,
  auxiliaryPathSameOrDescendant,
  allocateExtensionBlobId,
  checkAuxiliaryBudgets,
  checkAuxiliaryPathCollision,
  countNewAuxiliaryAncestors,
  isUnderAuxiliaries,
  makeAuxiliaryExtensionBlob,
  normalizeAuxiliaryPath,
  readAuxiliaryFolders,
  replaceAuxiliaryPrefix,
  writeAuxiliaryFolders,
} from './auxiliaries';
import type { CommandContext, ProjectCommand } from './history/command';

function referencesAsset(state: ProjectState, assetId: string): boolean {
  return (
    state.plates.some((plate) =>
      plate.objects.some((object) => object.volumes.some((volume) => volume.source.assetId === assetId)),
    ) ||
    state.thumbnails.some((thumbnail) => thumbnail.assetId === assetId) ||
    state.extensionBlobs.some((blob) => blob.assetId === assetId)
  );
}

function restoreExtensionData(state: ProjectState, previous: Record<string, JsonValue> | undefined): void {
  if (previous === undefined) {
    delete state.extensionData;
  } else {
    state.extensionData = cloneJson(previous);
  }
}

export class CreateAuxiliaryFolderCommand implements ProjectCommand {
  readonly type = 'create-auxiliary-folder';
  readonly label = 'Create auxiliary folder';
  readonly dirtyCategories = ['projectData'] as const;
  readonly path: string;
  private previousExtensionData?: Record<string, JsonValue> | undefined;
  private hasApplied = false;

  constructor(path: string) {
    this.path = normalizeAuxiliaryPath(path);
  }

  apply(context: CommandContext): void {
    const state = cloneProjectState(context.project.getSnapshot().state);
    const prevExt = state.extensionData ? cloneJson(state.extensionData) : undefined;
    checkAuxiliaryPathCollision(state, this.path, true);
    const folders = readAuxiliaryFolders(state);
    const additional = 1 + countNewAuxiliaryAncestors(state, this.path);
    checkAuxiliaryBudgets(state, undefined, 0, additional);
    folders.push(this.path);
    writeAuxiliaryFolders(state, folders);
    context.project.replaceState(state, { reason: this.type, dirtyCategories: this.dirtyCategories });
    this.previousExtensionData = prevExt;
    this.hasApplied = true;
  }

  revert(context: CommandContext): void {
    if (!this.hasApplied) throw new Error('CreateAuxiliaryFolderCommand has not been applied');
    const state = cloneProjectState(context.project.getSnapshot().state);
    restoreExtensionData(state, this.previousExtensionData);
    context.project.replaceState(state, {
      reason: `revert:${this.type}`,
      dirtyCategories: this.dirtyCategories,
    });
  }

  estimateBytes(): number {
    return this.path.length * 2 + 128;
  }
}

export class RenameAuxiliaryCommand implements ProjectCommand {
  readonly type = 'rename-auxiliary';
  readonly label = 'Rename auxiliary';
  readonly dirtyCategories = ['projectData'] as const;
  readonly path: string;
  readonly newPath: string;
  private previous?: {
    readonly blobs: ExtensionBlob[];
    readonly extensionData: Record<string, JsonValue> | undefined;
  };

  constructor(path: string, newPath: string) {
    this.path = normalizeAuxiliaryPath(path);
    this.newPath = normalizeAuxiliaryPath(newPath);
    if (this.newPath !== this.path && auxiliaryPathSameOrDescendant(this.newPath, this.path)) {
      throw new Error('Cannot move an auxiliary folder into itself');
    }
  }

  apply(context: CommandContext): void {
    const state = cloneProjectState(context.project.getSnapshot().state);
    const prevBlobs = state.extensionBlobs.map((blob) => cloneJson(blob));
    const prevExt = state.extensionData ? cloneJson(state.extensionData) : undefined;

    const exactFileIndex = state.extensionBlobs.findIndex((blob) => blob.path === this.path);
    const folders = readAuxiliaryFolders(state);
    const hasFolder =
      folders.includes(this.path) ||
      state.extensionBlobs.some(
        (blob) =>
          isUnderAuxiliaries(blob.path) &&
          auxiliaryPathSameOrDescendant(blob.path, this.path) &&
          blob.path !== this.path,
      ) ||
      folders.some((folder) => folder !== this.path && auxiliaryPathSameOrDescendant(folder, this.path));

    if (exactFileIndex < 0 && !hasFolder) {
      throw new Error(`Unknown auxiliary entry ${this.path}`);
    }
    if (this.path === this.newPath) {
      throw new Error('Destination auxiliary path matches the existing path');
    }

    const isFolder = exactFileIndex < 0;
    checkAuxiliaryPathCollision(state, this.newPath, isFolder, { path: this.path, isFolder });

    const blobs = state.extensionBlobs.map((blob) => cloneJson(blob));
    if (exactFileIndex >= 0) {
      blobs[exactFileIndex] = { ...blobs[exactFileIndex]!, path: this.newPath };
    } else {
      for (let index = 0; index < blobs.length; index += 1) {
        const blob = blobs[index]!;
        const updated = replaceAuxiliaryPrefix(blob.path, this.path, this.newPath);
        if (updated !== undefined) {
          checkAuxiliaryPathCollision(state, updated, false, { path: this.path, isFolder: true });
          blobs[index] = { ...blob, path: updated };
        }
      }
      const nextFolders: string[] = [];
      for (const folder of folders) {
        const updated = replaceAuxiliaryPrefix(folder, this.path, this.newPath);
        if (updated !== undefined) {
          checkAuxiliaryPathCollision(state, updated, true, { path: this.path, isFolder: true });
          nextFolders.push(updated);
        } else {
          nextFolders.push(folder);
        }
      }
      writeAuxiliaryFolders(state, nextFolders);
    }
    state.extensionBlobs = blobs;
    context.project.replaceState(state, { reason: this.type, dirtyCategories: this.dirtyCategories });
    this.previous = { blobs: prevBlobs, extensionData: prevExt };
  }

  revert(context: CommandContext): void {
    if (!this.previous) throw new Error('RenameAuxiliaryCommand has not been applied');
    const state = cloneProjectState(context.project.getSnapshot().state);
    state.extensionBlobs = this.previous.blobs.map((blob) => cloneJson(blob));
    restoreExtensionData(state, this.previous.extensionData);
    context.project.replaceState(state, {
      reason: `revert:${this.type}`,
      dirtyCategories: this.dirtyCategories,
    });
  }

  estimateBytes(): number {
    return (this.path.length + this.newPath.length) * 2 + 256;
  }
}

interface RemovedAuxiliaryAsset {
  readonly index: number;
  readonly descriptor: SourceAssetDescriptor;
  readonly bytes: Uint8Array;
}

export class DeleteAuxiliaryCommand implements ProjectCommand {
  readonly type = 'delete-auxiliary';
  readonly label = 'Delete auxiliary';
  readonly dirtyCategories = ['projectData'] as const;
  readonly path: string;
  private previous?: {
    readonly blobs: ExtensionBlob[];
    readonly extensionData: Record<string, JsonValue> | undefined;
    readonly removedAssets: RemovedAuxiliaryAsset[];
  };

  constructor(path: string) {
    this.path = normalizeAuxiliaryPath(path);
  }

  apply(context: CommandContext): void {
    const state = cloneProjectState(context.project.getSnapshot().state);
    const prevBlobs = state.extensionBlobs.map((blob) => cloneJson(blob));
    const prevExt = state.extensionData ? cloneJson(state.extensionData) : undefined;

    const folders = readAuxiliaryFolders(state);
    let matched = false;
    const candidateOrphanAssetIds: string[] = [];
    const nextBlobs: ExtensionBlob[] = [];
    for (const blob of state.extensionBlobs) {
      if (auxiliaryPathSameOrDescendant(blob.path, this.path)) {
        matched = true;
        candidateOrphanAssetIds.push(blob.assetId);
      } else {
        nextBlobs.push(cloneJson(blob));
      }
    }
    const nextFolders: string[] = [];
    for (const folder of folders) {
      if (auxiliaryPathSameOrDescendant(folder, this.path)) {
        matched = true;
      } else {
        nextFolders.push(folder);
      }
    }
    if (!matched) throw new Error(`Unknown auxiliary entry ${this.path}`);

    state.extensionBlobs = nextBlobs;
    writeAuxiliaryFolders(state, nextFolders);

    const uniqueCandidates = [...new Set(candidateOrphanAssetIds)].sort(compareCanonicalText);
    const removingIds = new Set(uniqueCandidates.filter((id) => !referencesAsset(state, id)));
    const removedAssets: RemovedAuxiliaryAsset[] = [];
    if (removingIds.size > 0) {
      const remaining: SourceAssetDescriptor[] = [];
      state.sourceAssets.forEach((descriptor, index) => {
        if (removingIds.has(descriptor.id)) {
          const payload = context.assets.peek(descriptor.id);
          if (!payload) throw new Error(`Missing asset payload for ${descriptor.id}`);
          removedAssets.push({
            index,
            descriptor: cloneJson(descriptor),
            bytes: payload.bytes.slice(),
          });
        } else {
          remaining.push(descriptor);
        }
      });
      state.sourceAssets = remaining;
    }

    context.project.replaceState(state, { reason: this.type, dirtyCategories: this.dirtyCategories });
    for (const removed of removedAssets) {
      context.assets.remove(removed.descriptor.id);
    }
    this.previous = { blobs: prevBlobs, extensionData: prevExt, removedAssets };
  }

  revert(context: CommandContext): void {
    if (!this.previous) throw new Error('DeleteAuxiliaryCommand has not been applied');
    const state = cloneProjectState(context.project.getSnapshot().state);
    state.extensionBlobs = this.previous.blobs.map((blob) => cloneJson(blob));
    restoreExtensionData(state, this.previous.extensionData);
    if (this.previous.removedAssets.length > 0) {
      const nextSourceAssets = [...state.sourceAssets];
      const sorted = [...this.previous.removedAssets].sort((a, b) => a.index - b.index);
      for (const removed of sorted) {
        if (!nextSourceAssets.some((entry) => entry.id === removed.descriptor.id)) {
          nextSourceAssets.splice(Math.min(removed.index, nextSourceAssets.length), 0, cloneJson(removed.descriptor));
        }
      }
      state.sourceAssets = nextSourceAssets;
      for (const removed of this.previous.removedAssets) {
        if (!context.assets.has(removed.descriptor.id)) {
          context.assets.put(removed.descriptor, removed.bytes);
        }
      }
    }
    context.project.replaceState(state, {
      reason: `revert:${this.type}`,
      dirtyCategories: this.dirtyCategories,
    });
  }

  estimateBytes(): number {
    const extra = this.previous?.removedAssets.reduce((sum, item) => sum + item.bytes.byteLength, 0) ?? 0;
    return this.path.length * 2 + extra + 256;
  }
}

export class ImportAuxiliaryCommand implements ProjectCommand {
  readonly type = 'import-auxiliary';
  readonly dirtyCategories = ['projectData'] as const;
  readonly path: string;
  readonly label: string;
  private readonly blobId?: ExtensionBlobId;
  private readonly asset: AssetPayload;
  private previous?: {
    readonly blobs: ExtensionBlob[];
    readonly addedAsset: boolean;
    readonly removedAsset?: RemovedAuxiliaryAsset;
  };

  constructor(
    path: string,
    asset: AssetPayload,
    options: { readonly label?: string; readonly blobId?: ExtensionBlobId } = {},
  ) {
    this.path = normalizeAuxiliaryPath(path);
    this.asset = {
      descriptor: cloneJson(asset.descriptor),
      bytes: asset.bytes.slice(),
    };
    this.blobId = options.blobId;
    const trimmed = options.label?.trim();
    this.label =
      trimmed && trimmed.length > 0 ? trimmed : `Import auxiliary ${this.path.slice(this.path.lastIndexOf('/') + 1)}`;
  }

  apply(context: CommandContext): void {
    const state = cloneProjectState(context.project.getSnapshot().state);
    const prevBlobs = state.extensionBlobs.map((blob) => cloneJson(blob));
    const existingIndex = state.extensionBlobs.findIndex((blob) => blob.path === this.path);
    const replacing = existingIndex >= 0 ? state.extensionBlobs[existingIndex]!.path : undefined;

    checkAuxiliaryPathCollision(
      state,
      this.path,
      false,
      replacing !== undefined ? { path: replacing, isFolder: false } : undefined,
    );
    const additional = (existingIndex >= 0 ? 0 : 1) + countNewAuxiliaryAncestors(state, this.path);
    checkAuxiliaryBudgets(state, replacing, this.asset.bytes.byteLength, additional);

    const existingDesc = state.sourceAssets.find((entry) => entry.id === this.asset.descriptor.id);
    let addedAsset = false;
    let installAsset = false;
    if (existingDesc) {
      if (existingDesc.digest !== this.asset.descriptor.digest) {
        throw new Error(`Immutable asset ${this.asset.descriptor.id} cannot be replaced`);
      }
      if (!context.assets.has(this.asset.descriptor.id)) {
        installAsset = true;
      }
    } else {
      const existingRepo = context.assets.peek(this.asset.descriptor.id);
      if (existingRepo) {
        if (existingRepo.descriptor.digest !== this.asset.descriptor.digest) {
          throw new Error(`Immutable asset ${this.asset.descriptor.id} cannot be replaced`);
        }
      } else {
        installAsset = true;
      }
      state.sourceAssets = [...state.sourceAssets, cloneJson(this.asset.descriptor)];
      addedAsset = true;
    }

    const blobs = state.extensionBlobs.map((blob) => cloneJson(blob));
    let removedAsset: RemovedAuxiliaryAsset | undefined;
    if (existingIndex >= 0) {
      const oldBlob = blobs[existingIndex]!;
      blobs[existingIndex] = makeAuxiliaryExtensionBlob(oldBlob.id, this.path, this.asset.descriptor.id);
      state.extensionBlobs = blobs;
      if (oldBlob.assetId !== this.asset.descriptor.id && !referencesAsset(state, oldBlob.assetId)) {
        const oldIndex = state.sourceAssets.findIndex((entry) => entry.id === oldBlob.assetId);
        if (oldIndex >= 0) {
          const oldPayload = context.assets.peek(oldBlob.assetId);
          if (oldPayload) {
            const nextSourceAssets = [...state.sourceAssets];
            const [oldDesc] = nextSourceAssets.splice(oldIndex, 1);
            state.sourceAssets = nextSourceAssets;
            removedAsset = {
              index: oldIndex,
              descriptor: cloneJson(oldDesc!),
              bytes: oldPayload.bytes.slice(),
            };
          }
        }
      }
    } else {
      const chosenBlobId =
        this.blobId && !state.extensionBlobs.some((blob) => blob.id === this.blobId)
          ? this.blobId
          : allocateExtensionBlobId(state, this.path);
      blobs.push(makeAuxiliaryExtensionBlob(chosenBlobId, this.path, this.asset.descriptor.id));
      state.extensionBlobs = blobs;
    }

    if (installAsset) {
      context.assets.put(this.asset.descriptor, this.asset.bytes);
    }
    context.project.replaceState(state, { reason: this.type, dirtyCategories: this.dirtyCategories });
    if (removedAsset) {
      context.assets.remove(removedAsset.descriptor.id);
    }
    this.previous = { blobs: prevBlobs, addedAsset, ...(removedAsset ? { removedAsset } : {}) };
  }

  revert(context: CommandContext): void {
    if (!this.previous) throw new Error('ImportAuxiliaryCommand has not been applied');
    const state = cloneProjectState(context.project.getSnapshot().state);
    state.extensionBlobs = this.previous.blobs.map((blob) => cloneJson(blob));
    if (this.previous.addedAsset) {
      state.sourceAssets = state.sourceAssets.filter((entry) => entry.id !== this.asset.descriptor.id);
    }
    if (
      this.previous.removedAsset &&
      !state.sourceAssets.some((entry) => entry.id === this.previous!.removedAsset!.descriptor.id)
    ) {
      const nextSourceAssets = [...state.sourceAssets];
      nextSourceAssets.splice(
        Math.min(this.previous.removedAsset.index, nextSourceAssets.length),
        0,
        cloneJson(this.previous.removedAsset.descriptor),
      );
      state.sourceAssets = nextSourceAssets;
    }
    if (this.previous.removedAsset && !context.assets.has(this.previous.removedAsset.descriptor.id)) {
      context.assets.put(this.previous.removedAsset.descriptor, this.previous.removedAsset.bytes);
    }
    context.project.replaceState(state, {
      reason: `revert:${this.type}`,
      dirtyCategories: this.dirtyCategories,
    });
    if (this.previous.addedAsset && !referencesAsset(context.project.getSnapshot().state, this.asset.descriptor.id)) {
      context.assets.remove(this.asset.descriptor.id);
    }
  }

  estimateBytes(): number {
    return this.path.length * 2 + this.asset.bytes.byteLength + 256;
  }
}

export { auxiliaryAncestorFolders };
