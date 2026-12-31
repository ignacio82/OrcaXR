/**
 * Dynamically imported in-tab alert banner for Web DOM print monitoring (Wave 3).
 *
 * Displays critical (`error`, `outOfFilament`) and status (`finished`, `paused`)
 * alerts produced by `orcaxr_printer::alerts::evaluate_alert` with clear dismiss
 * control and accessible `role="alert"` / `role="status"` semantics.
 */
import { t } from '../../l10n/t';

export type WebPrintAlertKind = 'finished' | 'paused' | 'outOfFilament' | 'error';

export interface WebPrintAlert {
  readonly kind: WebPrintAlertKind;
  readonly physicalHead?: number;
  readonly dedupKey: string;
  readonly message?: string;
}

export class PrinterAlertBanner {
  private el?: HTMLElement;
  private disposed = false;

  constructor(private readonly container: HTMLElement) {}

  show(alert: WebPrintAlert, onDismiss?: () => void): void {
    if (this.disposed) return;
    const doc = this.container.ownerDocument;
    if (!this.el) {
      this.el = doc.createElement('div');
      this.el.dataset.printerAlertBanner = 'true';
      this.container.prepend(this.el);
    }
    const critical = alert.kind === 'error' || alert.kind === 'outOfFilament';
    this.el.setAttribute('role', critical ? 'alert' : 'status');
    this.el.dataset.alertKind = alert.kind;
    this.el.style.cssText =
      'display:flex;align-items:center;justify-content:space-between;gap:10px;' +
      'padding:8px 12px;margin-bottom:8px;border-radius:var(--radius-sm,6px);font-size:12px;' +
      (critical
        ? 'background:rgba(220,38,38,0.16);border:1px solid var(--oxr-danger,#ef4444);color:var(--oxr-text,#f5f7fa);'
        : 'background:rgba(245,158,11,0.14);border:1px solid var(--oxr-warn,#f59e0b);color:var(--oxr-text,#f5f7fa);');

    const title = this.titleFor(alert);
    const body = alert.message ? `${title}: ${alert.message}` : title;
    const textSpan = doc.createElement('span');
    textSpan.textContent = body;

    const dismissBtn = doc.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'action-btn';
    dismissBtn.style.cssText = 'margin:0;padding:3px 8px;font-size:11px;flex:0 0 auto;';
    dismissBtn.textContent = t('ui.printerAlertBanner.dismiss', 'Dismiss');
    dismissBtn.addEventListener('click', () => {
      this.clear();
      onDismiss?.();
    });

    this.el.replaceChildren(textSpan, dismissBtn);
  }

  clear(): void {
    this.el?.remove();
    this.el = undefined;
  }

  dispose(): void {
    this.disposed = true;
    this.clear();
  }

  private titleFor(alert: WebPrintAlert): string {
    switch (alert.kind) {
      case 'error':
        return t('ui.printerAlertBanner.error', 'Print error');
      case 'outOfFilament':
        return alert.physicalHead !== undefined
          ? t('ui.printerAlertBanner.outOfFilamentHead', 'Out of filament (Head {head})', {
              head: String(alert.physicalHead + 1),
            })
          : t('ui.printerAlertBanner.outOfFilament', 'Out of filament');
      case 'finished':
        return t('ui.printerAlertBanner.finished', 'Print finished');
      case 'paused':
        return t('ui.printerAlertBanner.paused', 'Print paused');
    }
  }
}
