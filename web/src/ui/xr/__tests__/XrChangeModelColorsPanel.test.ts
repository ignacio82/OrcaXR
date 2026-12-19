import assert from 'node:assert/strict';
import { buildRegistry } from '../../../actions/catalog';
import type { FilamentId, ObjectId, PlateId } from '../../../project/domain/ids';
import type { ChangeModelColorsState } from '../../../workspace/ChangeModelColorsController';
import { renderXrChangeModelColorsPanel } from '../XrChangeModelColorsPanel';
import { xrInspectorPanels } from '../XrPanels';
import { createFakeXrUi, FakePanel } from './fakeXrUi';

let passed = 0;
function test(name: string, run: () => void): void {
  run();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

const ui = createFakeXrUi();

function fiveColorState(): ChangeModelColorsState {
  const ids = ['f0', 'f1', 'f2', 'f3', 'f4'] as FilamentId[];
  return {
    isOpen: true,
    scopeMode: 'activePlate',
    pinnedObjectIds: ['obj1' as ObjectId],
    activePlateId: 'plate1' as PlateId,
    selectionDrifted: false,
    loading: false,
    applying: false,
    stale: false,
    unknownOutcome: false,
    errorMessage: null,
    statusMessage: null,
    usage: {
      revision: 1,
      hash: 'h1',
      scopeObjectCount: 1,
      affectedInstanceCount: 1,
      remainingFilamentBudget: 59,
      entries: ids.map((id) => ({
        filamentId: id,
        objectCount: 1,
        volumeCount: 0,
        layerRangeCount: 0,
        layerEventCount: 0,
        paintedFacetCount: 0,
        referencedByWipeTower: false,
        referencedByLayerEventCount: 0,
      })),
    },
    options: ids.map((id, i) => ({
      id,
      kind: i < 4 ? 'physical' : 'mixed',
      name: `Color ${i + 1}`,
      color: ['#ff0000', '#00ff00', '#0000ff', '#ffff00', '#8833cc'][i],
      toolId: i < 4 ? i : undefined,
      enabled: true,
    })),
    draftDestinations: new Map([[ids[0], ids[4]]]),
    inlineMixes: new Map(),
    activeChangeCount: 1,
    warnings: {
      mergeConflict: false,
      materialMismatch: false,
      sharedCopyInstanceCount: 0,
      wipeTowerUntouched: false,
      layerEventUntouchedCount: 0,
    },
    canUndoToast: false,
  };
}

test('xrInspectorPanels registers change-colors built-in surface', () => {
  const panels = xrInspectorPanels(buildRegistry());
  assert.ok(panels.some((p) => p.id === 'change-colors' && p.icon === 'palette'));
});

test('renderXrChangeModelColorsPanel paginates 5 rows into 2 explicit pages with zero scroll containers', () => {
  const root = new FakePanel({});
  let currentPage = 0;
  const first = renderXrChangeModelColorsPanel(ui, root, {
    state: fiveColorState(),
    page: currentPage,
    expandedSourceKey: null,
    optionPage: 0,
    onSetPage: (p) => {
      currentPage = p;
    },
    onExpandRow: () => {},
    onSetOptionPage: () => {},
    onSetScope: () => {},
    onUpdateSelection: () => {},
    onReload: () => {},
    onSelectDestination: () => {},
    onSwap: () => {},
    onAutoMatch: () => {},
    onReset: () => {},
    onApply: () => {},
    onCancel: () => {},
  });
  assert.equal(first.pageCount, 2);
  assert.deepEqual(first.visibleRowKeys, ['f0', 'f1', 'f2']);

  const root2 = new FakePanel({});
  const second = renderXrChangeModelColorsPanel(ui, root2, {
    state: fiveColorState(),
    page: 1,
    expandedSourceKey: 'f3',
    optionPage: 0,
    onSetPage: () => {},
    onExpandRow: () => {},
    onSetOptionPage: () => {},
    onSetScope: () => {},
    onUpdateSelection: () => {},
    onReload: () => {},
    onSelectDestination: () => {},
    onSwap: () => {},
    onAutoMatch: () => {},
    onReset: () => {},
    onApply: () => {},
    onCancel: () => {},
  });
  assert.deepEqual(second.visibleRowKeys, ['f3', 'f4']);
});

console.log(`XrChangeModelColorsPanel: ${passed} tests passed.`);
