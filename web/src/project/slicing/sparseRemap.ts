import { cloneJson } from '../domain/canonical';
import { visitFacetRefinementAssignedValues } from '../domain/facetRefinement';
import { FILAMENT_VECTOR_KEYS } from './filamentVectorKeys';
import type { FilamentId, PhysicalFilamentId } from '../domain/ids';
import type { ConfigMap, JsonValue, PhysicalFilament, ProjectPlate, ProjectState } from '../domain/model';
import { resolveFilament } from '../domain/selectors';
import { STRING_VECTOR_KEYS } from '../../settings/configSerialization';

export const SINGLE_EXTRUDER_REMAP_DETAIL_CODE = 'single-extruder-remap';
export const SINGLE_EXTRUDER_REMAP_HELP =
  'Only one physical filament is used on this plate, so one-plate slice projection will remap it to tool 1 with its own settings; the canonical project remains unchanged.';

/**
 * Additional per-filament vector keys written by BBS/profile configs beyond
 * `FILAMENT_VECTOR_KEYS`.
 */
const EXTRA_FILAMENT_VECTOR_KEYS: readonly string[] = [
  'filament_colour',
  'extruder_colour',
  'filament_settings_id',
  'filament_ids',
  'filament_multi_colors',
  'default_filament_profile',
  'filament_map',
];

const ALL_FILAMENT_VECTOR_KEYS: readonly string[] = [...FILAMENT_VECTOR_KEYS, ...EXTRA_FILAMENT_VECTOR_KEYS];

/**
 * String-valued keys whose scalar payloads legitimately contain `;` or `,`
 * (G-code comments, free-form notes, ramming tables). Only JSON arrays are
 * sliced for these keys; scalar strings are never split.
 */
const UNSPLITTABLE_STRING_VECTOR_KEYS: ReadonlySet<string> = new Set([
  'adaptive_pressure_advance_model',
  'filament_end_gcode',
  'filament_notes',
  'filament_ramming_parameters',
  'filament_start_gcode',
]);

/** 1-based filament slot override keys (`0` = inherit/default). */
const SLOT_INDEX_CONFIG_KEYS: readonly string[] = [
  'extruder',
  'wall_filament',
  'sparse_infill_filament',
  'solid_infill_filament',
  'support_filament',
  'support_interface_filament',
];

export interface SparseSingleExtruderRemap {
  readonly filamentId: PhysicalFilamentId;
  readonly filamentName: string;
  /** Zero-based index in `state.filaments.physical`. */
  readonly sourceIndex: number;
  /** Original zero-based canonical `toolId` (`>= 1`). */
  readonly sourceToolId: number;
}

export interface SparseSingleExtruderRemapNotice {
  readonly filamentId: PhysicalFilamentId;
  readonly filamentName: string;
  readonly fromToolId: number;
  readonly toToolId: 0;
  readonly warning: string;
}

/** Deterministic operator-visible disclosure message for a remapped sparse plate. */
export function sparseSingleExtruderRemapWarning(remap: SparseSingleExtruderRemap): string {
  return (
    `${remap.filamentName} is assigned to physical tool ${remap.sourceToolId + 1}, ` +
    'but the selected printer declares 1 tool. Slicing this plate will remap it to tool 1 ' +
    'while preserving its filament settings.'
  );
}

/**
 * True when the project's declared `nozzle_diameter` explicitly names exactly
 * one physical extruder nozzle (e.g. Elegoo Centauri Carbon `["0.4"]` or `"0.4"`).
 * Multi-head printers (`["0.4","0.4","0.4","0.4"]`) and undeclared configs return false.
 */
export function isSingleExtruderProjectState(state: ProjectState): boolean {
  const raw =
    state.config.nozzle_diameter !== undefined && state.config.nozzle_diameter !== null
      ? state.config.nozzle_diameter
      : state.settingsBaseConfig?.nozzle_diameter;
  return parseNozzleDiameterCount(raw) === 1;
}

