import { t } from '../l10n/t';
import { AsyncSessionError, type AsyncSessionGuard } from '../project/AsyncEditorSession';
import { ProjectReceiptUnavailableError } from '../project/LocalProjectSessionTransport';
import { SessionWorkerFailure } from '../project/ProjectSessionWorker';
import type { FilamentId, ObjectId, PlateId } from '../project/domain/ids';
import type { MixedFilament, PhysicalFilament, ProjectState } from '../project/domain/model';
import type { ModelColorMappingEntry } from '../project/filaments/commands';
import type { ModelColorScope, ModelColorUsageEntry, ModelColorUsageSummary } from '../project/filaments/colorUsage';
import { colorDeltaE2000 } from '../project/filaments/mixedFilamentAuthoring';

export type ChangeModelColorsScopeMode = 'selected' | 'activePlate' | 'project';

export interface ChangeModelColorsFilamentOption {
  readonly id: FilamentId;
  readonly kind: 'physical' | 'mixed';
  readonly name: string;
  readonly color: string;
  readonly material?: string;
  readonly toolId?: number;
  readonly enabled: boolean;
}

export interface ChangeModelColorsWarnings {
  readonly mergeConflict: boolean;
  readonly materialMismatch: boolean;
  readonly sharedCopyInstanceCount: number;
  readonly wipeTowerUntouched: boolean;
  readonly layerEventUntouchedCount: number;
}

export interface ChangeModelColorsState {
  readonly isOpen: boolean;
  readonly scopeMode: ChangeModelColorsScopeMode;
  readonly pinnedObjectIds: readonly ObjectId[];
  readonly activePlateId: PlateId | null;
  readonly selectionDrifted: boolean;
  readonly loading: boolean;
  readonly applying: boolean;
  readonly stale: boolean;
  readonly unknownOutcome: boolean;
  readonly errorMessage: string | null;
  readonly statusMessage: string | null;
  readonly usage: ModelColorUsageSummary | null;
  readonly options: readonly ChangeModelColorsFilamentOption[];
  readonly draftDestinations: ReadonlyMap<FilamentId | null, FilamentId>;
  readonly inlineMixes: ReadonlyMap<FilamentId, MixedFilament>;
  readonly activeChangeCount: number;
  readonly warnings: ChangeModelColorsWarnings;
  readonly canUndoToast: boolean;
}

export interface ChangeModelColorsHost {
  getProjectState(): { readonly revision: number; readonly hash: string; readonly state: ProjectState };
  captureSessionGuard(): AsyncSessionGuard;
  getSelectedObjectIds(): readonly ObjectId[];
  getActivePlateId(): PlateId;
  getModelColorUsage(scope: ModelColorScope): Promise<ModelColorUsageSummary>;
  remapModelColors(
    scope: ModelColorScope,
    mappings: readonly ModelColorMappingEntry[],
    newMixedFilaments: readonly MixedFilament[],
    options: { readonly guard?: AsyncSessionGuard },
  ): Promise<{ readonly changed: boolean; readonly emptyEffectiveDelta: boolean; readonly revision: number }>;
  setColorRemapPreview(
    revision: number,
    scopeObjectIds: ReadonlySet<ObjectId> | null,
    colorBySource: ReadonlyMap<FilamentId | null, string>,
  ): void;
  clearColorRemapPreview(): void;
  undo?(): Promise<void>;
  refreshAfterUnknownOutcome?(): void;
  onApplied?(message: string, canUndo: boolean): void;
  openVirtualFilamentLibrary?(): void;
}

function buildOptions(
  state: ProjectState,
  inlineMixes: ReadonlyMap<FilamentId, MixedFilament>,
): ChangeModelColorsFilamentOption[] {
  const physical = [...state.filaments.physical]
    .sort((a, b) => a.toolId - b.toolId)
    .map((f: PhysicalFilament): ChangeModelColorsFilamentOption => ({
      id: f.id,
      kind: 'physical',
      name: f.name,
      color: f.color,
      material: f.material,
      toolId: f.toolId,
      enabled: f.enabled,
    }));
  const physicalById = new Map(state.filaments.physical.map((f) => [f.id, f]));
  const mixedList: MixedFilament[] = [...state.filaments.mixed, ...inlineMixes.values()];
  const mixed = mixedList.map((m): ChangeModelColorsFilamentOption => {
    const firstComp = m.components[0] ? physicalById.get(m.components[0].filamentId) : undefined;
    return {
      id: m.id,
      kind: 'mixed',
      name: m.name,
      color: m.displayColor,
      material: firstComp?.material,
      enabled: m.enabled,
    };
  });
  return [...physical, ...mixed];
}

