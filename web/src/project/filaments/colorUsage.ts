/**
 * Locale-free model color usage discovery (`model_color_usage`) and shared
 * scope / unassigned-inheritance helpers used by `RemapModelColorsCommand`.
 *
 * Matches `core/crates/orcaxr-project/src/filaments/usage.rs` bit-for-bit.
 */
import type {
  ProjectModelColorScopeWire,
  ProjectModelColorUsageEntryWire,
  ProjectModelColorUsageReplyWire,
} from '../../../../contracts/generated/project-intents';
import { compareCanonicalText } from '../domain/canonical';
import type { FilamentId, ObjectId, PlateId, VolumeId } from '../domain/ids';
import type {
  CustomGcodeLayerEvent,
  FacetRefinementNode,
  ProjectObject,
  ProjectState,
  ProjectVolume,
} from '../domain/model';
import { PINNED_MAXIMUM_FILAMENT_NUMBER } from '../slicing';
import type { ProjectSnapshot } from '../store';

const MAX_USAGE_ENTRIES = 128;

export type ModelColorScope =
  | { readonly kind: 'objects'; readonly objectIds: readonly ObjectId[] }
  | { readonly kind: 'plate'; readonly plateId: PlateId }
  | { readonly kind: 'project' };

export type ModelColorUsageErrorCode =
  'empty-object-scope' | 'duplicate-object-scope' | 'unknown-plate' | 'unknown-object';

export class ModelColorUsageError extends Error {
  constructor(
    readonly code: ModelColorUsageErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ModelColorUsageError';
  }
}

export interface ModelColorUsageEntry {
  readonly filamentId: FilamentId | null;
  readonly objectCount: number;
  readonly volumeCount: number;
  readonly layerRangeCount: number;
  readonly layerEventCount: number;
  readonly paintedFacetCount: number;
  readonly referencedByWipeTower: boolean;
  readonly referencedByLayerEventCount: number;
}

export interface ModelColorUsageSummary {
  readonly revision: number;
  readonly hash: string;
  readonly scopeObjectCount: number;
  readonly affectedInstanceCount: number;
  readonly entries: readonly ModelColorUsageEntry[];
  readonly remainingFilamentBudget: number;
}

/** Resolve a concrete `ModelColorScope` into deterministic document-ordered targets. */
export function resolveScopeTargets(
  state: ProjectState,
  scope: ModelColorScope,
): {
  readonly targets: readonly { readonly plateIndex: number; readonly objectIndex: number }[];
  readonly plateIndices: ReadonlySet<number>;
} {
  if (scope.kind === 'objects') {
    if (scope.objectIds.length === 0) {
      throw new ModelColorUsageError('empty-object-scope', 'Model color scope requires at least one object');
    }
    const seen = new Set<string>();
    const coords: { plateIndex: number; objectIndex: number }[] = [];
    const plates = new Set<number>();
    for (const objectId of scope.objectIds) {
      if (seen.has(objectId)) {
        throw new ModelColorUsageError('duplicate-object-scope', `Duplicate object in model color scope: ${objectId}`);
      }
      seen.add(objectId);
      let found: { plateIndex: number; objectIndex: number } | undefined;
      for (let p = 0; p < state.plates.length && !found; p += 1) {
        const objects = state.plates[p].objects;
        for (let o = 0; o < objects.length; o += 1) {
          if (objects[o].id === objectId) {
            found = { plateIndex: p, objectIndex: o };
            break;
          }
        }
      }
      if (!found) {
        throw new ModelColorUsageError('unknown-object', `Unknown object ${objectId}`);
      }
      coords.push(found);
      plates.add(found.plateIndex);
    }
    coords.sort((a, b) => a.plateIndex - b.plateIndex || a.objectIndex - b.objectIndex);
    return { targets: coords, plateIndices: plates };
  }
  if (scope.kind === 'plate') {
    const plateIndex = state.plates.findIndex((plate) => plate.id === scope.plateId);
    if (plateIndex < 0) {
      throw new ModelColorUsageError('unknown-plate', `Unknown plate ${scope.plateId}`);
    }
    const targets = state.plates[plateIndex].objects.map((_, objectIndex) => ({ plateIndex, objectIndex }));
    return { targets, plateIndices: new Set([plateIndex]) };
  }
  const targets: { plateIndex: number; objectIndex: number }[] = [];
  const plates = new Set<number>();
  for (let p = 0; p < state.plates.length; p += 1) {
    plates.add(p);
    for (let o = 0; o < state.plates[p].objects.length; o += 1) {
      targets.push({ plateIndex: p, objectIndex: o });
    }
  }
  return { targets, plateIndices: plates };
}

