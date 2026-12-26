import { assertXmlValue, xmlAttribute, xmlText } from './bbsXml';
import { ORCAXR_EXTENSION_PATH } from './CanonicalEnvelope';
import { formatNumber, formatMeshCoordinate, transform3mf, matrix4 } from './bbsNumbers';
import { canonicalStringify, cloneJson, fnv1a64 } from '../domain/canonical';
import {
  collapseFacetRefinementRoots,
  remapFacetChannelValues,
  visitFacetRefinementAssignedValues,
} from '../domain/facetRefinement';
import { entityId, type CustomGcodeId, type FilamentId, type PhysicalFilamentId, type PlateId } from '../domain/ids';
import type { AssetPayload } from '../assets';
import { contentDigest } from '../assets';
import type {
  BrimEarPoint,
  ConfigMap,
  CustomGcode,
  FacetAnnotations,
  FacetRefinementEncoding,
  FacetRefinementNode,
  JsonValue,
  LayerEventType,
  LayerRange,
  PhysicalFilament,
  ProjectObject,
  ProjectPlate,
  ProjectState,
  ProjectVolume,
  SourceAssetDescriptor,
  Transform,
  TriangleAssignments,
  VolumeRole,
} from '../domain/model';
import { emptyFacetAnnotations, ORCA_REFINEMENT_MAX_AGGREGATE_NODES } from '../domain/model';
import { importFullSpectrumDefinitions } from '../filaments/fullSpectrumImport';
import { serializeFullSpectrumDefinition } from '../filaments/fullSpectrumRecipe';
import { decodeIndexedMeshAsset, packIndexedMesh, type DecodedIndexedMesh } from '../meshCodec';
import { validatePackagePath } from './deterministicZip';
import { BRIM_EAR_POINTS_PATH, decodeBrimEarPoints, encodeBrimEarPoints } from './brimEarPoints';
import {
  LAYER_HEIGHTS_PROFILE_PATH,
  decodeLayerHeightsProfile,
  encodeLayerHeightsProfile,
} from './layerHeightsProfile';
import type { EmbossTextConfiguration } from '../objects/emboss';
import type { EmbossSvgPart } from '../domain/model';
import {
  EMBOSS_SHAPE_TAG,
  EMBOSS_TEXT_TAG,
  decodeEmbossSvgReference,
  decodeEmbossTextConfiguration,
  encodeEmbossShape,
  encodeEmbossTextConfiguration,
} from './embossTextConfig';
import {
  BbsFacetCodecError,
  decodeBbsFacetRoot,
  encodeBbsFacetRoot,
  unpaintedBbsFacetRoot,
  type BbsFacetDecodeBudget,
} from './bbsFacetCodec';

export const CORE_MODEL_PATH = '3D/3dmodel.model';
export const MODEL_RELS_PATH = '3D/_rels/3dmodel.model.rels';
export const PROJECT_SETTINGS_PATH = 'Metadata/project_settings.config';
export const MODEL_SETTINGS_PATH = 'Metadata/model_settings.config';
export const LAYER_RANGES_PATH = 'Metadata/layer_config_ranges.xml';
export const LAYER_EVENTS_PATH = 'Metadata/custom_gcode_per_layer.xml';
export { BRIM_EAR_POINTS_PATH };

const ORCAXR_CORE_NAMESPACE = 'https://orcaxr.martinez.fyi/3mf/project/1';
const CORE_OBJECT_ATTRIBUTES_KEY = `${ORCAXR_CORE_NAMESPACE}/core-object-attributes`;
const CORE_COMPONENT_ATTRIBUTES_KEY = `${ORCAXR_CORE_NAMESPACE}/core-component-attributes`;
const CORE_BUILD_ATTRIBUTES_KEY = `${ORCAXR_CORE_NAMESPACE}/core-build-attributes`;
const CORE_FACET_ATTRIBUTES_KEY = `${ORCAXR_CORE_NAMESPACE}/core-facet-attributes`;
const RESERVED_FACET_ATTRIBUTES = new Set([
  'v1',
  'v2',
  'v3',
  'paint_color',
  'paint_supports',
  'paint_seam',
  'paint_fuzzy_skin',
  'paint_fuzzy',
]);
const BBS_PLATE_GAP_RATIO = 0.2;
const PRODUCTION_NAMESPACE = 'http://schemas.microsoft.com/3dmanufacturing/production/2015/06';
const MAX_COMPONENT_GRAPH_DEPTH = 64;
const MAX_COMPONENT_GRAPH_EXPANSION = 16_384;
const MAX_BBS_COLOR_STATE = 64;
/** Project validation's highest layer-event height (domain/validation.ts). */
const MAX_LAYER_EVENT_Z_MM = 10_000;

export type BbsPlateCoordinateErrorCode = 'invalid-plate-metadata' | 'missing-printable-area' | 'unassigned-build-item';

/**
 * A BBS archive declared virtual plates, but their global build coordinates
 * could not be converted to canonical plate-local printer coordinates safely.
 */
export class BbsPlateCoordinateError extends Error {
  override readonly name = 'BbsPlateCoordinateError';

