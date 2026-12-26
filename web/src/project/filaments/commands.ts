import { canonicalStringify, cloneJson, cloneProjectState } from '../domain/canonical';
import { remapFacetChannelValues } from '../domain/facetRefinement';
import type { FilamentId, IdSource, LayerRangeId, ObjectId, PhysicalFilamentId, VolumeId } from '../domain/ids';
import type { MixedFilament, ProjectState } from '../domain/model';
import { findLayerRange, findObject, findVolume } from '../domain/selectors';
import { assertValidProjectState } from '../domain/validation';
import type { CommandContext, ProjectCommand } from '../history/command';
import { PINNED_MAXIMUM_FILAMENT_NUMBER } from '../slicing';
import {
  objectInheritsUnassigned,
  paintColorHasMatch,
  remappableLayerEventPlates,
  resolveLayerEventFilamentId,
  resolveScopeTargets,
  type ModelColorScope,
} from './colorUsage';
import { requireFullSpectrumCompatibility } from './fullSpectrumCompatibility';

export type FilamentAssignmentTarget =
  | { kind: 'object'; objectId: ObjectId }
  | { kind: 'volume'; objectId: ObjectId; volumeId: VolumeId }
  | { kind: 'layer-range'; objectId: ObjectId; layerRangeId: LayerRangeId };

export interface FilamentAssignmentChange {
  target: FilamentAssignmentTarget;
  /** null explicitly clears the local value so child scopes inherit. */
  filamentId: FilamentId | null;
}

export abstract class SnapshotFilamentCommand implements ProjectCommand {
  abstract readonly type: string;
  abstract readonly label: string;
  readonly dirtyCategories = ['projectData'] as const;
  private previous?: ProjectState;
  private next?: ProjectState;

  protected abstract mutate(state: ProjectState): void;

  isNoop(context: CommandContext): boolean {
    const current = context.project.getSnapshot().state;
    const next = this.buildNext(current);
    return canonicalStringify(current) === canonicalStringify(next);
  }

  apply(context: CommandContext): void {
    const current = cloneProjectState(context.project.getSnapshot().state);
    const next = this.buildNext(current);
    this.previous = current;
    this.next = next;
    context.project.replaceState(next, { reason: this.type, dirtyCategories: this.dirtyCategories });
  }

  revert(context: CommandContext): void {
    if (!this.previous) throw new Error(`${this.constructor.name} has not been applied`);
    context.project.replaceState(this.previous, {
      reason: `revert:${this.type}`,
      dirtyCategories: this.dirtyCategories,
    });
  }

  estimateBytes(): number {
    return (
      (this.previous ? canonicalStringify(this.previous).length : 0) +
      (this.next ? canonicalStringify(this.next).length : 1)
    );
  }

  private buildNext(current: ProjectState): ProjectState {
    const next = cloneProjectState(current);
    this.mutate(next);
    assertValidProjectState(next);
    return next;
  }
}

/** One loaded slot the printer reported, mapped to a canonical physical tool. */
export interface PrinterFilamentSlotFacts {
  readonly toolId: number;
  readonly color: string;
  /**
   * The canonical filament type — PLA, PETG, ABS. This becomes `filament_type`
   * in the exported 3MF and is matched against the FullSpectrum compatibility
   * table, so it stays a plain type even when the machine reports a finer
   * grade; the grade goes in `subType`.
   */
  readonly material: string;
  /** The machine's own finer grade, such as Matte or SnapSpeed. Display only. */
  readonly subType?: string;
  readonly vendor?: string;
  readonly presetId?: string;
  readonly presetHash?: string;
  readonly nozzleDiameterMm?: number;
  readonly config?: Record<string, import('../domain/model').JsonValue>;
}

/**
 * A readable name for a slot, or undefined when the machine said nothing worth
 * renaming for.
 *
 * A printer that reports only the bare type would otherwise rename a carefully
 * chosen "Elegoo PLA Matte" to "PLA", which is strictly less information than
 * the project already had. A name is only offered when the machine adds a
 * vendor or a grade on top of the type.
 */
export function printerFilamentSlotName(slot: PrinterFilamentSlotFacts): string | undefined {
  const vendor = slot.vendor?.trim();
  const subType = slot.subType?.trim();
  if (!vendor && !subType) return undefined;
  return [vendor, slot.material.trim(), subType].filter(Boolean).join(' ');
}

/**
 * Adopt the filaments a connected printer says are loaded.
 *
 * Only the facts the machine actually reports are written — colour, type,
 * grade, and vendor. Preset identity is deliberately untouched: the printer
 * knows what is in the slot, not which catalog preset the operator intends to
 * slice with.
 *
 * A slot the project has no tool for is *adopted* when the caller supplies an
 * id source, because "sync with the filaments in my printer" means ending up
 * with those filaments — recolouring only the tools that happen to exist
 * already leaves a four-slot machine half-imported into a one-tool project.
 *
 * The reverse is reported, never done: a tool the printer did not report is
 * left in place. Objects, volumes, and layer ranges may be assigned to it, and
 * deleting it would silently strip those assignments to satisfy a machine that
 * merely has an empty slot.
 */
export class SyncPhysicalFilamentsFromPrinterCommand extends SnapshotFilamentCommand {
  readonly type = 'sync-physical-filaments-from-printer';
  readonly label = 'Sync filaments from printer';
  readonly dirtyCategories = ['projectData'] as const;
  /**
   * The ID each adopted slot received, drawn once per tool. The bus builds the
   * next state for the no-op check and again for every apply and redo; a fresh
   * ID on redo would orphan any later assignment that referenced the adopted
   * tool when that assignment is redone too.
   */
  private readonly adoptedIds = new Map<number, PhysicalFilamentId>();

