import { t } from '../../l10n/t';

export interface PrintabilitySettingOverride {
  readonly settingKey: string;
  readonly value: string;
}

export interface PrintabilityRemediationItem {
  readonly kind: string;
  readonly settingKey: string;
  readonly recommendedValue: string;
  readonly title: string;
  readonly reason: string;
  readonly targetObjectId?: string;
  readonly extruderSlot?: number;
  readonly requiresWipeTower: boolean;
  readonly overrides: readonly PrintabilitySettingOverride[];
}

export interface PrintabilitySummaryView {
  readonly plateId: string;
  readonly plateName: string;
  readonly bedContactAreaMm2: number;
  readonly overhangPercent: number;
  readonly maxBridgeSpanMm: number;
  readonly floatingPartCount: number;
  readonly readyToSlice: boolean;
  readonly headline: string;
  readonly remediations: readonly PrintabilityRemediationItem[];
}

export interface OrientationCandidateView {
  readonly rank: number;
  readonly label: string;
  readonly rotation: readonly [number, number, number, number];
  readonly translationMm: readonly [number, number, number];
  readonly supportReductionPercent: number;
  readonly bedContactGainMm2: number;
  readonly heightDeltaMm: number;
  readonly alreadyOptimal: boolean;
}

export interface BestOrientationView {
  readonly instanceId: string;
  readonly hasLayerRangeWarning: boolean;
  readonly warningMessage?: string;
  readonly candidates: readonly OrientationCandidateView[];
}

export interface PrintabilityCardAdapter {
  isHeatmapEnabled(): boolean;
  onToggleHeatmap(): void | Promise<void>;
  onRunAudit(): Promise<PrintabilitySummaryView | { readonly error: string }>;
  onSuggestOrientations(): Promise<BestOrientationView | { readonly error: string }>;
  onApplyOrientation(instanceId: string, candidate: OrientationCandidateView): Promise<void>;
  onApplyRemediation(remediation: PrintabilityRemediationItem): Promise<void>;
}

/**
 * Shared Track 3 DOM card for deterministic Printability Audit, 3D Heat-Map
 * toggle (unified with `view_show_overhang`), multi-candidate Auto-Orient
 * ranking, and object-scoped multi-material support-interface remediation.
 */
export class PrintabilityCard {
  private root?: HTMLElement;
  private statusEl?: HTMLElement;
  private detailsEl?: HTMLElement;
  private heatmapBtn?: HTMLButtonElement;
  private lastSummary?: PrintabilitySummaryView;
  private lastOrientations?: BestOrientationView;

  constructor(
    private readonly container: HTMLElement,
    private readonly adapter: PrintabilityCardAdapter,
  ) {}

  mount(): void {
    if (this.root) return;
    const doc = this.container.ownerDocument;
    const root = doc.createElement('section');
    root.dataset.printabilityCard = 'true';
    root.setAttribute('aria-label', t('ui.printabilityCard.title', 'Printability Audit'));
    root.style.cssText =
      'display:flex;flex-direction:column;gap:8px;padding:10px;border:1px solid var(--oxr-stroke);border-radius:10px;';

    const header = doc.createElement('div');
    header.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px;';
    const title = doc.createElement('h3');
    title.style.cssText = 'margin:0;font-size:13px;';
    title.textContent = t('ui.printabilityCard.title', 'Printability Audit');

    const controls = doc.createElement('div');
    controls.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;';

    const heatmapBtn = doc.createElement('button');
    heatmapBtn.type = 'button';
    heatmapBtn.className = 'action-btn';
    heatmapBtn.dataset.printabilityHeatmap = 'true';
    heatmapBtn.onclick = async () => {
      await this.adapter.onToggleHeatmap();
      this.syncHeatmapLabel();
    };

    const auditBtn = doc.createElement('button');
    auditBtn.type = 'button';
    auditBtn.className = 'action-btn';
    auditBtn.dataset.printabilityRun = 'true';
    auditBtn.textContent = t('ui.printabilityCard.check', 'Check Printability');
    auditBtn.onclick = () => void this.runAudit();

    const orientBtn = doc.createElement('button');
    orientBtn.type = 'button';
    orientBtn.className = 'action-btn';
    orientBtn.dataset.printabilityOrient = 'true';
    orientBtn.textContent = t('ui.printabilityCard.suggestOrient', 'Suggest Best Orientation');
    orientBtn.onclick = () => void this.runOrientations();

    controls.append(heatmapBtn, auditBtn, orientBtn);
    header.append(title, controls);

    const statusEl = doc.createElement('p');
    statusEl.style.cssText = 'margin:0;font-size:12px;color:var(--oxr-text-muted);';
    statusEl.textContent = t(
      'ui.printabilityCard.emptyHint',
      'Run a deterministic geometry audit to check overhangs, bridges, thin walls, and bed adhesion.',
    );

    const detailsEl = doc.createElement('div');
    detailsEl.style.cssText = 'display:flex;flex-direction:column;gap:6px;';

    root.append(header, statusEl, detailsEl);
    this.container.replaceChildren(root);
    this.root = root;
    this.statusEl = statusEl;
    this.detailsEl = detailsEl;
    this.heatmapBtn = heatmapBtn;
    this.syncHeatmapLabel();
  }

