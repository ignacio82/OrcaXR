/**
 * Text-free Wave Overhangs evaluator, validator, and mutator backed by
 * `contracts/wave-overhangs.json` (`generated/waveOverhangsContract.ts`).
 *
 * Keeps zero `l10n` imports so main-bundle and project-layer code can reuse it
 * without violating `architecture:check` or `size:check`.
 */
import {
  WAVE_MASTER_KEY,
  WAVE_OPTION_GROUPS,
  WAVE_OVERHANGS_UPSTREAM,
  WAVE_OVERHANG_KEYS,
  WAVE_OVERHANG_OPTIONS,
  type WaveDisclosureTier,
  type WaveOptionGroupId,
  type WaveOptionKind,
  type WaveOptionValue,
  type WaveOverhangOption,
} from './generated/waveOverhangsContract';
import { parseWaveBool } from './waveOverhangsProject';

export {
  WAVE_MASTER_KEY,
  WAVE_OPTION_GROUPS,
  WAVE_OVERHANGS_UPSTREAM,
  WAVE_OVERHANG_KEYS,
  WAVE_OVERHANG_OPTIONS,
  type WaveDisclosureTier,
  type WaveOptionGroupId,
  type WaveOptionKind,
  type WaveOptionValue,
  type WaveOverhangOption,
};

const OPTIONS_BY_KEY: ReadonlyMap<string, WaveOverhangOption> = new Map(
  WAVE_OVERHANG_OPTIONS.map((option) => [option.key, option]),
);

export function waveOption(key: string): WaveOverhangOption | undefined {
  return OPTIONS_BY_KEY.get(key);
}

/** Every key the wave-overhang feature owns, defined or not (retired generators, older ports). */
export function isWaveOverhangKey(key: string): boolean {
  return key.startsWith('wave_overhang') || key === 'support_remaining_areas_after_wave_overhangs';
}

export function parseWaveValue(option: WaveOverhangOption, raw: unknown): WaveOptionValue | undefined {
  if (raw === undefined || raw === null) return undefined;
  const scalar = Array.isArray(raw) ? (raw.length === 1 ? raw[0] : undefined) : raw;
  if (scalar === undefined || scalar === null) return undefined;
  switch (option.kind) {
    case 'bool':
      return parseWaveBool(scalar);
    case 'int':
    case 'float': {
      const number = typeof scalar === 'number' ? scalar : typeof scalar === 'string' ? Number(scalar.trim()) : NaN;
      if (typeof scalar === 'string' && scalar.trim() === '') return undefined;
      if (!Number.isFinite(number)) return undefined;
      if (option.kind === 'int' && !Number.isInteger(number)) return undefined;
      return number;
    }
    case 'enum':
      return typeof scalar === 'string' && option.choices?.includes(scalar) ? scalar : undefined;
  }
}

export function serializeWaveValue(option: WaveOverhangOption, value: WaveOptionValue): string {
  switch (option.kind) {
    case 'bool':
      return value === true ? '1' : '0';
    case 'int':
      return String(Math.trunc(Number(value)));
    case 'float':
      return String(Number(Number(value).toFixed(6)));
    case 'enum':
      return String(value);
  }
}

export type WaveValueProblemCode =
  | { readonly code: 'bool' }
  | { readonly code: 'choice'; readonly choices: readonly string[] }
  | { readonly code: 'number' }
  | { readonly code: 'integer' }
  | { readonly code: 'min'; readonly min: number }
  | { readonly code: 'max'; readonly max: number };

export function waveValueProblemCode(
  option: WaveOverhangOption,
  value: WaveOptionValue,
): WaveValueProblemCode | undefined {
  if (option.kind === 'bool') {
    return typeof value === 'boolean' ? undefined : { code: 'bool' };
  }
  if (option.kind === 'enum') {
    const choices = option.choices ?? [];
    return typeof value === 'string' && choices.includes(value) ? undefined : { code: 'choice', choices };
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { code: 'number' };
  }
  if (option.kind === 'int' && !Number.isInteger(value)) {
    return { code: 'integer' };
  }
  if (option.min !== undefined && value < option.min) {
    return { code: 'min', min: option.min };
  }
  if (option.max !== undefined && value > option.max) {
    return { code: 'max', max: option.max };
  }
  return undefined;
}

export type WaveValueSource = 'override' | 'inherited' | 'default';