  /**
   * @param ids Supplying an id source lets a reported slot with no canonical
   * tool be adopted as a new one. Omitting it keeps the older behaviour of
   * reporting that slot as unmatched and changing nothing.
   */
  constructor(
    private readonly slots: readonly PrinterFilamentSlotFacts[],
    private readonly ids?: IdSource,
  ) {
    super();
    for (const slot of slots) {
      if (!Number.isSafeInteger(slot.toolId) || slot.toolId < 0) {
        throw new Error(`Printer slot tool id ${slot.toolId} must be a non-negative integer`);
      }
      if (!/^#[0-9a-fA-F]{6}$/.test(slot.color)) {
        throw new Error(`Printer slot ${slot.toolId + 1} reported an unusable colour ${slot.color}`);
      }
      if (!slot.material.trim()) {
        throw new Error(`Printer slot ${slot.toolId + 1} reported no material`);
      }
    }
  }

  /** What this command would do, so a caller can report it before applying. */
  static describe(
    state: ProjectState,
    slots: readonly PrinterFilamentSlotFacts[],
    canAdopt = false,
  ): PrinterFilamentSyncSummary {
    const byTool = new Map(state.filaments.physical.map((filament) => [filament.toolId, filament]));
    const reported = new Set(slots.map((slot) => slot.toolId));
    const applied: number[] = [];
    const added: number[] = [];
    const unmatched: number[] = [];
    for (const slot of slots) {
      const filament = byTool.get(slot.toolId);
      if (!filament) {
        (canAdopt ? added : unmatched).push(slot.toolId);
        continue;
      }
      const name = printerFilamentSlotName(slot);
      if (
        filament.color !== slot.color ||
        filament.material !== slot.material ||
        filament.config.filament_type !== slot.material ||
        (name && filament.name !== name)
      ) {
        applied.push(slot.toolId);
      }
    }
    const extra = state.filaments.physical
      .map((filament) => filament.toolId)
      .filter((toolId) => !reported.has(toolId))
      .sort((left, right) => left - right);
    return {
      applied: Object.freeze(applied),
      added: Object.freeze(added.sort((left, right) => left - right)),
      unmatched: Object.freeze(unmatched),
      extra: Object.freeze(extra),
    };
  }

  protected mutate(state: ProjectState): void {
    // Before mutating physical filaments, preserve the original colors of model volumes and facet annotations
    // so recreating model colors can match against the model's original colors rather than lost palette values.
    const preSyncColors = new Map<string, { color: string; name: string }>(
      state.filaments.physical.map((f) => [f.id, { color: f.color, name: f.name }]),
    );

    for (const plate of state.plates) {
      for (const object of plate.objects) {
        const objFil = object.filamentId ? preSyncColors.get(object.filamentId) : undefined;
        for (const volume of object.volumes) {
          const ext = volume.extensionData?.['orcaxr:sourceMaterial'] as { color?: string; name?: string } | undefined;
          if (!ext?.color) {
            const volFil = volume.filamentId ? preSyncColors.get(volume.filamentId) : undefined;
            const targetFil = volFil ?? objFil;
            if (targetFil) {
              volume.extensionData = {
                ...(volume.extensionData ?? {}),
                'orcaxr:sourceMaterial': {
                  color: targetFil.color,
                  name: targetFil.name,
                },
              };
            }
          }
          // Preserve pre-sync filament colors for facet annotations
          if (volume.annotations.color && volume.annotations.color.length > 0) {
            const originalFacetColors: Record<string, string> = {
              ...((volume.extensionData?.['orcaxr:originalFilamentColors'] as Record<string, string> | undefined) ??
                {}),
            };
            for (const assignment of volume.annotations.color) {
              const valStr = String(assignment.value);
              const fil = preSyncColors.get(valStr);
              if (fil && !originalFacetColors[valStr]) {
                originalFacetColors[valStr] = fil.color;
              }
            }
            if (Object.keys(originalFacetColors).length > 0) {
              volume.extensionData = {
                ...(volume.extensionData ?? {}),
                'orcaxr:originalFilamentColors': originalFacetColors,
              };
            }
          }
        }
      }
    }

    const byTool = new Map(state.filaments.physical.map((filament) => [filament.toolId, filament]));
    for (const slot of this.slots) {
      const filament = byTool.get(slot.toolId);
      const name = printerFilamentSlotName(slot);
      if (!filament) {
        if (!this.ids) continue;
        const id = this.adoptedIds.get(slot.toolId) ?? this.ids.next<'physical-filament'>('physical-filament');
        this.adoptedIds.set(slot.toolId, id);
        state.filaments.physical.push({
          id,
          name: name || `Tool ${slot.toolId + 1}`,
          toolId: slot.toolId,
          ...(slot.presetId?.trim() ? { presetId: slot.presetId.trim() } : {}),
          ...(slot.presetHash?.trim() ? { presetHash: slot.presetHash.trim() } : {}),
          material: slot.material,
          color: slot.color,
          ...(slot.vendor?.trim() ? { vendor: slot.vendor.trim() } : {}),
          ...(slot.nozzleDiameterMm !== undefined && Number.isFinite(slot.nozzleDiameterMm) && slot.nozzleDiameterMm > 0
            ? { nozzleDiameterMm: slot.nozzleDiameterMm }
            : {}),
          // The same fact in the place the slicer and the profile constraints
          // read it from. A tool carrying only `material` looks to preflight
          // like a tool that declares no type at all.
          config: { ...(slot.config ? cloneJson(slot.config) : {}), filament_type: slot.material },
          enabled: true,
        });
        continue;
      }
      filament.color = slot.color;
      filament.material = slot.material;
      // `filament_type` is where both the exported 3MF and the per-tool profile
      // constraint read the material. Updating only `material` left the two
      // disagreeing, and preflight then rejected the very filament the printer
      // had just reported as loaded — "PLA is not supported on tool 2".
      if (slot.config) {
        Object.assign(filament.config, cloneJson(slot.config));
      }
      filament.config.filament_type = slot.material;
      if (name) filament.name = name;
      if (slot.vendor?.trim()) filament.vendor = slot.vendor.trim();
      if (slot.presetId?.trim()) filament.presetId = slot.presetId.trim();
      if (slot.presetHash?.trim()) filament.presetHash = slot.presetHash.trim();
      if (slot.nozzleDiameterMm !== undefined && Number.isFinite(slot.nozzleDiameterMm) && slot.nozzleDiameterMm > 0) {
        filament.nozzleDiameterMm = slot.nozzleDiameterMm;
      }
    }
    // Tools stay in slot order so the palette and every tool index agree.
    state.filaments.physical.sort((left, right) => left.toolId - right.toolId);
    // A machine reporting a slot the project has no room for is also reporting
    // how many tools it has. Raising the count is part of adopting the slot;
    // lowering it is not, because a tool that is merely unloaded may still have
    // objects assigned to it.
    const highestTool = state.filaments.physical.reduce((highest, filament) => Math.max(highest, filament.toolId), -1);
    state.printer.toolCount = Math.max(state.printer.toolCount, highestTool + 1);
  }
}

