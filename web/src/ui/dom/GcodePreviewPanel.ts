import { describeArtifactSummary, type GcodeArtifactSummary } from '../../slicer/GcodeArtifactSummary';
import type { WaveScanReport } from '../../slicer/waveGcodeScan';
import {
  computeEnergyCostEstimate,
  ENERGY_WATTAGE_PRESETS,
  formatEnergyCostEstimate,
} from '../../slicer/EnergyCostEstimator';
import {
  loadEnergyCostPreferences,
  saveEnergyCostPreferences,
  subscribePreferenceChanges,
  type KeyValueStorage,
} from '../../settings/Preferences';
import type { GcodePreviewMode } from '../../slicer/GcodePreviewModel';
import type {
  GcodePreviewMoveFilterId,
  GcodePreviewViewPatch,
  GcodePreviewWindowState,
} from '../../slicer/GcodePreviewSession';
import { t } from '../../l10n/t';

export interface GcodePreviewPanelLegendEntry {
  readonly id: string;
  readonly label: string;
  readonly code: string;
  readonly accessibleLabel: string;
  readonly color: string;
}

export interface GcodePreviewPanelState {
  readonly active: boolean;
  readonly loading?: boolean;
  readonly window?: GcodePreviewWindowState;
  readonly source?: { readonly kind: 'slice' | 'file'; readonly name: string };
  readonly view?: {
    readonly mode: GcodePreviewMode;
    readonly layerRange: readonly [number, number];
    readonly singleLayer: boolean;
    readonly moveVisibility: Readonly<Record<GcodePreviewMoveFilterId, boolean>>;
  };
  readonly layerBounds?: readonly [number, number];
  readonly modes: readonly { readonly id: GcodePreviewMode; readonly label: string; readonly unit: string | null }[];
  readonly moveFilters: readonly { readonly id: GcodePreviewMoveFilterId; readonly label: string }[];
  readonly legend: readonly GcodePreviewPanelLegendEntry[];
  readonly range?: { readonly min: number; readonly max: number; readonly unit: string; readonly scale: string };
  readonly unsupportedReason?: string;
  readonly limitations: readonly string[];
  readonly layerLabel?: string;
  /** Top Z of the layer being shown; the height an authored event uses. */
  readonly layerTopZMm?: number;
  /** Events the artifact itself contains, in print order. */
  readonly ticks: readonly {
    readonly id: string;
    readonly kind: 'tool-change' | 'color-change' | 'pause' | 'custom';
    readonly label: string;
    readonly layer: number;
    readonly zMm: number;
  }[];
  /** Totals the engine wrote into the artifact, when it wrote any. */
  readonly summary?: GcodeArtifactSummary;
  /** Opt-in Wave Overhangs confirmation scan report, when waves were enabled. */
  readonly waveScan?: WaveScanReport;
}

/** One event kind the operator can author at the layer currently shown. */
export interface GcodePreviewAuthorableEvent {
  readonly type: 'pause' | 'custom';
  readonly label: string;
  readonly supported: boolean;
  readonly reason?: string;
}

export interface GcodePreviewPanelAdapter {
  getState(): GcodePreviewPanelState;
  subscribe?(listener: () => void): () => void;
  onUpdateView(patch: GcodePreviewViewPatch): void | Promise<void>;
  onOpenGcode?(): void | Promise<void>;
  /** Export an animated offscreen growth video of the active preview. */
  onExportGrowthVideo?(): void | Promise<void>;
  /** Event kinds the selected printer profile can perform, or none to hide authoring. */
  getAuthorableEvents?(): readonly GcodePreviewAuthorableEvent[];
  /** Author one event at the exact height the viewer is showing. */
  onAuthorEvent?(type: 'pause' | 'custom', topZMm: number): void | Promise<void>;
  /** Optional storage override for device-local energy cost preferences (used in tests). */
  readonly energyStorage?: KeyValueStorage | null;
  onError?(error: unknown): void;
}

let panelSequence = 0;

