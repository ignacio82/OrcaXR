import { MoonrakerTransportError } from './MoonrakerTypes';

const MAX_FILAMENT_SLOTS = 32;

export interface MoonrakerRequestPort {
  request<T>(path: string, options?: { readonly signal?: AbortSignal; readonly operation?: string }): Promise<T>;
}

export interface MoonrakerFilamentSlot {
  readonly slotIndex: number;
  readonly colorHex: string;
  /** The plain filament type the slicer understands, such as PLA. */
  readonly material: string;
  /** The sanitized raw `filament_type` string before family normalization. */
  readonly materialRaw?: string;
  /**
   * The machine's finer grade — Matte, SnapSpeed — when it reports one.
   *
   * Kept apart from `material` on purpose: the type becomes `filament_type`
   * in the exported 3MF and is matched against the pinned compatibility
   * table, so folding "Matte" into it would describe a material no slicer
   * knows. Two slots of the same type and different grades are otherwise
   * indistinguishable in the palette, which is the case worth showing.
   */
  readonly subType?: string;
  readonly vendor: string;
  readonly present?: boolean;
  readonly nozzleDiameterMm?: number;
}

/** Query Snapmaker's Moonraker extension without leaking its untyped payload into UI code. */
export async function queryMoonrakerFilamentSlots(
  transport: MoonrakerRequestPort,
  signal?: AbortSignal,
): Promise<readonly MoonrakerFilamentSlot[]> {
  const result = await transport.request<unknown>('/printer/objects/query?print_task_config=&filament_detect=', {
    signal,
    operation: 'query_filament_slots',
  });
  return parseMoonrakerFilamentSlots(result);
}

export function parseMoonrakerFilamentSlots(result: unknown): readonly MoonrakerFilamentSlot[] {
  const statusRec = record(record(result)?.status);
  const config = record(statusRec?.print_task_config);
  if (!config) throw invalidResponse();

  const colors = stringLikeArray(config.filament_color_rgba);
  const types = stringLikeArray(config.filament_type);
  const subTypes = stringLikeArray(config.filament_sub_type);
  const vendors = stringLikeArray(config.filament_vendor);
  const exists = scalarArray(config.filament_exist);
  const detectState = scalarArray(record(statusRec?.filament_detect)?.state);
  if (!colors) throw invalidResponse();

  const slots: MoonrakerFilamentSlot[] = [];
  for (let index = 0; index < Math.min(colors.length, MAX_FILAMENT_SLOTS); index += 1) {
    let present: boolean | undefined;
    if (exists && index < exists.length) {
      present = loadedValue(exists[index]);
    } else if (detectState && index < detectState.length) {
      present = loadedValue(detectState[index]);
    }
    const extKey = index === 0 ? 'extruder' : `extruder${index}`;
    const extObj = record(statusRec?.[extKey]);
    const rawNozzle = extObj?.nozzle_diameter;
    const nozzleDiameterMm =
      typeof rawNozzle === 'number' && Number.isFinite(rawNozzle) && rawNozzle > 0 ? rawNozzle : undefined;
    const rawMaterial = safeLabel(types?.[index]);
    const subType = safeLabel(subTypes?.[index]);
    slots.push(
      Object.freeze({
        slotIndex: index,
        colorHex: normalizedColor(colors[index]),
        material: normalizedMaterial(types?.[index]),
        ...(rawMaterial ? { materialRaw: rawMaterial } : {}),
        ...(subType ? { subType } : {}),
        vendor: safeLabel(vendors?.[index]),
        ...(present !== undefined ? { present } : {}),
        ...(nozzleDiameterMm !== undefined ? { nozzleDiameterMm } : {}),
      }),
    );
  }
  return Object.freeze(slots);
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function scalarArray(value: unknown): readonly unknown[] | null {
  return Array.isArray(value) && value.length <= MAX_FILAMENT_SLOTS * 4 ? value : null;
}

function stringLikeArray(value: unknown): readonly string[] | null {
  const values = scalarArray(value);
  if (!values || values.some((entry) => typeof entry !== 'string' && typeof entry !== 'number')) return null;
  return values.map(String);
}

function loadedValue(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function normalizedColor(value: string | undefined): string {
  const raw = (value ?? '').trim().replace(/^#/, '');
  const match = /^[0-9a-f]{6}/i.exec(raw);
  return `#${(match?.[0] ?? 'FFFFFF').toUpperCase()}`;
}

/**
 * Reduce a filament name to the family the printer and the slicer can agree on.
 * A slot reported as "PLA-CF" and a profile sliced for "PLA+" are the same
 * material for compatibility purposes, so both sides must normalize identically.
 */
export function normalizeFilamentMaterial(value: string | undefined): string {
  const material = safeLabel(value).toUpperCase();
  for (const known of ['PETG', 'PLA', 'ABS', 'ASA', 'TPU', 'PC', 'PVA', 'BVOH', 'HIPS']) {
    if (material.startsWith(known)) return known;
  }
  if (material.startsWith('PA')) return 'PA';
  return material || 'UNKNOWN';
}

function normalizedMaterial(value: string | undefined): string {
  return normalizeFilamentMaterial(value);
}

function safeLabel(value: string | undefined): string {
  return [...(value ?? '')]
    .filter((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint > 0x1f && codePoint !== 0x7f;
    })
    .join('')
    .trim()
    .slice(0, 128);
}

function invalidResponse(): MoonrakerTransportError {
  return new MoonrakerTransportError('invalid_response', 'query_filament_slots');
}
