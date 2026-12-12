import { t } from '../../l10n/t';
import type { FilamentId } from '../../project/domain/ids';
import {
  ChangeModelColorsController,
  describeUsageCounts,
  type ChangeModelColorsFilamentOption,
  type ChangeModelColorsScopeMode,
  type ChangeModelColorsState,
} from '../../workspace/ChangeModelColorsController';

/**
 * Non-blocking DOM side panel for Change Model Colors (`model_remap_colors`).
 * Mounts in `DomShell` without blocking 3D viewport orbiting, displays live preview
 * chrome, physical/virtual swatch pickers, `⇄ Swap`, ΔE2000 Auto-Match, and warnings.
 */
export class ChangeModelColorsPanel {
  private root?: HTMLElement;
  private unsubscribe?: () => void;
  private expandedSourceKey: string | null = null;
  private disposed = false;

  constructor(
    private readonly container: HTMLElement,
    private readonly controller: ChangeModelColorsController,
  ) {}

  mount(): void {
    if (this.root || this.disposed) return;
    const doc = this.container.ownerDocument;
    const root = doc.createElement('section');
    root.className = 'change-model-colors-panel';
    root.dataset.changeModelColorsPanel = 'true';
    root.setAttribute('aria-label', t('ui.changeModelColors.title', 'Change Model Colors'));
    this.container.replaceChildren(root);
    this.root = root;
    this.unsubscribe = this.controller.subscribe(() => this.render());
    this.render();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.root?.remove();
    this.root = undefined;
  }

  render(): void {
    const root = this.root;
    if (!root) return;
    const state = this.controller.getState();
    this.container.hidden = !state.isOpen;
    if (!state.isOpen) {
      this.expandedSourceKey = null;
      root.replaceChildren();
      return;
    }

    const doc = root.ownerDocument;
    const frag = doc.createDocumentFragment();

    // Header
    const header = doc.createElement('div');
    header.className = 'cmc-header';
    const title = doc.createElement('h3');
    title.className = 'cmc-title';
    title.textContent = t('ui.changeModelColors.title', 'Change Model Colors');
    header.appendChild(title);
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'cmc-close-btn';
    closeBtn.dataset.cmcAction = 'close';
    closeBtn.setAttribute('aria-label', t('ui.changeModelColors.cancel', 'Cancel'));
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => this.controller.close());
    header.appendChild(closeBtn);
    frag.appendChild(header);

    // Live preview pill
    if (state.activeChangeCount > 0 && !state.stale) {
      const pill = doc.createElement('div');
      pill.className = 'cmc-preview-pill';
      pill.dataset.cmcPreviewPill = 'true';
      pill.setAttribute('role', 'status');
      pill.textContent = t('ui.changeModelColors.previewing', 'Previewing unsaved changes');
      frag.appendChild(pill);
    }

    // Scope selector
    frag.appendChild(this.buildScopeBar(doc, state));

    // Selection drift chip
    if (state.selectionDrifted) {
      const driftBtn = doc.createElement('button');
      driftBtn.type = 'button';
      driftBtn.className = 'cmc-drift-chip';
      driftBtn.dataset.cmcAction = 'update-selection';
      driftBtn.textContent = t('ui.changeModelColors.updateSelection', 'Update to current selection');
      driftBtn.addEventListener('click', () => void this.controller.updateToCurrentSelection());
      frag.appendChild(driftBtn);
    }

    // Stale / unknown outcome / error banners
    if (state.stale) {
      const staleBox = doc.createElement('div');
      staleBox.className = 'cmc-banner cmc-banner-warn';
      staleBox.dataset.cmcBanner = 'stale';
      staleBox.setAttribute('role', 'alert');
      const msg = doc.createElement('span');
      msg.textContent = t(
        'ui.changeModelColors.warningStale',
        'The project changed while this editor was open. Reload to review updated colors.',
      );
      staleBox.appendChild(msg);
      const reloadBtn = doc.createElement('button');
      reloadBtn.type = 'button';
      reloadBtn.className = 'cmc-inline-btn';
      reloadBtn.dataset.cmcAction = 'reload';
      reloadBtn.textContent = t('ui.changeModelColors.reload', 'Reload');
      reloadBtn.addEventListener('click', () => void this.controller.reloadAfterStale());
      staleBox.appendChild(reloadBtn);
      frag.appendChild(staleBox);
    }
    if (state.unknownOutcome) {
      frag.appendChild(
        this.makeBanner(
          doc,
          'error',
          'unknown-outcome',
          t(
            'ui.changeModelColors.unknownOutcome',
            'Could not confirm whether the color remap completed; refreshing project state.',
          ),
        ),
      );
    } else if (state.errorMessage && !state.stale) {
      frag.appendChild(this.makeBanner(doc, 'error', 'error', state.errorMessage));
    }

