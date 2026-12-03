/**
 * Device-local electrical energy and cost estimator for G-code print summaries.
 *
 * Pure arithmetic over verified G-code duration (`GcodeArtifactSummary.estimatedSeconds`)
 * and user-configured local wattage/rate assumptions. Unconfigured inputs remain `null`
 * rather than substituting hidden defaults, and preferences stay strictly outside
 * `ProjectState`, `semanticHash`, `PrinterDirectory`, and slice sidecars.
 */

export const MAX_ENERGY_WATTS = 10_000;
export const MAX_COST_PER_KWH = 1_000;

export interface EnergyCostPreferences {
  /** Assumed average power draw while printing, in watts (finite > 0), or null when unset. */
  readonly averageWatts: number | null;
  /** Utility electricity rate per kWh (finite > 0), or null when unset. */
  readonly costPerKwh: number | null;
  /** Currency code or label (1..8 printable non-whitespace ASCII characters), or null when unset. */
  readonly currencyCode: string | null;
}

export const DEFAULT_ENERGY_COST_PREFERENCES: EnergyCostPreferences = Object.freeze({
  averageWatts: null,
  costPerKwh: null,
  currencyCode: null,
});

export interface EnergyWattagePreset {
  readonly id: string;
  readonly label: string;
  readonly averageWatts: number;
}

/** Explicit opt-in reference wattage presets shown as one-click quick-fill buttons. */
export const ENERGY_WATTAGE_PRESETS: readonly EnergyWattagePreset[] = Object.freeze([
  Object.freeze({ id: 'snapmaker-u1', label: 'Snapmaker U1', averageWatts: 180 }),
  Object.freeze({ id: 'elegoo-centauri-carbon', label: 'Elegoo Centauri Carbon', averageWatts: 160 }),
]);

export interface EnergyCostEstimate {
  readonly assumedWatts: number | null;
  readonly energyKwh: number | null;
  readonly energyCost: number | null;
  readonly currencyCode: string | null;
}

const CURRENCY_CODE_PATTERN = /^[!-~]{1,8}$/;
const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizePositiveFinite(value: unknown, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > max) {
    return null;
  }
  return value;
}

export function sanitizeCurrencyCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!CURRENCY_CODE_PATTERN.test(trimmed)) return null;
  return trimmed;
}

export function isPlainEnergyRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  for (const key of Object.keys(value)) {
    if (UNSAFE_OBJECT_KEYS.has(key)) return false;
  }
  return true;
}

/**
 * Validates and normalizes untrusted preference JSON into a frozen `EnergyCostPreferences`.
 * Invalid or out-of-range fields degrade cleanly to `null` without throwing.
 */
export function sanitizeEnergyCostPreferences(raw: unknown): EnergyCostPreferences {
  if (!isPlainEnergyRecord(raw)) return DEFAULT_ENERGY_COST_PREFERENCES;
  const own = (key: string): unknown => (Object.prototype.hasOwnProperty.call(raw, key) ? raw[key] : undefined);
  return Object.freeze({
    averageWatts: sanitizePositiveFinite(own('averageWatts'), MAX_ENERGY_WATTS),
    costPerKwh: sanitizePositiveFinite(own('costPerKwh'), MAX_COST_PER_KWH),
    currencyCode: sanitizeCurrencyCode(own('currencyCode')),
  });
}

/**
 * Computes estimated electrical energy (kWh) and electricity cost from verified print duration
 * and local preferences. Returns `null` fields whenever required inputs are missing or invalid.
 */
export function computeEnergyCostEstimate(
  durationSeconds: number | null | undefined,
  prefs: EnergyCostPreferences,
): EnergyCostEstimate {
  const safePrefs = sanitizeEnergyCostPreferences(prefs);
  const assumedWatts = safePrefs.averageWatts;
  if (
    typeof durationSeconds !== 'number' ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds < 0 ||
    assumedWatts === null
  ) {
    return Object.freeze({
      assumedWatts,
      energyKwh: null,
      energyCost: null,
      currencyCode: null,
    });
  }
  const energyKwh = (durationSeconds / 3600) * (assumedWatts / 1000);
  const hasRate = safePrefs.costPerKwh !== null && safePrefs.currencyCode !== null;
  const energyCost = hasRate ? energyKwh * safePrefs.costPerKwh! : null;
  return Object.freeze({
    assumedWatts,
    energyKwh,
    energyCost,
    currencyCode: hasRate ? safePrefs.currencyCode : null,
  });
}

/** Formats a wattage value cleanly (integer when exact, otherwise 1 decimal). */
export function formatWatts(watts: number): string {
  return Number.isInteger(watts) ? String(watts) : watts.toFixed(1);
}

/**
 * Formats an `EnergyCostEstimate` as an explicitly labeled estimate string,
 * or returns `null` when duration or assumed wattage is unavailable.
 */
export function formatEnergyCostEstimate(estimate: EnergyCostEstimate): string | null {
  if (estimate.energyKwh === null || estimate.assumedWatts === null) return null;
  const kwhText = `${estimate.energyKwh.toFixed(2)} kWh`;
  const wattsText = formatWatts(estimate.assumedWatts);
  if (estimate.energyCost !== null && estimate.currencyCode !== null) {
    return `Est. ${kwhText} · ${estimate.energyCost.toFixed(2)} ${estimate.currencyCode} (@ ${wattsText} W)`;
  }
  return `Est. ${kwhText} (@ ${wattsText} W)`;
}
