import type { MoonrakerObjectSubscription } from './MoonrakerTransport';

/**
 * What the machine is doing right now, projected from the exact Klipper
 * objects Moonraker reports. Nothing here is inferred from a previous command:
 * a field the printer does not report stays absent rather than defaulting, so
 * a control surface can distinguish "not printing" from "not known".
 */
export type PrintJobState = 'standby' | 'printing' | 'paused' | 'complete' | 'cancelled' | 'error' | 'unknown';

export interface PrintJobTemperature {
  readonly actualC: number;
  readonly targetC: number;
}

export interface PrinterCapabilities {
  readonly headCount: number;
  readonly hasMultiHead: boolean;
  readonly hasU1ControlRpc: boolean;
  readonly hasU1StartParameters: boolean;
  readonly hasPauseAtLayer: boolean;
  readonly cavityLedObject?: string;
  readonly hasMotionReport: boolean;
  readonly hasU1CameraMonitor: boolean;
  readonly u1FirmwareTooOld: boolean;
}

export type ToolHeadDocking = 'unknown' | 'active' | 'parked';

export interface ToolHeadStatus {
  readonly headIndex: number;
  readonly actualC?: number;
  readonly targetC?: number;
  readonly docking: ToolHeadDocking;
  readonly switchCount?: number;
  readonly filamentType?: string;
  readonly colorRgba?: string;
  readonly hasFilament?: boolean;
}

export interface ToolHeadMappingEntry {
  readonly logicalSlot: number;
  readonly physicalHead: number;
}

export interface PrintJobSnapshot {
  readonly state: PrintJobState;
  /** Klippy's own readiness, which gates every lifecycle command. */
  readonly klippyState?: string;
  readonly filename?: string;
  readonly virtualSdActive?: boolean;
  /** `print_stats.message` — the failure text when the state is `error`. */
  readonly message?: string;
  /** 0–1, from the file position the printer reports. */
  readonly progress?: number;
  readonly currentLayer?: number;
  readonly totalLayers?: number;
  readonly printDurationS?: number;
  readonly totalDurationS?: number;
  readonly filamentUsedMm?: number;
  /**
   * File-progress extrapolation, not a firmware estimate: Moonraker reports no
   * remaining time, so this is `printDuration / progress - printDuration` and
   * is only produced once enough of the file has run for that to mean anything.
   * Present it as an approximation.
   */
  readonly estimatedRemainingS?: number;
  readonly extruder?: PrintJobTemperature;
  readonly bed?: PrintJobTemperature;
  readonly updatedAtMs: number;
  readonly capabilities?: PrinterCapabilities;
  readonly heads?: readonly ToolHeadStatus[];
  readonly filePosition?: number;
  readonly activePhysicalHead?: number;
  readonly speedFactor?: number;
  readonly fanSpeed?: number;
  readonly cavityLedOn?: boolean;
  readonly pauseAfterLayer?: number;
  readonly activeToolMap?: readonly ToolHeadMappingEntry[];
}

/** Exactly the objects this model reads; the subscription mirrors the query. */
export const PRINT_JOB_OBJECTS: MoonrakerObjectSubscription = Object.freeze({
  webhooks: null,
  print_stats: null,
  virtual_sdcard: null,
  display_status: null,
  extruder: null,
  heater_bed: null,
  exclude_object: null,
});

export const PRINT_JOB_QUERY_PATH =
  '/printer/objects/query?webhooks&print_stats&virtual_sdcard&display_status&extruder&heater_bed&exclude_object';

const EMPTY_SNAPSHOT: PrintJobSnapshot = Object.freeze({ state: 'unknown', updatedAtMs: 0 });

/**
 * Accumulates Klipper object state across one full query plus any number of
 * partial `notify_status_update` patches, and projects it into one immutable
 * snapshot. Patches are partial by design — Moonraker sends only what changed —
 * so the accumulator, not the projection, is the thing that must be merged.
 */
export interface ExcludeObjectItem {
  readonly name: string;
  readonly center?: readonly [number, number];
  readonly polygon: readonly (readonly [number, number])[];
  readonly excluded: boolean;
  readonly current: boolean;
}

export interface ExcludeObjectState {
  readonly available: boolean;
  readonly currentObject?: string;
  readonly hint?: string;
  readonly objects: readonly ExcludeObjectItem[];
}

