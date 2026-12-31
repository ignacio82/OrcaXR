/**
 * Live machine controls and 4-head telemetry strip for Moonraker/Klipper printers
 * (including Snapmaker U1 multi-head toolchangers).
 *
 * All sliders commit on release (`change` event) so dragging never floods the
 * printer with intermediate setpoints. While a command is in flight, a `Pending`
 * status pill reflects the outstanding request until the session settles.
 */

import type { PrinterCapabilities, PrintJobSnapshot } from '../../printer/PrintJobStatus';
import type { LiveMachineControlCommand } from '../../printer/PrinterSessionController';
import type { LivePlanQueryResult } from '../../printer/LivePrintPlanController';
import { t } from '../../l10n/t';

export interface LiveControlPanelPort {
  getSnapshot(): PrintJobSnapshot | null;
  getCapabilities(): PrinterCapabilities | null;
  getLivePlanTelemetry?(): LivePlanQueryResult | null;
  subscribe(listener: () => void): () => void;
  submitControl(command: LiveMachineControlCommand): Promise<void>;
  /** Prompt/dialog entry point when invoked externally via action registry. */
  onPauseAfterLayerDialogReady?(openDialog: () => void): void;
}

interface SliderControl {
  readonly input: HTMLInputElement;
  readonly valueLabel: HTMLElement;
  readonly pendingBadge: HTMLElement;
  dragging: boolean;
  pending: boolean;
}

export class LiveControlPanel {
  private root?: HTMLElement;
  private headsStrip?: HTMLElement;
  private headsDetails?: HTMLDetailsElement;
  private headsDetailBody?: HTMLElement;
  private firmwareHint?: HTMLElement;
  private speedSlider?: SliderControl;
  private fanSlider?: SliderControl;
  private bedSlider?: SliderControl;
  private headSliders = new Map<number, SliderControl>();
  private lightRow?: HTMLElement;
  private lightInput?: HTMLInputElement;
  private lightPending?: HTMLElement;
  private pauseRow?: HTMLElement;
  private pauseStatus?: HTMLElement;
  private pauseArmBtn?: HTMLButtonElement;
  private pauseClearBtn?: HTMLButtonElement;
  private pauseDialog?: HTMLDialogElement;
  private pauseLayerInput?: HTMLInputElement;
  private planTelemetryBox?: HTMLElement;
  private unsubscribe?: () => void;
  private disposed = false;
  private selectedHeadIndex = 0;

  constructor(
    private readonly container: HTMLElement,
    private readonly port: LiveControlPanelPort,
  ) {}

  mount(): void {
    if (this.root || this.disposed) return;
    const doc = this.container.ownerDocument;
    const root = doc.createElement('section');
    root.dataset.liveControlPanel = 'true';
    root.setAttribute('aria-label', t('ui.liveControlPanel.title', 'Live machine controls'));
    root.style.cssText = 'display:flex;flex-direction:column;gap:10px;margin-top:10px;';

    // U1 firmware upgrade hint (< 2.2.0)
    const firmwareHint = doc.createElement('p');
    firmwareHint.dataset.liveControlFirmwareHint = 'true';
    firmwareHint.hidden = true;
    firmwareHint.style.cssText =
      'margin:0;padding:8px 10px;border-radius:var(--radius-sm,6px);font-size:11px;' +
      'background:var(--oxr-surface);color:var(--oxr-warn);border:1px solid var(--oxr-stroke);';
    firmwareHint.textContent = t(
      'ui.liveControlPanel.u1FirmwareTooOld',
      'Snapmaker U1 firmware below 2.2.0 detected. Update firmware to unlock live control RPCs and native multi-head start options.',
    );

    // Compact 4-head strip
    const headsStrip = doc.createElement('div');
    headsStrip.dataset.liveControlHeadsStrip = 'true';
    headsStrip.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fit,minmax(72px,1fr));gap:6px;';

