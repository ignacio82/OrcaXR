import assert from 'node:assert/strict';

// @ts-expect-error -- jsdom 29 has no bundled declaration file; production code remains DOM-native.
import { JSDOM } from 'jsdom';

import { WAVE_OVERHANG_OPTIONS } from '../../../settings/waveOverhangs';
import {
  WaveOverhangsPanel,
  mountWaveOverhangsPanel,
  type WaveOverhangsPanelAdapter,
  type WaveOverhangsPanelState,
} from '../WaveOverhangsPanel';

let passed = 0;
async function test(name: string, run: () => void | Promise<void>): Promise<void> {
  await run();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

function stateOf(
  overrides: Record<string, unknown>,
  inheritedConfig: Record<string, unknown> = {},
  extra: Partial<WaveOverhangsPanelState> = {},
): WaveOverhangsPanelState {
  return {
    inheritedConfig,
    overrides,
    effectiveConfig: { ...inheritedConfig, ...overrides },
    guard: { sourceRevision: 7, sourceHash: 'hash-7' },
    ...extra,
  };
}

interface Applied {
  readonly next: Record<string, unknown>;
  readonly basis: WaveOverhangsPanelState;
}

function mount(initial: WaveOverhangsPanelState, adapterExtras: Partial<WaveOverhangsPanelAdapter> = {}) {
  const dom = new JSDOM('<!doctype html><html><body><main id="host"></main></body></html>', {
    url: 'https://example.test/',
  });
  const document = dom.window.document as Document;
  const host = document.querySelector<HTMLElement>('#host')!;
  let state = initial;
  const applied: Applied[] = [];
  const errors: unknown[] = [];
  const panel = new WaveOverhangsPanel(host, {
    getState: () => state,
    apply: (next, basis) => {
      applied.push({ next, basis });
    },
    onError: (error) => errors.push(error),
    ...adapterExtras,
  });
  panel.mount();
  const change = (element: HTMLInputElement | HTMLSelectElement) =>
    element.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  const isShown = (el: HTMLElement | null): boolean => {
    let cur: HTMLElement | null = el;
    while (cur && cur !== host) {
      if (cur.hidden) return false;
      cur = cur.parentElement;
    }
    return el !== null;
  };
  return {
    host,
    document,
    applied,
    errors,
    window: dom.window,
    change,
    isShown,
    row: (key: string) => host.querySelector<HTMLElement>(`[data-wave-key="${key}"]`),
    numberInput: (key: string) =>
      host.querySelector<HTMLInputElement>(`[data-wave-key="${key}"] input[type="number"]`)!,
    setState: (next: WaveOverhangsPanelState) => {
      state = next;
      panel.refresh();
    },
    dispose: () => panel.dispose(),
  };
}

await test('off: body stays hidden, only master switch and about section are visible, no reset without overrides', () => {
  const view = mount(stateOf({}));
  const master = view.host.querySelector<HTMLInputElement>('[data-wave-enable]')!;
  assert.equal(master.checked, false);
  assert.equal(view.host.querySelector<HTMLElement>('[data-wave-body]')!.hidden, true);
  assert.equal(view.host.querySelector<HTMLElement>('[data-wave-action="reset"]')!.hidden, true);
  assert.ok(view.host.querySelector('[data-wave-about]'));
  assert.match(view.host.textContent ?? '', /Experimental/);
  view.dispose();
});

await test('turning waves on commits one override map against the state it was read from', () => {
  const initial = stateOf({ layer_height: '0.2' });
  const view = mount(initial);
  const master = view.host.querySelector<HTMLInputElement>('[data-wave-enable]')!;
  master.checked = true;
  view.change(master);
  assert.equal(view.applied.length, 1);
  assert.deepEqual(view.applied[0]!.next, { layer_height: '0.2', wave_overhangs: '1' });
  assert.equal(view.applied[0]!.basis, initial, 'the guard travels with the basis');
  view.dispose();
});

await test('on: 6 static Essential controls visible, Advanced collapsed by default, Compat hidden when clean', () => {
  const view = mount(stateOf({ wave_overhangs: '1' }));
  assert.equal(view.host.querySelector<HTMLElement>('[data-wave-body]')!.hidden, false);
  const essentialKeys = [
    ...view.host.querySelectorAll<HTMLElement>('[data-wave-tier="essential"] [data-wave-key]'),
  ].map((node) => node.dataset.waveKey);
  const expectedEssential = WAVE_OVERHANG_OPTIONS.filter((o) => o.disclosureTier === 'essential').map((o) => o.key);
  assert.equal(essentialKeys.length, 6);
  assert.deepEqual(essentialKeys, expectedEssential);

  const adv = view.host.querySelector<HTMLDetailsElement>('[data-wave-advanced]')!;
  assert.equal(adv.open, false, 'Advanced starts collapsed');
  assert.equal(view.host.querySelector<HTMLElement>('[data-wave-advanced-badge]')!.hidden, true);

  const compat = view.host.querySelector<HTMLDetailsElement>('[data-wave-compat]')!;
  assert.equal(compat.hidden, true, 'Compatibility footer hidden when no inert keys are overridden');

  assert.equal(view.numberInput('wave_overhang_print_speed').value, '2', 'engine default');
  assert.equal(view.numberInput('wave_overhang_floor_layers').value, '2', 'engine default');
  assert.equal(view.row('wave_overhang_print_speed')!.dataset.waveSource, 'default');
  view.dispose();
});

await test('Advanced disclosure shows modified badge count and preserves open state and keyboard focus across refresh', () => {
  const view = mount(
    stateOf({ wave_overhangs: '1', wave_overhang_travel_speed: '50', wave_overhang_nozzle_temp: '195' }),
  );
  const badge = view.host.querySelector<HTMLElement>('[data-wave-advanced-badge]')!;
  assert.equal(badge.hidden, false);
  assert.equal(badge.textContent, '2 modified');

  const adv = view.host.querySelector<HTMLDetailsElement>('[data-wave-advanced]')!;
  adv.open = true;

  const speedInput = view.numberInput('wave_overhang_print_speed');
  speedInput.focus();
  assert.equal(view.document.activeElement, speedInput);

  // Refresh with a new state — same DOM element must remain attached and focused!
  view.setState(stateOf({ wave_overhangs: '1', wave_overhang_print_speed: '1.8', wave_overhang_travel_speed: '50' }));
  assert.equal(view.numberInput('wave_overhang_print_speed'), speedInput, 'input element identity preserved');
  assert.equal(view.document.activeElement, speedInput, 'keyboard focus survives refresh');
  assert.equal(adv.open, true, 'Advanced open state survives refresh');
  assert.equal(badge.textContent, '1 modified');
  view.dispose();
});

await test('each row says where its value comes from, and an override can be cleared on its own', () => {
  const view = mount(
    stateOf({ wave_overhangs: '1', wave_overhang_fan_speed: '80' }, { wave_overhang_print_speed: '1.8' }),
  );
  assert.equal(view.row('wave_overhang_fan_speed')!.dataset.waveSource, 'override');
  assert.equal(view.row('wave_overhang_print_speed')!.dataset.waveSource, 'inherited');
  assert.equal(view.numberInput('wave_overhang_print_speed').value, '1.8');
  assert.equal(
    view.row('wave_overhang_print_speed')!.querySelector<HTMLButtonElement>('[data-wave-clear]')!.hidden,
    true,
  );
  const clearFan = view.row('wave_overhang_fan_speed')!.querySelector<HTMLButtonElement>('[data-wave-clear]')!;
  assert.equal(clearFan.hidden, false);
  clearFan.click();
  assert.deepEqual(view.applied.at(-1)!.next, { wave_overhangs: '1' });
  view.dispose();
});

await test('parent switches reveal their rows and corner taper offers one-click starter initialization', () => {
  const view = mount(stateOf({ wave_overhangs: '1' }));
  assert.equal(view.row('wave_overhang_line_spacing_corner')!.hidden, true);
  assert.equal(view.row('wave_overhang_floor_hilbert_density')!.hidden, true);
  view.setState(
    stateOf({ wave_overhangs: '1', wave_overhang_corner_taper_enable: '1', wave_overhang_floor_use_hilbert: '1' }),
  );
  assert.equal(view.row('wave_overhang_line_spacing_corner')!.hidden, false);
  assert.equal(view.row('wave_overhang_floor_hilbert_density')!.hidden, false);
  const initBtn = view
    .row('wave_overhang_corner_taper_enable')!
    .querySelector<HTMLButtonElement>('[data-wave-action="initialize-corner-taper"]')!;
  assert.ok(initBtn, 'corner taper note offers starter values action');
  initBtn.click();
  assert.deepEqual(view.applied.at(-1)!.next, {
    wave_overhangs: '1',
    wave_overhang_corner_taper_enable: '1',
    wave_overhang_floor_use_hilbert: '1',
    wave_overhang_line_spacing_corner: '0.18',
    wave_overhang_corner_taper_distance: '3',
  });
  view.dispose();
});

await test('passthrough options show Auto / Normal vs Custom chips and nozzle_temp uses safe initial (never 5)', () => {
  const view = mount(
    stateOf({ wave_overhangs: '1' }, { nozzle_temperature: ['215'], nozzle_temperature_range_low: ['190'] }),
  );
  const tempRow = view.row('wave_overhang_nozzle_temp')!;
  const autoBtn = tempRow.querySelector<HTMLButtonElement>('[data-wave-mode="auto"]')!;
  const customBtn = tempRow.querySelector<HTMLButtonElement>('[data-wave-mode="custom"]')!;
  assert.equal(autoBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(customBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(view.numberInput('wave_overhang_nozzle_temp').hidden, true, 'numeric input hidden in Auto mode');

  customBtn.click();
  assert.deepEqual(view.applied.at(-1)!.next, {
    wave_overhangs: '1',
    wave_overhang_nozzle_temp: '200',
  });

  // Switch back to Auto clears override when inherited is default (0)
  view.setState(
    stateOf(
      { wave_overhangs: '1', wave_overhang_nozzle_temp: '200' },
      { nozzle_temperature: ['215'], nozzle_temperature_range_low: ['190'] },
    ),
  );
  assert.equal(view.numberInput('wave_overhang_nozzle_temp').hidden, false);
  autoBtn.click();
  assert.deepEqual(view.applied.at(-1)!.next, { wave_overhangs: '1' });
  view.dispose();
});

await test('inline ? help button toggles accessible description without relying on hover title', () => {
  const view = mount(stateOf({ wave_overhangs: '1' }));
  const row = view.row('wave_overhang_print_speed')!;
  const helpBtn = row.querySelector<HTMLButtonElement>('[data-wave-help="wave_overhang_print_speed"]')!;
  const helpText = row.querySelector<HTMLElement>('[data-wave-help-text="wave_overhang_print_speed"]')!;
  assert.equal(helpBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(helpText.hidden, true);
  helpBtn.click();
  assert.equal(helpBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(helpText.hidden, false);
  assert.match(helpText.textContent ?? '', /1\.5–2\.5 mm\/s/);
  view.dispose();
});

await test('a valid number commits its engine wire form; an out-of-range one is refused and kept for correction', () => {
  const view = mount(stateOf({ wave_overhangs: '1' }));
  const speed = view.numberInput('wave_overhang_print_speed');
  speed.value = '1.5';
  view.change(speed);
  assert.deepEqual(view.applied.at(-1)!.next, { wave_overhangs: '1', wave_overhang_print_speed: '1.5' });

  const fan = view.numberInput('wave_overhang_fan_speed');
  fan.value = '140';
  view.change(fan);
  assert.equal(view.applied.length, 1, 'nothing out of range reaches the project');
  assert.equal(fan.value, '140', 'the typed text survives refresh');
  assert.equal(fan.getAttribute('aria-invalid'), 'true');
  assert.match(view.row('wave_overhang_fan_speed')!.textContent ?? '', /largest value the engine accepts is 100/);

  fan.value = '90';
  view.change(fan);
  assert.deepEqual(view.applied.at(-1)!.next, { wave_overhangs: '1', wave_overhang_fan_speed: '90' });
  view.setState(stateOf({ wave_overhangs: '1', wave_overhang_fan_speed: '90' }));
  assert.equal(fan.getAttribute('aria-invalid'), null);
  view.dispose();
});

await test('choices and switches commit engine values', () => {
  const view = mount(stateOf({ wave_overhangs: '1' }));
  const pattern = view.row('wave_overhang_pattern')!.querySelector<HTMLSelectElement>('select')!;
  assert.equal(pattern.value, 'smart');
  pattern.value = 'zigzag';
  view.change(pattern);
  assert.deepEqual(view.applied.at(-1)!.next, { wave_overhangs: '1', wave_overhang_pattern: 'zigzag' });
  const debug = view.row('wave_overhang_debug_gcode')!.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  assert.equal(debug.checked, true);
  debug.checked = false;
  view.change(debug);
  assert.deepEqual(view.applied.at(-1)!.next, { wave_overhangs: '1', wave_overhang_debug_gcode: '0' });
  view.dispose();
});

await test('inert compatibility options appear in Compatibility footer only when overridden or inherited non-default', () => {
  const view = mount(stateOf({ wave_overhangs: '1', wave_overhang_min_angle: '45' }));
  const compat = view.host.querySelector<HTMLDetailsElement>('[data-wave-compat]')!;
  assert.equal(compat.hidden, false);
  const minAngle = view.row('wave_overhang_min_angle')!;
  assert.equal(minAngle.hidden, false);
  assert.equal(minAngle.querySelector<HTMLInputElement>('input[type="number"]')!.disabled, true);
  assert.match(minAngle.textContent ?? '', /Has no effect in this engine/);
  assert.equal(view.row('wave_overhang_seam_mode')!.hidden, true, 'untouched compat key stays hidden');
  view.dispose();
});

await test('reset removes every wave key, including retired ones, and keeps other overrides', () => {
  const view = mount(
    stateOf({
      layer_height: '0.2',
      wave_overhangs: '1',
      wave_overhang_algorithm: 'kaiser',
      wave_overhang_fan_speed: '80',
    }),
  );
  view.host.querySelector<HTMLButtonElement>('[data-wave-action="reset"]')!.click();
  assert.deepEqual(view.applied.at(-1)!.next, { layer_height: '0.2' });
  view.dispose();
});

await test('card notices include blockers, materials, nozzle-flow mismatch, scoped overrides, and unknown keys', () => {
  const view = mount(
    stateOf(
      { wave_overhangs: '1', wave_overhang_algorithm: 'kaiser' },
      {
        detect_overhang_wall: '0',
        wall_loops: '0',
        spiral_mode: '1',
        filament_type: ['PETG', 'TPU'],
        nozzle_diameter: ['0.6'],
      },
      { activeToolheads: [0, 1] },
    ),
  );
  const kinds = [...view.host.querySelectorAll<HTMLElement>('[data-wave-notice]')].map(
    (node) => node.dataset.waveNotice,
  );
  assert.deepEqual(kinds, [
    'detect-overhang-wall',
    'no-walls',
    'spiral-vase',
    'material',
    'material-untested',
    'nozzle-flow-mismatch',
    'unknown-keys',
  ]);
  view.host.querySelector<HTMLButtonElement>('[data-wave-action="enable-overhang-detection"]')!.click();
  assert.equal(view.applied.at(-1)!.next.detect_overhang_wall, '1');
  view.host
    .querySelector<HTMLButtonElement>('[data-wave-notice="nozzle-flow-mismatch"] [data-wave-action="use-nozzle-flow"]')!
    .click();
  assert.equal(view.applied.at(-1)!.next.wave_overhang_flow_mm3_per_mm, '0.34');
  view.host.querySelector<HTMLButtonElement>('[data-wave-action="remove-unknown"]')!.click();
  assert.deepEqual(view.applied.at(-1)!.next, { wave_overhangs: '1' });

  view.setState(stateOf({}, {}, { hasScopedWaveOverrides: true }));
  assert.ok(view.host.querySelector('[data-wave-notice="scoped-wave-overrides"]'));
  view.dispose();
});

await test('controls are disabled while the project is busy', () => {
  const view = mount(stateOf({ wave_overhangs: '1', wave_overhang_fan_speed: '80' }, {}, { busy: true }));
  const controls = [
    ...view.host.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>('input, select, button'),
  ].filter((control) => !control.closest('[data-wave-about]') && !control.dataset.waveHelp);
  assert.ok(controls.length > 10);
  assert.ok(controls.every((control) => control.disabled));
  view.dispose();
});

await test('a rejected commit reaches the error handler instead of vanishing', async () => {
  const errors: unknown[] = [];
  const view = mount(stateOf({}), {
    apply: () => Promise.reject(new Error('stale project revision')),
    onError: (error) => errors.push(error),
  });
  const master = view.host.querySelector<HTMLInputElement>('[data-wave-enable]')!;
  master.checked = true;
  view.change(master);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal((errors[0] as Error).message, 'stale project revision');
  view.dispose();
});

await test('the mounted panel applies through the canonical project-settings action with the read guard', async () => {
  const dom = new JSDOM('<!doctype html><html><body><main id="host"></main></body></html>', {
    url: 'https://example.test/',
  });
  const previousWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = dom.window;
  try {
    const host = dom.window.document.querySelector('#host') as HTMLElement;
    const invocations: unknown[] = [];
    const messages: string[] = [];
    let accept = true;
    const dispose = mountWaveOverhangsPanel({
      container: host,
      workspace: {
        getProjectSettingsOverrideSnapshot: () => ({
          effectiveConfig: { layer_height: '0.2' },
          overrides: {},
          inheritedConfig: { layer_height: '0.2' },
          sourceRevision: 3,
          sourceHash: 'abc',
        }),
        getWavePlateContext: () => ({ activeToolheads: [0], hasScopedWaveOverrides: false }),
        subscribeCanonicalState: () => () => {},
      },
      registry: {
        invoke: async (id, surface, _ctx, _state, payload) => {
          invocations.push({ id, surface, payload });
          return accept;
        },
      },
      actionCtx: {},
      getUiState: () => ({}),
      onErrorMessage: (message) => messages.push(message),
    });
    const master = host.querySelector<HTMLInputElement>('[data-wave-enable]')!;
    master.checked = true;
    master.dispatchEvent(new dom.window.Event('change'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(invocations, [
      {
        id: 'settings_apply_project',
        surface: 'dom-inspector',
        payload: {
          projectSettingsApply: {
            inheritedConfig: { layer_height: '0.2' },
            overrides: { wave_overhangs: '1' },
            sourceRevision: 3,
            sourceHash: 'abc',
          },
        },
      },
    ]);
    assert.deepEqual(messages, []);

    accept = false;
    master.dispatchEvent(new dom.window.Event('change'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(messages.length, 1);
    assert.match(messages[0]!, /^Wave overhangs: Project settings cannot be changed/);
    dispose();
    assert.equal(host.querySelector('[data-wave-overhangs-panel]'), null);
  } finally {
    (globalThis as { window?: unknown }).window = previousWindow;
  }
});

console.log(`${passed} wave-overhang panel checks passed`);