const MAX_EXCLUDE_OBJECTS = 128;
const MAX_EXCLUDE_POLYGON_POINTS = 64;
const EXCLUDE_OBJECT_HINT =
  'Add [exclude_object] to printer.cfg and enable exclude_object in slicer settings to cancel individual objects mid-print.';

export class PrintJobStatusModel {
  private raw: Record<string, Record<string, unknown>> = Object.create(null) as Record<string, Record<string, unknown>>;
  private current: PrintJobSnapshot = EMPTY_SNAPSHOT;

  get snapshot(): PrintJobSnapshot {
    return this.current;
  }

  get excludeObject(): ExcludeObjectState {
    return projectExcludeObjectState(this.raw);
  }

  reset(): PrintJobSnapshot {
    this.raw = Object.create(null) as Record<string, Record<string, unknown>>;
    this.current = EMPTY_SNAPSHOT;
    return this.current;
  }

  /** Seed from `/printer/objects/query`, whose result wraps a `status` map. */
  applyQuery(payload: unknown, nowMs = Date.now()): PrintJobSnapshot {
    this.reset();
    const status = isRecord(payload) && isRecord(payload.status) ? payload.status : undefined;
    return this.applyStatus(status, nowMs);
  }

  /** Apply one `notify_status_update` params array (`[status, eventtime]`). */
  applyNotification(params: unknown, nowMs = Date.now()): PrintJobSnapshot | null {
    const status = Array.isArray(params) ? params[0] : params;
    if (!isRecord(status)) return null;
    // Own keys only: `in` would also find Object.prototype names such as
    // `constructor`, so an unrelated patch would refresh the snapshot.
    if (!Object.keys(status).some((key) => isTrackedObject(key))) return null;
    return this.applyStatus(status, nowMs);
  }

  private applyStatus(status: unknown, nowMs: number): PrintJobSnapshot {
    if (isRecord(status)) {
      for (const [object, value] of Object.entries(status)) {
        if (!isRecord(value)) continue;
        this.raw[object] = mergeRecords(this.raw[object] ?? {}, value);
      }
    }
    this.current = projectSnapshot(this.raw, nowMs);
    return this.current;
  }
}

/** Project one accumulated object map; exported for tests and headless callers. */
export function projectPrintJobSnapshot(
  status: Readonly<Record<string, Record<string, unknown>>>,
  nowMs = Date.now(),
): PrintJobSnapshot {
  return projectSnapshot(status, nowMs);
}

function parsePoint2(value: unknown): readonly [number, number] | undefined {
  if (!Array.isArray(value) || value.length < 2) return undefined;
  const x = value[0];
  const y = value[1];
  return typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)
    ? Object.freeze([x, y] as const)
    : undefined;
}

/** Project Klipper's `exclude_object` status object with bounded object & polygon counts. */
export function projectExcludeObjectState(raw: Readonly<Record<string, Record<string, unknown>>>): ExcludeObjectState {
  const eo = raw.exclude_object;
  if (!isRecord(eo)) {
    return Object.freeze({
      available: false,
      hint: EXCLUDE_OBJECT_HINT,
      objects: Object.freeze([]),
    });
  }
  const currentObject =
    typeof eo.current_object === 'string' && eo.current_object.length > 0 ? eo.current_object : undefined;
  const excludedSet = new Set<string>();
  if (Array.isArray(eo.excluded_objects)) {
    for (const item of eo.excluded_objects.slice(0, MAX_EXCLUDE_OBJECTS)) {
      if (typeof item === 'string' && item.length > 0) excludedSet.add(item);
    }
  }
  const objects: ExcludeObjectItem[] = [];
  if (Array.isArray(eo.objects)) {
    for (const item of eo.objects.slice(0, MAX_EXCLUDE_OBJECTS)) {
      if (!isRecord(item) || typeof item.name !== 'string' || item.name.length === 0) continue;
      const center = parsePoint2(item.center);
      const polygon: (readonly [number, number])[] = [];
      if (Array.isArray(item.polygon)) {
        for (const pt of item.polygon.slice(0, MAX_EXCLUDE_POLYGON_POINTS)) {
          const parsed = parsePoint2(pt);
          if (parsed) polygon.push(parsed);
        }
      }
      objects.push(
        Object.freeze({
          name: item.name,
          ...(center ? { center } : {}),
          polygon: Object.freeze(polygon),
          excluded: excludedSet.has(item.name),
          current: currentObject === item.name,
        }),
      );
    }
  }
  return Object.freeze({
    available: true,
    ...(currentObject ? { currentObject } : {}),
    objects: Object.freeze(objects),
  });
}

