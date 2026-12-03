import assert from 'node:assert/strict';
// @ts-expect-error -- jsdom 29 has no bundled declaration file.
import { JSDOM } from 'jsdom';
import { UiState } from '../../../actions/UiState';
import type { PrinterCamera } from '../../../printer/PrinterCamera';
import { printJobCommandAvailability } from '../../../printer/PrintJobControl';
import { guardedPrinterActions, summarizePrinterStatus } from '../../../printer/PrinterStatusSummary';
import { PrinterCameraPanel } from '../PrinterCameraPanel';
import { PrinterStatusBar } from '../PrinterStatusBar';
import { WorkspacePrinterDrawer } from '../WorkspacePrinterDrawer';
import { WorkspaceViews, type WorkspaceViewId } from '../WorkspaceViews';

const dom = new JSDOM(`
  <div id="view-tabs" role="tablist"></div>
  <aside id="param-sidebar"><div id="card-preview"></div></aside>
  <div id="viewport-toolbar"></div>
  <div id="plate-bar"></div>
  <div id="printer-status-host"></div>
  <div id="printer-drawer-host"></div>
  <section id="page-device" hidden>
    <div id="printer-panel">
      <div id="before-job"></div>
      <div id="printer-job-host"><div data-job-marker="true">job</div></div>
      <div id="after-job"></div>
      <details id="printer-camera-details">
        <summary>Camera</summary>
        <div id="printer-camera-host"></div>
      </details>
    </div>
  </section>
  <section id="page-project" hidden></section>
`);

const doc = dom.window.document;
Object.defineProperties(globalThis, {
  document: { configurable: true, value: doc },
  HTMLElement: { configurable: true, value: dom.window.HTMLElement },
  KeyboardEvent: { configurable: true, value: dom.window.KeyboardEvent },
});

const ui = new UiState();
const views = new WorkspaceViews(
  {
    tabs: doc.getElementById('view-tabs')!,
    sidebar: doc.getElementById('param-sidebar')!,
    toolbar: doc.getElementById('viewport-toolbar')!,
    plateBar: doc.getElementById('plate-bar')!,
    devicePage: doc.getElementById('page-device')!,
    projectPage: doc.getElementById('page-project')!,
    previewCard: doc.getElementById('card-preview')!,
  },
  ui,
  () => {},
);
views.mount();

let activeView: WorkspaceViewId = views.activeView;
let hiddenDoc = false;
let bfcacheHidden = false;
const visibilityListeners = new Set<() => void>();
const announceVisibility = () => {
  for (const listener of visibilityListeners) listener();
};

const cameraHost = doc.getElementById('printer-camera-host')!;
const jobHost = doc.getElementById('printer-job-host')!;
const cameraDetails = doc.getElementById('printer-camera-details') as HTMLDetailsElement;
const devicePage = doc.getElementById('page-device')!;
const printerPanel = doc.getElementById('printer-panel')!;

let notifyStatusBar: () => void = () => {};
const drawer = new WorkspacePrinterDrawer({
  container: doc.getElementById('printer-drawer-host')!,
  cameraHost,
  jobHost,
  getPrinterLabel: () => '192.168.1.50',
  isSceneView: () => activeView === 'prepare' || activeView === 'preview',
  onOpenChange: () => {
    announceVisibility();
    notifyStatusBar();
  },
});
drawer.mount();

const unsubViews = views.subscribe((next) => {
  activeView = next;
  if (next !== 'prepare' && next !== 'preview') drawer.setOpen(false);
  announceVisibility();
});

const snapshot = { state: 'printing', klippyState: 'ready', filename: 'part.gcode', updatedAtMs: 0 } as const;
const statusBar = new PrinterStatusBar(doc.getElementById('printer-status-host')!, {
  getSummary: () => ({
    ...summarizePrinterStatus({ snapshot, connection: null, nowMs: 0, configured: true }),
    present: true,
  }),
  getActions: () => guardedPrinterActions(printJobCommandAvailability(snapshot)),
  subscribe: (listener) => {
    notifyStatusBar = listener;
    return () => {
      notifyStatusBar = () => {};
    };
  },
  captureIntent: () => undefined,
  run: () => {},
  reconnect: () => {},
  openDetails: () => views.activate('device'),
  toggleDrawer: () => drawer.toggle(),
  isDrawerOpen: () => drawer.isOpen(),
  now: () => 0,
  scheduleFrame: () => 1,
  cancelFrame: () => {},
});
statusBar.mount();

const camera: PrinterCamera = {
  uid: 'cam-1',
  name: 'Chamber',
  service: 'mjpegstreamer',
  enabled: true,
  snapshotUrl: 'http://192.168.1.50/webcam/?action=snapshot',
  targetFps: 4,
  flipHorizontal: false,
  flipVertical: false,
  rotationDegrees: 0,
};