    // Expanded heads detail
    const headsDetails = doc.createElement('details');
    headsDetails.dataset.liveControlHeadsDetails = 'true';
    headsDetails.style.cssText = 'margin:0;';
    const headsSummary = doc.createElement('summary');
    headsSummary.className = 'insp-kicker';
    headsSummary.style.cssText = 'cursor:pointer;font-size:11px;';
    headsSummary.textContent = t('ui.liveControlPanel.headsDetail', 'Heads and temperatures');
    const headsDetailBody = doc.createElement('div');
    headsDetailBody.dataset.liveControlHeadsBody = 'true';
    headsDetailBody.style.cssText = 'display:flex;flex-direction:column;gap:8px;margin-top:6px;';
    headsDetails.append(headsSummary, headsDetailBody);

    // Sliders (commit-on-release)
    const slidersBox = doc.createElement('div');
    slidersBox.dataset.liveControlSliders = 'true';
    slidersBox.style.cssText = 'display:flex;flex-direction:column;gap:8px;';

    const speedSlider = this.createSliderRow(
      doc,
      'speed',
      t('ui.liveControlPanel.speedLabel', 'Print speed'),
      10,
      300,
      5,
      100,
      (v) => `${Math.round(v)}%`,
      (v) => this.dispatchControl({ kind: 'setSpeedPercent', percent: Math.round(v) }, speedSlider.control),
    );
    const fanSlider = this.createSliderRow(
      doc,
      'fan',
      t('ui.liveControlPanel.fanLabel', 'Part fan'),
      0,
      100,
      5,
      0,
      (v) => `${Math.round(v)}%`,
      (v) => this.dispatchControl({ kind: 'setFanPercent', percent: Math.round(v) }, fanSlider.control),
    );
    const bedSlider = this.createSliderRow(
      doc,
      'bed',
      t('ui.liveControlPanel.bedTempLabel', 'Bed target'),
      0,
      100,
      1,
      0,
      (v) => (v <= 0 ? t('ui.liveControlPanel.tempOff', 'Off') : `${Math.round(v)} °C`),
      (v) =>
        this.dispatchControl({ kind: 'setBedTemp', targetC: v > 0 && v < 30 ? 30 : Math.round(v) }, bedSlider.control),
    );
    slidersBox.append(speedSlider.row, fanSlider.row, bedSlider.row);

    // Chamber LED toggle
    const lightRow = doc.createElement('div');
    lightRow.dataset.liveControlLightRow = 'true';
    lightRow.hidden = true;
    lightRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;';
    const lightLabel = doc.createElement('label');
    lightLabel.style.cssText = 'display:flex;align-items:center;gap:8px;cursor:pointer;flex:1;';
    const lightInput = doc.createElement('input');
    lightInput.type = 'checkbox';
    lightInput.setAttribute('switch', '');
    lightInput.dataset.liveControlLightToggle = 'true';
    lightInput.style.cssText = 'accent-color:var(--oxr-accent);margin:0;cursor:pointer;';
    const lightText = doc.createElement('span');
    lightText.textContent = t('ui.liveControlPanel.chamberLight', 'Chamber light');
    const lightPending = doc.createElement('span');
    lightPending.dataset.liveControlPending = 'light';
    lightPending.hidden = true;
    lightPending.style.cssText = 'font-size:10px;color:var(--oxr-warn);';
    lightPending.textContent = t('ui.liveControlPanel.pending', 'Pending');
    lightInput.addEventListener('change', () => {
      lightPending.hidden = false;
      void this.port
        .submitControl({ kind: 'setCavityLight', on: lightInput.checked })
        .catch(() => {})
        .finally(() => {
          lightPending.hidden = true;
        });
    });
    lightLabel.append(lightInput, lightText);
    lightRow.append(lightLabel, lightPending);