    // Quick tools bar: Swap, Auto-Match, Reset, Virtual Library shortcut
    const tools = doc.createElement('div');
    tools.className = 'cmc-tools';
    const assignedCount = (state.usage?.entries ?? []).filter((e) => e.filamentId !== null).length;
    if (assignedCount >= 2) {
      const swapBtn = doc.createElement('button');
      swapBtn.type = 'button';
      swapBtn.className = 'cmc-tool-btn';
      swapBtn.dataset.cmcAction = 'swap';
      swapBtn.disabled = state.applying || state.loading;
      swapBtn.textContent = `⇄ ${t('ui.changeModelColors.swap', 'Swap')}`;
      swapBtn.addEventListener('click', () => this.controller.swapFirstTwo());
      tools.appendChild(swapBtn);
    }
    const autoBtn = doc.createElement('button');
    autoBtn.type = 'button';
    autoBtn.className = 'cmc-tool-btn';
    autoBtn.dataset.cmcAction = 'auto-match';
    autoBtn.disabled = state.applying || state.loading || !state.usage || state.usage.entries.length === 0;
    autoBtn.textContent = t('ui.changeModelColors.autoMatch', 'Auto-Match');
    autoBtn.addEventListener('click', () => this.controller.autoMatchCurrentColors());
    tools.appendChild(autoBtn);

    if (state.activeChangeCount > 0) {
      const resetBtn = doc.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'cmc-tool-btn';
      resetBtn.dataset.cmcAction = 'reset';
      resetBtn.disabled = state.applying;
      resetBtn.textContent = t('ui.changeModelColors.reset', 'Reset');
      resetBtn.addEventListener('click', () => this.controller.resetDraft());
      tools.appendChild(resetBtn);
    }

    const vlibBtn = doc.createElement('button');
    vlibBtn.type = 'button';
    vlibBtn.className = 'cmc-tool-btn';
    vlibBtn.dataset.cmcAction = 'create-virtual';
    vlibBtn.disabled = state.applying;
    vlibBtn.textContent = t('ui.changeModelColors.createVirtual', 'New Virtual Mix…');
    vlibBtn.addEventListener('click', () => this.controller.openVirtualFilamentLibrary());
    tools.appendChild(vlibBtn);
    frag.appendChild(tools);

    // Rows
    const list = doc.createElement('div');
    list.className = 'cmc-rows';
    if (!state.usage || state.usage.entries.length === 0) {
      const empty = doc.createElement('div');
      empty.className = 'cmc-empty';
      empty.textContent = t('ui.changeModelColors.noColors', 'No remappable model colors found in this scope.');
      list.appendChild(empty);
    } else {
      const byId = new Map(state.options.map((o) => [o.id, o]));
      for (const entry of state.usage.entries) {
        list.appendChild(this.buildRow(doc, state, entry.filamentId, describeUsageCounts(entry), byId));
      }
    }
    frag.appendChild(list);

    // Pre-apply warnings
    const { warnings } = state;
    if (warnings.mergeConflict) {
      frag.appendChild(
        this.makeBanner(
          doc,
          'warn',
          'merge',
          t(
            'ui.changeModelColors.warningMerge',
            'Two or more colors will merge into the same filament; they can only be separated later with Undo.',
          ),
        ),
      );
    }
    if (warnings.materialMismatch) {
      frag.appendChild(
        this.makeBanner(
          doc,
          'warn',
          'material',
          t(
            'ui.changeModelColors.warningMaterial',
            'Material mismatch: destination uses a different filament material than the source.',
          ),
        ),
      );
    }
    if (warnings.sharedCopyInstanceCount > 0) {
      frag.appendChild(
        this.makeBanner(
          doc,
          'info',
          'shared-copy',
          t('ui.changeModelColors.warningSharedCopy', 'Applies to all {count} instances of the selected model(s).', {
            count: warnings.sharedCopyInstanceCount,
          }),
        ),
      );
    }
    if (warnings.wipeTowerUntouched) {
      frag.appendChild(
        this.makeBanner(
          doc,
          'info',
          'wipe-tower',
          t('ui.changeModelColors.warningWipeTower', 'Wipe tower filament assignment is kept unchanged.'),
        ),
      );
    }
    if (warnings.layerEventUntouchedCount > 0) {
      frag.appendChild(
        this.makeBanner(
          doc,
          'info',
          'layer-events',
          t('ui.changeModelColors.warningLayerEvents', '{count} layer color-change event(s) are kept unchanged.', {
            count: warnings.layerEventUntouchedCount,
          }),
        ),
      );
    }

