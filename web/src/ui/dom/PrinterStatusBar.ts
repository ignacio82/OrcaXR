import type { PrintJobCommandIntent } from '../../printer/PrinterSessionController';
/**
 * The glanceable printer status, over the build plate (parity P9.7).
 *
 * The printer inspector is where someone goes to *manage* a machine. This is
 * for the rest of the time: it sits over the viewport on every tab and at every
 * width, appears only when there is something to know, and disappears again
 * when there is not — because obscuring preparation is exactly what a status
 * surface must not do.
 *
 * The controls are the same commands the desktop panel offers and take the same
 * confirmations, but they are reached differently: pause and resume are one
 * tap, while cancel and emergency stop must be *held*. A hold is the one
 * confirmation gesture a thumb, a mouse, and a controller ray all perform
 * identically, and unlike a modal it cannot be dismissed into by accident on a
 * phone. Releasing early runs nothing and says so.
 */

import type { PrintJobCommand } from '../../printer/PrintJobControl';
import type { GuardedPrinterAction, PrinterStatusSummary } from '../../printer/PrinterStatusSummary';
import { HoldToConfirm } from '../../printer/PrinterStatusSummary';
import { t } from '../../l10n/t';

export interface PrinterStatusBarPort {
  getSummary(): PrinterStatusSummary;
  getActions(): readonly GuardedPrinterAction[];
  subscribe(listener: () => void): () => void;
  captureIntent(command: PrintJobCommand): PrintJobCommandIntent | undefined;
  run(intent: PrintJobCommandIntent): void | Promise<void>;
  /** Re-open the session the summary says was lost. */
  reconnect(): void | Promise<void>;
  /** Open the full printer panel for anything this surface deliberately omits. */
  openDetails(): void;
  /** Toggle the floating Workspace Printer Drawer without leaving the 3D scene. */
  toggleDrawer?(): void;
  /** Whether the floating Workspace Printer Drawer is currently open. */
  isDrawerOpen?(): boolean;
  /** Optional wall-clock estimated finish time text (e.g. `2:35 PM`), omitted when unavailable. */
  getFinishTimeText?(): string | null;
  /** Returns whether isolated offline Demo U1 mode is currently active. */
  isDemoMode?(): boolean;
  /** Exits isolated offline Demo U1 mode. */
  onExitDemo?(): void | Promise<void>;
  /** Injected so the hold animation is drivable and disposable in a test. */
  now?(): number;
  scheduleFrame?(callback: () => void): number;
  cancelFrame?(handle: number): void;
}

const TONE_COLOR: Readonly<Record<PrinterStatusSummary['tone'], string>> = Object.freeze({
  idle: 'var(--oxr-text-muted)',
  active: 'var(--oxr-accent)',
  attention: 'var(--oxr-warn)',
  danger: 'var(--oxr-danger)',
  unknown: 'var(--oxr-text-muted)',
});

export class PrinterStatusBar {
  private root?: HTMLElement;
  private headline?: HTMLElement;
  private detail?: HTMLElement;
  private dot?: HTMLElement;
  private bar?: HTMLElement;
  private recovery?: HTMLElement;
  private controls?: HTMLElement;
  private holdNote?: HTMLElement;
  private drawerButton?: HTMLButtonElement;
  private demoBanner?: HTMLElement;
  private unsubscribe?: () => void;
  private frame?: number;
  private disposed = false;
  private readonly hold: HoldToConfirm<PrintJobCommandIntent>;
  private controlsKey = '';
  private readonly holdBars = new Map<PrintJobCommand, HTMLElement>();

  constructor(
    private readonly container: HTMLElement,
    private readonly port: PrinterStatusBarPort,
  ) {
    this.hold = new HoldToConfirm<PrintJobCommandIntent>({ now: () => (port.now ? port.now() : Date.now()) });
  }

