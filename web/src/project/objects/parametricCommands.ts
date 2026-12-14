import type { AssetPayload, AssetRepositoryInternalSnapshot } from '../assets';
import { canonicalStringify, cloneJson, cloneProjectState } from '../domain/canonical';
import type { AssetId, ObjectId, PlateId } from '../domain/ids';
import type { JsonValue, ProjectObject, ProjectState, ProjectVolume } from '../domain/model';

type JsonObject = Record<string, JsonValue>;
import type { CommandContext, ProjectCommand } from '../history/command';
import type { SelectionSnapshot } from '../selection';
import { PARAMETRIC_BINDING_KEY, PARAMETRIC_BODY_TAG_KEY } from './splitToObjectsCommands';

export { PARAMETRIC_BINDING_KEY, PARAMETRIC_BODY_TAG_KEY };

export interface BakedVolumeProvenance {
  readonly bodyTag: string;
  readonly assetId: string;
  readonly assetDigest: string;
  readonly topologyRevision: number;
  readonly role: string;
}

export interface ParametricBinding {
  readonly schemaVersion: number;
  readonly recipeHash: string;
  readonly recipe: JsonValue;
  readonly bakedVolumes: readonly BakedVolumeProvenance[];
}

export interface ParametricConflictReport {
  readonly hasConflicts: boolean;
  readonly paintedChannels: readonly string[];
  readonly paintedTriangleCount: number;
  readonly hasRefinement: boolean;
  readonly modifiedBodyTags: readonly string[];
  readonly missingBodyTags: readonly string[];
  readonly addedNonParametricVolumes: readonly string[];
  readonly paintHash: string;
}

const FNV1A_OFFSET = 0xcbf29ce484222325n;
const FNV1A_PRIME = 0x100000001b3n;
const MASK64 = 0xffffffffffffffffn;

export function readParametricBinding(object: ProjectObject): ParametricBinding | null {
  const raw = object.extensionData?.[PARAMETRIC_BINDING_KEY];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.schemaVersion !== 'number' || typeof rec.recipeHash !== 'string' || !Array.isArray(rec.bakedVolumes)) {
    return null;
  }
  return rec as unknown as ParametricBinding;
}