    // Pause after layer row
    const pauseRow = doc.createElement('div');
    pauseRow.dataset.liveControlPauseRow = 'true';
    pauseRow.hidden = true;
    pauseRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;';
    const pauseStatus = doc.createElement('span');
    pauseStatus.dataset.liveControlPauseStatus = 'true';
    pauseStatus.style.cssText = 'font-size:12px;color:var(--oxr-text-muted);flex:1;min-width:120px;';
    const pauseArmBtn = doc.createElement('button');
    pauseArmBtn.type = 'button';
    pauseArmBtn.className = 'action-btn';
    pauseArmBtn.dataset.liveControlPauseArm = 'true';
    pauseArmBtn.style.cssText = 'margin:0;padding:4px 8px;font-size:11px;';
    pauseArmBtn.textContent = t('ui.liveControlPanel.pauseAfterLayer', 'Pause after layer');
    pauseArmBtn.addEventListener('click', () => this.openPauseAfterLayerDialog());
    const pauseClearBtn = doc.createElement('button');
    pauseClearBtn.type = 'button';
    pauseClearBtn.className = 'action-btn';
    pauseClearBtn.dataset.liveControlPauseClear = 'true';
    pauseClearBtn.hidden = true;
    pauseClearBtn.style.cssText = 'margin:0;padding:4px 8px;font-size:11px;';
    pauseClearBtn.textContent = t('ui.liveControlPanel.clearPause', 'Clear');
    pauseClearBtn.addEventListener('click', () => {
      void this.port.submitControl({ kind: 'setPauseAfterLayer', layer: null }).catch(() => {});
    });
    pauseRow.append(pauseStatus, pauseArmBtn, pauseClearBtn);

    // Native modal <dialog> for Pause After Layer entry
    const pauseDialog = doc.createElement('dialog');
    pauseDialog.dataset.liveControlPauseDialog = 'true';
    pauseDialog.setAttribute('aria-labelledby', 'live-control-pause-dialog-title');
    pauseDialog.style.cssText =
      'border:1px solid var(--oxr-stroke);border-radius:var(--radius-lg,12px);padding:16px;' +
      'background:var(--oxr-bg-card,#111820);color:var(--oxr-text,#f5f7fa);max-width:340px;width:90vw;' +
      'overscroll-behavior:contain;';
    const dialogTitle = doc.createElement('h1');
    dialogTitle.id = 'live-control-pause-dialog-title';
    dialogTitle.style.cssText = 'margin:0 0 8px 0;font-size:15px;font-weight:650;';
    dialogTitle.textContent = t('ui.liveControlPanel.pauseDialogTitle', 'Pause after layer');
    const dialogDesc = doc.createElement('p');
    dialogDesc.style.cssText = 'margin:0 0 10px 0;font-size:12px;color:var(--oxr-text-muted);';
    dialogDesc.textContent = t(
      'ui.liveControlPanel.pauseDialogDesc',
      'Enter the layer number to complete before pausing the active print.',
    );
    const dialogForm = doc.createElement('form');
    dialogForm.method = 'dialog';
    dialogForm.style.cssText = 'display:flex;flex-direction:column;gap:10px;';
    const layerLabel = doc.createElement('label');
    layerLabel.style.cssText = 'display:flex;flex-direction:column;gap:4px;font-size:12px;';
    layerLabel.textContent = t('ui.liveControlPanel.layerNumberLabel', 'Layer number');
    const pauseLayerInput = doc.createElement('input');
    pauseLayerInput.type = 'number';
    pauseLayerInput.min = '1';
    pauseLayerInput.step = '1';
    pauseLayerInput.required = true;
    pauseLayerInput.autofocus = true;
    pauseLayerInput.dataset.liveControlPauseInput = 'true';
    pauseLayerInput.style.cssText =
      'padding:6px 8px;border-radius:6px;border:1px solid var(--oxr-stroke);background:var(--oxr-surface);color:inherit;';
    layerLabel.appendChild(pauseLayerInput);
    const dialogActions = doc.createElement('div');
    dialogActions.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;';
    const cancelBtn = doc.createElement('button');
    cancelBtn.type = 'submit';
    cancelBtn.value = 'cancel';
    cancelBtn.formNoValidate = true;
    cancelBtn.className = 'action-btn';
    cancelBtn.textContent = t('ui.liveControlPanel.cancel', 'Cancel');
    const confirmBtn = doc.createElement('button');
    confirmBtn.type = 'submit';
    confirmBtn.value = 'confirm';
    confirmBtn.className = 'action-btn';
    confirmBtn.textContent = t('ui.liveControlPanel.armPause', 'Arm pause');
    dialogActions.append(cancelBtn, confirmBtn);
    dialogForm.append(layerLabel, dialogActions);
    pauseDialog.append(dialogTitle, dialogDesc, dialogForm);
    pauseDialog.addEventListener('close', () => {
      const value = pauseDialog.returnValue;
      pauseDialog.returnValue = '';
      if (value !== 'confirm') return;
      const parsed = Number.parseInt(pauseLayerInput.value, 10);
      if (Number.isInteger(parsed) && parsed >= 1) {
        void this.port.submitControl({ kind: 'setPauseAfterLayer', layer: parsed }).catch(() => {});
      }
    });