  constructor(
    readonly code: BbsPlateCoordinateErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export const GENERATED_STANDARD_PATHS = new Set([
  '[Content_Types].xml',
  '_rels/.rels',
  CORE_MODEL_PATH,
  MODEL_RELS_PATH,
  PROJECT_SETTINGS_PATH,
  MODEL_SETTINGS_PATH,
  LAYER_RANGES_PATH,
  LAYER_EVENTS_PATH,
  BRIM_EAR_POINTS_PATH,
  LAYER_HEIGHTS_PROFILE_PATH,
]);

export interface BbsCoreBuild {
  files: Map<string, Uint8Array>;
  warnings: string[];
}

/**
 * Lightweight view of BBS/Orca plate membership used while the legacy live
 * workspace is being migrated onto ProjectState. Build item indices are in
 * the exact order of the core 3MF <build>, which is also the order emitted by
 * ThreeMFLoader at its root.
 */
export interface BbsPlateLayout {
  buildItemCount: number;
  bedSizeMm?: { x: number; y: number };
  plates: Array<{
    sourceId: number;
    name: string;
    buildItemIndices: number[];
    originMm?: { x: number; y: number };
  }>;
  unassignedBuildItemIndices: number[];
}

export type BbsPlateLayoutExtraction =
  | { status: 'absent'; layout: null }
  | { status: 'invalid'; layout: null }
  | { status: 'valid'; layout: BbsPlateLayout };

/**
 * Read official Orca/BBS multi-plate membership without decoding the meshes.
 * Membership lives in Metadata/model_settings.config as
 * (object_id, instance_id) pairs; it must not be guessed from thumbnails or
 * the spatial clusters in the core model.
 */
export function extractBbsPlateLayout(files: ReadonlyMap<string, Uint8Array>): BbsPlateLayout | null {
  return extractBbsPlateLayoutResult(files).layout;
}

/**
 * Distinguish an ordinary file with no plate declarations from metadata we cannot trust.
 *
 * Import passes the build list from its own validated model parse, so plate
 * membership is checked against exactly the items it imports. Without one, the
 * core model's build section is scanned directly.
 */
export function extractBbsPlateLayoutResult(
  files: ReadonlyMap<string, Uint8Array>,
  buildObjectIds?: readonly number[],
): BbsPlateLayoutExtraction {
  const settingsBytes = files.get(MODEL_SETTINGS_PATH);
  if (!settingsBytes) return { status: 'absent', layout: null };

  let declaredPlateCount: number;
  try {
    const settingsXml = decodeText(settingsBytes, MODEL_SETTINGS_PATH);
    declaredPlateCount = [...settingsXml.matchAll(/<plate\b/gi)].length;
  } catch {
    return { status: 'invalid', layout: null };
  }
  if (declaredPlateCount === 0) return { status: 'absent', layout: null };

  try {
    const layout = extractBbsPlateLayoutUnchecked(files, buildObjectIds);
    if (!layout || layout.plates.length !== declaredPlateCount) return { status: 'invalid', layout: null };
    return { status: 'valid', layout };
  } catch {
    return { status: 'invalid', layout: null };
  }
}

function extractBbsPlateLayoutUnchecked(
  files: ReadonlyMap<string, Uint8Array>,
  parsedBuildObjectIds?: readonly number[],
): BbsPlateLayout | null {
  const settingsBytes = files.get(MODEL_SETTINGS_PATH);
  if (!settingsBytes) return null;
  const buildObjectIds = parsedBuildObjectIds ? [...parsedBuildObjectIds] : scannedBuildObjectIds(files);
  // An empty build is a valid layout: the declared plates simply hold nothing.
  // Rejecting it made every empty or not-yet-populated BBS project unopenable.
  if (!buildObjectIds || buildObjectIds.some((objectId) => objectId === undefined)) return null;

  const metadata = parseModelSettings(settingsBytes);
  if (metadata.plates.length === 0) return null;
  const orderedMetadata = [...metadata.plates].sort((left, right) => left.sourceId - right.sourceId);
  if (orderedMetadata.some((plate, index) => !plate.sourceIdValid || plate.sourceId !== index + 1)) {
    throw new Error('BBS plater_id values must be unique and contiguous from 1');
  }
  const plates: BbsPlateLayout['plates'] = orderedMetadata.map((plate, index) => ({
    sourceId: plate.sourceId,
    name: plate.name || `Plate ${index + 1}`,
    buildItemIndices: [],
  }));

  const assignmentByInstance = new Map<string, number>();
  const conflictingAssignments = new Set<string>();
  const assignmentPlatesByObject = new Map<number, Set<number>>();
  orderedMetadata.forEach((plate, plateIndex) => {
    for (const assignment of plate.assignments) {
      const key = `${assignment.objectId}:${assignment.instanceIndex}`;
      const previousPlate = assignmentByInstance.get(key);
      if (previousPlate === undefined && !conflictingAssignments.has(key)) assignmentByInstance.set(key, plateIndex);
      else if (previousPlate !== undefined && previousPlate !== plateIndex) {
        assignmentByInstance.delete(key);
        conflictingAssignments.add(key);
      }
      const objectPlates = assignmentPlatesByObject.get(assignment.objectId) ?? new Set<number>();
      objectPlates.add(plateIndex);
      assignmentPlatesByObject.set(assignment.objectId, objectPlates);
    }
  });

  const instanceIndexByObject = new Map<number, number>();
  const unassignedBuildItemIndices: number[] = [];
  buildObjectIds.forEach((objectIdValue, buildItemIndex) => {
    const objectId = objectIdValue!;
    const instanceIndex = instanceIndexByObject.get(objectId) ?? 0;
    instanceIndexByObject.set(objectId, instanceIndex + 1);
    let plateIndex = assignmentByInstance.get(`${objectId}:${instanceIndex}`);
    // Some producers omit or renumber instance_id while still assigning every
    // occurrence of an object to one plate. Use that unambiguous object-level
    // fallback, but never guess when an object spans multiple plates.
    if (plateIndex === undefined) {
      const candidates = assignmentPlatesByObject.get(objectId);
      if (candidates?.size === 1) plateIndex = candidates.values().next().value;
    }
    if (plateIndex === undefined || !plates[plateIndex]) unassignedBuildItemIndices.push(buildItemIndex);
    else plates[plateIndex].buildItemIndices.push(buildItemIndex);
  });

  const project = parseProjectSettings(files.get(PROJECT_SETTINGS_PATH));
  const bedSizeMm = printableAreaSize(project.config.printable_area);
  if (bedSizeMm) {
    const origins = bbsVirtualPlateOrigins(plates.length, bedSizeMm);
    plates.forEach((plate, index) => {
      plate.originMm = origins[index];
    });
  } else if (plates.length === 1) {
    plates[0].originMm = { x: 0, y: 0 };
  }

  return {
    buildItemCount: buildObjectIds.length,
    ...(bedSizeMm ? { bedSizeMm } : {}),
    plates,
    unassignedBuildItemIndices,
  };
}

/** The core model's build object IDs, scanned directly; `<build/>` is empty. */
function scannedBuildObjectIds(files: ReadonlyMap<string, Uint8Array>): Array<number | undefined> | null {
  const modelBytes = files.get(CORE_MODEL_PATH);
  if (!modelBytes) return null;
  const modelXml = decodeText(modelBytes, CORE_MODEL_PATH);
  const buildBody =
    /<build\b[^>]*>([\s\S]*?)<\/build>/i.exec(modelXml)?.[1] ??
    (/<build\b[^>]*\/\s*>/i.test(modelXml) ? '' : undefined);
  if (buildBody === undefined) return null;
  return [...buildBody.matchAll(/<item\b([^>]*)\/?\s*>/gi)].map((item) => {
    const objectId = Number(parseAttributes(item[1]).objectid);
    return Number.isInteger(objectId) && objectId >= 1 ? objectId : undefined;
  });
}

interface VolumeMapping {
  volume: ProjectVolume;
  numericId: number;
  emitLeaf: boolean;
  mesh?: DecodedIndexedMesh;
}

interface SharedLeafCandidate {
  numericId: number;
  volume: ProjectVolume;
}

function sameOptionalJson(a: JsonValue | undefined, b: JsonValue | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return canonicalStringify(a) === canonicalStringify(b);
}

function sharedLeafMatches(
  candidate: ProjectVolume,
  volume: ProjectVolume,
  annotationsCache: WeakMap<FacetAnnotations, string>,
): boolean {
  const candObj = candidate.extensionData?.[CORE_OBJECT_ATTRIBUTES_KEY];
  const volObj = volume.extensionData?.[CORE_OBJECT_ATTRIBUTES_KEY];
  if (!sameOptionalJson(candObj, volObj)) return false;
  const candFacets = candidate.extensionData?.[CORE_FACET_ATTRIBUTES_KEY];
  const volFacets = volume.extensionData?.[CORE_FACET_ATTRIBUTES_KEY];
  if (!sameOptionalJson(candFacets, volFacets)) return false;
  if (candFacets !== undefined && candidate.source.triangleCount !== volume.source.triangleCount) {
    return false;
  }
  if (candidate.annotations === volume.annotations) return true;
  let candJson = annotationsCache.get(candidate.annotations);
  if (candJson === undefined) {
    candJson = canonicalStringify(candidate.annotations);
    annotationsCache.set(candidate.annotations, candJson);
  }
  let volJson = annotationsCache.get(volume.annotations);
  if (volJson === undefined) {
    volJson = canonicalStringify(volume.annotations);
    annotationsCache.set(volume.annotations, volJson);
  }
  return candJson === volJson;
}

interface ObjectMapping {
  object: ProjectObject;
  plate: ProjectPlate;
  plateOriginMm: { x: number; y: number };
  ordinal: number;
  parentId: number;
  volumes: VolumeMapping[];
}

interface ExtensionAttribute {
  namespace: string;
  name: string;
  value: string;
}

interface FacetExtensionAttributes {
  triangle: number;
  attributes: ExtensionAttribute[];
}

function canonicalPlateOrigins(
  state: ProjectState,
  orderedPlates: readonly ProjectPlate[],
): Array<{ x: number; y: number }> {
  if (orderedPlates.length <= 1) return orderedPlates.map(() => ({ x: 0, y: 0 }));
  const bedSizeMm = printableAreaSize(state.config.printable_area);
  const needsVirtualOrigin = orderedPlates.some(
    (plate, index) => index > 0 && plate.objects.some((object) => object.instances.length > 0),
  );
  if (!bedSizeMm) {
    if (needsVirtualOrigin) {
      throw new BbsPlateCoordinateError(
        'missing-printable-area',
        `Cannot project ${orderedPlates.length} canonical plates into BBS global build coordinates: project config has no valid printable_area`,
      );
    }
    return orderedPlates.map(() => ({ x: 0, y: 0 }));
  }
  return bbsVirtualPlateOrigins(orderedPlates.length, bedSizeMm);
}

export function buildBbsCore(state: ProjectState, assets: ReadonlyMap<string, AssetPayload>): BbsCoreBuild {
  const warnings: string[] = [];
  // Drawings an SVG part depends on, gathered before the settings are written
  // so the reference and the file it names are decided together.
  const svgDrawings = new Map<string, Uint8Array>();
  for (const plate of state.plates) {
    for (const object of plate.objects) {
      for (const volume of object.volumes) {
        const svg = volume.embossSvg;
        if (!svg) continue;
        const payload = assets.get(svg.drawingAssetId);
        if (payload) {
          validatePackagePath(svg.pathIn3mf);
          if (GENERATED_STANDARD_PATHS.has(svg.pathIn3mf) || svg.pathIn3mf === ORCAXR_EXTENSION_PATH) {
            throw new Error(`SVG drawing cannot replace structural entry ${svg.pathIn3mf}`);
          }
          const existing = svgDrawings.get(svg.pathIn3mf);
          if (
            existing &&
            (existing.length !== payload.bytes.length || existing.some((b, i) => b !== payload.bytes[i]))
          ) {
            throw new Error(`SVG drawing path ${svg.pathIn3mf} has conflicting payloads`);
          }
          svgDrawings.set(svg.pathIn3mf, payload.bytes);
        } else warnings.push(`SVG part ${volume.name} has no stored drawing, so its reference was left out`);
      }
    }
  }
  const physicalLayout = buildPhysicalExportLayout(state);
  const filamentSlots = new Map<FilamentId, number>();
  const materialRows: Array<{ name: string; color: string }> = [];
  for (const [slotIndex, entry] of physicalLayout.entries.entries()) {
    if (!entry.inert) filamentSlots.set(entry.filament.id, slotIndex + 1);
    materialRows.push({ name: entry.filament.name, color: normalizeColor(entry.filament.color) });
  }
  for (const filament of state.filaments.mixed.filter((candidate) => candidate.enabled)) {
    filamentSlots.set(filament.id, materialRows.length + 1);
    materialRows.push({ name: filament.name, color: normalizeColor(filament.displayColor) });
  }

  const mappings: ObjectMapping[] = [];
  let nextNumericId = 1;
  let ordinal = 0;
  const orderedPlates = [...state.plates].sort((left, right) => left.order - right.order);
  const plateOrigins = canonicalPlateOrigins(state, orderedPlates);
  const decodedMeshes = new Map<
    string,
    { ok: true; mesh: DecodedIndexedMesh } | { ok: false; missing: boolean; message?: string }
  >();
  // Deduplicate identical leaf mesh+paint `<object>`s across DIFFERENT parent
  // objects (each parent tracks `usedInParent` so two volumes inside the SAME
  // parent never collide on `<part id>` in `Metadata/model_settings.config`).
  const sharedLeaves = new Map<string, SharedLeafCandidate[]>();
  const annotationsCache = new WeakMap<FacetAnnotations, string>();
  for (const [plateIndex, plate] of orderedPlates.entries()) {
    for (const object of plate.objects) {
      ordinal += 1;
      const usedInParent = new Set<number>();
      const volumes: VolumeMapping[] = object.volumes.map((volume) => {
        const assetId = volume.source.assetId;
        let cached = decodedMeshes.get(assetId);
        if (!cached) {
          const payload = assets.get(assetId);
          if (!payload) {
            cached = { ok: false, missing: true };
          } else {
            try {
              cached = { ok: true, mesh: decodeIndexedMeshAsset(payload) };
            } catch (error) {
              cached = {
                ok: false,
                missing: false,
                message: error instanceof Error ? error.message : String(error),
              };
            }
          }
          decodedMeshes.set(assetId, cached);
        }
        if (!cached.ok) {
          const numericId = nextNumericId++;
          if (cached.missing) {
            warnings.push(`Volume ${volume.id} has no source asset; omitted from standard 3MF core`);
          } else {
            warnings.push(`Volume ${volume.id} could not be projected into standard 3MF: ${cached.message}`);
          }
          return { volume, numericId, emitLeaf: false, mesh: undefined };
        }
        const resolvedSlot = volume.filamentId
          ? filamentSlots.get(volume.filamentId)
          : object.filamentId
            ? filamentSlots.get(object.filamentId)
            : undefined;
        const bucketKey = `${assetId.length}:${assetId}:${volume.name.length}:${volume.name}:${resolvedSlot ?? ''}`;
        const bucket = sharedLeaves.get(bucketKey);
        const reused = bucket?.find(
          (cand) => !usedInParent.has(cand.numericId) && sharedLeafMatches(cand.volume, volume, annotationsCache),
        );
        if (reused) {
          usedInParent.add(reused.numericId);
          return { volume, numericId: reused.numericId, emitLeaf: false, mesh: cached.mesh };
        }
        const numericId = nextNumericId++;
        usedInParent.add(numericId);
        if (bucket) {
          bucket.push({ numericId, volume });
        } else {
          sharedLeaves.set(bucketKey, [{ numericId, volume }]);
        }
        return { volume, numericId, emitLeaf: true, mesh: cached.mesh };
      });
      mappings.push({
        object,
        plate,
        plateOriginMm: plateOrigins[plateIndex],
        ordinal,
        parentId: nextNumericId++,
        volumes,
      });
    }
  }
  if (materialRows.length > MAX_BBS_COLOR_STATE) {
    warnings.push(
      `The pinned BBS color-paint consumer supports ${MAX_BBS_COLOR_STATE} material states; slots ${MAX_BBS_COLOR_STATE + 1}-${materialRows.length} remain lossless only in the OrcaXR extension`,
    );
  }
  const referencedFilaments = new Set<FilamentId>();
  for (const plate of state.plates) {
    if (plate.wipeTower?.filamentId) referencedFilaments.add(plate.wipeTower.filamentId);
    for (const object of plate.objects) {
      if (object.filamentId) referencedFilaments.add(object.filamentId);
      object.layerRanges.forEach((range) => {
        if (range.filamentId) referencedFilaments.add(range.filamentId);
      });
      object.volumes.forEach((volume) => {
        if (volume.filamentId) referencedFilaments.add(volume.filamentId);
        volume.annotations.color.forEach((assignment) => referencedFilaments.add(assignment.value));
        if (volume.annotations.refinement?.color) {
          visitFacetRefinementAssignedValues(volume.annotations.refinement.color, (value) =>
            referencedFilaments.add(value),
          );
          volume.annotations.refinement.color.splits.forEach((split) => {
            if (
              facetRootUsesUnsupportedBbsState(
                split.node,
                (value) => filamentSlots.get(value) ?? 0,
                MAX_BBS_COLOR_STATE,
              )
            ) {
              warnings.push(
                `Volume ${volume.id} source facet ${split.triangle} has a refined color root with a material state outside 1..${MAX_BBS_COLOR_STATE}; the entire standard BBS paint_color root was omitted and remains lossless in the OrcaXR extension`,
              );
            }
          });
        }
        if (volume.annotations.brim.length > 0 || volume.annotations.refinement?.brim) {
          warnings.push(
            `Volume ${volume.id} uses${volume.annotations.refinement?.brim ? ' refined' : ''} brim facet annotations; BBS has no standard brim-paint attribute, so they remain lossless only in the OrcaXR extension`,
          );
        }
      });
    }
  }
  for (const filamentId of referencedFilaments) {
    if (!filamentSlots.has(filamentId)) {
      warnings.push(
        `Filament ${filamentId} is disabled or cannot be assigned a BBS material slot; its references remain lossless in the OrcaXR extension`,
      );
    }
  }
  const materialId = nextNumericId;
  const files = new Map<string, Uint8Array>();
  files.set(CORE_MODEL_PATH, encodeText(buildCoreModel(state, mappings, materialRows, materialId, filamentSlots)));
  files.set(MODEL_SETTINGS_PATH, encodeText(buildModelSettings(orderedPlates, mappings, filamentSlots, assets)));
  for (const [path, bytes] of svgDrawings) files.set(path, bytes);
  files.set(PROJECT_SETTINGS_PATH, encodeText(buildProjectSettings(state, filamentSlots, warnings)));
  const layerRanges = buildLayerRanges(mappings, filamentSlots);
  if (layerRanges) files.set(LAYER_RANGES_PATH, encodeText(layerRanges));
  files.set(MODEL_RELS_PATH, encodeText(emptyRelationships()));
  const layerEvents = buildLayerEvents(state, orderedPlates, filamentSlots);
  if (layerEvents) files.set(LAYER_EVENTS_PATH, encodeText(layerEvents));
  // The pinned writer numbers brim-ear objects by their position in
  // `model.objects`, which is exactly this mapping's ordinal.
  const brimEars = encodeBrimEarPoints(
    mappings
      .filter((mapping) => (mapping.object.brimEars?.length ?? 0) > 0)
      .map((mapping) => ({ objectId: mapping.ordinal, points: mapping.object.brimEars as BrimEarPoint[] })),
  );
  if (brimEars) files.set(BRIM_EAR_POINTS_PATH, encodeText(brimEars));
  // Object order here is the same 1-based order the core model writes, which is
  // what the pinned reader matches profiles back to.
  const layerHeights = encodeLayerHeightsProfile(
    mappings
      .map((mapping, index) => ({ objectId: index + 1, profile: mapping.object.layerHeightProfile ?? [] }))
      .filter((entry) => entry.profile.length > 0),
  );
  if (layerHeights) files.set(LAYER_HEIGHTS_PROFILE_PATH, encodeText(layerHeights));
  if (state.customGcode.some((entry) => !entry.layerEvent)) {
    warnings.push(
      'Custom G-code hooks that are not layer events are preserved losslessly in the OrcaXR extension; the canonical model does not yet carry every BBS field needed to project them',
    );
  }
  if (state.extensionData || state.extensionBlobs.length > 0) {
    warnings.push('Unknown project extensions are retained as package entries and OrcaXR metadata');
  }
  return { files, warnings };
}

function buildCoreModel(
  state: ProjectState,
  mappings: ObjectMapping[],
  materials: Array<{ name: string; color: string }>,
  materialId: number,
  filamentSlots: ReadonlyMap<FilamentId, number>,
): string {
  const extensionNamespaces = collectCoreExtensionNamespaces(mappings);
  const namespacePrefixes = new Map(
    [...extensionNamespaces].sort(compareText).map((namespace, index) => [namespace, `ext${index + 1}`]),
  );
  const namespaceDeclarations = [...namespacePrefixes.entries()]
    .map(([namespace, prefix]) => ` xmlns:${prefix}="${xmlAttribute(namespace)}"`)
    .join('');
  const hasSupports = mappings.some((mapping) =>
    mapping.volumes.some(
      (entry) =>
        entry.volume.annotations.support.length > 0 || entry.volume.annotations.refinement?.support !== undefined,
    ),
  );
  const hasSeams = mappings.some((mapping) =>
    mapping.volumes.some(
      (entry) => entry.volume.annotations.seam.length > 0 || entry.volume.annotations.refinement?.seam !== undefined,
    ),
  );
  const hasColors = mappings.some((mapping) =>
    mapping.volumes.some(
      (entry) => entry.volume.annotations.color.length > 0 || entry.volume.annotations.refinement?.color !== undefined,
    ),
  );
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:ox="${ORCAXR_CORE_NAMESPACE}"${namespaceDeclarations}>`,
    ` <metadata name="Title">${xmlText(state.name)}</metadata>`,
    ' <metadata name="Application">BambuStudio-2.3.5</metadata>',
    ' <metadata name="BambuStudio:3mfVersion">1</metadata>',
    ' <metadata name="OrcaXR:Generator">OrcaXR canonical project serializer</metadata>',
  ];
  if (hasSupports) lines.push(' <metadata name="BambuStudio:FdmSupportsPaintingVersion">0</metadata>');
  if (hasSeams) lines.push(' <metadata name="BambuStudio:SeamPaintingVersion">0</metadata>');
  if (hasColors) lines.push(' <metadata name="BambuStudio:MmPaintingVersion">0</metadata>');
  lines.push(' <resources>');
  if (materials.length > 0) {
    lines.push(`  <basematerials id="${materialId}">`);
    for (const material of materials) {
      lines.push(`   <base name="${xmlAttribute(material.name)}" displaycolor="${material.color}"/>`);
    }
    lines.push('  </basematerials>');
  }
  for (const mapping of mappings) {
    for (const entry of mapping.volumes) {
      if (!entry.emitLeaf || !entry.mesh) continue;
      const slot = entry.volume.filamentId
        ? filamentSlots.get(entry.volume.filamentId)
        : mapping.object.filamentId
          ? filamentSlots.get(mapping.object.filamentId)
          : undefined;
      lines.push(
        `  <object id="${entry.numericId}" type="model" name="${xmlAttribute(
          entry.volume.name,
        )}" ox:stable-id="${xmlAttribute(entry.volume.id)}"${
          slot && materials.length > 0 ? ` pid="${materialId}" pindex="${slot - 1}"` : ''
        }${renderExtensionAttributes(
          entry.volume.extensionData,
          CORE_OBJECT_ATTRIBUTES_KEY,
          namespacePrefixes,
          new Set(['id', 'type', 'name', 'pid', 'pindex']),
        )}>`,
      );
      lines.push('   <mesh>', '    <vertices>');
      for (const vertex of entry.mesh.vertices) {
        lines.push(
          `     <vertex x="${formatMeshCoordinate(vertex[0])}" y="${formatMeshCoordinate(vertex[1])}" z="${formatMeshCoordinate(vertex[2])}"/>`,
        );
      }
      lines.push('    </vertices>', '    <triangles>');
      const annotations = annotationAttributes(entry.volume.annotations, filamentSlots);
      const facetExtensions = readFacetExtensionAttributes(entry.volume.extensionData, entry.mesh.triangles.length);
      entry.mesh.triangles.forEach((triangle, index) => {
        const attributes = new Map(annotations.get(index) ?? []);
        for (const extension of facetExtensions.get(index) ?? []) {
          if (!extension.namespace && RESERVED_FACET_ATTRIBUTES.has(extension.name)) continue;
          const renderedName = renderedExtensionName(extension, namespacePrefixes);
          if (renderedName) attributes.set(renderedName, extension.value);
        }
        const rendered = [...attributes.entries()]
          .sort(([left], [right]) => compareText(left, right))
          .map(([name, value]) => ` ${name}="${xmlAttribute(value)}"`)
          .join('');
        lines.push(`     <triangle v1="${triangle[0]}" v2="${triangle[1]}" v3="${triangle[2]}"${rendered}/>`);
      });
      lines.push('    </triangles>', '   </mesh>', '  </object>');
    }
    const components = mapping.volumes.filter((entry) => entry.mesh);
    if (components.length > 0) {
      lines.push(
        `  <object id="${mapping.parentId}" type="model" name="${xmlAttribute(
          mapping.object.name,
        )}" ox:stable-id="${xmlAttribute(mapping.object.id)}"${renderExtensionAttributes(
          mapping.object.extensionData,
          CORE_OBJECT_ATTRIBUTES_KEY,
          namespacePrefixes,
          new Set(['id', 'type', 'name']),
        )}>`,
        '   <components>',
      );
      for (const entry of components) {
        lines.push(
          `    <component objectid="${entry.numericId}" transform="${transform3mf(
            entry.volume.transform,
          )}"${renderExtensionAttributes(
            entry.volume.extensionData,
            CORE_COMPONENT_ATTRIBUTES_KEY,
            namespacePrefixes,
            new Set(['objectid', 'transform']),
          )}/>`,
        );
      }
      lines.push('   </components>', '  </object>');
    }
  }
  lines.push(' </resources>', ' <build>');
  for (const mapping of mappings) {
    if (!mapping.volumes.some((entry) => entry.mesh)) continue;
    for (const instance of mapping.object.instances) {
      lines.push(
        `  <item objectid="${mapping.parentId}" transform="${transform3mf(
          instance.transform,
          mapping.plateOriginMm,
        )}" printable="${instance.printable ? 1 : 0}" ox:instance-id="${xmlAttribute(
          instance.id,
        )}"${renderExtensionAttributes(
          instance.extensionData,
          CORE_BUILD_ATTRIBUTES_KEY,
          namespacePrefixes,
          new Set(['objectid', 'transform', 'printable']),
        )}/>`,
      );
    }
  }
  lines.push(' </build>', '</model>', '');
  return lines.join('\n');
}

function buildModelSettings(
  orderedPlates: readonly ProjectPlate[],
  mappings: ObjectMapping[],
  filamentSlots: ReadonlyMap<FilamentId, number>,
  assets: ReadonlyMap<string, AssetPayload>,
): string {
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<config>'];
  for (const mapping of mappings) {
    if (!mapping.volumes.some((entry) => entry.mesh)) continue;
    lines.push(` <object id="${mapping.parentId}">`);
    lines.push(metadataLine('name', mapping.object.name, 2));
    if (mapping.object.filamentId) {
      const slot = filamentSlots.get(mapping.object.filamentId);
      if (slot) lines.push(metadataLine('extruder', slot, 2));
    }
    appendConfig(lines, mapping.object.config, 2);
    for (const entry of mapping.volumes) {
      if (!entry.mesh) continue;
      lines.push(`  <part id="${entry.numericId}" subtype="${volumeSubtype(entry.volume.role)}">`);
      lines.push(metadataLine('name', entry.volume.name, 3));
      lines.push(metadataLine('matrix', matrix4(entry.volume.transform), 3));
      const slot = entry.volume.filamentId ? filamentSlots.get(entry.volume.filamentId) : undefined;
      if (slot) lines.push(metadataLine('extruder', slot, 3));
      appendConfig(lines, entry.volume.config, 3);
      if (entry.volume.embossText) {
        // Upstream keeps the text recipe and its projection on the part, which
        // is what makes the volume reopen as editable text rather than as an
        // anonymous mesh.
        lines.push(`   ${encodeEmbossTextConfiguration(entry.volume.embossText)}`);
        lines.push(`   ${encodeEmbossShape(entry.volume.embossText.projection)}`);
      } else if (entry.volume.embossSvg) {
        // An SVG part carries no text element — just the shape. The reference is
        // written only when this part's own drawing is available. Another part
        // with the same path must not supply a missing drawing implicitly.
        const svg = entry.volume.embossSvg;
        const stored = assets.has(svg.drawingAssetId);
        lines.push(
          `   ${encodeEmbossShape(
            { depthMm: svg.depthMm, useSurface: svg.useSurface },
            undefined,
            undefined,
            stored
              ? { pathIn3mf: svg.pathIn3mf, ...(svg.sourcePath ? { sourcePath: svg.sourcePath } : {}) }
              : undefined,
          )}`,
        );
      }
      lines.push(
        '   <mesh_stat edges_fixed="0" degenerate_facets="0" facets_removed="0" facets_reversed="0" backwards_edges="0"/>',
      );
      lines.push('  </part>');
    }
    lines.push(' </object>');
  }
  let identifyId = 1;
  for (const plate of orderedPlates) {
    lines.push(' <plate>');
    lines.push(metadataLine('plater_id', plate.order + 1, 2));
    lines.push(metadataLine('plater_name', plate.name, 2));
    lines.push(metadataLine('locked', bbsValue(plate.config.locked ?? false), 2));
    lines.push(metadataLine('printable', plate.printable ? 1 : 0, 2));
    const plateConfig = cloneJson(plate.config);
    delete plateConfig.plater_id;
    delete plateConfig.plater_name;
    delete plateConfig.locked;
    delete plateConfig.printable;
    appendConfig(lines, plateConfig, 2);
    for (const mapping of mappings.filter((candidate) => candidate.plate.id === plate.id)) {
      if (!mapping.volumes.some((entry) => entry.mesh)) continue;
      mapping.object.instances.forEach((_instance, instanceIndex) => {
        lines.push('  <model_instance>');
        lines.push(metadataLine('object_id', mapping.parentId, 3));
        lines.push(metadataLine('instance_id', instanceIndex, 3));
        lines.push(metadataLine('identify_id', identifyId++, 3));
        lines.push('  </model_instance>');
      });
    }
    lines.push(' </plate>');
  }
  lines.push(' <assemble/>', '</config>', '');
  return lines.join('\n');
}

/**
 * Pinned `Print::validate()` refuses relative extruder addressing on a Marlin
 * flavour unless a layer G-code hook resets the extruder, and names the exact
 * remedy. `use_relative_e_distances` defaults to true in `PrintConfig.cpp`, so
 * a project imported without any machine G-code — a Bambu 3MF, for instance,
 * whose machine settings live in a preset we do not receive — hits that check
 * and fails to slice with a raw engine message.
 *
 * Supply the reset the engine itself asks for, and say so. This is the engine's
 * documented precondition, not an invented safety fact: it changes no
 * temperature, tool mapping, or geometry.
 */
const G92_E0_PATTERN = /^[ \t]*[gG]92[ \t]*[eE](0(\.0*)?|\.0+)[ \t]*(;.*)?$/m;
const RELATIVE_E_MARLIN_FLAVORS = new Set(['marlin', 'marlin2']);

function applyRelativeExtruderReset(config: Record<string, JsonValue>, warnings: string[]): void {
  // Absolute addressing needs no reset, and an explicit 0 is the user's call.
  const declared = config.use_relative_e_distances;
  const relative = declared === undefined || declared === true || declared === 1 || declared === '1';
  if (!relative) return;
  const flavor = typeof config.gcode_flavor === 'string' ? config.gcode_flavor.toLowerCase() : 'marlin';
  if (!RELATIVE_E_MARLIN_FLAVORS.has(flavor)) return;
  const before = typeof config.before_layer_change_gcode === 'string' ? config.before_layer_change_gcode : '';
  const change = typeof config.layer_change_gcode === 'string' ? config.layer_change_gcode : '';
  if (G92_E0_PATTERN.test(before) || G92_E0_PATTERN.test(change)) return;
  config.before_layer_change_gcode = before ? `${before}\nG92 E0` : 'G92 E0';
  warnings.push(
    'Added "G92 E0" to before_layer_change_gcode: this project uses relative extruder addressing but carries no layer G-code, which the engine refuses to slice.',
  );
}

interface PhysicalExportEntry {
  readonly filament: PhysicalFilament;
  readonly inert: boolean;
}

interface PhysicalExportLayout {
  readonly isSingleExtruderMm: boolean;
  readonly isMultiHeadToolchanger: boolean;
  readonly baseNozzleLen: number;
  readonly entries: readonly PhysicalExportEntry[];
  readonly slotById: ReadonlyMap<PhysicalFilamentId, number>;
}

function truthyConfigFlag(value: JsonValue | undefined): boolean {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function buildPhysicalExportLayout(state: ProjectState): PhysicalExportLayout {
  const isSingleExtruderMm = truthyConfigFlag(state.config.single_extruder_multi_material);
  const rawNozzle = state.config.nozzle_diameter;
  const baseNozzleLen = Array.isArray(rawNozzle)
    ? rawNozzle.length
    : rawNozzle !== undefined && rawNozzle !== null
      ? 1
      : 0;
  const isMultiHeadToolchanger = !isSingleExtruderMm && (baseNozzleLen >= 2 || state.printer.toolCount >= 2);
  const physical = state.filaments.physical;
  const uniqueTools = new Set(physical.map((filament) => filament.toolId));
  const maxToolId = physical.reduce((max, filament) => Math.max(max, filament.toolId), -1);
  const sparse =
    isMultiHeadToolchanger &&
    physical.length > 0 &&
    uniqueTools.size === physical.length &&
    physical.every((filament) => Number.isInteger(filament.toolId) && filament.toolId >= 0 && filament.toolId < 64) &&
    maxToolId + 1 > physical.length;

  const slotById = new Map<PhysicalFilamentId, number>();
  const entries: PhysicalExportEntry[] = [];
  if (!sparse) {
    for (let index = 0; index < physical.length; index += 1) {
      entries.push({ filament: physical[index], inert: false });
      slotById.set(physical[index].id, index + 1);
    }
  } else {
    const byTool = new Map(physical.map((filament) => [filament.toolId, filament]));
    const maxToolId = physical.reduce((max, filament) => Math.max(max, filament.toolId), 0);
    const fallback = physical.find((filament) => filament.enabled) ?? physical[0];
    for (let slot = 0; slot <= maxToolId; slot += 1) {
      const matched = byTool.get(slot);
      if (matched) {
        entries.push({ filament: matched, inert: false });
        slotById.set(matched.id, slot + 1);
      } else {
        entries.push({ filament: fallback, inert: true });
      }
    }
  }
  return { isSingleExtruderMm, isMultiHeadToolchanger, baseNozzleLen, entries, slotById };
}

function buildProjectSettings(
  state: ProjectState,
  filamentSlots: ReadonlyMap<FilamentId, number>,
  warnings: string[],
): string {
  const layout = buildPhysicalExportLayout(state);
  const config: Record<string, JsonValue> = {
    ...cloneJson(state.config),
    type: 'project_settings',
    name: 'project_settings',
    from: 'project',
    version: '2.3.5',
    filament_colour: layout.entries.map(({ filament }) => normalizeColor(filament.color).slice(0, 7)),
    filament_settings_id: layout.entries.map(({ filament }) => filament.presetId ?? filament.name),
    filament_ids: layout.entries.map(({ filament }) => filament.presetHash ?? filament.presetId ?? ''),
    filament_type: layout.entries.map(({ filament }) => filament.material),
    filament_vendor: layout.entries.map(({ filament }) => filament.vendor ?? ''),
  };
  if (state.printer.profileId) config.printer_settings_id = state.printer.profileId;
  if (
    config.curr_bed_type === undefined &&
    typeof config.default_bed_type === 'string' &&
    config.default_bed_type.length > 0
  ) {
    config.curr_bed_type = config.default_bed_type;
  }
  if (
    state.filaments.physical.length > 0 &&
    state.filaments.physical.every((filament) => filament.nozzleDiameterMm !== undefined)
  ) {
    if (layout.isSingleExtruderMm) {
      config.nozzle_diameter = [state.filaments.physical[0].nozzleDiameterMm!];
    } else if (layout.isMultiHeadToolchanger) {
      const targetLen = Math.max(layout.baseNozzleLen, layout.entries.length);
      const rawNozzle = Array.isArray(state.config.nozzle_diameter) ? state.config.nozzle_diameter : [];
      const fallbackNozzle = (state.filaments.physical.find((f) => f.enabled) ?? state.filaments.physical[0])
        .nozzleDiameterMm!;
      const nozzles: JsonValue[] = [];
      for (let index = 0; index < targetLen; index += 1) {
        if (index < layout.entries.length) {
          nozzles.push(layout.entries[index].filament.nozzleDiameterMm!);
        } else {
          const existing = rawNozzle[index];
          nozzles.push(existing !== undefined && existing !== null ? cloneJson(existing) : fallbackNozzle);
        }
      }
      config.nozzle_diameter = nozzles;
    } else {
      config.nozzle_diameter = layout.entries.map(({ filament }) => filament.nozzleDiameterMm!);
    }
  }
  applyFilamentVectors(config, state, layout);
  applyRelativeExtruderReset(config, warnings);
  const orderedPlates = [...state.plates].sort((left, right) => left.order - right.order);
  const wipeTowers = orderedPlates.map((plate) => plate.wipeTower);
  const projectNoSparse = truthyConfigFlag(config.wipe_tower_no_sparse_layers);
  const anyExplicitNoSparse = wipeTowers.some((tower) => tower?.noSparseLayers !== undefined);
  if (wipeTowers.some((tower) => tower?.enabled)) {
    config.enable_prime_tower = true;
    const enabledTowers = wipeTowers.filter((tower): tower is NonNullable<typeof tower> => Boolean(tower?.enabled));
    const effectiveNoSparse = enabledTowers.map((tower) => tower.noSparseLayers ?? projectNoSparse);
    const hasNoSparseTrue = effectiveNoSparse.some(Boolean);
    const hasNoSparseFalse = effectiveNoSparse.some((v) => !v);
    if (hasNoSparseTrue && hasNoSparseFalse) {
      warnings.push(
        'Per-plate short prime tower overrides are retained in the OrcaXR extension; BBS project settings write 0 because enabled plates disagree',
      );
    }
    if (hasNoSparseTrue && !hasNoSparseFalse) {
      config.wipe_tower_no_sparse_layers = true;
    } else if (projectNoSparse || anyExplicitNoSparse) {
      config.wipe_tower_no_sparse_layers = false;
    }
    config.wipe_tower_x = wipeTowers.map((tower) => tower?.positionMm[0] ?? 0);
    config.wipe_tower_y = wipeTowers.map((tower) => tower?.positionMm[1] ?? 0);
    const rotations = enabledTowers.map((tower) => tower.rotationDeg);
    config.wipe_tower_rotation_angle = rotations[0] ?? 0;
    if (new Set(rotations).size > 1) {
      warnings.push(
        'Per-plate wipe-tower rotations are retained in the OrcaXR extension; BBS project settings carry the first enabled rotation',
      );
    }
    const enabledStates = wipeTowers.map((tower) => Boolean(tower?.enabled));
    if (enabledStates.some(Boolean) && enabledStates.some((enabled) => !enabled)) {
      warnings.push(
        'Per-plate wipe-tower enabled states are retained in the OrcaXR extension; BBS exposes one project-level enable flag',
      );
    }
    const enabledWipeFilaments = wipeTowers
      .filter((tower) => tower?.enabled && tower.filamentId)
      .map((tower) => tower!.filamentId!);
    if (new Set(enabledWipeFilaments).size > 1) {
      warnings.push(
        'Per-plate wipe-tower filaments are retained in the OrcaXR extension; BBS project settings carry the first enabled filament',
      );
    }
    const wipeFilament = enabledWipeFilaments[0];
    const slot = wipeFilament ? filamentSlots.get(wipeFilament) : undefined;
    if (slot) config.wipe_tower_filament = slot;
  } else {
    if (truthyConfigFlag(config.enable_prime_tower)) {
      config.enable_prime_tower = false;
    }
    if (projectNoSparse || anyExplicitNoSparse) {
      config.wipe_tower_no_sparse_layers = false;
    }
  }
  const definitions = serializeMixedDefinitions(state, layout.slotById, warnings);
  if (definitions) config.mixed_filament_definitions = definitions;
  for (const [key, value] of Object.entries(config)) config[key] = bbsConfigValue(value);
  return `${canonicalStringify(config)}\n`;
}

/**
 * Per-filament option keys, ported verbatim from the pinned engine's
 * `s_Preset_filament_options` (Snapmaker Orca v2.3.5,
 * `src/libslic3r/Preset.cpp`), minus the compatibility and inheritance entries
 * the engine itself skips when it resizes a filament vector.
 *
 * Writing any of these as a scalar is not cosmetic: the engine derives the
 * filament count from `filament_diameter.size()`, and one entry there clamps
 * every per-object extruder assignment back to tool 1, so a multicolor plate
 * silently prints in a single colour.
 */
const FILAMENT_VECTOR_KEYS: readonly string[] = [
  'activate_air_filtration',
  'activate_chamber_temp_control',
  'adaptive_pressure_advance',
  'adaptive_pressure_advance_bridges',
  'adaptive_pressure_advance_model',
  'adaptive_pressure_advance_overhangs',
  'additional_cooling_fan_speed',
  'chamber_temperature',
  'close_fan_the_first_x_layers',
  'complete_print_exhaust_fan_speed',
  'cool_plate_temp',
  'cool_plate_temp_initial_layer',
  'default_filament_colour',
  'dont_slow_down_outer_wall',
  'during_print_exhaust_fan_speed',
  'enable_overhang_bridge_fan',
  'enable_pressure_advance',
  'eng_plate_temp',
  'eng_plate_temp_initial_layer',
  'fan_cooling_layer_time',
  'fan_max_speed',
  'fan_min_speed',
  'filament_cooling_final_speed',
  'filament_cooling_initial_speed',
  'filament_cooling_moves',
  'filament_cost',
  'filament_density',
  'filament_deretraction_speed',
  'filament_diameter',
  'filament_end_gcode',
  'filament_flow_ratio',
  'filament_is_high_temperature',
  'filament_is_support',
  'filament_loading_speed',
  'filament_loading_speed_start',
  'filament_long_retractions_when_cut',
  'filament_max_volumetric_speed',
  'filament_minimal_purge_on_wipe_tower',
  'filament_multitool_ramming',
  'filament_multitool_ramming_flow',
  'filament_multitool_ramming_volume',
  'filament_notes',
  'filament_ramming_parameters',
  'filament_retract_before_wipe',
  'filament_retract_length_toolchange',
  'filament_retract_lift_above',
  'filament_retract_lift_below',
  'filament_retract_lift_enforce',
  'filament_retract_restart_extra',
  'filament_retract_restart_extra_toolchange',
  'filament_retract_when_changing_layer',
  'filament_retraction_distances_when_cut',
  'filament_retraction_length',
  'filament_retraction_minimum_travel',
  'filament_retraction_speed',
  'filament_shrink',
  'filament_shrinkage_compensation_z',
  'filament_soluble',
  'filament_stamping_distance',
  'filament_stamping_loading_speed',
  'filament_start_gcode',
  'filament_toolchange_delay',
  'filament_tower_ironing_area',
  'filament_type',
  'filament_unloading_speed',
  'filament_unloading_speed_start',
  'filament_vendor',
  'filament_wipe',
  'filament_wipe_distance',
  'filament_z_hop',
  'filament_z_hop_types',
  'full_fan_speed_layer',
  'graphic_effect_plate_temp',
  'graphic_effect_plate_temp_initial_layer',
  'hot_plate_temp',
  'hot_plate_temp_initial_layer',
  'idle_temperature',
  'internal_bridge_fan_speed',
  'ironing_fan_speed',
  'nozzle_temperature',
  'nozzle_temperature_initial_layer',
  'nozzle_temperature_range_high',
  'nozzle_temperature_range_low',
  'overhang_fan_speed',
  'overhang_fan_threshold',
  'pellet_flow_coefficient',
  'pressure_advance',
  'reduce_fan_stop_start_freq',
  'required_nozzle_HRC',
  'slow_down_for_layer_cooling',
  'slow_down_layer_time',
  'slow_down_min_speed',
  'supertack_plate_temp',
  'supertack_plate_temp_initial_layer',
  'support_material_interface_fan_speed',
  'temperature_vitrification',
  'textured_cool_plate_temp',
  'textured_cool_plate_temp_initial_layer',
  'textured_plate_temp',
  'textured_plate_temp_initial_layer',
];

/**
 * Give every declared per-filament option one entry per physical filament: the
 * filament's own value when it carries one, otherwise the project-level value
 * (already a vector when the project was imported, a scalar when it came from a
 * flattened profile).
 */
function applyFilamentVectors(
  config: Record<string, JsonValue>,
  state: ProjectState,
  layout: PhysicalExportLayout,
): void {
  const entries = layout.entries;
  if (entries.length === 0) return;
  for (const key of FILAMENT_VECTOR_KEYS) {
    const anyFilamentOverride = entries.some(({ filament }) => Object.hasOwn(filament.config, key));
    if (!anyFilamentOverride && Array.isArray(config[key]) && (config[key] as JsonValue[]).length === entries.length) {
      continue;
    }
    const base = state.config[key];
    const values = entries.map(({ filament }, index) => {
      if (Object.hasOwn(filament.config, key)) return filament.config[key];
      if (Array.isArray(base)) return base[index] ?? base[base.length - 1];
      return base;
    });
    const fallback = values.find((value) => value !== undefined);
    if (fallback === undefined) continue;
    config[key] = values.map((value) => cloneJson(value ?? fallback));
  }
}

/**
 * Render one project-settings value the way the engine's JSON reader expects.
 * `ConfigBase::load_from_json` accepts strings and arrays of strings only; a
 * numeric or boolean array makes it drop the whole option, so a computed value
 * such as `nozzle_diameter` would silently revert to the engine default.
 */
function bbsConfigValue(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map((entry) => bbsValue(entry));
  if (typeof value === 'string') return value;
  return bbsValue(value);
}

/**
 * Engine event codes, from `CustomGCode::Type` in the pinned tree. The reader
 * keys off `type`; the `gcode` attribute exists for pre-2.3 readers that only
 * understood the command string, so both are emitted.
 */
const LAYER_EVENT_TYPE_CODES: Readonly<Record<LayerEventType, number>> = Object.freeze({
  'color-change': 0,
  pause: 1,
  'tool-change': 2,
  template: 3,
  custom: 4,
});
const LEGACY_LAYER_EVENT_GCODE: Readonly<Record<LayerEventType, string>> = Object.freeze({
  'color-change': 'M600',
  pause: 'M601',
  'tool-change': 'tool_change',
  template: '',
  custom: '',
});

function plateLayerEventsMode(
  plate: ProjectPlate,
  events: readonly CustomGcode[],
  filamentSlots: ReadonlyMap<FilamentId, number>,
): 'MultiAsSingle' | 'SingleExtruder' | 'MultiExtruder' {
  let hasToolChange = false;
  let hasColorChange = false;
  for (const entry of events) {
    const type = entry.layerEvent?.type;
    if (type === 'tool-change') hasToolChange = true;
    else if (type === 'color-change') hasColorChange = true;
  }
  if (hasToolChange) return 'MultiAsSingle';
  if (!hasColorChange) return 'MultiExtruder';
  if (filamentSlots.size <= 1) return 'SingleExtruder';
  const used = new Set<number>();
  const recordOptional = (fid: FilamentId | undefined): void => {
    if (!fid) return;
    const slot = filamentSlots.get(fid);
    if (slot !== undefined) used.add(slot);
  };
  const visitNode = (node: FacetRefinementNode<FilamentId>): void => {
    if (node.kind === 'split') {
      for (const child of node.children) visitNode(child);
    } else if (node.state.kind === 'assigned') {
      recordOptional(node.state.value);
    }
  };
  for (const object of plate.objects) {
    for (const volume of object.volumes) {
      const effective = volume.filamentId ?? object.filamentId;
      used.add((effective ? filamentSlots.get(effective) : undefined) ?? 1);
      for (const assignment of volume.annotations.color) recordOptional(assignment.value);
      const refined = volume.annotations.refinement?.color;
      if (refined) {
        for (const split of refined.splits) visitNode(split.node);
      }
    }
    for (const range of object.layerRanges) recordOptional(range.filamentId);
  }
  return used.size <= 1 ? 'MultiAsSingle' : 'MultiExtruder';
}

/**
 * Project authored layer events into the engine's own
 * `custom_gcode_per_layer.xml`. Without this file the events exist only in the
 * OrcaXR envelope and never reach the slicer, so a pause or layer filament
 * swap would silently not happen.
 */
function buildLayerEvents(
  state: ProjectState,
  orderedPlates: readonly ProjectPlate[],
  filamentSlots: ReadonlyMap<FilamentId, number>,
): string | undefined {
  const byPlate = new Map<PlateId, CustomGcode[]>();
  for (const entry of state.customGcode) {
    if (!entry.layerEvent || entry.scope !== 'plate' || !entry.plateId) continue;
    byPlate.set(entry.plateId, [...(byPlate.get(entry.plateId) ?? []), entry]);
  }
  if (byPlate.size === 0) return undefined;

  const lines = ['<?xml version="1.0" encoding="utf-8"?>', '<custom_gcodes_per_layer>'];
  for (const plate of orderedPlates) {
    const events = byPlate.get(plate.id);
    if (!events || events.length === 0) continue;
    lines.push('<plate>');
    lines.push(`<plate_info id="${plate.order + 1}"/>`);
    for (const entry of [...events].sort(
      (left, right) => (left.layerEvent?.topZMm ?? 0) - (right.layerEvent?.topZMm ?? 0),
    )) {
      const event = entry.layerEvent!;
      // `extra` is where BBS keeps the operator-visible pause message and the
      // body of a custom event; every other type leaves it empty.
      const extra = event.type === 'custom' ? entry.code : (event.message ?? '');
      const gcode = event.type === 'custom' ? entry.code : LEGACY_LAYER_EVENT_GCODE[event.type];
      const extruder = event.toolIndex ?? (event.filamentId ? filamentSlots.get(event.filamentId) : undefined) ?? 1;
      lines.push(
        `<layer top_z="${formatNumber(event.topZMm)}" type="${LAYER_EVENT_TYPE_CODES[event.type]}"` +
          ` extruder="${extruder}" color="${xmlAttribute(event.color ?? '')}"` +
          ` extra="${xmlAttribute(extra)}" gcode="${xmlAttribute(gcode)}"/>`,
      );
    }
    // libslic3r's ToolOrdering only applies ToolChange layer swaps when the
    // plate's custom-gcode mode is MultiAsSingle, and skips ColorChange events
    // if (mode == MultiExtruder) disagrees with the print's actual extruder
    // multiplicity.
    lines.push(`<mode value="${plateLayerEventsMode(plate, events, filamentSlots)}"/>`);
    lines.push('</plate>');
  }
  lines.push('</custom_gcodes_per_layer>', '');
  return lines.length > 4 ? lines.join('\n') : undefined;
}

function buildLayerRanges(
  mappings: ObjectMapping[],
  filamentSlots: ReadonlyMap<FilamentId, number>,
): string | undefined {
  if (!mappings.some((mapping) => mapping.object.layerRanges.length > 0)) return undefined;
  const lines = ['<?xml version="1.0" encoding="utf-8"?>', '<objects>'];
  for (const mapping of mappings) {
    if (mapping.object.layerRanges.length === 0) continue;
    lines.push(` <object id="${mapping.ordinal}">`);
    for (const range of mapping.object.layerRanges) {
      lines.push(`  <range min_z="${formatNumber(range.minZMm)}" max_z="${formatNumber(range.maxZMm)}">`);
      const config: ConfigMap = { ...range.config };
      if (range.filamentId) {
        const slot = filamentSlots.get(range.filamentId);
        if (slot) config.extruder = slot;
      }
      for (const [key, value] of Object.entries(config).sort(([left], [right]) => compareText(left, right))) {
        lines.push(`   <option opt_key="${xmlAttribute(key)}">${xmlText(bbsValue(value))}</option>`);
      }
      lines.push('  </range>');
    }
    lines.push(' </object>');
  }
  lines.push('</objects>', '');
  return lines.join('\n');
}

function annotationAttributes(
  annotations: FacetAnnotations,
  filamentSlots: ReadonlyMap<FilamentId, number>,
): Map<number, Map<string, string>> {
  const attributes = new Map<number, Map<string, string>>();
  addBbsAnnotation(
    attributes,
    annotations.color,
    annotations.refinement?.color,
    'paint_color',
    (value) => filamentSlots.get(value) ?? 0,
    MAX_BBS_COLOR_STATE,
  );
  addBbsAnnotation(attributes, annotations.support, annotations.refinement?.support, 'paint_supports', (value) =>
    value === 'enforce' ? 1 : 2,
  );
  addBbsAnnotation(attributes, annotations.seam, annotations.refinement?.seam, 'paint_seam', (value) =>
    value === 'prefer' ? 1 : 2,
  );
  addBbsAnnotation(attributes, annotations.fuzzySkin, annotations.refinement?.fuzzySkin, 'paint_fuzzy_skin', (value) =>
    value ? 1 : 0,
  );
  return attributes;
}

function addBbsAnnotation<T extends JsonValue>(
  target: Map<number, Map<string, string>>,
  assignments: TriangleAssignments<T>[],
  refinement: FacetRefinementEncoding<T> | undefined,
  name: string,
  encodeAssigned: (value: T) => number,
  maxState = 255,
): void {
  // A subdivided facet has no whole-facet assignment (canonical validation
  // enforces both directions), so the two loops below cover every painted
  // facet exactly once between them.
  const subdivided = new Set((refinement?.splits ?? []).map((split) => split.triangle));
  for (const assignment of assignments) {
    const state = encodeAssigned(assignment.value);
    if (state <= 0 || state > maxState) continue;
    const encoded = encodeBbsFacetRoot(
      { kind: 'leaf', state: { kind: 'assigned', value: assignment.value } },
      encodeAssigned,
    );
    for (const triangle of assignment.triangles) {
      if (subdivided.has(triangle)) continue;
      const values = target.get(triangle) ?? new Map<string, string>();
      values.set(name, encoded);
      target.set(triangle, values);
    }
  }
  for (const split of refinement?.splits ?? []) {
    if (facetRootUsesUnsupportedBbsState(split.node, encodeAssigned, maxState)) continue;
    const encoded = encodeBbsFacetRoot(split.node, encodeAssigned);
    const values = target.get(split.triangle) ?? new Map<string, string>();
    values.set(name, encoded);
    target.set(split.triangle, values);
  }
}

function facetRootUsesUnsupportedBbsState<T extends JsonValue>(
  root: FacetRefinementNode<T>,
  encodeAssigned: (value: T) => number,
  maxState = 255,
): boolean {
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.kind === 'leaf') {
      if (
        node.state.kind === 'assigned' &&
        (encodeAssigned(node.state.value) <= 0 || encodeAssigned(node.state.value) > maxState)
      ) {
        return true;
      }
    } else {
      stack.push(...node.children);
    }
  }
  return false;
}

function collectCoreExtensionNamespaces(mappings: ObjectMapping[]): Set<string> {
  const namespaces = new Set<string>();
  const add = (attributes: ExtensionAttribute[]) => {
    for (const attribute of attributes) {
      if (attribute.namespace && attribute.namespace !== ORCAXR_CORE_NAMESPACE) {
        namespaces.add(attribute.namespace);
      }
    }
  };
  for (const mapping of mappings) {
    add(readExtensionAttributes(mapping.object.extensionData, CORE_OBJECT_ATTRIBUTES_KEY));
    for (const instance of mapping.object.instances) {
      add(readExtensionAttributes(instance.extensionData, CORE_BUILD_ATTRIBUTES_KEY));
    }
    for (const entry of mapping.volumes) {
      add(readExtensionAttributes(entry.volume.extensionData, CORE_OBJECT_ATTRIBUTES_KEY));
      add(readExtensionAttributes(entry.volume.extensionData, CORE_COMPONENT_ATTRIBUTES_KEY));
      for (const attributes of readFacetExtensionAttributes(
        entry.volume.extensionData,
        entry.volume.source.triangleCount,
      ).values()) {
        add(attributes);
      }
    }
  }
  return namespaces;
}

function renderExtensionAttributes(
  extensionData: Record<string, JsonValue> | undefined,
  key: string,
  namespacePrefixes: ReadonlyMap<string, string>,
  reservedUnqualified: ReadonlySet<string>,
): string {
  const rendered = new Map<string, string>();
  for (const attribute of readExtensionAttributes(extensionData, key)) {
    if (!attribute.namespace && reservedUnqualified.has(attribute.name)) continue;
    if (
      attribute.namespace === ORCAXR_CORE_NAMESPACE &&
      (attribute.name === 'stable-id' || attribute.name === 'instance-id')
    ) {
      continue;
    }
    const name = renderedExtensionName(attribute, namespacePrefixes);
    if (!name) continue;
    if (rendered.has(name)) throw new Error(`Duplicate preserved 3MF attribute ${name}`);
    rendered.set(name, attribute.value);
  }
  return [...rendered.entries()]
    .sort(([left], [right]) => compareText(left, right))
    .map(([name, value]) => ` ${name}="${xmlAttribute(value)}"`)
    .join('');
}

function renderedExtensionName(
  attribute: ExtensionAttribute,
  namespacePrefixes: ReadonlyMap<string, string>,
): string | undefined {
  assertXmlValue(attribute.value, `attribute ${attribute.name}`);
  if (!attribute.namespace) return attribute.name;
  if (attribute.namespace === ORCAXR_CORE_NAMESPACE) return `ox:${attribute.name}`;
  const prefix = namespacePrefixes.get(attribute.namespace);
  if (!prefix) throw new Error(`No XML prefix allocated for extension namespace ${attribute.namespace}`);
  return `${prefix}:${attribute.name}`;
}

function readExtensionAttributes(
  extensionData: Record<string, JsonValue> | undefined,
  key: string,
): ExtensionAttribute[] {
  return decodeExtensionAttributes(extensionData?.[key], key);
}

function decodeExtensionAttributes(raw: JsonValue | undefined, label: string): ExtensionAttribute[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error(`${label} must be an array`);
  return raw.map((entry, index) => {
    if (
      entry === null ||
      Array.isArray(entry) ||
      typeof entry !== 'object' ||
      typeof entry.namespace !== 'string' ||
      typeof entry.name !== 'string' ||
      typeof entry.value !== 'string' ||
      !/^[A-Za-z_][\w.-]*$/.test(entry.name)
    ) {
      throw new Error(`Invalid preserved 3MF attribute at ${label}[${index}]`);
    }
    return { namespace: entry.namespace, name: entry.name, value: entry.value };
  });
}

function readFacetExtensionAttributes(
  extensionData: Record<string, JsonValue> | undefined,
  triangleCount: number,
): Map<number, ExtensionAttribute[]> {
  const raw = extensionData?.[CORE_FACET_ATTRIBUTES_KEY];
  const result = new Map<number, ExtensionAttribute[]>();
  if (raw === undefined) return result;
  if (!Array.isArray(raw)) throw new Error(`${CORE_FACET_ATTRIBUTES_KEY} must be an array`);
  raw.forEach((entry, index) => {
    if (
      entry === null ||
      Array.isArray(entry) ||
      typeof entry !== 'object' ||
      typeof entry.triangle !== 'number' ||
      !Number.isInteger(entry.triangle) ||
      entry.triangle < 0 ||
      entry.triangle >= triangleCount
    ) {
      throw new Error(`Invalid preserved facet metadata at index ${index}`);
    }
    const attributes = decodeExtensionAttributes(entry.attributes, `${CORE_FACET_ATTRIBUTES_KEY}[${index}].attributes`);
    const existing = result.get(entry.triangle) ?? [];
    result.set(entry.triangle, [...existing, ...attributes]);
  });
  return result;
}

function serializeMixedDefinitions(
  state: ProjectState,
  physical: ReadonlyMap<PhysicalFilamentId, number>,
  warnings: string[],
): string {
  const rows: string[] = [];
  state.filaments.mixed.forEach((mixed) => {
    if (mixed.fullSpectrum) {
      rows.push(serializeFullSpectrumDefinition(mixed, state.filaments.physical, physical));
      return;
    }
    const ids = mixed.components.map((component) => physical.get(component.filamentId as PhysicalFilamentId));
    if (ids.some((id) => id === undefined) || ids.length < 2) {
      warnings.push(
        `Mixed filament ${mixed.id} uses a nested or missing component and is preserved only in the OrcaXR extension`,
      );
      return;
    }
    const weights = mixed.components.map((component) => component.weight);
    const percentages = normalizedIntegerPercentages(weights);
    const a = ids[0]!;
    const b = ids[1]!;
    const mixB = Math.max(0, Math.min(100, percentages[1] ?? 50));
    const distribution = mixed.distribution.mode === 'cycle' ? 0 : 2;
    const gradientIds = encodePhysicalIds(ids as number[]);
    const stableId = stableNumericId(mixed.id);
    const uiMode =
      mixed.distribution.mode === 'ratio'
        ? 0
        : mixed.distribution.mode === 'cycle'
          ? 1
          : mixed.distribution.mode === 'match'
            ? 2
            : 3;
    let row = `${a},${b},${mixed.enabled ? 1 : 0},1,${mixB},0,g${gradientIds},w${percentages.join(
      '/',
    )},m${distribution},z0,xa0,xb0,d0,o0,u${stableId},cm${uiMode}`;
    if (mixed.distribution.mode === 'gradient') {
      const start = firstNormalizedWeight(mixed.distribution.startWeights, 0.8);
      const end = firstNormalizedWeight(mixed.distribution.endWeights, 0.2);
      row += `,r1/${start.toFixed(4)}/${end.toFixed(4)}`;
      warnings.push(
        `Mixed gradient ${mixed.id} has OrcaXR Z-range semantics that are retained in the extension; the BBS row is an approximate display/slicer projection`,
      );
    }
    if (mixed.distribution.mode === 'cycle') {
      const sequence: string[] = [];
      percentages.forEach((weight, componentIndex) => {
        const repeats = Math.max(1, Math.round(weight / 10));
        for (let repeat = 0; repeat < repeats; repeat += 1) {
          sequence.push(String(ids[componentIndex]));
        }
      });
      row += `,${sequence.join('/')}`;
    }
    rows.push(row);
    if (mixed.distribution.mode === 'cycle') {
      warnings.push(
        `Mixed cycle ${mixed.id} retains its millimetre cycle length only in the OrcaXR extension; the BBS row carries an approximate layer pattern`,
      );
    } else if (mixed.distribution.mode === 'match') {
      warnings.push(
        `Mixed match-color target ${mixed.id} is retained in the OrcaXR extension; the BBS row carries its component weights and UI mode`,
      );
    }
  });
  return rows.join(';');
}

function volumeSubtype(role: VolumeRole): string {
  switch (role) {
    case 'model':
      return 'normal_part';
    case 'parameter-modifier':
      return 'modifier_part';
    case 'negative-volume':
      return 'negative_part';
    case 'support-enforcer':
      return 'support_enforcer';
    case 'support-blocker':
      return 'support_blocker';
  }
}

function appendConfig(lines: string[], config: ConfigMap, indent: number): void {
  for (const [key, value] of Object.entries(config).sort(([left], [right]) => compareText(left, right))) {
    lines.push(metadataLine(key, bbsValue(value), indent));
  }
}

function metadataLine(key: string, value: string | number, indent: number): string {
  return `${' '.repeat(indent)}<metadata key="${xmlAttribute(key)}" value="${xmlAttribute(String(value))}"/>`;
}

function bbsValue(value: JsonValue): string {
  if (value === null) return '';
  if (Array.isArray(value)) return value.map(bbsValue).join(';');
  if (typeof value === 'object') return canonicalStringify(value);
  if (typeof value === 'boolean') return value ? '1' : '0';
  return String(value);
}

function normalizeColor(color: string): string {
  const match = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color.trim());
  if (!match) return '#CCCCCCFF';
  return `#${match[1].toUpperCase()}${(match[2] ?? 'FF').toUpperCase()}`;
}