  mount(): void {
    if (this.root) return;
    const doc = this.container.ownerDocument;
    const root = doc.createElement('section');
    root.dataset.printerStatusBar = 'true';
    root.setAttribute('aria-label', t('ui.printerStatusBar.printerStatus', 'Printer status'));
    root.hidden = true;
    // Docked to the viewport's inline start, below the model toolbar: the
    // toolbar owns the top centre, and a status card that covered it would
    // hide the tools to tell the operator about a machine they are not
    // currently touching. direction:physical — `top` is a block-axis inset and
    // mirrors nothing; the inline edge is set logically below.
    root.style.cssText =
      'position:absolute;inset-inline-start:12px;top:56px;z-index:5;box-sizing:border-box;' +
      'width:min(380px,calc(100% - 24px));display:flex;flex-direction:column;gap:6px;padding:9px 11px;' +
      'border-radius:var(--radius-lg);border:1px solid var(--oxr-stroke);' +
      'background:var(--oxr-bg-card);box-shadow:var(--shadow-panel);pointer-events:auto;';

    const demoBanner = doc.createElement('div');
    demoBanner.dataset.printerDemoBanner = 'true';
    demoBanner.setAttribute('role', 'status');
    demoBanner.style.cssText =
      'display:none;align-items:center;justify-content:space-between;gap:8px;padding:4px 8px;' +
      'border-radius:var(--radius-sm);background:var(--oxr-warn);color:#111418;font-size:11px;font-weight:700;';
    const demoLabel = doc.createElement('span');
    demoLabel.textContent = t('ui.printerStatusBar.demoBanner', 'DEMO MODE (Simulated U1)');
    const demoExit = doc.createElement('button');
    demoExit.type = 'button';
    demoExit.dataset.printerDemoExit = 'true';
    demoExit.textContent = t('ui.printerStatusBar.exitDemo', 'Exit Demo');
    demoExit.style.cssText =
      'margin:0;padding:2px 7px;border-radius:4px;border:1px solid #11141866;background:#ffffffcc;color:#111418;font-size:11px;font-weight:600;cursor:pointer;';
    demoExit.addEventListener('click', () => {
      void this.port.onExitDemo?.();
    });
    demoBanner.append(demoLabel, demoExit);
    root.appendChild(demoBanner);
    this.demoBanner = demoBanner;

    const line = doc.createElement('div');
    line.style.cssText = 'display:flex;align-items:center;gap:8px;';
    const dot = doc.createElement('span');
    dot.dataset.printerStatusTone = 'unknown';
    dot.setAttribute('aria-hidden', 'true');
    dot.style.cssText = 'width:8px;height:8px;border-radius:50%;flex:0 0 auto;background:var(--oxr-text-muted);';
    const text = doc.createElement('div');
    text.style.cssText = 'flex:1;min-width:0;display:flex;flex-direction:column;gap:1px;';
    const headline = doc.createElement('p');
    headline.dataset.printerStatusHeadline = 'true';
    headline.setAttribute('role', 'status');
    headline.setAttribute('aria-live', 'polite');
    headline.style.cssText =
      'margin:0;font-size:13px;font-weight:650;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    const detail = doc.createElement('p');
    detail.dataset.printerStatusDetail = 'true';
    detail.style.cssText = 'margin:0;font-size:11px;color:var(--oxr-text-muted);overflow-wrap:anywhere;';
    text.append(headline, detail);
    const details = doc.createElement('button');
    details.type = 'button';
    details.className = 'action-btn';
    details.dataset.printerStatusDetails = 'true';
    details.textContent = 'Details';
    details.style.cssText = 'margin:0;flex:0 0 auto;padding:4px 8px;font-size:11px;';
    details.addEventListener('click', () => this.port.openDetails());
    if (this.port.toggleDrawer) {
      const drawerBtn = doc.createElement('button');
      drawerBtn.type = 'button';
      drawerBtn.className = 'action-btn';
      drawerBtn.dataset.printerStatusDrawer = 'true';
      drawerBtn.textContent = t('ui.printerStatusBar.monitor', 'Monitor');
      drawerBtn.setAttribute('aria-expanded', 'false');
      drawerBtn.style.cssText = 'margin:0;flex:0 0 auto;padding:4px 8px;font-size:11px;';
      drawerBtn.addEventListener('click', () => this.port.toggleDrawer?.());
      this.drawerButton = drawerBtn;
      line.append(dot, text, drawerBtn, details);
    } else {
      line.append(dot, text, details);
    }
    root.appendChild(line);

    const track = doc.createElement('div');
    track.dataset.printerStatusProgressTrack = 'true';
    track.style.cssText = 'height:4px;border-radius:2px;background:var(--oxr-surface);overflow:hidden;display:none;';
    const bar = doc.createElement('div');
    bar.dataset.printerStatusProgress = 'true';
    bar.style.cssText = 'height:100%;width:0%;background:var(--oxr-color-accent);';
    track.appendChild(bar);
    root.appendChild(track);

    const recovery = doc.createElement('div');
    recovery.dataset.printerStatusRecovery = 'true';
    recovery.style.cssText = 'display:none;align-items:center;gap:8px;font-size:11px;color:var(--oxr-warn);';
    root.appendChild(recovery);

    const controls = doc.createElement('div');
    controls.dataset.printerStatusControls = 'true';
    controls.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;';
    root.appendChild(controls);

    const holdNote = doc.createElement('p');
    holdNote.dataset.printerStatusHoldNote = 'true';
    holdNote.setAttribute('aria-live', 'polite');
    holdNote.style.cssText = 'margin:0;font-size:11px;color:var(--oxr-text-muted);min-height:1em;';
    root.appendChild(holdNote);

    this.root = root;
    this.headline = headline;
    this.detail = detail;
    this.dot = dot;
    this.bar = bar;
    this.recovery = recovery;
    this.controls = controls;
    this.holdNote = holdNote;
    this.container.appendChild(root);
    this.unsubscribe = this.port.subscribe(() => this.render());
    this.render();
  }