/**
 * Accessible G-code preview controls: view mode, layer window, single-layer
 * mode, move-class filters, and a legend whose entries carry a code and text
 * label so nothing is conveyed by colour alone. Every control reports the
 * projection's own metadata, including why a mode is unsupported.
 */
export class GcodePreviewPanel {
  private readonly instanceId = ++panelSequence;
  private root?: HTMLElement;
  private unsubscribe?: () => void;
  private unsubscribePreferences?: () => void;
  private state?: GcodePreviewPanelState;
  private energyEditorOpen = false;
  private dismissedWaveSource?: string;

  constructor(
    private readonly container: HTMLElement,
    private readonly adapter: GcodePreviewPanelAdapter,
  ) {}

  mount(): void {
    if (this.root) return;
    const document = this.container.ownerDocument;
    const root = document.createElement('section');
    root.dataset.gcodePreviewPanel = 'true';
    root.setAttribute('aria-labelledby', `orcaxr-preview-heading-${this.instanceId}`);
    root.style.cssText =
      'display:flex;min-width:0;flex-direction:column;gap:10px;color:var(--oxr-color-text);' +
      'font:13px/1.4 system-ui,sans-serif;';
    this.container.replaceChildren(root);
    this.root = root;
    this.unsubscribe = this.adapter.subscribe?.(() => this.refresh());
    this.unsubscribePreferences = subscribePreferenceChanges(() => this.render());
    this.refresh();
  }