const signals: AbortSignal[] = [];
let activeTimers = 0;
let nextTimerId = 1;
const cameraPanel = new PrinterCameraPanel(
  cameraHost,
  {
    getCameras: () => [camera],
    getSelected: () => camera,
    getFrameUrl: () => undefined,
    getStatus: () => ({ busy: false }),
    subscribe: () => () => {},
    select: () => {},
    refresh: () => {},
    captureFrame: (signal) => {
      if (signal) signals.push(signal);
      return new Promise<void>(() => {
        // Stay pending so we can assert immediate AbortSignal cancellation.
      });
    },
  },
  {
    isVisible: () =>
      !hiddenDoc &&
      !bfcacheHidden &&
      (drawer.isOpen()
        ? activeView === 'prepare' || activeView === 'preview'
        : cameraDetails.open && !devicePage.hidden),
    subscribeVisibility: (listener) => {
      visibilityListeners.add(listener);
      return () => visibilityListeners.delete(listener);
    },
    setInterval: () => {
      activeTimers += 1;
      return nextTimerId++;
    },
    clearInterval: () => {
      activeTimers = Math.max(0, activeTimers - 1);
    },
  },
);
cameraPanel.mount();

assert.equal(activeTimers, 0, 'closed drawer on Prepare must not start camera polling');
assert.equal(signals.length, 0);

// Open via PrinterStatusBar monitor button.
const monitorBtn = doc.querySelector<HTMLButtonElement>('[data-printer-status-drawer="true"]')!;
assert.equal(monitorBtn.getAttribute('aria-expanded'), 'false');
monitorBtn.click();

assert.equal(drawer.isOpen(), true);
assert.equal(monitorBtn.getAttribute('aria-expanded'), 'true');
assert.equal(doc.querySelector('[data-printer-drawer-subtitle]')?.textContent, '192.168.1.50');
assert.equal(
  doc.querySelectorAll('[data-printer-camera-panel="true"]').length,
  1,
  'reparenting must keep strictly one PrinterCameraPanel in the document',
);
assert.equal(cameraHost.parentElement, doc.querySelector('[data-printer-drawer-body]'));
assert.equal(jobHost.parentElement, doc.querySelector('[data-printer-drawer-body]'));
assert.equal(activeTimers, 1, 'opening the drawer must start camera polling');
assert.equal(signals.length, 1);
assert.equal(signals[0].aborted, false);

// Close via Escape key -> aborts active snapshot and restores exact DOM positions.
doc.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape' }));
assert.equal(drawer.isOpen(), false);
assert.equal(monitorBtn.getAttribute('aria-expanded'), 'false');
assert.equal(signals[0].aborted, true, 'closing drawer must synchronously abort in-flight camera fetch');
assert.equal(activeTimers, 0, 'closing drawer must clear camera poll timer');
assert.equal(cameraHost.parentElement, cameraDetails, 'camera host must return to #printer-camera-details');
assert.equal(jobHost.parentElement, printerPanel, 'job host must return to #printer-panel');
assert.equal(
  jobHost.previousElementSibling?.id,
  'before-job',
  'job host must return to its exact original sibling position',
);
assert.equal(jobHost.nextElementSibling?.id, 'after-job');

// Open again, then switch to Project tab -> auto-closes and aborts immediately.
drawer.setOpen(true);
assert.equal(drawer.isOpen(), true);
assert.equal(signals.length, 2);
assert.equal(signals[1].aborted, false);

views.activate('project');
assert.equal(drawer.isOpen(), false, 'switching to Project must auto-close the drawer');
assert.equal(signals[1].aborted, true, 'switching to Project must abort active camera fetch');
assert.equal(activeTimers, 0);
assert.equal(drawer.setOpen(true), false, 'drawer must refuse to open while on Project tab');

// Return to Preview, open, then simulate BFCache pagehide -> aborts immediately.
views.activate('preview');
assert.equal(drawer.setOpen(true), true);
assert.equal(signals.length, 3);
assert.equal(signals[2].aborted, false);

bfcacheHidden = true;
announceVisibility();
assert.equal(signals[2].aborted, true, 'BFCache pagehide must abort active camera fetch');
assert.equal(activeTimers, 0);

// Simulate pageshow + visibilitychange hide.
bfcacheHidden = false;
announceVisibility();
assert.equal(signals.length, 4);
assert.equal(signals[3].aborted, false);

hiddenDoc = true;
announceVisibility();
assert.equal(signals[3].aborted, true, 'document hidden must abort active camera fetch');
assert.equal(activeTimers, 0);

// Dispose while open restores DOM nodes cleanly and tears down listeners.
hiddenDoc = false;
announceVisibility();
drawer.dispose();
assert.equal(cameraHost.parentElement, cameraDetails, 'dispose must restore reparented camera host');
assert.equal(jobHost.parentElement, printerPanel, 'dispose must restore reparented job host');
assert.equal(doc.querySelector('[data-workspace-printer-drawer="true"]'), null);

unsubViews();
cameraPanel.dispose();
statusBar.dispose();
views.dispose();
dom.window.close();
console.log('workspace-printer-drawer: reparenting, single poller, tab auto-close, AbortSignal, and dispose verified.');