export interface WaveSettingsSnapshot {
  readonly inheritedConfig: Readonly<Record<string, unknown>>;
  readonly overrides: Readonly<Record<string, unknown>>;
  /** 0-based toolhead indices used by printable objects on the active plate. */
  readonly activeToolheads?: readonly number[];
  /** True when an imported project enables `wave_overhangs` at a non-project scope while project-level is off. */
  readonly hasScopedWaveOverrides?: boolean;
}

export interface WaveOptionState {
  readonly option: WaveOverhangOption;
  readonly value: WaveOptionValue;
  readonly source: WaveValueSource;
  readonly rejected?: string;
  /** False when the master switch, parent `requires`, or `floor_layers == 0` disables this option. */
  readonly applies: boolean;
  /** True when the option has a `passthrough` sentinel and currently holds it. */
  readonly autoMode: boolean;
}

export interface WaveSettingsState {
  readonly enabled: boolean;
  readonly options: readonly WaveOptionState[];
  readonly hasOverrides: boolean;
  readonly unknownKeys: readonly string[];
  /** Count of `advanced`-tier options that have a project override or rejected value. */
  readonly advancedOverrideCount: number;
  /** Inert (`compat`-tier) keys present in overrides or inherited non-default values. */
  readonly compatOverrideKeys: readonly string[];
}

const FLOOR_DEPENDENT_KEYS: ReadonlySet<string> = new Set([
  'wave_overhang_floor_use_hilbert',
  'wave_overhang_floor_hilbert_layers',
  'wave_overhang_floor_hilbert_density',
  'wave_overhang_floor_print_speed',
  'wave_overhang_floor_perimeter_speed',
  'wave_overhang_floor_speed_ramp',
  'wave_overhang_floor_fan_speed',
  'wave_overhang_floor_aux_fan_speed',
]);