export function readVolumeBodyTag(volume: ProjectVolume): string | null {
  const raw = volume.extensionData?.[PARAMETRIC_BODY_TAG_KEY];
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

function removeKey(ext: JsonObject | undefined, key: string): JsonObject | undefined {
  if (!ext || !(key in ext)) return ext;
  const next: JsonObject = { ...ext };
  delete next[key];
  return Object.keys(next).length === 0 ? undefined : next;
}

export function checkParametricConflicts(state: ProjectState, object: ProjectObject): ParametricConflictReport {
  const paintedChannels = new Set<string>();
  const paintedTris = new Set<string>();
  let hasRefinement = false;
  const modifiedBodyTags = new Set<string>();
  const missingBodyTags = new Set<string>();
  const addedNonParametricVolumes: string[] = [];

  let hash = FNV1A_OFFSET;
  const enc = new TextEncoder();
  const feed = (bytes: Uint8Array) => {
    for (let i = 0; i < bytes.length; i += 1) {
      hash = ((hash ^ BigInt(bytes[i])) * FNV1A_PRIME) & MASK64;
    }
    hash = ((hash ^ 0xffn) * FNV1A_PRIME) & MASK64;
  };

  const binding = readParametricBinding(object);
  const expectedByTag = new Map<string, BakedVolumeProvenance>();
  if (binding) {
    for (const bv of binding.bakedVolumes) {
      expectedByTag.set(bv.bodyTag, bv);
    }
  }
  const seenTags = new Set<string>();
  const assetDigestById = new Map<string, string>(state.sourceAssets.map((a) => [a.id, a.digest]));

  for (const vol of object.volumes) {
    const tag = readVolumeBodyTag(vol);
    const assetDigest = assetDigestById.get(vol.source.assetId) ?? '';
    feed(enc.encode(tag ?? ''));
    feed(enc.encode(vol.source.assetId));
    feed(enc.encode(assetDigest));
    const revBytes = new Uint8Array(8);
    new DataView(revBytes.buffer).setBigUint64(0, BigInt(vol.source.topologyRevision), true);
    feed(revBytes);

    const ann = vol.annotations;
    const checkChannel = (name: string, entries: readonly { readonly triangles: readonly number[] }[] | undefined) => {
      if (entries && entries.length > 0) {
        paintedChannels.add(name);
        for (const e of entries) {
          for (const t of e.triangles) paintedTris.add(`${vol.id}:${t}`);
        }
      }
    };
    checkChannel('color', ann.color);
    checkChannel('support', ann.support);
    checkChannel('seam', ann.seam);
    checkChannel('fuzzySkin', ann.fuzzySkin);
    checkChannel('brim', ann.brim);
    if (ann.refinement) {
      hasRefinement = true;
      paintedChannels.add('refinement');
    }
    feed(enc.encode(canonicalStringify(ann)));

    if (tag) {
      seenTags.add(tag);
      const expected = expectedByTag.get(tag);
      if (expected) {
        if (
          expected.assetId !== vol.source.assetId ||
          expected.assetDigest !== assetDigest ||
          expected.topologyRevision !== vol.source.topologyRevision
        ) {
          modifiedBodyTags.add(tag);
        }
      } else if (binding) {
        addedNonParametricVolumes.push(vol.name);
      }
    } else if (binding) {
      addedNonParametricVolumes.push(vol.name);
    }
  }

  for (const tag of expectedByTag.keys()) {
    if (!seenTags.has(tag)) missingBodyTags.add(tag);
  }

  const hasConflicts =
    paintedChannels.size > 0 ||
    paintedTris.size > 0 ||
    hasRefinement ||
    modifiedBodyTags.size > 0 ||
    missingBodyTags.size > 0 ||
    addedNonParametricVolumes.length > 0;

  return {
    hasConflicts,
    paintedChannels: [...paintedChannels].sort(),
    paintedTriangleCount: paintedTris.size,
    hasRefinement,
    modifiedBodyTags: [...modifiedBodyTags].sort(),
    missingBodyTags: [...missingBodyTags].sort(),
    addedNonParametricVolumes,
    paintHash: hash.toString(16).padStart(16, '0'),
  };
}

function findObjectPos(state: ProjectState, objectId: ObjectId): { plateIndex: number; objectIndex: number } | null {
  for (let p = 0; p < state.plates.length; p += 1) {
    const objs = state.plates[p].objects;
    for (let o = 0; o < objs.length; o += 1) {
      if (objs[o].id === objectId) return { plateIndex: p, objectIndex: o };
    }
  }
  return null;
}

export class UpsertParametricObjectCommand implements ProjectCommand {
  readonly type = 'upsert-parametric-object';
  readonly label: string;
  readonly dirtyCategories = ['projectData'] as const;

  private beforeState?: ProjectState;
  private beforeAssets?: AssetRepositoryInternalSnapshot;
  private beforeSelection?: SelectionSnapshot;
  private afterState?: ProjectState;
  private afterAssets?: AssetRepositoryInternalSnapshot;
  private afterSelection?: SelectionSnapshot;

  constructor(
    private readonly plateId: PlateId,
    private readonly record: ProjectObject,
    private readonly assets: readonly AssetPayload[],
    private readonly replaceObjectId: ObjectId | null,
    private readonly allowOverride: boolean,
  ) {
    this.label = replaceObjectId ? 'Update parametric model' : 'Create parametric model';
  }

  apply(context: CommandContext): void {
    if (this.afterState && this.afterAssets && this.afterSelection) {
      context.assets.restoreInternal(this.afterAssets);
      context.project.replaceState(this.afterState, { reason: this.type, dirtyCategories: this.dirtyCategories });
      context.selection.set(this.afterSelection.refs, this.afterSelection.primary);
      return;
    }

    const beforeState = cloneProjectState(context.project.getSnapshot().state);
    const beforeAssets = context.assets.captureInternal();
    const beforeSelection = context.selection.getSnapshot();
    const state = cloneProjectState(beforeState);

    // 1. Deduplicate staged assets against state.sourceAssets
    const remapped = new Map<string, AssetId>();
    const toInstall: AssetPayload[] = [];
    for (const staged of this.assets) {
      const desc = staged.descriptor;
      const meshKey = canonicalStringify(desc.mesh ?? null);
      const dup = state.sourceAssets.find(
        (existing) =>
          existing.kind === desc.kind &&
          existing.digest === desc.digest &&
          canonicalStringify(existing.mesh ?? null) === meshKey,
      );
      if (dup) {
        remapped.set(desc.id, dup.id);
      } else {
        remapped.set(desc.id, desc.id);
        state.sourceAssets.push(cloneJson(desc));
        toInstall.push(staged);
      }
    }

    const incoming = cloneJson(this.record);
    for (const vol of incoming.volumes) {
      const mapped = remapped.get(vol.source.assetId);
      if (mapped) vol.source.assetId = mapped;
    }

    let targetObjectId: ObjectId;
    if (this.replaceObjectId) {
      const pos = findObjectPos(state, this.replaceObjectId);
      if (!pos) throw new Error(`Unknown parametric object ${this.replaceObjectId}`);
      const existing = state.plates[pos.plateIndex].objects[pos.objectIndex];
      const conflict = checkParametricConflicts(state, existing);
      if (conflict.hasConflicts && !this.allowOverride) {
        throw new Error(
          'Parametric object has protected manual paint or downstream mesh edits; use fork_new_object, detach_parametric, or request_override',
        );
      }

      const prevByTag = new Map<string, ProjectVolume>();
      for (const prevVol of existing.volumes) {
        const tag = readVolumeBodyTag(prevVol);
        if (tag) prevByTag.set(tag, prevVol);
      }

      const reconciledVolumes = incoming.volumes.map((nextVol) => {
        const vol = cloneJson(nextVol);
        const tag = readVolumeBodyTag(vol);
        const prev = tag ? prevByTag.get(tag) : undefined;
        if (prev) {
          if (!vol.filamentId && prev.filamentId) vol.filamentId = prev.filamentId;
          if (Object.keys(vol.config).length === 0) vol.config = cloneJson(prev.config);
        }
        if (vol.role === 'negative-volume') {
          delete vol.filamentId;
        }
        return vol;
      });

      const mergedExt: JsonObject = { ...(existing.extensionData ? cloneJson(existing.extensionData) : {}) };
      const nextBinding = incoming.extensionData?.[PARAMETRIC_BINDING_KEY];
      if (nextBinding !== undefined) {
        mergedExt[PARAMETRIC_BINDING_KEY] = cloneJson(nextBinding);
      } else {
        delete mergedExt[PARAMETRIC_BINDING_KEY];
      }

      const updated: ProjectObject = {
        ...cloneJson(existing),
        volumes: reconciledVolumes,
        ...(incoming.name && incoming.name !== existing.name ? { name: incoming.name } : {}),
        ...(Object.keys(mergedExt).length > 0 ? { extensionData: mergedExt } : {}),
      };
      if (Object.keys(mergedExt).length === 0) delete updated.extensionData;
      state.plates[pos.plateIndex].objects[pos.objectIndex] = updated;
      targetObjectId = updated.id;
    } else {
      for (const vol of incoming.volumes) {
        if (vol.role === 'negative-volume') delete vol.filamentId;
      }
      const plate = state.plates.find((p) => p.id === this.plateId);
      if (!plate) throw new Error(`Unknown plate ${this.plateId}`);
      plate.objects.push(incoming);
      targetObjectId = incoming.id;
    }

    for (const payload of toInstall) {
      context.assets.put(payload.descriptor, payload.bytes);
    }
    try {
      context.project.replaceState(state, { reason: this.type, dirtyCategories: this.dirtyCategories });
    } catch (error) {
      context.assets.restoreInternal(beforeAssets);
      throw error;
    }
    context.selection.set([{ kind: 'object', id: targetObjectId }], { kind: 'object', id: targetObjectId });

    this.beforeState = beforeState;
    this.beforeAssets = beforeAssets;
    this.beforeSelection = beforeSelection;
    this.afterState = cloneProjectState(context.project.getSnapshot().state);
    this.afterAssets = context.assets.captureInternal();
    this.afterSelection = context.selection.getSnapshot();
  }

  revert(context: CommandContext): void {
    if (!this.beforeState || !this.beforeAssets || !this.beforeSelection) {
      throw new Error('UpsertParametricObjectCommand has not been applied');
    }
    context.assets.restoreInternal(this.beforeAssets);
    context.project.replaceState(this.beforeState, {
      reason: `revert:${this.type}`,
      dirtyCategories: this.dirtyCategories,
    });
    context.selection.set(this.beforeSelection.refs, this.beforeSelection.primary);
  }

  estimateBytes(): number {
    return canonicalStringify(this.record).length + this.assets.reduce((sum, asset) => sum + asset.bytes.byteLength, 0);
  }
}

export class DetachParametricObjectCommand implements ProjectCommand {
  readonly type = 'detach-parametric-object';
  readonly label = 'Detach parametric model';
  readonly dirtyCategories = ['projectData'] as const;

  private beforeState?: ProjectState;
  private afterState?: ProjectState;

  constructor(private readonly objectId: ObjectId) {}

  apply(context: CommandContext): void {
    if (this.afterState) {
      context.project.replaceState(this.afterState, { reason: this.type, dirtyCategories: this.dirtyCategories });
      return;
    }
    const beforeState = cloneProjectState(context.project.getSnapshot().state);
    const state = cloneProjectState(beforeState);
    const pos = findObjectPos(state, this.objectId);
    if (!pos) throw new Error(`Unknown parametric object ${this.objectId}`);
    const obj = state.plates[pos.plateIndex].objects[pos.objectIndex];
    const nextExt = removeKey(obj.extensionData, PARAMETRIC_BINDING_KEY);
    if (nextExt) obj.extensionData = nextExt;
    else delete obj.extensionData;

    for (const vol of obj.volumes) {
      const nextVolExt = removeKey(vol.extensionData, PARAMETRIC_BODY_TAG_KEY);
      if (nextVolExt) vol.extensionData = nextVolExt;
      else delete vol.extensionData;
    }

    context.project.replaceState(state, { reason: this.type, dirtyCategories: this.dirtyCategories });
    this.beforeState = beforeState;
    this.afterState = cloneProjectState(context.project.getSnapshot().state);
  }

  revert(context: CommandContext): void {
    if (!this.beforeState) {
      throw new Error('DetachParametricObjectCommand has not been applied');
    }
    context.project.replaceState(this.beforeState, {
      reason: `revert:${this.type}`,
      dirtyCategories: this.dirtyCategories,
    });
  }

  estimateBytes(): number {
    return 128;
  }
}