  private render(): void {
    if (!this.root || this.disposed) return;
    const summary = this.port.getSummary();
    const demoActive = this.port.isDemoMode?.() === true;
    const visible = summary.present || demoActive;
    this.root.hidden = !visible;
    this.root.dataset.printerStatusPresent = visible ? 'true' : 'false';
    this.root.dataset.printerStatusStale = summary.stale ? 'true' : 'false';
    if (this.demoBanner) {
      this.demoBanner.style.display = demoActive ? 'flex' : 'none';
    }
    if (!visible) {
      // Nothing to watch: stop drawing, and drop any hold in progress so it
      // cannot complete against a surface the operator can no longer see. The
      // text below is still refreshed, so a hidden bar never holds a stale
      // reading that would flash on the way back in.
      this.stopFrame();
      this.hold.cancel();
    }

    if (this.dot) {
      this.dot.dataset.printerStatusTone = summary.tone;
      this.dot.style.background = TONE_COLOR[summary.tone];
    }
    if (this.headline) this.headline.textContent = summary.headline;
    if (this.detail) {
      const finishTime = !summary.stale ? this.port.getFinishTimeText?.() : null;
      this.detail.textContent = finishTime
        ? `${summary.detail} · ${t('ui.printerStatusBar.finishesAt', 'Finishes ~{time}', { time: finishTime })}`
        : summary.detail;
    }
    if (this.drawerButton && this.port.isDrawerOpen) {
      this.drawerButton.setAttribute('aria-expanded', String(this.port.isDrawerOpen()));
    }
    if (this.bar?.parentElement) {
      const track = this.bar.parentElement;
      track.style.display = summary.progress === undefined ? 'none' : 'block';
      this.bar.style.width = `${Math.round((summary.progress ?? 0) * 100)}%`;
      this.bar.style.opacity = summary.stale ? '0.45' : '1';
    }
    this.renderRecovery(summary);
    this.renderControls();
  }

  private renderRecovery(summary: PrinterStatusSummary): void {
    const host = this.recovery;
    if (!host) return;
    host.textContent = '';
    if (!summary.recovery) {
      host.style.display = 'none';
      return;
    }
    host.style.display = 'flex';
    const doc = host.ownerDocument;
    const message = doc.createElement('span');
    message.dataset.printerStatusRecoveryMessage = 'true';
    message.style.cssText = 'flex:1;';
    message.textContent =
      summary.recovery.retryInS === undefined
        ? summary.recovery.message
        : `${summary.recovery.message} Next try in ${summary.recovery.retryInS} s.`;
    const action = doc.createElement('button');
    action.type = 'button';
    action.className = 'action-btn';
    action.dataset.printerStatusReconnect = 'true';
    action.textContent = summary.recovery.actionLabel;
    action.style.cssText = 'margin:0;flex:0 0 auto;padding:4px 8px;font-size:11px;';
    // "Connecting…" describes something already happening; there is nothing to
    // press, and a button that does nothing is worse than no button.
    action.disabled = summary.recovery.actionLabel.endsWith('…');
    action.addEventListener('click', () => void this.port.reconnect());
    host.append(message, action);
  }

  private renderControls(): void {
    const host = this.controls;
    if (!host) return;
    const actions = this.port.getActions();
    const key = JSON.stringify(actions);
    if (key === this.controlsKey) return;
    this.controlsKey = key;
    this.hold.cancel();
    this.stopFrame();
    host.textContent = '';
    this.holdBars.clear();
    const doc = host.ownerDocument;
    for (const action of actions) {
      host.appendChild(this.buildControl(doc, action));
    }
  }

