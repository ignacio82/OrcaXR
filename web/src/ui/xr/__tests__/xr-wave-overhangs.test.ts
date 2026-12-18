/**
 * The headset's Wave overhangs panel: progressive disclosure, sentinel-safe
 * chips, explicit choice buttons, inline help, and visible errors.
 */
import assert from 'node:assert/strict';
import { buildRegistry } from '../../../actions/catalog';
import { WAVE_OVERHANG_OPTIONS, waveOption, type WaveOverhangsProjectSnapshot } from '../../../settings/waveOverhangs';
import { hasIcon } from '../../icons';
import { entryForWaveOption } from '../XrImmersiveShell';
import { xrInspectorPanels } from '../XrPanels';
import { XrShellState } from '../XrShellState';
import { renderXrWaveOverhangsPanel, type XrWaveOverhangsPanelContext } from '../XrWaveOverhangsPanel';
import { createFakeXrUi, FakePanel } from './fakeXrUi';

let passed = 0;
function test(name: string, run: () => void): void {
  run();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

const ui = createFakeXrUi();

function snapshotOf(
  overrides: Record<string, unknown>,
  inheritedConfig: Record<string, unknown> = {},
  extra: Partial<WaveOverhangsProjectSnapshot> = {},
): WaveOverhangsProjectSnapshot {
  return {
    inheritedConfig,
    overrides,
    effectiveConfig: { ...inheritedConfig, ...overrides },
    guard: { sourceRevision: 4, sourceHash: 'h4' },
    ...extra,
  };
}

function draw(snapshot: WaveOverhangsProjectSnapshot | null, extraCtx: Partial<XrWaveOverhangsPanelContext> = {}) {
  const root = new FakePanel({});
  const applied: Record<string, unknown>[] = [];
  const edits: { key: string; current: number }[] = [];
  const errors: (string | null)[] = [];
  let advancedToggled = 0;
  let aboutToggled = 0;
  const helpToggled: string[] = [];
  const render = renderXrWaveOverhangsPanel(ui, root, {
    snapshot,
    onApply: (next) => applied.push(next),
    onEditValue: (option, current) => edits.push({ key: option.key, current }),
    onToggleAdvanced: () => {
      advancedToggled += 1;
    },
    onToggleAbout: () => {
      aboutToggled += 1;
    },
    onToggleHelp: (key) => helpToggled.push(key),
    onError: (msg) => errors.push(msg),
    ...extraCtx,
  });
  /** The row whose label reads `label`. */
  const row = (label: string) => {
    const found = root.panels().find((panel) => panel.props.minHeight === 40 && panel.labels()[0] === label);
    assert.ok(found, `a row reads ${label}`);
    return found;
  };
  return {
    root,
    render,
    applied,
    edits,
    errors,
    helpToggled,
    get advancedToggled() {
      return advancedToggled;
    },
    get aboutToggled() {
      return aboutToggled;
    },
    row,
  };
}

test('the inspector offers Wave overhangs beside Settings, with its own icon', () => {
  const panels = xrInspectorPanels(buildRegistry());
  const ids = panels.map((panel) => panel.id);
  assert.deepEqual(ids.slice(0, 3), ['objects', 'settings', 'wave-overhangs']);
  const wave = panels.find((panel) => panel.id === 'wave-overhangs')!;
  assert.equal(wave.label, 'Wave overhangs');
  assert.equal(hasIcon(wave.icon), true, 'a drawn glyph, not the neutral fallback');
});

test('with no project the panel says so', () => {
  const view = draw(null);
  assert.deepEqual(view.render.keys, []);
  assert.ok(view.root.labels().includes('No project open.'));
});

test('off: the master switch alone, and pressing it turns waves on', () => {
  const view = draw(snapshotOf({ layer_height: '0.2' }));
  assert.deepEqual(view.render.keys, ['wave_overhangs']);
  assert.ok(view.root.labels().includes('EXPERIMENTAL'));
  assert.equal(view.root.findButton('Reset'), undefined, 'nothing to reset');
  view.row('Use wave overhangs (Experimental)').buttons().at(-1)!.click();
  assert.deepEqual(view.applied, [{ layer_height: '0.2', wave_overhangs: '1' }]);
});

test('on: 6 static Essential controls shown while Advanced starts collapsed', () => {
  const view = draw(snapshotOf({ wave_overhangs: '1' }));
  const expectedEssential = [
    'wave_overhangs',
    ...WAVE_OVERHANG_OPTIONS.filter((o) => o.disclosureTier === 'essential').map((o) => o.key),
  ];
  assert.deepEqual(view.render.keys, expectedEssential);
  const advBtn = view.root.findButton('Advanced');
  assert.ok(advBtn, 'Advanced toggle button present');
  advBtn.click();
  assert.equal(view.advancedToggled, 1);

  const speed = view.row('Print speed');
  assert.ok(speed.labels().includes('2 mm/s'), 'engine default');
  assert.ok(speed.labels().includes('engine default'));
});

test('Advanced expanded shows upstream groups and modified badge count; Compat only shows when overridden', () => {
  const view = draw(
    snapshotOf({ wave_overhangs: '1', wave_overhang_travel_speed: '50', wave_overhang_min_angle: '45' }),
    { advancedOpen: true },
  );
  assert.ok(view.root.findButton('Advanced (1 modified)'), 'shows modified count');
  for (const heading of [
    'DETECTION',
    'PATTERN',
    'CORNER REINFORCEMENT',
    'MOTION',
    'COOLING',
    'FLOOR LAYERS',
    'DEBUG',
    'COMPATIBILITY (INACTIVE)',
  ]) {
    assert.ok(view.root.labels().includes(heading), heading);
  }
  assert.ok(view.render.keys.includes('wave_overhang_min_angle'));
  assert.equal(view.render.keys.includes('wave_overhang_seam_mode'), false, 'untouched compat key omitted');
});

test('passthrough options show Auto / Normal vs Custom chips and nozzle_temp uses safe initial', () => {
  const view = draw(
    snapshotOf({ wave_overhangs: '1' }, { nozzle_temperature: ['220'], nozzle_temperature_range_low: ['195'] }),
    { advancedOpen: true },
  );
  const tempRow = view.row('Nozzle temperature');
  assert.ok(tempRow.findButton('Auto / Normal'));
  assert.ok(tempRow.findButton('Custom'));
  tempRow.findButton('Custom')!.click();
  assert.deepEqual(view.applied.at(-1), { wave_overhangs: '1', wave_overhang_nozzle_temp: '205' });
});

test('arrows step inside the engine bounds and commit the engine wire form', () => {
  const view = draw(snapshotOf({ wave_overhangs: '1' }));
  const speed = view.row('Print speed');
  const buttons = speed.buttons();
  // buttons: [?, minus, readout, plus]
  buttons.at(-1)!.click();
  assert.deepEqual(view.applied.at(-1), { wave_overhangs: '1', wave_overhang_print_speed: '2.5' });
  buttons[1]!.click();
  assert.deepEqual(view.applied.at(-1), { wave_overhangs: '1', wave_overhang_print_speed: '1.5' });
});

test('the readout opens the keypad with the option’s bounds', () => {
  const view = draw(snapshotOf({ wave_overhangs: '1', wave_overhang_fan_speed: '80' }), { advancedOpen: true });
  view.row('Fan speed').findButton('80 %')!.click();
  assert.deepEqual(view.edits, [{ key: 'wave_overhang_fan_speed', current: 80 }]);
  const entry = entryForWaveOption(waveOption('wave_overhang_fan_speed')!, 80);
  assert.deepEqual(entry, {
    target: { kind: 'wave-setting', key: 'wave_overhang_fan_speed' },
    layout: 'keypad',
    title: 'Fan speed',
    initial: '80',
    unit: '%',
    minimum: 0,
    maximum: 100,
    integer: true,
  });
  assert.equal(entryForWaveOption(waveOption('wave_overhang_line_spacing')!, 0.35).integer, false);
});

test('XrShellState tracks wave UI-transient disclosure, help, and error state', () => {
  const changes: string[] = [];
  const state = new XrShellState((change) => changes.push(change));
  assert.equal(state.waveAdvancedOpen, false);
  state.toggleWaveAdvanced();
  assert.equal(state.waveAdvancedOpen, true);
  state.toggleWaveHelp('wave_overhang_print_speed');
  assert.equal(state.waveHelpKey, 'wave_overhang_print_speed');
  state.toggleWaveHelp('wave_overhang_print_speed');
  assert.equal(state.waveHelpKey, null);
  state.setWaveError('Enter a number.');
  assert.equal(state.waveError, 'Enter a number.');
  assert.ok(changes.every((c) => c === 'inspector'));
  state.beginEntry(entryForWaveOption(waveOption('wave_overhang_fan_speed')!, 80));
  assert.deepEqual(state.commitEntry('60'), { kind: 'wave-setting', key: 'wave_overhang_fan_speed' });
  assert.equal(state.overlay.kind, 'none');
});

test('choices render explicit inline buttons (no chevron), inline ? toggles help, and inert keys stay disabled', () => {
  const view = draw(snapshotOf({ wave_overhangs: '1', wave_overhang_seam_mode: 'aligned' }), {
    advancedOpen: true,
    helpKey: 'wave_overhang_pattern',
  });
  const pattern = view.row('Pattern');
  assert.equal(pattern.findButton('Smart ⌄'), undefined, 'misleading chevron removed');
  assert.ok(pattern.findButton('Smart'));
  assert.ok(pattern.findButton('Monotonic'));
  assert.ok(pattern.findButton('Zigzag'));
  pattern.findButton('Zigzag')!.click();
  assert.deepEqual(view.applied.at(-1), {
    wave_overhangs: '1',
    wave_overhang_seam_mode: 'aligned',
    wave_overhang_pattern: 'zigzag',
  });
  assert.ok(
    pattern.labels().some((l) => /Smart starts each line/.test(l)),
    'inline help text shown for active helpKey',
  );
  pattern.findButton('?')!.click();
  assert.deepEqual(view.helpToggled, ['wave_overhang_pattern']);

  const count = view.applied.length;
  view.row('Seam mode').findButton('Random')!.click();
  assert.equal(view.applied.length, count, 'inert compat options do not commit');
});

test('inline error banner displays error message and dismisses cleanly', () => {
  const view = draw(snapshotOf({ wave_overhangs: '1' }), { errorMessage: 'Out of range' });
  assert.ok(view.root.labels().includes('Out of range'));
  view.root.findButton('Dismiss')!.click();
  assert.deepEqual(view.errors, [null]);
});

test('overrides can be cleared one at a time or all at once', () => {
  const view = draw(
    snapshotOf({ wave_overhangs: '1', wave_overhang_fan_speed: '80', wave_overhang_algorithm: 'kaiser' }),
    { advancedOpen: true },
  );
  const fan = view.row('Fan speed');
  assert.ok(fan.labels().includes('set here'));
  fan.buttons().at(-1)!.click();
  assert.deepEqual(view.applied.at(-1), { wave_overhangs: '1', wave_overhang_algorithm: 'kaiser' });
  view.root.findButton('Reset')!.click();
  assert.deepEqual(view.applied.at(-1), {}, 'reset drops every wave key, retired ones included');
});

test('notices and suggestions appear with their fixes', () => {
  const view = draw(
    snapshotOf(
      { wave_overhangs: '1', wave_overhang_algorithm: 'kaiser' },
      { detect_overhang_wall: '0', filament_type: ['PETG'], nozzle_diameter: ['0.6'] },
    ),
  );
  const labels = view.root.labels();
  assert.ok(labels.some((text) => text.startsWith('Detect overhang walls is off')));
  assert.ok(labels.some((text) => /found PETG much more likely to delaminate or warp/.test(text)));
  assert.ok(labels.some((text) => /1 setting from another wave-overhang version/.test(text)));
  view.root.findButton('Turn it on')!.click();
  assert.equal(view.applied.at(-1)!.detect_overhang_wall, '1');
  view.root.findButton('Remove them')!.click();
  assert.deepEqual(view.applied.at(-1), { wave_overhangs: '1' });
  view.row('Wave flow (plastic per mm of line)').findButton('Use 0.34')!.click();
  assert.equal(view.applied.at(-1)!.wave_overhang_flow_mm3_per_mm, '0.34');
});

test('nothing commits while the project is busy', () => {
  const view = draw(snapshotOf({ wave_overhangs: '1', wave_overhang_fan_speed: '80' }, {}, { busy: true }));
  for (const button of view.root.buttons()) button.click();
  assert.deepEqual(view.applied, []);
  assert.deepEqual(view.edits, []);
});

console.log(`${passed} XR wave-overhang panel checks passed`);