function own(record: Readonly<Record<string, unknown>>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function resolveOne(option: WaveOverhangOption, snapshot: WaveSettingsSnapshot) {
  for (const [source, record] of [
    ['override', snapshot.overrides],
    ['inherited', snapshot.inheritedConfig],
  ] as const) {
    if (!own(record, option.key)) continue;
    const raw = record[option.key];
    const value = parseWaveValue(option, raw);
    if (value !== undefined) return { value, source };
    return { value: option.engineDefault, source, rejected: typeof raw === 'string' ? raw : JSON.stringify(raw) };
  }
  return { value: option.engineDefault, source: 'default' as const };
}

export function resolveWaveSettings(snapshot: WaveSettingsSnapshot): WaveSettingsState {
  const resolved = new Map<string, ReturnType<typeof resolveOne>>();
  for (const option of WAVE_OVERHANG_OPTIONS) resolved.set(option.key, resolveOne(option, snapshot));
  const on = (key: string) => resolved.get(key)?.value === true;
  const enabled = on(WAVE_MASTER_KEY);
  const floorLayers = resolved.get('wave_overhang_floor_layers')?.value;
  const floorZero = typeof floorLayers === 'number' && floorLayers === 0;

  let advancedOverrideCount = 0;
  const compatOverrideKeys: string[] = [];

  const options = WAVE_OVERHANG_OPTIONS.map((option): WaveOptionState => {
    const entry = resolved.get(option.key)!;
    const floorBlocked = floorZero && FLOOR_DEPENDENT_KEYS.has(option.key);
    const applies = option.key === WAVE_MASTER_KEY || (enabled && !floorBlocked && (option.requires ?? []).every(on));
    const autoMode = option.passthrough !== undefined && entry.value === option.passthrough;
    if (option.disclosureTier === 'advanced' && (entry.source === 'override' || entry.rejected !== undefined)) {
      advancedOverrideCount += 1;
    }
    if (
      option.disclosureTier === 'compat' &&
      (entry.source === 'override' || (entry.source === 'inherited' && entry.value !== option.engineDefault))
    ) {
      compatOverrideKeys.push(option.key);
    }
    return { option, ...entry, applies, autoMode };
  });
  const keys = new Set([...Object.keys(snapshot.inheritedConfig), ...Object.keys(snapshot.overrides)]);
  const unknownKeys = [...keys].filter((key) => isWaveOverhangKey(key) && !OPTIONS_BY_KEY.has(key)).sort();
  const hasOverrides = Object.keys(snapshot.overrides).some(isWaveOverhangKey);
  return { enabled, options, hasOverrides, unknownKeys, advancedOverrideCount, compatOverrideKeys };
}

// ---- multi-toolhead & nozzle/temperature helpers ----------------------------

function numberList(raw: unknown): number[] {
  const items = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[;,]/).map((s) => s.trim())
      : raw !== undefined && raw !== null
        ? [raw]
        : [];
  const out: number[] = [];
  for (const item of items) {
    const n = typeof item === 'number' ? item : typeof item === 'string' && item !== '' ? Number(item) : NaN;
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

function stringList(raw: unknown): string[] {
  if (Array.isArray(raw))
    return raw
      .filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')
      .map((s) => s.trim());
  if (typeof raw === 'string')
    return raw
      .split(';')
      .map((entry) => entry.trim())
      .filter(Boolean);
  return [];
}

function normalizedActiveTools(activeToolheads?: readonly number[]): readonly number[] {
  if (!activeToolheads || activeToolheads.length === 0) return [0];
  const unique = [...new Set(activeToolheads.filter((t) => Number.isInteger(t) && t >= 0))].sort((a, b) => a - b);
  return unique.length > 0 ? unique : [0];
}

export function waveFlowForNozzle(nozzleDiameterMm: number): number {
  const flow = 0.15 * (nozzleDiameterMm / 0.4) ** 2;
  return Number(Math.min(1.5, Math.max(0.02, flow)).toFixed(2));
}

export interface ActiveToolNozzle {
  readonly toolIndex: number;
  readonly nozzleDiameterMm: number;
  readonly suggestedFlow: number;
}

/**
 * Resolves nozzle diameters for the active toolheads. Clamps to index `0` when
 * the printer defines a single nozzle bore (single-extruder AMS/MMU profiles).
 */
export function waveNozzleDiametersForTools(
  config: Readonly<Record<string, unknown>>,
  activeToolheads?: readonly number[],
): readonly ActiveToolNozzle[] {
  const bores = numberList(config.nozzle_diameter).filter((n) => n > 0);
  if (bores.length === 0) return [];
  const tools = normalizedActiveTools(activeToolheads);
  const result: ActiveToolNozzle[] = [];
  for (const toolIndex of tools) {
    const bore = bores.length === 1 ? bores[0] : (bores[toolIndex] ?? bores[0]);
    if (bore !== undefined && bore > 0) {
      result.push({ toolIndex, nozzleDiameterMm: bore, suggestedFlow: waveFlowForNozzle(bore) });
    }
  }
  return result;
}

/** Single shared nozzle bore for active toolheads, or `undefined` if unknown or mixed. */
export function waveNozzleDiameter(
  config: Readonly<Record<string, unknown>>,
  activeToolheads?: readonly number[],
): number | undefined {
  const entries = waveNozzleDiametersForTools(config, activeToolheads);
  if (entries.length === 0) return undefined;
  const first = entries[0]!.nozzleDiameterMm;
  if (entries.some((e) => Math.abs(e.nozzleDiameterMm - first) > 1e-4)) return undefined;
  return first;
}

export interface WaveMaterialEntry {
  readonly toolIndex: number;
  readonly material: string;
  readonly family: string;
  readonly status: 'poor' | 'untested';
}

export interface WaveMaterialAssessment {
  readonly poor: readonly string[];
  readonly untested: readonly string[];
}

const POOR_WAVE_FAMILIES: ReadonlySet<string> = new Set(['PETG', 'ABS', 'PC']);

export function waveMaterialAssessmentEntries(
  config: Readonly<Record<string, unknown>>,
  activeToolheads?: readonly number[],
): readonly WaveMaterialEntry[] {
  const types = stringList(config.filament_type);
  const entries: WaveMaterialEntry[] = [];
  const indices =
    activeToolheads && activeToolheads.length > 0 ? normalizedActiveTools(activeToolheads) : types.map((_, idx) => idx);
  for (const toolIndex of indices) {
    const type = types.length === 1 ? types[0] : types[toolIndex];
    if (!type) continue;
    const family = type.toUpperCase().split(/[-+\s/]/)[0] ?? '';
    if (family === 'PLA' || family === '') continue;
    const status: 'poor' | 'untested' = POOR_WAVE_FAMILIES.has(family) ? 'poor' : 'untested';
    entries.push({ toolIndex, material: type, family, status });
  }
  return entries;
}

/**
 * Evaluates filament compatibility over active toolheads (or all listed
 * filaments when `activeToolheads` is omitted for legacy callers).
 */
export function waveMaterialAssessment(
  config: Readonly<Record<string, unknown>>,
  activeToolheads?: readonly number[],
): WaveMaterialAssessment {
  const poor = new Set<string>();
  const untested = new Set<string>();
  for (const entry of waveMaterialAssessmentEntries(config, activeToolheads)) {
    (entry.status === 'poor' ? poor : untested).add(entry.material);
  }
  return { poor: [...poor], untested: [...untested] };
}

export interface WaveNozzleTempSafety {
  /** Dynamic minimum safe temperature floor across active toolheads (`>= 150 °C`). */
  readonly minSafeTemp: number;
  /** Safe starting temperature when switching `wave_overhang_nozzle_temp` to `Custom`. */
  readonly customInitial: number;
  /** True when active toolheads have disjoint or >15 °C divergent printing temperatures. */
  readonly divergentMultiMaterial: boolean;
}

export function waveNozzleTempSafety(
  config: Readonly<Record<string, unknown>>,
  activeToolheads?: readonly number[],
): WaveNozzleTempSafety {
  const tools = normalizedActiveTools(activeToolheads);
  const lows = numberList(config.nozzle_temperature_range_low).filter((n) => n > 0);
  const highs = numberList(config.nozzle_temperature_range_high).filter((n) => n > 0);
  const printTemps = numberList(config.nozzle_temperature).filter((n) => n > 0);

  let minSafeTemp = 150;
  const activePrintTemps: number[] = [];
  const activeLows: number[] = [];
  const activeHighs: number[] = [];

  for (const toolIndex of tools) {
    const low = lows.length === 1 ? lows[0] : lows[toolIndex];
    const high = highs.length === 1 ? highs[0] : highs[toolIndex];
    const pt = printTemps.length === 1 ? printTemps[0] : printTemps[toolIndex];
    if (low !== undefined && low > minSafeTemp) minSafeTemp = Math.round(low);
    if (low !== undefined) activeLows.push(low);
    if (high !== undefined) activeHighs.push(high);
    if (pt !== undefined) activePrintTemps.push(pt);
  }

  minSafeTemp = Math.min(350, Math.max(150, minSafeTemp));
  const rawInitial = activePrintTemps.length > 0 ? Math.min(...activePrintTemps) - 15 : 195;
  const customInitial = Math.round(Math.min(350, Math.max(minSafeTemp, rawInitial)));

  let divergentMultiMaterial = false;
  if (tools.length >= 2) {
    if (activePrintTemps.length >= 2) {
      const spread = Math.max(...activePrintTemps) - Math.min(...activePrintTemps);
      if (spread > 15) divergentMultiMaterial = true;
    }
    if (activeLows.length >= 2 && activeHighs.length >= 2) {
      const maxLow = Math.max(...activeLows);
      const minHigh = Math.min(...activeHighs);
      if (maxLow > minHigh) divergentMultiMaterial = true;
    }
  }

  return { minSafeTemp, customInitial, divergentMultiMaterial };
}

/** Safe starting value when activating `Custom` mode on any `passthrough` option. */
export function waveCustomInitialValue(
  option: WaveOverhangOption,
  effectiveConfig: Readonly<Record<string, unknown>> = {},
  activeToolheads?: readonly number[],
): WaveOptionValue {
  if (option.key === 'wave_overhang_nozzle_temp') {
    return waveNozzleTempSafety(effectiveConfig, activeToolheads).customInitial;
  }
  if (option.customInitial !== undefined) return option.customInitial;
  if (option.passthrough !== undefined && option.engineDefault !== option.passthrough) {
    return option.engineDefault;
  }
  if (option.kind === 'int' || option.kind === 'float') {
    const candidate = Math.max(option.min ?? 0, option.step);
    const bounded = option.max !== undefined ? Math.min(option.max, candidate) : candidate;
    return option.kind === 'int' ? Math.round(bounded) : Number(bounded.toFixed(6));
  }
  return option.engineDefault;
}

export function boolOf(raw: unknown, fallback: boolean): boolean {
  const scalar = Array.isArray(raw) ? raw[0] : raw;
  if (scalar === true || scalar === 1 || scalar === '1' || scalar === 'true') return true;
  if (scalar === false || scalar === 0 || scalar === '0' || scalar === 'false') return false;
  return fallback;
}

export type WaveGenerationBlocker = 'detect-overhang-wall-off' | 'no-walls' | 'spiral-vase';

export function waveGenerationBlockers(config: Readonly<Record<string, unknown>>): readonly WaveGenerationBlocker[] {
  const blockers: WaveGenerationBlocker[] = [];
  if (!boolOf(config.detect_overhang_wall, true)) blockers.push('detect-overhang-wall-off');
  const rawWalls = Array.isArray(config.wall_loops) ? config.wall_loops[0] : config.wall_loops;
  const walls = typeof rawWalls === 'number' ? rawWalls : typeof rawWalls === 'string' ? Number(rawWalls) : NaN;
  if (Number.isFinite(walls) && walls < 1) blockers.push('no-walls');
  if (boolOf(config.spiral_mode, false)) blockers.push('spiral-vase');
  return blockers;
}

export const WAVE_PRINT_SPEED_GUIDANCE = Object.freeze({ usualMin: 1.5, usualMax: 2.5, defeatsAbove: 5 });

// ---- sentinel-safe mutations ------------------------------------------------

export function steppedWaveValue(
  state: WaveOptionState,
  direction: 1 | -1,
  effectiveConfig: Readonly<Record<string, unknown>> = {},
  activeToolheads?: readonly number[],
): WaveOptionValue {
  const { option, value } = state;
  if (option.kind === 'bool') return !(value === true);
  if (option.kind === 'enum') {
    const choices = option.choices ?? [];
    const index = Math.max(0, choices.indexOf(String(value)));
    return choices[(index + direction + choices.length) % choices.length] ?? option.engineDefault;
  }
  const current = typeof value === 'number' ? value : Number(option.engineDefault);
  // Stepping up from `Auto / Normal` on nozzle temp jumps straight to safe custom temp (never 5 °C).
  if (option.key === 'wave_overhang_nozzle_temp' && current === 0 && direction === 1) {
    return waveCustomInitialValue(option, effectiveConfig, activeToolheads);
  }
  // Stepping up from `-1` passthrough fan snaps onto `0` instead of `-1 + 5 = 4`.
  if (option.passthrough === -1 && current === -1 && direction === 1) {
    return 0;
  }
  // Stepping down from `0` on `-1` passthrough fan returns to `-1` (Auto / Normal).
  if (option.passthrough === -1 && current <= 0 && direction === -1) {
    return -1;
  }
  let next = Number((current + direction * option.step).toFixed(6));
  if (option.kind === 'int') next = Math.round(next);
  if (option.min !== undefined) next = Math.max(option.min, next);
  if (option.max !== undefined) next = Math.min(option.max, next);
  return next;
}

function inheritedResolvedValue(
  option: WaveOverhangOption,
  inheritedConfig: Readonly<Record<string, unknown>>,
): WaveOptionValue {
  if (own(inheritedConfig, option.key)) {
    const parsed = parseWaveValue(option, inheritedConfig[option.key]);
    if (parsed !== undefined) return parsed;
  }
  return option.engineDefault;
}

/**
 * Sets `key` to `targetValue`, or clears the project override if and only if
 * `inheritedConfig` already resolves to `targetValue` (preserving non-default
 * inherited presets safely).
 */
export function withWaveTargetOrClear(
  overrides: Readonly<Record<string, unknown>>,
  inheritedConfig: Readonly<Record<string, unknown>>,
  key: string,
  targetValue: WaveOptionValue,
): Record<string, unknown> {
  const option = OPTIONS_BY_KEY.get(key);
  if (!option) return { ...overrides };
  const inherited = inheritedResolvedValue(option, inheritedConfig);
  if (inherited === targetValue) {
    return withoutWaveValue(overrides, key);
  }
  return { ...overrides, [key]: serializeWaveValue(option, targetValue) };
}

export function withWaveAuto(
  overrides: Readonly<Record<string, unknown>>,
  inheritedConfig: Readonly<Record<string, unknown>>,
  key: string,
): Record<string, unknown> {
  const option = OPTIONS_BY_KEY.get(key);
  if (!option || option.passthrough === undefined) return { ...overrides };
  return withWaveTargetOrClear(overrides, inheritedConfig, key, option.passthrough);
}

export function withWaveCustom(
  overrides: Readonly<Record<string, unknown>>,
  effectiveConfig: Readonly<Record<string, unknown>>,
  key: string,
  activeToolheads?: readonly number[],
): Record<string, unknown> {
  const option = OPTIONS_BY_KEY.get(key);
  if (!option) return { ...overrides };
  const initial = waveCustomInitialValue(option, effectiveConfig, activeToolheads);
  return { ...overrides, [key]: serializeWaveValue(option, initial) };
}

export function withoutWaveValue(overrides: Readonly<Record<string, unknown>>, key: string): Record<string, unknown> {
  const next = { ...overrides };
  delete next[key];
  return next;
}

export function withoutWaveOverrides(overrides: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(overrides).filter(([key]) => !isWaveOverhangKey(key)));
}

export function withoutUnknownWaveKeys(overrides: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(overrides).filter(([key]) => !isWaveOverhangKey(key) || OPTIONS_BY_KEY.has(key)),
  );
}