function parseNozzleDiameterCount(value: JsonValue | undefined): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? 1 : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parts = trimmed.split(/[;,]/);
    if (parts.some((part) => !part.trim())) return undefined;
    const nums = parts.map((part) => Number(part.trim()));
    return nums.every((n) => Number.isFinite(n) && n > 0) ? nums.length : undefined;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return undefined;
    for (const item of value) {
      if (typeof item === 'number') {
        if (!Number.isFinite(item) || item <= 0) return undefined;
      } else if (typeof item === 'string') {
        const trimmed = item.trim();
        const n = trimmed ? Number(trimmed) : Number.NaN;
        if (!Number.isFinite(n) || n <= 0) return undefined;
      } else {
        return undefined;
      }
    }
    return value.length;
  }
  return undefined;
}

function parsePositiveSlotIndex(value: JsonValue | undefined): number | undefined {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 1 ? value : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : undefined;
  }
  return undefined;
}

function configHasConflictingSlot(config: ConfigMap, keys: readonly string[], expectedSlot: number): boolean {
  for (const key of keys) {
    if (!Object.hasOwn(config, key)) continue;
    const slot = parsePositiveSlotIndex(config[key]);
    if (slot !== undefined && slot !== expectedSlot) return true;
  }
  return false;
}

function collectObjectFilamentIds(object: ProjectPlate['objects'][number], out: Set<FilamentId>): void {
  if (object.filamentId) out.add(object.filamentId);
  for (const volume of object.volumes) {
    if (volume.filamentId) out.add(volume.filamentId);
    for (const assignment of volume.annotations.color) out.add(assignment.value);
    if (volume.annotations.refinement?.color) {
      visitFacetRefinementAssignedValues(volume.annotations.refinement.color, (value) => out.add(value));
    }
  }
  for (const range of object.layerRanges) {
    if (range.filamentId) out.add(range.filamentId);
  }
}

/**
 * Determine whether `plate` uses strictly one physical filament assigned to a
 * non-zero tool slot (`toolId >= 1`) with no unassigned model volumes, no
 * mixed/FullSpectrum filaments, no conflicting slot overrides, no conflicting
 * plate layer events, and no non-printable objects referencing other filaments.
 */
export function findSingleExtruderSparseRemap(
  state: ProjectState,
  plate: ProjectPlate,
): SparseSingleExtruderRemap | undefined {
  const used = new Set<FilamentId>();
  let printableModelVolumeCount = 0;
  let hasUnassignedModelVolume = false;

  const printableObjects: ProjectPlate['objects'][number][] = [];
  const nonPrintableObjects: ProjectPlate['objects'][number][] = [];
  for (const object of plate.objects) {
    if (object.instances.some((instance) => instance.printable)) {
      printableObjects.push(object);
    } else {
      nonPrintableObjects.push(object);
    }
  }

  for (const object of printableObjects) {
    if (object.filamentId) used.add(object.filamentId);
    for (const volume of object.volumes) {
      if (volume.role === 'model') {
        printableModelVolumeCount += 1;
        const resolved = resolveFilament(object, volume).effective;
        if (resolved) used.add(resolved);
        else hasUnassignedModelVolume = true;
        for (const assignment of volume.annotations.color) used.add(assignment.value);
        if (volume.annotations.refinement?.color) {
          visitFacetRefinementAssignedValues(volume.annotations.refinement.color, (value) => used.add(value));
        }
      } else if (volume.role === 'parameter-modifier') {
        if (volume.filamentId) used.add(volume.filamentId);
      }
    }
    for (const range of object.layerRanges) {
      const resolved = resolveFilament(object, range).effective;
      if (resolved) used.add(resolved);
    }
  }
  if (plate.wipeTower?.enabled && plate.wipeTower.filamentId) {
    used.add(plate.wipeTower.filamentId);
  }

  if (printableModelVolumeCount === 0 || hasUnassignedModelVolume || used.size !== 1) {
    return undefined;
  }

  const [soleId] = used;
  let sourceIndex = -1;
  let target: PhysicalFilament | undefined;
  for (let index = 0; index < state.filaments.physical.length; index += 1) {
    const candidate = state.filaments.physical[index];
    if (candidate.id === soleId) {
      sourceIndex = index;
      target = candidate;
    }
  }
  if (!target || sourceIndex < 0 || target.toolId < 1) {
    return undefined;
  }

  const nonPrintableRefs = new Set<FilamentId>();
  for (const object of nonPrintableObjects) {
    collectObjectFilamentIds(object, nonPrintableRefs);
  }
  for (const refId of nonPrintableRefs) {
    if (refId !== target.id) return undefined;
  }

  const sourceSlot = sourceIndex + 1;
  if (configHasConflictingSlot(state.config, SLOT_INDEX_CONFIG_KEYS, sourceSlot)) return undefined;
  if (configHasConflictingSlot(plate.config, SLOT_INDEX_CONFIG_KEYS, sourceSlot)) return undefined;
  if (plate.wipeTower?.enabled) {
    if (configHasConflictingSlot(state.config, ['wipe_tower_filament'], sourceSlot)) return undefined;
    if (configHasConflictingSlot(plate.config, ['wipe_tower_filament'], sourceSlot)) return undefined;
  }
  for (const object of printableObjects) {
    if (configHasConflictingSlot(object.config, SLOT_INDEX_CONFIG_KEYS, sourceSlot)) return undefined;
    for (const volume of object.volumes) {
      if (configHasConflictingSlot(volume.config, SLOT_INDEX_CONFIG_KEYS, sourceSlot)) return undefined;
    }
    for (const range of object.layerRanges) {
      if (configHasConflictingSlot(range.config, SLOT_INDEX_CONFIG_KEYS, sourceSlot)) return undefined;
    }
  }

  for (const entry of state.customGcode) {
    if (entry.scope !== 'plate' || entry.plateId !== plate.id || !entry.layerEvent) continue;
    const event = entry.layerEvent;
    if (event.type === 'tool-change') return undefined;
    if (event.filamentId !== undefined && event.filamentId !== target.id) return undefined;
    if (
      event.type === 'color-change' &&
      event.toolIndex !== undefined &&
      event.toolIndex >= 1 &&
      event.toolIndex !== sourceSlot
    ) {
      return undefined;
    }
  }

  return {
    filamentId: target.id,
    filamentName: target.name,
    sourceIndex,
    sourceToolId: target.toolId,
  };
}