/** What a printer sync changed, adopted, skipped, and left alone. */
export interface PrinterFilamentSyncSummary {
  /** Existing tools whose colour, type, or name the machine disagreed with. */
  readonly applied: readonly number[];
  /** Reported slots with no canonical tool, adopted as new ones. */
  readonly added: readonly number[];
  /** Reported slots with no canonical tool that were left alone. */
  readonly unmatched: readonly number[];
  /** Project tools the printer did not report; kept, never deleted. */
  readonly extra: readonly number[];
}

/** One atomic command for homogeneous or heterogeneous assignment scopes. */
export class SetFilamentAssignmentsCommand extends SnapshotFilamentCommand {
  readonly type: string;
  readonly label: string;
  private readonly assignments: FilamentAssignmentChange[];

  constructor(assignments: readonly FilamentAssignmentChange[], options: { type?: string; label?: string } = {}) {
    super();
    this.assignments = assignments.map((assignment) => cloneJson(assignment));
    const keys = this.assignments.map((assignment) => assignmentTargetKey(assignment.target));
    if (new Set(keys).size !== keys.length) throw new Error('Batch contains duplicate filament assignment targets');
    this.type = options.type ?? 'set-filament-assignments';
    this.label =
      options.label ?? (assignments.length === 1 ? 'Assign filament' : `Assign ${assignments.length} scopes`);
  }

  protected mutate(state: ProjectState): void {
    const destinationIds = new Set(
      this.assignments.flatMap((assignment) => (assignment.filamentId ? [assignment.filamentId] : [])),
    );
    destinationIds.forEach((id) => requireEnabledFilament(state, id));
    for (const assignment of this.assignments) applyAssignment(state, assignment);
  }
}

export class SetObjectFilamentCommand extends SetFilamentAssignmentsCommand {
  constructor(objectId: ObjectId, filamentId: FilamentId | null) {
    super([{ target: { kind: 'object', objectId }, filamentId }], {
      type: 'set-object-filament',
      label: filamentId ? 'Assign object filament' : 'Clear object filament',
    });
  }
}

export class SetVolumeFilamentCommand extends SetFilamentAssignmentsCommand {
  constructor(objectId: ObjectId, volumeId: VolumeId, filamentId: FilamentId | null) {
    super([{ target: { kind: 'volume', objectId, volumeId }, filamentId }], {
      type: 'set-volume-filament',
      label: filamentId ? 'Assign volume filament' : 'Inherit object filament',
    });
  }
}

export class SetLayerRangeFilamentCommand extends SetFilamentAssignmentsCommand {
  constructor(objectId: ObjectId, layerRangeId: LayerRangeId, filamentId: FilamentId | null) {
    super([{ target: { kind: 'layer-range', objectId, layerRangeId }, filamentId }], {
      type: 'set-layer-range-filament',
      label: filamentId ? 'Assign layer-range filament' : 'Inherit object filament',
    });
  }
}

/**
 * Rewrite one or more source filament IDs to one enabled destination without
 * deleting the source definitions. Mixed component collisions are coalesced.
 */
export class RemapFilamentsCommand extends SnapshotFilamentCommand {
  readonly type = 'remap-filaments';
  readonly label: string;
  private readonly sourceIds: FilamentId[];

  constructor(
    sourceIds: readonly FilamentId[],
    private readonly destinationId: FilamentId,
  ) {
    super();
    if (sourceIds.length === 0) throw new Error('Filament remap requires at least one source');
    if (new Set(sourceIds).size !== sourceIds.length) throw new Error('Filament remap sources must be unique');
    if (sourceIds.includes(destinationId)) throw new Error('Filament remap cannot map a source to itself');
    this.sourceIds = [...sourceIds];
    this.label = sourceIds.length === 1 ? 'Remap filament' : `Remap ${sourceIds.length} filaments`;
  }