function stableNumericId(value: string): string {
  const bytes = new TextEncoder().encode(value);
  return BigInt(`0x${fnv1a64(bytes)}`).toString(10);
}

function encodePhysicalIds(ids: number[]): string {
  return ids.some((id) => id > 9) ? ids.join('/') : ids.join('');
}

function normalizedIntegerPercentages(weights: number[]): number[] {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let exact = weights.map((weight) => (100 * weight) / total);
  // Keep existing rounding for representable arithmetic. Scaling only the
  // overflowing case preserves valid finite ratios instead of emitting NaN.
  if (!Number.isFinite(total) || exact.some((value) => !Number.isFinite(value))) {
    const scaled = scaleWeights(weights);
    const scaledTotal = scaled.reduce((sum, weight) => sum + weight, 0);
    exact = scaled.map((weight) => (100 * weight) / scaledTotal);
  }
  const result = exact.map(Math.floor);
  const remainder = 100 - result.reduce((sum, value) => sum + value, 0);
  const order = exact
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((left, right) => right.fraction - left.fraction || left.index - right.index);
  for (let index = 0; index < remainder; index += 1) result[order[index % order.length].index] += 1;
  return result;
}

function scaleWeights(weights: readonly number[]): number[] {
  const maximum = weights.reduce((max, weight) => Math.max(max, weight), 0);
  return weights.map((weight) => weight / maximum);
}