/**
 * Whether `object` inherits the unassigned (`null`) filament:
 * `object.filamentId == null` and at least one `model` or `parameter-modifier`
 * volume on it also has `volume.filamentId == null`.
 */
export function objectInheritsUnassigned(object: ProjectObject): boolean {
  if (object.filamentId !== undefined) return false;
  return object.volumes.some(
    (volume) => (volume.role === 'model' || volume.role === 'parameter-modifier') && volume.filamentId === undefined,
  );
}

function walkRefinementNodeMatch(node: FacetRefinementNode<FilamentId>, matches: (id: FilamentId) => boolean): boolean {
  if (node.kind === 'leaf') {
    return node.state.kind === 'assigned' && typeof node.state.value === 'string' && matches(node.state.value);
  }
  return node.children.some((child) => walkRefinementNodeMatch(child, matches));
}

/** Read-only membership scan across a volume's `annotations.color` and `annotations.refinement.color`. */
export function paintColorHasMatch(volume: ProjectVolume, matches: (id: FilamentId) => boolean): boolean {
  if (volume.role !== 'model') return false;
  for (const item of volume.annotations.color) {
    if (item.triangles.length > 0 && typeof item.value === 'string' && matches(item.value)) {
      return true;
    }
  }
  const colorRef = volume.annotations.refinement?.color;
  if (colorRef) {
    for (const split of colorRef.splits) {
      if (walkRefinementNodeMatch(split.node, matches)) return true;
    }
  }
  return false;
}

function walkRefinementNodeCount(node: FacetRefinementNode<FilamentId>, onValue: (id: FilamentId) => void): void {
  if (node.kind === 'leaf') {
    if (node.state.kind === 'assigned' && typeof node.state.value === 'string') {
      onValue(node.state.value);
    }
    return;
  }
  for (const child of node.children) walkRefinementNodeCount(child, onValue);
}

/**
 * Resolve the canonical filament ID referenced by a `tool-change` or
 * `color-change` layer event: explicit `filamentId` first, then 1-based
 * `toolIndex` against physical filaments and enabled mixed filaments.
 */
export function resolveLayerEventFilamentId(state: ProjectState, event: CustomGcodeLayerEvent): FilamentId | undefined {
  if (event.type !== 'tool-change' && event.type !== 'color-change') return undefined;
  if (event.filamentId !== undefined) return event.filamentId;
  const tool = event.toolIndex;
  if (tool === undefined || !Number.isInteger(tool) || tool < 1) return undefined;
  const isSparse = state.filaments.physical.some((f, index) => Math.abs(f.toolId - index) >= 1e-9);
  const physical =
    state.filaments.physical.find((f) => Math.abs(f.toolId + 1 - tool) < 1e-9) ??
    (!isSparse ? state.filaments.physical[tool - 1] : undefined);
  if (physical) return physical.id;
  const physicalSpan = isSparse
    ? state.filaments.physical.reduce((max, f) => Math.max(max, Math.max(0, Math.trunc(f.toolId)) + 1), 0)
    : state.filaments.physical.length;
  const mixedIndex = tool - 1 - physicalSpan;
  if (mixedIndex < 0) return undefined;
  const enabledMixed = state.filaments.mixed.filter((m) => m.enabled);
  return enabledMixed[mixedIndex]?.id;
}

/**
 * Plate indices whose plate-level `tool-change` / `color-change` layer events
 * are safe to inspect and remap for `scope`.
 */
export function remappableLayerEventPlates(
  state: ProjectState,
  scope: ModelColorScope,
  targets: readonly { readonly plateIndex: number; readonly objectIndex: number }[],
  plateIndices: ReadonlySet<number>,
): Set<number> {
  if (scope.kind === 'project' || scope.kind === 'plate') {
    return new Set(plateIndices);
  }
  const counts = new Map<number, number>();
  for (const { plateIndex } of targets) {
    counts.set(plateIndex, (counts.get(plateIndex) ?? 0) + 1);
  }
  const out = new Set<number>();
  for (const p of plateIndices) {
    const total = state.plates[p].objects.length;
    if (total > 0 && (counts.get(p) ?? 0) === total) {
      out.add(p);
    }
  }
  return out;
}

interface Accumulator {
  objects: Set<string>;
  volumeCount: number;
  layerRangeCount: number;
  layerEventCount: number;
  paintedFacetCount: number;
}

function getOrCreate(map: Map<FilamentId | null, Accumulator>, key: FilamentId | null): Accumulator {
  let acc = map.get(key);
  if (!acc) {
    acc = { objects: new Set(), volumeCount: 0, layerRangeCount: 0, layerEventCount: 0, paintedFacetCount: 0 };
    map.set(key, acc);
  }
  return acc;
}