  refresh(): void {
    if (!this.root) return;
    this.state = this.adapter.getState();
    this.render();
  }

  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.unsubscribePreferences?.();
    this.unsubscribePreferences = undefined;
    this.root?.remove();
    this.root = undefined;
  }

  private render(): void {
    const root = this.root;
    const state = this.state;
    if (!root || !state) return;
    const document = root.ownerDocument;
    root.replaceChildren();

    const heading = document.createElement('h3');
    heading.id = `orcaxr-preview-heading-${this.instanceId}`;
    heading.textContent = t('ui.gcodePreviewPanel.gCodePreview', 'G-code preview');
    heading.style.cssText = 'margin:0;font-size:13px;font-weight:600;';
    root.append(heading);

    if (this.adapter.onOpenGcode || (this.adapter.onExportGrowthVideo && state.active)) {
      const actionRow = document.createElement('div');
      actionRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;';
      if (this.adapter.onOpenGcode) {
        const open = document.createElement('button');
        open.type = 'button';
        open.dataset.previewOpenGcode = 'true';
        open.textContent = t('ui.gcodePreviewPanel.openGCodeFile', 'Open G-code file…');
        open.style.cssText = controlStyle(false);
        open.onclick = () => void this.run(() => this.adapter.onOpenGcode?.());
        actionRow.append(open);
      }
      if (this.adapter.onExportGrowthVideo && state.active) {
        const exportBtn = document.createElement('button');
        exportBtn.type = 'button';
        exportBtn.dataset.previewExportGrowthVideo = 'true';
        exportBtn.textContent = t('ui.gcodePreviewPanel.exportGrowthVideo', 'Export Growth Video');
        exportBtn.style.cssText = controlStyle(false);
        exportBtn.onclick = () => void this.run(() => this.adapter.onExportGrowthVideo?.());
        actionRow.append(exportBtn);
      }
      root.append(actionRow);
    }

    const status = document.createElement('p');
    status.dataset.previewStatus = 'true';
    status.style.cssText = 'margin:0;opacity:0.75;';
    root.setAttribute('aria-busy', String(state.loading === true));
    status.textContent = state.loading
      ? t('ui.preview.loading', 'Reading G-code preview…')
      : state.active
        ? `Showing ${state.source?.name ?? 'sliced G-code'}${state.layerLabel ? ` — ${state.layerLabel}` : ''}`
        : state.source && state.unsupportedReason
          ? `Preview unavailable for ${state.source.name}. Adjust the controls below or open another G-code file.`
          : (state.unsupportedReason ?? 'Slice the plate or open a G-code file to inspect toolpaths.');
    root.append(status);
    // A failed renderer keeps the bounded session so the operator can narrow
    // layers/move classes or choose another mode. Explicitly closing preview
    // removes the session and therefore still hides these controls.
    if (!state.view || !state.layerBounds) return;

    const sourceKey = `${state.source?.kind ?? ''}:${state.source?.name ?? ''}`;
    if (state.waveScan?.active && this.dismissedWaveSource !== sourceKey) {
      root.append(this.renderWaveBanner(state.waveScan, sourceKey));
    }

    root.append(this.renderModes(state));
    root.append(this.renderLayerControls(state));
    root.append(this.renderMoveFilters(state));

    if (state.unsupportedReason) {
      const unsupported = document.createElement('p');
      unsupported.dataset.previewUnsupported = 'true';
      unsupported.setAttribute('role', 'status');
      unsupported.style.cssText = 'margin:0;color:var(--oxr-warn);';
      unsupported.textContent = state.unsupportedReason;
      root.append(unsupported);
    }
    if (state.summary) root.append(this.renderSummary(state.summary));
    const authoring = this.renderEventAuthoring(state);
    if (authoring) root.append(authoring);
    if (state.ticks.length > 0) root.append(this.renderTicks(state));
    if (state.legend.length > 0) root.append(this.renderLegend(state));
    if (state.range) {
      const range = document.createElement('p');
      range.dataset.previewRange = 'true';
      range.style.cssText = 'margin:0;opacity:0.8;';
      range.textContent = `${format(state.range.min)}–${format(state.range.max)} ${state.range.unit} (${state.range.scale})`;
      root.append(range);
    }
    for (const limitation of state.limitations) {
      const note = document.createElement('p');
      note.dataset.previewLimitation = 'true';
      note.style.cssText = 'margin:0;opacity:0.8;';
      note.textContent = limitation;
      root.append(note);
    }
  }

  private renderWaveBanner(report: WaveScanReport, sourceKey: string): HTMLElement {
    const document = this.container.ownerDocument;
    const banner = document.createElement('div');
    banner.dataset.waveConfirmationBanner = 'true';
    banner.setAttribute('role', 'status');
    const isWarn = !report.debugMarkersDisabled && report.waveBlockCount === 0;
    banner.style.cssText =
      'display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-radius:6px;' +
      `border:1px solid ${isWarn ? 'var(--oxr-color-warn)' : 'var(--oxr-color-stroke)'};` +
      'background:var(--oxr-color-bg-sunken);font-size:12px;';

    const topRow = document.createElement('div');
    topRow.style.cssText = 'display:flex;align-items:flex-start;justify-content:space-between;gap:8px;';
    const msg = document.createElement('span');
    if (report.debugMarkersDisabled) {
      msg.textContent = t(
        'ui.preview.waveBanner.markersDisabled',
        'Wave overhangs were enabled, but Debug g-code is off so wave paths cannot be verified in preview.',
      );
    } else if (report.waveBlockCount === 0) {
      msg.textContent = t(
        'ui.preview.waveBanner.zeroWaves',
        '0 wave paths generated. Common causes: Use wave overhangs instead of bridges is off on a flat span, Min length filtered them out, or the overhang angle is shallow.',
      );
    } else {
      const zRange =
        report.minWaveZMm !== null && report.maxWaveZMm !== null
          ? Math.abs(report.minWaveZMm - report.maxWaveZMm) < 0.005
            ? `Z ${report.minWaveZMm.toFixed(2)} mm`
            : `Z ${report.minWaveZMm.toFixed(2)}–${report.maxWaveZMm.toFixed(2)} mm`
          : `L${report.firstWaveLayer ?? 1}–${report.lastWaveLayer ?? 1}`;
      msg.textContent = t('ui.preview.waveBanner.detected', '{blocks} wave paths across {layers} layers ({zRange})', {
        blocks: report.waveBlockCount,
        layers: report.waveLayerCount,
        zRange,
      });
    }
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.textContent = '×';
    dismiss.setAttribute('aria-label', t('ui.preview.waveBanner.dismiss', 'Dismiss'));
    dismiss.style.cssText =
      'border:0;background:transparent;color:inherit;cursor:pointer;padding:0 4px;font-size:14px;';
    dismiss.addEventListener('click', () => {
      this.dismissedWaveSource = sourceKey;
      this.render();
    });
    topRow.append(msg, dismiss);
    banner.append(topRow);

    if (!report.debugMarkersDisabled && report.waveBlockCount > 0) {
      const actions = document.createElement('div');
      actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;';
      if (report.firstWaveLayer !== null) {
        const jumpBtn = document.createElement('button');
        jumpBtn.type = 'button';
        jumpBtn.dataset.waveJumpLayer = String(report.firstWaveLayer);
        jumpBtn.textContent = t('ui.preview.waveBanner.jumpLayer', 'Jump to first wave layer');
        jumpBtn.style.cssText = 'padding:4px 8px;border-radius:4px;cursor:pointer;';
        jumpBtn.addEventListener('click', () => {
          const targetLayer = report.firstWaveLayer!;
          void this.run(() => this.adapter.onUpdateView({ layerRange: [targetLayer, targetLayer], singleLayer: true }));
        });
        actions.append(jumpBtn);
      }
      const speedBtn = document.createElement('button');
      speedBtn.type = 'button';
      speedBtn.dataset.waveSpeedMode = 'true';
      speedBtn.textContent = t('ui.preview.waveBanner.speedMode', 'View in Speed mode');
      speedBtn.style.cssText = 'padding:4px 8px;border-radius:4px;cursor:pointer;';
      speedBtn.addEventListener('click', () => {
        void this.run(() => this.adapter.onUpdateView({ mode: 'Feedrate' }));
      });
      actions.append(speedBtn);
      banner.append(actions);
    }
    return banner;
  }

  private renderModes(state: GcodePreviewPanelState): HTMLElement {
    const document = this.container.ownerDocument;
    const wrapper = document.createElement('label');
    wrapper.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;';
    wrapper.htmlFor = `orcaxr-preview-mode-${this.instanceId}`;
    const text = document.createElement('span');
    text.textContent = 'View';
    const select = document.createElement('select');
    select.id = wrapper.htmlFor;
    select.dataset.previewMode = 'true';
    select.style.cssText = 'min-height:36px;flex:1 1 auto;border-radius:6px;padding:4px 6px;';
    for (const mode of state.modes) {
      const option = document.createElement('option');
      option.value = mode.id;
      option.textContent = mode.unit ? `${mode.label} (${mode.unit})` : mode.label;
      option.selected = state.view?.mode === mode.id;
      select.append(option);
    }
    select.onchange = () => void this.run(() => this.adapter.onUpdateView({ mode: select.value as GcodePreviewMode }));
    wrapper.append(text, select);
    return wrapper;
  }

  private renderLayerControls(state: GcodePreviewPanelState): HTMLElement {
    const document = this.container.ownerDocument;
    const group = document.createElement('div');
    group.dataset.previewLayers = 'true';
    group.style.cssText = 'display:flex;flex-direction:column;gap:6px;';
    const [minLayer, maxLayer] = state.layerBounds as readonly [number, number];
    const [low, high] = state.view?.layerRange ?? [minLayer, maxLayer];

    group.append(
      this.renderSlider('Top layer', 'preview-layer-high', high, minLayer, maxLayer, (value) =>
        this.adapter.onUpdateView({ layerRange: [Math.min(low, value), value] }),
      ),
    );
    group.append(
      this.renderSlider('Bottom layer', 'preview-layer-low', low, minLayer, maxLayer, (value) =>
        this.adapter.onUpdateView({ layerRange: [value, Math.max(high, value)] }),
      ),
    );

    const single = document.createElement('label');
    single.style.cssText = 'display:flex;align-items:center;gap:8px;';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.dataset.previewSingleLayer = 'true';
    checkbox.checked = state.view?.singleLayer ?? false;
    checkbox.style.cssText = 'width:18px;height:18px;';
    checkbox.onchange = () => void this.run(() => this.adapter.onUpdateView({ singleLayer: checkbox.checked }));
    const label = document.createElement('span');
    label.textContent = t('ui.gcodePreviewPanel.singleLayer', 'Single layer');
    single.append(checkbox, label);
    group.append(single);
    if (state.window) {
      const window = state.window;
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;';
      for (const direction of [-1, 1] as const) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.previewWindowStep = String(direction);
        button.textContent =
          direction === -1 ? t('ui.preview.previousMoves', 'Previous moves') : t('ui.preview.nextMoves', 'Next moves');
        button.disabled = !!state.loading || !(direction === -1 ? window.hasPrevious : window.hasNext);
        button.style.cssText = controlStyle(false);
        button.onclick = () => void this.run(() => this.adapter.onUpdateView({ windowStep: direction }));
        row.append(button);
      }
      group.append(row);
    }
    return group;
  }

  private renderMoveFilters(state: GcodePreviewPanelState): HTMLElement {
    const document = this.container.ownerDocument;
    const group = document.createElement('fieldset');
    group.dataset.previewMoveFilters = 'true';
    group.style.cssText = 'border:0;margin:0;padding:0;display:flex;flex-direction:column;gap:6px;';
    const legend = document.createElement('legend');
    legend.textContent = 'Moves';
    legend.style.cssText = 'padding:0;font-size:12px;opacity:0.8;';
    group.append(legend);
    const list = document.createElement('div');
    list.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;';
    for (const filter of state.moveFilters) {
      const wrapper = document.createElement('label');
      wrapper.style.cssText = 'display:flex;align-items:center;gap:6px;min-height:32px;';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.dataset.previewMoveFilter = filter.id;
      checkbox.checked = state.view?.moveVisibility[filter.id] ?? false;
      checkbox.style.cssText = 'width:18px;height:18px;';
      checkbox.onchange = () =>
        void this.run(() => this.adapter.onUpdateView({ moveVisibility: { [filter.id]: checkbox.checked } }));
      const label = document.createElement('span');
      label.textContent = filter.label;
      wrapper.append(checkbox, label);
      list.append(wrapper);
    }
    group.append(list);
    return group;
  }

  /**
   * The engine's own totals for this artifact. Every figure is read from the
   * file rather than recomputed, and a figure the artifact never stated is
   * simply absent — a missing weight is not zero grams.
   */
  private renderSummary(summary: GcodeArtifactSummary): HTMLElement {
    const document = this.container.ownerDocument;
    const group = document.createElement('div');
    group.dataset.previewSummary = 'true';
    group.style.cssText = 'display:flex;flex-direction:column;gap:4px;';

    const description = describeArtifactSummary(summary);
    const totals = document.createElement('p');
    totals.dataset.previewSummaryTotals = 'true';
    totals.style.cssText = 'margin:0;';
    totals.textContent = description.totals;
    group.append(totals);

    if (description.tools.length > 0) {
      const list = document.createElement('ul');
      list.style.cssText = 'list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px;';
      for (const tool of description.tools) {
        const item = document.createElement('li');
        item.dataset.previewSummaryTool = String(tool.toolIndex);
        item.style.cssText = 'display:flex;align-items:center;gap:6px;';
        if (tool.colorHex) {
          const swatch = document.createElement('span');
          swatch.setAttribute('aria-hidden', 'true');
          swatch.style.cssText =
            `width:10px;height:10px;border-radius:2px;background:${tool.colorHex};` +
            'border:1px solid var(--oxr-stroke-strong);flex:none;';
          item.append(swatch);
        }
        const text = document.createElement('span');
        // The swatch is decorative; the tool number and material carry the
        // identity so nothing here depends on colour alone.
        text.textContent = tool.text;
        item.append(text);
        list.append(item);
      }
      group.append(list);
    }

    if (summary.totalCost !== undefined && Number.isFinite(summary.totalCost)) {
      const filamentCost = document.createElement('p');
      filamentCost.dataset.previewSummaryFilamentCost = 'true';
      filamentCost.style.cssText = 'margin:0;opacity:0.85;';
      filamentCost.textContent = t('ui.gcodePreviewPanel.filamentCost', 'Filament cost: {cost}', {
        cost: summary.totalCost.toFixed(2),
      });
      group.append(filamentCost);
    }

    const prefs = loadEnergyCostPreferences(this.adapter.energyStorage);
    const estimate = computeEnergyCostEstimate(summary.estimatedSeconds, prefs);
    const formattedEnergy = formatEnergyCostEstimate(estimate);

    const energyRow = document.createElement('div');
    energyRow.dataset.previewSummaryEnergy = 'true';
    energyRow.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px;';

    const energyText = document.createElement('span');
    energyText.dataset.previewSummaryEnergyText = 'true';
    energyText.style.cssText = 'opacity:0.85;';
    energyText.textContent =
      formattedEnergy ??
      t('ui.gcodePreviewPanel.energyUnavailable', 'Est. electricity: unavailable (configure wattage/rate)');

    const editButton = document.createElement('button');
    editButton.type = 'button';
    editButton.dataset.previewEnergyEdit = 'true';
    editButton.style.cssText = controlStyle(this.energyEditorOpen);
    editButton.textContent = t('ui.gcodePreviewPanel.energyRate', 'Energy rate…');
    editButton.setAttribute('aria-expanded', String(this.energyEditorOpen));
    editButton.onclick = () => {
      this.energyEditorOpen = !this.energyEditorOpen;
      this.render();
    };

    energyRow.append(energyText, editButton);
    group.append(energyRow);

    if (this.energyEditorOpen) {
      group.append(this.renderEnergyEditor(prefs));
    }

    return group;
  }

  private renderEnergyEditor(prefs: ReturnType<typeof loadEnergyCostPreferences>): HTMLElement {
    const document = this.container.ownerDocument;
    const form = document.createElement('div');
    form.dataset.previewEnergyEditor = 'true';
    form.style.cssText =
      'display:flex;flex-direction:column;gap:6px;padding:8px;border-radius:8px;' +
      'border:1px solid var(--oxr-stroke);background:var(--oxr-surface);';

    const presetsRow = document.createElement('div');
    presetsRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;';
    const wattsInput = document.createElement('input');
    wattsInput.type = 'number';
    wattsInput.min = '1';
    wattsInput.step = 'any';
    wattsInput.dataset.previewEnergyWatts = 'true';
    wattsInput.value = prefs.averageWatts === null ? '' : String(prefs.averageWatts);
    wattsInput.placeholder = '180';
    wattsInput.style.cssText = `${controlStyle(false)}width:84px;`;

    for (const preset of ENERGY_WATTAGE_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.previewEnergyPreset = preset.id;
      btn.style.cssText = controlStyle(false);
      btn.textContent = t('ui.gcodePreviewPanel.wattagePresetButton', '{label} ({watts} W)', {
        label: preset.label,
        watts: String(preset.averageWatts),
      });
      btn.onclick = () => {
        wattsInput.value = String(preset.averageWatts);
      };
      presetsRow.append(btn);
    }
    form.append(presetsRow);

    const wattsRow = document.createElement('label');
    wattsRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;';
    const wattsLabel = document.createElement('span');
    wattsLabel.textContent = t('ui.gcodePreviewPanel.averageWatts', 'Assumed watts (W)');
    wattsRow.append(wattsLabel, wattsInput);

    const rateInput = document.createElement('input');
    rateInput.type = 'number';
    rateInput.min = '0.0001';
    rateInput.step = 'any';
    rateInput.dataset.previewEnergyRate = 'true';
    rateInput.value = prefs.costPerKwh === null ? '' : String(prefs.costPerKwh);
    rateInput.placeholder = '0.18';
    rateInput.style.cssText = `${controlStyle(false)}width:84px;`;

    const rateRow = document.createElement('label');
    rateRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;';
    const rateLabel = document.createElement('span');
    rateLabel.textContent = t('ui.gcodePreviewPanel.ratePerKwh', 'Rate per kWh');
    rateRow.append(rateLabel, rateInput);

    const currencyInput = document.createElement('input');
    currencyInput.type = 'text';
    currencyInput.maxLength = 8;
    currencyInput.dataset.previewEnergyCurrency = 'true';
    currencyInput.value = prefs.currencyCode ?? '';
    currencyInput.placeholder = 'USD';
    currencyInput.style.cssText = `${controlStyle(false)}width:84px;`;

    const currencyRow = document.createElement('label');
    currencyRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;';
    const currencyLabel = document.createElement('span');
    currencyLabel.textContent = t('ui.gcodePreviewPanel.currency', 'Currency');
    currencyRow.append(currencyLabel, currencyInput);

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:6px;justify-content:flex-end;';

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.dataset.previewEnergyClear = 'true';
    clearBtn.style.cssText = controlStyle(false);
    clearBtn.textContent = t('ui.gcodePreviewPanel.clearEnergy', 'Clear rate');
    clearBtn.onclick = () => {
      saveEnergyCostPreferences(
        { averageWatts: null, costPerKwh: null, currencyCode: null },
        this.adapter.energyStorage,
      );
      this.energyEditorOpen = false;
      this.render();
    };

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.dataset.previewEnergySave = 'true';
    saveBtn.style.cssText = controlStyle(true);
    saveBtn.textContent = t('ui.gcodePreviewPanel.saveEnergy', 'Save rate');
    saveBtn.onclick = () => {
      const parsedWatts = wattsInput.value.trim() === '' ? null : Number(wattsInput.value);
      const parsedRate = rateInput.value.trim() === '' ? null : Number(rateInput.value);
      const parsedCurrency = currencyInput.value.trim() === '' ? null : currencyInput.value.trim();
      saveEnergyCostPreferences(
        {
          averageWatts: parsedWatts,
          costPerKwh: parsedRate,
          currencyCode: parsedCurrency,
        },
        this.adapter.energyStorage,
      );
      this.energyEditorOpen = false;
      this.render();
    };

    actions.append(clearBtn, saveBtn);
    form.append(wattsRow, rateRow, currencyRow, actions);
    return form;
  }

  /**
   * Author an event at the height on screen. Picking a layer by looking at it
   * is the reason this lives here rather than only in the inspector's numeric
   * field — the artifact supplies the exact top Z, so the operator never has to
   * translate a layer number into millimetres.
   */
  private renderEventAuthoring(state: GcodePreviewPanelState): HTMLElement | null {
    const authorable = this.adapter.getAuthorableEvents?.() ?? [];
    const topZMm = state.layerTopZMm;
    if (authorable.length === 0 || !this.adapter.onAuthorEvent || topZMm === undefined) return null;
    if (state.source?.kind !== 'slice') return null;
    const document = this.container.ownerDocument;
    const group = document.createElement('div');
    group.dataset.previewAuthorEvents = 'true';
    group.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;';
    const label = document.createElement('span');
    label.style.cssText = 'opacity:0.75;';
    label.textContent = `At ${topZMm.toFixed(2)} mm:`;
    group.append(label);
    for (const entry of authorable) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.previewAuthorEvent = entry.type;
      button.textContent = `Add ${entry.label} here`;
      button.disabled = !entry.supported;
      button.title = entry.supported ? `Add a ${entry.label} at ${topZMm.toFixed(2)} mm` : (entry.reason ?? '');
      button.style.cssText = controlStyle(false);
      if (!entry.supported) button.style.opacity = '0.55';
      button.onclick = () => void this.run(() => this.adapter.onAuthorEvent?.(entry.type, topZMm));
      group.append(button);
    }
    return group;
  }

  /** Events the artifact already contains, located by layer and height. */
  private renderTicks(state: GcodePreviewPanelState): HTMLElement {
    const document = this.container.ownerDocument;
    const group = document.createElement('div');
    group.dataset.previewTicks = 'true';
    group.style.cssText = 'display:flex;flex-direction:column;gap:3px;';
    const heading = document.createElement('p');
    heading.style.cssText = 'margin:0;opacity:0.75;';
    heading.textContent = `${state.ticks.length} event${state.ticks.length === 1 ? '' : 's'} in this G-code`;
    group.append(heading);
    const list = document.createElement('ul');
    list.style.cssText = 'list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px;';
    for (const tick of state.ticks) {
      const item = document.createElement('li');
      item.dataset.previewTick = tick.kind;
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.previewTickGoto = String(tick.layer);
      button.textContent = `${tick.label} — layer ${tick.layer} (${tick.zMm.toFixed(2)} mm)`;
      button.style.cssText = `${controlStyle(false)};width:100%;text-align: start;`;
      button.onclick = () =>
        void this.run(() => this.adapter.onUpdateView({ layerRange: [tick.layer, tick.layer], singleLayer: true }));
      item.append(button);
      list.append(item);
    }
    group.append(list);
    return group;
  }

  private renderLegend(state: GcodePreviewPanelState): HTMLElement {
    const document = this.container.ownerDocument;
    const list = document.createElement('ul');
    list.dataset.previewLegend = 'true';
    list.setAttribute('aria-label', t('ui.gcodePreviewPanel.previewLegend', 'Preview legend'));
    list.style.cssText = 'list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px;';
    for (const entry of state.legend) {
      const item = document.createElement('li');
      item.dataset.previewLegendEntry = entry.id;
      item.style.cssText = 'display:flex;align-items:center;gap:8px;';
      const swatch = document.createElement('span');
      swatch.setAttribute('aria-hidden', 'true');
      swatch.style.cssText = `width:14px;height:14px;border-radius:3px;flex:none;background:${entry.color};`;
      const text = document.createElement('span');
      text.textContent = `${entry.code} · ${entry.label}`;
      item.title = entry.accessibleLabel;
      item.append(swatch, text);
      list.append(item);
    }
    return list;
  }

  private renderSlider(
    label: string,
    id: string,
    value: number,
    min: number,
    max: number,
    apply: (value: number) => void | Promise<void>,
  ): HTMLElement {
    const document = this.container.ownerDocument;
    const wrapper = document.createElement('label');
    wrapper.style.cssText = 'display:flex;align-items:center;gap:8px;';
    wrapper.htmlFor = `orcaxr-${id}-${this.instanceId}`;
    const text = document.createElement('span');
    text.textContent = label;
    text.style.cssText = 'min-width:92px;';
    const input = document.createElement('input');
    input.id = wrapper.htmlFor;
    input.dataset.previewSlider = id;
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = '1';
    input.value = String(value);
    input.setAttribute('aria-valuetext', `Layer ${value} of ${max}`);
    input.style.cssText = 'flex:1 1 auto;min-height:32px;';
    input.onchange = () => {
      const parsed = Number(input.value);
      if (!Number.isFinite(parsed)) {
        input.value = String(value);
        return;
      }
      void this.run(() => apply(parsed));
    };
    const readout = document.createElement('span');
    readout.textContent = String(value);
    readout.style.cssText = 'min-width:32px;text-align: end;';
    wrapper.append(text, input, readout);
    return wrapper;
  }

  private async run(action: () => void | Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error) {
      this.adapter.onError?.(error);
    } finally {
      this.refresh();
    }
  }
}

function controlStyle(selected: boolean): string {
  return (
    'min-height:44px;padding:8px 12px;border-radius:8px;cursor:pointer;color:inherit;' +
    `border:2px solid ${selected ? 'var(--oxr-color-accent)' : 'var(--oxr-stroke)'};` +
    `background:${selected ? 'var(--oxr-surface-hover)' : 'var(--oxr-surface)'};`
  );
}

function format(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(2);
}