    // Live plan ETA & upcoming tool changes telemetry strip
    const planTelemetryBox = doc.createElement('div');
    planTelemetryBox.dataset.liveControlPlanTelemetry = 'true';
    planTelemetryBox.hidden = true;
    planTelemetryBox.style.cssText =
      'display:flex;flex-direction:column;gap:4px;padding:6px 8px;border-radius:var(--radius-sm,6px);' +
      'font-size:11px;background:var(--oxr-surface);border:1px solid var(--oxr-stroke);';

    root.append(firmwareHint, headsStrip, headsDetails, planTelemetryBox, slidersBox, lightRow, pauseRow, pauseDialog);
    this.container.replaceChildren(root);

    this.root = root;
    this.firmwareHint = firmwareHint;
    this.headsStrip = headsStrip;
    this.headsDetails = headsDetails;
    this.headsDetailBody = headsDetailBody;
    this.planTelemetryBox = planTelemetryBox;
    this.speedSlider = speedSlider.control;
    this.fanSlider = fanSlider.control;
    this.bedSlider = bedSlider.control;
    this.lightRow = lightRow;
    this.lightInput = lightInput;
    this.lightPending = lightPending;
    this.pauseRow = pauseRow;
    this.pauseStatus = pauseStatus;
    this.pauseArmBtn = pauseArmBtn;
    this.pauseClearBtn = pauseClearBtn;
    this.pauseDialog = pauseDialog;
    this.pauseLayerInput = pauseLayerInput;