function firstNormalizedWeight(weights: readonly number[], fallback: number): number {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (total === 0) return fallback;
  if (Number.isFinite(total)) return weights[0] / total;
  const scaled = scaleWeights(weights);
  return scaled[0] / scaled.reduce((sum, weight) => sum + weight, 0);
}

function encodeText(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function emptyRelationships(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '</Relationships>',
    '',
  ].join('\n');
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

// Imported-core DTOs and parser are below. Keeping them in this adapter means
// domain/history remain independent of XML, ZIP, BBS numeric IDs, and fflate.

interface ParsedMeshObject {
  modelPath: string;
  numericId: number;
  name: string;
  materialIndex?: number;
  mesh?: DecodedIndexedMesh;
  components: Array<{
    reference: ParsedObjectReference;
    transform: Matrix4;
    extensionAttributes: ExtensionAttribute[];
  }>;
  annotations: FacetAnnotations;
  extensionAttributes: ExtensionAttribute[];
  facetExtensionAttributes: FacetExtensionAttributes[];
}

interface ParsedObjectReference {
  modelPath: string;
  objectId: number;
}

interface ParsedBuildItem {
  reference: ParsedObjectReference;
  transform: Transform;
  printable: boolean;
  extensionAttributes: ExtensionAttribute[];
}

type Matrix4 = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

interface ParsedCorePackage {
  title: string;
  materials: Array<{ name: string; color: string }>;
  objects: Map<string, ParsedMeshObject>;
  build: ParsedBuildItem[];
  externalModelPaths: string[];
}

interface ResolvedMeshComponent {
  object: ParsedMeshObject;
  transform: Transform;
  extensionAttributes: ExtensionAttribute[];
}

interface ParsedModelMetadata {
  objectConfig: Map<number, ConfigMap>;
  objectNames: Map<number, string>;
  partData: Map<
    number,
    Map<
      number,
      {
        role: VolumeRole;
        name?: string;
        config: ConfigMap;
        embossText?: EmbossTextConfiguration;
        embossSvg?: Omit<EmbossSvgPart, 'drawingAssetId'>;
      }
    >
  >;
  layerRanges: Map<number, Array<Omit<LayerRange, 'id'>>>;
  plates: Array<{
    sourceId: number;
    sourceIdValid: boolean;
    name: string;
    printable: boolean;
    config: ConfigMap;
    assignments: Array<{ objectId: number; instanceIndex: number }>;
  }>;
}

export interface ImportedCoreProject {
  state: ProjectState;
  assets: AssetPayload[];
  consumedPaths: Set<string>;
  /**
   * Consumed parts whose content the generated *core* model carries, rather
   * than a file of the same name.
   *
   * A referenced Production Extension part is resolved and re-emitted inside
   * `3D/3dmodel.model`, so it is regenerated even though nothing is written back
   * to its own path. Preserving it as well stores the same geometry twice —
   * which is every BBS archive, since that is where BBS keeps its meshes — and
   * leaves the copy frozen at import while the core moves on.
   */
  absorbedIntoCorePaths: Set<string>;
  warnings: string[];
}

interface ImportedPlateCoordinates {
  plateDefinitions: ParsedModelMetadata['plates'];
  plateIndexByBuildItem: number[];
  originsMm: Array<{ x: number; y: number }>;
  normalizedBuildItemCount: number;
}

function importedPlateCoordinates(
  files: ReadonlyMap<string, Uint8Array>,
  metadata: ParsedModelMetadata,
  buildObjectIds: readonly number[],
): ImportedPlateCoordinates {
  const buildItemCount = buildObjectIds.length;
  const extraction = extractBbsPlateLayoutResult(files, buildObjectIds);
  if (extraction.status === 'invalid') {
    throw new BbsPlateCoordinateError(
      'invalid-plate-metadata',
      'Cannot establish BBS plate-local coordinates: model_settings.config contains invalid or contradictory plate membership',
    );
  }
  if (metadata.plates.length === 0) {
    return {
      plateDefinitions: [
        { sourceId: 1, sourceIdValid: true, name: 'Plate 1', printable: true, config: {}, assignments: [] },
      ],
      plateIndexByBuildItem: Array.from({ length: buildItemCount }, () => 0),
      originsMm: [{ x: 0, y: 0 }],
      normalizedBuildItemCount: 0,
    };
  }

  const plateDefinitions = [...metadata.plates].sort((left, right) => left.sourceId - right.sourceId);
  if (plateDefinitions.some((plate, index) => !plate.sourceIdValid || plate.sourceId !== index + 1)) {
    throw new BbsPlateCoordinateError(
      'invalid-plate-metadata',
      'Cannot establish BBS plate-local coordinates: plater_id values must be unique and contiguous from 1',
    );
  }
  if (extraction.status !== 'valid' || extraction.layout.buildItemCount !== buildItemCount) {
    throw new BbsPlateCoordinateError(
      'invalid-plate-metadata',
      'Cannot establish BBS plate-local coordinates: plate membership does not match the core build list',
    );
  }
  const { layout } = extraction;
  if (
    layout.plates.length !== plateDefinitions.length ||
    layout.plates.some((plate, index) => plate.sourceId !== plateDefinitions[index].sourceId)
  ) {
    throw new BbsPlateCoordinateError(
      'invalid-plate-metadata',
      'Cannot establish BBS plate-local coordinates: parsed plate order does not match plater_id metadata',
    );
  }

  const plateIndexByBuildItem = Array.from({ length: buildItemCount }, () => -1);
  for (const [plateIndex, plate] of layout.plates.entries()) {
    for (const buildItemIndex of plate.buildItemIndices) {
      if (buildItemIndex < 0 || buildItemIndex >= buildItemCount || plateIndexByBuildItem[buildItemIndex] !== -1) {
        throw new BbsPlateCoordinateError(
          'invalid-plate-metadata',
          `Cannot establish BBS plate-local coordinates: build item ${buildItemIndex} has contradictory plate membership`,
        );
      }
      plateIndexByBuildItem[buildItemIndex] = plateIndex;
    }
  }

  if (plateDefinitions.length === 1) {
    plateIndexByBuildItem.fill(0);
  } else {
    const unassigned = plateIndexByBuildItem.flatMap((plateIndex, buildItemIndex) =>
      plateIndex === -1 ? [buildItemIndex] : [],
    );
    if (unassigned.length > 0 || layout.unassignedBuildItemIndices.length > 0) {
      const indices = [...new Set([...unassigned, ...layout.unassignedBuildItemIndices])].sort((a, b) => a - b);
      throw new BbsPlateCoordinateError(
        'unassigned-build-item',
        `Cannot establish BBS plate-local coordinates: core build item${indices.length === 1 ? '' : 's'} ${indices.join(
          ', ',
        )} ${indices.length === 1 ? 'is' : 'are'} unassigned or conflicting in model_settings.config`,
      );
    }
  }

  const originsMm = layout.plates.map((plate, plateIndex) => {
    if (plate.originMm) return plate.originMm;
    if (plateIndex === 0 || plate.buildItemIndices.length === 0) return { x: 0, y: 0 };
    throw new BbsPlateCoordinateError(
      'missing-printable-area',
      `Cannot establish BBS plate-local coordinates for plate ${plate.sourceId}: project_settings.config has no valid printable_area`,
    );
  });
  const normalizedBuildItemCount = layout.plates.reduce((count, plate, plateIndex) => {
    const origin = originsMm[plateIndex];
    return count + (origin.x !== 0 || origin.y !== 0 ? plate.buildItemIndices.length : 0);
  }, 0);
  return { plateDefinitions, plateIndexByBuildItem, originsMm, normalizedBuildItemCount };
}

function plateLocalTransform(transform: Transform, originMm: { x: number; y: number }): Transform {
  const x = transform.translationMm[0] - originMm.x;
  const y = transform.translationMm[1] - originMm.y;
  return {
    translationMm: [Object.is(x, -0) ? 0 : x, Object.is(y, -0) ? 0 : y, transform.translationMm[2]],
    rotation: [transform.rotation[0], transform.rotation[1], transform.rotation[2], transform.rotation[3]],
    scale: [transform.scale[0], transform.scale[1], transform.scale[2]],
  };
}

export function importBbsCore(
  files: ReadonlyMap<string, Uint8Array>,
  archiveHash: string,
  options: { maxFacetRefinementNodes?: number; maxFacetAnnotationMaterializationUnits?: number } = {},
): ImportedCoreProject {
  // Defaults scale with the geometry the archive actually spells out, because
  // a painted mesh needs one refinement root per triangle no matter how little
  // paint it carries. A caller that passes a limit gets exactly that limit, so
  // the guards stay testable with small numbers.
  const explicitRefinementNodes = options.maxFacetRefinementNodes;
  const explicitMaterializationUnits = options.maxFacetAnnotationMaterializationUnits;
  const maxFacetRefinementNodes = explicitRefinementNodes ?? ORCA_REFINEMENT_MAX_AGGREGATE_NODES;
  const maxFacetAnnotationMaterializationUnits = explicitMaterializationUnits ?? ORCA_REFINEMENT_MAX_AGGREGATE_NODES;
  if (
    !Number.isInteger(maxFacetRefinementNodes) ||
    maxFacetRefinementNodes < 1 ||
    maxFacetRefinementNodes > ORCA_REFINEMENT_MAX_AGGREGATE_NODES
  ) {
    throw new Error(`Facet refinement import limit must be in [1, ${ORCA_REFINEMENT_MAX_AGGREGATE_NODES}]`);
  }
  if (
    !Number.isInteger(maxFacetAnnotationMaterializationUnits) ||
    maxFacetAnnotationMaterializationUnits < 1 ||
    maxFacetAnnotationMaterializationUnits > ORCA_REFINEMENT_MAX_AGGREGATE_NODES
  ) {
    throw new Error(`Facet annotation materialization limit must be in [1, ${ORCA_REFINEMENT_MAX_AGGREGATE_NODES}]`);
  }
  const parsed = parseCorePackage(files, maxFacetRefinementNodes);
  const projectConfig = parseProjectSettings(files.get(PROJECT_SETTINGS_PATH));
  const warnings = [
    'Imported a 3MF without OrcaXR canonical metadata. Core geometry, transforms, basic BBS settings, plates, and bounded BBS facet trees were recovered; unsupported BBS fields remain preserved as opaque package entries.',
  ];
  const modelMetadata = parseModelSettings(files.get(MODEL_SETTINGS_PATH), warnings);
  const plateCoordinates = importedPlateCoordinates(
    files,
    modelMetadata,
    parsed.build.map((item) => item.reference.objectId),
  );
  const layerRanges = parseLayerRanges(files.get(LAYER_RANGES_PATH));
  const makeId = <Kind extends string>(kind: Kind, suffix: string) =>
    entityId<Kind>(`import:3mf:${archiveHash}-${kind}-${suffix}`);

  // BBS writes `filament_colour` as #RRGGBBAA. The alpha means nothing for a
  // spool, and carrying it through left canonical colours in a form the 3D
  // view cannot parse — a painted model then drew in the fallback colour
  // instead of its own. Canonical colours are #RRGGBB, which is also what this
  // serializer writes back out.
  const colors = (
    projectConfig.filamentColors.length > 0
      ? projectConfig.filamentColors
      : parsed.materials.length > 0
        ? parsed.materials.map((material) => material.color)
        : ['#CCCCCC']
  ).map((color) => normalizeColor(color).slice(0, 7));
  // Per-tool filament facts the project actually declares; slicing preflight
  // treats an imported project's own configuration as its authority, so these
  // must survive import instead of collapsing into "Unknown".
  const filamentTypes = perToolConfigValues(projectConfig.config, 'filament_type');
  const filamentNames = perToolConfigValues(projectConfig.config, 'filament_settings_id');
  const nozzleLow = perToolConfigValues(projectConfig.config, 'nozzle_temperature_range_low');
  const nozzleHigh = perToolConfigValues(projectConfig.config, 'nozzle_temperature_range_high');
  const physical: PhysicalFilament[] = colors.map((color, index) => {
    const config: ConfigMap = {};
    if (filamentTypes[index]) config.filament_type = filamentTypes[index];
    if (nozzleLow[index]) config.nozzle_temperature_range_low = nozzleLow[index];
    if (nozzleHigh[index]) config.nozzle_temperature_range_high = nozzleHigh[index];
    return {
      id: makeId('physical-filament', String(index + 1)),
      name: filamentNames[index] || parsed.materials[index]?.name || `Imported tool ${index + 1}`,
      toolId: index,
      material: filamentTypes[index] || 'Unknown',
      color,
      config,
      enabled: true,
    };
  });
  const mixedImport = projectConfig.mixedDefinitions
    ? importFullSpectrumDefinitions(projectConfig.mixedDefinitions, physical, {
        createId: (rowIndex, upstreamStableId) => makeId('mixed-filament', `${rowIndex + 1}-${upstreamStableId}`),
        mixedMaterials: parsed.materials.slice(physical.length),
      })
    : { filaments: [], issues: [] };
  const mixed = [...mixedImport.filaments];
  for (const issue of mixedImport.issues) {
    warnings.push(`FullSpectrum row ${issue.rowIndex + 1} ${issue.severity}: ${issue.message}`);
  }
  const assignmentFilaments = [...physical, ...mixed.filter((filament) => filament.enabled)];
  const filamentForSlot = (slot: string): FilamentId => {
    const match = /^import:3mf:paint-slot-(\d+)$/.exec(slot);
    const filament = match ? assignmentFilaments[Number(match[1]) - 1] : undefined;
    if (!filament) throw new Error(`3MF facet paint references unavailable material slot ${match?.[1] ?? slot}`);
    return filament.id;
  };
  for (const object of parsed.objects.values()) {
    // Both halves of the channel resolve their slot placeholders together: a
    // subdivided facet whose children all resolve to one filament is no longer
    // subdivided, and its value belongs in the whole-facet assignments.
    const remapped = remapFacetChannelValues(
      object.annotations.color,
      object.annotations.refinement?.color,
      filamentForSlot,
    );
    object.annotations.color = remapped.assignments;
    if (object.annotations.refinement) {
      if (remapped.encoding) object.annotations.refinement.color = remapped.encoding;
      else {
        delete object.annotations.refinement.color;
        if (Object.keys(object.annotations.refinement).length === 0) delete object.annotations.refinement;
      }
    }
  }
  if (projectConfig.mixedDefinitions && mixed.length === 0) {
    warnings.push(
      'No valid canonical FullSpectrum rows could be reconstructed; raw definitions remain preserved in config.',
    );
  }
  if (plateCoordinates.normalizedBuildItemCount > 0) {
    warnings.push(
      `Normalized ${plateCoordinates.normalizedBuildItemCount} BBS build transform${
        plateCoordinates.normalizedBuildItemCount === 1 ? '' : 's'
      } from the virtual multi-plate grid into plate-local printer coordinates`,
    );
  }
  if (parsed.externalModelPaths.length > 0) {
    warnings.push(
      `Resolved ${parsed.externalModelPaths.length} referenced 3MF Production Extension model part${
        parsed.externalModelPaths.length === 1 ? '' : 's'
      } into the generated core model; the original split members are not kept as a second copy`,
    );
  }

  const buildByObject = new Map<
    string,
    {
      reference: ParsedObjectReference;
      rows: Array<{ item: ParsedBuildItem; buildItemIndex: number; originalIndex: number }>;
    }
  >();
  const occurrenceByObject = new Map<string, number>();
  parsed.build.forEach((item, buildItemIndex) => {
    const key = objectReferenceKey(item.reference);
    const originalIndex = occurrenceByObject.get(key) ?? 0;
    occurrenceByObject.set(key, originalIndex + 1);
    const group = buildByObject.get(key) ?? { reference: item.reference, rows: [] };
    group.rows.push({ item, buildItemIndex, originalIndex });
    buildByObject.set(key, group);
  });
  assertUnambiguousTopLevelMetadata(buildByObject, modelMetadata);
  const resolvedComponents = resolveComponentGraphs(
    parsed.objects,
    [...buildByObject.values()].map((group) => group.reference),
  );
  const reachableMeshKeys = new Set(
    [...resolvedComponents.values()].flatMap((components) =>
      components.map((component) => objectReferenceKey(component.object)),
    ),
  );

  const assets: AssetPayload[] = [];
  // Drawings pulled out of the archive; recorded as consumed once the standard
  // consumed-path set exists further down.
  const consumedSvgPaths = new Set<string>();
  const sourceAssets: SourceAssetDescriptor[] = [];
  const meshAssetIds = new Map<string, SourceAssetDescriptor['id']>();
  for (const object of parsed.objects.values()) {
    const referenceKey = objectReferenceKey(object);
    if (!object.mesh || !reachableMeshKeys.has(referenceKey)) continue;
    const bytes = encodeMeshAsset(object.mesh);
    const id = makeId('asset', objectReferenceToken(object));
    const descriptor: SourceAssetDescriptor = {
      id,
      kind: 'mesh',
      digest: contentDigest(bytes),
      byteLength: bytes.byteLength,
      mediaType: 'application/vnd.orcaxr.indexed-mesh',
      provenance: { source: 'import', uri: `3mf:${object.modelPath}#${object.numericId}` },
      mesh: {
        positions: {
          byteOffset: 0,
          byteLength: object.mesh.vertexCount * 12,
          componentType: 'float32',
          componentCount: 3,
          count: object.mesh.vertexCount,
        },
        indices: {
          byteOffset: object.mesh.vertexCount * 12,
          byteLength: object.mesh.triangleCount * 12,
          componentType: 'uint32',
          componentCount: 1,
          count: object.mesh.triangleCount * 3,
        },
        triangleCount: object.mesh.triangleCount,
      },
    };
    meshAssetIds.set(referenceKey, id);
    sourceAssets.push(descriptor);
    assets.push({ descriptor, bytes });
  }

  const plateDefinitions = plateCoordinates.plateDefinitions;
  const plateIds = plateDefinitions.map((_plate, index) => makeId('plate', String(index + 1)));
  const plates: ProjectPlate[] = plateDefinitions.map((plate, index) => ({
    id: plateIds[index],
    name: plate.name || `Plate ${index + 1}`,
    order: index,
    printable: plate.printable,
    config: cloneJson(plate.config),
    objects: [],
  }));

  let sourceObjectOrdinal = 0;
  let expandedFacetAnnotationUnits = 0;
  for (const [parentKey, group] of buildByObject) {
    const parent = parsed.objects.get(parentKey);
    if (!parent) throw new Error(`3MF build references missing object ${describeObjectReference(group.reference)}`);
    const parentId = parent.numericId;
    const parentToken = objectReferenceToken(group.reference);
    const componentRows = resolvedComponents.get(parentKey) ?? [];
    sourceObjectOrdinal += 1;
    const byPlate = new Map<number, Array<{ item: ParsedBuildItem; buildItemIndex: number; originalIndex: number }>>();
    group.rows.forEach((row) => {
      const plateIndex = plateCoordinates.plateIndexByBuildItem[row.buildItemIndex] ?? 0;
      const list = byPlate.get(plateIndex) ?? [];
      list.push(row);
      byPlate.set(plateIndex, list);
    });
    for (const [plateIndex, itemRows] of byPlate) {
      const plate = plates[plateIndex] ?? plates[0];
      const objectId = makeId('object', `${parentToken}-${plateIndex + 1}`);
      const volumes: ProjectVolume[] = [];
      for (const [componentIndex, component] of componentRows.entries()) {
        const leaf = component.object;
        const assetId = meshAssetIds.get(objectReferenceKey(leaf));
        if (!leaf.mesh || !assetId) continue;
        expandedFacetAnnotationUnits += facetAnnotationMaterializationUnits(
          leaf.annotations,
          maxFacetAnnotationMaterializationUnits - expandedFacetAnnotationUnits,
        );
        if (expandedFacetAnnotationUnits > maxFacetAnnotationMaterializationUnits) {
          throw new Error(
            `Expanded 3MF component facet annotations exceed the materialization limit of ${maxFacetAnnotationMaterializationUnits}`,
          );
        }
        const part = modelMetadata.partData.get(parentId)?.get(leaf.numericId);
        let role = part?.role ?? 'model';
        if (componentRows.length === 1 && role !== 'model') {
          role = 'model';
          warnings.push(
            `Standalone BBS part ${leaf.numericId} had role ${part?.role}; imported as a model volume to preserve canonical object invariants`,
          );
        }
        const volumeConfig = cloneJson(part?.config ?? {});
        const requestedSlot = Number(volumeConfig.extruder);
        const filament = Number.isInteger(requestedSlot)
          ? assignmentFilaments[requestedSlot - 1]
          : leaf.materialIndex !== undefined
            ? assignmentFilaments[leaf.materialIndex]
            : undefined;
        if (filament) delete volumeConfig.extruder;
        const supportsFilament = role === 'model' || role === 'parameter-modifier';
        const volumeExtensionData: Record<string, JsonValue> = {};
        if (leaf.extensionAttributes.length > 0) {
          volumeExtensionData[CORE_OBJECT_ATTRIBUTES_KEY] = encodeExtensionAttributes(leaf.extensionAttributes);
        }
        if (component.extensionAttributes.length > 0) {
          volumeExtensionData[CORE_COMPONENT_ATTRIBUTES_KEY] = encodeExtensionAttributes(component.extensionAttributes);
        }
        if (leaf.facetExtensionAttributes.length > 0) {
          volumeExtensionData[CORE_FACET_ATTRIBUTES_KEY] = leaf.facetExtensionAttributes.map((row) => ({
            triangle: row.triangle,
            attributes: encodeExtensionAttributes(row.attributes),
          }));
        }
        if (!volumeExtensionData['orcaxr:sourceMaterial'] && filament) {
          const filamentColor = 'color' in filament ? filament.color : filament.displayColor;
          volumeExtensionData['orcaxr:sourceMaterial'] = {
            color: filamentColor,
            name: filament.name,
            format: '3mf',
          };
        }
        // The drawing named by `filepath3mf` becomes a canonical asset, so a
        // reopened part can be re-cut and re-saved rather than pointing at a
        // file the package no longer carries.
        let embossSvg: EmbossSvgPart | undefined;
        if (part?.embossSvg) {
          const drawingBytes = files.get(part.embossSvg.pathIn3mf);
          if (drawingBytes) {
            const drawingId = makeId('asset', `svg-${part.embossSvg.pathIn3mf}`);
            if (!assets.some((entry) => entry.descriptor.id === drawingId)) {
              const descriptor: SourceAssetDescriptor = {
                id: drawingId,
                kind: 'extension',
                digest: contentDigest(drawingBytes),
                byteLength: drawingBytes.byteLength,
                mediaType: 'image/svg+xml',
                sourceFilename: part.embossSvg.pathIn3mf.split('/').pop() ?? 'drawing.svg',
              };
              assets.push({ descriptor, bytes: drawingBytes });
              // Declared like every other source asset: an undeclared drawing was
              // dropped from the next save, losing the SVG part's reference.
              sourceAssets.push(descriptor);
            }
            embossSvg = { ...part.embossSvg, drawingAssetId: drawingId };
            consumedSvgPaths.add(part.embossSvg.pathIn3mf);
          } else {
            warnings.push(
              `An SVG part references ${part.embossSvg.pathIn3mf}, which this package does not contain; its size and depth were kept but it cannot be re-cut`,
            );
          }
        }
        volumes.push({
          id: makeId('volume', `${parentToken}-${objectReferenceToken(leaf)}-${componentIndex + 1}-${plateIndex + 1}`),
          name: part?.name ?? leaf.name ?? `Part ${leaf.numericId}`,
          role,
          source: {
            assetId,
            topologyRevision: 0,
            triangleCount: leaf.mesh.triangles.length,
          },
          transform: component.transform,
          config: volumeConfig,
          annotations: cloneJson(leaf.annotations),
          ...(part?.embossText ? { embossText: part.embossText } : {}),
          ...(embossSvg ? { embossSvg } : {}),
          ...(filament && supportsFilament ? { filamentId: filament.id } : {}),
          ...(Object.keys(volumeExtensionData).length > 0 ? { extensionData: volumeExtensionData } : {}),
        });
      }
      if (volumes.length === 0) continue;
      const objectConfig = cloneJson(modelMetadata.objectConfig.get(parentId) ?? {});
      const importedRanges = layerRanges.get(sourceObjectOrdinal) ?? modelMetadata.layerRanges.get(parentId) ?? [];
      const ranges = importedRanges.map((range, index) => {
        const copy = cloneJson(range);
        const extruder = Number(copy.config.extruder);
        const filamentId = Number.isInteger(extruder) ? assignmentFilaments[extruder - 1]?.id : undefined;
        if (filamentId) delete copy.config.extruder;
        return {
          ...copy,
          id: makeId('layer-range', `${parentToken}-${plateIndex + 1}-${index + 1}`),
          ...(filamentId ? { filamentId } : {}),
        };
      });
      const object: ProjectObject = {
        id: objectId,
        name: modelMetadata.objectNames.get(parentId) ?? parent.name ?? `Object ${parentId}`,
        config: objectConfig,
        volumes,
        instances: itemRows.map(({ item, originalIndex }) => ({
          id: makeId('instance', `${parentToken}-${plateIndex + 1}-${originalIndex + 1}`),
          transform: plateLocalTransform(item.transform, plateCoordinates.originsMm[plateIndex]),
          printable: item.printable,
          ...(item.extensionAttributes.length > 0
            ? {
                extensionData: {
                  [CORE_BUILD_ATTRIBUTES_KEY]: encodeExtensionAttributes(item.extensionAttributes),
                },
              }
            : {}),
        })),
        layerRanges: ranges,
        ...(parent.extensionAttributes.length > 0
          ? {
              extensionData: {
                [CORE_OBJECT_ATTRIBUTES_KEY]: encodeExtensionAttributes(parent.extensionAttributes),
              },
            }
          : {}),
      };
      const extruder = Number(objectConfig.extruder);
      if (Number.isInteger(extruder) && assignmentFilaments[extruder - 1]) {
        object.filamentId = assignmentFilaments[extruder - 1].id;
        delete object.config.extruder;
      }
      plate.objects.push(object);
    }
  }
  const state: ProjectState = {
    schemaVersion: 1,
    id: makeId('project', 'root'),
    name: parsed.title || 'Imported 3MF project',
    createdAt: '1980-01-01T00:00:00.000Z',
    updatedAt: '1980-01-01T00:00:00.000Z',
    printer: { toolCount: Math.max(1, physical.length) },
    config: projectConfig.config,
    activePlateId: plates[0].id,
    plates,
    filaments: { physical, mixed },
    sourceAssets,
    customGcode: importedLayerEvents(files, plates, makeId, warnings),
    thumbnails: [],
    extensionBlobs: [],
  };
  applyImportedBrimEars(files, plates, warnings);
  applyImportedLayerHeightProfiles(files, plates, warnings);
  applyImportedWipeTowers(projectConfig.config, plates, physical, warnings);
  // Referenced model parts are consumed exactly like the core part is: their
  // objects are resolved and re-emitted into the generated flattened core, so
  // preserving them too stores the same geometry twice. That is not merely
  // wasteful — a BBS archive keeps its meshes in `3D/Objects/*.model`, so every
  // reopened project carried a second full copy, and reopening a 1.9M-facet
  // model wrote a 76 MB archive for a 27.9 MB source. It is also two disagreeing
  // carriers of one fact: the preserved copy still holds the geometry as
  // imported, while the core holds the geometry as it is now.
  const consumedPaths = new Set([CORE_MODEL_PATH, ...consumedSvgPaths, ...parsed.externalModelPaths]);
  if (files.has(PROJECT_SETTINGS_PATH)) consumedPaths.add(PROJECT_SETTINGS_PATH);
  if (files.has(MODEL_SETTINGS_PATH)) consumedPaths.add(MODEL_SETTINGS_PATH);
  if (files.has(LAYER_RANGES_PATH)) consumedPaths.add(LAYER_RANGES_PATH);
  if (files.has(LAYER_EVENTS_PATH)) consumedPaths.add(LAYER_EVENTS_PATH);
  if (files.has(BRIM_EAR_POINTS_PATH)) consumedPaths.add(BRIM_EAR_POINTS_PATH);
  if (files.has(LAYER_HEIGHTS_PROFILE_PATH)) consumedPaths.add(LAYER_HEIGHTS_PROFILE_PATH);
  return {
    state,
    assets,
    consumedPaths,
    absorbedIntoCorePaths: new Set(parsed.externalModelPaths),
    warnings,
  };
}

interface ParsedModelPart {
  title: string;
  materials: Array<{ name: string; color: string }>;
  objects: Map<number, ParsedMeshObject>;
  build: ParsedBuildItem[];
}

function parseCorePackage(files: ReadonlyMap<string, Uint8Array>, maxFacetRefinementNodes: number): ParsedCorePackage {
  const rootBytes = files.get(CORE_MODEL_PATH);
  if (!rootBytes) throw new Error(`3MF is missing ${CORE_MODEL_PATH}`);
  const facetDecodeBudget: BbsFacetDecodeBudget = { remainingNodes: maxFacetRefinementNodes };
  const root = parseModelPart(decodeText(rootBytes, CORE_MODEL_PATH), CORE_MODEL_PATH, true, facetDecodeBudget);
  const referencedPaths = new Set<string>();
  for (const object of root.objects.values()) {
    for (const component of object.components) {
      if (component.reference.modelPath !== CORE_MODEL_PATH) referencedPaths.add(component.reference.modelPath);
    }
  }
  for (const item of root.build) {
    if (item.reference.modelPath !== CORE_MODEL_PATH) referencedPaths.add(item.reference.modelPath);
  }

  const parts = new Map<string, ParsedModelPart>([[CORE_MODEL_PATH, root]]);
  for (const path of [...referencedPaths].sort(compareText)) {
    const bytes = files.get(path);
    if (!bytes) throw new Error(`3MF Production Extension references missing model part ${path}`);
    parts.set(path, parseModelPart(decodeText(bytes, path), path, false, facetDecodeBudget));
  }

  const objects = new Map<string, ParsedMeshObject>();
  for (const part of parts.values()) {
    for (const object of part.objects.values()) objects.set(objectReferenceKey(object), object);
  }
  for (const object of objects.values()) {
    for (const component of object.components) {
      if (!objects.has(objectReferenceKey(component.reference))) {
        throw new Error(`3MF component references missing object ${describeObjectReference(component.reference)}`);
      }
    }
  }
  for (const item of root.build) {
    if (!objects.has(objectReferenceKey(item.reference))) {
      throw new Error(`3MF build references missing object ${describeObjectReference(item.reference)}`);
    }
  }
  return {
    title: root.title,
    materials: root.materials,
    objects,
    build: root.build,
    externalModelPaths: [...referencedPaths].sort(compareText),
  };
}

function parseModelPart(
  xml: string,
  modelPath: string,
  root: boolean,
  facetDecodeBudget: BbsFacetDecodeBudget,
): ParsedModelPart {
  const markup = validatedXmlMarkup(xml, modelPath);
  const namespaceMatch = /<model\b([^>]*)>/i.exec(markup);
  if (!namespaceMatch) throw new Error(`${modelPath} is missing its 3MF model element`);
  const namespaces = parseNamespaces(namespaceMatch[1]);
  const modelAttributes = parseAttributes(namespaceMatch[1]);
  const unitScaleMm = modelUnitScaleMm(modelAttributes.unit, modelPath);
  const title = decodeXml(/<metadata\b[^>]*name=["']Title["'][^>]*>([\s\S]*?)<\/metadata>/i.exec(markup)?.[1] ?? '');
  const resourcesMatch = /<resources\b[^>]*>([\s\S]*?)<\/resources>/i.exec(markup);
  const emptyResources = /<resources\b[^>]*\/\s*>/i.test(markup);
  if (!resourcesMatch && !emptyResources) throw new Error(`${modelPath} is missing its 3MF resources element`);
  const resourcesBody = resourcesMatch?.[1] ?? '';
  const materials = [...resourcesBody.matchAll(/<base\b([^>]*)\/?\s*>/gi)].map((base, index) => {
    const attributes = parseAttributes(base[1]);
    return {
      name: attributes.name ? decodeXml(attributes.name) : `Imported tool ${index + 1}`,
      color: normalizeColor(attributes.displaycolor ?? '#CCCCCC').slice(0, 7),
    };
  });
  const objects = new Map<number, ParsedMeshObject>();
  for (const match of resourcesBody.matchAll(/<object\b([^>]*)>([\s\S]*?)<\/object>/gi)) {
    const attributes = parseAttributes(match[1]);
    const numericId = Number(attributes.id);
    if (!Number.isInteger(numericId) || numericId < 1 || objects.has(numericId)) {
      throw new Error(`${modelPath} contains invalid or duplicate 3MF object ID ${attributes.id ?? ''}`);
    }
    const body = match[2];
    const meshMatches = [...body.matchAll(/<mesh\b[^>]*>([\s\S]*?)<\/mesh>/gi)];
    const componentsMatch = /<components\b[^>]*>([\s\S]*?)<\/components>/i.exec(body);
    if (meshMatches.length + (componentsMatch ? 1 : 0) !== 1) {
      throw new Error(`${modelPath} object ${numericId} must contain exactly one mesh or components element`);
    }
    const parsedMesh = meshMatches[0]
      ? parseMesh(meshMatches[0][1], namespaces, unitScaleMm, modelPath, numericId, facetDecodeBudget)
      : undefined;
    const components = [...(componentsMatch?.[1] ?? '').matchAll(/<component\b([^>]*)\/?\s*>/gi)].map((component) => {
      const attrs = parseAttributes(component[1]);
      const objectId = Number(attrs.objectid);
      if (!Number.isInteger(objectId) || objectId < 1) {
        throw new Error(`${modelPath} component references invalid object ID ${attrs.objectid ?? ''}`);
      }
      const productionPath = productionPathAttribute(component[1], namespaces);
      if (!root && productionPath !== undefined) {
        throw new Error(
          `${modelPath} contains p:path on a non-root component; the 3MF Production Extension permits external paths only in the root model part`,
        );
      }
      const targetPath =
        productionPath === undefined ? modelPath : normalizeProductionModelPath(productionPath, modelPath);
      return {
        reference: { modelPath: targetPath, objectId },
        transform: parseTransformMatrix3mf(attrs.transform, unitScaleMm),
        extensionAttributes: withoutProductionPath(
          parseExtensionAttributes(component[1], namespaces, ['objectid', 'transform']),
        ),
      };
    });
    if (componentsMatch && components.length === 0) {
      throw new Error(`${modelPath} object ${numericId} has an empty components graph`);
    }
    objects.set(numericId, {
      modelPath,
      numericId,
      name: attributes.name ? decodeXml(attributes.name) : `Object ${numericId}`,
      ...(Number.isInteger(Number(attributes.pindex)) && Number(attributes.pindex) >= 0
        ? { materialIndex: Number(attributes.pindex) }
        : {}),
      mesh: parsedMesh?.mesh,
      components,
      annotations: parsedMesh?.annotations ?? emptyFacetAnnotations(0),
      extensionAttributes: parseExtensionAttributes(match[1], namespaces, [
        'id',
        'type',
        'name',
        'pid',
        'pindex',
        'thumbnail',
        'partnumber',
      ]),
      facetExtensionAttributes: parsedMesh?.facetExtensionAttributes ?? [],
    });
  }

  const pairedBuild = /<build\b[^>]*>([\s\S]*?)<\/build>/i.exec(markup);
  const emptyBuild = /<build\b[^>]*\/\s*>/i.test(markup);
  if (!pairedBuild && !emptyBuild) throw new Error(`${modelPath} is missing its 3MF build element`);
  const build = [...(pairedBuild?.[1] ?? '').matchAll(/<item\b([^>]*)\/?\s*>/gi)].map((item) => {
    const attributes = parseAttributes(item[1]);
    const objectId = Number(attributes.objectid);
    if (!Number.isInteger(objectId) || objectId < 1) {
      throw new Error(`${modelPath} build item references invalid object ID ${attributes.objectid ?? ''}`);
    }
    const productionPath = productionPathAttribute(item[1], namespaces);
    if (!root && productionPath !== undefined) {
      throw new Error(`${modelPath} contains p:path in a non-root build section`);
    }
    const targetPath =
      productionPath === undefined ? modelPath : normalizeProductionModelPath(productionPath, modelPath);
    return {
      reference: { modelPath: targetPath, objectId },
      transform: decomposeMatrix(parseTransformMatrix3mf(attributes.transform, unitScaleMm)),
      printable: attributes.printable !== '0',
      extensionAttributes: withoutProductionPath(
        parseExtensionAttributes(item[1], namespaces, ['objectid', 'transform', 'printable']),
      ),
    };
  });
  return { title, materials, objects, build: root ? build : [] };
}

function resolveComponentGraphs(
  objects: ReadonlyMap<string, ParsedMeshObject>,
  roots: readonly ParsedObjectReference[],
): Map<string, ResolvedMeshComponent[]> {
  const result = new Map<string, ResolvedMeshComponent[]>();
  let expansion = 0;
  for (const root of roots) {
    const rootKey = objectReferenceKey(root);
    if (result.has(rootKey)) continue;
    const resolved: ResolvedMeshComponent[] = [];
    const stack = new Set<string>();
    const visit = (
      reference: ParsedObjectReference,
      transform: Matrix4,
      edgeAttributes: ExtensionAttribute[],
      depth: number,
    ): void => {
      if (depth > MAX_COMPONENT_GRAPH_DEPTH) {
        throw new Error(
          `3MF component graph rooted at ${describeObjectReference(root)} exceeds the maximum depth of ${MAX_COMPONENT_GRAPH_DEPTH}`,
        );
      }
      expansion += 1;
      if (expansion > MAX_COMPONENT_GRAPH_EXPANSION) {
        throw new Error(`3MF component graph expansion exceeds the limit of ${MAX_COMPONENT_GRAPH_EXPANSION} objects`);
      }
      const key = objectReferenceKey(reference);
      if (stack.has(key)) {
        throw new Error(`3MF component graph contains a cycle through ${describeObjectReference(reference)}`);
      }
      const object = objects.get(key);
      if (!object) throw new Error(`3MF component references missing object ${describeObjectReference(reference)}`);
      if (object.mesh) {
        resolved.push({
          object,
          transform: decomposeMatrix(transform),
          extensionAttributes: edgeAttributes.map((attribute) => ({ ...attribute })),
        });
        return;
      }
      stack.add(key);
      for (const component of object.components) {
        visit(
          component.reference,
          multiplyMatrices(transform, component.transform),
          component.extensionAttributes,
          depth + 1,
        );
      }
      stack.delete(key);
    };
    visit(root, identityMatrix(), [], 0);
    if (resolved.length === 0) {
      throw new Error(`3MF component graph rooted at ${describeObjectReference(root)} resolves to no mesh objects`);
    }
    result.set(rootKey, resolved);
  }
  return result;
}

function assertUnambiguousTopLevelMetadata(
  groups: ReadonlyMap<string, { reference: ParsedObjectReference }>,
  metadata: ParsedModelMetadata,
): void {
  const referencesById = new Map<number, Set<string>>();
  for (const [key, group] of groups) {
    const references = referencesById.get(group.reference.objectId) ?? new Set<string>();
    references.add(key);
    referencesById.set(group.reference.objectId, references);
  }
  for (const [objectId, references] of referencesById) {
    if (
      references.size > 1 &&
      (metadata.objectConfig.has(objectId) ||
        metadata.objectNames.has(objectId) ||
        metadata.partData.has(objectId) ||
        metadata.layerRanges.has(objectId))
    ) {
      throw new Error(
        `${MODEL_SETTINGS_PATH} object ID ${objectId} is ambiguous across multiple Production Extension model parts`,
      );
    }
  }
}

function objectReferenceKey(reference: ParsedObjectReference | ParsedMeshObject): string {
  const objectId = 'objectId' in reference ? reference.objectId : reference.numericId;
  return `${reference.modelPath}\u0000${objectId}`;
}

function objectReferenceToken(reference: ParsedObjectReference | ParsedMeshObject): string {
  const objectId = 'objectId' in reference ? reference.objectId : reference.numericId;
  return `${fnv1a64(encodeText(reference.modelPath))}-${objectId}`;
}

function describeObjectReference(reference: ParsedObjectReference): string {
  return `${reference.modelPath}#${reference.objectId}`;
}

function normalizeProductionModelPath(rawPath: string, sourcePath: string): string {
  if (!rawPath || rawPath.startsWith('//')) {
    throw new Error(`${sourcePath} contains an invalid 3MF Production Extension path ${JSON.stringify(rawPath)}`);
  }
  const path = rawPath.startsWith('/') ? rawPath.slice(1) : rawPath;
  try {
    validatePackagePath(path);
  } catch (error) {
    throw new Error(`${sourcePath} contains an invalid 3MF Production Extension path ${JSON.stringify(rawPath)}`, {
      cause: error,
    });
  }
  if (!/\.model$/i.test(path)) {
    throw new Error(`${sourcePath} Production Extension path ${rawPath} does not reference a .model package part`);
  }
  if (path === CORE_MODEL_PATH) {
    throw new Error(`${sourcePath} Production Extension path conflicts with the root model part`);
  }
  return path;
}

function productionPathAttribute(source: string, namespaces: ReadonlyMap<string, string>): string | undefined {
  const values: string[] = [];
  for (const [qualifiedName, value] of Object.entries(parseAttributes(source))) {
    const colon = qualifiedName.indexOf(':');
    if (colon < 0 || qualifiedName.slice(colon + 1) !== 'path') continue;
    const namespace = namespaces.get(qualifiedName.slice(0, colon));
    if (namespace === PRODUCTION_NAMESPACE) values.push(value);
  }
  if (values.length > 1) throw new Error('3MF element contains conflicting Production Extension path attributes');
  return values[0];
}

function withoutProductionPath(attributes: ExtensionAttribute[]): ExtensionAttribute[] {
  return attributes.filter((attribute) => attribute.namespace !== PRODUCTION_NAMESPACE || attribute.name !== 'path');
}

function parseMesh(
  body: string,
  namespaces: ReadonlyMap<string, string>,
  unitScaleMm: number,
  modelPath: string,
  objectId: number,
  facetDecodeBudget: BbsFacetDecodeBudget,
): {
  mesh: DecodedIndexedMesh;
  annotations: FacetAnnotations;
  facetExtensionAttributes: FacetExtensionAttributes[];
} {
  // Scanned one element at a time into packed buffers rather than through
  // `matchAll` and an array of tuples. A real painted model runs to millions of
  // facets: materializing every match and every three-number tuple made opening
  // one a ~40 s allocation storm, and the geometry is consumed as flat buffers
  // anyway.
  const scratch = new Float64Array(3);
  const vertexPattern = /<vertex\b([^>]*)\/?\s*>/gi;
  let positions = new Float32Array(3 * 4096);
  let vertexCount = 0;
  let vertexMatch: RegExpExecArray | null;
  while ((vertexMatch = vertexPattern.exec(body)) !== null) {
    if (!readTripleAttribute(vertexMatch[1], 'x', 'y', 'z', scratch)) {
      const attrs = parseAttributes(vertexMatch[1]);
      scratch[0] = Number(attrs.x);
      scratch[1] = Number(attrs.y);
      scratch[2] = Number(attrs.z);
    }
    const x = scratch[0] * unitScaleMm;
    const y = scratch[1] * unitScaleMm;
    const z = scratch[2] * unitScaleMm;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new Error('3MF vertex has a non-finite coordinate');
    }
    const offset = vertexCount * 3;
    if (offset + 3 > positions.length) positions = growFloat32(positions);
    positions[offset] = x;
    positions[offset + 1] = y;
    positions[offset + 2] = z;
    vertexCount += 1;
  }
  positions = positions.slice(0, vertexCount * 3);
  const annotations = emptyFacetAnnotations(0);
  const facetExtensionAttributes: FacetExtensionAttributes[] = [];
  const colorRoots: Array<FacetRefinementNode<FilamentId> | undefined> = [];
  const supportRoots: Array<FacetRefinementNode<'enforce' | 'block'> | undefined> = [];
  const seamRoots: Array<FacetRefinementNode<'prefer' | 'avoid'> | undefined> = [];
  const fuzzySkinRoots: Array<FacetRefinementNode<true> | undefined> = [];
  const trianglePattern = /<triangle\b([^>]*)\/?\s*>/gi;
  let indices = new Uint32Array(3 * 4096);
  let triangleCount = 0;
  let triangleMatch: RegExpExecArray | null;
  while ((triangleMatch = trianglePattern.exec(body)) !== null) {
    const triangleIndex = triangleCount;
    const body_ = triangleMatch[1];
    // Unpainted facets carry nothing but their three indices, which is the
    // common case even in a heavily painted model; only the rest pay for a
    // full attribute record.
    const plain = readTripleAttribute(body_, 'v1', 'v2', 'v3', scratch);
    const attrs = plain ? undefined : parseAttributes(body_);
    if (attrs) {
      scratch[0] = Number(attrs.v1);
      scratch[1] = Number(attrs.v2);
      scratch[2] = Number(attrs.v3);
    }
    for (let component = 0; component < 3; component += 1) {
      const index = scratch[component];
      if (!Number.isInteger(index) || index < 0 || index >= vertexCount) {
        throw new Error('3MF triangle references an invalid vertex');
      }
    }
    const offset = triangleCount * 3;
    if (offset + 3 > indices.length) indices = growUint32(indices);
    indices[offset] = scratch[0];
    indices[offset + 1] = scratch[1];
    indices[offset + 2] = scratch[2];
    triangleCount += 1;
    if (plain) {
      // No paint, no seam, no extension attributes: nothing further to decode.
      colorRoots.push(undefined);
      supportRoots.push(undefined);
      seamRoots.push(undefined);
      fuzzySkinRoots.push(undefined);
      continue;
    }
    const colorRoot = decodeImportedFacet(
      attrs!.paint_color,
      'paint_color',
      triangleIndex,
      modelPath,
      objectId,
      facetDecodeBudget,
      (state) =>
        state <= MAX_BBS_COLOR_STATE ? entityId<'physical-filament'>(`import:3mf:paint-slot-${state}`) : undefined,
    );
    const supportRoot = decodeImportedFacet(
      attrs!.paint_supports,
      'paint_supports',
      triangleIndex,
      modelPath,
      objectId,
      facetDecodeBudget,
      (state) => (state === 1 ? 'enforce' : state === 2 ? 'block' : undefined),
    );
    const seamName = attrs!.paint_seam !== undefined ? 'paint_seam' : undefined;
    const seamRoot = decodeImportedFacet(
      seamName ? attrs![seamName] : undefined,
      seamName ?? 'paint_seam',
      triangleIndex,
      modelPath,
      objectId,
      facetDecodeBudget,
      (state) => (state === 1 ? 'prefer' : state === 2 ? 'avoid' : undefined),
    );
    const fuzzySkinName = attrs!.paint_fuzzy_skin ? 'paint_fuzzy_skin' : attrs!.paint_fuzzy ? 'paint_fuzzy' : undefined;
    const fuzzySkinRoot = decodeImportedFacet(
      fuzzySkinName ? attrs![fuzzySkinName] : undefined,
      fuzzySkinName ?? 'paint_fuzzy_skin',
      triangleIndex,
      modelPath,
      objectId,
      facetDecodeBudget,
      (state) => (state === 1 ? true : undefined),
    );
    colorRoots.push(colorRoot);
    supportRoots.push(supportRoot);
    seamRoots.push(seamRoot);
    fuzzySkinRoots.push(fuzzySkinRoot);
    const knownAttributes = ['v1', 'v2', 'v3'];
    if (colorRoot) knownAttributes.push('paint_color');
    if (supportRoot) knownAttributes.push('paint_supports');
    if (seamRoot && seamName) knownAttributes.push(seamName);
    if (fuzzySkinRoot && fuzzySkinName) knownAttributes.push(fuzzySkinName);
    const extensionAttributes = parseExtensionAttributes(body_, namespaces, knownAttributes);
    if (extensionAttributes.length > 0) {
      facetExtensionAttributes.push({ triangle: triangleIndex, attributes: extensionAttributes });
    }
  }
  indices = indices.slice(0, triangleCount * 3);
  const color = finalizeImportedFacetChannel(colorRoots, facetDecodeBudget);
  const support = finalizeImportedFacetChannel(supportRoots, facetDecodeBudget);
  const seam = finalizeImportedFacetChannel(seamRoots, facetDecodeBudget);
  const fuzzySkin = finalizeImportedFacetChannel(fuzzySkinRoots, facetDecodeBudget);
  annotations.color = color.assignments;
  annotations.support = support.assignments;
  annotations.seam = seam.assignments;
  annotations.fuzzySkin = fuzzySkin.assignments;
  if (color.refinement) {
    annotations.refinement = {
      ...(annotations.refinement ?? {}),
      color: color.refinement,
    };
  }
  if (support.refinement) {
    annotations.refinement = {
      ...(annotations.refinement ?? {}),
      support: support.refinement,
    };
  }
  if (seam.refinement) {
    annotations.refinement = {
      ...(annotations.refinement ?? {}),
      seam: seam.refinement,
    };
  }
  if (fuzzySkin.refinement) {
    annotations.refinement = {
      ...(annotations.refinement ?? {}),
      fuzzySkin: fuzzySkin.refinement,
    };
  }
  return { mesh: packIndexedMesh(positions, indices), annotations, facetExtensionAttributes };
}

function growFloat32(source: Float32Array<ArrayBuffer>): Float32Array<ArrayBuffer> {
  const grown = new Float32Array(source.length * 2);
  grown.set(source);
  return grown;
}

function growUint32(source: Uint32Array<ArrayBuffer>): Uint32Array<ArrayBuffer> {
  const grown = new Uint32Array(source.length * 2);
  grown.set(source);
  return grown;
}

/**
 * Read exactly three named numeric attributes out of one element's attribute
 * text, or report that this element needs the general parser.
 *
 * The fast path deliberately refuses anything unusual — a fourth attribute, an
 * entity reference, a repeat — so the general `parseAttributes` keeps sole
 * responsibility for duplicate detection, entity decoding, and paint metadata.
 * Geometry-only elements are the overwhelming majority even in a painted model,
 * and they are what makes a large import expensive.
 */
function readTripleAttribute(source: string, first: string, second: string, third: string, out: Float64Array): boolean {
  let seen = 0;
  let cursor = 0;
  const length = source.length;
  while (cursor < length) {
    const code = source.charCodeAt(cursor);
    if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
      cursor += 1;
      continue;
    }
    if (code === 0x2f) break; // a trailing '/' on a self-closing element
    const nameStart = cursor;
    while (cursor < length && source.charCodeAt(cursor) !== 0x3d) cursor += 1;
    if (cursor >= length) return false;
    const name = source.slice(nameStart, cursor).trimEnd();
    cursor += 1;
    while (cursor < length && source.charCodeAt(cursor) === 0x20) cursor += 1;
    const quote = source.charCodeAt(cursor);
    if (quote !== 0x22 && quote !== 0x27) return false;
    cursor += 1;
    const valueStart = cursor;
    while (cursor < length && source.charCodeAt(cursor) !== quote) cursor += 1;
    if (cursor >= length) return false;
    const value = source.slice(valueStart, cursor);
    cursor += 1;
    if (value.includes('&')) return false;
    const slot = name === first ? 0 : name === second ? 1 : name === third ? 2 : -1;
    if (slot < 0) return false;
    const bit = 1 << slot;
    if (seen & bit) return false;
    seen |= bit;
    const parsed = Number(value);
    if (value.length === 0 || Number.isNaN(parsed)) return false;
    out[slot] = parsed;
  }
  return seen === 0b111;
}

function parseProjectSettings(bytes: Uint8Array | undefined): {
  config: ConfigMap;
  filamentColors: string[];
  mixedDefinitions?: string;
} {
  if (!bytes) return { config: {}, filamentColors: [] };
  const text = decodeText(bytes, PROJECT_SETTINGS_PATH).trim();
  const config = Object.create(null) as ConfigMap;
  if (text.startsWith('{')) {
    const parsed: unknown = JSON.parse(text);
    assertSafeJsonTree(parsed, PROJECT_SETTINGS_PATH);
    if (!isRecord(parsed)) throw new Error(`${PROJECT_SETTINGS_PATH} must contain a JSON object`);
    for (const [key, value] of Object.entries(parsed)) {
      if (!['type', 'name', 'from', 'version', 'inherits'].includes(key)) {
        assignConfigValue(config, key, value as JsonValue, PROJECT_SETTINGS_PATH);
      }
    }
  } else {
    for (const match of text.matchAll(/<setting\b([^>]*)\/?\s*>/gi)) {
      const attrs = parseAttributes(match[1]);
      if (attrs.key) {
        assignConfigValue(config, attrs.key, parseScalar(decodeXml(attrs.value ?? '')), PROJECT_SETTINGS_PATH);
      }
    }
  }
  const rawColors = config.filament_colour ?? config.extruder_colour;
  const filamentColors = Array.isArray(rawColors)
    ? rawColors.filter((value): value is string => typeof value === 'string')
    : typeof rawColors === 'string'
      ? rawColors.split(';').filter(Boolean)
      : [];
  return {
    config,
    filamentColors,
    mixedDefinitions:
      typeof config.mixed_filament_definitions === 'string' ? config.mixed_filament_definitions : undefined,
  };
}

function printableAreaSize(value: JsonValue | undefined): { x: number; y: number } | undefined {
  const entries = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[,;]/).map((entry) => entry.trim())
      : [];
  const points: Array<{ x: number; y: number }> = [];
  for (const entry of entries) {
    if (typeof entry !== 'string') continue;
    const match = /^\s*(-?(?:\d+(?:\.\d*)?|\.\d+))\s*x\s*(-?(?:\d+(?:\.\d*)?|\.\d+))\s*$/i.exec(entry);
    if (!match) continue;
    const x = Number(match[1]);
    const y = Number(match[2]);
    if (Number.isFinite(x) && Number.isFinite(y)) points.push({ x, y });
  }
  if (points.length < 2) return undefined;
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const x = Math.max(...xs) - Math.min(...xs);
  const y = Math.max(...ys) - Math.min(...ys);
  return x > 0 && y > 0 ? { x, y } : undefined;
}