function projectSnapshot(raw: Readonly<Record<string, Record<string, unknown>>>, nowMs: number): PrintJobSnapshot {
  const printStats = raw.print_stats ?? {};
  const virtualSd = raw.virtual_sdcard ?? {};
  const display = raw.display_status ?? {};
  const info = isRecord(printStats.info) ? printStats.info : {};

  const progress = firstFinite([virtualSd.progress, display.progress]);
  const printDurationS = finiteOrUndefined(printStats.print_duration);
  const snapshot: {
    state: PrintJobState;
    updatedAtMs: number;
    [key: string]: unknown;
  } = {
    state: normalizeState(printStats.state),
    updatedAtMs: nowMs,
  };

  assign(snapshot, 'klippyState', stringOrUndefined((raw.webhooks ?? {}).state));
  assign(snapshot, 'filename', nonEmptyString(printStats.filename));
  assign(snapshot, 'virtualSdActive', typeof virtualSd.is_active === 'boolean' ? virtualSd.is_active : undefined);
  assign(snapshot, 'message', nonEmptyString(printStats.message));
  assign(snapshot, 'progress', progress === undefined ? undefined : clamp01(progress));
  assign(snapshot, 'currentLayer', positiveInteger(info.current_layer));
  assign(snapshot, 'totalLayers', positiveInteger(info.total_layer));
  assign(snapshot, 'printDurationS', printDurationS);
  assign(snapshot, 'totalDurationS', finiteOrUndefined(printStats.total_duration));
  assign(snapshot, 'filamentUsedMm', finiteOrUndefined(printStats.filament_used));
  assign(snapshot, 'estimatedRemainingS', estimateRemaining(progress, printDurationS));
  assign(snapshot, 'extruder', temperature(raw.extruder));
  assign(snapshot, 'bed', temperature(raw.heater_bed));
  const filePos = positiveInteger(virtualSd.file_position);
  if (filePos !== undefined && filePos <= Number.MAX_SAFE_INTEGER) {
    snapshot.filePosition = filePos;
  }
  const gcodeMove = raw.gcode_move ?? {};
  const speedFactor = finiteOrUndefined(gcodeMove.speed_factor);
  if (speedFactor !== undefined && speedFactor >= 0) {
    snapshot.speedFactor = speedFactor;
  }
  const fan = raw.fan ?? {};
  const fanSpeed = finiteOrUndefined(fan.speed);
  if (fanSpeed !== undefined && fanSpeed >= 0) {
    snapshot.fanSpeed = clamp01(fanSpeed);
  }
  const cavityLed = raw['led cavity_led'];
  if (isRecord(cavityLed) && Array.isArray(cavityLed.color_data) && Array.isArray(cavityLed.color_data[0])) {
    const channels = cavityLed.color_data[0] as unknown[];
    let sawNum = false;
    let on = false;
    for (const ch of channels) {
      if (typeof ch === 'number' && Number.isFinite(ch)) {
        sawNum = true;
        if (ch > 0.01) on = true;
      }
    }
    if (sawNum) snapshot.cavityLedOn = on;
  }
  const pauseMacro = raw['gcode_macro SET_PRINT_STATS_INFO'];
  if (isRecord(pauseMacro)) {
    const pal = pauseMacro.pause_at_layer;
    if (isRecord(pal)) {
      if (pal.enable === true) {
        const layer = positiveInteger(pal.layer);
        if (layer !== undefined && layer >= 1) snapshot.pauseAfterLayer = layer - 1;
      }
    } else {
      const layer = positiveInteger(pal);
      if (layer !== undefined && layer >= 1) snapshot.pauseAfterLayer = layer - 1;
    }
  }
  return Object.freeze(snapshot) as PrintJobSnapshot;
}

