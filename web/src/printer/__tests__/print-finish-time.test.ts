import assert from 'node:assert/strict';
import { computePrintFinishEpochMs, formatPrintFinishTime } from '../PrintFinishTime';

// Fixed baseline: 2026-12-03T18:00:00Z = 1:00 PM EST (America/New_York, UTC-5).
const BASE_MS = Date.UTC(2026, 11, 3, 18, 0, 0);

// 1. Same-day finish in 12-hour and 24-hour formats.
const sameDayInput = {
  state: 'printing' as const,
  progress: 0.25,
  printDurationS: 1800, // 30 min elapsed -> 90 min left (1:00 PM -> 2:30 PM)
  nowMs: BASE_MS,
};
const computed = computePrintFinishEpochMs(sameDayInput);
assert.ok(computed !== null);
assert.equal(computed.remainingS, 5400);
assert.equal(computed.finishEpochMs, BASE_MS + 5_400_000);

const text12 = formatPrintFinishTime(sameDayInput, {
  locale: 'en-US',
  timeZone: 'America/New_York',
  hour12: true,
});
assert.equal(text12, '2:30 PM');

const text24 = formatPrintFinishTime(sameDayInput, {
  locale: 'en-GB',
  timeZone: 'America/New_York',
  hour12: false,
});
assert.equal(text24, '14:30');

// 2. Next-day ("Tomorrow") rollover.
const overnightInput = {
  state: 'printing' as const,
  progress: 0.1,
  printDurationS: 7200, // 2h elapsed -> 18h left (1:00 PM -> Tomorrow 7:00 AM)
  nowMs: BASE_MS,
};
assert.equal(
  formatPrintFinishTime(overnightInput, {
    locale: 'en-US',
    timeZone: 'America/New_York',
    hour12: true,
  }),
  'Tomorrow 7:00 AM',
);
assert.equal(
  formatPrintFinishTime(overnightInput, {
    locale: 'en-GB',
    timeZone: 'America/New_York',
    hour12: false,
  }),
  'Tomorrow 07:00',
);

// 3. Multi-day future date (>= 2 days away).
const multiDayInput = {
  state: 'printing' as const,
  progress: 0.05,
  printDurationS: 9000, // 2.5h elapsed -> 47.5h left (Dec 3 1:00 PM -> Dec 5 12:30 PM)
  nowMs: BASE_MS,
};
assert.equal(
  formatPrintFinishTime(multiDayInput, {
    locale: 'en-US',
    timeZone: 'America/New_York',
    hour12: true,
  }),
  'Dec 5, 12:30 PM',
);

// 4. Prefers explicit estimatedRemainingS when provided.
const explicitRemaining = computePrintFinishEpochMs({
  state: 'printing',
  progress: 0.5,
  printDurationS: 1200,
  estimatedRemainingS: 3600,
  nowMs: BASE_MS,
});
assert.equal(explicitRemaining?.remainingS, 3600);

// 5. Hidden when paused, terminal, standby, stale, or below 60 s / 1% gates.
assert.equal(
  formatPrintFinishTime({ state: 'paused', progress: 0.5, printDurationS: 600, nowMs: BASE_MS }),
  null,
  'paused print must hide finish time',
);
assert.equal(formatPrintFinishTime({ state: 'complete', progress: 1, printDurationS: 600, nowMs: BASE_MS }), null);
assert.equal(
  formatPrintFinishTime({ state: 'printing', progress: 0.5, printDurationS: 600, stale: true, nowMs: BASE_MS }),
  null,
  'stale reading must hide finish time',
);
assert.equal(
  formatPrintFinishTime({ state: 'printing', progress: 0.5, printDurationS: 59, nowMs: BASE_MS }),
  null,
  'under 60 s elapsed must hide finish time',
);
assert.equal(
  formatPrintFinishTime({ state: 'printing', progress: 0.009, printDurationS: 120, nowMs: BASE_MS }),
  null,
  'under 1% progress must hide finish time',
);

console.log('print-finish-time: 12h/24h, Tomorrow, multi-day date, and eligibility gates verified.');