/** Mirrors PartPlateList::compute_origin and LOGICAL_PART_PLATE_GAP in Snapmaker Orca v2.3.4. */
function bbsVirtualPlateOrigins(
  plateCount: number,
  bedSizeMm: { x: number; y: number },
): Array<{ x: number; y: number }> {
  const columns = Math.ceil(Math.sqrt(plateCount));
  return Array.from({ length: plateCount }, (_, index) => {
    const row = Math.floor(index / columns);
    const column = index % columns;
    return {
      x: column * bedSizeMm.x * (1 + BBS_PLATE_GAP_RATIO),
      y: row === 0 ? 0 : -row * bedSizeMm.y * (1 + BBS_PLATE_GAP_RATIO),
    };
  });
}

/** Read `slic3rpe:text`/`slic3rpe:shape` off one part, reporting what it cannot use. */
function readPartEmbossText(
  body: string,
  objectId: number,
  partId: number,
  warnings: string[],
): { embossText?: EmbossTextConfiguration; embossSvg?: Omit<EmbossSvgPart, 'drawingAssetId'> } {
  const shapeMatch = new RegExp(`<${EMBOSS_SHAPE_TAG}\\b[^>]*/?>`, 'i').exec(body);
  const textMatch = new RegExp(`<${EMBOSS_TEXT_TAG}\\b[^>]*/?>`, 'i').exec(body);
  if (textMatch) {
    const decoded = decodeEmbossTextConfiguration(textMatch[0], shapeMatch?.[0]);
    for (const warning of decoded.warnings) {
      warnings.push(`${MODEL_SETTINGS_PATH} object ${objectId} part ${partId}: ${warning}`);
    }
    return decoded.configuration ? { embossText: decoded.configuration } : {};
  }
  // A shape with an SVG reference and no text element is an SVG part.
  if (!shapeMatch) return {};
  const reference = decodeEmbossSvgReference(shapeMatch[0]);
  if (!reference) return {};
  const depth = shapeNumber(shapeMatch[0], 'depth');
  if (depth === undefined || depth <= 0) {
    warnings.push(
      `${MODEL_SETTINGS_PATH} object ${objectId} part ${partId}: ${EMBOSS_SHAPE_TAG} has no usable depth; used the pinned default of 1 mm`,
    );
  }
  return {
    embossSvg: Object.freeze({
      pathIn3mf: reference.pathIn3mf,
      ...(reference.sourcePath ? { sourcePath: reference.sourcePath } : {}),
      depthMm: depth !== undefined && depth > 0 ? depth : 1,
      useSurface: /\buse_surface="1"/.test(shapeMatch[0]),
      // Width is a property of the cut mesh, recovered from it on reopen.
      widthMm: 0,
    }) as Omit<EmbossSvgPart, 'drawingAssetId'>,
  };
}

