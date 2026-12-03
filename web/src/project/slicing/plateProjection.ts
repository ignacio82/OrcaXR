import type { AssetPayload } from '../assets';
import { cloneJson, cloneProjectState, deepFreeze, projectFingerprint } from '../domain/canonical';
import type { AssetId, PlateId } from '../domain/ids';
import { assertValidProjectState } from '../domain/validation';
import type { ProjectArchiveSnapshot } from '../ports';
import {
  applySingleExtruderSparseRemap,
  findSingleExtruderSparseRemap,
  isSingleExtruderProjectState,
  type SparseSingleExtruderRemapNotice,
} from './sparseRemap';
import type { CanonicalProjectSliceGuard, CanonicalProjectSliceSnapshot } from './types';

export interface PlateProjectionOptions {
  /**
   * Explicit target physical tool count. When `1`, a plate using strictly one
   * physical filament on a non-zero tool slot is remapped to tool 0 (`T0`).
   * When omitted, single-extruder targets are inferred only when the project's
   * declared `nozzle_diameter` names strictly one physical extruder.
   */
  readonly physicalToolCount?: number;
}

export interface PlateArchiveProjection {
  readonly plateId: PlateId;
  /** Guard for the complete live project and asset bundle that produced this projection. */
  readonly source: CanonicalProjectSliceGuard;
  /** One-plate canonical bundle. Its sourceHash identifies the projected state. */
  readonly archive: ProjectArchiveSnapshot;
  /** Set when single-extruder sparse-slot remap moved a non-zero slot to tool 0 (`T0`). */
  readonly sparseFilamentRemap?: SparseSingleExtruderRemapNotice;
}

/**
 * Produce a deterministic one-plate archive for engines that always load
 * plate zero. The complete source guard remains separate from the projected
 * state's hash so a route can retain live-project provenance.
 */
export function projectPlateArchiveForSlice(
  snapshot: CanonicalProjectSliceSnapshot,
  plateId: PlateId,
  options?: PlateProjectionOptions,
): PlateArchiveProjection {
  const state = cloneProjectState(snapshot.state);
  const plate = state.plates.find((candidate) => candidate.id === plateId);
  if (!plate) throw new Error(`Unknown plate ${plateId}`);
  if (!plate.printable) throw new Error(`Plate ${plateId} is not printable`);

  plate.order = 0;
  state.plates = [plate];
  state.activePlateId = plateId;
  state.customGcode = state.customGcode.filter(
    (entry) => entry.scope === 'project' || (entry.scope === 'plate' && entry.plateId === plateId),
  );
  state.thumbnails = state.thumbnails.filter((thumbnail) => !thumbnail.plateId || thumbnail.plateId === plateId);

  // Opaque package entries are round-trip data, not canonical slice inputs.
  // In particular, a preserved model_settings.config must not replace the
  // freshly generated one-plate metadata.
  state.extensionBlobs = [];

  const singleExtruder =
    options?.physicalToolCount !== undefined ? options.physicalToolCount === 1 : isSingleExtruderProjectState(state);
  let sparseFilamentRemap: SparseSingleExtruderRemapNotice | undefined;
  if (singleExtruder) {
    const remap = findSingleExtruderSparseRemap(state, plate);
    if (remap) {
      sparseFilamentRemap = applySingleExtruderSparseRemap(state, plate, remap);
    }
  }

  const referencedAssets = collectReferencedAssets(state);
  state.sourceAssets = state.sourceAssets.filter((descriptor) => referencedAssets.has(descriptor.id));
  const payloads = new Map(snapshot.assets.map((asset) => [asset.descriptor.id, asset]));
  const assets = state.sourceAssets.map((descriptor) => {
    const payload = payloads.get(descriptor.id);
    if (!payload) throw new Error(`One-plate projection is missing source asset ${descriptor.id}`);
    return cloneAsset(payload);
  });

  assertValidProjectState(state);
  const frozenState = deepFreeze(state);
  const archive: ProjectArchiveSnapshot = {
    state: frozenState,
    assets,
    sourceRevision: snapshot.sourceRevision,
    sourceHash: projectFingerprint(frozenState),
  };
  return {
    plateId,
    source: {
      sourceRevision: snapshot.sourceRevision,
      sourceHash: snapshot.sourceHash,
      sourceAssetHash: snapshot.sourceAssetHash,
    },
    archive,
    ...(sparseFilamentRemap ? { sparseFilamentRemap } : {}),
  };
}

/**
 * The keys a plate overrides, as engine wire strings.
 *
 * Presentation-only bookkeeping the plate node also carries (`plater_id`, its
 * name, lock and printable state) is not print configuration and would be
 * rejected by the engine, so it is left behind.
 */
const PLATE_NON_PRINT_KEYS = new Set(['plater_id', 'plater_name', 'locked', 'printable']);

function configFlavor(config: Readonly<Record<string, unknown>> | undefined): string | null {
  if (!config) return null;
  const raw = config.gcode_flavor;
  const val = Array.isArray(raw) ? raw[0] : raw;
  return typeof val === 'string' ? val.trim().toLowerCase() : null;
}

function hasExplicitKey(config: Readonly<Record<string, unknown>> | undefined, key: string): boolean {
  if (!config) return false;
  const value = config[key];
  return value !== undefined && value !== null;
}

export function platePrintOverrides(
  archive: Pick<CanonicalProjectSliceSnapshot, 'state'>,
  plateId: PlateId,
): Readonly<Record<string, string>> {
  const plate = archive.state.plates.find((candidate) => candidate.id === plateId);
  if (!plate) return Object.freeze({});
  const overrides: Record<string, string> = {};
  for (const [key, value] of Object.entries(plate.config)) {
    if (PLATE_NON_PRINT_KEYS.has(key) || value === undefined || value === null) continue;
    overrides[key] = Array.isArray(value) ? value.map((entry) => String(entry)).join(',') : String(value);
  }
  const flavor =
    configFlavor(plate.config) ?? configFlavor(archive.state.config) ?? configFlavor(archive.state.settingsBaseConfig);
  if (flavor === 'klipper') {
    const explicit =
      hasExplicitKey(overrides, 'exclude_object') ||
      hasExplicitKey(archive.state.config, 'exclude_object') ||
      hasExplicitKey(archive.state.settingsBaseConfig, 'exclude_object') ||
      plate.objects.some((obj) => hasExplicitKey(obj.config, 'exclude_object'));
    if (!explicit) {
      overrides.exclude_object = '1';
    }
  }
  return Object.freeze(overrides);
}

function collectReferencedAssets(state: CanonicalProjectSliceSnapshot['state']): Set<AssetId> {
  const ids = new Set<AssetId>();
  for (const plate of state.plates) {
    for (const object of plate.objects) {
      for (const volume of object.volumes) ids.add(volume.source.assetId);
    }
  }
  for (const thumbnail of state.thumbnails) ids.add(thumbnail.assetId);
  return ids;
}

function cloneAsset(asset: AssetPayload): AssetPayload {
  return { descriptor: deepFreeze(cloneJson(asset.descriptor)), bytes: asset.bytes.slice() };
}
