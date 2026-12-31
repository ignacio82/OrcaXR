/**
 * Floating trailing-edge Workspace Printer Drawer for Web DOM.
 *
 * Reparents the single existing `#printer-camera-host` and `#printer-job-host`
 * DOM subtrees from `#page-device` into a floating overlay over the 3D viewport
 * while open, and restores them to their original anchors when closed, when
 * navigating to `Device` or `Project`, or on disposal. Because the same DOM
 * subtree moves rather than duplicating, only one `PrinterCameraPanel` instance
 * and one `AbortController` exist at any time.
 */

import { t } from '../../l10n/t';

export interface WorkspacePrinterDrawerOptions {
  readonly container: HTMLElement;
  readonly cameraHost: HTMLElement | null;
  readonly jobHost: HTMLElement | null;
  readonly liveControlHost?: HTMLElement | null;
  readonly getPrinterLabel?: () => string | undefined;
  readonly isSceneView?: () => boolean;
  readonly onOpenChange?: (open: boolean) => void;
}

interface ReparentedNode {
  readonly element: HTMLElement;
  readonly anchor: Comment;
}

export class WorkspacePrinterDrawer {
  private root?: HTMLElement;
  private subtitle?: HTMLElement;
  private body?: HTMLElement;
  private open = false;
  private disposed = false;
  private reparented: ReparentedNode[] = [];
  private onKeydown?: (event: KeyboardEvent) => void;

  constructor(private readonly options: WorkspacePrinterDrawerOptions) {}

  mount(): void {
    if (this.root || this.disposed) return;
    const doc = this.options.container.ownerDocument;
    const root = doc.createElement('aside');
    root.className = 'printer-drawer';
    root.dataset.workspacePrinterDrawer = 'true';
    root.dataset.printerDrawerOpen = 'false';
    root.setAttribute('aria-label', t('ui.workspacePrinterDrawer.title', 'Workspace printer drawer'));
    root.hidden = true;

    const header = doc.createElement('div');
    header.className = 'printer-drawer-header';

    const titleWrap = doc.createElement('div');
    titleWrap.className = 'printer-drawer-title-wrap';
    const title = doc.createElement('h2');
    title.className = 'printer-drawer-title';
    title.textContent = t('ui.workspacePrinterDrawer.heading', 'Printer Monitor');
    const subtitle = doc.createElement('p');
    subtitle.className = 'printer-drawer-subtitle';
    subtitle.dataset.printerDrawerSubtitle = 'true';
    titleWrap.append(title, subtitle);

    const close = doc.createElement('button');
    close.type = 'button';
    close.className = 'action-btn printer-drawer-close';
    close.dataset.printerDrawerClose = 'true';
    close.setAttribute('aria-label', t('ui.workspacePrinterDrawer.close', 'Close printer drawer'));
    close.textContent = t('ui.workspacePrinterDrawer.closeLabel', 'Close drawer');
    close.addEventListener('click', () => this.setOpen(false));

    header.append(titleWrap, close);

    const body = doc.createElement('div');
    body.className = 'printer-drawer-body';
    body.dataset.printerDrawerBody = 'true';

    root.append(header, body);
    this.options.container.appendChild(root);

    const onKeydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && this.open) {
        event.preventDefault();
        this.setOpen(false);
      }
    };
    doc.addEventListener('keydown', onKeydown);

    this.root = root;
    this.subtitle = subtitle;
    this.body = body;
    this.onKeydown = onKeydown;
    this.refreshHeader();
  }

  isOpen(): boolean {
    return this.open;
  }

  toggle(): boolean {
    return this.setOpen(!this.open);
  }

  setOpen(next: boolean): boolean {
    if (this.disposed) return false;
    if (!this.root) this.mount();
    const allowed = next && (this.options.isSceneView ? this.options.isSceneView() : true);
    if (allowed === this.open) {
      if (allowed) this.refreshHeader();
      return this.open;
    }

    this.open = allowed;
    if (allowed) {
      this.reparentIntoDrawer();
      this.refreshHeader();
    } else {
      this.restoreFromDrawer();
    }
    if (this.root) {
      this.root.hidden = !allowed;
      this.root.dataset.printerDrawerOpen = allowed ? 'true' : 'false';
    }
    this.options.onOpenChange?.(allowed);
    return this.open;
  }

  refreshHeader(): void {
    if (!this.subtitle) return;
    const label = this.options.getPrinterLabel?.()?.trim();
    this.subtitle.textContent = label || t('ui.workspacePrinterDrawer.noPrinterConfigured', 'No printer configured');
  }

  dispose(): void {
    if (this.disposed) return;
    const wasOpen = this.open;
    this.open = false;
    this.restoreFromDrawer();
    this.disposed = true;
    if (this.onKeydown) {
      this.options.container.ownerDocument.removeEventListener('keydown', this.onKeydown);
      this.onKeydown = undefined;
    }
    this.root?.remove();
    this.root = undefined;
    this.subtitle = undefined;
    this.body = undefined;
    if (wasOpen) this.options.onOpenChange?.(false);
  }

  private reparentIntoDrawer(): void {
    if (!this.body || this.reparented.length > 0) return;
    const doc = this.options.container.ownerDocument;
    for (const element of [this.options.cameraHost, this.options.jobHost, this.options.liveControlHost ?? null]) {
      if (!element || !element.parentNode) continue;
      const anchor = doc.createComment('printer-drawer-anchor');
      element.parentNode.insertBefore(anchor, element);
      this.body.appendChild(element);
      this.reparented.push({ element, anchor });
    }
  }

  private restoreFromDrawer(): void {
    for (const { element, anchor } of this.reparented.splice(0).reverse()) {
      if (anchor.parentNode) {
        anchor.parentNode.insertBefore(element, anchor);
        anchor.parentNode.removeChild(anchor);
      }
    }
  }
}