function shapeNumber(xml: string, name: string): number | undefined {
  const match = new RegExp(`\\b${name}="([^"]*)"`).exec(xml);
  if (!match) return undefined;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseModelSettings(bytes: Uint8Array | undefined, embossWarnings: string[] = []): ParsedModelMetadata {
  const result: ParsedModelMetadata = {
    objectConfig: new Map(),
    objectNames: new Map(),
    partData: new Map(),
    layerRanges: new Map(),
    plates: [],
  };
  if (!bytes) return result;
  const xml = decodeText(bytes, MODEL_SETTINGS_PATH);
  for (const objectMatch of xml.matchAll(/<object\b([^>]*)>([\s\S]*?)<\/object>/gi)) {
    const attrs = parseAttributes(objectMatch[1]);
    const objectId = Number(attrs.id);
    if (!Number.isInteger(objectId)) continue;
    if (
      result.objectConfig.has(objectId) ||
      result.objectNames.has(objectId) ||
      result.partData.has(objectId) ||
      result.layerRanges.has(objectId)
    ) {
      throw new Error(`${MODEL_SETTINGS_PATH} contains duplicate object ID ${objectId}`);
    }
    const body = objectMatch[2];
    const objectPrefix = body.split(/<part\b/i, 1)[0];
    const config = parseMetadataConfig(objectPrefix);
    if (typeof config.name === 'string') {
      result.objectNames.set(objectId, config.name);
      delete config.name;
    }
    result.objectConfig.set(objectId, config);
    const parts = new Map<
      number,
      {
        role: VolumeRole;
        name?: string;
        config: ConfigMap;
        embossText?: EmbossTextConfiguration;
        embossSvg?: Omit<EmbossSvgPart, 'drawingAssetId'>;
      }
    >();
    for (const partMatch of body.matchAll(/<part\b([^>]*)>([\s\S]*?)<\/part>/gi)) {
      const partAttrs = parseAttributes(partMatch[1]);
      const partId = Number(partAttrs.id);
      if (!Number.isInteger(partId)) continue;
      if (parts.has(partId)) {
        throw new Error(`${MODEL_SETTINGS_PATH} object ${objectId} contains duplicate part ID ${partId}`);
      }
      const partConfig = parseMetadataConfig(partMatch[2]);
      const name = typeof partConfig.name === 'string' ? partConfig.name : undefined;
      delete partConfig.name;
      delete partConfig.matrix;
      parts.set(partId, {
        role: roleFromSubtype(partAttrs.subtype),
        name,
        config: partConfig,
        ...readPartEmbossText(partMatch[2], objectId, partId, embossWarnings),
      });
    }
    if (parts.size > 0) result.partData.set(objectId, parts);
    const ranges: Array<Omit<LayerRange, 'id'>> = [];
    for (const rangeMatch of body.matchAll(/<layer_range\b([^>]*)>([\s\S]*?)<\/layer_range>/gi)) {
      const rangeAttrs = parseAttributes(rangeMatch[1]);
      ranges.push({
        minZMm: Number(rangeAttrs.min_z),
        maxZMm: Number(rangeAttrs.max_z),
        config: parseMetadataConfig(rangeMatch[2]),
      });
    }
    if (ranges.length > 0) result.layerRanges.set(objectId, ranges);
  }
  for (const plateMatch of xml.matchAll(/<plate\b([^>]*)>([\s\S]*?)<\/plate>/gi)) {
    const attrs = parseAttributes(plateMatch[1]);
    const plateConfigXml = plateMatch[2].replace(
      /<model_instance\b[^>]*\/>|<model_instance\b[^>]*>[\s\S]*?<\/model_instance>/gi,
      '',
    );
    const config = parseMetadataConfig(plateConfigXml);
    const attributeSourceId = attrs.id === undefined ? undefined : Number(attrs.id);
    const configSourceId = config.plater_id === undefined ? undefined : Number(config.plater_id);
    const sourceIdCandidate = attributeSourceId ?? configSourceId;
    const sourceId = sourceIdCandidate ?? result.plates.length + 1;
    const sourceIdValid =
      Number.isInteger(sourceId) &&
      sourceId >= 1 &&
      (attributeSourceId === undefined || configSourceId === undefined || attributeSourceId === configSourceId);
    const assignments: Array<{ objectId: number; instanceIndex: number }> = [];
    for (const instance of plateMatch[2].matchAll(
      /<model_instance\b([^>]*?)(?:\/\s*>|>([\s\S]*?)<\/model_instance>)/gi,
    )) {
      const direct = parseAttributes(instance[1] ?? '');
      const nested = parseMetadataConfig(instance[2] ?? '');
      const objectId = Number(direct.object_id ?? nested.object_id);
      const instanceIndex = Number(direct.instance_id ?? nested.instance_id ?? 0);
      if (Number.isInteger(objectId) && Number.isInteger(instanceIndex)) {
        assignments.push({ objectId, instanceIndex });
      }
    }
    result.plates.push({
      sourceId,
      sourceIdValid,
      name: String(attrs.name ?? config.plater_name ?? `Plate ${result.plates.length + 1}`),
      printable: String(attrs.printable ?? config.printable ?? '1') !== '0',
      config: plateConfig(config, attrs),
      assignments,
    });
  }
  return result;
}

function plateConfig(config: ConfigMap, attributes: Record<string, string>): ConfigMap {
  const result = cloneJson(config);
  delete result.plater_id;
  delete result.plater_name;
  delete result.printable;
  if (attributes.locked !== undefined) result.locked = parseScalar(attributes.locked);
  else if (config.locked !== undefined) result.locked = config.locked;
  return result;
}

function parseLayerRanges(bytes: Uint8Array | undefined): Map<number, Array<Omit<LayerRange, 'id'>>> {
  const result = new Map<number, Array<Omit<LayerRange, 'id'>>>();
  if (!bytes) return result;
  const xml = decodeText(bytes, LAYER_RANGES_PATH);
  for (const objectMatch of xml.matchAll(/<object\b([^>]*)>([\s\S]*?)<\/object>/gi)) {
    const objectId = Number(parseAttributes(objectMatch[1]).id);
    if (!Number.isInteger(objectId)) continue;
    const ranges: Array<Omit<LayerRange, 'id'>> = [];
    for (const rangeMatch of objectMatch[2].matchAll(/<range\b([^>]*)>([\s\S]*?)<\/range>/gi)) {
      const attrs = parseAttributes(rangeMatch[1]);
      const config = Object.create(null) as ConfigMap;
      for (const option of rangeMatch[2].matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option>/gi)) {
        const optionAttrs = parseAttributes(option[1]);
        if (optionAttrs.opt_key) {
          assignConfigValue(config, optionAttrs.opt_key, parseScalar(decodeXml(option[2])), LAYER_RANGES_PATH);
        }
      }
      ranges.push({
        minZMm: Number(attrs.min_z),
        maxZMm: Number(attrs.max_z),
        config,
      });
    }
    result.set(objectId, ranges);
  }
  return result;
}

