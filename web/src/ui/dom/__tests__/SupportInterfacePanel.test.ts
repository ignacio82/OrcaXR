import assert from 'node:assert/strict';
// @ts-expect-error -- jsdom 29 has no bundled declaration file; production code remains DOM-native.
import { JSDOM } from 'jsdom';

import type { SupportInterfacePlanReport, SupportInterfacePort } from '../../../project/supports/supportInterface';
import { SupportInterfacePanel } from '../SupportInterfacePanel';

let passed = 0;
function test(name: string, run: () => void): void {
  run();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

function makeReport(overrides: Partial<SupportInterfacePlanReport> = {}): SupportInterfacePlanReport {
  return {
    status: 'off',
    customized: false,
    hardwareClass: 'multiHeadToolchanger',
    groups: [
      {
        polymerFamily: 'PLA',
        objectIds: ['obj-1'],
        candidates: [
          {
            slot: 2,
            filamentId: 'fil-2',
            source: 'inProject',
            adoptable: true,
            materialFamily: 'Support for PLA',
            displayName: 'Snapmaker Breakaway Support For PLA',
            removalMethod: 'peelOff',
            priority: 1,
          },
          {
            slot: 3,
            source: 'printerUnsynced',
            adoptable: true,
            matchedPresetId: 'Snapmaker PETG @U1',
            materialFamily: 'PETG',
            displayName: 'PETG',
            removalMethod: 'peelOff',
            priority: 2,
          },
        ],
      },
    ],
    skippedObjects: [],
    eligibleUncoveredCount: 0,
    warnings: [],
    conflicts: [],
    impactCodes: [],
    ...overrides,
  };
}

function withDom(fn: (doc: Document, win: Window) => void, dir: 'ltr' | 'rtl' = 'ltr'): void {
  const dom = new JSDOM(`<!doctype html><html dir="${dir}"><body><div id="host"></div></body></html>`);
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  (globalThis as unknown as { document: Document }).document = dom.window.document;
  (globalThis as unknown as { window: Window }).window = dom.window as unknown as Window;
  try {
    fn(dom.window.document, dom.window as unknown as Window);
  } finally {
    (globalThis as unknown as { document: Document }).document = prevDoc;
    (globalThis as unknown as { window: Window }).window = prevWin;
    dom.window.close();
  }
}

function makePort(initial: SupportInterfacePlanReport, standardOn = false) {
  let report = initial;
  const listeners = new Set<() => void>();
  const calls: string[] = [];
  const port: SupportInterfacePort = {
    getReport: () => report,
    isBusy: () => false,
    isStandardSupportsEnabled: () => standardOn,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh: async () => report,
    setSupportsOff: async () => {
      calls.push('off');
      return true;
    },
    setStandardSupports: async () => {
      calls.push('standard');
      return true;
    },
    applyEasyRelease: async (opts) => {
      calls.push(`apply:${opts?.candidateSlot ?? 'auto'}:${opts?.polymerFamily ?? 'all'}`);
      return true;
    },
    fixConflict: async (code) => {
      calls.push(`fix:${code}`);
      return true;
    },
  };
  return {
    port,
    calls,
    setReport: (next: SupportInterfacePlanReport) => {
      report = next;
      for (const l of listeners) l();
    },
  };
}

test('renders all six statuses cleanly with plain-language copy and zero raw libslic3r keys', () => {
  const statuses: SupportInterfacePlanReport[] = [
    makeReport({ status: 'emptyPlate', groups: [] }),
    makeReport({ status: 'unavailable', hardwareClass: 'unsupportedHardware', groups: [] }),
    makeReport({ status: 'off' }),
    makeReport({
      status: 'active',
      customized: true,
      groups: [
        {
          ...makeReport().groups[0]!,
          activeSlot: 2,
        },
      ],
      warnings: [{ code: 'BedTempVentingAdvisory', severity: 'warning', objectIds: [] }],
    }),
    makeReport({
      status: 'partial',
      eligibleUncoveredCount: 2,
      skippedObjects: [{ objectId: 'obj-2', reasonCode: 'PaintedMultiMaterial', polymers: ['PLA', 'PETG'] }],
    }),
    makeReport({
      status: 'conflict',
      conflicts: [
        { code: 'RaftWeldConflict', severity: 'error', objectIds: [] },
        { code: 'WaveOverhangsConflict', severity: 'error', objectIds: [] },
      ],
    }),
  ];

  withDom((doc) => {
    const host = doc.getElementById('host')!;
    const harness = makePort(statuses[0]!);
    const panel = new SupportInterfacePanel(host, harness.port);
    panel.mount();

    for (const report of statuses) {
      harness.setReport(report);
      const text = host.textContent ?? '';
      assert.ok(!text.includes('support_interface_filament'), 'never leak raw libslic3r keys');
      assert.ok(!text.includes('support_top_z_distance'), 'never leak raw libslic3r keys');
      assert.equal(
        host.querySelector('[data-support-interface-panel]')?.getAttribute('data-support-status'),
        report.status,
      );
    }

    // Conflict buttons trigger exact fixes
    (host.querySelector('[data-support-fix="RaftWeldConflict"]') as HTMLButtonElement).click();
    (host.querySelector('[data-support-fix="WaveOverhangsConflict"]') as HTMLButtonElement).click();
    assert.deepEqual(harness.calls, ['fix:RaftWeldConflict', 'fix:WaveOverhangsConflict']);
    panel.dispose();
  });
});

test('supports keyboard ArrowRight navigation across radio modes and inline candidate selection', () => {
  withDom((doc, win) => {
    const host = doc.getElementById('host')!;
    const harness = makePort(makeReport({ status: 'off' }), false);
    const panel = new SupportInterfacePanel(host, harness.port);
    panel.mount();

    const radioGroup = host.querySelector('[role="radiogroup"]')!;
    const offBtn = host.querySelector('[data-support-mode="off"]') as HTMLButtonElement;
    offBtn.focus();
    const WinKeyboardEvent = (win as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent;
    radioGroup.dispatchEvent(new WinKeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    assert.ok(harness.calls.includes('standard'));

    const head3Chip = host.querySelector('[data-support-candidate-slot="3"]') as HTMLButtonElement;
    assert.ok(head3Chip.textContent?.includes('On printer - Head 3 (adds to project)'));
    head3Chip.click();
    assert.ok(harness.calls.includes('apply:3:PLA'));
    panel.dispose();
  });
});

test('partial banner appears only when eligibleUncoveredCount > 0 and uses logical RTL properties', () => {
  withDom((doc) => {
    const host = doc.getElementById('host')!;
    const harness = makePort(makeReport({ status: 'partial', eligibleUncoveredCount: 0 }));
    const panel = new SupportInterfacePanel(host, harness.port);
    panel.mount();
    assert.equal(host.querySelector('[data-support-partial-action]'), null);

    harness.setReport(makeReport({ status: 'partial', eligibleUncoveredCount: 1 }));
    const banner = host.querySelector('[data-support-partial-action]') as HTMLElement | null;
    assert.ok(banner);
    assert.ok(!banner.style.cssText.includes('border-left'), 'must use logical border-inline-start for RTL');
    (banner.querySelector('button') as HTMLButtonElement).click();
    assert.deepEqual(harness.calls, ['apply:auto:all']);
    panel.dispose();
  }, 'rtl');
});

console.log(`SupportInterfacePanel tests: ${passed} passed`);
