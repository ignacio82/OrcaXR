import assert from 'node:assert/strict';
// @ts-expect-error -- jsdom 29 has no bundled declaration file.
import { JSDOM } from 'jsdom';
import { resetPreferences, type KeyValueStorage } from '../../../settings/Preferences';
import { GcodePreviewPanel, type GcodePreviewPanelState } from '../GcodePreviewPanel';

function memoryStorage(): KeyValueStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

const dom = new JSDOM('<div id="host"></div>');
const doc = dom.window.document;
const host = doc.getElementById('host')!;
const storage = memoryStorage();

const state: GcodePreviewPanelState = {
  active: true,
  source: { kind: 'slice', name: 'benchy.gcode' },
  view: {
    mode: 'FeatureType',
    layerRange: [0, 10],
    singleLayer: false,
    moveVisibility: {
      extrude: true,
      travel: false,
      retract: false,
      unretract: false,
      wipe: false,
    },
  },
  layerBounds: [0, 10],
  modes: [{ id: 'FeatureType', label: 'Feature type', unit: null }],
  moveFilters: [{ id: 'extrude', label: 'Extrusion' }],
  legend: [],
  limitations: [],
  ticks: [],
  summary: {
    estimatedSeconds: 9000,
    totalWeightG: 42.5,
    totalCost: 1.25,
    layerCount: 10,
    toolChanges: 0,
    perTool: [],
    empty: false,
  },
};

const panel = new GcodePreviewPanel(host, {
  getState: () => state,
  onUpdateView: () => {},
  energyStorage: storage,
});
panel.mount();

// Filament cost and unavailable energy appear as separate lines initially.
assert.equal(host.querySelector('[data-preview-summary-filament-cost]')?.textContent, 'Filament cost: 1.25');
assert.match(host.querySelector('[data-preview-summary-energy-text]')?.textContent ?? '', /unavailable/i);

// Open inline editor, click Snapmaker U1 180 W preset, enter 0.18 USD, and save.
host.querySelector<HTMLButtonElement>('[data-preview-energy-edit]')!.click();
assert.ok(host.querySelector('[data-preview-energy-editor]'));

host.querySelector<HTMLButtonElement>('[data-preview-energy-preset="snapmaker-u1"]')!.click();
const wattsInput = host.querySelector<HTMLInputElement>('[data-preview-energy-watts]')!;
assert.equal(wattsInput.value, '180');

host.querySelector<HTMLInputElement>('[data-preview-energy-rate]')!.value = '0.18';
host.querySelector<HTMLInputElement>('[data-preview-energy-currency]')!.value = 'USD';
host.querySelector<HTMLButtonElement>('[data-preview-energy-save]')!.click();

assert.equal(host.querySelector('[data-preview-energy-editor]'), null, 'editor closes after save');
assert.equal(
  host.querySelector('[data-preview-summary-energy-text]')?.textContent,
  'Est. 0.45 kWh · 0.08 USD (@ 180 W)',
);

// Global resetPreferences() refreshes the summary back to unavailable automatically.
resetPreferences(storage);
assert.match(host.querySelector('[data-preview-summary-energy-text]')?.textContent ?? '', /unavailable/i);

panel.dispose();
dom.window.close();
console.log('gcode-preview-energy: filament cost, inline editor, quick-fill preset, and reset refresh verified.');