  protected mutate(state: ProjectState): void {
    requireEnabledFilament(state, this.destinationId);
    this.sourceIds.forEach((id) => requireFilament(state, id));
    const destinationIsPhysical = state.filaments.physical.some((filament) => filament.id === this.destinationId);
    const remapsRecipeComponent = state.filaments.mixed.some((filament) =>
      filament.components.some((component) => this.sourceIds.includes(component.filamentId)),
    );
    if (!destinationIsPhysical && remapsRecipeComponent) {
      throw new Error(
        'Mixed-filament recipe components can only be remapped to a physical filament in Snapmaker v2.3.5',
      );
    }
    const replacements = new Map<FilamentId, FilamentId>(
      this.sourceIds.map((sourceId) => [sourceId, this.destinationId]),
    );
    const assignmentReplacements = new Map<FilamentId, FilamentId>(replacements);
    state.filaments.mixed.forEach((filament) => {
      if (!remapMixedComponents(filament, replacements)) {
        assignmentReplacements.set(filament.id, this.destinationId);
      }
    });

    for (const plate of state.plates) {
      if (plate.wipeTower?.filamentId) {
        plate.wipeTower.filamentId =
          assignmentReplacements.get(plate.wipeTower.filamentId) ?? plate.wipeTower.filamentId;
      }
      for (const object of plate.objects) {
        if (object.filamentId) {
          object.filamentId = assignmentReplacements.get(object.filamentId) ?? object.filamentId;
        }
        for (const volume of object.volumes) {
          if (volume.filamentId) {
            volume.filamentId = assignmentReplacements.get(volume.filamentId) ?? volume.filamentId;
          }
          // Both halves of the channel are remapped together, because a
          // subdivided facet whose children all became the same filament is no
          // longer subdivided and its value moves to the assignments.
          const remapped = remapFacetChannelValues(
            volume.annotations.color,
            volume.annotations.refinement?.color,
            (value) => assignmentReplacements.get(value) ?? value,
          );
          volume.annotations.color = remapped.assignments;
          if (volume.annotations.refinement) {
            if (remapped.encoding) volume.annotations.refinement.color = remapped.encoding;
            else {
              delete volume.annotations.refinement.color;
              if (Object.keys(volume.annotations.refinement).length === 0) delete volume.annotations.refinement;
            }
          }
        }
        for (const range of object.layerRanges) {
          if (range.filamentId) {
            range.filamentId = assignmentReplacements.get(range.filamentId) ?? range.filamentId;
          }
        }
      }
    }
  }
}

/**
 * Reversible tombstone semantics. Definitions and all stable references stay
 * present because canonical deletion is unsafe without a reference/GC policy.
 */
export class SetFilamentEnabledCommand extends SnapshotFilamentCommand {
  readonly type = 'set-filament-enabled';
  readonly label: string;

  constructor(
    private readonly filamentId: FilamentId,
    private readonly enabled: boolean,
    private readonly reason = 'user',
  ) {
    super();
    this.label = enabled ? 'Enable filament' : 'Disable filament';
  }

  protected mutate(state: ProjectState): void {
    const filament = requireFilament(state, this.filamentId);
    filament.enabled = this.enabled;
    if (this.enabled) {
      if (filament.extensionData?.orcaxrFilamentLifecycle !== undefined) {
        const extensionData = { ...filament.extensionData };
        delete extensionData.orcaxrFilamentLifecycle;
        // Remove the key rather than storing `undefined`, which canonical JSON
        // refuses: re-enabling a disabled filament would otherwise always fail.
        if (Object.keys(extensionData).length > 0) filament.extensionData = extensionData;
        else delete filament.extensionData;
      }
    } else {
      filament.extensionData = {
        ...filament.extensionData,
        orcaxrFilamentLifecycle: {
          state: 'disabled',
          reason: this.reason,
          semantics: 'tombstone-preserve-references',
        },
      };
    }
  }
}

export class DisableFilamentCommand extends SetFilamentEnabledCommand {
  constructor(filamentId: FilamentId, reason = 'user') {
    super(filamentId, false, reason);
  }
}

export interface ModelColorMappingEntry {
  readonly sourceFilamentId: FilamentId | null;
  readonly destinationFilamentId: FilamentId;
}

export function filamentSlotAndColor(
  state: ProjectState,
  extraMixed: readonly MixedFilament[],
  fid: FilamentId,
): { readonly slot: number; readonly color: string } | undefined {
  const physIndex = state.filaments.physical.findIndex((f) => f.id === fid);
  if (physIndex >= 0) {
    return { slot: physIndex + 1, color: state.filaments.physical[physIndex].color };
  }
  let slot = state.filaments.physical.length;
  for (const mixed of state.filaments.mixed) {
    if (!mixed.enabled) continue;
    slot += 1;
    if (mixed.id === fid) return { slot, color: mixed.displayColor };
  }
  for (const mixed of extraMixed) {
    if (!mixed.enabled) continue;
    slot += 1;
    if (mixed.id === fid) return { slot, color: mixed.displayColor };
  }
  return undefined;
}

/**
 * Simultaneous, concrete-scoped model color remap with optional inline virtual
 * filaments (`newMixedFilaments`), remapping in-scope objects, volumes, layer
 * ranges, painted facets, and fully covered plate layer color-swap events while
 * leaving `state.filaments.mixed` ingredients, `plate.wipeTower`, non-color
 * `customGcode`, and `extensionData` untouched.
 */
export class RemapModelColorsCommand extends SnapshotFilamentCommand {
  readonly type = 'remap-model-colors';
  readonly label: string;
  private readonly scope: ModelColorScope;
  private readonly mappings: readonly ModelColorMappingEntry[];
  private readonly newMixedFilaments: readonly MixedFilament[];

