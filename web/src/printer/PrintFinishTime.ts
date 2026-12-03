/**
 * Wall-clock estimated print finish time formatter.
 *
 * Kept at the host presentation layer (outside `orcaxr-printer`'s locale- and
 * timezone-independent `summarizePrinterStatus`) so formatting honors the
 * operator's local timezone and 12/24-hour clock preference while keeping
 * core status vectors deterministic.
 */

import type { PrintJobState } from './PrintJobStatus';

/** Minimum active print time (seconds) before extrapolating a finish clock time. */
export const MIN_FINISH_TIME_ELAPSED_S = 60;
/** Minimum fractional progress (0..1) before extrapolating a finish clock time. */
export const MIN_FINISH_TIME_PROGRESS = 0.01;
/** Upper sanity bound on extrapolated remaining duration (30 days). */
export const MAX_FINISH_TIME_REMAINING_S = 30 * 24 * 3600;

export interface PrintFinishTimeInput {
  readonly state: PrintJobState;
  readonly progress?: number;
  readonly printDurationS?: number;
  readonly estimatedRemainingS?: number;
  readonly stale?: boolean;
  readonly nowMs: number;
}

export interface PrintFinishTimeFormatOptions {
  readonly locale?: string;
  readonly timeZone?: string;
  readonly hour12?: boolean;
  readonly tomorrowLabel?: string;
}

export type FinishDayKind = 'today' | 'tomorrow' | 'future';

export interface ComputedPrintFinish {
  readonly finishEpochMs: number;
  readonly remainingS: number;
}

/**
 * Computes the estimated finish timestamp (epoch ms) for an actively printing job.
 *
 * Returns `null` when the print is paused/idle/terminal, when the reading is stale,
 * before 60 s elapsed or 1% progress, or when remaining duration cannot be established.
 */
export function computePrintFinishEpochMs(input: PrintFinishTimeInput): ComputedPrintFinish | null {
  if (input.stale === true || input.state !== 'printing') return null;
  if (!Number.isFinite(input.nowMs)) return null;

  const elapsed = input.printDurationS;
  const progress = input.progress;
  if (
    typeof elapsed !== 'number' ||
    !Number.isFinite(elapsed) ||
    elapsed < MIN_FINISH_TIME_ELAPSED_S ||
    typeof progress !== 'number' ||
    !Number.isFinite(progress) ||
    progress < MIN_FINISH_TIME_PROGRESS ||
    progress >= 1
  ) {
    return null;
  }

  let remainingS: number;
  if (
    typeof input.estimatedRemainingS === 'number' &&
    Number.isFinite(input.estimatedRemainingS) &&
    input.estimatedRemainingS > 0
  ) {
    remainingS = input.estimatedRemainingS;
  } else {
    remainingS = (elapsed * (1 - progress)) / progress;
  }

  if (!Number.isFinite(remainingS) || remainingS <= 0 || remainingS > MAX_FINISH_TIME_REMAINING_S) {
    return null;
  }

  return Object.freeze({
    finishEpochMs: input.nowMs + Math.round(remainingS * 1000),
    remainingS,
  });
}

function localCalendarDayNumber(epochMs: number, timeZone?: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    ...(timeZone ? { timeZone } : {}),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(epochMs));
  let year = 1970;
  let month = 1;
  let day = 1;
  for (const part of parts) {
    if (part.type === 'year') year = Number(part.value);
    else if (part.type === 'month') month = Number(part.value);
    else if (part.type === 'day') day = Number(part.value);
  }
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

/**
 * Formats an estimated wall-clock finish time in the operator's timezone and
 * 12/24-hour clock format (e.g. `2:35 PM`, `14:35`, `Tomorrow 8:12 AM`, or
 * `Dec 5, 8:12 AM`), or returns `null` when no useful estimate is available.
 */
export function formatPrintFinishTime(
  input: PrintFinishTimeInput,
  options: PrintFinishTimeFormatOptions = {},
): string | null {
  const computed = computePrintFinishEpochMs(input);
  if (!computed) return null;

  const finishDate = new Date(computed.finishEpochMs);
  const timeText = new Intl.DateTimeFormat(options.locale, {
    ...(options.timeZone ? { timeZone: options.timeZone } : {}),
    hour: options.hour12 === false ? '2-digit' : 'numeric',
    minute: '2-digit',
    ...(options.hour12 === undefined ? {} : { hour12: options.hour12 }),
  }).format(finishDate);

  const dayDiff =
    localCalendarDayNumber(computed.finishEpochMs, options.timeZone) -
    localCalendarDayNumber(input.nowMs, options.timeZone);

  if (dayDiff <= 0) return timeText;
  if (dayDiff === 1) return `${options.tomorrowLabel ?? 'Tomorrow'} ${timeText}`;

  const dateText = new Intl.DateTimeFormat(options.locale, {
    ...(options.timeZone ? { timeZone: options.timeZone } : {}),
    month: 'short',
    day: 'numeric',
  }).format(finishDate);
  return `${dateText}, ${timeText}`;
}