function compareUsageKey(state: ProjectState, left: FilamentId | null, right: FilamentId | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  const rank = (fid: FilamentId): [number, number, string, string] => {
    const physical = state.filaments.physical.find((f) => f.id === fid);
    if (physical) return [0, Math.max(0, Math.trunc(physical.toolId)), '', fid];
    const mixed = state.filaments.mixed.find((f) => f.id === fid);
    if (mixed) return [1, 0, mixed.name, fid];
    return [2, 0, '', fid];
  };
  const a = rank(left);
  const b = rank(right);
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  const nameCmp = compareCanonicalText(a[2], b[2]);
  if (nameCmp !== 0) return nameCmp;
  return compareCanonicalText(a[3], b[3]);
}

/** Compute locale-free model color usage for `scope` on `snapshot`. */
export function computeModelColorUsage(
  snapshot: Pick<ProjectSnapshot, 'state' | 'revision' | 'hash'>,
  scope: ModelColorScope,
): ModelColorUsageSummary {
  const { state } = snapshot;
  const { targets, plateIndices } = resolveScopeTargets(state, scope);
  const map = new Map<FilamentId | null, Accumulator>();
  let affectedInstanceCount = 0;

  for (const { plateIndex, objectIndex } of targets) {
    const object = state.plates[plateIndex].objects[objectIndex];
    const objKey = `${plateIndex}:${objectIndex}`;
    affectedInstanceCount += object.instances.length;

    if (object.filamentId !== undefined) {
      getOrCreate(map, object.filamentId).objects.add(objKey);
    } else if (objectInheritsUnassigned(object)) {
      getOrCreate(map, null).objects.add(objKey);
    }

    for (const volume of object.volumes) {
      if (volume.role === 'model' || volume.role === 'parameter-modifier') {
        const effective: FilamentId | null = volume.filamentId ?? object.filamentId ?? null;
        const acc = getOrCreate(map, effective);
        acc.objects.add(objKey);
        acc.volumeCount += 1;
      }
      if (volume.role === 'model') {
        for (const item of volume.annotations.color) {
          if (item.triangles.length > 0 && typeof item.value === 'string') {
            const acc = getOrCreate(map, item.value);
            acc.objects.add(objKey);
            acc.paintedFacetCount += item.triangles.length;
          }
        }
        const colorRef = volume.annotations.refinement?.color;
        if (colorRef) {
          for (const split of colorRef.splits) {
            walkRefinementNodeCount(split.node, (val) => {
              const acc = getOrCreate(map, val);
              acc.objects.add(objKey);
              acc.paintedFacetCount += 1;
            });
          }
        }
      }
    }

    for (const range of object.layerRanges) {
      if (range.filamentId !== undefined) {
        const acc = getOrCreate(map, range.filamentId);
        acc.objects.add(objKey);
        acc.layerRangeCount += 1;
      }
    }
  }

  const remappablePlates = remappableLayerEventPlates(state, scope, targets, plateIndices);
  const remappablePlateIds = new Set<string>();
  const untouchedPlateIds = new Set<string>();
  const wipeTowerIds = new Set<string>();
  for (const p of plateIndices) {
    const plate = state.plates[p];
    if (remappablePlates.has(p)) remappablePlateIds.add(plate.id);
    else untouchedPlateIds.add(plate.id);
    if (plate.wipeTower?.filamentId) wipeTowerIds.add(plate.wipeTower.filamentId);
  }

  for (const entry of state.customGcode) {
    if (entry.scope !== 'plate' || entry.plateId === undefined || !remappablePlateIds.has(entry.plateId)) continue;
    const event = entry.layerEvent;
    if (!event) continue;
    const fid = resolveLayerEventFilamentId(state, event);
    if (fid === undefined) continue;
    const acc = getOrCreate(map, fid);
    acc.layerEventCount += 1;
  }

  const countUntouchedLayerEvents = (fid: FilamentId): number => {
    let count = 0;
    for (const entry of state.customGcode) {
      const untouchedScope =
        entry.plateId !== undefined ? untouchedPlateIds.has(entry.plateId) : scope.kind !== 'project';
      if (!untouchedScope) continue;
      const event = entry.layerEvent;
      if (!event) continue;
      if (resolveLayerEventFilamentId(state, event) === fid) count += 1;
    }
    return count;
  };

  const sortedKeys = [...map.keys()].sort((a, b) => compareUsageKey(state, a, b)).slice(0, MAX_USAGE_ENTRIES);
  const entries: ModelColorUsageEntry[] = sortedKeys.map((key) => {
    const acc = map.get(key)!;
    return {
      filamentId: key,
      objectCount: acc.objects.size,
      volumeCount: acc.volumeCount,
      layerRangeCount: acc.layerRangeCount,
      layerEventCount: acc.layerEventCount,
      paintedFacetCount: acc.paintedFacetCount,
      referencedByWipeTower: key !== null && wipeTowerIds.has(key),
      referencedByLayerEventCount: key !== null ? countUntouchedLayerEvents(key) : 0,
    };
  });

  const activeFilaments = state.filaments.physical.length + state.filaments.mixed.filter((m) => m.enabled).length;
  const remainingFilamentBudget = Math.max(0, PINNED_MAXIMUM_FILAMENT_NUMBER - activeFilaments);

  return {
    revision: snapshot.revision,
    hash: snapshot.hash,
    scopeObjectCount: targets.length,
    affectedInstanceCount,
    entries,
    remainingFilamentBudget,
  };
}