  dispose(): void {
    this.root?.remove();
    this.root = undefined;
  }

  private syncHeatmapLabel(): void {
    if (!this.heatmapBtn) return;
    const on = this.adapter.isHeatmapEnabled();
    this.heatmapBtn.textContent = on
      ? t('ui.printabilityCard.heatmapOn', 'Heat-Map On')
      : t('ui.printabilityCard.heatmapOff', 'Heat-Map');
    this.heatmapBtn.setAttribute('aria-pressed', String(on));
  }

  async runAudit(): Promise<void> {
    if (!this.statusEl) return;
    this.statusEl.textContent = t('ui.printabilityCard.checking', 'Checking geometry…');
    const res = await this.adapter.onRunAudit();
    if ('error' in res) {
      this.statusEl.textContent = res.error;
      return;
    }
    this.lastSummary = res;
    this.renderDetails();
  }

  async runOrientations(): Promise<void> {
    if (!this.statusEl) return;
    this.statusEl.textContent = t('ui.printabilityCard.evaluatingOrient', 'Evaluating orientations…');
    const res = await this.adapter.onSuggestOrientations();
    if ('error' in res) {
      this.statusEl.textContent = res.error;
      return;
    }
    this.lastOrientations = res;
    this.renderDetails();
  }

  private renderDetails(): void {
    if (!this.statusEl || !this.detailsEl) return;
    const doc = this.container.ownerDocument;
    const nodes: HTMLElement[] = [];
    if (this.lastSummary) {
      const s = this.lastSummary;
      this.statusEl.textContent = s.headline;
      const metrics = doc.createElement('p');
      metrics.style.cssText = 'margin:0;font-size:11px;color:var(--oxr-text-muted);';
      metrics.textContent = t(
        'ui.printabilityCard.metrics',
        'Bed {bed} mm², Overhangs {overhang}%, Max bridge {bridge} mm, Floating {floating}',
        {
          bed: s.bedContactAreaMm2.toFixed(0),
          overhang: s.overhangPercent.toFixed(1),
          bridge: s.maxBridgeSpanMm.toFixed(1),
          floating: String(s.floatingPartCount),
        },
      );
      nodes.push(metrics);

      if (s.remediations.length > 0) {
        const chips = doc.createElement('div');
        chips.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;';
        for (const rem of s.remediations) {
          const btn = doc.createElement('button');
          btn.type = 'button';
          btn.className = 'action-btn';
          btn.dataset.printabilityRemediation = rem.kind;
          btn.textContent = rem.title;
          btn.title = rem.reason;
          btn.onclick = async () => {
            await this.adapter.onApplyRemediation(rem);
            await this.runAudit();
          };
          chips.append(btn);
        }
        nodes.push(chips);
      }
    }

    if (this.lastOrientations) {
      const o = this.lastOrientations;
      if (o.hasLayerRangeWarning && o.warningMessage) {
        const warn = doc.createElement('p');
        warn.style.cssText = 'margin:0;font-size:11px;color:var(--oxr-color-warn,#f59e0b);';
        warn.textContent = o.warningMessage;
        nodes.push(warn);
      }
      for (const cand of o.candidates) {
        const row = doc.createElement('div');
        row.dataset.orientationCandidate = String(cand.rank);
        row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;';
        const info = doc.createElement('span');
        info.textContent = t(
          'ui.printabilityCard.candidateRow',
          '#{rank} {label} - Support {support}%, Bed {bed} mm², Height {height} mm',
          {
            rank: String(cand.rank),
            label: cand.label,
            support: (-cand.supportReductionPercent).toFixed(0),
            bed: `${cand.bedContactGainMm2 >= 0 ? '+' : ''}${cand.bedContactGainMm2.toFixed(0)}`,
            height: `${cand.heightDeltaMm >= 0 ? '+' : ''}${cand.heightDeltaMm.toFixed(1)}`,
          },
        );
        const apply = doc.createElement('button');
        apply.type = 'button';
        apply.className = 'action-btn';
        apply.textContent = cand.alreadyOptimal
          ? t('ui.printabilityCard.optimal', 'Optimal')
          : t('ui.printabilityCard.applyPose', 'Apply Pose');
        apply.disabled = cand.alreadyOptimal;
        apply.onclick = async () => {
          await this.adapter.onApplyOrientation(o.instanceId, cand);
          this.lastOrientations = undefined;
          await this.runAudit();
        };
        row.append(info, apply);
        nodes.push(row);
      }
    }
    this.detailsEl.replaceChildren(...nodes);
  }
}