export function withWaveCornerTaperInit(
  overrides: Readonly<Record<string, unknown>>,
  state: WaveSettingsState,
): Record<string, unknown> {
  const lineSpacingVal = state.options.find((o) => o.option.key === 'wave_overhang_line_spacing')?.value;
  const spacing = typeof lineSpacingVal === 'number' && lineSpacingVal > 0 ? lineSpacingVal : 0.35;
  const cornerSpacing = Number(Math.max(0.01, Math.min(2, Math.round(spacing * 50) / 100)).toFixed(2));
  return {
    ...overrides,
    wave_overhang_line_spacing_corner: String(cornerSpacing),
    wave_overhang_corner_taper_distance: '3',
  };
}

export interface WaveBatchError {
  readonly key: string;
  readonly code: string;
  readonly min?: number;
  readonly max?: number;
  readonly choices?: readonly string[];
}

export interface WaveBatchResult {
  readonly ok: boolean;
  readonly overrides?: Record<string, unknown>;
  readonly inertWarnings: readonly string[];
  readonly errors: readonly WaveBatchError[];
}

/**
 * Atomic fail-closed wave override batch mutation (used by MCP/batch callers
 * and verified against `testdata/cross-platform/wave-overhang-vectors.json`).
 */
export function withWaveBatchOverrides(
  overrides: Readonly<Record<string, unknown>>,
  options: {
    readonly aliases?: Readonly<Record<string, unknown>>;
    readonly waveOverrides?: Readonly<Record<string, unknown>>;
    readonly resetWaveOverhangs?: boolean;
  },
): WaveBatchResult {
  const errors: WaveBatchError[] = [];
  const inertWarnings: string[] = [];
  const aliases = options.aliases ?? {};
  const waveOverrides = options.waveOverrides ?? {};

  // Reject alias-vs-map duplicate key conflicts atomically.
  for (const key of Object.keys(aliases)) {
    if (own(waveOverrides, key)) {
      errors.push({ key, code: 'conflict' });
    }
  }

  const combined: [string, unknown][] = [...Object.entries(aliases), ...Object.entries(waveOverrides)];

  const base = options.resetWaveOverhangs ? withoutWaveOverrides(overrides) : { ...overrides };
  const next: Record<string, unknown> = { ...base };

  for (const [key, raw] of combined) {
    if (own(aliases, key) && own(waveOverrides, key)) continue;
    const opt = OPTIONS_BY_KEY.get(key);
    if (!opt) {
      errors.push({ key, code: 'unknown' });
      continue;
    }
    if (raw === null) {
      delete next[key];
      continue;
    }
    const parsed = parseWaveValue(opt, raw);
    if (parsed === undefined) {
      errors.push({
        key,
        code: opt.kind === 'enum' ? 'choice' : opt.kind === 'bool' ? 'bool' : opt.kind === 'int' ? 'integer' : 'number',
        ...(opt.min !== undefined ? { min: opt.min } : {}),
        ...(opt.max !== undefined ? { max: opt.max } : {}),
        ...(opt.choices ? { choices: opt.choices } : {}),
      });
      continue;
    }
    const problem = waveValueProblemCode(opt, parsed);
    if (problem) {
      errors.push({
        key,
        code: problem.code,
        ...(problem.code === 'min' ? { min: problem.min } : {}),
        ...(problem.code === 'max' ? { max: problem.max } : {}),
        ...(problem.code === 'choice' ? { choices: problem.choices } : {}),
      });
      continue;
    }
    next[key] = serializeWaveValue(opt, parsed);
    if (opt.inert) inertWarnings.push(key);
  }

  if (errors.length > 0) {
    return { ok: false, inertWarnings: [], errors };
  }
  return { ok: true, overrides: next, inertWarnings, errors: [] };
}