function sameIdSet(a: readonly ObjectId[], b: readonly ObjectId[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every((id) => setA.has(id));
}

/**
 * Headless draft state controller for Change Model Colors (`model_remap_colors`).
 * Shared by Web DOM (`ChangeModelColorsPanel`) and WebXR (`XrChangeModelColorsPanel`).
 */
export class ChangeModelColorsController {
  private readonly listeners = new Set<() => void>();
  private isOpen = false;
  private scopeMode: ChangeModelColorsScopeMode = 'activePlate';
  private pinnedObjectIds: readonly ObjectId[] = [];
  private activePlateId: PlateId | null = null;
  private usage: ModelColorUsageSummary | null = null;
  private guard: AsyncSessionGuard | null = null;
  private loading = false;
  private applying = false;
  private stale = false;
  private unknownOutcome = false;
  private errorMessage: string | null = null;
  private statusMessage: string | null = null;
  private canUndoToast = false;
  private draftDestinations = new Map<FilamentId | null, FilamentId>();
  private inlineMixes = new Map<FilamentId, MixedFilament>();
  private queryToken = 0;

  constructor(private readonly host: ChangeModelColorsHost) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  getState(): ChangeModelColorsState {
    const snap = this.host.getProjectState();
    const options = buildOptions(snap.state, this.inlineMixes);
    const currentSelected = this.host.getSelectedObjectIds();
    const selectionDrifted =
      this.isOpen &&
      this.scopeMode === 'selected' &&
      currentSelected.length > 0 &&
      !sameIdSet(this.pinnedObjectIds, currentSelected);
    const warnings = this.computeWarnings(options);
    return {
      isOpen: this.isOpen,
      scopeMode: this.scopeMode,
      pinnedObjectIds: this.pinnedObjectIds,
      activePlateId: this.activePlateId,
      selectionDrifted,
      loading: this.loading,
      applying: this.applying,
      stale: this.stale,
      unknownOutcome: this.unknownOutcome,
      errorMessage: this.errorMessage,
      statusMessage: this.statusMessage,
      usage: this.usage,
      options,
      draftDestinations: new Map(this.draftDestinations),
      inlineMixes: new Map(this.inlineMixes),
      activeChangeCount: this.draftDestinations.size,
      warnings,
      canUndoToast: this.canUndoToast,
    };
  }

  /** Notify controller when canonical project state changes while sheet is open. */
  notifyProjectChanged(): void {
    if (!this.isOpen || this.applying) return;
    const snap = this.host.getProjectState();
    if (this.usage && (snap.revision !== this.usage.revision || snap.hash !== this.usage.hash)) {
      this.stale = true;
      this.host.clearColorRemapPreview();
      this.emit();
    }
  }

  /** Notify controller when workspace selection changes while sheet is open. */
  notifySelectionChanged(): void {
    if (!this.isOpen) return;
    this.emit();
  }

  async open(initialScope?: ModelColorScope): Promise<void> {
    const selected = this.host.getSelectedObjectIds();
    const activePlate = this.host.getActivePlateId();
    this.activePlateId = activePlate;
    if (initialScope?.kind === 'objects' && initialScope.objectIds.length > 0) {
      this.scopeMode = 'selected';
      this.pinnedObjectIds = [...initialScope.objectIds];
    } else if (initialScope?.kind === 'plate') {
      this.scopeMode = 'activePlate';
      this.activePlateId = initialScope.plateId;
      this.pinnedObjectIds = [...selected];
    } else if (initialScope?.kind === 'project') {
      this.scopeMode = 'project';
      this.pinnedObjectIds = [...selected];
    } else if (selected.length > 0) {
      this.scopeMode = 'selected';
      this.pinnedObjectIds = [...selected];
    } else {
      this.scopeMode = 'activePlate';
      this.pinnedObjectIds = [];
    }
    this.isOpen = true;
    this.stale = false;
    this.unknownOutcome = false;
    this.errorMessage = null;
    this.statusMessage = null;
    this.canUndoToast = false;
    this.draftDestinations.clear();
    this.inlineMixes.clear();
    await this.loadUsage(false);
  }

  close(): void {
    if (!this.isOpen) return;
    this.queryToken += 1;
    this.isOpen = false;
    this.loading = false;
    this.applying = false;
    this.stale = false;
    this.unknownOutcome = false;
    this.errorMessage = null;
    this.draftDestinations.clear();
    this.inlineMixes.clear();
    this.host.clearColorRemapPreview();
    this.emit();
  }

  async setScopeMode(mode: ChangeModelColorsScopeMode): Promise<void> {
    if (!this.isOpen || this.applying) return;
    if (mode === 'selected') {
      const selected = this.host.getSelectedObjectIds();
      if (selected.length === 0 && this.pinnedObjectIds.length === 0) return;
      if (this.pinnedObjectIds.length === 0) this.pinnedObjectIds = [...selected];
    }
    this.scopeMode = mode;
    this.errorMessage = null;
    await this.loadUsage(true);
  }

  async updateToCurrentSelection(): Promise<void> {
    if (!this.isOpen || this.applying) return;
    const selected = this.host.getSelectedObjectIds();
    if (selected.length === 0) return;
    this.pinnedObjectIds = [...selected];
    this.scopeMode = 'selected';
    await this.loadUsage(true);
  }

  async reloadAfterStale(): Promise<void> {
    if (!this.isOpen || this.applying) return;
    this.stale = false;
    this.unknownOutcome = false;
    this.errorMessage = null;
    await this.loadUsage(true);
  }

  setDestination(source: FilamentId | null, destination: FilamentId): void {
    if (!this.isOpen || this.applying) return;
    this.errorMessage = null;
    if (source !== null && source === destination) {
      this.draftDestinations.delete(source);
    } else {
      this.draftDestinations.set(source, destination);
    }
    this.syncLivePreview();
    this.emit();
  }

  /** Swap the effective destinations of two active filament rows simultaneously. */
  swapPair(sourceA: FilamentId, sourceB: FilamentId): void {
    if (!this.isOpen || this.applying || sourceA === sourceB) return;
    const targetA = this.draftDestinations.get(sourceA) ?? sourceA;
    const targetB = this.draftDestinations.get(sourceB) ?? sourceB;
    const nextA = targetB;
    const nextB = targetA;
    if (nextA === sourceA) this.draftDestinations.delete(sourceA);
    else this.draftDestinations.set(sourceA, nextA);
    if (nextB === sourceB) this.draftDestinations.delete(sourceB);
    else this.draftDestinations.set(sourceB, nextB);
    this.syncLivePreview();
    this.emit();
  }

  /** One-tap swap of the first two non-null colors in the current scope. */
  swapFirstTwo(): void {
    if (!this.usage) return;
    const assigned = this.usage.entries.map((e) => e.filamentId).filter((id): id is FilamentId => id !== null);
    if (assigned.length < 2) return;
    this.swapPair(assigned[0], assigned[1]);
  }

  /** Stage an existing or newly created virtual filament for a source row. */
  stageInlineMixedFilament(source: FilamentId | null, mixed: MixedFilament): void {
    this.inlineMixes.set(mixed.id, mixed);
    this.setDestination(source, mixed.id);
  }

  /** Match each active model color to the closest enabled physical or virtual filament by ΔE2000. */
  autoMatchCurrentColors(): void {
    if (!this.isOpen || this.applying || !this.usage) return;
    const snap = this.host.getProjectState();
    const options = buildOptions(snap.state, this.inlineMixes);
    const enabled = options.filter((o) => o.enabled);
    if (enabled.length === 0) return;
    const byId = new Map(options.map((o) => [o.id, o]));
    let changed = false;
    for (const entry of this.usage.entries) {
      const sourceHex = entry.filamentId !== null ? byId.get(entry.filamentId)?.color : '#b8bec8';
      if (!sourceHex) continue;
      let best = enabled[0];
      let bestDelta = Number.POSITIVE_INFINITY;
      for (const candidate of enabled) {
        try {
          const d = colorDeltaE2000(sourceHex, candidate.color);
          if (d < bestDelta - 1e-6) {
            bestDelta = d;
            best = candidate;
          }
        } catch {
          // Ignore malformed hex colors
        }
      }
      if (best) {
        if (entry.filamentId !== null && best.id === entry.filamentId) {
          this.draftDestinations.delete(entry.filamentId);
        } else {
          this.draftDestinations.set(entry.filamentId, best.id);
          changed = true;
        }
      }
    }
    if (changed) {
      this.syncLivePreview();
      this.emit();
    }
  }

  resetDraft(): void {
    if (!this.isOpen || this.applying) return;
    this.draftDestinations.clear();
    this.inlineMixes.clear();
    this.errorMessage = null;
    this.host.clearColorRemapPreview();
    this.emit();
  }

  openVirtualFilamentLibrary(): void {
    this.host.openVirtualFilamentLibrary?.();
  }

  async apply(): Promise<boolean> {
    if (!this.isOpen || this.applying || !this.usage) return false;
    const scope = this.currentScope();
    if (!scope) return false;
    const mappings: ModelColorMappingEntry[] = [];
    for (const [src, dst] of this.draftDestinations.entries()) {
      if (src !== null && src === dst) continue;
      mappings.push({ sourceFilamentId: src, destinationFilamentId: dst });
    }
    if (mappings.length === 0) return false;

    const referencedIds = new Set(mappings.map((m) => m.destinationFilamentId));
    const newMixedFilaments = [...this.inlineMixes.values()].filter((m) => referencedIds.has(m.id));

    this.applying = true;
    this.errorMessage = null;
    this.unknownOutcome = false;
    this.emit();

    try {
      const receipt = await this.host.remapModelColors(scope, mappings, newMixedFilaments, {
        ...(this.guard ? { guard: this.guard } : {}),
      });
      this.applying = false;
      this.draftDestinations.clear();
      this.inlineMixes.clear();
      this.host.clearColorRemapPreview();
      if (receipt.emptyEffectiveDelta) {
        this.statusMessage = t('ui.changeModelColors.noChangesToast', 'No model colors needed updating.');
        this.canUndoToast = false;
        this.host.onApplied?.(this.statusMessage, false);
        this.isOpen = false;
        this.emit();
        return false;
      }
      this.statusMessage = t('ui.changeModelColors.appliedToast', 'Updated {count} model color(s).', {
        count: mappings.length,
      });
      this.canUndoToast = true;
      this.isOpen = false;
      this.host.onApplied?.(this.statusMessage, true);
      this.emit();
      return true;
    } catch (error) {
      this.applying = false;
      if (error instanceof AsyncSessionError && error.code === 'stale') {
        this.stale = true;
        this.errorMessage = t(
          'ui.changeModelColors.warningStale',
          'The project changed while this editor was open. Reload to review updated colors.',
        );
        this.host.clearColorRemapPreview();
        this.emit();
        return false;
      }
      if (error instanceof ProjectReceiptUnavailableError || error instanceof SessionWorkerFailure) {
        this.unknownOutcome = true;
        this.errorMessage = t(
          'ui.changeModelColors.unknownOutcome',
          'Could not confirm whether the color remap completed; refreshing project state.',
        );
        this.host.clearColorRemapPreview();
        this.host.refreshAfterUnknownOutcome?.();
        this.emit();
        return false;
      }
      this.errorMessage = error instanceof Error ? error.message : String(error);
      this.emit();
      return false;
    }
  }

  async undoLastApplied(): Promise<void> {
    await this.host.undo?.();
  }

  private currentScope(): ModelColorScope | null {
    if (this.scopeMode === 'selected') {
      if (this.pinnedObjectIds.length === 0) return null;
      return { kind: 'objects', objectIds: this.pinnedObjectIds };
    }
    if (this.scopeMode === 'activePlate') {
      const plateId = this.activePlateId ?? this.host.getActivePlateId();
      return { kind: 'plate', plateId };
    }
    return { kind: 'project' };
  }

  private async loadUsage(preserveCompatibleDraft: boolean): Promise<void> {
    const scope = this.currentScope();
    if (!scope) {
      this.usage = null;
      this.loading = false;
      this.host.clearColorRemapPreview();
      this.emit();
      return;
    }
    const token = ++this.queryToken;
    this.loading = true;
    this.emit();
    try {
      const guard = this.host.captureSessionGuard();
      const usage = await this.host.getModelColorUsage(scope);
      if (token !== this.queryToken || !this.isOpen) return;
      this.guard = guard;
      this.usage = usage;
      this.loading = false;
      this.stale = false;
      if (preserveCompatibleDraft) {
        const presentSources = new Set<FilamentId | null>(usage.entries.map((e) => e.filamentId));
        for (const key of [...this.draftDestinations.keys()]) {
          if (!presentSources.has(key)) this.draftDestinations.delete(key);
        }
      } else {
        this.draftDestinations.clear();
        this.inlineMixes.clear();
      }
      this.syncLivePreview();
      this.emit();
    } catch (error) {
      if (token !== this.queryToken || !this.isOpen) return;
      this.loading = false;
      this.usage = null;
      this.errorMessage = error instanceof Error ? error.message : String(error);
      this.host.clearColorRemapPreview();
      this.emit();
    }
  }

  private syncLivePreview(): void {
    if (!this.isOpen || this.stale || !this.usage || this.draftDestinations.size === 0) {
      this.host.clearColorRemapPreview();
      return;
    }
    const snap = this.host.getProjectState();
    if (snap.revision !== this.usage.revision) {
      this.host.clearColorRemapPreview();
      return;
    }
    const options = buildOptions(snap.state, this.inlineMixes);
    const colorById = new Map(options.map((o) => [o.id, o.color]));
    const colorBySource = new Map<FilamentId | null, string>();
    for (const [src, dst] of this.draftDestinations.entries()) {
      const dstColor = colorById.get(dst);
      if (dstColor) colorBySource.set(src, dstColor);
    }
    if (colorBySource.size === 0) {
      this.host.clearColorRemapPreview();
      return;
    }
    const scope = this.currentScope();
    let scopeObjectIds: ReadonlySet<ObjectId> | null = null;
    if (scope?.kind === 'objects') {
      scopeObjectIds = new Set(scope.objectIds);
    } else if (scope?.kind === 'plate') {
      const plate = snap.state.plates.find((p) => p.id === scope.plateId);
      scopeObjectIds = new Set((plate?.objects ?? []).map((o) => o.id));
    }
    this.host.setColorRemapPreview(this.usage.revision, scopeObjectIds, colorBySource);
  }

  private computeWarnings(options: readonly ChangeModelColorsFilamentOption[]): ChangeModelColorsWarnings {
    if (!this.usage || this.draftDestinations.size === 0) {
      return {
        mergeConflict: false,
        materialMismatch: false,
        sharedCopyInstanceCount: 0,
        wipeTowerUntouched: false,
        layerEventUntouchedCount: 0,
      };
    }
    const byId = new Map(options.map((o) => [o.id, o]));
    // Detect merges: two active sources landing on the same effective destination
    const finalTargets = new Map<FilamentId, number>();
    let materialMismatch = false;
    let wipeTowerUntouched = false;
    let layerEventUntouchedCount = 0;

    for (const entry of this.usage.entries) {
      const staged = this.draftDestinations.get(entry.filamentId);
      const effective = staged ?? entry.filamentId;
      if (effective !== null) {
        finalTargets.set(effective, (finalTargets.get(effective) ?? 0) + 1);
      }
      if (staged !== undefined) {
        if (entry.referencedByWipeTower) wipeTowerUntouched = true;
        layerEventUntouchedCount += entry.referencedByLayerEventCount;
        const srcOpt = entry.filamentId !== null ? byId.get(entry.filamentId) : undefined;
        const dstOpt = byId.get(staged);
        if (srcOpt?.material && dstOpt?.material && srcOpt.material.toUpperCase() !== dstOpt.material.toUpperCase()) {
          materialMismatch = true;
        }
      }
    }
    const mergeConflict = [...finalTargets.values()].some((count) => count > 1);
    const sharedCopyInstanceCount =
      this.usage.affectedInstanceCount > this.usage.scopeObjectCount ? this.usage.affectedInstanceCount : 0;

    return {
      mergeConflict,
      materialMismatch,
      sharedCopyInstanceCount,
      wipeTowerUntouched,
      layerEventUntouchedCount,
    };
  }
}

export function describeUsageCounts(entry: ModelColorUsageEntry): string {
  const parts: string[] = [];
  if (entry.objectCount > 0) parts.push(`${entry.objectCount} obj`);
  if (entry.volumeCount > 0) parts.push(`${entry.volumeCount} part`);
  if (entry.layerRangeCount > 0) parts.push(`${entry.layerRangeCount} range`);
  if (entry.layerEventCount > 0) {
    parts.push(entry.layerEventCount === 1 ? '1 layer swap' : `${entry.layerEventCount} layer swaps`);
  }
  if (entry.paintedFacetCount > 0) parts.push(`${entry.paintedFacetCount} painted`);
  return parts.join(' · ');
}