    this.port.onPauseAfterLayerDialogReady?.(() => this.openPauseAfterLayerDialog());
    this.unsubscribe = this.port.subscribe(() => this.render());
    this.render();
  }

  openPauseAfterLayerDialog(): void {
    if (!this.pauseDialog || !this.pauseLayerInput || this.disposed) return;
    const snap = this.port.getSnapshot();
    const suggested = snap?.pauseAfterLayer ?? (snap?.currentLayer !== undefined ? snap.currentLayer + 1 : 1);
    this.pauseLayerInput.value = String(Math.max(1, Math.floor(suggested)));
    if (typeof this.pauseDialog.showModal === 'function') {
      if (!this.pauseDialog.open) this.pauseDialog.showModal();
    } else {
      this.pauseDialog.setAttribute('open', '');
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    if (this.pauseDialog?.open) this.pauseDialog.close();
    this.headSliders.clear();
    this.root?.remove();
    this.root = undefined;
  }

  render(): void {
    if (!this.root || this.disposed) return;
    const snapshot = this.port.getSnapshot();
    const caps = this.port.getCapabilities();
    const connected = snapshot !== null;
    this.root.hidden = !connected;
    if (!connected) return;

    if (this.firmwareHint) {
      this.firmwareHint.hidden = caps?.u1FirmwareTooOld !== true;
    }

    const heads = snapshot.heads ?? [];
    if (this.headsStrip) {
      this.headsStrip.hidden = heads.length === 0;
      if (heads.length > 0) {
        const doc = this.headsStrip.ownerDocument;
        const cards: HTMLElement[] = [];
        for (const head of heads) {
          const isActive = snapshot.activePhysicalHead === head.headIndex;
          const isSelected = this.selectedHeadIndex === head.headIndex;
          const card = doc.createElement('button');
          card.type = 'button';
          card.className = 'action-btn';
          card.dataset.liveControlHeadChip = String(head.headIndex);
          card.dataset.headActive = isActive ? 'true' : 'false';
          card.style.cssText =
            'margin:0;padding:6px 8px;display:flex;flex-direction:column;align-items:flex-start;gap:2px;font-size:11px;' +
            (isActive || isSelected ? 'border-color:var(--oxr-accent);' : '');
          const top = doc.createElement('span');
          top.style.cssText = 'display:flex;align-items:center;gap:5px;font-weight:650;width:100%;';
          const swatch = doc.createElement('span');
          swatch.setAttribute('aria-hidden', 'true');
          swatch.style.cssText =
            `width:8px;height:8px;border-radius:50%;flex:0 0 auto;background:${head.colorRgba ?? 'var(--oxr-text-muted)'};` +
            (head.hasFilament === false ? 'opacity:0.35;' : '');
          const title = doc.createElement('span');
          title.textContent = t('ui.liveControlPanel.headChip', 'Head {index}', { index: String(head.headIndex + 1) });
          top.append(swatch, title);
          const temp = doc.createElement('span');
          temp.style.cssText = 'font-size:10px;color:var(--oxr-text-muted);';
          const actualC = head.actualC ?? 0;
          const targetC = head.targetC ?? 0;
          temp.textContent =
            targetC > 0 ? `${Math.round(actualC)}/${Math.round(targetC)} °C` : `${Math.round(actualC)} °C`;
          card.append(top, temp);
          card.addEventListener('click', () => {
            this.selectedHeadIndex = head.headIndex;
            if (this.headsDetails) this.headsDetails.open = true;
            this.render();
          });
          cards.push(card);
        }
        this.headsStrip.replaceChildren(...cards);
      }
    }

    if (this.headsDetails && this.headsDetailBody) {
      this.headsDetails.hidden = heads.length === 0;
      const doc = this.headsDetailBody.ownerDocument;
      for (const head of heads) {
        const targetC = head.targetC ?? 0;
        let control = this.headSliders.get(head.headIndex);
        if (!control) {
          const label = t('ui.liveControlPanel.headTarget', 'Head {index} target', {
            index: String(head.headIndex + 1),
          });
          const created = this.createSliderRow(
            doc,
            `head-${head.headIndex}`,
            label,
            0,
            300,
            5,
            targetC,
            (v) => (v <= 0 ? t('ui.liveControlPanel.tempOff', 'Off') : `${Math.round(v)} °C`),
            (v) =>
              this.dispatchControl(
                { kind: 'setHeadTemp', headIndex: head.headIndex, targetC: v > 0 && v < 30 ? 30 : Math.round(v) },
                created.control,
              ),
          );
          this.headsDetailBody.appendChild(created.row);
          control = created.control;
          this.headSliders.set(head.headIndex, control);
        }
        this.syncSlider(
          control,
          targetC,
          targetC <= 0 ? t('ui.liveControlPanel.tempOff', 'Off') : `${Math.round(targetC)} °C`,
        );
      }
    }

    if (this.planTelemetryBox) {
      const plan = this.port.getLivePlanTelemetry?.() ?? null;
      const hasEta = plan !== null && plan.etaS !== null && plan.etaSource !== 'none';
      const hasChanges = plan !== null && plan.upcomingToolChanges.length > 0;
      this.planTelemetryBox.hidden = !hasEta && !hasChanges;
      if (hasEta || hasChanges) {
        const doc = this.planTelemetryBox.ownerDocument;
        const rows: HTMLElement[] = [];
        if (hasEta && plan.etaS !== null) {
          const etaRow = doc.createElement('div');
          etaRow.dataset.liveControlPlanEta = plan.etaSource;
          etaRow.style.cssText = 'display:flex;justify-content:space-between;gap:8px;align-items:center;';
          const label = doc.createElement('span');
          label.style.cssText = 'color:var(--oxr-text-muted);';
          label.textContent = t('ui.liveControlPanel.etaSource', 'ETA ({source})', { source: plan.etaSource });
          const val = doc.createElement('span');
          val.style.cssText = 'font-weight:600;';
          const mins = Math.max(0, Math.round(plan.etaS / 60));
          const h = Math.floor(mins / 60);
          const m = mins % 60;
          val.textContent = h > 0 ? `${h}h ${m}m` : `${m}m`;
          etaRow.append(label, val);
          rows.push(etaRow);
        }
        if (hasChanges) {
          const changesRow = doc.createElement('div');
          changesRow.dataset.liveControlUpcomingChanges = 'true';
          changesRow.style.cssText =
            'display:flex;flex-wrap:wrap;gap:6px;align-items:center;color:var(--oxr-text-muted);';
          const prefix = doc.createElement('span');
          prefix.textContent = t('ui.liveControlPanel.upcomingHeads', 'Next:');
          changesRow.append(prefix);
          for (const change of plan.upcomingToolChanges.slice(0, 3)) {
            const chip = doc.createElement('span');
            chip.style.cssText =
              'padding:1px 6px;border-radius:999px;border:1px solid var(--oxr-stroke);color:var(--oxr-text);';
            const etaPart = change.etaS !== null ? ` (~${Math.max(1, Math.round(change.etaS / 60))}m)` : '';
            chip.textContent = `T${change.physicalHead + 1} L${change.layer}${etaPart}`;
            changesRow.append(chip);
          }
          rows.push(changesRow);
        }
        this.planTelemetryBox.replaceChildren(...rows);
      }
    }

    if (this.speedSlider) {
      const pct = snapshot.speedFactor !== undefined ? Math.round(snapshot.speedFactor * 100) : 100;
      this.syncSlider(this.speedSlider, pct, `${pct}%`);
    }
    if (this.fanSlider) {
      const pct = snapshot.fanSpeed !== undefined ? Math.round(snapshot.fanSpeed * 100) : 0;
      this.syncSlider(this.fanSlider, pct, `${pct}%`);
    }
    if (this.bedSlider) {
      const target = snapshot.bed ? Math.round(snapshot.bed.targetC) : 0;
      this.syncSlider(this.bedSlider, target, target <= 0 ? t('ui.liveControlPanel.tempOff', 'Off') : `${target} °C`);
    }

    if (this.lightRow && this.lightInput) {
      const hasLed = Boolean(caps?.cavityLedObject);
      this.lightRow.hidden = !hasLed;
      if (hasLed && this.lightPending?.hidden !== false) {
        this.lightInput.checked = snapshot.cavityLedOn === true;
      }
    }

    if (this.pauseRow && this.pauseStatus && this.pauseArmBtn && this.pauseClearBtn) {
      const hasPause = caps?.hasPauseAtLayer === true;
      const activePrint = snapshot.state === 'printing' || snapshot.state === 'paused';
      this.pauseRow.hidden = !hasPause;
      this.pauseArmBtn.disabled = !activePrint;
      if (snapshot.pauseAfterLayer !== undefined) {
        this.pauseStatus.textContent = t('ui.liveControlPanel.pauseArmed', 'Paused after layer {layer}', {
          layer: String(snapshot.pauseAfterLayer),
        });
        this.pauseClearBtn.hidden = false;
      } else {
        this.pauseStatus.textContent = t('ui.liveControlPanel.pauseIdle', 'No layer pause armed');
        this.pauseClearBtn.hidden = true;
      }
    }
  }

  private createSliderRow(
    doc: Document,
    key: string,
    labelText: string,
    min: number,
    max: number,
    step: number,
    initial: number,
    format: (value: number) => string,
    onCommit: (value: number) => void,
  ): { row: HTMLElement; control: SliderControl } {
    const row = doc.createElement('div');
    row.dataset.liveControlRow = key;
    row.style.cssText = 'display:flex;flex-direction:column;gap:2px;';

    const header = doc.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11px;';
    const id = `live-control-${key}`;
    const label = doc.createElement('label');
    label.htmlFor = id;
    label.textContent = labelText;
    const right = doc.createElement('span');
    right.style.cssText = 'display:flex;align-items:center;gap:6px;';
    const pendingBadge = doc.createElement('span');
    pendingBadge.dataset.liveControlPending = key;
    pendingBadge.hidden = true;
    pendingBadge.style.cssText = 'font-size:10px;color:var(--oxr-warn);';
    pendingBadge.textContent = t('ui.liveControlPanel.pending', 'Pending');
    const valueLabel = doc.createElement('span');
    valueLabel.dataset.liveControlValue = key;
    valueLabel.textContent = format(initial);
    right.append(pendingBadge, valueLabel);
    header.append(label, right);

    const input = doc.createElement('input');
    input.type = 'range';
    input.id = id;
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(initial);
    input.dataset.liveControlSlider = key;
    input.style.cssText = 'width:100%;accent-color:var(--oxr-accent);margin:0;cursor:pointer;';
    input.style.setProperty('--attr-min', String(min));
    input.style.setProperty('--attr-max', String(max));
    input.style.setProperty('--control-value', String(initial));
    input.setAttribute('aria-valuetext', format(initial));

    const control: SliderControl = {
      input,
      valueLabel,
      pendingBadge,
      dragging: false,
      pending: false,
    };

    input.addEventListener('pointerdown', () => {
      control.dragging = true;
    });
    input.addEventListener('pointerup', () => {
      control.dragging = false;
    });
    input.addEventListener('pointercancel', () => {
      control.dragging = false;
    });
    input.addEventListener('input', () => {
      const value = Number(input.value);
      input.style.setProperty('--control-value', input.value);
      const formatted = format(value);
      valueLabel.textContent = formatted;
      input.setAttribute('aria-valuetext', formatted);
    });
    // Commit-on-release only (`change` fires on pointer/keyboard commit).
    input.addEventListener('change', () => {
      control.dragging = false;
      const value = Number(input.value);
      input.style.setProperty('--control-value', input.value);
      const formatted = format(value);
      valueLabel.textContent = formatted;
      input.setAttribute('aria-valuetext', formatted);
      onCommit(value);
    });

    row.append(header, input);
    return { row, control };
  }

  private syncSlider(control: SliderControl, value: number, formatted: string): void {
    if (control.dragging || control.pending) return;
    const clamped = Math.min(Number(control.input.max), Math.max(Number(control.input.min), value));
    control.input.value = String(clamped);
    control.input.style.setProperty('--control-value', String(clamped));
    control.valueLabel.textContent = formatted;
    control.input.setAttribute('aria-valuetext', formatted);
  }

  private dispatchControl(command: LiveMachineControlCommand, control: SliderControl): void {
    control.pending = true;
    control.pendingBadge.hidden = false;
    void this.port
      .submitControl(command)
      .catch(() => {})
      .finally(() => {
        control.pending = false;
        control.pendingBadge.hidden = true;
        this.render();
      });
  }
}