    // Footer
    const footer = doc.createElement('div');
    footer.className = 'cmc-footer';
    const cancelBtn = doc.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'cmc-btn cmc-btn-secondary';
    cancelBtn.dataset.cmcAction = 'cancel';
    cancelBtn.disabled = state.applying;
    cancelBtn.textContent = t('ui.changeModelColors.cancel', 'Cancel');
    cancelBtn.addEventListener('click', () => this.controller.close());
    footer.appendChild(cancelBtn);

    const applyBtn = doc.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = 'cmc-btn cmc-btn-primary';
    applyBtn.dataset.cmcAction = 'apply';
    applyBtn.disabled = state.applying || state.loading || state.stale || state.activeChangeCount === 0;
    applyBtn.textContent =
      state.activeChangeCount > 0
        ? t('ui.changeModelColors.applyChanges', 'Apply ({count} changes)', { count: state.activeChangeCount })
        : t('ui.changeModelColors.apply', 'Apply');
    applyBtn.addEventListener('click', () => void this.controller.apply());
    footer.appendChild(applyBtn);
    frag.appendChild(footer);

    root.replaceChildren(frag);
  }

  private buildScopeBar(doc: Document, state: ChangeModelColorsState): HTMLElement {
    const bar = doc.createElement('div');
    bar.className = 'cmc-scope-bar';
    bar.setAttribute('role', 'radiogroup');
    const scopes: readonly { id: ChangeModelColorsScopeMode; label: string; disabled?: boolean }[] = [
      {
        id: 'selected',
        label: t('ui.changeModelColors.scopeSelected', 'Selected'),
        disabled: state.pinnedObjectIds.length === 0 && !state.selectionDrifted,
      },
      { id: 'activePlate', label: t('ui.changeModelColors.scopeActivePlate', 'Active Plate') },
      { id: 'project', label: t('ui.changeModelColors.scopeProject', 'Entire Project') },
    ];
    for (const s of scopes) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'cmc-scope-btn';
      btn.dataset.cmcScope = s.id;
      btn.setAttribute('aria-pressed', state.scopeMode === s.id ? 'true' : 'false');
      btn.disabled = Boolean(s.disabled) || state.applying;
      btn.textContent = s.label;
      btn.addEventListener('click', () => void this.controller.setScopeMode(s.id));
      bar.appendChild(btn);
    }
    return bar;
  }

  private buildRow(
    doc: Document,
    state: ChangeModelColorsState,
    sourceId: FilamentId | null,
    countsText: string,
    byId: ReadonlyMap<FilamentId, ChangeModelColorsFilamentOption>,
  ): HTMLElement {
    const sourceKey = sourceId ?? '__unassigned__';
    const sourceOption = sourceId !== null ? byId.get(sourceId) : undefined;
    const stagedDestId = state.draftDestinations.get(sourceId);
    const effectiveDestId = stagedDestId ?? sourceId;
    const destOption = effectiveDestId !== null ? byId.get(effectiveDestId) : undefined;
    const isExpanded = this.expandedSourceKey === sourceKey;

    const card = doc.createElement('div');
    card.className = 'cmc-row';
    card.dataset.cmcRow = sourceKey;
    if (stagedDestId !== undefined) card.dataset.cmcChanged = 'true';

    const top = doc.createElement('div');
    top.className = 'cmc-row-header';

    const srcInfo = doc.createElement('div');
    srcInfo.className = 'cmc-source';
    const srcSwatch = doc.createElement('span');
    srcSwatch.className = 'cmc-swatch';
    srcSwatch.style.background = sourceOption?.color ?? '#b8bec8';
    srcInfo.appendChild(srcSwatch);
    const srcText = doc.createElement('div');
    srcText.className = 'cmc-source-text';
    const srcName = doc.createElement('span');
    srcName.className = 'cmc-name';
    srcName.textContent = sourceOption?.name ?? t('ui.changeModelColors.defaultUnassigned', 'Default (Unassigned)');
    srcText.appendChild(srcName);
    if (countsText) {
      const meta = doc.createElement('span');
      meta.className = 'cmc-meta';
      meta.textContent = countsText;
      srcText.appendChild(meta);
    }
    srcInfo.appendChild(srcText);
    top.appendChild(srcInfo);

    const arrow = doc.createElement('span');
    arrow.className = 'cmc-arrow';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '→';
    top.appendChild(arrow);

    const pickerBtn = doc.createElement('button');
    pickerBtn.type = 'button';
    pickerBtn.className = 'cmc-target-btn';
    pickerBtn.dataset.cmcPickRow = sourceKey;
    pickerBtn.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
    pickerBtn.disabled = state.applying;
    const dstSwatch = doc.createElement('span');
    dstSwatch.className = 'cmc-swatch';
    dstSwatch.style.background = destOption?.color ?? '#b8bec8';
    pickerBtn.appendChild(dstSwatch);
    const dstLabel = doc.createElement('span');
    dstLabel.className = 'cmc-target-label';
    dstLabel.textContent = destOption?.name ?? t('ui.changeModelColors.defaultUnassigned', 'Default (Unassigned)');
    pickerBtn.appendChild(dstLabel);
    pickerBtn.addEventListener('click', () => {
      this.expandedSourceKey = isExpanded ? null : sourceKey;
      this.render();
    });
    top.appendChild(pickerBtn);
    card.appendChild(top);

    if (isExpanded) {
      card.appendChild(this.buildSwatchPicker(doc, state, sourceId, effectiveDestId));
    }
    return card;
  }

  private buildSwatchPicker(
    doc: Document,
    state: ChangeModelColorsState,
    sourceId: FilamentId | null,
    selectedDestId: FilamentId | null,
  ): HTMLElement {
    const box = doc.createElement('div');
    box.className = 'cmc-picker';
    box.dataset.cmcPicker = sourceId ?? '__unassigned__';

    const physical = state.options.filter((o) => o.kind === 'physical');
    const virtual = state.options.filter((o) => o.kind === 'mixed');

    if (physical.length > 0) {
      box.appendChild(
        this.buildSwatchSection(
          doc,
          t('ui.changeModelColors.physicalFilaments', 'Physical Filaments'),
          physical,
          sourceId,
          selectedDestId,
          state.applying,
        ),
      );
    }
    if (virtual.length > 0) {
      box.appendChild(
        this.buildSwatchSection(
          doc,
          t('ui.changeModelColors.virtualFilaments', 'Virtual Filaments'),
          virtual,
          sourceId,
          selectedDestId,
          state.applying,
        ),
      );
    }
    return box;
  }

  private buildSwatchSection(
    doc: Document,
    heading: string,
    items: readonly ChangeModelColorsFilamentOption[],
    sourceId: FilamentId | null,
    selectedDestId: FilamentId | null,
    applying: boolean,
  ): HTMLElement {
    const section = doc.createElement('div');
    section.className = 'cmc-picker-section';
    const label = doc.createElement('div');
    label.className = 'cmc-picker-heading';
    label.textContent = heading;
    section.appendChild(label);

    const grid = doc.createElement('div');
    grid.className = 'cmc-swatch-grid';
    for (const option of items) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'cmc-swatch-option';
      btn.dataset.cmcOptionId = option.id;
      btn.dataset.cmcOptionKind = option.kind;
      btn.setAttribute('aria-pressed', selectedDestId === option.id ? 'true' : 'false');
      btn.disabled = !option.enabled || applying;
      const dot = doc.createElement('span');
      dot.className = 'cmc-swatch';
      dot.style.background = option.color;
      btn.appendChild(dot);
      const name = doc.createElement('span');
      name.className = 'cmc-swatch-name';
      name.textContent =
        option.kind === 'physical' && option.toolId !== undefined
          ? `T${option.toolId + 1} ${option.name}`
          : option.name;
      btn.appendChild(name);
      btn.addEventListener('click', () => {
        this.controller.setDestination(sourceId, option.id);
        this.expandedSourceKey = null;
      });
      grid.appendChild(btn);
    }
    section.appendChild(grid);
    return section;
  }

  private makeBanner(doc: Document, severity: 'info' | 'warn' | 'error', kind: string, text: string): HTMLElement {
    const el = doc.createElement('div');
    el.className = `cmc-banner cmc-banner-${severity}`;
    el.dataset.cmcBanner = kind;
    el.setAttribute('role', severity === 'error' ? 'alert' : 'status');
    el.textContent = text;
    return el;
  }
}