function isTrackedObject(key: string): boolean {
  if (Object.hasOwn(PRINT_JOB_OBJECTS, key)) return true;
  if (
    key === 'exclude_object' ||
    key === 'gcode_move' ||
    key === 'fan' ||
    key === 'toolhead' ||
    key === 'print_task_config' ||
    key === 'filament_detect' ||
    key === 'motion_report' ||
    key === 'gcode_macro SET_PRINT_STATS_INFO'
  ) {
    return true;
  }
  if (key.startsWith('extruder')) {
    const suffix = key.slice('extruder'.length);
    if (/^[1-9][0-9]*$/.test(suffix)) {
      const idx = Number.parseInt(suffix, 10);
      return idx >= 1 && idx <= 15;
    }
  }
  if (
    key.startsWith('led ') ||
    key.startsWith('neopixel ') ||
    key.startsWith('output_pin ') ||
    key.startsWith('filament_motion_sensor ')
  ) {
    return true;
  }
  return false;
}

/** True when the machine is running or holding a job the operator can control. */
export function isActivePrintState(state: PrintJobState): boolean {
  return state === 'printing' || state === 'paused';
}

export function describePrintJobState(snapshot: PrintJobSnapshot): string {
  switch (snapshot.state) {
    case 'printing':
      return snapshot.filename ? `Printing ${snapshot.filename}` : 'Printing';
    case 'paused':
      return snapshot.filename ? `Paused — ${snapshot.filename}` : 'Paused';
    case 'complete':
      return snapshot.filename ? `Finished ${snapshot.filename}` : 'Finished';
    case 'cancelled':
      return 'Cancelled';
    case 'error':
      return snapshot.message ? `Error: ${snapshot.message}` : 'Error';
    case 'standby':
      return 'Idle';
    default:
      return 'State not reported';
  }
}

/** `1h 04m` / `12m 30s` / `45s`, or an em dash when the printer reports nothing. */
export function formatDuration(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  if (minutes > 0) return `${minutes}m ${String(rest).padStart(2, '0')}s`;
  return `${rest}s`;
}

function estimateRemaining(progress: number | undefined, printDurationS: number | undefined): number | undefined {
  // Below a couple of percent the extrapolation is dominated by heat-up and
  // start G-code, and would report a wildly wrong number with false precision.
  if (progress === undefined || printDurationS === undefined) return undefined;
  if (progress <= 0.02 || progress >= 1 || printDurationS <= 0) return undefined;
  const remaining = printDurationS / progress - printDurationS;
  return Number.isFinite(remaining) && remaining >= 0 ? remaining : undefined;
}

function normalizeState(value: unknown): PrintJobState {
  const state = typeof value === 'string' ? value.toLowerCase() : '';
  switch (state) {
    case 'printing':
    case 'paused':
    case 'complete':
    case 'cancelled':
    case 'error':
    case 'standby':
      return state;
    case 'canceled':
      return 'cancelled';
    default:
      return 'unknown';
  }
}

function temperature(source: Record<string, unknown> | undefined): PrintJobTemperature | undefined {
  const actualC = finiteOrUndefined(source?.temperature);
  if (actualC === undefined) return undefined;
  return Object.freeze({ actualC, targetC: finiteOrUndefined(source?.target) ?? 0 });
}

/**
 * Merge one status patch into an accumulated object. Nested records (notably
 * `print_stats.info`) merge field-by-field: Moonraker may report only the
 * layer that changed, and replacing the record wholesale would drop the total.
 */
function mergeRecords(previous: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  // Without a prototype, a patch key `__proto__` is an ordinary field; on an
  // object literal the assignment below would replace the record's prototype
  // and let a patch supply fields (`state`, `info`) by inheritance.
  const merged: Record<string, unknown> = Object.assign(Object.create(null) as Record<string, unknown>, previous);
  for (const [key, value] of Object.entries(patch)) {
    const existing = merged[key];
    merged[key] = isRecord(existing) && isRecord(value) ? mergeRecords(existing, value) : value;
  }
  return merged;
}

function assign(target: Record<string, unknown>, key: string, value: unknown): void {
  if (value !== undefined) target[key] = value;
}

function firstFinite(values: readonly unknown[]): number | undefined {
  for (const value of values) {
    const parsed = finiteOrUndefined(value);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

function finiteOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