function parseNumericList(value: JsonValue | undefined): number[] {
  if (Array.isArray(value)) {
    return value.map((item) => Number(item)).filter((item) => Number.isFinite(item));
  }
  if (typeof value === 'number') return Number.isFinite(value) ? [value] : [];
  if (typeof value === 'string') {
    return value
      .split(/[,;\s]+/)
      .map((item) => Number(item.trim()))
      .filter((item) => Number.isFinite(item));
  }
  return [];
}

/** Restore wipe tower configurations from BBS project config onto plates. */
function applyImportedWipeTowers(
  config: ConfigMap,
  plates: readonly ProjectPlate[],
  physicalFilaments: readonly PhysicalFilament[],
  _warnings: string[],
): void {
  const enabledRaw = config.enable_prime_tower;
  const enabled = enabledRaw === true || enabledRaw === '1' || enabledRaw === 1;
  if (!enabled) return;

  const xs = parseNumericList(config.wipe_tower_x);
  const ys = parseNumericList(config.wipe_tower_y);
  if (xs.length === 0 || ys.length === 0) return;

  const rotation = Number(config.wipe_tower_rotation_angle) || 0;
  const slot = Number(config.wipe_tower_filament);
  const filamentId =
    Number.isInteger(slot) && slot >= 1 && slot <= physicalFilaments.length
      ? physicalFilaments[slot - 1].id
      : undefined;

  const ordered = [...plates].sort((left, right) => left.order - right.order);
  ordered.forEach((plate, index) => {
    const x = xs[index] ?? xs[0] ?? 0;
    const y = ys[index] ?? ys[0] ?? 0;
    plate.wipeTower = {
      enabled: true,
      positionMm: [x, y],
      rotationDeg: rotation,
      ...(filamentId ? { filamentId } : {}),
    };
  });
}

/**
 * Restore brim ears onto the objects the pinned writer numbered. Object IDs are
 * 1-based positions in plate order, so an ID past the end is reported rather
 * than silently attached to the wrong part.
 */
function applyImportedBrimEars(
  files: ReadonlyMap<string, Uint8Array>,
  plates: readonly ProjectPlate[],
  warnings: string[],
): void {
  const bytes = files.get(BRIM_EAR_POINTS_PATH);
  if (!bytes) return;
  const decoded = decodeBrimEarPoints(decodeText(bytes, BRIM_EAR_POINTS_PATH));
  for (const warning of decoded.warnings) warnings.push(`${BRIM_EAR_POINTS_PATH}: ${warning}`);
  const ordered: ProjectObject[] = [];
  for (const plate of [...plates].sort((left, right) => left.order - right.order)) ordered.push(...plate.objects);
  for (const entry of decoded.objects) {
    const object = ordered[entry.objectId - 1];
    if (!object) {
      warnings.push(`${BRIM_EAR_POINTS_PATH}: object ${entry.objectId} is not in this package`);
      continue;
    }
    object.brimEars = entry.points.map((point) => ({
      positionMm: [...point.positionMm] as BrimEarPoint['positionMm'],
      headFrontRadiusMm: point.headFrontRadiusMm,
    }));
  }
}

/**
 * Apply imported variable layer-height profiles, matched by the same 1-based
 * object order the core model writes.
 */
function applyImportedLayerHeightProfiles(
  files: ReadonlyMap<string, Uint8Array>,
  plates: readonly ProjectPlate[],
  warnings: string[],
): void {
  const bytes = files.get(LAYER_HEIGHTS_PROFILE_PATH);
  if (!bytes) return;
  const decoded = decodeLayerHeightsProfile(decodeText(bytes, LAYER_HEIGHTS_PROFILE_PATH));
  for (const warning of decoded.warnings) warnings.push(`${LAYER_HEIGHTS_PROFILE_PATH}: ${warning}`);
  const ordered: ProjectObject[] = [];
  for (const plate of [...plates].sort((left, right) => left.order - right.order)) ordered.push(...plate.objects);
  for (const entry of decoded.entries) {
    const object = ordered[entry.objectId - 1];
    if (!object) {
      warnings.push(`${LAYER_HEIGHTS_PROFILE_PATH}: object ${entry.objectId} is not in this package`);
      continue;
    }
    object.layerHeightProfile = [...entry.profile];
  }
}

/** Bind parsed events to canonical plates, dropping any that name a missing one. */
function importedLayerEvents(
  files: ReadonlyMap<string, Uint8Array>,
  plates: readonly ProjectPlate[],
  makeId: <Kind extends string>(kind: Kind, suffix: string) => string,
  warnings: string[],
): CustomGcode[] {
  const byPlateIndex = parseLayerEvents(files.get(LAYER_EVENTS_PATH));
  if (byPlateIndex.size === 0) return [];
  const events: CustomGcode[] = [];
  let dropped = 0;
  let unrepresentable = 0;
  for (const [plateIndex, entries] of [...byPlateIndex].sort(([left], [right]) => left - right)) {
    const plate = plates[plateIndex - 1];
    if (!plate) {
      dropped += entries.length;
      continue;
    }
    const heights = new Set<string>();
    entries.forEach((entry, position) => {
      // Only events the canonical model can hold are imported. One colour change
      // without a tool, an empty custom event or a repeated height used to fail
      // project validation and make the whole archive unopenable. IDs keep the
      // source position so they do not depend on which neighbours were dropped.
      const event = entry.layerEvent!;
      const height = event.topZMm.toFixed(4);
      if (
        event.topZMm > MAX_LAYER_EVENT_Z_MM ||
        (event.type === 'custom' && entry.code.trim().length === 0) ||
        ((event.type === 'color-change' || event.type === 'tool-change') && event.toolIndex === undefined) ||
        heights.has(height)
      ) {
        unrepresentable += 1;
        return;
      }
      heights.add(height);
      events.push({
        ...entry,
        id: makeId('custom-gcode', `${plateIndex}-${position + 1}`) as CustomGcodeId,
        plateId: plate.id,
      });
    });
  }
  if (dropped > 0) {
    warnings.push(
      `${dropped} layer event${dropped === 1 ? '' : 's'} named a plate this project does not contain and were not imported; the original file remains preserved`,
    );
  }
  if (unrepresentable > 0) {
    warnings.push(
      `${unrepresentable} layer event${unrepresentable === 1 ? '' : 's'} could not be represented (a colour or tool change without a tool, a custom event without G-code, or an out-of-range or repeated height) and ${unrepresentable === 1 ? 'was' : 'were'} not imported`,
    );
  }
  return events;
}

/**
 * Read the engine's layer events, keyed by its 1-based plate index. Entries the
 * canonical model cannot represent faithfully (an unknown type code, a
 * nonsensical height) are dropped rather than guessed; the original file stays
 * preserved as an opaque member either way.
 */
function parseLayerEvents(bytes: Uint8Array | undefined): Map<number, Array<Omit<CustomGcode, 'id' | 'plateId'>>> {
  const result = new Map<number, Array<Omit<CustomGcode, 'id' | 'plateId'>>>();
  if (!bytes) return result;
  const xml = decodeText(bytes, LAYER_EVENTS_PATH);
  const codeToType = new Map<number, LayerEventType>(
    Object.entries(LAYER_EVENT_TYPE_CODES).map(([type, code]) => [code, type as LayerEventType]),
  );
  const parseLayers = (body: string): Array<Omit<CustomGcode, 'id' | 'plateId'>> => {
    const events: Array<Omit<CustomGcode, 'id' | 'plateId'>> = [];
    for (const layerMatch of body.matchAll(/<layer\b([^>]*)\/?\s*>/gi)) {
      const attrs = parseAttributes(layerMatch[1]);
      const topZMm = Number(attrs.top_z);
      if (!Number.isFinite(topZMm) || topZMm <= 0) continue;
      const type = codeToType.get(Number(attrs.type)) ?? legacyLayerEventType(decodeXml(attrs.gcode ?? ''));
      if (!type) continue;
      const toolIndex = Number(attrs.extruder);
      const color = decodeXml(attrs.color ?? '');
      const extra = decodeXml(attrs.extra ?? '');
      events.push({
        scope: 'plate',
        trigger: 'before-layer',
        code: type === 'custom' ? extra || decodeXml(attrs.gcode ?? '') : '',
        layerEvent: {
          type,
          topZMm,
          ...(Number.isInteger(toolIndex) && toolIndex >= 1 ? { toolIndex } : {}),
          ...(color ? { color } : {}),
          ...(type === 'pause' && extra ? { message: extra } : {}),
        },
      });
    }
    return events;
  };
  let fallbackPlateIndex = 0;
  for (const plateMatch of xml.matchAll(/<plate\b[^>]*>([\s\S]*?)<\/plate>/gi)) {
    fallbackPlateIndex += 1;
    const body = plateMatch[1];
    const declared = Number(parseAttributes(/<plate_info\b([^>]*)\/?\s*>/i.exec(body)?.[1] ?? '').id);
    const plateIndex = Number.isInteger(declared) && declared > 0 ? declared : fallbackPlateIndex;
    const events = parseLayers(body);
    if (events.length > 0) result.set(plateIndex, events);
  }
  if (fallbackPlateIndex === 0) {
    const events = parseLayers(xml);
    if (events.length > 0) result.set(1, events);
  }
  return result;
}

/** Pre-2.3 files carried only the command string; map the ones it could hold. */
function legacyLayerEventType(gcode: string): LayerEventType | undefined {
  if (gcode === 'M600') return 'color-change';
  if (gcode === 'M601') return 'pause';
  if (gcode === 'tool_change') return 'tool-change';
  return gcode.length > 0 ? 'custom' : undefined;
}

function parseMetadataConfig(xml: string): ConfigMap {
  const config = Object.create(null) as ConfigMap;
  for (const metadata of xml.matchAll(/<metadata\b([^>]*)\/?\s*>/gi)) {
    const attrs = parseAttributes(metadata[1]);
    if (attrs.key) assignConfigValue(config, attrs.key, parseScalar(decodeXml(attrs.value ?? '')), MODEL_SETTINGS_PATH);
  }
  return config;
}

function encodeMeshAsset(mesh: DecodedIndexedMesh): Uint8Array {
  const positions = mesh.positions;
  const indices = mesh.indices;
  const positionBytes = positions.length * 4;
  const bytes = new Uint8Array(positionBytes + indices.length * 4);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < positions.length; index += 1) {
    view.setFloat32(index * 4, positions[index], true);
  }
  for (let index = 0; index < indices.length; index += 1) {
    view.setUint32(positionBytes + index * 4, indices[index], true);
  }
  return bytes;
}