  constructor(
    scope: ModelColorScope,
    mappings: readonly ModelColorMappingEntry[],
    newMixedFilaments: readonly MixedFilament[] = [],
  ) {
    super();
    if (scope.kind === 'objects') {
      if (scope.objectIds.length === 0) {
        throw new Error('Model color scope requires at least one object');
      }
      if (new Set(scope.objectIds).size !== scope.objectIds.length) {
        throw new Error('Model color scope objects must be unique');
      }
      this.scope = { kind: 'objects', objectIds: [...scope.objectIds] };
    } else if (scope.kind === 'plate') {
      this.scope = { kind: 'plate', plateId: scope.plateId };
    } else {
      this.scope = { kind: 'project' };
    }

    if (mappings.length === 0) {
      throw new Error('Model color remap requires at least one mapping');
    }
    const seenSources = new Set<FilamentId | null>();
    const destinationIds = new Set<FilamentId>();
    const copiedMappings: ModelColorMappingEntry[] = [];
    for (const entry of mappings) {
      if (entry.sourceFilamentId === entry.destinationFilamentId) {
        throw new Error('Model color remap cannot map a source to itself');
      }
      if (seenSources.has(entry.sourceFilamentId)) {
        throw new Error('Model color remap sources must be unique');
      }
      seenSources.add(entry.sourceFilamentId);
      destinationIds.add(entry.destinationFilamentId);
      copiedMappings.push({
        sourceFilamentId: entry.sourceFilamentId,
        destinationFilamentId: entry.destinationFilamentId,
      });
    }

    const seenMixed = new Set<string>();
    const copiedMixed: MixedFilament[] = [];
    for (const mixed of newMixedFilaments) {
      if (!mixed.enabled) {
        throw new Error('Inline virtual filaments must be enabled');
      }
      if (seenMixed.has(mixed.id)) {
        throw new Error('Inline virtual filament IDs must be unique');
      }
      if (!destinationIds.has(mixed.id)) {
        throw new Error('Every inline virtual filament must be referenced by a mapping');
      }
      seenMixed.add(mixed.id);
      copiedMixed.push(cloneJson(mixed));
    }

    this.mappings = copiedMappings;
    this.newMixedFilaments = copiedMixed;
    this.label = copiedMappings.length === 1 ? 'Change model color' : `Change ${copiedMappings.length} model colors`;
  }

  protected mutate(state: ProjectState): void {
    const { targets, plateIndices } = resolveScopeTargets(state, this.scope);
    const remappablePlates = remappableLayerEventPlates(state, this.scope, targets, plateIndices);
    const remappablePlateIds = new Set<string>();
    for (const p of remappablePlates) remappablePlateIds.add(state.plates[p].id);

    // Explicit sources must exist in state.filaments (disabled/tombstoned allowed).
    for (const entry of this.mappings) {
      if (entry.sourceFilamentId !== null) {
        requireFilament(state, entry.sourceFilamentId);
      }
    }

    // Validate inline virtual filaments before checking no-op.
    if (this.newMixedFilaments.length > 0) {
      if (state.printer.toolCount < 2) {
        throw new Error('Virtual mixed filaments require a multi-head printer');
      }
      const activeCount =
        state.filaments.physical.length + state.filaments.mixed.filter((filament) => filament.enabled).length;
      if (activeCount + this.newMixedFilaments.length > PINNED_MAXIMUM_FILAMENT_NUMBER) {
        throw new Error('Adding inline virtual filaments would exceed the 64-filament engine limit');
      }
      for (const mixed of this.newMixedFilaments) {
        const exists =
          state.filaments.physical.some((f) => (f.id as string) === (mixed.id as string)) ||
          state.filaments.mixed.some((f) => f.id === mixed.id);
        if (exists) {
          throw new Error(`Filament ${mixed.id} already exists`);
        }
        requireFullSpectrumCompatibility(
          state.filaments.physical,
          mixed.components.map((component) => component.filamentId),
        );
      }
    }

    const newMixedIds = new Set<FilamentId>(this.newMixedFilaments.map((m) => m.id));
    for (const entry of this.mappings) {
      if (!newMixedIds.has(entry.destinationFilamentId)) {
        requireEnabledFilament(state, entry.destinationFilamentId);
      }
    }

    const byId = new Map<FilamentId, FilamentId>();
    let unassignedTarget: FilamentId | undefined;
    for (const entry of this.mappings) {
      if (entry.sourceFilamentId === null) {
        unassignedTarget = entry.destinationFilamentId;
      } else {
        byId.set(entry.sourceFilamentId, entry.destinationFilamentId);
      }
    }

    let changed = false;
    for (const { plateIndex, objectIndex } of targets) {
      const object = state.plates[plateIndex].objects[objectIndex];

      if (object.filamentId !== undefined) {
        const mapped = byId.get(object.filamentId);
        if (mapped !== undefined) {
          object.filamentId = mapped;
          changed = true;
        }
      } else if (unassignedTarget !== undefined && objectInheritsUnassigned(object)) {
        object.filamentId = unassignedTarget;
        changed = true;
      }

      for (const range of object.layerRanges) {
        if (range.filamentId !== undefined) {
          const mapped = byId.get(range.filamentId);
          if (mapped !== undefined) {
            range.filamentId = mapped;
            changed = true;
          }
        }
      }

      for (const volume of object.volumes) {
        if (volume.role === 'model' || volume.role === 'parameter-modifier') {
          if (volume.filamentId !== undefined) {
            const mapped = byId.get(volume.filamentId);
            if (mapped !== undefined) {
              volume.filamentId = mapped;
              changed = true;
            }
          }
        }
        if (volume.role === 'model' && paintColorHasMatch(volume, (id) => byId.has(id))) {
          changed = true;
          const remapped = remapFacetChannelValues(
            volume.annotations.color,
            volume.annotations.refinement?.color,
            (value) => byId.get(value) ?? value,
          );
          volume.annotations.color = remapped.assignments;
          if (volume.annotations.refinement) {
            if (remapped.encoding) volume.annotations.refinement.color = remapped.encoding;
            else {
              delete volume.annotations.refinement.color;
              if (Object.keys(volume.annotations.refinement).length === 0) {
                delete volume.annotations.refinement;
              }
            }
          }
        }
      }
    }

    // Remap in-scope plate-level tool-change / color-change layer events.
    for (const entry of state.customGcode) {
      if (entry.scope !== 'plate' || entry.plateId === undefined || !remappablePlateIds.has(entry.plateId)) continue;
      const event = entry.layerEvent;
      if (!event) continue;
      const srcFid = resolveLayerEventFilamentId(state, event);
      if (srcFid === undefined) continue;
      const mapped = byId.get(srcFid);
      if (mapped === undefined) continue;
      changed = true;
      event.filamentId = mapped;
      const resolved = filamentSlotAndColor(state, this.newMixedFilaments, mapped);
      if (resolved) {
        event.toolIndex = resolved.slot;
        event.color = resolved.color;
      }
    }

    // Zero-orphan no-op rule: only insert newMixedFilaments when at least one
    // in-scope assignment changed.
    if (changed && this.newMixedFilaments.length > 0) {
      state.filaments.mixed.push(...this.newMixedFilaments.map((m) => cloneJson(m)));
    }
  }
}

