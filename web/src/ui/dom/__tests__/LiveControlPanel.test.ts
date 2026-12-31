import assert from 'node:assert/strict';
// @ts-expect-error -- jsdom 29 has no bundled declaration file.
import { JSDOM } from 'jsdom';
import { LiveControlPanel } from '../LiveControlPanel';
import type { LiveMachineControlCommand } from '../../../printer/PrinterSessionController';
import type { PrinterCapabilities, PrintJobSnapshot } from '../../../printer/PrintJobStatus';

const dom = new JSDOM('<!doctype html><div id="host"></div>');
const host = dom.window.document.getElementById('host')!;

let snapshot: PrintJobSnapshot | null = {
  state: 'printing',
  updatedAtMs: 1_000,
  currentLayer: 12,
  totalLayers: 80,
  speedFactor: 1.0,
  fanSpeed: 0.5,
  cavityLedOn: true,
  activePhysicalHead: 1,
  bed: { actualC: 59.8, targetC: 60 },
  heads: [
    { headIndex: 0, actualC: 215, targetC: 220, docking: 'parked', hasFilament: true, colorRgba: '#FF0000FF' },
    { headIndex: 1, actualC: 220, targetC: 220, docking: 'active', hasFilament: true, colorRgba: '#00FF00FF' },
    { headIndex: 2, actualC: 35, targetC: 0, docking: 'parked', hasFilament: false },
    { headIndex: 3, actualC: 34, targetC: 0, docking: 'parked', hasFilament: false },
  ],
};

let caps: PrinterCapabilities | null = {
  headCount: 4,
  hasMultiHead: true,
  hasU1ControlRpc: true,
  hasU1StartParameters: true,
  hasPauseAtLayer: true,
  cavityLedObject: 'led cavity_led',
  hasMotionReport: true,
  hasU1CameraMonitor: true,
  u1FirmwareTooOld: false,
};

const listeners = new Set<() => void>();
const submitted: LiveMachineControlCommand[] = [];
let resolvePending: (() => void) | undefined;

const panel = new LiveControlPanel(host, {
  getSnapshot: () => snapshot,
  getCapabilities: () => caps,
  subscribe: (fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  submitControl: (cmd) => {
    submitted.push(cmd);
    return new Promise<void>((resolve) => {
      resolvePending = resolve;
    });
  },
});

panel.mount();

// 4 head chips rendered, Head 2 marked active.
const chips = host.querySelectorAll<HTMLButtonElement>('[data-live-control-head-chip]');
assert.equal(chips.length, 4);
assert.equal(chips[1].dataset.headActive, 'true');
assert.equal(chips[0].dataset.headActive, 'false');

// Speed slider commits on change only (not input) and shows Pending until settled.
const speed = host.querySelector<HTMLInputElement>('[data-live-control-slider="speed"]')!;
speed.value = '150';
speed.dispatchEvent(new dom.window.Event('input'));
assert.equal(submitted.length, 0, 'input must not dispatch live control commands while dragging');
speed.dispatchEvent(new dom.window.Event('change'));
assert.deepEqual(submitted[0], { kind: 'setSpeedPercent', percent: 150 });
const speedPending = host.querySelector<HTMLElement>('[data-live-control-pending="speed"]')!;
assert.equal(speedPending.hidden, false);
resolvePending?.();
await Promise.resolve();
await Promise.resolve();
assert.equal(speedPending.hidden, true);

// Chamber light toggle visible & dispatches setCavityLight.
const light = host.querySelector<HTMLInputElement>('[data-live-control-light-toggle="true"]')!;
assert.equal(light.checked, true);
light.checked = false;
light.dispatchEvent(new dom.window.Event('change'));
assert.deepEqual(submitted[1], { kind: 'setCavityLight', on: false });
resolvePending?.();
await Promise.resolve();

// U1 < 2.2.0 firmware hint appears when flagged.
caps = { ...caps, u1FirmwareTooOld: true };
for (const l of listeners) l();
const hint = host.querySelector<HTMLElement>('[data-live-control-firmware-hint="true"]')!;
assert.equal(hint.hidden, false);

// Disconnecting hides the panel.
snapshot = null;
for (const l of listeners) l();
const root = host.querySelector<HTMLElement>('[data-live-control-panel="true"]')!;
assert.equal(root.hidden, true);

panel.dispose();
console.log(
  'LiveControlPanel: 4-head strip, commit-on-release sliders, Pending badge, LED toggle and U1 firmware hint pass.',
);