  private buildControl(doc: Document, action: GuardedPrinterAction): HTMLElement {
    const wrap = doc.createElement('div');
    wrap.style.cssText = 'position:relative;flex:1 1 0;min-width:76px;overflow:hidden;border-radius:8px;';

    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'action-btn';
    button.dataset.printerStatusCommand = action.command;
    button.dataset.printerStatusHoldMs = String(action.holdMs);
    button.textContent = action.holdMs > 0 ? `Hold to ${action.label.toLowerCase()}` : action.label;
    button.disabled = !action.enabled;
    button.style.cssText = 'margin:0;width:100%;padding:6px 8px;font-size:11px;position:relative;z-index:1;';
    if (action.reason) button.title = action.reason;
    if (action.destructive) button.style.color = 'var(--oxr-danger)';

    const fill = doc.createElement('span');
    fill.dataset.printerStatusHoldFill = action.command;
    fill.setAttribute('aria-hidden', 'true');
    fill.style.cssText =
      'position:absolute;inset-inline-start:0;top:0;bottom:0;width:0%;background:var(--oxr-danger-surface);' +
      'pointer-events:none;z-index:0;';
    this.holdBars.set(action.command, fill);

    if (action.holdMs > 0) {
      // A held control has to say what completing it does *before* it completes,
      // so the confirmation is in the label, the title, and the live note.
      button.setAttribute('aria-description', action.confirmation ?? action.label);
    }

    const begin = (event: Event) => {
      if (!action.enabled) return;
      event.preventDefault();
      const intent = this.port.captureIntent(action.command);
      if (!intent) return;
      this.hold.press(action, intent);
      if (action.holdMs > 0) {
        this.setHoldNote(action.confirmation ?? `Keep holding to ${action.label.toLowerCase()}.`);
        this.startFrame();
      }
    };
    const end = () => {
      const released = this.hold.release();
      this.stopFrame();
      this.paintHold(undefined, 0);
      if (released.command && released.context) {
        this.setHoldNote('');
        void this.port.run(released.context);
      } else if (action.holdMs > 0) {
        this.setHoldNote(`${action.label} needs a longer hold — nothing was sent.`);
      }
    };
    const abandon = () => {
      if (this.hold.poll().phase !== 'holding') return;
      this.hold.cancel();
      this.stopFrame();
      this.paintHold(undefined, 0);
      this.setHoldNote(action.holdMs > 0 ? `${action.label} cancelled — nothing was sent.` : '');
    };

    button.addEventListener('pointerdown', begin);
    button.addEventListener('pointerup', end);
    button.addEventListener('pointerleave', abandon);
    button.addEventListener('pointercancel', abandon);
    // Keyboard reaches the same command through the same guard: Space/Enter on a
    // held control is a keydown-repeat, so the clock still decides.
    button.addEventListener('keydown', (event) => {
      if (event.key !== ' ' && event.key !== 'Enter') return;
      if (this.hold.poll().phase === 'holding') return;
      begin(event);
    });
    button.addEventListener('keyup', (event) => {
      if (event.key !== ' ' && event.key !== 'Enter') return;
      end();
    });
    button.addEventListener('blur', abandon);

    wrap.append(fill, button);
    return wrap;
  }

  private setHoldNote(text: string): void {
    if (this.holdNote) this.holdNote.textContent = text;
  }

  private paintHold(command: PrintJobCommand | undefined, progress: number): void {
    for (const [key, fill] of this.holdBars) {
      fill.style.width = key === command ? `${Math.round(progress * 100)}%` : '0%';
    }
  }

  private startFrame(): void {
    if (this.frame !== undefined) return;
    const schedule = this.port.scheduleFrame ?? ((callback: () => void) => globalThis.requestAnimationFrame(callback));
    const step = () => {
      this.frame = undefined;
      const state = this.hold.poll();
      if (state.phase !== 'holding') {
        this.paintHold(undefined, 0);
        return;
      }
      this.paintHold(state.command, state.progress);
      this.frame = schedule(step);
    };
    this.frame = schedule(step);
  }

  private stopFrame(): void {
    if (this.frame === undefined) return;
    const cancel = this.port.cancelFrame ?? ((handle: number) => globalThis.cancelAnimationFrame(handle));
    cancel(this.frame);
    this.frame = undefined;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.hold.cancel();
    this.stopFrame();
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.root?.remove();
    this.root = undefined;
    this.drawerButton = undefined;
  }
}