function sliceFilamentVectorConfig(
  config: ConfigMap,
  sourceIndex: number,
  targetConfig?: ConfigMap,
  overrideKeys?: ConfigMap,
): void {
  for (const key of ALL_FILAMENT_VECTOR_KEYS) {
    if (!Object.hasOwn(config, key)) continue;
    const raw = config[key];
    const hasExplicitOverride = overrideKeys !== undefined && Object.hasOwn(overrideKeys, key);
    const targetValue =
      !hasExplicitOverride && targetConfig !== undefined && Object.hasOwn(targetConfig, key)
        ? targetConfig[key]
        : undefined;
    if (Array.isArray(raw)) {
      if (raw.length === 0) continue;
      if (key === 'filament_map') {
        config[key] = [typeof raw[0] === 'number' ? 1 : '1'];
      } else if (targetValue !== undefined && targetValue !== null) {
        config[key] = Array.isArray(targetValue)
          ? targetValue.length > 0
            ? [cloneJson(targetValue[0])]
            : [cloneJson(sourceIndex < raw.length ? raw[sourceIndex] : raw[raw.length - 1])]
          : [cloneJson(targetValue)];
      } else {
        const picked = sourceIndex < raw.length ? raw[sourceIndex] : raw[raw.length - 1];
        config[key] = [cloneJson(picked)];
      }
      continue;
    }
    if (typeof raw === 'string' && !UNSPLITTABLE_STRING_VECTOR_KEYS.has(key)) {
      const delimiter = STRING_VECTOR_KEYS.has(key)
        ? ';'
        : raw.includes(',')
          ? ','
          : raw.includes(';')
            ? ';'
            : undefined;
      if (delimiter && raw.includes(delimiter)) {
        const parts = raw.split(delimiter);
        if (parts.length > 1) {
          config[key] =
            key === 'filament_map'
              ? '1'
              : typeof targetValue === 'string' && targetValue.length > 0
                ? targetValue
                : (parts[sourceIndex] ?? parts[parts.length - 1]);
        }
      }
    }
  }

  if (Object.hasOwn(config, 'flush_volumes_matrix')) {
    const raw = config.flush_volumes_matrix;
    if (Array.isArray(raw) && raw.length > 0) {
      config.flush_volumes_matrix = [typeof raw[0] === 'number' ? 0 : '0'];
    } else if (typeof raw === 'string' && (raw.includes(',') || raw.includes(';'))) {
      config.flush_volumes_matrix = '0';
    }
  }
  if (Object.hasOwn(config, 'flush_volumes_vector')) {
    const raw = config.flush_volumes_vector;
    if (Array.isArray(raw) && raw.length >= 2) {
      const pairIndex = Math.min(sourceIndex * 2, raw.length - 2);
      config.flush_volumes_vector = [cloneJson(raw[pairIndex]), cloneJson(raw[pairIndex + 1])];
    } else if (typeof raw === 'string' && raw.includes(',')) {
      const parts = raw.split(',');
      if (parts.length >= 2) {
        const pairIndex = Math.min(sourceIndex * 2, parts.length - 2);
        config.flush_volumes_vector = `${parts[pairIndex]},${parts[pairIndex + 1]}`;
      }
    }
  }
}

