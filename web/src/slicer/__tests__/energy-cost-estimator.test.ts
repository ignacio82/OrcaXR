import assert from 'node:assert/strict';
import {
  computeEnergyCostEstimate,
  DEFAULT_ENERGY_COST_PREFERENCES,
  ENERGY_WATTAGE_PRESETS,
  formatEnergyCostEstimate,
  sanitizeEnergyCostPreferences,
} from '../EnergyCostEstimator';
import {
  ENERGY_COST_KEY,
  exportPreferences,
  importPreferences,
  loadEnergyCostPreferences,
  PREFERENCE_KEYS,
  resetPreferences,
  saveEnergyCostPreferences,
  subscribePreferenceChanges,
  type KeyValueStorage,
} from '../../settings/Preferences';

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

// 1. Valid kWh and cost arithmetic.
const prefs = { averageWatts: 180, costPerKwh: 0.18, currencyCode: 'USD' };
const est = computeEnergyCostEstimate(9000, prefs); // 2.5 h * 0.18 kW = 0.45 kWh
assert.equal(est.assumedWatts, 180);
assert.ok(est.energyKwh !== null && Math.abs(est.energyKwh - 0.45) < 1e-12);
assert.ok(est.energyCost !== null && Math.abs(est.energyCost - 0.081) < 1e-12);
assert.equal(est.currencyCode, 'USD');
assert.equal(formatEnergyCostEstimate(est), 'Est. 0.45 kWh · 0.08 USD (@ 180 W)');

// 2. Zero duration yields 0.00 kWh when wattage is configured.
const zero = computeEnergyCostEstimate(0, prefs);
assert.equal(zero.energyKwh, 0);
assert.equal(zero.energyCost, 0);
assert.equal(formatEnergyCostEstimate(zero), 'Est. 0.00 kWh · 0.00 USD (@ 180 W)');

// 3. Negative, NaN, Infinity, or null durations yield null outputs.
for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, null, undefined]) {
  const result = computeEnergyCostEstimate(bad, prefs);
  assert.equal(result.energyKwh, null);
  assert.equal(result.energyCost, null);
  assert.equal(formatEnergyCostEstimate(result), null);
}

// 4. Wattage set without rate or currency yields kWh only (never invents cost).
const noRate = computeEnergyCostEstimate(3600, { averageWatts: 160, costPerKwh: null, currencyCode: 'EUR' });
assert.ok(noRate.energyKwh !== null && Math.abs(noRate.energyKwh - 0.16) < 1e-12);
assert.equal(noRate.energyCost, null);
assert.equal(noRate.currencyCode, null);
assert.equal(formatEnergyCostEstimate(noRate), 'Est. 0.16 kWh (@ 160 W)');

const noCurrency = computeEnergyCostEstimate(3600, { averageWatts: 160, costPerKwh: 0.25, currencyCode: null });
assert.equal(noCurrency.energyCost, null);
assert.equal(noCurrency.currencyCode, null);
assert.equal(formatEnergyCostEstimate(noCurrency), 'Est. 0.16 kWh (@ 160 W)');

// 5. Missing wattage yields null kWh and null cost.
const noWatts = computeEnergyCostEstimate(3600, DEFAULT_ENERGY_COST_PREFERENCES);
assert.equal(noWatts.assumedWatts, null);
assert.equal(noWatts.energyKwh, null);
assert.equal(noWatts.energyCost, null);
assert.equal(formatEnergyCostEstimate(noWatts), null);

// 6. Sanitization rejects zero/negative/non-finite/oversized values, invalid currencies, and prototype keys.
const badSanitized = sanitizeEnergyCostPreferences({
  averageWatts: -50,
  costPerKwh: Number.POSITIVE_INFINITY,
  currencyCode: '   ',
});
assert.deepEqual(badSanitized, DEFAULT_ENERGY_COST_PREFERENCES);

const protoPoison = JSON.parse(
  '{"__proto__":{"polluted":true},"averageWatts":180,"costPerKwh":0.2,"currencyCode":"USD"}',
);
assert.deepEqual(sanitizeEnergyCostPreferences(protoPoison), DEFAULT_ENERGY_COST_PREFERENCES);

// 7. Reference quick-fill presets exist.
assert.deepEqual(
  ENERGY_WATTAGE_PRESETS.map((p) => [p.id, p.averageWatts]),
  [
    ['snapmaker-u1', 180],
    ['elegoo-centauri-carbon', 160],
  ],
);

// 8. Preferences.ts integration: PREFERENCE_KEYS, export/import sanitization, reset, and notifications.
assert.ok(PREFERENCE_KEYS.includes(ENERGY_COST_KEY), 'ENERGY_COST_KEY must be in PREFERENCE_KEYS');
const storage = memoryStorage();
const events: string[] = [];
const unsub = subscribePreferenceChanges((kind) => events.push(kind));

saveEnergyCostPreferences(prefs, storage);
assert.deepEqual(loadEnergyCostPreferences(storage), prefs);
assert.deepEqual(events, ['energy']);

const exported = exportPreferences(storage);
assert.ok(exported.values[ENERGY_COST_KEY], 'exportPreferences must include energy preferences');

// Importing a corrupt or prototype-polluted energy payload is rejected with warning.
const targetStorage = memoryStorage();
const badImport = importPreferences(
  {
    format: 'orcaxr.preferences',
    schemaVersion: 3,
    values: {
      [ENERGY_COST_KEY]: '{"__proto__":{"polluted":true},"averageWatts":180}',
    },
  },
  targetStorage,
);
assert.equal(badImport.applied.length, 0);
assert.equal(badImport.warnings.length, 1);

const goodImport = importPreferences(exported, targetStorage);
assert.deepEqual(goodImport.applied, [ENERGY_COST_KEY]);
assert.deepEqual(loadEnergyCostPreferences(targetStorage), prefs);

resetPreferences(targetStorage);
assert.deepEqual(loadEnergyCostPreferences(targetStorage), DEFAULT_ENERGY_COST_PREFERENCES);
unsub();

console.log('energy-cost-estimator: math, nullability, sanitization, export/import, and reset verified.');