function trimConfigSlot(config: Record<string, unknown>, removedIndex: number, oldLen: number): void {
  for (const key of ['filament_colour', 'extruder_colour', 'filament_type']) {
    const value = config[key];
    if (Array.isArray(value) && value.length === oldLen) {
      config[key] = value.filter((_, i) => i !== removedIndex);
    } else if (typeof value === 'string') {
      const parts = value.split(';');
      if (parts.length === oldLen) {
        parts.splice(removedIndex, 1);
        config[key] = parts.join(';');
      }
    }
  }
}

/**
 * Removes an extra physical filament slot while preserving surviving physical
 * filament IDs and re-indexing their `toolId`s `0..N-2`. When the removed
 * filament is referenced anywhere in the project, `replacementFilamentId` must
 * be supplied to remap all references (objects, volumes, layer ranges, painted
 * facets, wipe tower, layer color-swap events, and mixed recipe components)
 * atomically in a single undoable step.
 */
export class RemovePhysicalFilamentCommand extends SnapshotFilamentCommand {
  readonly type = 'remove-physical-filament';
  readonly label = 'Remove filament';

  constructor(
    private readonly filamentId: PhysicalFilamentId,
    private readonly replacementFilamentId?: FilamentId,
    private readonly clearSupportReferences = false,
  ) {
    super();
    if (replacementFilamentId !== undefined && replacementFilamentId === filamentId) {
      throw new Error('Replacement filament must differ from the removed filament');
    }
  }

