import assert from 'node:assert/strict';
// @ts-expect-error -- jsdom 29 has no bundled declaration file; production code remains DOM-native.
import { JSDOM } from 'jsdom';
import { SupportInterfacePanel } from '../SupportInterfacePanel';
import {
  PLANNER_UNAVAILABLE_SUPPORT_REPORT,
  type SupportInterfacePort,
} from '../../../project/supports/supportInterface';
import type {
  ShortPrimeTowerEvaluation,
  ShortPrimeTowerPort,
  ShortPrimeTowerVerification,
} from '../../../project/objects/shortPrimeTower';
import type { PlateId } from '../../../project/domain/ids';

async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  console.log(`  ✓ ${name}`);
}

function makeSupportPort(active = false): SupportInterfacePort {
  return {
    getReport: () => ({
      ...PLANNER_UNAVAILABLE_SUPPORT_REPORT,
      status: active ? 'active' : 'off',
    }),
    isBusy: () => false,
    isStandardSupportsEnabled: () => false,
    subscribe: () => () => {},
    refresh: async () => PLANNER_UNAVAILABLE_SUPPORT_REPORT,
    setSupportsOff: async () => true,
    setStandardSupports: async () => true,
    applyEasyRelease: async () => true,
    fixConflict: async () => true,
  };
}

function makeShortTowerPort(evaluation: ShortPrimeTowerEvaluation, failure: ShortPrimeTowerVerification | null = null) {
  const calls: string[] = [];
  const port: ShortPrimeTowerPort = {
    getEvaluation: () => evaluation,
    getLastVerificationFailure: () => failure,
    getBlockingObjectLabel: (id) => (id === 'obj:tall' ? 'Tall Cantilever' : undefined),
    isBusy: () => false,
    subscribe: () => () => {},
    refresh: async () => evaluation,
    enable: async () => {
      calls.push('enable');
      return { ok: true, evaluation };
    },
    disable: async () => {
      calls.push('disable');
      return { ok: true, evaluation };
    },
    retryAnotherCornerAndReslice: async () => {
      calls.push('retry');
      return true;
    },
    showCollision: () => {
      calls.push('showCollision');
    },
  };
  return { port, calls };
}

await test('renders unavailable diagnostic panel with disabled toggle and blocking part name', () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>');
  globalThis.document = dom.window.document as unknown as Document;
  const host = dom.window.document.getElementById('host') as HTMLElement;

  const { port } = makeShortTowerPort({
    status: 'blocked',
    plateId: 'plate:1' as PlateId,
    blockingObjectIds: ['obj:tall'],
    clearanceDeficitMm: 14.5,
  });

  const panel = new SupportInterfacePanel(host, makeSupportPort(false), port);
  panel.mount();

  const toggle = host.querySelector<HTMLButtonElement>('[data-short-prime-tower-toggle]')!;
  assert.equal(toggle.disabled, true);
  assert.equal(toggle.getAttribute('aria-checked'), 'false');

  const diag = host.querySelector<HTMLElement>('[data-short-prime-tower-diagnostic]')!;
  assert.ok(diag.textContent?.includes('Tall Cantilever'));
  assert.ok(diag.textContent?.includes('14.5 mm'));
  panel.dispose();
});

await test('renders Easy-Release shortcut chip and CUJ 5 post-slice verification recovery actions', () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>');
  globalThis.document = dom.window.document as unknown as Document;
  const host = dom.window.document.getElementById('host') as HTMLElement;

  const { port, calls } = makeShortTowerPort(
    {
      status: 'availableWithRelocation',
      plateId: 'plate:1' as PlateId,
      blockingObjectIds: [],
    },
    {
      enabled: true,
      status: 'blocked',
      gcodeOutputHash: 'sha256:abc',
      witness: {
        lineNumber: 420,
        failureMode: 'toolheadShroud',
        nozzleXyzMm: [25, 25, 0.4],
        obstacleXyzMm: [40, 25, 35],
        requiredClearanceMm: 35,
        actualClearanceMm: 0.4,
      },
    },
  );

  const panel = new SupportInterfacePanel(host, makeSupportPort(true), port);
  panel.mount();

  const chip = host.querySelector<HTMLButtonElement>('[data-short-prime-tower-shortcut-chip]')!;
  assert.ok(chip, 'shortcut chip should appear when Easy-Release is active and Short Prime Tower is available');
  chip.click();
  assert.deepEqual(calls, ['enable']);

  const retryBtn = host.querySelector<HTMLButtonElement>('[data-short-prime-tower-retry-corner]')!;
  const showBtn = host.querySelector<HTMLButtonElement>('[data-short-prime-tower-witness-focus]')!;
  const fullBtn = host.querySelector<HTMLButtonElement>('[data-short-prime-tower-fallback-full]')!;
  retryBtn.click();
  showBtn.click();
  fullBtn.click();
  assert.deepEqual(calls, ['enable', 'retry', 'showCollision', 'disable']);
  panel.dispose();
});