function rewriteMatchingSlotConfig(config: ConfigMap, sourceSlot: number): void {
  const keys = [...SLOT_INDEX_CONFIG_KEYS, 'wipe_tower_filament'];
  for (const key of keys) {
    if (!Object.hasOwn(config, key)) continue;
    const raw = config[key];
    const parsed = parsePositiveSlotIndex(raw);
    if (parsed !== sourceSlot) continue;
    config[key] = typeof raw === 'number' ? 1 : '1';
  }
}

/**
 * Mutate a cloned one-plate `ProjectState` in place so that the sole used
 * physical filament at `remap.sourceIndex` becomes tool 0 (`T0` / slot 1) while
 * preserving its ID, color, material, temperatures, flow, volumetric speed,
 * and every per-filament vector option.
 */
export function applySingleExtruderSparseRemap(
  state: ProjectState,
  plate: ProjectPlate,
  remap: SparseSingleExtruderRemap,
): SparseSingleExtruderRemapNotice {
  const sourceIndex = remap.sourceIndex;
  const sourceSlot = sourceIndex + 1;
  const target = cloneJson(state.filaments.physical[sourceIndex]);
  target.toolId = 0;

  state.printer.toolCount = 1;
  state.filaments.physical = [target];
  state.filaments.mixed = [];

  if (
    plate.wipeTower &&
    !plate.wipeTower.enabled &&
    plate.wipeTower.filamentId &&
    plate.wipeTower.filamentId !== target.id
  ) {
    delete plate.wipeTower.filamentId;
  }

  sliceFilamentVectorConfig(state.config, sourceIndex, target.config, state.settingsOverrides);
  rewriteMatchingSlotConfig(state.config, sourceSlot);
  if (state.settingsBaseConfig) {
    sliceFilamentVectorConfig(state.settingsBaseConfig, sourceIndex, target.config, state.settingsOverrides);
    rewriteMatchingSlotConfig(state.settingsBaseConfig, sourceSlot);
  }
  if (state.settingsOverrides) {
    sliceFilamentVectorConfig(state.settingsOverrides, sourceIndex);
    rewriteMatchingSlotConfig(state.settingsOverrides, sourceSlot);
  }
  rewriteMatchingSlotConfig(plate.config, sourceSlot);
  for (const object of plate.objects) {
    rewriteMatchingSlotConfig(object.config, sourceSlot);
    for (const volume of object.volumes) {
      rewriteMatchingSlotConfig(volume.config, sourceSlot);
    }
    for (const range of object.layerRanges) {
      rewriteMatchingSlotConfig(range.config, sourceSlot);
    }
  }
  for (const entry of state.customGcode) {
    if (entry.layerEvent && entry.layerEvent.toolIndex === sourceSlot) {
      entry.layerEvent.toolIndex = 1;
    }
  }

  return Object.freeze({
    filamentId: remap.filamentId,
    filamentName: remap.filamentName,
    fromToolId: remap.sourceToolId,
    toToolId: 0 as const,
    warning: sparseSingleExtruderRemapWarning(remap),
  });
}