  protected mutate(state: ProjectState): void {
    const removedIndex = state.filaments.physical.findIndex((f) => f.id === this.filamentId);
    if (removedIndex < 0) throw new Error(`Unknown filament ${this.filamentId}`);
    const removedSlot = Math.trunc(state.filaments.physical[removedIndex].toolId) + 1;
    const oldLen = state.filaments.physical.length;
    if (oldLen <= 1) throw new Error('At least one physical filament is required');

    const replacement = this.replacementFilamentId;
    if (replacement !== undefined) {
      if (replacement === this.filamentId) {
        throw new Error('Replacement filament must differ from the removed filament');
      }
      requireEnabledFilament(state, replacement);
    }

    const eventSources: { readonly index: number; readonly src: FilamentId | undefined }[] = [];
    for (let idx = 0; idx < state.customGcode.length; idx += 1) {
      const ev = state.customGcode[idx].layerEvent;
      if (!ev || (ev.type !== 'tool-change' && ev.type !== 'color-change')) continue;
      eventSources.push({ index: idx, src: resolveLayerEventFilamentId(state, ev) });
    }

    const usedByMixed = state.filaments.mixed.some((m) => m.components.some((c) => c.filamentId === this.filamentId));
    const usedByEvents = eventSources.some((e) => e.src === this.filamentId);
    const usedByPlates = state.plates.some((plate) => {
      if (plate.wipeTower?.filamentId === this.filamentId) return true;
      return plate.objects.some((object) => {
        if (object.filamentId === this.filamentId) return true;
        if (object.layerRanges.some((r) => r.filamentId === this.filamentId)) return true;
        return object.volumes.some(
          (v) => v.filamentId === this.filamentId || paintColorHasMatch(v, (id) => id === this.filamentId),
        );
      });
    });
    const usedBySupports = hasSupportSlotReference(state, removedSlot);

    if (usedBySupports && !this.clearSupportReferences && replacement === undefined) {
      throw new Error(
        'Filament is still used by support settings; choose a replacement filament or clear support references first',
      );
    }

    const collapsedMixed = new Set<FilamentId>();
    if (usedByMixed || usedByEvents || usedByPlates) {
      if (replacement === undefined) {
        throw new Error(
          usedByMixed
            ? 'Cannot remove filament: referenced by a virtual mixed filament'
            : 'Filament is still used in the project; choose a replacement filament first',
        );
      }
      const repIsPhysical = state.filaments.physical.some((f) => f.id === replacement);
      if (usedByMixed && !repIsPhysical) {
        throw new Error(
          'Mixed-filament recipe components can only be remapped to a physical filament in Snapmaker v2.3.5',
        );
      }
      const singleMap = new Map<FilamentId, FilamentId>([[this.filamentId, replacement]]);
      for (const mixed of state.filaments.mixed) {
        if (mixed.components.some((c) => c.filamentId === this.filamentId)) {
          if (!remapMixedComponents(mixed, singleMap)) {
            collapsedMixed.add(mixed.id);
          }
        }
      }
      if (collapsedMixed.size > 0) {
        state.filaments.mixed = state.filaments.mixed.filter((m) => !collapsedMixed.has(m.id));
      }
      const isRemapped = (id: FilamentId): boolean => id === this.filamentId || collapsedMixed.has(id);
      const firstSurvivingPhysical = state.filaments.physical.find((f) => f.id !== this.filamentId)!.id;

      for (const plate of state.plates) {
        if (plate.wipeTower?.filamentId && isRemapped(plate.wipeTower.filamentId)) {
          plate.wipeTower.filamentId = repIsPhysical ? replacement : firstSurvivingPhysical;
        }
        for (const object of plate.objects) {
          if (object.filamentId && isRemapped(object.filamentId)) {
            object.filamentId = replacement;
          }
          for (const range of object.layerRanges) {
            if (range.filamentId && isRemapped(range.filamentId)) {
              range.filamentId = replacement;
            }
          }
          for (const volume of object.volumes) {
            if (volume.filamentId && isRemapped(volume.filamentId)) {
              volume.filamentId = replacement;
            }
            if (volume.role === 'model' && paintColorHasMatch(volume, isRemapped)) {
              const remapped = remapFacetChannelValues(
                volume.annotations.color,
                volume.annotations.refinement?.color,
                (value) => (isRemapped(value) ? replacement : value),
              );
              volume.annotations.color = remapped.assignments;
              if (volume.annotations.refinement) {
                if (remapped.encoding) volume.annotations.refinement.color = remapped.encoding;
                else {
                  delete volume.annotations.refinement.color;
                  if (Object.keys(volume.annotations.refinement).length === 0) {
                    delete volume.annotations.refinement;
                  }
                }
              }
            }
          }
        }
      }
    }

    state.filaments.physical.splice(removedIndex, 1);
    for (let i = 0; i < state.filaments.physical.length; i += 1) {
      state.filaments.physical[i].toolId = i;
    }

    for (const { index, src } of eventSources) {
      if (src === undefined) continue;
      const wasRemoved = src === this.filamentId || collapsedMixed.has(src);
      const targetFid = wasRemoved ? replacement : src;
      if (targetFid === undefined) continue;
      const resolved = filamentSlotAndColor(state, [], targetFid);
      if (!resolved) continue;
      const ev = state.customGcode[index].layerEvent!;
      const slotChanged = ev.toolIndex === undefined || Math.abs(ev.toolIndex - resolved.slot) >= 1e-9;
      if (wasRemoved || slotChanged) {
        ev.toolIndex = resolved.slot;
        if (wasRemoved && replacement !== undefined) {
          ev.filamentId = replacement;
          ev.color = resolved.color;
        }
      }
    }

    const newLen = state.filaments.physical.length;
    if (state.printer.toolCount > newLen) {
      state.printer.toolCount = Math.max(1, newLen);
    }
    const replacementPhysicalSlot =
      !this.clearSupportReferences && replacement !== undefined
        ? (() => {
            const rep = state.filaments.physical.find((f) => f.id === replacement);
            return rep ? Math.trunc(rep.toolId) + 1 : 0;
          })()
        : 0;
    remapSupportSlotReferences(state, removedSlot, oldLen, replacementPhysicalSlot);
    trimConfigSlot(state.config, removedIndex, oldLen);
    if (state.settingsBaseConfig) {
      trimConfigSlot(state.settingsBaseConfig, removedIndex, oldLen);
    }
  }
}

const SUPPORT_SLOT_KEYS = ['support_filament', 'support_interface_filament'] as const;

function parseSupportSlot(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 1 && value <= 64 ? value : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return undefined;
    const parsed = Number.parseInt(trimmed, 10);
    return parsed >= 1 ? parsed : undefined;
  }
  return undefined;
}

function configHasSupportSlot(config: Record<string, unknown> | undefined, targetSlot: number): boolean {
  if (!config) return false;
  for (const key of SUPPORT_SLOT_KEYS) {
    if (parseSupportSlot(config[key]) === targetSlot) return true;
  }
  return false;
}

function hasSupportSlotReference(state: ProjectState, targetSlot: number): boolean {
  if (
    configHasSupportSlot(state.config, targetSlot) ||
    configHasSupportSlot(state.settingsOverrides, targetSlot) ||
    configHasSupportSlot(state.settingsBaseConfig, targetSlot)
  ) {
    return true;
  }
  for (const plate of state.plates) {
    if (configHasSupportSlot(plate.config, targetSlot)) return true;
    for (const object of plate.objects) {
      if (configHasSupportSlot(object.config, targetSlot)) return true;
      for (const volume of object.volumes) {
        if (configHasSupportSlot(volume.config, targetSlot)) return true;
      }
      for (const range of object.layerRanges) {
        if (configHasSupportSlot(range.config, targetSlot)) return true;
      }
    }
  }
  return false;
}

function rewriteSupportSlotMap(
  config: Record<string, unknown> | undefined,
  removedSlot: number,
  oldLen: number,
  replacementSlot: number,
): void {
  if (!config) return;
  for (const key of SUPPORT_SLOT_KEYS) {
    const current = parseSupportSlot(config[key]);
    if (current === undefined) continue;
    if (current === removedSlot) {
      config[key] = String(replacementSlot);
    } else if (current > removedSlot && current <= oldLen) {
      config[key] = String(current - 1);
    }
  }
}