/** On-demand `(volumeId -> effectiveFilamentId)` map for live 3D preview without mutating `RenderVolume`. */
export function computeVolumeFilamentBindings(
  state: ProjectState,
  scope: ModelColorScope,
): Map<VolumeId, FilamentId | null> {
  const { targets } = resolveScopeTargets(state, scope);
  const result = new Map<VolumeId, FilamentId | null>();
  for (const { plateIndex, objectIndex } of targets) {
    const object = state.plates[plateIndex].objects[objectIndex];
    for (const volume of object.volumes) {
      if (volume.role === 'model' || volume.role === 'parameter-modifier') {
        result.set(volume.id, volume.filamentId ?? object.filamentId ?? null);
      }
    }
  }
  return result;
}

const toUnits = (value: string): number[] => Array.from({ length: value.length }, (_, i) => value.charCodeAt(i));

const fromUnits = (units: readonly number[]): string => {
  let out = '';
  for (let i = 0; i < units.length; i += 4096) {
    out += String.fromCharCode(...units.slice(i, i + 4096));
  }
  return out;
};

export function modelColorScopeToWire(scope: ModelColorScope): ProjectModelColorScopeWire {
  if (scope.kind === 'objects') return { objects: scope.objectIds.map(toUnits) };
  if (scope.kind === 'plate') return { plate: { plateId: toUnits(scope.plateId) } };
  return { project: {} };
}

export function modelColorScopeFromWire(wire: ProjectModelColorScopeWire): ModelColorScope {
  if ('objects' in wire) return { kind: 'objects', objectIds: wire.objects.map((u) => fromUnits(u) as ObjectId) };
  if ('plate' in wire) return { kind: 'plate', plateId: fromUnits(wire.plate.plateId) as PlateId };
  return { kind: 'project' };
}

export function modelColorUsageToWire(summary: ModelColorUsageSummary): ProjectModelColorUsageReplyWire {
  return {
    revision: summary.revision,
    hash: toUnits(summary.hash),
    scopeObjectCount: summary.scopeObjectCount,
    affectedInstanceCount: summary.affectedInstanceCount,
    entries: summary.entries.map((entry): ProjectModelColorUsageEntryWire => ({
      filamentId: entry.filamentId === null ? { absent: {} } : { value: toUnits(entry.filamentId) },
      objectCount: entry.objectCount,
      volumeCount: entry.volumeCount,
      layerRangeCount: entry.layerRangeCount,
      layerEventCount: entry.layerEventCount,
      paintedFacetCount: entry.paintedFacetCount,
      referencedByWipeTower: entry.referencedByWipeTower,
      referencedByLayerEventCount: entry.referencedByLayerEventCount,
    })),
    remainingFilamentBudget: summary.remainingFilamentBudget,
  };
}

export function modelColorUsageFromWire(wire: ProjectModelColorUsageReplyWire): ModelColorUsageSummary {
  return {
    revision: wire.revision,
    hash: fromUnits(wire.hash),
    scopeObjectCount: wire.scopeObjectCount,
    affectedInstanceCount: wire.affectedInstanceCount,
    entries: wire.entries.map((entry) => ({
      filamentId: 'value' in entry.filamentId ? (fromUnits(entry.filamentId.value) as FilamentId) : null,
      objectCount: entry.objectCount,
      volumeCount: entry.volumeCount,
      layerRangeCount: entry.layerRangeCount,
      layerEventCount: entry.layerEventCount,
      paintedFacetCount: entry.paintedFacetCount,
      referencedByWipeTower: entry.referencedByWipeTower,
      referencedByLayerEventCount: entry.referencedByLayerEventCount,
    })),
    remainingFilamentBudget: wire.remainingFilamentBudget,
  };
}