function parseTransformMatrix3mf(value: string | undefined, unitScaleMm = 1): Matrix4 {
  if (!value) return identityMatrix();
  const parts = value.trim().split(/\s+/).map(Number);
  if (parts.length !== 12 || parts.some((part) => !Number.isFinite(part))) {
    throw new Error('Invalid 3MF transform');
  }
  return [
    parts[0],
    parts[3],
    parts[6],
    parts[9] * unitScaleMm,
    parts[1],
    parts[4],
    parts[7],
    parts[10] * unitScaleMm,
    parts[2],
    parts[5],
    parts[8],
    parts[11] * unitScaleMm,
    0,
    0,
    0,
    1,
  ];
}

function identityMatrix(): Matrix4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

function multiplyMatrices(left: Matrix4, right: Matrix4): Matrix4 {
  const output = Array.from({ length: 16 }, () => 0);
  for (let row = 0; row < 4; row += 1) {
    for (let column = 0; column < 4; column += 1) {
      for (let inner = 0; inner < 4; inner += 1) {
        output[row * 4 + column] += left[row * 4 + inner] * right[inner * 4 + column];
      }
    }
  }
  if (output.some((value) => !Number.isFinite(value))) throw new Error('3MF transform composition overflowed');
  return output as unknown as Matrix4;
}

function decomposeMatrix(matrix: readonly number[]): Transform {
  let sx = Math.hypot(matrix[0], matrix[4], matrix[8]);
  const sy = Math.hypot(matrix[1], matrix[5], matrix[9]);
  const sz = Math.hypot(matrix[2], matrix[6], matrix[10]);
  const determinant =
    matrix[0] * (matrix[5] * matrix[10] - matrix[6] * matrix[9]) -
    matrix[1] * (matrix[4] * matrix[10] - matrix[6] * matrix[8]) +
    matrix[2] * (matrix[4] * matrix[9] - matrix[5] * matrix[8]);
  if (determinant < 0) sx = -sx;
  if (Math.abs(sx) < 1e-12 || sy < 1e-12 || sz < 1e-12) {
    throw new Error('3MF transform is non-invertible');
  }
  const m00 = matrix[0] / sx;
  const m01 = matrix[1] / sy;
  const m02 = matrix[2] / sz;
  const m10 = matrix[4] / sx;
  const m11 = matrix[5] / sy;
  const m12 = matrix[6] / sz;
  const m20 = matrix[8] / sx;
  const m21 = matrix[9] / sy;
  const m22 = matrix[10] / sz;
  const trace = m00 + m11 + m22;
  let x: number;
  let y: number;
  let z: number;
  let w: number;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    w = 0.25 * s;
    x = (m21 - m12) / s;
    y = (m02 - m20) / s;
    z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  const quaternionNorm = Math.hypot(x, y, z, w);
  if (!Number.isFinite(quaternionNorm) || quaternionNorm < 1e-12) {
    throw new Error('3MF transform has an invalid rotation');
  }
  return {
    translationMm: [matrix[3], matrix[7], matrix[11]],
    rotation: [x / quaternionNorm, y / quaternionNorm, z / quaternionNorm, w / quaternionNorm],
    scale: [sx, sy, sz],
  };
}

function modelUnitScaleMm(unit: string | undefined, path: string): number {
  switch ((unit ?? 'millimeter').toLowerCase()) {
    case 'micron':
      return 0.001;
    case 'millimeter':
      return 1;
    case 'centimeter':
      return 10;
    case 'inch':
      return 25.4;
    case 'foot':
      return 304.8;
    case 'meter':
      return 1000;
    default:
      throw new Error(`${path} declares unsupported 3MF unit ${unit}`);
  }
}

function facetAnnotationMaterializationUnits(annotations: FacetAnnotations, stopAfter: number): number {
  let count = 0;
  const channels = [
    [annotations.color, annotations.refinement?.color],
    [annotations.support, annotations.refinement?.support],
    [annotations.seam, annotations.refinement?.seam],
    [annotations.fuzzySkin, annotations.refinement?.fuzzySkin],
    [annotations.brim, annotations.refinement?.brim],
  ] as const;
  for (const [assignments, encoding] of channels) {
    if (encoding) {
      const stack: FacetRefinementNode[] = encoding.splits.map((split) => split.node);
      while (stack.length > 0) {
        const node = stack.pop()!;
        count += 1;
        if (count > stopAfter) return count;
        if (node.kind === 'split') stack.push(...node.children);
      }
    }
    for (const assignment of assignments) {
      count += 1 + assignment.triangles.length;
      if (count > stopAfter) return count;
    }
  }
  return count;
}

function finalizeImportedFacetChannel<T extends JsonValue>(
  roots: readonly (FacetRefinementNode<T> | undefined)[],
  budget: BbsFacetDecodeBudget,
): { assignments: TriangleAssignments<T>[]; refinement?: FacetRefinementEncoding<T> } {
  // The decode budget counts nodes actually decoded from a paint payload; it
  // exists so a hostile file cannot make us build an enormous tree. A triangle
  // the file says nothing about decoded nothing, so charging one node for it
  // measured mesh size instead of paint complexity — and rejected any large
  // model carrying even a single subdivided facet, which the pinned engine
  // opens without complaint. Materialization cost is bounded separately, by
  // the annotation materialization limit that is named for exactly that.
  if (roots.some((root) => root?.kind === 'split') && budget.remainingNodes < 0) {
    throw new Error('3MF facet refinement exceeds the aggregate node limit');
  }
  const collapsed = collapseFacetRefinementRoots<T>(roots.map((root) => root ?? unpaintedBbsFacetRoot<T>()));
  return {
    assignments: collapsed.assignments,
    ...(collapsed.encoding ? { refinement: collapsed.encoding } : {}),
  };
}

function decodeImportedFacet<T extends JsonValue>(
  encoded: string | undefined,
  attribute: string,
  triangle: number,
  modelPath: string,
  objectId: number,
  budget: BbsFacetDecodeBudget,
  value: (state: number) => T | undefined,
): FacetRefinementNode<T> | undefined {
  if (encoded === undefined) return undefined;
  try {
    return decodeBbsFacetRoot(encoded, value, budget);
  } catch (error) {
    if (error instanceof BbsFacetCodecError) {
      throw new Error(
        `${modelPath} object ${objectId} triangle ${triangle} has invalid ${attribute}: ${error.message}`,
        { cause: error },
      );
    }
    throw error;
  }
}

interface XmlOpeningTag {
  name: string;
  selfClosing: boolean;
  attributes: Array<{ name: string; value: string }>;
}

/**
 * Validate the XML before the deliberately small 3MF regex projection reads
 * it. Comments, processing instructions, and CDATA are blanked so markup-like
 * text in those constructs cannot be mistaken for geometry or resources.
 */
function validatedXmlMarkup(xml: string, path: string): string {
  assertXmlValue(xml, path);
  if (/<!DOCTYPE\b|<!ENTITY\b/i.test(xml)) {
    throw new Error(`${path} contains a prohibited XML DTD or entity declaration`);
  }
  const stack: Array<{ name: string; namespaces: Map<string, string> }> = [];
  const baseNamespaces = new Map<string, string>([['xml', 'http://www.w3.org/XML/1998/namespace']]);
  const sanitized: string[] = [];
  let sanitizedCursor = 0;
  let index = 0;
  let rootCount = 0;
  while (index < xml.length) {
    const open = xml.indexOf('<', index);
    if (open < 0) {
      validateXmlText(xml.slice(index), stack.length > 0, path);
      break;
    }
    validateXmlText(xml.slice(index, open), stack.length > 0, path);
    if (xml.startsWith('<!--', open)) {
      const end = xml.indexOf('-->', open + 4);
      if (end < 0 || xml.slice(open + 4, end).includes('--'))
        throw new Error(`${path} contains an invalid XML comment`);
      const after = end + 3;
      sanitized.push(xml.slice(sanitizedCursor, open), ' '.repeat(after - open));
      sanitizedCursor = after;
      index = after;
      continue;
    }
    if (xml.startsWith('<![CDATA[', open)) {
      if (stack.length === 0) throw new Error(`${path} contains XML CDATA outside the model element`);
      const end = xml.indexOf(']]>', open + 9);
      if (end < 0) throw new Error(`${path} contains unterminated XML CDATA`);
      const after = end + 3;
      sanitized.push(xml.slice(sanitizedCursor, open), ' '.repeat(after - open));
      sanitizedCursor = after;
      index = after;
      continue;
    }
    if (xml.startsWith('<?', open)) {
      const end = xml.indexOf('?>', open + 2);
      if (end < 0) throw new Error(`${path} contains an unterminated XML processing instruction`);
      const after = end + 2;
      sanitized.push(xml.slice(sanitizedCursor, open), ' '.repeat(after - open));
      sanitizedCursor = after;
      index = after;
      continue;
    }
    if (xml.startsWith('<!', open)) throw new Error(`${path} contains an unsupported XML declaration`);
    const end = findXmlTagEnd(xml, open + 1, path);
    const source = xml.slice(open + 1, end);
    if (source.startsWith('/')) {
      const name = source.slice(1).trim();
      assertXmlName(name, path);
      const current = stack.pop();
      if (!current || current.name !== name) {
        throw new Error(`${path} contains mismatched XML closing tag ${name}`);
      }
    } else {
      const tag = parseXmlOpeningTag(source, path);
      const namespaces = new Map(stack.at(-1)?.namespaces ?? baseNamespaces);
      for (const attribute of tag.attributes) {
        if (attribute.name === 'xmlns') {
          assertXmlNamespaceBinding('', attribute.value, path);
          namespaces.set('', attribute.value);
        } else if (attribute.name.startsWith('xmlns:')) {
          const prefix = attribute.name.slice(6);
          assertXmlNamespaceBinding(prefix, attribute.value, path);
          namespaces.set(prefix, attribute.value);
        }
      }
      assertBoundXmlName(tag.name, namespaces, path);
      for (const attribute of tag.attributes) {
        if (attribute.name !== 'xmlns' && !attribute.name.startsWith('xmlns:')) {
          assertBoundXmlName(attribute.name, namespaces, path, true);
        }
      }
      const expandedAttributes = new Set<string>();
      for (const attribute of tag.attributes) {
        if (attribute.name === 'xmlns' || attribute.name.startsWith('xmlns:')) continue;
        const colon = attribute.name.indexOf(':');
        const prefix = colon < 0 ? undefined : attribute.name.slice(0, colon);
        const localName = colon < 0 ? attribute.name : attribute.name.slice(colon + 1);
        const expandedName = JSON.stringify([prefix === undefined ? '' : namespaces.get(prefix), localName]);
        if (expandedAttributes.has(expandedName)) {
          throw new Error(`${path} contains duplicate XML attribute ${attribute.name}`);
        }
        expandedAttributes.add(expandedName);
      }
      if (stack.length === 0) {
        rootCount += 1;
        if (rootCount > 1) throw new Error(`${path} contains multiple XML root elements`);
      }
      if (!tag.selfClosing) stack.push({ name: tag.name, namespaces });
    }
    index = end + 1;
  }
  if (stack.length > 0) throw new Error(`${path} contains an unclosed XML element ${stack.at(-1)!.name}`);
  if (rootCount !== 1) throw new Error(`${path} must contain exactly one XML root element`);
  sanitized.push(xml.slice(sanitizedCursor));
  return sanitized.join('');
}

function assertXmlNamespaceBinding(prefix: string, value: string, path: string): void {
  const xmlNamespace = 'http://www.w3.org/XML/1998/namespace';
  const xmlnsNamespace = 'http://www.w3.org/2000/xmlns/';
  if (
    prefix === 'xmlns' ||
    value === xmlnsNamespace ||
    (prefix === 'xml' ? value !== xmlNamespace : value === xmlNamespace) ||
    (prefix !== '' && value === '')
  ) {
    throw new Error(`${path} contains an invalid XML namespace binding`);
  }
}

function findXmlTagEnd(xml: string, start: number, path: string): number {
  let quote = '';
  for (let index = start; index < xml.length; index += 1) {
    const character = xml[index];
    if (quote) {
      if (character === quote) quote = '';
      else if (character === '<' || character === '>') {
        throw new Error(`${path} contains a tag delimiter inside an XML attribute`);
      }
    } else if (character === '"' || character === "'") quote = character;
    else if (character === '>') return index;
  }
  throw new Error(`${path} contains an unterminated XML tag`);
}

function parseXmlOpeningTag(source: string, path: string): XmlOpeningTag {
  let cursor = 0;
  const skipWhitespace = () => {
    while (/\s/.test(source[cursor] ?? '')) cursor += 1;
  };
  skipWhitespace();
  const nameStart = cursor;
  while (cursor < source.length && !/[\s/]/.test(source[cursor])) cursor += 1;
  const name = source.slice(nameStart, cursor);
  assertXmlName(name, path);
  const attributes: XmlOpeningTag['attributes'] = [];
  const names = new Set<string>();
  let selfClosing = false;
  while (cursor < source.length) {
    skipWhitespace();
    if (cursor >= source.length) break;
    if (source[cursor] === '/') {
      cursor += 1;
      skipWhitespace();
      if (cursor !== source.length) throw new Error(`${path} contains characters after an XML self-closing marker`);
      selfClosing = true;
      break;
    }
    const attributeStart = cursor;
    while (cursor < source.length && !/[\s=]/.test(source[cursor])) cursor += 1;
    const attributeName = source.slice(attributeStart, cursor);
    assertXmlName(attributeName, path);
    if (names.has(attributeName)) throw new Error(`${path} contains duplicate XML attribute ${attributeName}`);
    names.add(attributeName);
    skipWhitespace();
    if (source[cursor] !== '=') throw new Error(`${path} XML attribute ${attributeName} has no value`);
    cursor += 1;
    skipWhitespace();
    const quote = source[cursor];
    if (quote !== '"' && quote !== "'") throw new Error(`${path} XML attribute ${attributeName} is not quoted`);
    cursor += 1;
    const valueStart = cursor;
    const valueEnd = source.indexOf(quote, cursor);
    if (valueEnd < 0) throw new Error(`${path} XML attribute ${attributeName} is unterminated`);
    const value = source.slice(valueStart, valueEnd);
    validateXmlEntities(value, path);
    attributes.push({ name: attributeName, value: decodeXml(value) });
    cursor = valueEnd + 1;
  }
  return { name, selfClosing, attributes };
}

function validateXmlText(value: string, insideRoot: boolean, path: string): void {
  if (!insideRoot && value.trim()) throw new Error(`${path} contains text outside its XML root element`);
  if (value.includes(']]>')) throw new Error(`${path} contains an invalid XML CDATA terminator`);
  validateXmlEntities(value, path);
}

function validateXmlEntities(value: string, path: string): void {
  let cursor = value.indexOf('&');
  while (cursor >= 0) {
    const match = /^&(?:amp|lt|gt|quot|apos|#(\d+)|#x([0-9a-f]+));/i.exec(value.slice(cursor));
    if (!match) throw new Error(`${path} contains an invalid or undeclared XML entity`);
    if (match[1] || match[2]) {
      const codePoint = match[1] ? Number(match[1]) : Number.parseInt(match[2], 16);
      if (!isXmlCodePoint(codePoint)) throw new Error(`${path} contains an invalid numeric XML entity`);
    }
    cursor = value.indexOf('&', cursor + match[0].length);
  }
}

function isXmlCodePoint(value: number): boolean {
  return (
    value === 0x9 ||
    value === 0xa ||
    value === 0xd ||
    (value >= 0x20 && value <= 0xd7ff) ||
    (value >= 0xe000 && value <= 0xfffd) ||
    (value >= 0x1_0000 && value <= 0x10_ffff)
  );
}

function assertXmlName(name: string, path: string): void {
  if (!/^[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?$/.test(name)) {
    throw new Error(`${path} contains invalid XML name ${JSON.stringify(name)}`);
  }
}

function assertBoundXmlName(
  name: string,
  namespaces: ReadonlyMap<string, string>,
  path: string,
  attribute = false,
): void {
  const colon = name.indexOf(':');
  if (colon < 0) return;
  const prefix = name.slice(0, colon);
  if (!namespaces.has(prefix)) {
    throw new Error(`${path} ${attribute ? 'attribute' : 'element'} ${name} uses an undeclared namespace prefix`);
  }
}

function parseAttributes(source: string): Record<string, string> {
  const attributes = Object.create(null) as Record<string, string>;
  for (const match of source.matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    if (Object.hasOwn(attributes, match[1])) throw new Error(`Duplicate XML attribute ${match[1]}`);
    attributes[match[1]] = decodeXml(match[2] ?? match[3] ?? '');
  }
  return attributes;
}

function parseNamespaces(source: string): Map<string, string> {
  const namespaces = new Map<string, string>([['xml', 'http://www.w3.org/XML/1998/namespace']]);
  for (const [name, value] of Object.entries(parseAttributes(source))) {
    if (name === 'xmlns') namespaces.set('', value);
    else if (name.startsWith('xmlns:')) namespaces.set(name.slice(6), value);
  }
  return namespaces;
}

function parseExtensionAttributes(
  source: string,
  namespaces: ReadonlyMap<string, string>,
  knownUnqualified: string[],
): ExtensionAttribute[] {
  const known = new Set(knownUnqualified);
  const output: ExtensionAttribute[] = [];
  for (const [qualifiedName, value] of Object.entries(parseAttributes(source))) {
    if (qualifiedName === 'xmlns' || qualifiedName.startsWith('xmlns:')) continue;
    const colon = qualifiedName.indexOf(':');
    if (colon < 0) {
      if (!known.has(qualifiedName)) output.push({ namespace: '', name: qualifiedName, value });
      continue;
    }
    const prefix = qualifiedName.slice(0, colon);
    const name = qualifiedName.slice(colon + 1);
    const namespace = namespaces.get(prefix);
    if (!namespace) throw new Error(`3MF attribute ${qualifiedName} uses an undeclared namespace prefix`);
    if (namespace === 'http://www.w3.org/XML/1998/namespace') continue;
    output.push({ namespace, name, value });
  }
  return output;
}

function encodeExtensionAttributes(attributes: ExtensionAttribute[]): JsonValue[] {
  return attributes.map((attribute) => ({
    namespace: attribute.namespace,
    name: attribute.name,
    value: attribute.value,
  }));
}

function roleFromSubtype(value: string | undefined): VolumeRole {
  switch (value) {
    case 'modifier':
    case 'modifier_part':
      return 'parameter-modifier';
    case 'negative_volume':
    case 'negative_part':
      return 'negative-volume';
    case 'support_enforcer':
      return 'support-enforcer';
    case 'support_blocker':
      return 'support-blocker';
    default:
      return 'model';
  }
}

function parseScalar(value: string): JsonValue {
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value)) {
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  return value;
}

function assignConfigValue(config: ConfigMap, key: string, value: JsonValue, path: string): void {
  if (key === '__proto__' || key === 'prototype' || key === 'constructor') {
    throw new Error(`${path} contains unsafe configuration key ${key}`);
  }
  config[key] = value;
}

function assertSafeJsonTree(root: unknown, label: string): void {
  const stack: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 0 }];
  let nodes = 0;
  while (stack.length > 0) {
    const { value, depth } = stack.pop()!;
    nodes += 1;
    if (nodes > 1_000_000) throw new Error(`${label} exceeds the JSON node limit`);
    if (depth > 256) throw new Error(`${label} exceeds the JSON nesting limit`);
    if (Array.isArray(value)) {
      for (const child of value) stack.push({ value: child, depth: depth + 1 });
      continue;
    }
    if (!isRecord(value)) continue;
    for (const [key, child] of Object.entries(value)) {
      if (key === '__proto__' || key === 'prototype' || key === 'constructor') {
        throw new Error(`${label} contains unsafe object key ${key}`);
      }
      stack.push({ value: child, depth: depth + 1 });
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function decodeText(bytes: Uint8Array, path: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`${path} is not valid UTF-8`);
  }
}

function decodeXml(value: string): string {
  return value.replace(
    /&(?:#(\d+)|#x([0-9a-f]+)|amp|lt|gt|quot|apos);/gi,
    (entity, decimal: string | undefined, hex: string | undefined) => {
      if (decimal) return String.fromCodePoint(Number(decimal));
      if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));
      switch (entity.toLowerCase()) {
        case '&amp;':
          return '&';
        case '&lt;':
          return '<';
        case '&gt;':
          return '>';
        case '&quot;':
          return '"';
        case '&apos;':
          return "'";
        default:
          return entity;
      }
    },
  );
}

/**
 * Per-tool values of a project-level filament vector. BBS stores these as JSON
 * arrays or delimited strings; a scalar applies to every tool.
 */
function perToolConfigValues(config: ConfigMap, key: string): string[] {
  const value = config[key];
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) {
    return value.map((entry) => (typeof entry === 'string' ? entry.trim() : String(entry ?? '')));
  }
  if (typeof value === 'string') {
    const parts = value.includes(';') ? value.split(';') : value.includes(',') ? value.split(',') : [value];
    return parts.map((entry) => entry.trim());
  }
  return [String(value)];
}
