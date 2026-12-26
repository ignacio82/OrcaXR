import assert from 'node:assert/strict';

import type { ScopedStepperView } from '../../../settings/editor/scopedStepper';
import type { SupportInterfacePlanReport, SupportInterfacePort } from '../../../project/supports/supportInterface';
import { renderXrSettingsPanel } from '../XrSettingsPanel';
import { createFakeXrUi, FakePanel } from './fakeXrUi';

let passed = 0;
function test(name: string, run: () => void): void {
  run();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

const ui = createFakeXrUi();
const readyView: ScopedStepperView = {
  status: 'ready',
  scope: 'project',
  targetLabel: 'Project',
  targetIndex: 0,
  targetCount: 1,
  rows: [],
  unavailable: 0,
};

function makePort(report: SupportInterfacePlanReport, standardOn = false) {
  const calls: string[] = [];
  const port: SupportInterfacePort = {
    getReport: () => report,
    isBusy: () => false,
    isStandardSupportsEnabled: () => standardOn,
    subscribe: () => () => {},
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
      calls.push(`apply:${opts?.candidateSlot ?? 'auto'}`);
      return true;
    },
    fixConflict: async (code) => {
      calls.push(`fix:${code}`);
      return true;
    },
  };
  return { port, calls };
}

test('XR Settings panel renders Quick Supports section across active, partial, and conflict states', () => {
  const { port, calls } = makePort({
    status: 'conflict',
    customized: true,
    hardwareClass: 'multiHeadToolchanger',
    groups: [
      {
        polymerFamily: 'PLA',
        activeSlot: 2,
        objectIds: ['o1'],
        candidates: [
          {
            slot: 2,
            filamentId: 'f2',
            source: 'inProject',
            adoptable: true,
            materialFamily: 'PETG',
            displayName: 'Snapmaker PETG',
            removalMethod: 'peelOff',
            priority: 2,
          },
        ],
      },
    ],
    skippedObjects: [],
    eligibleUncoveredCount: 0,
    warnings: [{ code: 'BedTempVentingAdvisory', severity: 'warning', objectIds: [] }],
    conflicts: [{ code: 'RaftWeldConflict', severity: 'error', objectIds: [] }],
    impactCodes: [],
  });

  const root = new FakePanel({});
  renderXrSettingsPanel(ui, root, {
    view: readyView,
    search: '',
    supportInterface: port,
    onCycleTarget: () => {},
    onEditSearch: () => {},
    onStep: () => {},
    onSetValue: () => {},
    onEditValue: () => {},
  });

  const labels = root.labels();
  assert.ok(labels.includes('QUICK SUPPORTS'));
  assert.ok(labels.includes('Customized'));
  assert.ok(labels.some((l) => l.includes('Head 2 - Snapmaker PETG')));
  assert.ok(labels.some((l) => l.includes('Disable raft')));

  const disableRaftBtn = root.buttons().find((b) => b.labels().includes('Disable raft'));
  assert.ok(disableRaftBtn);
  disableRaftBtn.click();
  assert.deepEqual(calls, ['fix:RaftWeldConflict']);
});

test('XR Settings panel renders Apply to remaining parts only when eligibleUncoveredCount > 0', () => {
  const { port, calls } = makePort({
    status: 'partial',
    customized: false,
    hardwareClass: 'multiHeadToolchanger',
    groups: [],
    skippedObjects: [],
    eligibleUncoveredCount: 2,
    warnings: [],
    conflicts: [],
    impactCodes: [],
  });

  const root = new FakePanel({});
  renderXrSettingsPanel(ui, root, {
    view: readyView,
    search: '',
    supportInterface: port,
    onCycleTarget: () => {},
    onEditSearch: () => {},
    onStep: () => {},
    onSetValue: () => {},
    onEditValue: () => {},
  });

  const btn = root.buttons().find((b) => b.labels().includes('Apply to remaining parts'));
  assert.ok(btn);
  btn.click();
  assert.deepEqual(calls, ['apply:auto']);
});

console.log(`xr-support-interface tests: ${passed} passed`);