function remapSupportSlotReferences(
  state: ProjectState,
  removedSlot: number,
  oldLen: number,
  replacementSlot: number,
): void {
  rewriteSupportSlotMap(state.config, removedSlot, oldLen, replacementSlot);
  rewriteSupportSlotMap(state.settingsOverrides, removedSlot, oldLen, replacementSlot);
  rewriteSupportSlotMap(state.settingsBaseConfig, removedSlot, oldLen, replacementSlot);
  for (const plate of state.plates) {
    rewriteSupportSlotMap(plate.config, removedSlot, oldLen, replacementSlot);
    for (const object of plate.objects) {
      rewriteSupportSlotMap(object.config, removedSlot, oldLen, replacementSlot);
      for (const volume of object.volumes) {
        rewriteSupportSlotMap(volume.config, removedSlot, oldLen, replacementSlot);
      }
      for (const range of object.layerRanges) {
        rewriteSupportSlotMap(range.config, removedSlot, oldLen, replacementSlot);
      }
    }
  }
}

function applyAssignment(state: ProjectState, assignment: FilamentAssignmentChange): void {
  const { target, filamentId } = assignment;
  switch (target.kind) {
    case 'object': {
      const found = findObject(state, target.objectId);
      if (!found) throw new Error(`Unknown object ${target.objectId}`);
      if (filamentId) found.object.filamentId = filamentId;
      else delete found.object.filamentId;
      return;
    }
    case 'volume': {
      const found = findVolume(state, target.volumeId);
      if (!found) throw new Error(`Unknown volume ${target.volumeId}`);
      if (found.object.id !== target.objectId) {
        throw new Error(`Volume ${target.volumeId} is not owned by object ${target.objectId}`);
      }
      if (filamentId) found.volume.filamentId = filamentId;
      else delete found.volume.filamentId;
      return;
    }
    case 'layer-range': {
      const found = findLayerRange(state, target.layerRangeId);
      if (!found) throw new Error(`Unknown layer range ${target.layerRangeId}`);
      if (found.object.id !== target.objectId) {
        throw new Error(`Layer range ${target.layerRangeId} is not owned by object ${target.objectId}`);
      }
      if (filamentId) found.layerRange.filamentId = filamentId;
      else delete found.layerRange.filamentId;
    }
  }
}

function remapMixedComponents(filament: MixedFilament, replacements: ReadonlyMap<FilamentId, FilamentId>): boolean {
  if (!filament.components.some((component) => replacements.has(component.filamentId))) return true;
  const gradient = filament.distribution.mode === 'gradient' ? filament.distribution : undefined;
  const groups = new Map<
    PhysicalFilamentId,
    { filamentId: PhysicalFilamentId; weight: number; startWeight: number; endWeight: number }
  >();
  filament.components.forEach((component, index) => {
    const filamentId = (replacements.get(component.filamentId) ?? component.filamentId) as PhysicalFilamentId;
    const existing = groups.get(filamentId);
    const startWeight = gradient?.startWeights[index] ?? 0;
    const endWeight = gradient?.endWeights[index] ?? 0;
    if (existing) {
      existing.weight += component.weight;
      existing.startWeight += startWeight;
      existing.endWeight += endWeight;
    } else {
      groups.set(filamentId, { filamentId, weight: component.weight, startWeight, endWeight });
    }
  });
  const merged = [...groups.values()];
  if (merged.length < 2) return false;
  filament.components = merged.map(({ filamentId, weight }) => ({ filamentId, weight }));
  if (gradient) {
    filament.distribution = {
      ...gradient,
      startWeights: merged.map((component) => component.startWeight),
      endWeights: merged.map((component) => component.endWeight),
    };
  }
  if (filament.fullSpectrum) {
    const remapPhys = (id: PhysicalFilamentId): PhysicalFilamentId =>
      (replacements.get(id) ?? id) as PhysicalFilamentId;
    let componentAId = remapPhys(filament.fullSpectrum.componentAId);
    let componentBId = remapPhys(filament.fullSpectrum.componentBId);
    if (componentAId === componentBId) {
      componentAId = filament.components[0].filamentId;
      componentBId = filament.components[1].filamentId;
    }
    const manualPatternGroups = filament.fullSpectrum.manualPatternGroups.map((group) => group.map(remapPhys));
    let gradientComponentIds = filament.fullSpectrum.gradientComponentIds;
    let gradientComponentWeights = filament.fullSpectrum.gradientComponentWeights;
    if (gradientComponentIds.length > 0) {
      const hasWeights = gradientComponentWeights.length > 0;
      const gradGroups = new Map<PhysicalFilamentId, number>();
      gradientComponentIds.forEach((id, index) => {
        const mapped = remapPhys(id);
        const weight = gradientComponentWeights[index] ?? 0;
        gradGroups.set(mapped, (gradGroups.get(mapped) ?? 0) + weight);
      });
      gradientComponentIds = [...gradGroups.keys()];
      if (hasWeights) {
        gradientComponentWeights = [...gradGroups.values()];
      }
    }
    filament.fullSpectrum = {
      ...filament.fullSpectrum,
      componentAId,
      componentBId,
      manualPatternGroups,
      gradientComponentIds,
      gradientComponentWeights,
    };
  }
  return true;
}

function requireEnabledFilament(state: ProjectState, id: FilamentId) {
  const filament = requireFilament(state, id);
  if (!filament.enabled) throw new Error(`Destination filament ${id} is disabled`);
  return filament;
}

function requireFilament(state: ProjectState, id: FilamentId) {
  const filament = [...state.filaments.physical, ...state.filaments.mixed].find((candidate) => candidate.id === id);
  if (!filament) throw new Error(`Unknown filament ${id}`);
  return filament;
}

function assignmentTargetKey(target: FilamentAssignmentTarget): string {
  switch (target.kind) {
    case 'object':
      return `object:${target.objectId}`;
    case 'volume':
      return `volume:${target.objectId}:${target.volumeId}`;
    case 'layer-range':
      return `layer-range:${target.objectId}:${target.layerRangeId}`;
  }
}
