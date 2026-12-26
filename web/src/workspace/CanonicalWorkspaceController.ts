import { AsyncTransformGesture, type TransformGestureHost } from './AsyncTransformGesture';
import { diagnosticsProjectSummaryOf } from '../diagnostics/projectSummary';
import {
  filamentAssignmentChanges,
  filamentAssignmentResolution,
  type CanonicalFilamentAssignableEntityRef,
  type CanonicalFilamentAssignmentScope,
  type CanonicalFilamentOption,
} from './FilamentAssignment';
import {
  planVirtualFilamentMutation,
  virtualFilamentLibraryCanonical,
  type CanonicalVirtualFilamentLibrarySnapshot,
  type VirtualFilamentMutation,
  type VirtualFilamentMutationOutcome,
} from './VirtualFilamentMutation';
import { nextSlicingState, withReconciledAutoPairs, type SlicingAutoPairPolicy } from './CatalogSlicingConfiguration';
import {
  LocalProjectSessionTransport,
  ProjectReceiptUnavailableError,
  type TransportAcknowledgement,
} from '../project/LocalProjectSessionTransport';
import {
  DEFAULT_BROWSER_SESSION_LIMITS,
  ProjectSessionBridge,
  randomGenerationWord,
  type ProjectCoreStatus,
} from '../project/ProjectCoreAuthority';
import {
  ProjectSessionSupervisor,
  type SessionCheckpoint,
  type SessionOpenLimits,
  type SessionWorkerPort,
} from '../project/ProjectSessionWorker';
import {
  PROJECT_INTENT_VERSION,
  decodeProjectModelColorUsageReply,
  encodeProjectModelColorUsageRequest,
  type ProjectCommandWire,
  type ProjectLayerEventTypeWire,
} from '../../../contracts/generated/project-intents';
import { createIntentTextEncoder } from '../project/PreparedProjectCommands';
import { weldTriangleMesh } from '../project/meshWeld';
import {
  captureAddEmbossTextCommand,
  captureAddObjectWithAssetCommand,
  captureAddSvgPartCommand,
  captureAddVolumeCommand,
  captureImportAuxiliaryCommand,
  captureEditEmbossTextCommand,
  captureEditSvgPartCommand,
  captureInstanceCommand,
  captureMeshBooleanCommand,
  captureReplaceProjectCommand,
  captureImportProjectCommand,
  captureReplaceVolumeMeshCommand,
  captureClipboardPasteCommand,
  captureSmallIntent,
  facetRefinementStagedWork,
  singleStagedWork,
  transactionStagedWork,
  type CapturedProjectCommand,
} from '../project/StagedProjectCommands';
import {
  PLANNER_UNAVAILABLE_SUPPORT_REPORT,
  decodeSupportInterfaceReply,
  encodeSupportInterfaceEvaluateRequest,
  encodeSupportInterfacePlanApplyRequest,
  encodeSupportInterfacePlanClearRequest,
  type SupportInterfaceEvaluateParams,
  type SupportInterfacePlanApplyParams,
  type SupportInterfacePlanClearParams,
  type SupportInterfacePlanReply,
  type SupportInterfacePlanReport,
} from '../project/supports/supportInterface';
import {
  decodeShortPrimeTowerReply,
  encodeShortPrimeTowerEvaluateRequest,
  encodeShortPrimeTowerPlanDisableRequest,
  encodeShortPrimeTowerPlanEnableRequest,
  typescriptFallbackEvaluation,
  type ShortPrimeTowerEvaluateParams,
  type ShortPrimeTowerEvaluation,
  type ShortPrimeTowerPlanDisableParams,
  type ShortPrimeTowerPlanEnableParams,
  type ShortPrimeTowerReply,
  type ShortTowerEnvelope,
  type ShortTowerWitness,
} from '../project/objects/shortPrimeTower';
import * as THREE from 'three';

import { BbsProjectImportWorkerClient } from '../import/BbsProjectImportWorkerClient';
import {
  InMemoryAssetRepository,
  type AssetPayload,
  type AssetRepositorySnapshot,
  type AssetRepositorySelection,
} from '../project/assets';
import {
  AsyncEditorSession,
  AsyncSessionError,
  type AsyncSessionAcknowledgement,
  type AsyncSessionGuard,
} from '../project/AsyncEditorSession';
import { AddObjectWithAssetCommand, ReplaceProjectCommand, SetPlateWipeTowerCommand } from '../project/commands';
import {
  canonicalStringify,
  cloneJson,
  cloneProjectState,
  compareCanonicalText,
  deepFreeze,
} from '../project/domain/canonical';
import type { CalibrationJobPlan } from '../project/calibration/types';
import { settingScopeAllows } from '../project/domain/settingScopes';
import { matchFlowPatches } from '../project/calibration/resourceObjects';

/**
 * Settings the pinned engine ignores when they sit in a layer range, so a band
 * carrying one has to reach the print another way.
 *
 * Empirical, not derived: every entry is a slice trace. A range-scoped
 * `nozzle_temperature` changes nothing (`EVID-076`), while `outer_wall_speed`
 * (`EVID-078`) and `retraction_length` do change the print and are absent for
 * that reason. Membership cannot be guessed from a setting's scope — all three
 * are non-print options and they do not behave alike.
 */
const RANGE_INERT_KEYS = new Set(['nozzle_temperature']);
import type { EmbossTextConfiguration, EmbossedMesh, GlyphOutlineSource } from '../project/objects/emboss';
import {
  buildStagedAuxiliaryPayload,
  exportAuxiliaryBytes,
  inferAuxiliaryMediaType,
  listAuxiliaries,
  normalizeAuxiliaryPath,
  type AuxiliariesListReply,
  type AuxiliaryStageOptions,
} from '../project/auxiliaries';
import type { EmbossSvgPart } from '../project/domain/model';
import { prepareSvgPart, svgPartName, svgVolumeIdentity, type PreparedSvgPart } from '../project/objects/svgCommands';
import {
  collectEmbossSurfaceTriangles,
  embossVolumeIdentity,
  prepareEmbossedVolume,
} from '../project/objects/embossCommands';
import { drawnPart, type DrawnPart } from '../project/objects/drawnPartExchange';
import type {
  AssetId,
  CustomGcodeId,
  FilamentId,
  IdSource,
  InstanceId,
  LayerRangeId,
  MixedFilamentId,
  ObjectId,
  PhysicalFilamentId,
  PlateId,
  ProjectId,
  VolumeId,
} from '../project/domain/ids';
import { entityId } from '../project/domain/ids';
import {
  createEmptyProject,
  freshProjectState,
  emptyFacetAnnotations,
  identityTransform,
  type ConfigMap,
  type CustomGcodeLayerEvent,
  type LayerEventType,
  type MixedFilament,
  type PhysicalFilament,
  type ProjectObject,
  type ProjectState,
  type ProjectVolume,
  type Transform,
  type VolumeRole,
  type WipeTowerState,
} from '../project/domain/model';
import { findInstance, findLayerRange, findObject, findPlate, findVolume } from '../project/domain/selectors';
import {
  AddLayerEventCommand,
  DeleteLayerEventCommand,
  EditLayerEventCommand,
  plateLayerEvents,
  type LayerEventPatch,
} from '../project/layerEventCommands';
import {
  RemapFilamentsCommand,
  RemapModelColorsCommand,
  RemovePhysicalFilamentCommand,
  SetFilamentAssignmentsCommand,
  SyncPhysicalFilamentsFromPrinterCommand,
  type ModelColorMappingEntry,
  type PrinterFilamentSyncSummary,
  type PrinterFilamentSlotFacts,
} from '../project/filaments/commands';
import {
  computeModelColorUsage,
  computeVolumeFilamentBindings,
  modelColorScopeToWire,
  modelColorUsageFromWire,
  type ModelColorScope,
  type ModelColorUsageSummary,
} from '../project/filaments/colorUsage';
import {
  allocateFullSpectrumAutoPairIdentity,
  ReconcileFullSpectrumAutoPairsCommand,
  reconcileFullSpectrumAutoPairFilaments,
  StaleFullSpectrumAutoPairReconciliationError,
  type FullSpectrumAutoPairGenerationPreferences,
  type FullSpectrumAutoPairReconciliation,
  type FullSpectrumAutoPairReconciliationGuard,
} from '../project/filaments/autoPairReconciliation';
import { fullSpectrumStableNumericId, type FullSpectrumRecipeDraft } from '../project/filaments/fullSpectrumRecipe';
import {
  planRecreateModelColors,
  prepareRecreateModelColors,
  RecreateModelColorsCommand,
  type RecreateModelColorsPlan,
  type RecreateModelColorsOptions,
} from '../project/filaments/recreateModelColors';
import { CommandBus, type CommandHistorySnapshot } from '../project/history/commandBus';
import { PreparedProjectImport, ProjectImportCoordinator } from '../project/import/ProjectImportCoordinator';
import { ModelImportParser, type ModelImportPlacement } from '../project/import/ModelImportParser';
import type { BrimEarPoint, JsonValue, TriangleAssignments, Vec3 } from '../project/domain/model';
import type { FacetRefinementEncoding } from '../project/domain/model';
import {
  captureFacetAnnotationGuard,
  commitFacetAnnotationStroke,
  type FacetAnnotationChannel,
  type FacetSelectionMesh,
  type FacetStrokeCommitResult,
  type FacetStrokeRequest,
  type TriangleRange,
} from '../project/annotations';
import {
  prepareFacetAnnotationStroke,
  type FacetRefinementCommitRequest,
} from '../project/annotations/FacetAnnotationStrokeCommand';
import { GeometryMergeParser } from '../project/import/GeometryMergeParser';
import { AiPaintSession, type AiPaintPort } from '../project/painting/AiPaintSession';
import {
  PaintStrokeService,
  type PaintCommitPort,
  type PaintStrokeIntent,
} from '../project/painting/PaintStrokeService';
import { projectPaintPalette, type PaintPalette, type PaintPaletteOptions } from '../project/painting/paintPalette';
import {
  ImportCancellationController,
  type ProjectImportParserPort,
  type ProjectImportSource,
  type ImportCommitConfirmation,
  type ImportCommitResult,
} from '../project/import/types';
import { decodeIndexedMeshAsset, encodeIndexedMeshAsset } from '../project/meshCodec';
import type { MeshTopologyReplacementGuard } from '../project/objects/topologyCommands';
import type { MeshBooleanGuard, MeshBooleanOp } from '../project/objects/meshBooleanCommands';
import {
  AddBrimEarCommand,
  AddBrimEarsCommand,
  ClearBrimEarsCommand,
  RemoveBrimEarCommand,
} from '../project/objects/brimEarCommands';
import {
  DEFAULT_SIMPLIFY_CONFIGURATION,
  type SimplifyConfiguration,
  type SimplifyOptions,
} from '../project/objects/simplify';
import { objectAssetIds } from '../project/objects/commands';
import { computeCanonicalInstanceBounds, type CanonicalBounds3 } from '../project/objects/bounds';
import {
  exportCanonicalInstancesAsBinaryStl,
  exportCanonicalStlArchive,
  exportCanonicalStlFile,
  exportCanonicalVolumeAsBinaryStl,
  selectedActivePlateInstanceIds,
  stlExportInstanceIds,
} from '../project/objects/stlExport';
import { DEFAULT_ZIP_LIMITS } from '../project/serialization/deterministicZip';
import { type InstanceTransformChange } from '../project/objects/transformCommands';
import { cloneAndValidateTransform } from '../project/objects/transformValidation';
import {
  autoOrientInstances,
  centerInstancesOnPlate,
  dropInstancesToBed,
  layInstanceOnFace,
  scaleInstancesToFitPrintVolume,
  mirrorInstances,
  resetInstanceRotations,
  resetInstanceScales,
  resetInstanceTransforms as resetBothInstanceTransforms,
  type MirrorAxis,
  type PrintVolumeMm,
} from '../project/objects/transformOperations';
import {
  arrangementTransformChanges,
  planBedFill,
  planPlateArrangement,
  type ArrangeConstraints,
  type ArrangeResult,
} from '../project/objects/arrange';
import {
  planWipeTowerPlacement,
  type AabbXY,
  type WipeTowerPick,
  type WipeTowerPlanOptions,
} from '../project/objects/wipeTowerPlacement';
import { planWipeTowerGhost, type WipeTowerGhost } from '../project/objects/wipeTowerGhost';
import {
  AddLayerRangeCommand,
  DeleteLayerRangeCommand,
  EditLayerRangeBoundsCommand,
  MergeLayerRangesCommand,
  SplitLayerRangeCommand,
} from '../project/objects/layerRangeCommands';
import { layerRangeEditorProjection } from '../project/objects/layerRangeEditor';
import { AdaptiveLayerHeightProfileCommand } from '../project/objects/layerHeightCommands';
import { projectObjectsTree } from '../project/objects/projection';
import { ConvertVolumeRoleCommand, type VolumeRoleConversionDecision } from '../project/objects/semanticVolumeCommands';
import { volumeRoleEditorProjection } from '../project/objects/volumeRoleEditor';
import { MagnetOp, MagnetShape, type MagnetSpec } from '../features/MagnetOp';
import type { PreparedVolumeSplitPart } from '../project/objects/splitCommands';
import { prepareVolumeSplit, type PreparedVolumeSplit } from '../project/objects/volumeSplitExchange';
import { assertSplitToObjectsSource, splitSourceOf } from './SplitSource';
import { prepareVolumeSimplify } from '../project/objects/simplifyExchange';
import {
  BrimEarRefusal,
  objectBrimEarView,
  objectModelMesh,
  type ObjectBrimEarView,
  type ObjectModelMesh,
} from '../project/objects/brimEarExchange';
import {
  captureObjectVolumeSeparationGuard,
  SeparateObjectVolumesCommand,
  type SeparatedObjectIdentity,
} from '../project/objects/splitToObjectsCommands';
import type { ObjectTreeEntityRef, ObjectTreeProjection, ObjectTreeSelectionSnapshot } from '../project/objects/types';
import type {
  CancellationToken,
  ProjectProjectionHealthSnapshot,
  ProjectSerializerPort,
  ProjectSerializationOptions,
  ProjectExportGuard,
  ProjectRecoveryProof,
  SerializedProjectSnapshot,
  SerializedProject,
} from '../project/ports';
import { Bbs3mfProjectSerializer } from '../project/serialization/Bbs3mfProjectSerializer';
import { SelectionStore, type SelectionRef, type SelectionSnapshot } from '../project/selection';
import { ProjectStore } from '../project/store';
import { mixedFilamentWire } from '../project/intentWire';
import type { ProjectCommand } from '../project/history/command';
import {
  applyProjectSettingsOverrides,
  projectSettingsOverrideSnapshot,
  SetProjectSettingsOverridesCommand,
  StaleProjectSettingsOverrideError,
  type ProjectSettingsOverrideGuard,
  type ProjectSettingsOverrideSnapshot,
  type ProjectSettingsOverrideUpdate,
} from '../project/settingsOverrides';
import {
  SetScopedOverridesCommand,
  StaleScopedOverrideError,
  projectScopeUpdate,
  scopedOverrideSnapshot,
  scopedOverrideTargets,
  type ScopedOverrideGuard,
  type ScopedOverrideSnapshot,
  type ScopedOverrideTarget,
  type ScopedOverrideTargetOption,
} from '../project/scopedOverrides';
import { EditorSession, UnhealthyProjectProjectionError } from '../project/session';
import { canonicalUiFacts, type CanonicalUiFacts } from '../actions/canonicalUiFacts';
import { StoreProjectSliceSource } from '../project/slicing/source';
import type { CanonicalProjectSliceGuard, CanonicalProjectSliceSourcePort } from '../project/slicing/types';
import {
  ThreeProjectSurface,
  type ThreePrinterSpaceMapping,
  type ThreeProjectProjectionStatus,
} from '../project/surfaces/ThreeProjectSurface';
import { visitFacetRefinementAssignedValues } from '../project/domain/facetRefinement';
import { hasScopedWaveOverrides, projectUsesWaveOverhangs } from '../settings/waveOverhangsProject';

const STAGING_ASSET_ID = entityId<'asset'>('import:orcaxr:canonical-workspace-staging');

// Explicit logical limits for the transitional browser host. These bound
// retained command input, not heap residency or synchronous preparation latency.
const INSTANCE_INPUT_LIMITS = Object.freeze({ maxUnits: 16 * 1024 * 1024, maxNodes: 1024 * 1024, maxDepth: 128 });
/** A whole next project state, as a profile change commits it. */
const STATE_INPUT_LIMITS = Object.freeze({ maxUnits: 64 * 1024 * 1024, maxNodes: 16 * 1024 * 1024, maxDepth: 128 });
/** A whole imported project and its asset set, bounded by the archive limits
 * the importer already enforced. */
const IMPORT_INPUT_LIMITS = Object.freeze({
  maxUnits: 256 * 1024 * 1024,
  maxNodes: 64 * 1024 * 1024,
  maxDepth: 128,
  maxAssets: DEFAULT_ZIP_LIMITS.maxEntries,
  maxAssetBytes: DEFAULT_ZIP_LIMITS.maxTotalUncompressedBytes,
});
const INSTANCE_STAGING_LIMITS = Object.freeze({
  maxResources: 4,
  maxCommands: 4096,
  // An import commits a whole project as one staged command.
  maxUnits: IMPORT_INPUT_LIMITS.maxUnits,
  // New mesh bytes a staged edit carries (helper volumes, split parts, an
  // import's asset set) belong to the staged resource until it commits.
  maxAssetBytes: IMPORT_INPUT_LIMITS.maxAssetBytes,
});
const CLIPBOARD_ASSET_LIMITS = Object.freeze({ maxAssets: 4096, maxBytes: 512 * 1024 * 1024 });
/** Staged edits that carry new mesh bytes: helper volumes and split parts. */
const MESH_INPUT_LIMITS = Object.freeze({
  ...INSTANCE_INPUT_LIMITS,
  maxAssets: CLIPBOARD_ASSET_LIMITS.maxAssets,
  maxAssetBytes: CLIPBOARD_ASSET_LIMITS.maxBytes,
});
const MAX_UI_NAME_LENGTH = 160;
const MAX_PLATE_NAME_LENGTH = 120;
const MAX_FILENAME_LENGTH = 255;
const MAX_GESTURE_ID_LENGTH = 96;

/**
 * Residual browser limitation: connected-component discovery is synchronous.
 * Keep the live seam conservatively bounded until it moves behind a worker.
 */
export const CANONICAL_SPLIT_TO_OBJECTS_SYNC_TRIANGLE_CAP = 50_000;

export type CanonicalWorkspaceClock = () => Date | string;

export interface CanonicalWorkspaceControllerOptions {
  readonly idSource: IdSource;
  readonly clock: CanonicalWorkspaceClock;
  readonly parent: THREE.Object3D;
  readonly mapping: ThreePrinterSpaceMapping;
  readonly projectName?: string;
  readonly firstPlateName?: string;
  readonly toolCount?: number;
  /** Authoritative engine/project config; never inferred from the render mapping. */
  readonly initialProjectConfig?: ConfigMap;
  /** Browser worker by default; injectable for deterministic/headless tests. */
  readonly projectImportParser?: ProjectImportParserPort;
  /** The browser injects an owned worker writer; headless hosts may supply their own codec. */
  readonly projectSerializer?: ProjectSerializerPort;
  /**
   * Explicit persisted opt-in corresponding to pinned
   * `auto_generate_gradients`; absent is fail-closed/off.
   */
  readonly fullSpectrumAutoPairPreferences?: FullSpectrumAutoPairGenerationPreferences;
  /**
   * Test/embedding seam that may only lower the production synchronous cap.
   * Raising the cap requires replacing the preparation path with a worker.
   */
  readonly splitToObjectsSynchronousTriangleLimit?: number;
  readonly history?: {
    readonly maxEntries?: number;
    readonly maxEstimatedBytes?: number;
  };
}

export interface CanonicalPlateSummary {
  readonly id: PlateId;
  readonly name: string;
  readonly order: number;
  readonly active: boolean;
  readonly printable: boolean;
  readonly objectCount: number;
  readonly instanceCount: number;
  readonly modelVolumeCount: number;
  readonly wipeTower?: WipeTowerState;
}

export interface CanonicalWorkspaceSummary {
  readonly projectId: ProjectId;
  readonly projectName: string;
  readonly revision: number;
  readonly projectHash: string;
  readonly activePlateId: PlateId;
  readonly selectedInstanceIds: readonly InstanceId[];
  readonly primaryInstanceId?: InstanceId;
  readonly plates: readonly CanonicalPlateSummary[];
  readonly objectCount: number;
  readonly instanceCount: number;
  readonly modelVolumeCount: number;
  readonly assetCount: number;
  readonly history: CommandHistorySnapshot;
  readonly dirty: boolean;
  readonly projectionHealth: ProjectProjectionHealthSnapshot;
  readonly sceneProjection: CanonicalSceneProjectionSummary;
}

export type CanonicalSceneProjectionSummary =
  | { readonly state: 'idle' | 'disposed' }
  | { readonly state: 'ready'; readonly sourceRevision: number; readonly sourceHash: string }
  | {
      readonly state: 'failed';
      readonly code: string;
      readonly sourceRevision: number;
      readonly sourceHash: string;
      readonly message: string;
    };

export type CanonicalWorkspaceChangeSource = 'initial' | 'project' | 'selection' | 'history' | 'projection-health';

export interface CanonicalWorkspaceChange {
  readonly current: CanonicalWorkspaceSummary;
  readonly previous?: CanonicalWorkspaceSummary;
  readonly sources: readonly CanonicalWorkspaceChangeSource[];
}

export type CanonicalWorkspaceSubscriber = (change: CanonicalWorkspaceChange) => void;

export interface CanonicalInstanceSummary {
  readonly plateId: PlateId;
  readonly objectId: ObjectId;
  readonly instanceId: InstanceId;
  readonly name: string;
  readonly printable: boolean;
  readonly transform: Transform;
}

export interface CanonicalDropToBedResult {
  readonly instances: readonly {
    readonly instanceId: InstanceId;
    readonly minZBeforeMm: number;
    readonly deltaZMm: number;
  }[];
}

export interface CanonicalStlExport {
  readonly bytes: Uint8Array;
  readonly mediaType: 'model/stl' | 'application/zip';
  readonly suggestedFilename: string;
  readonly sourceRevision: number;
  readonly sourceHash: string;
  readonly triangleCount: number;
  readonly instanceCount: number;
}

export type CanonicalInstanceDeletionSummary =
  | {
      readonly scope: 'instance';
      readonly instanceId: InstanceId;
      readonly objectId: ObjectId;
      readonly count?: number;
    }
  | {
      readonly scope: 'object';
      readonly instanceId: InstanceId;
      readonly objectId: ObjectId;
      readonly count?: number;
    };

export interface CanonicalInstanceDuplicationSummary extends CanonicalInstanceSummary {
  readonly sourceInstanceId: InstanceId;
}

export interface CanonicalObjectDuplicationSummary {
  readonly sourceObjectId: ObjectId;
  readonly plateId: PlateId;
  readonly objectId: ObjectId;
  readonly name: string;
  readonly volumeIds: readonly VolumeId[];
  readonly instanceIds: readonly InstanceId[];
  readonly layerRangeIds: readonly LayerRangeId[];
  readonly primaryInstanceId?: InstanceId;
}

export interface CanonicalSplitToObjectsGuard {
  readonly expectedRevision: number;
  readonly sourceHash: string;
  readonly selectionFingerprint: string;
  readonly plateId: PlateId;
  readonly objectId: ObjectId;
  readonly primaryInstanceId: InstanceId;
}

/** Immutable, exact scope a composition root must show before destructive promotion. */
export interface CanonicalSplitToObjectsConfirmation {
  readonly guard: CanonicalSplitToObjectsGuard;
  readonly objectName: string;
  readonly strategy: 'existing-volumes' | 'connected-components';
  readonly volumeCount: number;
  readonly triangleCount: number;
  readonly affectedInstanceIds: readonly InstanceId[];
}

export interface CanonicalSplitToObjectsResult {
  readonly sourceObjectId: ObjectId;
  readonly strategy: CanonicalSplitToObjectsConfirmation['strategy'];
  readonly objectIds: readonly ObjectId[];
  readonly instanceIds: readonly InstanceId[];
  readonly volumeIds: readonly VolumeId[];
  readonly assetIds: readonly AssetId[];
}

/** A multi-instance request retains each acknowledged undo entry on interruption. */
export class CanonicalPartialPrintabilityError extends Error {
  constructor(
    readonly completedCount: number,
    cause: unknown,
  ) {
    const reason = cause instanceof Error ? cause.message : 'The remaining edits could not complete.';
    super(`Printability changed on ${completedCount} model(s) before interruption. ${reason}`, { cause });
    this.name = 'CanonicalPartialPrintabilityError';
  }
}

export class StaleCanonicalSplitToObjectsError extends Error {
  constructor() {
    super('Split to Objects confirmation is stale; reselect the model and review the affected instances again');
    this.name = 'StaleCanonicalSplitToObjectsError';
  }
}

export { CanonicalSplitToObjectsTriangleLimitError } from './SplitSource';

export type CanonicalObjectEntityRef = ObjectTreeEntityRef;

export interface CanonicalObjectsTreeSelection extends ObjectTreeSelectionSnapshot {
  readonly refs: readonly ObjectTreeEntityRef[];
  readonly primary?: ObjectTreeEntityRef;
}

/** Caller-owned, revision-bound projection of the canonical Objects hierarchy. */
export interface CanonicalObjectsTreeSnapshot {
  readonly sourceRevision: number;
  readonly sourceHash: string;
  readonly projection: ObjectTreeProjection;
  readonly selection: CanonicalObjectsTreeSelection;
}

export type {
  CanonicalFilamentAssignableEntityRef,
  CanonicalFilamentAssignmentScope,
  CanonicalFilamentOption,
} from './FilamentAssignment';

export interface CanonicalFilamentAssignmentSnapshot {
  readonly sourceRevision: number;
  readonly sourceHash: string;
  readonly scopes: readonly CanonicalFilamentAssignmentScope[];
  readonly unsupportedSelection: readonly ObjectTreeEntityRef[];
  readonly options: readonly CanonicalFilamentOption[];
}

export interface CanonicalFilamentAssignmentGuard {
  readonly sourceRevision: number;
  readonly sourceHash: string;
}

export type { CanonicalVirtualFilamentLibrarySnapshot } from './VirtualFilamentMutation';

export interface CanonicalVirtualFilamentMutationGuard {
  readonly expectedRevision: number;
  readonly sourceHash: string;
}

export type CanonicalAutoPairReconciliationGuard = FullSpectrumAutoPairReconciliationGuard;

export interface CanonicalAutoPairReconciliationConfirmation {
  /** Must exactly match the current library; confirmations are never transferable across counts. */
  readonly confirmedPhysicalCount: number;
}

interface CanonicalAutoPairReconciliationResultBase {
  readonly changed: boolean;
  readonly sourceRevision: number;
  readonly sourceHash: string;
  readonly physicalCount: number;
  readonly projectedPairCount: number;
  readonly createdRowIds: readonly MixedFilamentId[];
  readonly droppedRowIds: readonly MixedFilamentId[];
}

export type CanonicalAutoPairReconciliationResult =
  | (CanonicalAutoPairReconciliationResultBase & { readonly status: 'disabled'; readonly changed: false })
  | (CanonicalAutoPairReconciliationResultBase & {
      readonly status: 'confirmation-required';
      readonly changed: false;
    })
  | (CanonicalAutoPairReconciliationResultBase & { readonly status: 'unchanged'; readonly changed: false })
  | (CanonicalAutoPairReconciliationResultBase & { readonly status: 'reconciled'; readonly changed: true });

export interface CanonicalAutoPairPolicySnapshot {
  readonly enabled: boolean;
  readonly physicalCount: number;
  readonly projectedPairCount: number;
  readonly confirmationRequired: boolean;
}

export class FullSpectrumAutoPairConfirmationMismatchError extends Error {
  override readonly name = 'FullSpectrumAutoPairConfirmationMismatchError';

  constructor(
    readonly confirmedPhysicalCount: number,
    readonly currentPhysicalCount: number,
  ) {
    super(
      `Automatic pair confirmation targets ${confirmedPhysicalCount} physical filaments, but the current library has ${currentPhysicalCount}`,
    );
  }
}

export type CanonicalVirtualFilamentMutationRequest = CanonicalVirtualFilamentMutationGuard & VirtualFilamentMutation;

export interface CanonicalLayerEventRow {
  readonly id: CustomGcodeId;
  readonly event: CustomGcodeLayerEvent;
  /** Body the engine emits; only a custom event has one. */
  readonly code: string;
}

export interface CanonicalLayerEventSnapshot {
  readonly sourceRevision: number;
  readonly sourceHash: string;
  readonly plateId: PlateId;
  /** Events on the active plate, in print order. */
  readonly events: readonly CanonicalLayerEventRow[];
}

export type CanonicalLayerEventMutationRequest = Readonly<{
  expectedRevision: number;
  sourceHash: string;
}> &
  (
    | {
        readonly operation: 'add';
        readonly type: LayerEventType;
        readonly topZMm: number;
        readonly toolIndex?: number;
        readonly filamentId?: FilamentId;
        readonly color?: string;
        readonly message?: string;
        readonly code?: string;
      }
    | { readonly operation: 'edit'; readonly id: CustomGcodeId; readonly patch: LayerEventPatch }
    | { readonly operation: 'delete'; readonly id: CustomGcodeId }
  );

export class StaleCanonicalLayerEventMutationError extends Error {
  override readonly name = 'StaleCanonicalLayerEventMutationError';

  constructor() {
    super('Layer-event operation was prepared for a stale canonical project revision');
  }
}

export class StaleCanonicalVirtualFilamentMutationError extends Error {
  constructor() {
    super('Virtual filament operation was prepared for a stale canonical project revision');
    this.name = 'StaleCanonicalVirtualFilamentMutationError';
  }
}

export { StaleFullSpectrumAutoPairReconciliationError };

export class StaleCanonicalFilamentAssignmentError extends Error {
  constructor() {
    super('Filament assignment was prepared for a stale canonical project revision');
    this.name = 'StaleCanonicalFilamentAssignmentError';
  }
}

export class StaleCanonicalPlateMutationError extends Error {
  constructor() {
    super('Plate operation was prepared for a stale canonical project revision');
    this.name = 'StaleCanonicalPlateMutationError';
  }
}

export class StaleCanonicalSemanticObjectMutationError extends Error {
  constructor() {
    super('Semantic object edit was prepared for a stale canonical project revision');
    this.name = 'StaleCanonicalSemanticObjectMutationError';
  }
}

export interface CanonicalSemanticObjectMutationGuard {
  readonly expectedRevision: number;
  readonly sourceHash: string;
  readonly objectId: ObjectId;
}

export interface CanonicalSemanticVolumeRoleRequest extends CanonicalSemanticObjectMutationGuard {
  readonly volumeId: VolumeId;
  readonly nextRole: VolumeRole;
}

export type CanonicalSemanticLayerRangeRequest = CanonicalSemanticObjectMutationGuard &
  (
    | {
        readonly operation: 'add';
        readonly layerRangeId: LayerRangeId;
        readonly minZMm: number;
        readonly maxZMm: number;
      }
    | {
        readonly operation: 'edit';
        readonly layerRangeId: LayerRangeId;
        readonly minZMm: number;
        readonly maxZMm: number;
      }
    | {
        readonly operation: 'split';
        readonly layerRangeId: LayerRangeId;
        readonly splitZMm: number;
        readonly upperRangeId: LayerRangeId;
      }
    | {
        readonly operation: 'merge';
        readonly firstRangeId: LayerRangeId;
        readonly secondRangeId: LayerRangeId;
      }
    | { readonly operation: 'delete'; readonly layerRangeId: LayerRangeId }
  );

export interface CanonicalSemanticObjectEditorSnapshot {
  readonly sourceRevision: number;
  readonly sourceHash: string;
  readonly objectId: ObjectId;
  readonly objectName: string;
  readonly selectedVolume?: {
    readonly id: VolumeId;
    readonly name: string;
    readonly role: VolumeRole;
    readonly roleDecisions: readonly {
      readonly role: VolumeRole;
      readonly decision: VolumeRoleConversionDecision;
    }[];
  };
  readonly layerRanges: readonly {
    readonly id: LayerRangeId;
    readonly minZMm: number;
    readonly maxZMm: number;
  }[];
  readonly selectedLayerRange?: {
    readonly id: LayerRangeId;
    readonly mergePrevious:
      | { readonly allowed: true; readonly otherRangeId: LayerRangeId }
      | { readonly allowed: false; readonly reason: string; readonly otherRangeId?: LayerRangeId };
    readonly mergeNext:
      | { readonly allowed: true; readonly otherRangeId: LayerRangeId }
      | { readonly allowed: false; readonly reason: string; readonly otherRangeId?: LayerRangeId };
  };
}

type Immutable<T> = T extends string | number | boolean | null | undefined
  ? T
  : T extends readonly (infer Item)[]
    ? readonly Immutable<Item>[]
    : T extends object
      ? { readonly [Key in keyof T]: Immutable<T[Key]> }
      : T;

/** Caller-owned profile/config material; cloned before validation and commit. */
export type CanonicalSlicingConfiguration = Immutable<{
  printer: ProjectState['printer'];
  /** Inherited/base profile config before canonical project setting overrides. */
  config: ConfigMap;
  /** Omit to preserve canonical overrides; include a complete map to replace them. */
  settingsOverrides?: ConfigMap;
  filaments: {
    physical: PhysicalFilament[];
    mixed: MixedFilament[];
  };
}>;

export interface ImportBufferGeometryOptions {
  readonly plateId?: PlateId;
  readonly name?: string;
  readonly sourceFilename?: string;
  readonly transform?: Transform;
}

export interface ImportedCanonicalModel {
  readonly plateId: PlateId;
  readonly objectId: ObjectId;
  readonly volumeId: VolumeId;
  readonly instanceId: InstanceId;
  readonly assetId: AssetId;
  readonly reusedAsset: boolean;
}

/**
 * Store-first composition seam for the legacy workspace migration. Three.js is
 * a one-way projection: callers may pass stable IDs back into this controller,
 * but scene transforms are never read as canonical mutations.
 */
/**
 * A decimation that has been computed but not installed (P5.3.5).
 *
 * Carries the guard read when it was computed, so a volume that changed while
 * an operator was looking at the preview is refused rather than overwritten.
 */
export interface PreparedSimplify {
  readonly volumeId: VolumeId;
  readonly guard: MeshTopologyReplacementGuard;
  readonly positions: readonly number[];
  readonly indices: readonly number[];
  readonly beforeTriangles: number;
  readonly afterTriangles: number;
  readonly maxError: number;
  /** True when the run stopped because the next edge exceeded `maxError`. */
  readonly stoppedOnError: boolean;
  readonly sourceFilename?: string;
}

export class CanonicalWorkspaceController {
  readonly surface: ThreeProjectSurface;

  private readonly assets: InMemoryAssetRepository;
  private readonly session: EditorSession;
  private readonly asyncSession: AsyncEditorSession;
  private readonly sessionTransport: ProjectSessionBridge;
  private readonly subscribers = new Set<CanonicalWorkspaceSubscriber>();
  private readonly sourceUnsubscribers: Array<() => void> = [];
  private readonly importCoordinator: ProjectImportCoordinator;
  private readonly importCancellations = new Set<ImportCancellationController>();
  private autoPairGenerationEnabled: boolean;
  private readonly confirmedAutoPairPhysicalCounts = new Set<number>();
  private readonly pendingChangeSources = new Set<Exclude<CanonicalWorkspaceChangeSource, 'initial'>>();
  private readonly splitToObjectsSynchronousTriangleLimit: number;
  private lastPublishedSummary: CanonicalWorkspaceSummary;
  private notificationScheduled = false;
  private transformSequence = 0;
  private transformSelectionLifetime = new AbortController();
  private clipboard?: { readonly object: ProjectObject; readonly assets: AssetRepositorySelection };
  private disposed = false;

  static createEmpty(options: CanonicalWorkspaceControllerOptions): CanonicalWorkspaceController {
    return new CanonicalWorkspaceController(options);
  }

  constructor(private readonly options: CanonicalWorkspaceControllerOptions) {
    const splitTriangleLimit =
      options.splitToObjectsSynchronousTriangleLimit ?? CANONICAL_SPLIT_TO_OBJECTS_SYNC_TRIANGLE_CAP;
    if (
      !Number.isSafeInteger(splitTriangleLimit) ||
      splitTriangleLimit < 1 ||
      splitTriangleLimit > CANONICAL_SPLIT_TO_OBJECTS_SYNC_TRIANGLE_CAP
    ) {
      throw new Error(
        `Split-to-objects synchronous triangle limit must be an integer from 1 to ${CANONICAL_SPLIT_TO_OBJECTS_SYNC_TRIANGLE_CAP}`,
      );
    }
    this.splitToObjectsSynchronousTriangleLimit = splitTriangleLimit;
    this.autoPairGenerationEnabled = options.fullSpectrumAutoPairPreferences?.enabled === true;
    const now = readClock(options.clock);
    const initialState = createEmptyProject({
      idSource: options.idSource,
      now,
      name: boundedName(options.projectName, 'Untitled project'),
      firstPlateName: boundedName(options.firstPlateName, 'Plate 1'),
      toolCount: options.toolCount,
    });
    if (options.initialProjectConfig) initialState.config = cloneJson(options.initialProjectConfig);
    const reconciledInitialState = this.withReconciledAutoPairs(initialState);
    const serializer = this.reconcilingSerializer(options.projectSerializer ?? new Bbs3mfProjectSerializer());
    const sessionGeneration = Array.from(crypto.getRandomValues(new Uint32Array(4)));
    this.assets = new InMemoryAssetRepository();
    this.session = new EditorSession({
      initialState: reconciledInitialState,
      assets: this.assets,
      serializer,
      history: options.history,
    });
    this.asyncSession = new AsyncEditorSession(this.session);
    this.sessionTransport = new ProjectSessionBridge(
      new LocalProjectSessionTransport(this.asyncSession, sessionGeneration, reconciledInitialState.schemaVersion),
    );
    this.sessionTransport.configureStaging(INSTANCE_STAGING_LIMITS);
    const parser = options.projectImportParser ?? new BbsProjectImportWorkerClient();
    this.importCoordinator = new ProjectImportCoordinator({
      parser: {
        parse: async (request) => {
          const parsed = await parser.parse(request);
          return { ...parsed, state: this.withReconciledAutoPairs(parsed.state) };
        },
      },
      commands: this.session.commands,
      now: () => readClock(options.clock),
    });
    try {
      this.surface = new ThreeProjectSurface({
        parent: options.parent,
        assets: this.assets,
        mapping: options.mapping,
      });
      this.session.attachSurface(this.surface);
      this.lastPublishedSummary = this.buildSummary();
      this.sourceUnsubscribers.push(
        this.session.project.subscribe(() => {
          this.sessionTransport.notifyExternalMutation();
          this.scheduleChange('project');
        }),
        this.session.selection.subscribe(() => {
          const previous = this.transformSelectionLifetime;
          this.transformSelectionLifetime = new AbortController();
          previous.abort(new AsyncSessionError('stale'));
          this.scheduleChange('selection');
        }),
        this.session.commands.subscribeHistory(() => this.scheduleChange('history')),
        this.session.subscribeProjectionHealth(() => this.scheduleChange('projection-health')),
      );
    } catch (error) {
      this.sessionTransport.dispose();
      this.asyncSession.dispose();
      this.session.dispose();
      throw error;
    }
  }

  getSummary(): CanonicalWorkspaceSummary {
    this.assertActive();
    return this.buildSummary();
  }

  /**
   * Publish immutable, internally consistent summaries. Synchronous command
   * project/selection/history emissions are collapsed into one microtask so a
   * UI never observes a half-updated command boundary.
   */
  subscribe(subscriber: CanonicalWorkspaceSubscriber, options: { emitCurrent?: boolean } = {}): () => void {
    this.assertActive();
    if (this.pendingChangeSources.size > 0) this.publishPendingChange();
    this.subscribers.add(subscriber);
    if (options.emitCurrent ?? true) {
      safelyNotify(subscriber, {
        current: this.lastPublishedSummary,
        sources: Object.freeze(['initial']),
      });
    }
    let unsubscribed = false;
    return () => {
      if (unsubscribed) return;
      unsubscribed = true;
      this.subscribers.delete(subscriber);
    };
  }

  private buildSummary(): CanonicalWorkspaceSummary {
    const project = this.session.project.getSnapshot();
    const selection = this.session.selection.getSnapshot();
    const history = this.session.commands.getHistorySnapshot();
    const plates = [...project.state.plates]
      .sort((left, right) => left.order - right.order)
      .map((plate): CanonicalPlateSummary => {
        const objects = plate.objects;
        return Object.freeze({
          id: plate.id,
          name: plate.name,
          order: plate.order,
          active: plate.id === project.state.activePlateId,
          printable: plate.printable,
          objectCount: objects.length,
          instanceCount: objects.reduce((count, object) => count + object.instances.length, 0),
          modelVolumeCount: objects.reduce(
            (count, object) => count + object.volumes.filter((volume) => volume.role === 'model').length,
            0,
          ),
          ...(plate.wipeTower ? { wipeTower: Object.freeze(cloneJson(plate.wipeTower)) } : {}),
        });
      });
    const selectedInstanceIds = selection.refs.flatMap((ref) => (ref.kind === 'instance' ? [ref.id] : []));
    const primaryInstanceId = selection.primary?.kind === 'instance' ? selection.primary.id : undefined;
    const objectCount = plates.reduce((count, plate) => count + plate.objectCount, 0);
    const instanceCount = plates.reduce((count, plate) => count + plate.instanceCount, 0);
    const modelVolumeCount = plates.reduce((count, plate) => count + plate.modelVolumeCount, 0);
    const frozenHistory = Object.freeze({
      ...history,
      dirtyCategories: Object.freeze([...history.dirtyCategories]),
    });
    return Object.freeze({
      projectId: project.state.id,
      projectName: project.state.name,
      revision: project.revision,
      projectHash: project.hash,
      activePlateId: project.state.activePlateId,
      selectedInstanceIds: Object.freeze([...selectedInstanceIds]),
      ...(primaryInstanceId ? { primaryInstanceId } : {}),
      plates: Object.freeze(plates),
      objectCount,
      instanceCount,
      modelVolumeCount,
      assetCount: project.state.sourceAssets.length,
      history: frozenHistory,
      dirty: history.dirtyCategories.length > 0,
      projectionHealth: this.session.getProjectionHealthSnapshot(),
      sceneProjection: summarizeSceneProjection(this.surface.getProjectionStatus()),
    });
  }

  getInstance(instanceId: InstanceId): CanonicalInstanceSummary | undefined {
    this.assertActive();
    const found = findInstance(this.session.project.getSnapshot().state, instanceId);
    if (!found) return undefined;
    return Object.freeze({
      plateId: found.plate.id,
      objectId: found.object.id,
      instanceId: found.instance.id,
      name: found.instance.name ?? found.object.name,
      printable: found.plate.printable && found.instance.printable,
      transform: freezeTransform(found.instance.transform),
    });
  }

  /** Read-only canonical geometry bounds for an exact stable-ID instance set. */
  getInstanceBounds(instanceIds: readonly InstanceId[]): CanonicalBounds3 {
    this.assertActive();
    return computeCanonicalInstanceBounds(this.session.project.getSnapshot().state, this.assets, instanceIds);
  }

  /**
   * Derive the complete Objects hierarchy from the current canonical graph.
   * The returned rows carry stable entity IDs and cannot mutate project state.
   */
  /** The registry facts the canonical session decides, from one consistent boundary. */
  getUiFacts(): CanonicalUiFacts {
    this.assertActive();
    return canonicalUiFacts(
      this.session.project.getSnapshot().state,
      this.session.selection.getSnapshot(),
      this.session.commands.getHistorySnapshot(),
    );
  }

  getObjectsTree(): CanonicalObjectsTreeSnapshot {
    this.assertActive();
    const project = this.session.project.getSnapshot();
    const selection = freezeObjectsTreeSelection(this.session.selection.getSnapshot());
    return Object.freeze({
      sourceRevision: project.revision,
      sourceHash: project.hash,
      projection: projectObjectsTree(project.state),
      selection,
    });
  }

  /** Project the selected object's semantic roles and height ranges without exposing mutable state. */
  getSemanticObjectEditorSnapshot(): CanonicalSemanticObjectEditorSnapshot | undefined {
    this.assertActive();
    const project = this.session.project.getSnapshot();
    const primary = this.session.selection.getSnapshot().primary;
    if (!primary) return undefined;
    const context = semanticSelectionContext(project.state, primary);
    if (!context) return undefined;
    const { object, selectedVolumeId, selectedLayerRangeId } = context;
    // The role choices are the shared volume-role editor's.
    const selectedVolume = selectedVolumeId ? volumeRoleEditorProjection(project.state, selectedVolumeId) : undefined;
    // The ranges and merge decisions are the shared height-range editor's.
    const ranges = layerRangeEditorProjection(project.state, object.id, selectedLayerRangeId);
    if (!ranges) return undefined;
    return deepFreeze({
      sourceRevision: project.revision,
      sourceHash: project.hash,
      objectId: object.id,
      objectName: object.name,
      ...(selectedVolume
        ? {
            selectedVolume: {
              id: selectedVolume.volumeId,
              name: selectedVolume.volumeName,
              role: selectedVolume.role,
              roleDecisions: selectedVolume.choices.map(({ role, decision }) => ({ role, decision })),
            },
          }
        : {}),
      layerRanges: ranges.layerRanges,
      ...(ranges.selectedLayerRange ? { selectedLayerRange: ranges.selectedLayerRange } : {}),
    });
  }

  /** Allocate a stable range ID before a guarded add/split request is submitted. */
  createLayerRangeId(): LayerRangeId {
    this.assertActive();
    return this.options.idSource.next('layer-range');
  }

  /** One part's semantic role, as a guarded asynchronous intent. */
  async convertSemanticVolumeRole(request: CanonicalSemanticVolumeRoleRequest): Promise<void> {
    const state = this.assertSemanticObjectMutationGuard(request);
    const found = findVolume(state, request.volumeId);
    if (!found || found.object.id !== request.objectId) {
      throw new Error(`Volume ${request.volumeId} is not owned by object ${request.objectId}`);
    }
    // The command validates the role pair on construction.
    new ConvertVolumeRoleCommand(request.volumeId, request.nextRole);
    await this.executeEditIntent((text) => ({
      convertVolumeRole: { volumeId: text(request.volumeId), role: camelWire(request.nextRole) },
    }));
  }

  /** One height-range edit on one object, as a guarded asynchronous intent. */
  async editSemanticLayerRange(request: CanonicalSemanticLayerRangeRequest): Promise<void> {
    const state = this.assertSemanticObjectMutationGuard(request);
    const object = findObject(state, request.objectId)?.object;
    if (!object) throw new Error(`Unknown object ${request.objectId}`);
    const requireOwned = (rangeId: LayerRangeId): void => {
      if (!object.layerRanges.some((range) => range.id === rangeId)) {
        throw new Error(`Layer range ${rangeId} is not owned by object ${request.objectId}`);
      }
    };
    // Each command validates its own arguments on construction; refuse here
    // with its error rather than the session's `invalidRequest`.
    switch (request.operation) {
      case 'add':
        new AddLayerRangeCommand(request.objectId, {
          id: request.layerRangeId,
          minZMm: request.minZMm,
          maxZMm: request.maxZMm,
          config: {},
        });
        await this.executeEditIntent((text) => ({
          addLayerRange: {
            objectId: text(request.objectId),
            layerRangeId: text(request.layerRangeId),
            minZMm: request.minZMm,
            maxZMm: request.maxZMm,
          },
        }));
        return;
      case 'edit':
        requireOwned(request.layerRangeId);
        new EditLayerRangeBoundsCommand(request.objectId, request.layerRangeId, {
          minZMm: request.minZMm,
          maxZMm: request.maxZMm,
        });
        await this.executeEditIntent((text) => ({
          editLayerRangeBounds: {
            objectId: text(request.objectId),
            layerRangeId: text(request.layerRangeId),
            minZMm: { value: request.minZMm },
            maxZMm: { value: request.maxZMm },
          },
        }));
        return;
      case 'split':
        requireOwned(request.layerRangeId);
        new SplitLayerRangeCommand(request.objectId, request.layerRangeId, request.splitZMm, request.upperRangeId);
        await this.executeEditIntent((text) => ({
          splitLayerRange: {
            objectId: text(request.objectId),
            layerRangeId: text(request.layerRangeId),
            splitZMm: request.splitZMm,
            upperRangeId: text(request.upperRangeId),
          },
        }));
        return;
      case 'merge':
        requireOwned(request.firstRangeId);
        requireOwned(request.secondRangeId);
        new MergeLayerRangesCommand(request.objectId, request.firstRangeId, request.secondRangeId);
        await this.executeEditIntent((text) => ({
          mergeLayerRanges: {
            objectId: text(request.objectId),
            firstRangeId: text(request.firstRangeId),
            secondRangeId: text(request.secondRangeId),
          },
        }));
        return;
      case 'delete':
        requireOwned(request.layerRangeId);
        new DeleteLayerRangeCommand(request.objectId, request.layerRangeId);
        await this.executeEditIntent((text) => ({
          deleteLayerRange: { objectId: text(request.objectId), layerRangeId: text(request.layerRangeId) },
        }));
        return;
    }
  }

  /**
   * Resolve assignable Objects-tree scopes and stable filament definitions
   * against one immutable project revision. Unsupported selected rows remain
   * explicit so a UI cannot silently apply to only part of a selection.
   */
  getFilamentAssignmentSnapshot(refs?: readonly ObjectTreeEntityRef[]): CanonicalFilamentAssignmentSnapshot {
    this.assertActive();
    const project = this.session.project.getSnapshot();
    const requestedRefs = refs ?? freezeObjectsTreeSelection(this.session.selection.getSnapshot()).refs;
    const resolution = filamentAssignmentResolution(project.state, requestedRefs);
    return Object.freeze({
      sourceRevision: project.revision,
      sourceHash: project.hash,
      scopes: resolution.scopes,
      unsupportedSelection: resolution.unsupportedSelection,
      options: resolution.options,
    });
  }

  /**
   * Assign or inherit one stable filament ID across heterogeneous canonical
   * scopes as exactly one history command. The caller must submit the guard
   * from the snapshot it displayed; stale UI decisions fail without mutation.
   */
  async setFilamentAssignments(
    entities: readonly CanonicalFilamentAssignableEntityRef[],
    filamentId: FilamentId | null,
    guard: CanonicalFilamentAssignmentGuard,
  ): Promise<boolean> {
    this.assertActive();
    const before = this.session.project.getSnapshot();
    if (before.revision !== guard.sourceRevision || before.hash !== guard.sourceHash) {
      throw new StaleCanonicalFilamentAssignmentError();
    }
    const assignments = filamentAssignmentChanges(before.state, entities, filamentId);
    new SetFilamentAssignmentsCommand(assignments);
    const receipt = await this.executeEditIntent((text) => ({
      setFilamentAssignments: {
        assignments: assignments.map((assignment) => ({
          target:
            assignment.target.kind === 'object'
              ? { object: { objectId: text(assignment.target.objectId) } }
              : assignment.target.kind === 'volume'
                ? {
                    volume: {
                      objectId: text(assignment.target.objectId),
                      volumeId: text(assignment.target.volumeId),
                    },
                  }
                : {
                    layerRange: {
                      objectId: text(assignment.target.objectId),
                      layerRangeId: text(assignment.target.layerRangeId),
                    },
                  },
          filamentId: assignment.filamentId === null ? { absent: {} } : { value: text(assignment.filamentId) },
        })),
      },
    }));
    return receipt.guard.project.revision !== before.revision;
  }

  /** Revision-bound layer events for the active plate, in print order. */
  getLayerEventSnapshot(): CanonicalLayerEventSnapshot {
    this.assertActive();
    const project = this.session.project.getSnapshot();
    return deepFreeze({
      sourceRevision: project.revision,
      sourceHash: project.hash,
      plateId: project.state.activePlateId,
      events: plateLayerEvents(project.state, project.state.activePlateId).map((entry) => ({
        id: entry.id,
        event: cloneJson(entry.layerEvent!),
        code: entry.code,
      })),
    });
  }

  /** One guarded add/edit/delete of a layer event on the active plate, as an asynchronous intent. */
  async mutateLayerEvent(request: CanonicalLayerEventMutationRequest): Promise<CustomGcodeId | undefined> {
    this.assertActive();
    const project = this.session.project.getSnapshot();
    if (!Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 0) {
      throw new Error('Expected layer-event revision must be a non-negative safe integer');
    }
    if (project.revision !== request.expectedRevision || project.hash !== request.sourceHash) {
      throw new StaleCanonicalLayerEventMutationError();
    }
    const optional = <T, W>(value: T | undefined, wire: (value: T) => W) =>
      value === undefined ? { absent: {} } : { value: wire(value) };
    switch (request.operation) {
      case 'add': {
        const id = this.options.idSource.next('custom-gcode');
        const event = {
          id,
          plateId: project.state.activePlateId,
          type: request.type,
          topZMm: request.topZMm,
          ...(request.toolIndex !== undefined ? { toolIndex: request.toolIndex } : {}),
          ...(request.filamentId !== undefined ? { filamentId: request.filamentId } : {}),
          ...(request.color !== undefined ? { color: request.color } : {}),
          ...(request.message !== undefined ? { message: request.message } : {}),
          ...(request.code !== undefined ? { code: request.code } : {}),
        };
        // The command validates the event on construction.
        new AddLayerEventCommand(event);
        await this.executeEditIntent((text) => ({
          addLayerEvent: {
            customGcodeId: text(id),
            plateId: text(event.plateId),
            eventType: camelWire(event.type),
            topZMm: event.topZMm,
            toolIndex: optional(request.toolIndex, (v) => v),
            filamentId: optional(request.filamentId, text),
            color: optional(request.color, text),
            message: optional(request.message, text),
            code: optional(request.code, text),
          },
        }));
        return id;
      }
      case 'edit': {
        new EditLayerEventCommand(request.id, request.patch);
        const patch = request.patch;
        const has = (key: keyof LayerEventPatch) => Object.prototype.hasOwnProperty.call(patch, key);
        // An absent key keeps a field; a present `undefined` clears it.
        const patched = <T, W>(key: keyof LayerEventPatch, value: T | undefined, wire: (value: T) => W) =>
          !has(key) ? { keep: {} } : value === undefined ? { clear: {} } : { value: wire(value) };
        await this.executeEditIntent((text) => ({
          editLayerEvent: {
            customGcodeId: text(request.id),
            eventType: optional(patch.type, (type) => camelWire<ProjectLayerEventTypeWire>(type)),
            topZMm: optional(patch.topZMm, (v) => v),
            toolIndex: patched('toolIndex', patch.toolIndex, (v) => v),
            filamentId: patched('filamentId', patch.filamentId, text),
            color: patched('color', patch.color, text),
            message: patched('message', patch.message, text),
            code: optional(patch.code, text),
          },
        }));
        return request.id;
      }
      case 'delete':
        new DeleteLayerEventCommand(request.id);
        await this.executeEditIntent((text) => ({ deleteLayerEvent: { customGcodeId: text(request.id) } }));
        return undefined;
    }
  }

  /** Immutable FullSpectrum library state; deleted tombstones stay canonical but are hidden from authoring rows. */
  getVirtualFilamentLibrarySnapshot(): CanonicalVirtualFilamentLibrarySnapshot {
    this.assertActive();
    const project = this.session.project.getSnapshot();
    return deepFreeze(virtualFilamentLibraryCanonical(project.state, project.revision, project.hash));
  }

  createMixedFilamentId(): MixedFilamentId {
    this.assertActive();
    return this.options.idSource.next('mixed-filament');
  }

  /**
   * Restore the pinned C(N,2) base section for exactly the guarded canonical
   * revision. Missing identities are allocated before one reversible command;
   * stale or already-reconciled calls neither allocate nor add history.
   */
  async reconcileFullSpectrumAutoPairs(
    guard: CanonicalAutoPairReconciliationGuard,
    confirmation?: CanonicalAutoPairReconciliationConfirmation,
  ): Promise<CanonicalAutoPairReconciliationResult> {
    this.assertActive();
    const before = this.session.project.getSnapshot();
    if (before.revision !== guard.expectedRevision || before.hash !== guard.sourceHash) {
      throw new StaleFullSpectrumAutoPairReconciliationError();
    }
    const physicalCount = before.state.filaments.physical.length;
    const projectedPairCount = (physicalCount * (physicalCount - 1)) / 2;
    const blockedResult = (status: 'disabled' | 'confirmation-required'): CanonicalAutoPairReconciliationResult =>
      Object.freeze({
        status,
        changed: false,
        sourceRevision: before.revision,
        sourceHash: before.hash,
        physicalCount,
        projectedPairCount,
        createdRowIds: Object.freeze([]),
        droppedRowIds: Object.freeze([]),
      });
    if (!this.autoPairGenerationEnabled) return blockedResult('disabled');
    if (confirmation) {
      if (
        !Number.isSafeInteger(confirmation.confirmedPhysicalCount) ||
        confirmation.confirmedPhysicalCount !== physicalCount
      ) {
        throw new FullSpectrumAutoPairConfirmationMismatchError(confirmation.confirmedPhysicalCount, physicalCount);
      }
      this.confirmedAutoPairPhysicalCounts.add(physicalCount);
    }
    if (this.autoPairConfirmationRequired(physicalCount)) {
      return blockedResult('confirmation-required');
    }
    const reconciliation = this.reconcileAutoPairFilaments(
      before.state.filaments.physical,
      before.state.filaments.mixed,
    );
    if (reconciliation.changed) {
      new ReconcileFullSpectrumAutoPairsCommand(guard, reconciliation.filaments);
      await this.executeEditIntent((text) => ({
        reconcileAutoPairs: {
          guard: { sourceRevision: guard.expectedRevision, sourceHash: text(guard.sourceHash) },
          filaments: reconciliation.filaments.map((filament) => mixedFilamentWire(filament, text)),
          label: { absent: {} },
        },
      }));
    }
    const after = this.session.project.getSnapshot();
    return Object.freeze({
      status: reconciliation.changed ? 'reconciled' : 'unchanged',
      changed: reconciliation.changed,
      sourceRevision: after.revision,
      sourceHash: after.hash,
      physicalCount,
      projectedPairCount,
      createdRowIds: Object.freeze([...reconciliation.createdRowIds]),
      droppedRowIds: Object.freeze([...reconciliation.droppedRowIds]),
    }) as CanonicalAutoPairReconciliationResult;
  }

  getFullSpectrumAutoPairPolicySnapshot(): CanonicalAutoPairPolicySnapshot {
    this.assertActive();
    const physicalCount = this.session.project.getSnapshot().state.filaments.physical.length;
    return Object.freeze({
      enabled: this.autoPairGenerationEnabled,
      physicalCount,
      projectedPairCount: (physicalCount * (physicalCount - 1)) / 2,
      confirmationRequired: this.autoPairGenerationEnabled && this.autoPairConfirmationRequired(physicalCount),
    });
  }

  /**
   * Update the explicit app preference and immediately reconcile the current
   * guarded library when the pinned confirmation policy permits it.
   *
   * Turning the preference off deliberately leaves imported, profile-authored,
   * custom, and generated rows byte-semantically intact.
   */
  async setFullSpectrumAutoPairGenerationEnabled(
    enabled: boolean,
    confirmation?: CanonicalAutoPairReconciliationConfirmation,
  ): Promise<CanonicalAutoPairReconciliationResult> {
    this.assertActive();
    if (enabled !== true && enabled !== false) {
      throw new Error('Automatic FullSpectrum pair preference must be boolean');
    }
    const current = this.session.project.getSnapshot();
    const previous = this.autoPairGenerationEnabled;
    this.autoPairGenerationEnabled = enabled;
    try {
      return await this.reconcileFullSpectrumAutoPairs(
        { expectedRevision: current.revision, sourceHash: current.hash },
        confirmation,
      );
    } catch (error) {
      this.autoPairGenerationEnabled = previous;
      throw error;
    }
  }

  async mutateVirtualFilament(request: CanonicalVirtualFilamentMutationRequest): Promise<
    | { readonly operation: 'add' | 'duplicate'; readonly filamentId: MixedFilamentId }
    | { readonly operation: 'edit' | 'set-enabled' }
    | {
        readonly operation: 'delete';
        readonly outcome: 'removed' | 'tombstoned';
        readonly dependencyPaths: readonly string[];
      }
  > {
    const guard = { expectedRevision: request.expectedRevision, sourceHash: request.sourceHash };
    switch (request.operation) {
      case 'add':
        return {
          operation: 'add',
          filamentId: await this.addVirtualFilament(request.draft, guard, request.requestedId),
        };
      case 'edit':
        await this.editVirtualFilament(request.filamentId, request.draft, guard);
        return { operation: 'edit' };
      case 'duplicate':
        return {
          operation: 'duplicate',
          filamentId: await this.duplicateVirtualFilament(
            request.sourceFilamentId,
            request.draft,
            guard,
            request.requestedDuplicateId,
          ),
        };
      case 'set-enabled':
        await this.setVirtualFilamentEnabled(request.filamentId, request.enabled, guard);
        return { operation: 'set-enabled' };
      case 'delete':
        return { operation: 'delete', ...(await this.deleteVirtualFilament(request.filamentId, guard)) };
    }
  }

  async addVirtualFilament(
    draft: FullSpectrumRecipeDraft,
    guard: CanonicalVirtualFilamentMutationGuard,
    requestedId?: MixedFilamentId,
  ): Promise<MixedFilamentId> {
    const outcome = await this.runVirtualFilamentMutation({ operation: 'add', draft, requestedId }, guard);
    return (outcome as { readonly filamentId: MixedFilamentId }).filamentId;
  }

  async editVirtualFilament(
    filamentId: MixedFilamentId,
    draft: FullSpectrumRecipeDraft,
    guard: CanonicalVirtualFilamentMutationGuard,
  ): Promise<void> {
    await this.runVirtualFilamentMutation({ operation: 'edit', filamentId, draft }, guard);
  }

  async duplicateVirtualFilament(
    sourceFilamentId: MixedFilamentId,
    draft: FullSpectrumRecipeDraft,
    guard: CanonicalVirtualFilamentMutationGuard,
    requestedDuplicateId?: MixedFilamentId,
  ): Promise<MixedFilamentId> {
    const outcome = await this.runVirtualFilamentMutation(
      { operation: 'duplicate', sourceFilamentId, draft, requestedDuplicateId },
      guard,
    );
    return (outcome as { readonly filamentId: MixedFilamentId }).filamentId;
  }

  async setVirtualFilamentEnabled(
    filamentId: MixedFilamentId,
    enabled: boolean,
    guard: CanonicalVirtualFilamentMutationGuard,
  ): Promise<void> {
    await this.runVirtualFilamentMutation({ operation: 'set-enabled', filamentId, enabled }, guard);
  }

  async deleteVirtualFilament(
    filamentId: MixedFilamentId,
    guard: CanonicalVirtualFilamentMutationGuard,
  ): Promise<{ readonly outcome: 'removed' | 'tombstoned'; readonly dependencyPaths: readonly string[] }> {
    const outcome = await this.runVirtualFilamentMutation({ operation: 'delete', filamentId }, guard);
    const deleted = outcome as Extract<VirtualFilamentMutationOutcome, { readonly operation: 'delete' }>;
    return { outcome: deleted.outcome, dependencyPaths: deleted.dependencyPaths };
  }

  /** Plan one library edit on the guarded state (`planVirtualFilamentMutation`) and submit its step. */
  private async runVirtualFilamentMutation(
    mutation: VirtualFilamentMutation,
    guard: CanonicalVirtualFilamentMutationGuard,
  ): Promise<VirtualFilamentMutationOutcome> {
    const state = this.assertVirtualFilamentMutationGuard(guard);
    const plan = planVirtualFilamentMutation(state, mutation, () => this.options.idSource.next('mixed-filament'));
    if (plan.step.kind === 'intent') {
      await this.executeEditIntent(plan.step.command);
    } else {
      await this.executeEditTransaction(plan.label, plan.step.commands, plan.step.wire, plan.step.reconcile);
    }
    return plan.outcome;
  }

  async addPlate(name?: string, options: { activate?: boolean } = {}): Promise<PlateId> {
    this.assertActive();
    const guard = this.asyncSession.captureGuard();
    const intentText = createIntentTextEncoder();
    const state = this.session.project.getSnapshot().state;
    const id = this.options.idSource.next('plate');
    const plateName = boundedName(
      name,
      nextAvailableName(
        'Plate',
        state.plates.map((plate) => plate.name),
      ),
    );
    const order = Math.max(-1, ...state.plates.map((plate) => plate.order)) + 1;
    await this.sessionTransport.executeIntent(
      {
        version: PROJECT_INTENT_VERSION,
        command: {
          addPlate: {
            plateId: intentText(id),
            name: intentText(plateName),
            order,
            activate: options.activate ?? true,
          },
        },
      },
      { guard },
    );
    return id;
  }

  /**
   * Settings the pinned engine ignores when they sit in a layer range, so a
   * band carrying one has to reach the print another way.
   *
   * Empirical, not derived: each entry is a slice trace. `nozzle_temperature`
   * in a range changes nothing (`EVID-076`), while `outer_wall_speed`
   * (`EVID-078`) and `retraction_length` do change the print and are therefore
   * absent. Guessing membership from a setting's scope would be wrong in both
   * directions — all three are non-print-scope options and they do not behave
   * alike.
   */
  /**
   * Write a compiled calibration plan's effects onto an object (P8.2).
   *
   * A calibration is only a calibration if its bands actually change the print.
   * P8.2 is explicit that "generated bands must carry real engine overrides
   * rather than visual labels alone", and until now the compiler produced those
   * overrides and nothing installed them — the geometry went into the project
   * and the effects stayed in the plan.
   *
   * A band reaches the print two ways, and it needs both.
   *
   * Its `customGcode` becomes an authored layer event at the band's start
   * height. This is the channel upstream's own temperature tower uses, and the
   * one proven to reach the sliced program (`EVID-062`) — a range-scoped
   * `nozzle_temperature` is a filament option that the region-config path does
   * not apply, so the override alone changes nothing.
   *
   * Its `layer`-scope overrides become a canonical layer range, and **that
   * range always carries `layer_height`**. The pinned WASM engine crashes with
   * an out-of-bounds memory access on a range whose config omits it — verified
   * by slicing one, in `calibration-band-slice.test.ts` — so a band that only
   * wanted to set a temperature would otherwise take the slicer down.
   *
   * Object-scope overrides go onto the object. The whole plan is one
   * transaction: a calibration installed halfway is a tower whose upper bands
   * print at the wrong settings and whose G-code looks perfectly reasonable.
   *
   * **An effect this cannot install refuses the whole plan.** Seven of the
   * fifteen pinned workflows express themselves per object or per line rather
   * than per height — the flow families lay out a grid of patches, the
   * pressure-advance line and pattern draw test lines — and installing only the
   * height-banded part of one would produce a project that slices, prints, and
   * calibrates nothing. Refusing names what is missing; a partial install
   * cannot say anything at all.
   *
   * `print` scope is deliberately included and safe here, because a calibration
   * owns its own session (see {@link beginCalibrationSession}) — the operator's
   * project is held aside, so a project-wide setting written by a calibration
   * cannot reach their work.
   *
   * Returns what was installed, so a caller can report it rather than assume.
   */
  applyCalibrationPlan(
    objectId: ObjectId,
    plan: CalibrationJobPlan,
  ): {
    readonly bands: number;
    readonly events: number;
    readonly objectKeys: number;
    readonly printKeys: number;
  } {
    this.assertActive();
    const state = this.session.project.getSnapshot().state;
    if (!findObject(state, objectId)) throw new Error(`Unknown object ${objectId}`);

    const objectConfig: Record<string, string> = {};
    const printConfig: Record<string, string> = {};
    const bands: { minZMm: number; maxZMm: number; config: Record<string, string> }[] = [];
    const events: { topZMm: number; code: string }[] = [];
    const collidingObjectKeys = new Set<string>();
    const layerHeightMm = plan.prerequisites.process.layerHeightMm;

    for (const effect of plan.effects) {
      const layerConfig: Record<string, string> = {};
      for (const override of effect.engineOverrides) {
        // The engine reads strings; a number written as a number would be
        // silently stringified later by whichever writer got there first.
        const value = typeof override.value === 'boolean' ? (override.value ? '1' : '0') : String(override.value);
        if (override.scope === 'layer') layerConfig[override.key] = value;
        else if (override.scope === 'object') {
          // Two effects writing the same object key with different values are a
          // per-object sweep: the flow families lay out a grid of patches, each
          // at its own flow ratio. There is one object here, so accumulating
          // them would keep whichever came last and silently drop the rest —
          // a project that slices, prints, and calibrates nothing.
          const existing = objectConfig[override.key];
          if (existing !== undefined && existing !== value) collidingObjectKeys.add(override.key);
          objectConfig[override.key] = value;
        } else printConfig[override.key] = value;
      }
      if (effect.zRangeMm && Object.keys(layerConfig).length > 0) {
        bands.push({
          minZMm: effect.zRangeMm[0],
          maxZMm: effect.zRangeMm[1],
          // Never omitted: the pinned engine faults on a range without it.
          config: { layer_height: String(layerHeightMm), ...layerConfig },
        });
      }
      if (effect.customGcode && effect.zRangeMm) {
        // A comment is not a command. `retraction-tower` emits
        // `; Calib_Retraction_tower: …`, which reaches the program and does
        // nothing there; installing it as a layer event would add an event per
        // band that changes no setting, and imply a mechanism that is not the
        // one working.
        const commands = effect.customGcode
          .split('\n')
          .filter((line) => line.trim().length > 0 && !line.trim().startsWith(';'));
        if (commands.length > 0) {
          // The first band starts at the plate, and a layer event there is
          // refused — correctly, since there is no layer below it to change at.
          // That band is not a change, it is the setting the print starts with.
          if (effect.zRangeMm[0] > 0) events.push({ topZMm: effect.zRangeMm[0], code: effect.customGcode });
          else {
            for (const override of effect.engineOverrides) {
              // Only keys whose range-scoped form the engine ignores need this.
              // Routing every base-band key to print scope is what refused
              // `retraction-tower`: `retraction_length` is a filament option the
              // print preset does not hold, and it did not need to be there —
              // a slice trace shows a range-scoped retraction changes the print,
              // while a range-scoped temperature does not.
              if (override.scope !== 'layer' || !RANGE_INERT_KEYS.has(override.key)) continue;
              const value = typeof override.value === 'boolean' ? (override.value ? '1' : '0') : String(override.value);
              printConfig[override.key] = value;
            }
          }
        }
      }
    }

    const unsupported = plan.effects.filter(
      (effect) => effect.zRangeMm === null && effect.engineOverrides.every((override) => override.scope === 'layer'),
    );
    if (bands.length === 0 && events.length === 0 && Object.keys(objectConfig).length === 0) {
      // Two different situations reach here and they deserve different
      // sentences. One is a shape this build has not learned to place. The
      // other is a plan whose pieces carry nothing to tell them apart, where
      // placing them would produce identical parts under different labels — a
      // plate that measures nothing while looking exactly like a calibration.
      const carriesNothing = plan.effects.every((effect) => effect.engineOverrides.length === 0);
      // Every line at one height is not a placement problem. A layer range is a
      // z band, so nothing in a model can distinguish 51 lines that share a
      // layer and differ only in Y — the setting would have to change *inside*
      // a layer at a given coordinate, and the model-to-slicer path has no hook
      // there. Upstream writes this G-code itself rather than slicing a model,
      // so "cannot yet materialise" would promise a placement that is never
      // going to be the mechanism.
      const heights = new Set(plan.effects.map((effect) => effect.lineMm?.start[2]));
      const singleLayerLines = plan.effects.every((effect) => effect.lineMm !== null) && heights.size === 1;
      throw new Error(
        carriesNothing
          ? `${plan.definitionId} has ${plan.effects.length} pieces and no setting that differs between them, ` +
              'so placing them would print identical parts under different labels. Nothing was changed.'
          : singleLayerLines
            ? `${plan.definitionId} draws ${plan.effects.length} lines in one layer at z ${[...heights][0]} mm, ` +
              'each needing its own setting mid-layer. No model can express that — it is generated G-code, ' +
              'not a sliced project. Nothing was changed.'
            : `${plan.definitionId} places its ${plan.effects.length} effects per object or per line, ` +
              'which this build cannot yet materialise. Nothing was changed.',
      );
    }
    if (unsupported.length > 0) {
      throw new Error(
        `${plan.definitionId} has ${unsupported.length} effect(s) with no height and only layer-scoped settings, ` +
          'which would be silently dropped. Nothing was changed.',
      );
    }
    if (collidingObjectKeys.size > 0) {
      throw new Error(
        `${plan.definitionId} sweeps ${[...collidingObjectKeys].join(', ')} across separate objects, and this build ` +
          'places one — the values would collapse onto it and only the last would survive. Nothing was changed.',
      );
    }
    // The base band's settings go to the project, and not every setting lives
    // there: `retraction_length` is a filament option, so a retraction tower's
    // starting value has nowhere to land in this build. Checked before the
    // transaction opens so the failure names the workflow and the key rather
    // than surfacing as a scope error from three layers down.
    const homeless = Object.keys(printConfig).filter((key) => !settingScopeAllows('project', key));
    if (homeless.length > 0) {
      throw new Error(
        `${plan.definitionId} sets ${homeless.join(', ')} for its base band, which the print preset does not hold — ` +
          'it belongs to the filament preset, and writing a filament setting from a calibration is not built. ' +
          'Nothing was changed.',
      );
    }

    this.session.transaction('Apply calibration plan', () => {
      for (const band of bands) {
        this.session.execute(
          new AddLayerRangeCommand(objectId, {
            id: this.options.idSource.next('layer-range'),
            minZMm: band.minZMm,
            maxZMm: band.maxZMm,
            config: band.config as ConfigMap,
          }),
        );
      }
      if (Object.keys(objectConfig).length > 0) {
        const snapshot = this.session.project.getSnapshot();
        this.setScopedOverrides({ scope: 'object', objectId }, objectConfig as ConfigMap, {
          sourceRevision: snapshot.revision,
          sourceHash: snapshot.hash,
        });
      }
      for (const event of events) {
        // A band's height is where its command has to land, and a custom event
        // is the only kind that carries its own G-code.
        this.session.execute(
          new AddLayerEventCommand({
            id: this.options.idSource.next('custom-gcode'),
            plateId: this.session.project.getSnapshot().state.activePlateId,
            type: 'custom',
            topZMm: event.topZMm,
            code: event.code,
          }),
        );
      }
      if (Object.keys(printConfig).length > 0) {
        const snapshot = this.session.project.getSnapshot();
        this.setScopedOverrides({ scope: 'project' }, printConfig as ConfigMap, {
          sourceRevision: snapshot.revision,
          sourceHash: snapshot.hash,
        });
      }
    });

    return {
      bands: bands.length,
      events: events.length,
      objectKeys: Object.keys(objectConfig).length,
      printKeys: Object.keys(printConfig).length,
    };
  }

  /**
   * Install a per-object calibration from its upstream resource (P8.2).
   *
   * The flow families are a plate of patches, each printed at its own flow
   * ratio. The patches are upstream geometry and the ratios are the compiled
   * plan's; this puts them together and makes the result the project.
   *
   * Replacing the project wholesale is correct here rather than heavy-handed: a
   * calibration owns its own session, so what is being replaced is the empty
   * project the session handed over, and the operator's own work is held aside
   * where `cancelCalibrationSession` can still bring it back untouched.
   *
   * The pairing is by name and refuses rather than approximates. A plate whose
   * patches carry the wrong ratios slices, prints, and measures perfectly while
   * teaching a wrong number, so a mapping with any problem installs nothing.
   */
  applyFlowCalibrationResource(
    plan: CalibrationJobPlan,
    parsed: { readonly state: ProjectState; readonly assets: readonly AssetPayload[] },
  ): { readonly placed: number; readonly problems: readonly string[] } {
    this.assertActive();
    const objects = parsed.state.plates.flatMap((plate) => plate.objects);
    const mapping = matchFlowPatches(
      objects.map((object) => object.name),
      plan.effects,
    );
    if (mapping.problems.length > 0) {
      return { placed: 0, problems: mapping.problems };
    }

    // Config is written into the state before it is installed, so the project
    // is never briefly a plate of patches printing at the same ratio — a state
    // an autosave or a slice could otherwise catch.
    const next = cloneProjectState(parsed.state);
    const byName = new Map(mapping.matches.map((match) => [match.objectName, match.effect]));
    for (const plate of next.plates) {
      for (const object of plate.objects) {
        const effect = byName.get(object.name);
        if (!effect) continue;
        const config: Record<string, string> = { ...(object.config as Record<string, string>) };
        for (const override of effect.engineOverrides) {
          if (override.scope !== 'object') continue;
          config[override.key] =
            typeof override.value === 'boolean' ? (override.value ? '1' : '0') : String(override.value);
        }
        object.config = config as never;
      }
    }

    this.session.reset(next, { entries: parsed.assets.map((asset) => ({ ...asset })) });
    return { placed: mapping.matches.length, problems: [] };
  }

  // --- Calibration sessions (P8.3) -------------------------------------
  /** The operator's own project, held while a calibration occupies the editor. */
  private calibrationSuspended: {
    readonly state: ProjectState;
    readonly assets: AssetRepositorySnapshot;
  } | null = null;

  /**
   * Put the operator's project aside and hand the editor to a calibration.
   *
   * P8.3 asks that the original project be preserved in a separate session and
   * that cancellation must not overwrite it. Adding a calibration model to the
   * project in front of the operator satisfies neither: their arrangement is
   * altered, and "undo it afterwards" is not preservation — it is a request
   * that they remember to.
   *
   * So the whole canonical state is held aside and the editor is handed a clean
   * project carrying the same printer, profile, and physical tools, which is
   * what makes the calibration print on the machine being calibrated.
   *
   * The asset repository is held with the state rather than trusted to survive
   * on its own. Assets look additive from the outside, but `session.reset`
   * replaces the repository with the snapshot it is handed and validates the
   * state against exactly that — so holding only the state produces a cancel
   * that throws instead of restoring, which is a worse outcome than not
   * offering one at all.
   *
   * Returns false when one is already open, because nesting would strand the
   * outer project with nothing left holding a reference to it.
   */
  beginCalibrationSession(): boolean {
    this.assertActive();
    if (this.calibrationSuspended) return false;
    this.calibrationSuspended = {
      state: cloneProjectState(this.session.project.getSnapshot().state),
      assets: this.assets.capture(),
    };
    this.resetProject();
    return true;
  }

  /** Whether a calibration currently owns the editor. */
  get calibrationSessionOpen(): boolean {
    return this.calibrationSuspended !== null;
  }

  /**
   * Give the editor back, exactly as it was.
   *
   * The held state is installed wholesale rather than un-done step by step,
   * so whatever the calibration did — however many commands, however many new
   * assets — cannot leave a trace in the project that was put aside.
   */
  cancelCalibrationSession(): boolean {
    this.assertActive();
    const held = this.calibrationSuspended;
    if (!held) return false;
    this.calibrationSuspended = null;
    // The snapshot goes *through* reset rather than being restored around it:
    // reset validates the state against the assets it was handed, not against
    // the live repository, and then installs that same snapshot itself. A
    // restore either side of the call is discarded.
    this.session.reset(held.state, held.assets);
    return true;
  }

  /**
   * Keep the calibration and discard the held project.
   *
   * Deliberately explicit rather than implied by "the session ended": the only
   * two ways out of a calibration session are "give me my project back" and
   * "I meant to replace it", and a caller has to say which.
   */
  keepCalibrationSession(): boolean {
    this.assertActive();
    if (!this.calibrationSuspended) return false;
    this.calibrationSuspended = null;
    return true;
  }

  /** Start a clean project while retaining the selected base profile and physical tools. */
  resetProject(): void {
    this.assertActive();
    const current = this.session.project.getSnapshot().state;
    const next = freshProjectState(current, this.options.idSource, readClock(this.options.clock));
    this.session.reset(this.withReconciledAutoPairs(next));
  }

  /**
   * Duplicate one complete canonical plate graph in a single undo boundary.
   * Immutable assets remain shared while every independently editable entity
   * and every plate-scoped metadata row receives a freshly injected ID.
   */
  async duplicatePlate(sourcePlateId: PlateId, expectedRevision?: number): Promise<PlateId> {
    this.assertActive();
    this.assertPlateMutationRevision(expectedRevision);
    const guard = this.asyncSession.captureGuard();
    const intentText = createIntentTextEncoder();
    const state = this.session.project.getSnapshot().state;
    const source = findPlate(state, sourcePlateId);
    if (!source) throw new Error(`Unknown plate ${sourcePlateId}`);
    const plateId = this.options.idSource.next('plate');
    await this.sessionTransport.executeIntent(
      {
        version: PROJECT_INTENT_VERSION,
        command: {
          duplicatePlate: {
            sourcePlateId: intentText(sourcePlateId),
            plateId: intentText(plateId),
            objects: source.objects.map((object) => ({
              objectId: intentText(this.options.idSource.next('object')),
              volumeIds: object.volumes.map(() => intentText(this.options.idSource.next('volume'))),
              instanceIds: object.instances.map(() => intentText(this.options.idSource.next('instance'))),
              layerRangeIds: object.layerRanges.map(() => intentText(this.options.idSource.next('layer-range'))),
            })),
            customGcodeIds: state.customGcode
              .filter((entry) => entry.scope === 'plate' && entry.plateId === sourcePlateId)
              .map(() => intentText(this.options.idSource.next('custom-gcode'))),
            thumbnailIds: state.thumbnails
              .filter((thumbnail) => thumbnail.plateId === sourcePlateId)
              .map(() => intentText(this.options.idSource.next('thumbnail'))),
          },
        },
      },
      { guard },
    );
    return plateId;
  }

  async deletePlate(plateId: PlateId, expectedRevision?: number): Promise<void> {
    this.assertActive();
    this.assertPlateMutationRevision(expectedRevision);
    const guard = this.asyncSession.captureGuard();
    const intentText = createIntentTextEncoder();
    const state = this.session.project.getSnapshot().state;
    if (!findPlate(state, plateId)) throw new Error(`Unknown plate ${plateId}`);
    if (state.plates.length <= 1) throw new Error('Cannot delete the last plate');
    await this.sessionTransport.executeIntent(
      { version: PROJECT_INTENT_VERSION, command: { deletePlate: { plateId: intentText(plateId) } } },
      { guard },
    );
  }

  async activatePlate(plateId: PlateId, expectedRevision?: number): Promise<AsyncSessionAcknowledgement<void>> {
    this.assertActive();
    this.assertPlateMutationRevision(expectedRevision);
    const guard = this.asyncSession.captureGuard();
    const intentText = createIntentTextEncoder();
    const state = this.session.project.getSnapshot().state;
    if (!findPlate(state, plateId)) throw new Error(`Unknown plate ${plateId}`);
    return this.sessionTransport.executeIntent(
      { version: PROJECT_INTENT_VERSION, command: { activatePlate: { plateId: intentText(plateId) } } },
      { guard },
    );
  }

  async renamePlate(plateId: PlateId, name: string, expectedRevision?: number): Promise<void> {
    this.assertActive();
    this.assertPlateMutationRevision(expectedRevision);
    const guard = this.asyncSession.captureGuard();
    const intentText = createIntentTextEncoder();
    if (!findPlate(this.session.project.getSnapshot().state, plateId)) throw new Error(`Unknown plate ${plateId}`);
    await this.sessionTransport.executeIntent(
      {
        version: PROJECT_INTENT_VERSION,
        command: {
          renamePlate: {
            plateId: intentText(plateId),
            name: intentText(requireBoundedText(name, 'Plate name', MAX_PLATE_NAME_LENGTH)),
          },
        },
      },
      { guard },
    );
  }

  async reorderPlates(orderedPlateIds: readonly PlateId[], expectedRevision?: number): Promise<void> {
    this.assertActive();
    this.assertPlateMutationRevision(expectedRevision);
    const guard = this.asyncSession.captureGuard();
    const intentText = createIntentTextEncoder();
    await this.sessionTransport.executeIntent(
      { version: PROJECT_INTENT_VERSION, command: { reorderPlates: { plateIds: orderedPlateIds.map(intentText) } } },
      { guard },
    );
  }

  async setPlatePrintable(plateId: PlateId, printable: boolean, expectedRevision?: number): Promise<void> {
    this.assertActive();
    this.assertPlateMutationRevision(expectedRevision);
    const guard = this.asyncSession.captureGuard();
    const intentText = createIntentTextEncoder();
    if (!findPlate(this.session.project.getSnapshot().state, plateId)) throw new Error(`Unknown plate ${plateId}`);
    await this.sessionTransport.executeIntent(
      { version: PROJECT_INTENT_VERSION, command: { setPlatePrintable: { plateId: intentText(plateId), printable } } },
      { guard },
    );
  }

  /** Set or clear the wipe tower configuration on a plate as a single undoable command. */
  async setPlateWipeTower(
    plateId: PlateId,
    wipeTower: WipeTowerState | undefined,
    expectedRevision?: number,
  ): Promise<void> {
    this.assertActive();
    this.assertPlateMutationRevision(expectedRevision);
    if (!findPlate(this.session.project.getSnapshot().state, plateId)) throw new Error(`Unknown plate ${plateId}`);
    await this.submitPlateWipeTower(plateId, wipeTower);
  }

  /**
   * Automatically position the wipe tower on the specified plate (defaults to active plate)
   * using Chebyshev clearance scoring and commit the result as an undoable command.
   */
  async autoPlaceWipeTower(plateId?: PlateId, options?: WipeTowerPlanOptions): Promise<WipeTowerPick> {
    this.assertActive();
    const targetPlateId = plateId ?? this.session.project.getSnapshot().state.activePlateId;
    const state = this.session.project.getSnapshot().state;
    const result = planWipeTowerPlacement(state, this.assets, targetPlateId, options);
    await this.submitPlateWipeTower(targetPlateId, result.state);
    return result.pick;
  }

  /** One plate's wipe tower, set or cleared, as a guarded asynchronous intent. */
  private async submitPlateWipeTower(plateId: PlateId, wipeTower: WipeTowerState | undefined): Promise<void> {
    new SetPlateWipeTowerCommand(plateId, wipeTower);
    await this.executeEditIntent((text) => ({
      setPlateWipeTower: {
        plateId: text(plateId),
        wipeTower: wipeTower
          ? {
              value: {
                enabled: wipeTower.enabled,
                positionMm: [wipeTower.positionMm[0], wipeTower.positionMm[1]],
                rotationDeg: wipeTower.rotationDeg,
                filamentId: wipeTower.filamentId === undefined ? { absent: {} } : { value: text(wipeTower.filamentId) },
                noSparseLayers:
                  wipeTower.noSparseLayers === undefined ? { keep: {} } : { value: wipeTower.noSparseLayers },
              },
            }
          : { absent: {} },
        label: { absent: {} },
      },
    }));
  }

  /** Get the wipe tower configuration for a plate. */
  getPlateWipeTower(plateId?: PlateId): WipeTowerState | undefined {
    this.assertActive();
    const targetPlateId = plateId ?? this.session.project.getSnapshot().state.activePlateId;
    const plate = findPlate(this.session.project.getSnapshot().state, targetPlateId);
    return plate?.wipeTower ? cloneJson(plate.wipeTower) : undefined;
  }

  private readonly shortTowerWitnesses = new Map<
    string,
    { readonly revision: number; readonly witness: ShortTowerWitness }
  >();
  private readonly shortTowerEnvelopes = new Map<
    string,
    { readonly revision: number; readonly envelope: ShortTowerEnvelope }
  >();

  setShortTowerWitness(plateId: PlateId, witness: ShortTowerWitness | undefined): void {
    const revision = this.session.project.getSnapshot().revision;
    if (!witness) {
      this.shortTowerWitnesses.delete(plateId);
    } else {
      this.shortTowerWitnesses.set(plateId, { revision, witness });
    }
  }

  getShortTowerWitness(plateId: PlateId): ShortTowerWitness | undefined {
    const entry = this.shortTowerWitnesses.get(plateId);
    if (!entry) return undefined;
    if (entry.revision !== this.session.project.getSnapshot().revision) {
      this.shortTowerWitnesses.delete(plateId);
      return undefined;
    }
    return entry.witness;
  }

  cacheShortTowerEnvelope(plateId: PlateId, evaluation: ShortPrimeTowerEvaluation | undefined): void {
    const revision = this.session.project.getSnapshot().revision;
    const env = evaluation?.envelope;
    const towerRect = env?.expectedTowerRectMm;
    if (!env || !towerRect) {
      this.shortTowerEnvelopes.delete(plateId);
      return;
    }
    const shroudBoxMm = {
      xMin: towerRect.xMin - env.shroudExtentsMm.negX,
      yMin: towerRect.yMin - env.shroudExtentsMm.negY,
      xMax: towerRect.xMax + env.shroudExtentsMm.posX,
      yMax: towerRect.yMax + env.shroudExtentsMm.posY,
    };
    const gantryBandBoxMm = {
      xMin: env.bedRectMm.xMin,
      yMin: towerRect.yMin - env.gantryYBandMm.negY,
      xMax: env.bedRectMm.xMax,
      yMax: towerRect.yMax + env.gantryYBandMm.posY,
    };
    this.shortTowerEnvelopes.set(plateId, {
      revision,
      envelope: Object.freeze({
        shroudBoxMm,
        gantryBandBoxMm,
        safeHeightCeilingMm: env.maxSafeZMm,
      }),
    });
  }

  /**
   * The ghost the workspace draws for a plate's wipe tower (`wipeTowerGhost.ts`):
   * its box, height and printed margin, or undefined without an enabled tower.
   */
  wipeTowerGhost(plateId?: PlateId): WipeTowerGhost | undefined {
    this.assertActive();
    const snapshot = this.session.project.getSnapshot();
    const resolvedPlateId = plateId ?? snapshot.state.activePlateId;
    const base = planWipeTowerGhost(snapshot.state, this.assets, resolvedPlateId);
    if (!base) return undefined;
    const cachedEnv = this.shortTowerEnvelopes.get(resolvedPlateId);
    const witness = this.getShortTowerWitness(resolvedPlateId);
    if (!cachedEnv || cachedEnv.revision !== snapshot.revision) {
      return base;
    }
    return Object.freeze({
      ...base,
      shortTowerEnvelope: Object.freeze({
        ...cachedEnv.envelope,
        ...(witness ? { witness } : {}),
      }),
    });
  }

  /** Replace base project/profile config while preserving explicit project overrides. */
  setProjectConfig(config: ConfigMap): void {
    this.assertActive();
    const state = this.session.project.getSnapshot().state;
    const baseConfig = cloneJson(config);
    const effectiveConfig = applyProjectSettingsOverrides(baseConfig, state.settingsOverrides ?? {});
    if (
      canonicalStringify(state.settingsBaseConfig ?? state.config) === canonicalStringify(baseConfig) &&
      canonicalStringify(state.config) === canonicalStringify(effectiveConfig)
    ) {
      return;
    }
    const next = cloneProjectState(state);
    if (state.settingsBaseConfig !== undefined || state.settingsOverrides !== undefined) {
      next.settingsBaseConfig = baseConfig;
    }
    next.config = effectiveConfig;
    this.session.execute(new ReplaceProjectCommand(next, 'Update project configuration'));
  }

  /** Return a deeply frozen revision/hash-bound settings adapter snapshot. */
  getProjectSettingsOverrideSnapshot(): ProjectSettingsOverrideSnapshot {
    this.assertActive();
    return projectSettingsOverrideSnapshot(this.session.project.getSnapshot());
  }

  /** Atomically replace the explicit override map and its complete effective config. */
  setProjectSettingsOverrides(
    update: ProjectSettingsOverrideUpdate,
    guard: ProjectSettingsOverrideGuard,
  ): ProjectSettingsOverrideSnapshot {
    this.assertActive();
    const before = this.session.project.getSnapshot();
    if (before.revision !== guard.sourceRevision || before.hash !== guard.sourceHash) {
      throw new StaleProjectSettingsOverrideError();
    }
    this.session.execute(new SetProjectSettingsOverridesCommand(guard, update));
    return projectSettingsOverrideSnapshot(this.session.project.getSnapshot());
  }

  /**
   * One node's own overrides, the chain above it, and what the chain resolves
   * to (P6.5). Every scope answers the same question through this one call, so
   * no surface has to know that the project stores a base/override pair while
   * the other four store overrides alone.
   */
  getScopedOverrideSnapshot(target: ScopedOverrideTarget): ScopedOverrideSnapshot {
    this.assertActive();
    return scopedOverrideSnapshot(this.session.project.getSnapshot(), target);
  }

  /**
   * The settings target the current selection names, if any.
   *
   * A spatial shell has no dropdown worth scrolling, so its settings panel
   * follows what the operator is pointing at. Only an instance answers: a
   * selected instance names its object, and nothing in the selection model
   * names a part or a height range, so those stay reachable by cycling rather
   * than being guessed at from a click.
   */
  scopedOverrideTargetIdForSelection(): string | null {
    this.assertActive();
    const primary = this.session.selection.getSnapshot().primary;
    if (primary?.kind !== 'instance') return null;
    const found = findInstance(this.session.project.getSnapshot().state, primary.id);
    return found ? `object:${found.object.id}` : null;
  }

  /** Every node a scoped edit can address, in containment order. */
  listScopedOverrideTargets(): readonly ScopedOverrideTargetOption[] {
    this.assertActive();
    return scopedOverrideTargets(this.session.project.getSnapshot().state);
  }

  /** Replace one node's in-scope overrides as a single reversible command. */
  setScopedOverrides(
    target: ScopedOverrideTarget,
    overrides: Readonly<ConfigMap>,
    guard: ScopedOverrideGuard,
  ): ScopedOverrideSnapshot {
    this.assertActive();
    const before = this.session.project.getSnapshot();
    if (before.revision !== guard.sourceRevision || before.hash !== guard.sourceHash) {
      throw new StaleScopedOverrideError();
    }
    if (target.scope === 'project') {
      const update = projectScopeUpdate(before, overrides);
      this.session.execute(
        new SetProjectSettingsOverridesCommand(guard, {
          inheritedConfig: update.inheritedConfig,
          overrides: update.overrides,
        }),
      );
    } else {
      this.session.execute(new SetScopedOverridesCommand(guard, target, overrides));
    }
    return scopedOverrideSnapshot(this.session.project.getSnapshot(), target);
  }

  /**
   * The project's base/override pair as one guarded asynchronous intent: the
   * command the synchronous route runs, prepared and acknowledged through the
   * session transport like every migrated edit, so a native session receives
   * exactly what the browser applies.
   */
  async applyProjectSettingsOverrides(
    update: ProjectSettingsOverrideUpdate,
    guard: ProjectSettingsOverrideGuard,
  ): Promise<ProjectSettingsOverrideSnapshot> {
    this.assertActive();
    const before = this.session.project.getSnapshot();
    if (before.revision !== guard.sourceRevision || before.hash !== guard.sourceHash) {
      throw new StaleProjectSettingsOverrideError();
    }
    // The command validates on construction; refuse here with its own error
    // rather than a prepared-intent wrapper.
    new SetProjectSettingsOverridesCommand(guard, update);
    await this.executeEditIntent((text) => ({
      setProjectSettingsOverrides: {
        guard: { sourceRevision: guard.sourceRevision, sourceHash: text(guard.sourceHash) },
        inheritedConfigJson: text(canonicalStringify(update.inheritedConfig)),
        overridesJson: text(canonicalStringify(update.overrides)),
      },
    }));
    return projectSettingsOverrideSnapshot(this.session.project.getSnapshot());
  }

  /** {@link setScopedOverrides} as one guarded asynchronous intent. */
  async applyScopedOverrides(
    target: ScopedOverrideTarget,
    overrides: Readonly<ConfigMap>,
    guard: ScopedOverrideGuard,
  ): Promise<ScopedOverrideSnapshot> {
    this.assertActive();
    const before = this.session.project.getSnapshot();
    if (before.revision !== guard.sourceRevision || before.hash !== guard.sourceHash) {
      throw new StaleScopedOverrideError();
    }
    if (target.scope === 'project') {
      const update = projectScopeUpdate(before, overrides);
      await this.executeEditIntent((text) => ({
        setProjectSettingsOverrides: {
          guard: { sourceRevision: guard.sourceRevision, sourceHash: text(guard.sourceHash) },
          inheritedConfigJson: text(canonicalStringify(update.inheritedConfig)),
          overridesJson: text(canonicalStringify(update.overrides)),
        },
      }));
    } else {
      // Refuse here with the browser's own errors rather than a session
      // `commandFailed`: an unknown node with `UnknownScopedOverrideTargetError`,
      // an out-of-scope key with the command's `SettingScopeError`.
      scopedOverrideSnapshot(before, target);
      new SetScopedOverridesCommand(guard, target, overrides);
      await this.executeEditIntent((text) => ({
        setScopedOverrides: {
          guard: { sourceRevision: guard.sourceRevision, sourceHash: text(guard.sourceHash) },
          target:
            target.scope === 'plate'
              ? { plate: { plateId: text(target.plateId) } }
              : target.scope === 'object'
                ? { object: { objectId: text(target.objectId) } }
                : target.scope === 'part'
                  ? { part: { volumeId: text(target.volumeId) } }
                  : { layerRange: { layerRangeId: text(target.layerRangeId) } },
          overridesJson: text(canonicalStringify(overrides)),
        },
      }));
    }
    return scopedOverrideSnapshot(this.session.project.getSnapshot(), target);
  }

  /** Paint commits through the guarded asynchronous session route. */
  private readonly paintCommits: PaintCommitPort = {
    stroke: (request) => this.submitFacetStroke(request),
    refinement: (request) => this.submitFacetRefinement(request),
    strokes: (label, requests) => this.submitFacetStrokes(label, requests),
  };

  /** One facet stroke as a guarded intent; its refusals and no-op are decided first. */
  private async submitFacetStroke(
    request: FacetStrokeRequest<FacetAnnotationChannel>,
  ): Promise<FacetStrokeCommitResult> {
    this.assertActive();
    if (request.cancellation?.aborted) {
      return { status: 'cancelled', ...(request.cancellation.reason ? { reason: request.cancellation.reason } : {}) };
    }
    if (prepareFacetAnnotationStroke(this.session.commands.context, request) === 'noop') return { status: 'noop' };
    const receipt = await this.executeEditIntent((text) => ({ facetStroke: facetStrokeWire(request, text) }));
    return { status: 'applied', revision: receipt.guard.project.revision, hash: receipt.guard.project.semanticHash };
  }

  /** One refined stroke as measured staged work. */
  private async submitFacetRefinement(
    request: FacetRefinementCommitRequest<FacetAnnotationChannel>,
  ): Promise<FacetStrokeCommitResult> {
    this.assertActive();
    const guard = this.asyncSession.captureGuard();
    const before = this.session.project.getSnapshot();
    const receipt = await this.sessionTransport.executeStaged(
      facetRefinementStagedWork(request, INSTANCE_INPUT_LIMITS),
      {
        guard,
      },
    );
    return receipt.guard.project.revision === before.revision
      ? { status: 'noop' }
      : { status: 'applied', revision: receipt.guard.project.revision, hash: receipt.guard.project.semanticHash };
  }

  /**
   * Strokes as one labelled transaction. Each is applied first to a scratch
   * store from the current state, so it carries the revision and fingerprint it
   * will meet inside the batch and a no-op is left out, exactly as the strokes
   * would have run one after another.
   */
  private async submitFacetStrokes(
    label: string,
    requests: readonly PaintStrokeIntent[],
  ): Promise<{ readonly result: FacetStrokeCommitResult; readonly applied: readonly boolean[] }> {
    this.assertActive();
    const guard = this.asyncSession.captureGuard();
    const before = this.session.project.getSnapshot();
    const scratch = new CommandBus({
      project: new ProjectStore(before.state),
      selection: new SelectionStore(),
      assets: this.assets,
    });
    const text = createIntentTextEncoder();
    const commands: ProjectCommandWire[] = [];
    const applied: boolean[] = [];
    for (const { volumeId, ...request } of requests) {
      const stroke = { ...request, guard: captureFacetAnnotationGuard(scratch, volumeId) };
      const outcome = commitFacetAnnotationStroke(scratch, stroke);
      applied.push(outcome.status === 'applied');
      if (outcome.status !== 'applied') continue;
      commands.push({
        facetStroke: facetStrokeWire(
          { ...stroke, guard: { ...stroke.guard, revision: before.revision + stroke.guard.revision } },
          text,
        ),
      });
    }
    if (commands.length === 0) return { result: { status: 'noop' }, applied };
    const receipt = await this.sessionTransport.transactionIntents(
      { version: PROJECT_INTENT_VERSION, label: text(label), commands },
      { guard },
    );
    return {
      result: { status: 'applied', revision: receipt.guard.project.revision, hash: receipt.guard.project.semanticHash },
      applied,
    };
  }

  /** One captured command as measured staged work, guarded by the session it was read from. */
  private async executeStagedEdit(command: CapturedProjectCommand, guard: AsyncSessionGuard): Promise<void> {
    await this.sessionTransport.executeStaged(singleStagedWork(command), { guard });
  }

  /** One edit command, guarded by the session revision it was read at. */
  private executeEditIntent(
    command: (text: (value: string) => number[]) => ProjectCommandWire,
  ): Promise<TransportAcknowledgement<void>> {
    const guard = this.asyncSession.captureGuard();
    const text = createIntentTextEncoder();
    return this.sessionTransport.executeIntent({ version: PROJECT_INTENT_VERSION, command: command(text) }, { guard });
  }

  /**
   * Colour-painting service bound to this session's history and assets. The
   * caller owns input, cursors, and rendering; every facet mutation still
   * lands as one guarded canonical command.
   */
  createPaintStrokeService(): PaintStrokeService {
    this.assertActive();
    return new PaintStrokeService({ commands: this.session.commands, assets: this.assets, submit: this.paintCommits });
  }

  /**
   * Smart Paint session over the same command bus and assets as manual
   * painting, so an assistant's mask commits through exactly one canonical
   * path and undoes as one entry.
   */
  createAiPaintSession(port: AiPaintPort): AiPaintSession {
    this.assertActive();
    return new AiPaintSession({
      commands: this.session.commands,
      assets: this.assets,
      strokes: this.createPaintStrokeService(),
      port,
    });
  }

  /** Palette projection for paint surfaces; entries carry stable IDs only. */
  getPaintPalette(options: PaintPaletteOptions = {}): PaintPalette {
    this.assertActive();
    return projectPaintPalette(this.session.project.getSnapshot().state, options);
  }

  /** Painted colour facets per volume, for derived overlays and legends. */
  getColorFacetsByVolume(plateId?: PlateId): ReadonlyMap<VolumeId, readonly TriangleAssignments<FilamentId>[]> {
    return this.getFacetsByVolume('color', plateId) as ReadonlyMap<
      VolumeId,
      readonly TriangleAssignments<FilamentId>[]
    >;
  }

  /** Painted facets of one channel per volume, for derived overlays. */
  getFacetsByVolume(
    channel: FacetAnnotationChannel,
    plateId?: PlateId,
  ): ReadonlyMap<VolumeId, readonly TriangleAssignments<JsonValue>[]> {
    this.assertActive();
    const state = this.session.project.getSnapshot().state;
    const facets = new Map<VolumeId, readonly TriangleAssignments<JsonValue>[]>();
    for (const plate of state.plates) {
      if (plateId && plate.id !== plateId) continue;
      for (const object of plate.objects) {
        for (const volume of object.volumes) {
          const assignments = volume.annotations[channel];
          if (assignments.length === 0) continue;
          facets.set(volume.id, cloneJson(assignments) as TriangleAssignments<JsonValue>[]);
        }
      }
    }
    return facets;
  }

  /** Sparse roots plus optional refined leaves for reopen-safe derived overlays. */
  getFacetOverlayByVolume(
    channel: FacetAnnotationChannel,
    plateId?: PlateId,
  ): ReadonlyMap<
    VolumeId,
    {
      readonly assignments: readonly TriangleAssignments<JsonValue>[];
      readonly refinement?: FacetRefinementEncoding;
      readonly topologyRevision: number;
      readonly triangleCount: number;
    }
  > {
    this.assertActive();
    const state = this.session.project.getSnapshot().state;
    const facets = new Map<
      VolumeId,
      {
        readonly assignments: readonly TriangleAssignments<JsonValue>[];
        readonly refinement?: FacetRefinementEncoding;
        readonly topologyRevision: number;
        readonly triangleCount: number;
      }
    >();
    for (const plate of state.plates) {
      if (plateId && plate.id !== plateId) continue;
      for (const object of plate.objects) {
        for (const volume of object.volumes) {
          const assignments = volume.annotations[channel] as TriangleAssignments<JsonValue>[];
          const refinement = volume.annotations.refinement?.[channel] as FacetRefinementEncoding | undefined;
          if (assignments.length === 0 && !refinement) continue;
          facets.set(volume.id, {
            assignments: cloneJson(assignments),
            ...(refinement ? { refinement: cloneJson(refinement) } : {}),
            topologyRevision: volume.source.topologyRevision,
            triangleCount: volume.source.triangleCount,
          });
        }
      }
    }
    return facets;
  }

  /**
   * Whether any object slices with wave overhangs on, resolving each object's
   * project → plate → object → part/height-range chain the way the engine does.
   */
  usesWaveOverhangs(): boolean {
    this.assertActive();
    return projectUsesWaveOverhangs(this.session.project.getSnapshot().state);
  }

  /**
   * Active-plate wave context: 0-based physical toolhead indices used by
   * printable objects on the active plate (plus `wall_filament` overrides and
   * constituent physical heads of mixed filaments), and whether non-project
   * scopes turn wave overhangs on while the project switch is off.
   */
  getWavePlateContext(): { readonly activeToolheads: readonly number[]; readonly hasScopedWaveOverrides: boolean } {
    this.assertActive();
    const state = this.session.project.getSnapshot().state;
    const plate = state.plates.find((candidate) => candidate.id === state.activePlateId);
    const tools = new Set<number>();
    const physicalById = new Map<string, number>();
    for (const filament of state.filaments.physical) {
      physicalById.set(filament.id, filament.toolId);
    }
    const mixedById = new Map<string, number[]>();
    for (const mixed of state.filaments.mixed) {
      const ids: number[] = [];
      for (const component of mixed.components) {
        const toolId = physicalById.get(component.filamentId);
        if (toolId !== undefined) ids.push(toolId);
      }
      if (ids.length > 0) mixedById.set(mixed.id, ids);
    }
    const addFilament = (id: string | undefined) => {
      if (!id) return;
      const phys = physicalById.get(id);
      if (phys !== undefined) {
        tools.add(phys);
        return;
      }
      const constituents = mixedById.get(id);
      if (constituents) {
        for (const tId of constituents) tools.add(tId);
      }
    };
    const addWallFilament = (cfg: ConfigMap | undefined) => {
      if (!cfg || !Object.hasOwn(cfg, 'wall_filament')) return;
      const raw = cfg.wall_filament;
      const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : NaN;
      if (Number.isInteger(n) && n >= 1) tools.add(n - 1);
    };
    addWallFilament(state.config);
    if (plate) {
      addWallFilament(plate.config);
      for (const obj of plate.objects) {
        if (!obj.instances.some((inst) => inst.printable)) continue;
        addFilament(obj.filamentId);
        addWallFilament(obj.config);
        for (const vol of obj.volumes) {
          if (vol.role === 'model') {
            const eff = vol.filamentId ?? obj.filamentId;
            if (eff) addFilament(eff);
            else tools.add(0);
            for (const assignment of vol.annotations.color) addFilament(assignment.value);
            if (vol.annotations.refinement?.color) {
              visitFacetRefinementAssignedValues(vol.annotations.refinement.color, (id) => addFilament(id));
            }
          } else if (vol.role === 'parameter-modifier') {
            addFilament(vol.filamentId);
          }
          addWallFilament(vol.config);
        }
        for (const range of obj.layerRanges) {
          addFilament(range.filamentId);
          addWallFilament(range.config);
        }
      }
    }
    const activeToolheads = tools.size > 0 ? [...tools].sort((a, b) => a - b) : [0];
    return {
      activeToolheads,
      hasScopedWaveOverrides: hasScopedWaveOverrides(state),
    };
  }

  /** Return a caller-safe snapshot without exposing the canonical ProjectState. */
  getSlicingConfiguration(): CanonicalSlicingConfiguration {
    this.assertActive();
    const state = this.session.project.getSnapshot().state;
    return deepFreeze(
      cloneJson({
        printer: state.printer,
        config: state.settingsBaseConfig ?? state.config,
        ...(state.settingsOverrides !== undefined ? { settingsOverrides: state.settingsOverrides } : {}),
        filaments: state.filaments,
      }),
    ) as CanonicalSlicingConfiguration;
  }

  /**
   * Apply a profile as one reversible command. Omitting settingsOverrides
   * preserves the canonical explicit map and overlays it on config; including
   * a complete map deliberately replaces it. Opening/importing never calls
   * this method. No bed shape is inferred from the render mapping.
   */
  setSlicingConfiguration(configuration: CanonicalSlicingConfiguration): void {
    this.assertActive();
    const next = this.nextSlicingState(configuration);
    if (next) this.session.execute(new ReplaceProjectCommand(next, 'Update slicing configuration'));
  }

  /**
   * {@link setSlicingConfiguration} through the guarded asynchronous session
   * route: the next state commits as staged project replacement, so a
   * configuration of any size travels as measured staged work.
   */
  async applySlicingConfiguration(configuration: CanonicalSlicingConfiguration): Promise<void> {
    this.assertActive();
    const guard = this.asyncSession.captureGuard();
    const next = this.nextSlicingState(configuration);
    if (!next) return;
    await this.executeStagedEdit(
      captureReplaceProjectCommand(next, 'Update slicing configuration', STATE_INPUT_LIMITS),
      guard,
    );
  }

  /** The validated state a slicing configuration leads to, or nothing when it is the current one. */
  private nextSlicingState(configuration: CanonicalSlicingConfiguration): ProjectState | undefined {
    return nextSlicingState(this.session.project.getSnapshot().state, configuration, this.autoPairPolicy());
  }

  importBufferGeometry(
    geometry: THREE.BufferGeometry,
    options: ImportBufferGeometryOptions = {},
  ): ImportedCanonicalModel {
    this.assertActive();
    const prepared = this.prepareGeometryObject(geometry, options);
    this.session.execute(new AddObjectWithAssetCommand(prepared.plateId, prepared.object, prepared.asset));
    return prepared.result;
  }

  /**
   * {@link importBufferGeometry} through the guarded asynchronous session
   * route: the new object and its mesh bytes commit as measured staged work.
   */
  async importGeometry(
    geometry: THREE.BufferGeometry,
    options: ImportBufferGeometryOptions = {},
  ): Promise<ImportedCanonicalModel> {
    this.assertActive();
    const guard = this.asyncSession.captureGuard();
    const prepared = this.prepareGeometryObject(geometry, options);
    await this.executeStagedEdit(
      captureAddObjectWithAssetCommand(prepared.plateId, prepared.object, prepared.asset, MESH_INPUT_LIMITS),
      guard,
    );
    return prepared.result;
  }

  /** One mesh as a new object on a plate, its asset deduplicated against the project's. */
  private prepareGeometryObject(
    geometry: THREE.BufferGeometry,
    options: ImportBufferGeometryOptions,
  ): { plateId: PlateId; object: ProjectObject; asset: AssetPayload; result: ImportedCanonicalModel } {
    const state = this.session.project.getSnapshot().state;
    const plateId = options.plateId ?? state.activePlateId;
    const plate = findPlate(state, plateId);
    if (!plate) throw new Error(`Unknown plate ${plateId}`);
    const transform = cloneAndValidateTransform(options.transform ?? identityTransform());
    const mesh = extractTriangleMesh(geometry);
    const sourceFilename = boundedFilename(options.sourceFilename);
    const modelName = boundedName(
      options.name ?? geometry.name,
      nextAvailableName(
        'Model',
        plate.objects.map((object) => object.name),
      ),
    );
    const staged = encodeIndexedMeshAsset({
      id: STAGING_ASSET_ID,
      positions: mesh.positions,
      indices: mesh.indices,
    });
    const duplicate = findReusableMeshAsset(this.assets.list(), staged);
    const asset = duplicate
      ? reusableMeshAsset(duplicate, staged)
      : encodeIndexedMeshAsset({
          id: this.options.idSource.next('asset'),
          positions: mesh.positions,
          indices: mesh.indices,
          sourceFilename,
          provenance: { source: 'import', importedAt: readClock(this.options.clock) },
        });
    const objectId = this.options.idSource.next('object');
    const volumeId = this.options.idSource.next('volume');
    const instanceId = this.options.idSource.next('instance');
    const triangleCount = asset.descriptor.mesh?.triangleCount;
    if (triangleCount === undefined) throw new Error('Canonical mesh asset has no topology descriptor');
    const object: ProjectObject = {
      id: objectId,
      name: modelName,
      config: {},
      volumes: [
        {
          id: volumeId,
          name: modelName,
          role: 'model',
          source: {
            assetId: asset.descriptor.id,
            topologyRevision: 0,
            triangleCount,
          },
          transform: identityTransform(),
          config: {},
          annotations: emptyFacetAnnotations(),
        },
      ],
      instances: [
        {
          id: instanceId,
          name: modelName,
          transform,
          printable: true,
        },
      ],
      layerRanges: [],
    };
    return {
      plateId,
      object,
      asset,
      result: Object.freeze({
        plateId,
        objectId,
        volumeId,
        instanceId,
        assetId: asset.descriptor.id,
        reusedAsset: Boolean(duplicate),
      }),
    };
  }

  /** Replace canonical selection with any independently selectable Objects-tree entities. */
  setObjectsTreeSelection(
    refs: readonly ObjectTreeEntityRef[],
    primary: ObjectTreeEntityRef | undefined = refs.at(-1),
  ): void {
    this.assertActive();
    const state = this.session.project.getSnapshot().state;
    for (const ref of refs) assertObjectsTreeEntityExists(state, ref);
    if (primary) assertObjectsTreeEntityExists(state, primary);
    this.session.selection.set(
      refs.map((ref) => ({ ...ref })),
      primary ? { ...primary } : undefined,
    );
  }

  /** Compatibility alias for callers that treat the complete tree as the Objects selection. */
  setObjectSelection(
    refs: readonly ObjectTreeEntityRef[],
    primary: ObjectTreeEntityRef | undefined = refs.at(-1),
  ): void {
    this.setObjectsTreeSelection(refs, primary);
  }

  selectPlate(plateId: PlateId): void {
    this.setObjectsTreeSelection([{ kind: 'plate', id: plateId }]);
  }

  selectObject(objectId: ObjectId): void {
    this.setObjectsTreeSelection([{ kind: 'object', id: objectId }]);
  }

  selectVolume(volumeId: VolumeId): void {
    this.setObjectsTreeSelection([{ kind: 'volume', id: volumeId }]);
  }

  selectInstance(instanceId: InstanceId): void {
    this.setObjectsTreeSelection([{ kind: 'instance', id: instanceId }]);
  }

  selectLayerRange(layerRangeId: LayerRangeId): void {
    this.setObjectsTreeSelection([{ kind: 'layer-range', id: layerRangeId }]);
  }

  async renameObject(objectId: ObjectId, name: string): Promise<void> {
    this.assertActive();
    const guard = this.asyncSession.captureGuard();
    const text = createIntentTextEncoder();
    if (!findObject(this.session.project.getSnapshot().state, objectId)) throw new Error(`Unknown object ${objectId}`);
    await this.sessionTransport.executeIntent(
      {
        version: PROJECT_INTENT_VERSION,
        command: {
          renameObject: {
            objectId: text(objectId),
            name: text(requireBoundedText(name, 'Object name', MAX_UI_NAME_LENGTH)),
          },
        },
      },
      { guard },
    );
  }

  async renameVolume(volumeId: VolumeId, name: string): Promise<void> {
    this.assertActive();
    const guard = this.asyncSession.captureGuard();
    const text = createIntentTextEncoder();
    if (!findVolume(this.session.project.getSnapshot().state, volumeId)) throw new Error(`Unknown volume ${volumeId}`);
    await this.sessionTransport.executeIntent(
      {
        version: PROJECT_INTENT_VERSION,
        command: {
          renameVolume: {
            volumeId: text(volumeId),
            name: text(requireBoundedText(name, 'Volume name', MAX_UI_NAME_LENGTH)),
          },
        },
      },
      { guard },
    );
  }

  clearSelection(): void {
    this.assertActive();
    this.session.selection.clear();
  }

  /**
   * Delete exactly one placement. Canonical objects may not be left with zero
   * placements, so deleting their final instance removes the owning object as
   * the same single history boundary.
   */
  async deleteInstance(instanceId: InstanceId): Promise<CanonicalInstanceDeletionSummary> {
    this.assertActive();
    const guard = this.asyncSession.captureGuard();
    const text = createIntentTextEncoder();
    const found = findInstance(this.session.project.getSnapshot().state, instanceId);
    if (!found) throw new Error(`Unknown instance ${instanceId}`);
    const objectId = found.object.id;
    const scope = found.object.instances.length === 1 ? 'object' : 'instance';
    await this.sessionTransport.executeIntent(
      {
        version: PROJECT_INTENT_VERSION,
        command:
          scope === 'object'
            ? { deleteObject: { objectId: text(objectId) } }
            : { deleteInstance: { instanceId: text(instanceId) } },
      },
      { guard },
    );
    return Object.freeze({ scope, instanceId, objectId }) as CanonicalInstanceDeletionSummary;
  }

  /**
   * Include or exclude one placement from the print (P2.2).
   *
   * The engine honours this itself — the archive carries `printable="0"` and the
   * slicer skips the instance — so this only has to write the flag and let the
   * usual guarded command carry it. Each instance is its own history entry
   * because each is its own decision.
   */
  async setInstancePrintable(instanceIds: readonly InstanceId[], printable: boolean): Promise<number> {
    this.assertActive();
    let guard = this.asyncSession.captureGuard();
    const state = this.session.project.getSnapshot().state;
    // Validate and capture every target before the first queued edit. Keep the
    // existing per-instance undo boundaries, chaining only our actual receipts.
    const intents = [...new Set(instanceIds)].flatMap((instanceId) => {
      const found = findInstance(state, instanceId);
      if (!found) throw new Error(`Unknown instance ${instanceId}`);
      if (found.instance.printable === printable) return [];
      const text = createIntentTextEncoder();
      return [
        {
          version: PROJECT_INTENT_VERSION,
          command: {
            setInstancePrintable: { instanceId: text(instanceId), printable },
          },
        },
      ];
    });
    let changed = 0;
    try {
      for (const intent of intents) {
        const receipt = await this.sessionTransport.executeIntent(intent, { guard });
        guard = receipt.guard;
        changed += 1;
      }
    } catch (error) {
      if (error instanceof ProjectReceiptUnavailableError && error.changed) changed += 1;
      if (changed > 0) throw new CanonicalPartialPrintabilityError(changed, error);
      throw error;
    }
    return changed;
  }

  /** Whether every named placement is currently included in the print. */
  areInstancesPrintable(instanceIds: readonly InstanceId[]): boolean {
    this.assertActive();
    const state = this.session.project.getSnapshot().state;
    return instanceIds.every((instanceId) => findInstance(state, instanceId)?.instance.printable !== false);
  }

  /**
   * Delete every selected object and instance (upgrading to `deleteObject`
   * whenever all instances of an object are selected). Single deletions emit
   * one intent; multi-selections commit as an atomic undoable transaction.
   * Non-model selections (e.g. only a plate) are a no-op.
   */
  async deleteSelectedInstance(): Promise<CanonicalInstanceDeletionSummary | undefined> {
    this.assertActive();
    const selection = this.session.selection.getSnapshot();
    const state = this.session.project.getSnapshot().state;

    const selectedObjectIds: ObjectId[] = [];
    const selectedObjectSet = new Set<ObjectId>();
    const selectedInstanceIds: InstanceId[] = [];
    const selectedInstanceSet = new Set<InstanceId>();

    for (const ref of selection.refs) {
      if (ref.kind === 'object' && !selectedObjectSet.has(ref.id)) {
        selectedObjectSet.add(ref.id);
        selectedObjectIds.push(ref.id);
      } else if (ref.kind === 'instance' && !selectedInstanceSet.has(ref.id)) {
        selectedInstanceSet.add(ref.id);
        selectedInstanceIds.push(ref.id);
      }
    }

    if (selectedObjectIds.length === 0 && selectedInstanceIds.length === 0) return undefined;

    // Fast path: single selected instance preserves exact single-deletion behavior.
    if (selectedObjectIds.length === 0 && selectedInstanceIds.length === 1) {
      return this.deleteInstance(selectedInstanceIds[0]!);
    }

    const text = createIntentTextEncoder();
    const commands: Array<{ deleteObject: { objectId: number[] } } | { deleteInstance: { instanceId: number[] } }> = [];
    const deletedObjectIds = new Set<ObjectId>();
    let firstObjectId: ObjectId | undefined;
    let firstInstanceId: InstanceId | undefined;
    let deletedAnyObject = false;

    for (const objectId of selectedObjectIds) {
      const found = findObject(state, objectId);
      if (!found || deletedObjectIds.has(objectId)) continue;
      deletedObjectIds.add(objectId);
      deletedAnyObject = true;
      firstObjectId ??= objectId;
      firstInstanceId ??= found.object.instances[0]?.id;
      commands.push({ deleteObject: { objectId: text(objectId) } });
    }

    const instancesByObject = new Map<ObjectId, { total: number; ids: InstanceId[] }>();
    for (const instanceId of selectedInstanceIds) {
      const found = findInstance(state, instanceId);
      if (!found) continue;
      const objectId = found.object.id;
      if (deletedObjectIds.has(objectId)) continue;
      let group = instancesByObject.get(objectId);
      if (!group) {
        group = { total: found.object.instances.length, ids: [] };
        instancesByObject.set(objectId, group);
      }
      group.ids.push(instanceId);
    }

    for (const [objectId, group] of instancesByObject) {
      if (group.ids.length >= group.total) {
        if (!deletedObjectIds.has(objectId)) {
          deletedObjectIds.add(objectId);
          deletedAnyObject = true;
          firstObjectId ??= objectId;
          firstInstanceId ??= group.ids[0];
          commands.push({ deleteObject: { objectId: text(objectId) } });
        }
      } else {
        for (const instanceId of group.ids) {
          firstObjectId ??= objectId;
          firstInstanceId ??= instanceId;
          commands.push({ deleteInstance: { instanceId: text(instanceId) } });
        }
      }
    }

    if (commands.length === 0 || !firstObjectId || !firstInstanceId) return undefined;

    let guard = this.asyncSession.captureGuard();
    const scope = deletedAnyObject ? 'object' : 'instance';
    if (commands.length === 1) {
      await this.sessionTransport.executeIntent({ version: PROJECT_INTENT_VERSION, command: commands[0]! }, { guard });
      return Object.freeze({
        scope,
        instanceId: firstInstanceId,
        objectId: firstObjectId,
      }) as CanonicalInstanceDeletionSummary;
    }

    const label = text('Delete selected models');
    for (let i = 0; i < commands.length; i += 64) {
      const chunk = commands.slice(i, i + 64);
      const receipt = await this.sessionTransport.transactionIntents(
        { version: PROJECT_INTENT_VERSION, label, commands: chunk },
        { guard },
      );
      guard = receipt.guard;
    }
    return Object.freeze({
      scope,
      instanceId: firstInstanceId,
      objectId: firstObjectId,
      count: commands.length,
    }) as CanonicalInstanceDeletionSummary;
  }

  /** Delete every model on the active plate (or specified plate) in one atomic reversible command. */
  async deleteAllObjectsOnPlate(plateId?: PlateId): Promise<number> {
    this.assertActive();
    const guard = this.asyncSession.captureGuard();
    const state = this.session.project.getSnapshot().state;
    const targetPlateId = plateId ?? state.activePlateId;
    const plate = state.plates.find((p) => p.id === targetPlateId);
    if (!plate || plate.objects.length === 0) return 0;
    const count = plate.objects.length;
    await this.sessionTransport.executeIntent(
      {
        version: PROJECT_INTENT_VERSION,
        command: { deletePlateObjects: { plateId: createIntentTextEncoder()(targetPlateId) } },
      },
      { guard },
    );
    return count;
  }

  /** Move a complete object without changing its plate-local transforms or active plate. */
  async moveObjectToPlate(objectId: ObjectId, destinationPlateId: PlateId): Promise<void> {
    this.assertActive();
    const guard = this.asyncSession.captureGuard();
    const text = createIntentTextEncoder();
    await this.sessionTransport.executeIntent(
      {
        version: PROJECT_INTENT_VERSION,
        command: { moveObjectToPlate: { objectId: text(objectId), destinationPlateId: text(destinationPlateId) } },
      },
      { guard },
    );
  }

  /** Duplicate only the primary selected placement, retaining its object and immutable assets. */
  async duplicateSelectedInstance(): Promise<CanonicalInstanceDuplicationSummary | undefined> {
    this.assertActive();
    const guard = this.asyncSession.captureGuard();
    const primary = this.session.selection.getSnapshot().primary;
    if (primary?.kind !== 'instance') return undefined;
    const found = findInstance(this.session.project.getSnapshot().state, primary.id);
    if (!found) throw new Error(`Unknown selected instance ${primary.id}`);
    const instanceId = this.options.idSource.next('instance');
    const instance = {
      id: instanceId,
      ...(found.instance.name !== undefined ? { name: found.instance.name } : {}),
      transform: cloneAndValidateTransform(found.instance.transform),
      printable: found.instance.printable,
      // captureInstanceCommand makes the bounded owned copy below.
      ...(found.instance.extensionData ? { extensionData: found.instance.extensionData } : {}),
    };
    const result = Object.freeze({
      sourceInstanceId: primary.id,
      plateId: found.plate.id,
      objectId: found.object.id,
      instanceId,
      name: instance.name ?? found.object.name,
      printable: found.plate.printable && instance.printable,
      transform: freezeTransform(instance.transform),
    });
    await this.sessionTransport.executeStaged(
      singleStagedWork(captureInstanceCommand(found.object.id, instance, undefined, INSTANCE_INPUT_LIMITS)),
      { guard },
    );
    return result;
  }

  /**
   * Duplicate the independently editable object graph owning the primary
   * object/instance selection. Mesh assets remain shared and every editable
   * entity receives a fresh injected stable ID.
   */
  async duplicateSelectedObject(): Promise<CanonicalObjectDuplicationSummary | undefined> {
    this.assertActive();
    const guard = this.asyncSession.captureGuard();
    const text = createIntentTextEncoder();
    const state = this.session.project.getSnapshot().state;
    const primary = this.session.selection.getSnapshot().primary;
    const selected =
      primary?.kind === 'object'
        ? findObject(state, primary.id)
        : primary?.kind === 'instance'
          ? findInstance(state, primary.id)
          : undefined;
    if (!selected) return undefined;
    const sourceObject = selected.object;
    const objectId = this.options.idSource.next('object');
    const volumeIds = sourceObject.volumes.map(() => this.options.idSource.next('volume'));
    const instanceIds = sourceObject.instances.map(() => this.options.idSource.next('instance'));
    const layerRangeIds = sourceObject.layerRanges.map(() => this.options.idSource.next('layer-range'));
    const primaryInstanceId = instanceIds[0];
    // Capture the command's result before queueing. A held acknowledgement must
    // never turn a later rename/move/deletion into this operation's result.
    const result = Object.freeze({
      sourceObjectId: sourceObject.id,
      plateId: selected.plate.id,
      objectId,
      name: `${sourceObject.name} copy`,
      volumeIds: Object.freeze([...volumeIds]),
      instanceIds: Object.freeze([...instanceIds]),
      layerRangeIds: Object.freeze([...layerRangeIds]),
      ...(primaryInstanceId ? { primaryInstanceId } : {}),
    });
    await this.sessionTransport.executeIntent(
      {
        version: PROJECT_INTENT_VERSION,
        command: {
          duplicateObject: {
            sourceObjectId: text(sourceObject.id),
            ids: {
              objectId: text(objectId),
              volumeIds: volumeIds.map(text),
              instanceIds: instanceIds.map(text),
              layerRangeIds: layerRangeIds.map(text),
            },
            destinationPlateId: { absent: {} },
            name: { absent: {} },
          },
        },
      },
      { guard },
    );
    return result;
  }

  /** Check if the clipboard contains a copied/cut canonical object. */
  hasClipboard(): boolean {
    return this.clipboard !== undefined;
  }

  /** Copy the selected model/instance and its referenced assets to the clipboard. */
  copySelectedObject(): { objectId: ObjectId; name: string } | undefined {
    this.assertActive();
    const state = this.session.project.getSnapshot().state;
    const primary = this.session.selection.getSnapshot().primary;
    const selected =
      primary?.kind === 'object'
        ? findObject(state, primary.id)
        : primary?.kind === 'instance'
          ? findInstance(state, primary.id)
          : undefined;
    if (!selected) return undefined;
    const sourceObject = selected.object;
    const assets = this.assets.captureSelection(objectAssetIds(sourceObject), CLIPBOARD_ASSET_LIMITS);
    this.clipboard = Object.freeze({
      // Retain this immutable subtree and its byte dependencies, never a whole
      // project/asset rollback version or a mutable serialized byte copy.
      object: sourceObject,
      assets,
    });
    return { objectId: sourceObject.id, name: sourceObject.name };
  }

  /** Cut the selected model: copies it to clipboard and removes it in one undoable command. */
  async cutSelectedObject(): Promise<CanonicalInstanceDeletionSummary | undefined> {
    this.assertActive();
    const copied = this.copySelectedObject();
    if (!copied) return undefined;
    const primary = this.session.selection.getSnapshot().primary;
    return primary?.kind === 'instance' ? this.deleteInstance(primary.id) : undefined;
  }

  /** Paste the object currently in clipboard onto the active plate with fresh stable IDs. */
  async pasteClipboard(
    options: { destinationPlateId?: PlateId } = {},
  ): Promise<{ objectId: ObjectId; name: string } | undefined> {
    this.assertActive();
    const guard = this.asyncSession.captureGuard();
    if (!this.clipboard) return undefined;
    const { object: sourceObject, assets } = this.clipboard;
    const objectId = this.options.idSource.next('object');
    const volumeIds = sourceObject.volumes.map(() => this.options.idSource.next('volume'));
    const instanceIds = sourceObject.instances.map(() => this.options.idSource.next('instance'));
    const layerRangeIds = sourceObject.layerRanges.map(() => this.options.idSource.next('layer-range'));

    const result = Object.freeze({ objectId, name: `${sourceObject.name} copy` });
    await this.sessionTransport.executeStaged(
      singleStagedWork(
        captureClipboardPasteCommand(
          sourceObject,
          {
            objectId,
            volumeIds,
            instanceIds,
            layerRangeIds,
          },
          options.destinationPlateId,
          this.assets,
          assets,
          INSTANCE_INPUT_LIMITS,
        ),
      ),
      { guard },
    );
    return result;
  }

  /**
   * Capture the exact canonical object and every placement that a live
   * Split-to-Objects request will replace. The returned guard must be reviewed
   * by a composition-root confirmation surface and submitted unchanged.
   */
  getSplitToObjectsConfirmation(): CanonicalSplitToObjectsConfirmation {
    this.assertActive();
    const project = this.session.project.getSnapshot();
    const selection = this.session.selection.getSnapshot();
    const primary = selection.primary;
    if (primary?.kind !== 'instance') {
      throw new Error('Split to Objects requires a primary selected model instance');
    }
    const source = splitSourceOf(project.state, primary.id, 'objects', this.splitToObjectsSynchronousTriangleLimit);
    return deepFreeze({
      guard: {
        expectedRevision: project.revision,
        sourceHash: project.hash,
        selectionFingerprint: canonicalStringify(selection),
        plateId: source.plateId,
        objectId: source.objectId,
        primaryInstanceId: primary.id,
      },
      objectName: source.objectName,
      strategy: source.strategy,
      volumeCount: source.volumeIds.length,
      triangleCount: source.triangleCount,
      affectedInstanceIds: [...source.instanceIds],
    });
  }

  /**
   * Commit the previously confirmed scope as one undo boundary.
   *
   * Existing multi-volume objects take the metadata-only promotion path.
   * Single-volume objects first stage bounded shared-edge connectivity and
   * immutable component assets without mutation, then atomically install and
   * promote them through the pinned command transaction.
   */
  async splitSelectedToObjects(guard: CanonicalSplitToObjectsGuard): Promise<CanonicalSplitToObjectsResult> {
    this.assertActive();
    const sessionGuard = this.asyncSession.captureGuard();
    const project = this.session.project.getSnapshot();
    const selection = this.session.selection.getSnapshot();
    if (
      !Number.isSafeInteger(guard.expectedRevision) ||
      guard.expectedRevision < 0 ||
      project.revision !== guard.expectedRevision ||
      project.hash !== guard.sourceHash ||
      canonicalStringify(selection) !== guard.selectionFingerprint
    ) {
      throw new StaleCanonicalSplitToObjectsError();
    }
    const primary = selection.primary;
    if (primary?.kind !== 'instance' || primary.id !== guard.primaryInstanceId) {
      throw new StaleCanonicalSplitToObjectsError();
    }
    const found = findInstance(project.state, primary.id);
    if (!found || found.plate.id !== guard.plateId || found.object.id !== guard.objectId) {
      throw new StaleCanonicalSplitToObjectsError();
    }
    const sourceObject = found.object;
    assertSplitToObjectsSource(sourceObject, this.splitToObjectsSynchronousTriangleLimit);

    if (sourceObject.volumes.length > 1) {
      const identities = this.allocateSeparatedObjectIdentities(
        sourceObject.volumes.map((volume) => volume.id),
        sourceObject.instances.length,
      );
      new SeparateObjectVolumesCommand(captureObjectVolumeSeparationGuard(project.state, sourceObject.id), identities);
      const text = createIntentTextEncoder();
      await this.sessionTransport.executeIntent(
        {
          version: PROJECT_INTENT_VERSION,
          command: {
            separateObjectVolumes: {
              guard: { sourceRevision: project.revision, sourceHash: text(project.hash) },
              objectId: text(sourceObject.id),
              identities: identities.map((identity) => ({
                sourceVolumeId: text(identity.sourceVolumeId),
                objectId: text(identity.objectId),
                instanceIds: identity.instanceIds.map(text),
              })),
            },
          },
        },
        { guard: sessionGuard },
      );
      return splitToObjectsResult(sourceObject.id, 'existing-volumes', identities, []);
    }

    const split = prepareVolumeSplit(project.state, this.assets, sourceObject.volumes[0].id);
    const { volumeIds, assetIds } = this.drawVolumeSplitIds(split);
    const parts = split.parts(project.state, this.assets, volumeIds, assetIds);
    const refreshed = this.session.project.getSnapshot();
    if (
      refreshed.revision !== guard.expectedRevision ||
      refreshed.hash !== guard.sourceHash ||
      canonicalStringify(this.session.selection.getSnapshot()) !== guard.selectionFingerprint
    ) {
      throw new StaleCanonicalSplitToObjectsError();
    }
    const identities = this.allocateSeparatedObjectIdentities(
      parts.map((part) => part.volumeId),
      sourceObject.instances.length,
    );
    await this.sessionTransport.executeStaged(split.work(parts, identities, MESH_INPUT_LIMITS), {
      guard: sessionGuard,
    });
    return splitToObjectsResult(sourceObject.id, 'connected-components', identities, parts);
  }

  /**
   * Split the selected instance's source volume into individual parts (volumes)
   * within the same object.
   */
  async splitSelectedToParts(): Promise<{ partCount: number; objectName: string }> {
    this.assertActive();
    const sessionGuard = this.asyncSession.captureGuard();
    const project = this.session.project.getSnapshot();
    const selection = this.session.selection.getSnapshot();
    const primary = selection.primary;
    if (primary?.kind !== 'instance') {
      throw new Error('Split to Parts requires an instance selection');
    }
    const source = splitSourceOf(project.state, primary.id, 'parts', this.splitToObjectsSynchronousTriangleLimit);
    const split = prepareVolumeSplit(project.state, this.assets, source.volumeIds[0]);
    const { volumeIds, assetIds } = this.drawVolumeSplitIds(split);
    const parts = split.parts(project.state, this.assets, volumeIds, assetIds);
    await this.sessionTransport.executeStaged(split.work(parts, undefined, MESH_INPUT_LIMITS), {
      guard: sessionGuard,
    });
    return {
      partCount: parts.length,
      objectName: source.objectName,
    };
  }

  /**
   * Add a primitive helper volume (parameter-modifier, support-enforcer, support-blocker, negative-volume)
   * to the selected object.
   */
  async addHelperVolume(
    role: VolumeRole,
    sizeMm = 10,
  ): Promise<{ volumeId: VolumeId; objectId: ObjectId; role: VolumeRole }> {
    this.assertActive();
    const sessionGuard = this.asyncSession.captureGuard();
    const project = this.session.project.getSnapshot();
    const selection = this.session.selection.getSnapshot();
    const primary = selection.primary;
    if (!primary) {
      throw new Error('Adding a volume requires a selected object or instance');
    }
    let targetObject: ProjectObject | undefined;
    if (primary.kind === 'instance') {
      const found = findInstance(project.state, primary.id);
      if (found) targetObject = found.object;
    } else if (primary.kind === 'object') {
      const found = findObject(project.state, primary.id);
      if (found) targetObject = found.object;
    } else if (primary.kind === 'volume') {
      const found = findVolume(project.state, primary.id);
      if (found) targetObject = found.object;
    }
    if (!targetObject) {
      throw new Error('Target object not found for adding volume');
    }

    const cube = createPrimitiveCubeGeometry(sizeMm);
    const assetId = this.options.idSource.next('asset');
    const volumeId = this.options.idSource.next('volume');
    const roleNames: Record<VolumeRole, string> = {
      'parameter-modifier': 'Modifier',
      'support-enforcer': 'Support Enforcer',
      'support-blocker': 'Support Blocker',
      'negative-volume': 'Negative Volume',
      model: 'Part',
    };
    const roleName = roleNames[role] ?? 'Volume';
    const volumeCount = targetObject.volumes.filter((v) => v.role === role).length + 1;
    const asset = encodeIndexedMeshAsset({
      id: assetId,
      positions: cube.positions,
      indices: cube.indices,
    });
    const volume: ProjectVolume = {
      id: volumeId,
      name: `${roleName} ${volumeCount}`,
      role,
      source: {
        assetId,
        topologyRevision: 0,
        triangleCount: cube.indices.length / 3,
      },
      transform: identityTransform(),
      config: {},
      annotations: emptyFacetAnnotations(0),
    };

    await this.sessionTransport.executeStaged(
      singleStagedWork(captureAddVolumeCommand(targetObject.id, volume, asset, MESH_INPUT_LIMITS)),
      { guard: sessionGuard },
    );
    return { volumeId, objectId: targetObject.id, role };
  }

  /**
   * Add a magnet cavity (negative volume) to the selected object.
   */
  async addMagnetHole(specInput?: Partial<MagnetSpec>): Promise<{ volumeId: VolumeId; objectId: ObjectId }> {
    this.assertActive();
    const sessionGuard = this.asyncSession.captureGuard();
    const project = this.session.project.getSnapshot();
    const selection = this.session.selection.getSnapshot();
    const primary = selection.primary;
    if (!primary) {
      throw new Error('Adding a magnet hole requires a selected object or instance');
    }
    let targetObject: ProjectObject | undefined;
    if (primary.kind === 'instance') {
      const found = findInstance(project.state, primary.id);
      if (found) targetObject = found.object;
    } else if (primary.kind === 'object') {
      const found = findObject(project.state, primary.id);
      if (found) targetObject = found.object;
    } else if (primary.kind === 'volume') {
      const found = findVolume(project.state, primary.id);
      if (found) targetObject = found.object;
    }
    if (!targetObject) {
      throw new Error('Target object not found for adding magnet hole');
    }

    const spec: MagnetSpec = {
      count: 1,
      shape: MagnetShape.DISC,
      diameterMm: 6,
      discHeightMm: 3,
      clearanceMm: 0.2,
      ...specInput,
    };

    const [cw, cd, ch] = MagnetOp.cavityDims(spec);
    let geom: { positions: number[]; indices: number[] };
    if (spec.shape === MagnetShape.DISC) {
      geom = createPrimitiveCylinderGeometry(cw / 2, ch);
    } else {
      geom = createPrimitiveCubeGeometry(Math.max(cw, cd, ch));
    }

    const assetId = this.options.idSource.next('asset');
    const volumeId = this.options.idSource.next('volume');
    const asset = encodeIndexedMeshAsset({
      id: assetId,
      positions: geom.positions,
      indices: geom.indices,
    });

    const volume: ProjectVolume = {
      id: volumeId,
      name: 'Magnet Hole',
      role: 'negative-volume',
      source: {
        assetId,
        topologyRevision: 0,
        triangleCount: geom.indices.length / 3,
      },
      transform: identityTransform(),
      config: {},
      annotations: emptyFacetAnnotations(0),
    };

    await this.sessionTransport.executeStaged(
      singleStagedWork(captureAddVolumeCommand(targetObject.id, volume, asset, MESH_INPUT_LIMITS)),
      { guard: sessionGuard },
    );
    return { volumeId, objectId: targetObject.id };
  }

  /**
   * Add a height-range modifier to the selected object.
   */
  async addHeightRange(minZMm?: number, maxZMm?: number): Promise<{ objectId: ObjectId; layerRangeId: LayerRangeId }> {
    this.assertActive();
    const project = this.session.project.getSnapshot();
    const selection = this.session.selection.getSnapshot();
    const primary = selection.primary;
    if (!primary) {
      throw new Error('Adding a height range requires a selected object or instance');
    }
    let targetObject: ProjectObject | undefined;
    if (primary.kind === 'instance') {
      const found = findInstance(project.state, primary.id);
      if (found) targetObject = found.object;
    } else if (primary.kind === 'object') {
      const found = findObject(project.state, primary.id);
      if (found) targetObject = found.object;
    } else if (primary.kind === 'volume') {
      const found = findVolume(project.state, primary.id);
      if (found) targetObject = found.object;
    } else if (primary.kind === 'layer-range') {
      const found = findLayerRange(project.state, primary.id);
      if (found) targetObject = found.object;
    }
    if (!targetObject) {
      throw new Error('Target object not found for adding height range');
    }

    let minZ = minZMm;
    let maxZ = maxZMm;
    if (minZ === undefined || maxZ === undefined) {
      const existing = targetObject.layerRanges;
      if (existing.length > 0) {
        const highest = Math.max(...existing.map((r) => r.maxZMm));
        minZ = highest;
        maxZ = highest + 1;
      } else {
        minZ = 0;
        maxZ = 1;
      }
    }

    const layerRangeId = this.options.idSource.next('layer-range');
    const objectId = targetObject.id;
    new AddLayerRangeCommand(objectId, { id: layerRangeId, minZMm: minZ, maxZMm: maxZ, config: {} });
    await this.executeEditIntent((text) => ({
      addLayerRange: { objectId: text(objectId), layerRangeId: text(layerRangeId), minZMm: minZ!, maxZMm: maxZ! },
    }));
    return { objectId, layerRangeId };
  }

  /**
   * Turn the selected volume into a negative part, or add a negative volume primitive.
   */
  async setNegativePart(): Promise<void> {
    this.assertActive();
    const selection = this.session.selection.getSnapshot();
    const primary = selection.primary;
    if (!primary) {
      throw new Error('Set as Negative Part requires a selected object, instance, or volume');
    }
    if (primary.kind === 'volume') {
      const project = this.session.project.getSnapshot();
      const found = findVolume(project.state, primary.id);
      if (found && found.volume.role !== 'negative-volume') {
        const editor = this.getSemanticObjectEditorSnapshot();
        if (editor) {
          await this.convertSemanticVolumeRole({
            objectId: found.object.id,
            volumeId: found.volume.id,
            expectedRevision: editor.sourceRevision,
            sourceHash: editor.sourceHash,
            nextRole: 'negative-volume',
          });
          return;
        }
      }
    }
    await this.addHelperVolume('negative-volume');
  }

  /**
   * Calculate and apply adaptive variable layer heights to the selected object.
   */
  async applyAdaptiveLayerHeight(qualityFactor = 0.5): Promise<void> {
    this.assertActive();
    const project = this.session.project.getSnapshot();
    const selection = this.session.selection.getSnapshot();
    const primary = selection.primary;
    if (!primary) {
      throw new Error('Variable layer height requires a selected object or instance');
    }
    let targetObject: ProjectObject | undefined;
    if (primary.kind === 'instance') {
      const found = findInstance(project.state, primary.id);
      if (found) targetObject = found.object;
    } else if (primary.kind === 'object') {
      const found = findObject(project.state, primary.id);
      if (found) targetObject = found.object;
    } else if (primary.kind === 'volume') {
      const found = findVolume(project.state, primary.id);
      if (found) targetObject = found.object;
    }
    if (!targetObject) {
      throw new Error('Target object not found for variable layer height');
    }

    // The command reads the object's own geometry from the session, the same
    // path an MCP or native host takes through the adaptive intent.
    const limits = {
      layerHeightMm: 0.2,
      minLayerHeightMm: 0.08,
      maxLayerHeightMm: 0.28,
      firstObjectLayerHeightMm: 0.2,
      firstObjectLayerHeightFixed: false,
    };
    const objectId = targetObject.id;
    new AdaptiveLayerHeightProfileCommand(objectId, limits, qualityFactor);
    await this.executeEditIntent((text) => ({
      adaptiveLayerHeightProfile: { objectId: text(objectId), limits, qualityFactor },
    }));
  }

  /** One volume ID per part and one asset ID per distinct geometry, drawn
   * in part order as each geometry first appears. */
  private drawVolumeSplitIds(split: PreparedVolumeSplit): { volumeIds: VolumeId[]; assetIds: AssetId[] } {
    const volumeIds: VolumeId[] = [];
    const assetIds: AssetId[] = [];
    for (const geometry of split.partGeometries) {
      if (geometry === assetIds.length) assetIds.push(this.options.idSource.next('asset'));
      volumeIds.push(this.options.idSource.next('volume'));
    }
    return { volumeIds, assetIds };
  }

  private allocateSeparatedObjectIdentities(
    volumeIds: readonly VolumeId[],
    instanceCount: number,
  ): SeparatedObjectIdentity[] {
    return volumeIds.map((sourceVolumeId) => ({
      sourceVolumeId,
      objectId: this.options.idSource.next('object'),
      instanceIds: Array.from({ length: instanceCount }, () => this.options.idSource.next('instance')),
    }));
  }

  async setInstanceTransform(
    instanceId: InstanceId,
    transform: Transform,
    gestureId?: string,
    options: { readonly guard?: AsyncSessionGuard; readonly signal?: AbortSignal } = {},
  ): Promise<AsyncSessionAcknowledgement<void>> {
    this.assertActive();
    const guard = options.guard ?? this.asyncSession.captureGuard();
    if (!findInstance(this.session.project.getSnapshot().state, instanceId)) {
      throw new Error(`Unknown instance ${instanceId}`);
    }
    this.transformSequence += 1;
    const boundedGestureId = gestureId
      ? requireBoundedText(gestureId, 'Transform gesture ID', MAX_GESTURE_ID_LENGTH)
      : `single:${this.transformSequence}`;
    const text = createIntentTextEncoder();
    return this.sessionTransport.executeIntent(
      {
        version: PROJECT_INTENT_VERSION,
        command: {
          setInstanceTransform: {
            instanceId: text(instanceId),
            transform: cloneAndValidateTransform(transform),
            gestureId: text(boundedGestureId),
          },
        },
      },
      { ...options, guard },
    );
  }

  beginTransformGesture(
    instanceIds: readonly InstanceId[],
    gestureId: string,
    dispatch?: TransformGestureHost['execute'],
  ): AsyncTransformGesture {
    this.assertActive();
    const guard = this.asyncSession.captureGuard();
    const selectionLifetime = this.transformSelectionLifetime.signal;
    const ids = new Set(instanceIds);
    if (ids.size === 0 || ids.size !== instanceIds.length)
      throw new Error('A gesture requires an exact nonempty instance set');
    const state = this.session.project.getSnapshot().state;
    for (const id of ids) if (!findInstance(state, id)) throw new Error(`Unknown instance ${id}`);
    const name = requireBoundedText(gestureId, 'Transform gesture ID', MAX_GESTURE_ID_LENGTH);
    return new AsyncTransformGesture({
      guard,
      invalidation: selectionLifetime,
      selectionCurrent: () => !this.disposed && !selectionLifetime.aborted,
      guardCurrent: (current) => this.isSessionGuardCurrent(current),
      capture: (changes) => {
        if (
          changes.length !== ids.size ||
          new Set(changes.map((c) => c.instanceId)).size !== ids.size ||
          changes.some((c) => !ids.has(c.instanceId))
        ) {
          throw new Error('Transform gesture targets changed');
        }
        return Object.freeze(
          changes.map((c) =>
            Object.freeze({
              instanceId: c.instanceId,
              transform: freezeTransform(cloneAndValidateTransform(c.transform)),
            }),
          ),
        );
      },
      execute:
        dispatch ??
        ((changes, current, signal) =>
          changes.length === 1
            ? this.setInstanceTransform(changes[0].instanceId, changes[0].transform, name, { guard: current, signal })
            : this.setInstanceTransforms(changes, name, { guard: current, signal })),
    });
  }

  /** Transform an exact stable-ID instance set as one coalescible history boundary. */
  async setInstanceTransforms(
    changes: readonly InstanceTransformChange[],
    gestureId?: string,
    options: { readonly guard?: AsyncSessionGuard; readonly signal?: AbortSignal } = {},
  ): Promise<AsyncSessionAcknowledgement<void>> {
    this.assertActive();
    const guard = options.guard ?? this.asyncSession.captureGuard();
    if (changes.length === 0) throw new Error('A batch transform requires at least one instance');
    const state = this.session.project.getSnapshot().state;
    const prepared = changes.map((change) => {
      if (!findInstance(state, change.instanceId)) throw new Error(`Unknown instance ${change.instanceId}`);
      return {
        instanceId: change.instanceId,
        transform: cloneAndValidateTransform(change.transform),
      };
    });
    this.transformSequence += 1;
    const boundedGestureId = gestureId
      ? requireBoundedText(gestureId, 'Transform gesture ID', MAX_GESTURE_ID_LENGTH)
      : `batch:${this.transformSequence}`;
    const text = createIntentTextEncoder();
    return this.sessionTransport.executeIntent(
      {
        version: PROJECT_INTENT_VERSION,
        command: {
          setInstanceTransforms: {
            changes: prepared.map((c) => ({ instanceId: text(c.instanceId), transform: c.transform })),
            gestureId: text(boundedGestureId),
          },
        },
      },
      { ...options, guard },
    );
  }

  /**
   * Match pinned Selection::ensure_on_bed: derive each selected instance's
   * model-part minimum Z from canonical mesh bytes and translate every
   * instance independently to Z=0 in one reversible history boundary.
   */
  async dropInstancesToBed(instanceIds: readonly InstanceId[]): Promise<CanonicalDropToBedResult> {
    this.assertActive();
    if (instanceIds.length === 0) throw new Error('Drop to bed requires at least one instance');
    const { changes, results } = dropInstancesToBed(this.session.project.getSnapshot().state, this.assets, instanceIds);
    await this.setInstanceTransforms(changes);
    return Object.freeze({ instances: Object.freeze(results.map((result) => Object.freeze({ ...result }))) });
  }

  /**
   * Automatically orient each selected instance (`tool_face_detector`) to maximize
   * flat bed contact and minimize overhang area, then settle onto Z=0 in one
   * reversible history boundary.
   */
  async autoOrientInstances(instanceIds: readonly InstanceId[]): Promise<readonly InstanceTransformChange[]> {
    this.assertActive();
    if (instanceIds.length === 0) throw new Error('Auto-orient requires at least one instance');
    const changes = autoOrientInstances(this.session.project.getSnapshot().state, this.assets, instanceIds);
    await this.setInstanceTransforms(changes);
    return Object.freeze(changes.map((change) => Object.freeze({ ...change })));
  }

  /**
   * Arrange one plate's printable instances as a single reversible command.
   * Placement comes from canonical bounds, so locked instances, exclusion
   * zones, and the printable area are honoured without reading the scene.
   */
  async arrangePlate(plateId: PlateId, constraints: ArrangeConstraints): Promise<ArrangeResult> {
    this.assertActive();
    const state = this.session.project.getSnapshot().state;
    const result = planPlateArrangement(state, this.assets, plateId, constraints);
    const changes = arrangementTransformChanges(result);
    if (changes.length > 0) await this.setInstanceTransforms(changes, `arrange:${plateId}`);
    return result;
  }

  /**
   * Fill the plate's free space with shared copies of one instance in a single
   * undoable transaction. Existing instances never move, and the copy cap is
   * reported so the surface can explain a partial fill.
   */
  async fillPlateWithInstances(
    instanceId: InstanceId,
    constraints: ArrangeConstraints,
    maxNewInstances?: number,
  ): Promise<{ created: number; withheld: number }> {
    this.assertActive();
    const guard = this.asyncSession.captureGuard();
    if (maxNewInstances !== undefined && maxNewInstances > INSTANCE_STAGING_LIMITS.maxCommands)
      throw new AsyncSessionError('resourceLimit');
    const state = this.session.project.getSnapshot().state;
    const found = findInstance(state, instanceId);
    if (!found) throw new Error(`Unknown instance ${instanceId}`);
    const plate = state.plates.find((candidate) => candidate.objects.some((object) => object.id === found.object.id));
    if (!plate) throw new Error(`Instance ${instanceId} has no owning plate`);
    const plan = planBedFill(
      state,
      this.assets,
      plate.id,
      { instanceId, ...(maxNewInstances !== undefined ? { maxNewInstances } : {}) },
      constraints,
    );
    if (plan.placements.length === 0) return { created: 0, withheld: plan.withheldSlotCount };
    let remainingUnits = INSTANCE_INPUT_LIMITS.maxUnits;
    const commands = plan.placements.map((placement) => {
      const command = captureInstanceCommand(
        found.object.id,
        {
          id: this.options.idSource.next('instance'),
          transform: placement.transform,
          printable: found.instance.printable,
          // Preserve createInstancesAtTransforms' omission of an empty name.
          ...(found.instance.name ? { name: found.instance.name } : {}),
        },
        undefined,
        { ...INSTANCE_INPUT_LIMITS, maxUnits: remainingUnits },
      );
      remainingUnits -= command.inputUnits;
      return command;
    });
    await this.sessionTransport.executeStaged(
      transactionStagedWork(
        commands.length === 1 ? 'Duplicate instance' : `Fill ${commands.length} instances`,
        commands,
        INSTANCE_INPUT_LIMITS.maxUnits,
      ),
      { guard },
    );
    return { created: plan.placements.length, withheld: plan.withheldSlotCount };
  }

  /** Canonical transform of one instance, for read-only surfaces. */
  getInstanceTransform(instanceId: InstanceId): Transform | undefined {
    this.assertActive();
    const found = findInstance(this.session.project.getSnapshot().state, instanceId);
    return found ? cloneJson(found.instance.transform) : undefined;
  }

  /**
   * One object's model volumes in object-local millimetres (each moved by its
   * own transform), the frame its brim ears live in; undefined when the
   * object or a mesh cannot be read.
   */
  getObjectModelMesh(objectId: ObjectId): ObjectModelMesh | undefined {
    this.assertActive();
    try {
      return objectModelMesh(this.session.project.getSnapshot().state, this.assets, objectId);
    } catch (error) {
      if (error instanceof BrimEarRefusal) return undefined;
      throw error;
    }
  }

  /**
   * What the brim-ear tool shows of one object and places with: its ears,
   * the stranded ones and the base a placed ear sits on
   * (`objectBrimEarView`, which the shared core answers too); undefined for
   * an object the project does not have.
   */
  getBrimEarView(objectId: ObjectId): ObjectBrimEarView | undefined {
    this.assertActive();
    try {
      return objectBrimEarView(this.session.project.getSnapshot().state, this.assets, objectId);
    } catch (error) {
      if (error instanceof BrimEarRefusal) return undefined;
      throw error;
    }
  }

  /** The asset holding one volume's mesh: an ID that names immutable bytes. */
  getVolumeSourceAssetId(volumeId: VolumeId): AssetId | undefined {
    this.assertActive();
    return findVolume(this.session.project.getSnapshot().state, volumeId)?.volume.source.assetId;
  }

  /**
   * Immutable decoded mesh of one volume, for read-only geometry tools such as
   * measurement. It never caches into canonical state.
   */
  getVolumeMesh(volumeId: VolumeId): FacetSelectionMesh | undefined {
    this.assertActive();
    const found = findVolume(this.session.project.getSnapshot().state, volumeId);
    if (!found) return undefined;
    const payload = this.assets.get(found.volume.source.assetId);
    if (!payload) return undefined;
    const decoded = decodeIndexedMeshAsset(payload);
    return { vertices: decoded.vertices, triangles: decoded.triangles };
  }

  /**
   * Decimate one volume and install the result through the guarded topology
   * command, so the whole change — new mesh, invalidated facet channels, asset
   * ownership — is one undoable entry. Staging happens before the command runs,
   * and a cancelled or failed run never touches canonical state.
   */
  /**
   * Decimate a volume without touching canonical state (P5.3.5).
   *
   * Split out of {@link simplifyVolume} so a preview and the apply that follows
   * it cannot disagree: the caller shows what this returns and then hands the
   * very same object to {@link applyPreparedSimplify}, rather than decimating
   * twice and hoping the second run lands where the first did. The Accept
   * clause asks that "the preview matches the applied result", and this makes
   * that structural instead of a property a test has to keep re-checking.
   *
   * Returns `null` when the run would remove nothing, which is a real answer —
   * a ratio too small to collapse an edge is not a failure.
   */
  prepareSimplifyVolume(
    volumeId: VolumeId,
    configuration: SimplifyConfiguration = DEFAULT_SIMPLIFY_CONFIGURATION,
    options: SimplifyOptions = {},
  ): PreparedSimplify | null {
    this.assertActive();
    const prepared = prepareVolumeSimplify(
      this.session.project.getSnapshot().state,
      this.assets,
      volumeId,
      configuration,
      options,
    );
    if (prepared.kind === 'unchanged') return null;
    const { guard, result, preview } = prepared.simplify;
    const positions: number[] = [];
    for (const vertex of result.vertices) positions.push(vertex[0], vertex[1], vertex[2]);
    const indices: number[] = [];
    for (const triangle of result.triangles) indices.push(triangle[0], triangle[1], triangle[2]);
    return Object.freeze({
      volumeId,
      guard,
      positions: Object.freeze(positions) as readonly number[],
      indices: Object.freeze(indices) as readonly number[],
      beforeTriangles: result.sourceTriangleCount,
      afterTriangles: result.triangles.length,
      maxError: result.maxAppliedError,
      stoppedOnError: result.stoppedOnError,
      ...(preview.descriptor.sourceFilename ? { sourceFilename: preview.descriptor.sourceFilename } : {}),
    });
  }

  /**
   * Install a prepared decimation as one undoable topology replacement.
   *
   * The guard carried in the prepared result is the one read when it was
   * computed, so a volume that changed underneath a long preview is refused by
   * the existing command rather than silently overwritten.
   */
  async applyPreparedSimplify(prepared: PreparedSimplify): Promise<{
    readonly beforeTriangles: number;
    readonly afterTriangles: number;
    readonly maxError: number;
  }> {
    this.assertActive();
    const sessionGuard = this.asyncSession.captureGuard();
    const encoded = encodeIndexedMeshAsset({
      id: this.options.idSource.next('asset'),
      positions: [...prepared.positions],
      indices: [...prepared.indices],
      ...(prepared.sourceFilename ? { sourceFilename: prepared.sourceFilename } : {}),
    });
    await this.executeStagedEdit(
      captureReplaceVolumeMeshCommand(prepared.guard, encoded, MESH_INPUT_LIMITS),
      sessionGuard,
    );
    return {
      beforeTriangles: prepared.beforeTriangles,
      afterTriangles: prepared.afterTriangles,
      maxError: prepared.maxError,
    };
  }

  async simplifyVolume(
    volumeId: VolumeId,
    configuration: SimplifyConfiguration = DEFAULT_SIMPLIFY_CONFIGURATION,
    options: SimplifyOptions = {},
  ): Promise<{ readonly beforeTriangles: number; readonly afterTriangles: number; readonly maxError: number }> {
    const prepared = this.prepareSimplifyVolume(volumeId, configuration, options);
    if (!prepared) {
      const state = this.session.project.getSnapshot().state;
      const found = findVolume(state, volumeId);
      const triangles = found?.volume.source.triangleCount ?? 0;
      return { beforeTriangles: triangles, afterTriangles: triangles, maxError: 0 };
    }
    return this.applyPreparedSimplify(prepared);
  }

  /**
   * Export a volume's current mesh as a binary STL byte array in its local space.
   */
  exportVolumeToBinaryStl(volumeId: VolumeId): Uint8Array {
    this.assertActive();
    const state = this.session.project.getSnapshot().state;
    return exportCanonicalVolumeAsBinaryStl(state, this.assets, volumeId);
  }

  /**
   * Install a repaired mesh into a volume as one undoable topology replacement.
   */
  async applyRepairedVolumeMesh(
    volumeId: VolumeId,
    positions: readonly number[] | Float32Array,
    indices: readonly number[] | Uint32Array,
  ): Promise<{
    readonly beforeTriangles: number;
    readonly afterTriangles: number;
  }> {
    this.assertActive();
    const sessionGuard = this.asyncSession.captureGuard();
    const state = this.session.project.getSnapshot().state;
    const found = findVolume(state, volumeId);
    if (!found) throw new Error(`Unknown volume ${volumeId}`);
    const payload = this.assets.get(found.volume.source.assetId);
    if (!payload) throw new Error(`Volume ${volumeId} has no stored mesh asset`);

    const guard: MeshTopologyReplacementGuard = {
      volumeId,
      assetId: found.volume.source.assetId,
      assetDigest: payload.descriptor.digest,
      topologyRevision: found.volume.source.topologyRevision,
      triangleCount: found.volume.source.triangleCount,
    };
    const beforeTriangles = found.volume.source.triangleCount;
    const encoded = encodeIndexedMeshAsset({
      id: this.options.idSource.next('asset'),
      positions: Array.from(positions),
      indices: Array.from(indices),
      ...(payload.descriptor.sourceFilename ? { sourceFilename: payload.descriptor.sourceFilename } : {}),
    });
    await this.executeStagedEdit(captureReplaceVolumeMeshCommand(guard, encoded, MESH_INPUT_LIMITS), sessionGuard);
    const afterTriangles = Math.floor(indices.length / 3);
    return { beforeTriangles, afterTriangles };
  }

  /**
   * Cut the selected model volume across a horizontal plane (defaulting to its
   * local Z midpoint) and commit both capped halves atomically as one undoable
   * transaction (`tool_cut`, P5.2).
   */
  async cutSelectedByPlane(zMm?: number): Promise<{
    readonly lowerTriangles: number;
    readonly upperTriangles: number;
    readonly zMm: number;
  }> {
    this.assertActive();
    const sessionGuard = this.asyncSession.captureGuard();
    const state = this.session.project.getSnapshot().state;
    const primary = this.session.selection.getSnapshot().primary;
    if (!primary) throw new Error('Planar cut requires a selected model instance or volume');
    let targetObject: ProjectObject | undefined;
    let targetVolume: ProjectVolume | undefined;
    if (primary.kind === 'volume') {
      const found = findVolume(state, primary.id);
      if (found) {
        targetObject = found.object;
        targetVolume = found.volume;
      }
    } else if (primary.kind === 'instance') {
      const found = findInstance(state, primary.id);
      if (found) {
        targetObject = found.object;
        targetVolume = found.object.volumes.find((v) => v.role === 'model') ?? found.object.volumes[0];
      }
    } else if (primary.kind === 'object') {
      const found = findObject(state, primary.id);
      if (found) {
        targetObject = found.object;
        targetVolume = found.object.volumes.find((v) => v.role === 'model') ?? found.object.volumes[0];
      }
    }
    if (!targetObject || !targetVolume) throw new Error('Select a model with a mesh volume to cut.');
    const payload = this.assets.get(targetVolume.source.assetId);
    if (!payload) throw new Error(`Volume ${targetVolume.id} has no stored mesh asset`);
    const decoded = decodeIndexedMeshAsset(payload);
    let minZ = Number.POSITIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    for (const v of decoded.vertices) {
      if (v[2] < minZ) minZ = v[2];
      if (v[2] > maxZ) maxZ = v[2];
    }
    const cutZ = zMm ?? (minZ + maxZ) * 0.5;
    if (!(cutZ > minZ && cutZ < maxZ)) {
      throw new Error('The cut plane does not intersect the selected model.');
    }

    const lowerPositions: number[] = [];
    const lowerIndices: number[] = [];
    const upperPositions: number[] = [];
    const upperIndices: number[] = [];
    const capSegments: [Vec3, Vec3][] = [];

    const pushLowerTri = (a: Vec3, b: Vec3, c: Vec3) => {
      const base = lowerPositions.length / 3;
      lowerPositions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      lowerIndices.push(base, base + 1, base + 2);
    };
    const pushUpperTri = (a: Vec3, b: Vec3, c: Vec3) => {
      const base = upperPositions.length / 3;
      upperPositions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      upperIndices.push(base, base + 1, base + 2);
    };
    const lerpPlane = (p0: Vec3, d0: number, p1: Vec3, d1: number): Vec3 => {
      const denom = d0 - d1;
      const t = Math.abs(denom) <= 1e-12 ? 0.5 : Math.min(1, Math.max(0, d0 / denom));
      return [Math.fround(p0[0] + (p1[0] - p0[0]) * t), Math.fround(p0[1] + (p1[1] - p0[1]) * t), Math.fround(cutZ)];
    };

    const eps = 1e-6;
    for (const [i0, i1, i2] of decoded.triangles) {
      const v0 = decoded.vertices[i0]!;
      const v1 = decoded.vertices[i1]!;
      const v2 = decoded.vertices[i2]!;
      const d0 = v0[2] - cutZ;
      const d1 = v1[2] - cutZ;
      const d2 = v2[2] - cutZ;
      const s0 = d0 > eps ? 1 : d0 < -eps ? -1 : 0;
      const s1 = d1 > eps ? 1 : d1 < -eps ? -1 : 0;
      const s2 = d2 > eps ? 1 : d2 < -eps ? -1 : 0;
      if (s0 >= 0 && s1 >= 0 && s2 >= 0) {
        pushUpperTri(v0, v1, v2);
        continue;
      }
      if (s0 <= 0 && s1 <= 0 && s2 <= 0) {
        pushLowerTri(v0, v1, v2);
        continue;
      }
      const verts: [Vec3, Vec3, Vec3] = [v0, v1, v2];
      const dists: [number, number, number] = [d0, d1, d2];
      const signs: [number, number, number] = [s0, s1, s2];
      const posCount = (s0 > 0 ? 1 : 0) + (s1 > 0 ? 1 : 0) + (s2 > 0 ? 1 : 0);
      const negCount = (s0 < 0 ? 1 : 0) + (s1 < 0 ? 1 : 0) + (s2 < 0 ? 1 : 0);
      if (posCount === 1 && negCount === 2) {
        const apex = signs.findIndex((s) => s > 0);
        const n1 = (apex + 1) % 3;
        const n2 = (apex + 2) % 3;
        const pA = verts[apex]!;
        const p1 = verts[n1]!;
        const p2 = verts[n2]!;
        const iA1 = lerpPlane(pA, dists[apex]!, p1, dists[n1]!);
        const iA2 = lerpPlane(pA, dists[apex]!, p2, dists[n2]!);
        pushUpperTri(pA, iA1, iA2);
        pushLowerTri(p1, p2, iA2);
        pushLowerTri(p1, iA2, iA1);
        capSegments.push([iA1, iA2]);
      } else if (negCount === 1 && posCount === 2) {
        const apex = signs.findIndex((s) => s < 0);
        const p1i = (apex + 1) % 3;
        const p2i = (apex + 2) % 3;
        const pA = verts[apex]!;
        const p1 = verts[p1i]!;
        const p2 = verts[p2i]!;
        const iA1 = lerpPlane(pA, dists[apex]!, p1, dists[p1i]!);
        const iA2 = lerpPlane(pA, dists[apex]!, p2, dists[p2i]!);
        pushLowerTri(pA, iA1, iA2);
        pushUpperTri(p1, p2, iA2);
        pushUpperTri(p1, iA2, iA1);
        capSegments.push([iA2, iA1]);
      } else {
        const zero = signs.findIndex((s) => s === 0);
        const next = (zero + 1) % 3;
        const prev = (zero + 2) % 3;
        const pZ = verts[zero]!;
        const pN = verts[next]!;
        const pP = verts[prev]!;
        const inter = lerpPlane(pN, dists[next]!, pP, dists[prev]!);
        if (signs[next]! > 0) {
          pushUpperTri(pZ, pN, inter);
          pushLowerTri(pZ, inter, pP);
          capSegments.push([pZ, inter]);
        } else {
          pushLowerTri(pZ, pN, inter);
          pushUpperTri(pZ, inter, pP);
          capSegments.push([inter, pZ]);
        }
      }
    }

    if (capSegments.length > 0) {
      let cx = 0;
      let cy = 0;
      let cz = 0;
      const count = capSegments.length * 2;
      for (const [a, b] of capSegments) {
        cx += a[0] + b[0];
        cy += a[1] + b[1];
        cz += a[2] + b[2];
      }
      const center: Vec3 = [Math.fround(cx / count), Math.fround(cy / count), Math.fround(cz / count)];
      for (const [a, b] of capSegments) {
        pushLowerTri(center, b, a);
        pushUpperTri(center, a, b);
      }
    }

    const lowerWelded = weldTriangleMesh(Float32Array.from(lowerPositions), Uint32Array.from(lowerIndices));
    const upperWelded = weldTriangleMesh(Float32Array.from(upperPositions), Uint32Array.from(upperIndices));
    if (lowerWelded.indices.length === 0 || upperWelded.indices.length === 0) {
      throw new Error('Planar cut did not produce two non-empty parts.');
    }

    const guard: MeshTopologyReplacementGuard = {
      volumeId: targetVolume.id,
      assetId: targetVolume.source.assetId,
      assetDigest: payload.descriptor.digest,
      topologyRevision: targetVolume.source.topologyRevision,
      triangleCount: targetVolume.source.triangleCount,
    };
    const lowerAsset = encodeIndexedMeshAsset({
      id: this.options.idSource.next('asset'),
      positions: lowerWelded.positions,
      indices: lowerWelded.indices,
      ...(payload.descriptor.sourceFilename ? { sourceFilename: payload.descriptor.sourceFilename } : {}),
    });
    const upperAsset = encodeIndexedMeshAsset({
      id: this.options.idSource.next('asset'),
      positions: upperWelded.positions,
      indices: upperWelded.indices,
      ...(payload.descriptor.sourceFilename ? { sourceFilename: payload.descriptor.sourceFilename } : {}),
    });
    const upperTriangleCount = upperAsset.descriptor.mesh?.triangleCount ?? Math.floor(upperWelded.indices.length / 3);
    const upperVolume: ProjectVolume = {
      id: this.options.idSource.next('volume'),
      name: `${targetVolume.name} (Upper)`,
      role: targetVolume.role,
      source: {
        assetId: upperAsset.descriptor.id,
        topologyRevision: 0,
        triangleCount: upperTriangleCount,
      },
      transform: cloneAndValidateTransform(targetVolume.transform),
      config: cloneJson(targetVolume.config),
      annotations: emptyFacetAnnotations(),
    };

    const replaceCmd = captureReplaceVolumeMeshCommand(guard, lowerAsset, MESH_INPUT_LIMITS);
    const addVolCmd = captureAddVolumeCommand(targetObject.id, upperVolume, upperAsset, MESH_INPUT_LIMITS);
    await this.sessionTransport.executeStaged(
      transactionStagedWork('Cut model by plane', [replaceCmd, addVolCmd], MESH_INPUT_LIMITS.maxUnits),
      { guard: sessionGuard },
    );
    return {
      lowerTriangles: Math.floor(lowerWelded.indices.length / 3),
      upperTriangles: upperTriangleCount,
      zMm: cutZ,
    };
  }

  /**
   * Export an instance's current mesh transformed to world bed coordinates as binary STL.
   */
  exportInstanceToWorldBinaryStl(instanceId: InstanceId): Uint8Array {
    this.assertActive();
    const state = this.session.project.getSnapshot().state;
    return exportCanonicalInstancesAsBinaryStl(state, this.assets, [instanceId]).bytes;
  }

  /**
   * Commit a Boolean CSG mesh result into target instance while removing other instance/object.
   */
  async applyBooleanMesh(
    targetInstanceId: InstanceId,
    otherInstanceId: InstanceId,
    positions: readonly number[] | Float32Array,
    indices: readonly number[] | Uint32Array,
    op: MeshBooleanOp,
  ): Promise<{
    readonly beforeTriangles: number;
    readonly afterTriangles: number;
  }> {
    this.assertActive();
    const sessionGuard = this.asyncSession.captureGuard();
    const state = this.session.project.getSnapshot().state;
    const target = findInstance(state, targetInstanceId);
    if (!target) throw new Error(`Unknown target instance ${targetInstanceId}`);
    const other = findInstance(state, otherInstanceId);
    if (!other) throw new Error(`Unknown other instance ${otherInstanceId}`);

    const targetVolume = target.object.volumes[0];
    if (!targetVolume) throw new Error(`Target instance ${targetInstanceId} has no volumes`);
    const payload = this.assets.get(targetVolume.source.assetId);
    if (!payload) throw new Error(`Target volume ${targetVolume.id} has no stored mesh asset`);

    const guard: MeshBooleanGuard = {
      targetInstanceId,
      targetVolumeId: targetVolume.id,
      targetAssetId: targetVolume.source.assetId,
      targetAssetDigest: payload.descriptor.digest,
      targetTopologyRevision: targetVolume.source.topologyRevision,
      targetTriangleCount: targetVolume.source.triangleCount,
      otherInstanceId,
    };
    const beforeTriangles = targetVolume.source.triangleCount;
    const encoded = encodeIndexedMeshAsset({
      id: this.options.idSource.next('asset'),
      positions: Array.from(positions),
      indices: Array.from(indices),
      ...(payload.descriptor.sourceFilename ? { sourceFilename: payload.descriptor.sourceFilename } : {}),
    });
    await this.executeStagedEdit(captureMeshBooleanCommand(guard, encoded, op, MESH_INPUT_LIMITS), sessionGuard);
    const afterTriangles = Math.floor(indices.length / 3);
    return { beforeTriangles, afterTriangles };
  }

  /**
   * Adopt the filaments a connected printer reports as loaded, as one undoable
   * command. Returns which tools changed and which reported slots had no
   * canonical tool, so the caller can report both honestly.
   */
  async syncPhysicalFilamentsFromPrinter(
    slots: readonly PrinterFilamentSlotFacts[],
  ): Promise<PrinterFilamentSyncSummary> {
    this.assertActive();
    const state = this.session.project.getSnapshot().state;
    // New IDs are what let a reported slot with no canonical tool be adopted
    // rather than merely counted; the command draws them in slot order.
    const summary = SyncPhysicalFilamentsFromPrinterCommand.describe(state, slots, true);
    if (summary.applied.length > 0 || summary.added.length > 0) {
      new SyncPhysicalFilamentsFromPrinterCommand(slots);
      const newIds = summary.added.map(() => this.options.idSource.next('physical-filament'));
      await this.executeEditIntent((text) => ({
        syncPhysicalFilaments: {
          slots: slots.map((slot) => ({
            toolId: slot.toolId,
            color: text(slot.color),
            material: text(slot.material),
            subType: slot.subType === undefined ? { absent: {} } : { value: text(slot.subType) },
            vendor: slot.vendor === undefined ? { absent: {} } : { value: text(slot.vendor) },
            presetId: slot.presetId === undefined ? { absent: {} } : { value: text(slot.presetId) },
            presetHash: slot.presetHash === undefined ? { absent: {} } : { value: text(slot.presetHash) },
            nozzleDiameterMm: slot.nozzleDiameterMm === undefined ? { absent: {} } : { value: slot.nozzleDiameterMm },
            config: slot.config === undefined ? { absent: {} } : { value: text(canonicalStringify(slot.config)) },
          })),
          newFilamentIds: newIds.length > 0 ? { value: newIds.map(text) } : { absent: {} },
        },
      }));
    }
    return summary;
  }

  /** Place one brim ear in object-local millimetres, as one undoable command. */
  async addBrimEar(objectId: ObjectId, point: BrimEarPoint): Promise<void> {
    this.assertActive();
    new AddBrimEarCommand(objectId, point);
    await this.executeEditIntent((text) => ({ addBrimEar: { objectId: text(objectId), ear: brimEarWire(point) } }));
  }

  /** Place a detected set of ears as one undoable entry. */
  async addBrimEars(objectId: ObjectId, points: readonly BrimEarPoint[]): Promise<void> {
    this.assertActive();
    new AddBrimEarsCommand(objectId, points);
    await this.executeEditIntent((text) => ({
      addBrimEars: { objectId: text(objectId), ears: points.map(brimEarWire) },
    }));
  }

  async removeBrimEar(objectId: ObjectId, index: number): Promise<void> {
    this.assertActive();
    new RemoveBrimEarCommand(objectId, index);
    await this.executeEditIntent((text) => ({ removeBrimEar: { objectId: text(objectId), index } }));
  }

  async clearBrimEars(objectId: ObjectId): Promise<void> {
    this.assertActive();
    new ClearBrimEarsCommand(objectId);
    await this.executeEditIntent((text) => ({ clearBrimEars: { objectId: text(objectId) } }));
  }

  /** Ears currently placed on one object, for a readout or an overlay. */
  getBrimEars(objectId: ObjectId): readonly BrimEarPoint[] {
    this.assertActive();
    for (const plate of this.session.project.getSnapshot().state.plates) {
      const object = plate.objects.find((candidate) => candidate.id === objectId);
      if (object) return cloneJson(object.brimEars ?? []);
    }
    return [];
  }

  /**
   * Cut embossed text and add it to an object, as one undoable command.
   *
   * The font is a `GlyphOutlineSource` the caller supplies, because a browser
   * cannot enumerate installed fonts and the app CSP forbids fetching one.
   */
  async addEmbossText(
    objectId: ObjectId,
    configuration: EmbossTextConfiguration,
    font: GlyphOutlineSource,
    transform: Transform = identityTransform(),
  ): Promise<{ volumeId: VolumeId; mesh: EmbossedMesh }> {
    this.assertActive();
    const sessionGuard = this.asyncSession.captureGuard();
    const identity = embossVolumeIdentity(this.options.idSource);
    const needsSurface = configuration.projection.useSurface || configuration.font.perGlyph;
    const surfaceTriangles = needsSurface
      ? collectEmbossSurfaceTriangles(this.session.project.getSnapshot().state, this.assets, objectId, transform)
      : undefined;
    const prepared = prepareEmbossedVolume(configuration, font, identity.assetId, surfaceTriangles);
    await this.executeStagedEdit(
      captureAddEmbossTextCommand(
        { objectId, volumeId: identity.volumeId, assetId: identity.assetId, transform },
        configuration,
        prepared,
        MESH_INPUT_LIMITS,
      ),
      sessionGuard,
    );
    return { volumeId: identity.volumeId, mesh: prepared.mesh };
  }

  /** Re-cut an existing embossed volume from an edited recipe. */
  async editEmbossText(
    volumeId: VolumeId,
    configuration: EmbossTextConfiguration,
    font: GlyphOutlineSource,
  ): Promise<EmbossedMesh> {
    this.assertActive();
    const sessionGuard = this.asyncSession.captureGuard();
    const needsSurface = configuration.projection.useSurface || configuration.font.perGlyph;
    let surfaceTriangles;
    if (needsSurface) {
      const state = this.session.project.getSnapshot().state;
      const found = findVolume(state, volumeId);
      if (!found) throw new Error(`Volume ${volumeId} is not in this project`);
      surfaceTriangles = collectEmbossSurfaceTriangles(
        state,
        this.assets,
        found.object.id,
        found.volume.transform,
        volumeId,
      );
    }
    const prepared = prepareEmbossedVolume(
      configuration,
      font,
      embossVolumeIdentity(this.options.idSource).assetId,
      surfaceTriangles,
    );
    await this.executeStagedEdit(
      captureEditEmbossTextCommand(volumeId, configuration, prepared, MESH_INPUT_LIMITS),
      sessionGuard,
    );
    return prepared.mesh;
  }

  /**
   * Cut a drawing into a part and add it, as one undoable command.
   *
   * The SVG's own bytes are returned so the caller can keep them beside the
   * project; without them a reopened part could be re-placed but never re-cut.
   */
  async addSvgPart(
    objectId: ObjectId,
    source: string,
    options: {
      readonly fileName: string;
      readonly depthMm: number;
      readonly widthMm?: number;
      readonly sourcePath?: string;
    },
    transform: Transform = identityTransform(),
  ): Promise<{ volumeId: VolumeId; prepared: PreparedSvgPart }> {
    this.assertActive();
    const sessionGuard = this.asyncSession.captureGuard();
    const identity = svgVolumeIdentity(this.options.idSource);
    const prepared = prepareSvgPart(source, {
      ...options,
      volumeId: identity.volumeId,
      assetId: identity.assetId,
      drawingAssetId: identity.drawingAssetId,
    });
    const name = svgPartName(options.fileName);
    await this.executeStagedEdit(
      captureAddSvgPartCommand(
        { objectId, volumeId: identity.volumeId, assetId: identity.assetId, transform },
        prepared,
        name,
        MESH_INPUT_LIMITS,
      ),
      sessionGuard,
    );
    return { volumeId: identity.volumeId, prepared };
  }

  /** Re-cut an existing SVG part from changed width or depth. */
  async editSvgPart(
    volumeId: VolumeId,
    source: string,
    options: {
      readonly fileName: string;
      readonly depthMm: number;
      readonly widthMm?: number;
      readonly sourcePath?: string;
    },
  ): Promise<PreparedSvgPart> {
    this.assertActive();
    const sessionGuard = this.asyncSession.captureGuard();
    const next = svgVolumeIdentity(this.options.idSource);
    const prepared = prepareSvgPart(source, {
      ...options,
      volumeId,
      assetId: next.assetId,
      drawingAssetId: next.drawingAssetId,
    });
    await this.executeStagedEdit(captureEditSvgPartCommand(volumeId, prepared, MESH_INPUT_LIMITS), sessionGuard);
    return prepared;
  }

  listAuxiliaries(): AuxiliariesListReply {
    this.assertActive();
    return listAuxiliaries(this.session.project.getSnapshot().state, this.assets);
  }

  exportAuxiliary(path: string): { readonly path: string; readonly bytes: Uint8Array; readonly mediaType: string } {
    this.assertActive();
    const normalized = normalizeAuxiliaryPath(path);
    const state = this.session.project.getSnapshot().state;
    const bytes = exportAuxiliaryBytes(state, this.assets, normalized);
    const entry = listAuxiliaries(state, this.assets).entries.find(
      (candidate) => candidate.kind === 'file' && candidate.path === normalized,
    );
    return {
      path: normalized,
      bytes,
      mediaType: entry?.mediaType ?? inferAuxiliaryMediaType(normalized),
    };
  }

  async createAuxiliaryFolder(path: string): Promise<void> {
    this.assertActive();
    const normalized = normalizeAuxiliaryPath(path);
    await this.executeEditIntent((text) => ({ createAuxiliaryFolder: { path: text(normalized) } }));
  }

  async renameAuxiliary(path: string, newPath: string): Promise<void> {
    this.assertActive();
    const normalized = normalizeAuxiliaryPath(path);
    const normalizedNext = normalizeAuxiliaryPath(newPath);
    await this.executeEditIntent((text) => ({
      renameAuxiliary: { path: text(normalized), newPath: text(normalizedNext) },
    }));
  }

  async deleteAuxiliary(path: string): Promise<void> {
    this.assertActive();
    const normalized = normalizeAuxiliaryPath(path);
    await this.executeEditIntent((text) => ({ deleteAuxiliary: { path: text(normalized) } }));
  }

  async importAuxiliary(path: string, bytes: Uint8Array, options: AuxiliaryStageOptions = {}): Promise<void> {
    this.assertActive();
    const guard = this.asyncSession.captureGuard();
    const staged = buildStagedAuxiliaryPayload(
      this.session.project.getSnapshot().state,
      this.assets,
      path,
      bytes,
      options,
    );
    await this.executeStagedEdit(captureImportAuxiliaryCommand(staged, MESH_INPUT_LIMITS), guard);
  }

  /**
   * The project's shape for a diagnostics bundle: counts and names, never
   * geometry. Lives here because the controller owns canonical state, and a
   * support bundle must not become a reason to expose it more widely.
   */
  diagnosticsProjectSummary(): {
    plateCount: number;
    objectCount: number;
    volumeCount: number;
    triangleCount: number;
    physicalFilamentCount: number;
    mixedFilamentCount: number;
    paintedVolumeCount: number;
    objectNames: string[];
  } {
    this.assertActive();
    return diagnosticsProjectSummaryOf(this.session.project.getSnapshot().state);
  }

  /** The drawing parameters on one volume, when it is an SVG part. */
  getSvgPart(volumeId: VolumeId): EmbossSvgPart | undefined {
    this.assertActive();
    const found = findVolume(this.session.project.getSnapshot().state, volumeId);
    return found?.volume.embossSvg ? cloneJson(found.volume.embossSvg) : undefined;
  }

  /**
   * Whether one volume is drawn — embossed text, an SVG part — or undefined
   * when the project has no such volume: what the Emboss and SVG part tools
   * ask before re-cutting the selected part (`drawnPartWire`).
   */
  getDrawnPart(volumeId: VolumeId): DrawnPart | undefined {
    this.assertActive();
    return drawnPart(this.session.project.getSnapshot().state, volumeId);
  }

  /** The recipe on one volume, when it is embossed text. */
  getEmbossText(volumeId: VolumeId): EmbossTextConfiguration | undefined {
    this.assertActive();
    const found = findVolume(this.session.project.getSnapshot().state, volumeId);
    return found?.volume.embossText ? cloneJson(found.volume.embossText) : undefined;
  }

  /** Canonical transform of one volume, for surfaces that resolve facet data. */
  getVolumeTransform(volumeId: VolumeId): Transform | undefined {
    this.assertActive();
    const found = findVolume(this.session.project.getSnapshot().state, volumeId);
    return found ? cloneJson(found.volume.transform) : undefined;
  }

  /** Mirror an exact instance selection across one axis in one command. */
  async mirrorInstances(instanceIds: readonly InstanceId[], axis: MirrorAxis): Promise<void> {
    this.assertActive();
    const state = this.session.project.getSnapshot().state;
    await this.setInstanceTransforms(mirrorInstances(state, instanceIds, axis), `mirror:${axis}`);
  }

  /** Clear rotation, scale, or both for an exact instance selection. */
  async resetInstanceTransforms(
    instanceIds: readonly InstanceId[],
    target: 'rotation' | 'scale' | 'both',
  ): Promise<void> {
    this.assertActive();
    const state = this.session.project.getSnapshot().state;
    const changes =
      target === 'rotation'
        ? resetInstanceRotations(state, instanceIds)
        : target === 'scale'
          ? resetInstanceScales(state, instanceIds)
          : resetBothInstanceTransforms(state, instanceIds);
    await this.setInstanceTransforms(changes, `reset:${target}`);
  }

  /** Centre an exact instance selection on the printable area (printer mm, `WorkspaceBed.areaMm`). */
  async centerInstancesOnPlate(instanceIds: readonly InstanceId[], area: Readonly<AabbXY>): Promise<void> {
    this.assertActive();
    const state = this.session.project.getSnapshot().state;
    await this.setInstanceTransforms(centerInstancesOnPlate(state, this.assets, instanceIds, area), 'center');
  }

  /** Scale the selection to fill the printable volume, then place it on the bed. */
  async scaleInstancesToFitPrintVolume(instanceIds: readonly InstanceId[], volume: PrintVolumeMm): Promise<number> {
    this.assertActive();
    const state = this.session.project.getSnapshot().state;
    const changes = scaleInstancesToFitPrintVolume(state, this.assets, instanceIds, volume);
    // No changes means the selection already fills the volume exactly. Writing
    // an empty transaction would put an undo entry on the stack that restores
    // the project it started from.
    if (changes.length === 0) return 0;
    await this.setInstanceTransforms(changes, 'scale-to-fit');
    return changes.length;
  }

  /** Rotate one instance so a chosen facet rests on the bed. */
  async layInstanceOnFace(instanceId: InstanceId, localNormal: Vec3): Promise<void> {
    this.assertActive();
    const state = this.session.project.getSnapshot().state;
    await this.setInstanceTransforms(layInstanceOnFace(state, this.assets, { instanceId, localNormal }), 'lay-on-face');
  }

  undo(): boolean {
    this.assertActive();
    return this.session.undo();
  }

  /** Production action gateway; the synchronous method remains a migration reference. */
  async undoAsync(): Promise<boolean> {
    this.assertActive();
    return (await this.sessionTransport.undo()).value;
  }

  redo(): boolean {
    this.assertActive();
    return this.session.redo();
  }

  async redoAsync(): Promise<boolean> {
    this.assertActive();
    return (await this.sessionTransport.redo()).value;
  }

  /**
   * Resolves once every edit submitted before it is acknowledged or refused: an
   * ordered query behind them. A capture that must hold what the user just did
   * — slice, save, export — awaits this first, so it never takes the state a
   * queued edit is about to replace.
   */
  async settled(): Promise<void> {
    this.assertActive();
    await this.sessionTransport.query();
  }

  /** Merge exact canonical instances into a caller-owned binary STL artifact. */
  exportCanonicalStl(instanceIds: readonly InstanceId[]): CanonicalStlExport {
    this.assertActive();
    const project = this.session.project.getSnapshot();
    return Object.freeze({
      ...exportCanonicalStlFile(project.state, this.assets, instanceIds),
      sourceRevision: project.revision,
      sourceHash: project.hash,
    });
  }

  /** Export selected instances (or all instances on the active plate) as individual STLs (packaged into a ZIP if multiple). */
  exportCanonicalAllStls(instanceIds?: readonly InstanceId[]): CanonicalStlExport {
    this.assertActive();
    const project = this.session.project.getSnapshot();
    return Object.freeze({
      ...exportCanonicalStlArchive(project.state, this.assets, instanceIds),
      sourceRevision: project.revision,
      sourceHash: project.hash,
    });
  }

  /** File → Export as one STL…'s instances for [selectedInstanceIds]: those on the active plate, else the whole plate. */
  stlExportInstanceIds(selectedInstanceIds: readonly InstanceId[]): InstanceId[] {
    this.assertActive();
    return stlExportInstanceIds(this.session.project.getSnapshot().state, selectedInstanceIds);
  }

  /** Export all objects as STLs…'s instances for [selectedInstanceIds]: those on the active plate (none takes the plate). */
  selectedActivePlateInstanceIds(selectedInstanceIds: readonly InstanceId[]): InstanceId[] {
    this.assertActive();
    return selectedActivePlateInstanceIds(this.session.project.getSnapshot().state, selectedInstanceIds);
  }

  /** Promote an instance to its own independent object with isolated parts and parameters. */
  async convertInstanceToIndependentObject(instanceId: InstanceId, newName?: string): Promise<void> {
    this.assertActive();
    const guard = this.asyncSession.captureGuard();
    const text = createIntentTextEncoder();
    const state = this.session.project.getSnapshot().state;
    const found = findInstance(state, instanceId);
    if (!found) throw new Error(`Unknown instance ${instanceId}`);
    if (found.object.instances.length <= 1) {
      throw new Error('Cannot convert sole instance to individual object');
    }
    const ids = {
      objectId: this.options.idSource.next('object'),
      volumeIds: found.object.volumes.map(() => this.options.idSource.next('volume')),
      instanceId: this.options.idSource.next('instance'),
      layerRangeIds: found.object.layerRanges.map(() => this.options.idSource.next('layer-range')),
    };
    await this.sessionTransport.executeIntent(
      {
        version: PROJECT_INTENT_VERSION,
        command: {
          convertInstanceToObject: {
            instanceId: text(instanceId),
            ids: {
              objectId: text(ids.objectId),
              volumeIds: ids.volumeIds.map(text),
              instanceId: text(ids.instanceId),
              layerRangeIds: ids.layerRangeIds.map(text),
            },
            name: newName === undefined ? { absent: {} } : { value: text(newName) },
          },
        },
      },
      { guard },
    );
  }

  /** Remap one or more source filaments to a destination filament across all scene objects, annotations, and wipes. */
  async remapFilaments(sourceIds: readonly FilamentId[], destinationId: FilamentId): Promise<void> {
    this.assertActive();
    new RemapFilamentsCommand(sourceIds, destinationId);
    await this.executeEditIntent((text) => ({
      remapFilaments: { sourceIds: sourceIds.map(text), destinationId: text(destinationId) },
    }));
  }

  /** Current immutable canonical project snapshot (revision, hash, state). */
  getProjectSnapshot() {
    this.assertActive();
    return this.session.project.getSnapshot();
  }

  /** Capture optimistic concurrency guard for guarded async intents. */
  captureSessionGuard(): AsyncSessionGuard {
    this.assertActive();
    return this.asyncSession.captureGuard();
  }

  /** Distinct parent object IDs referenced by the current canonical selection, in order. */
  getSelectedObjectIds(): readonly ObjectId[] {
    this.assertActive();
    const state = this.session.project.getSnapshot().state;
    const selection = this.session.selection.getSnapshot();
    const ids: ObjectId[] = [];
    const seen = new Set<ObjectId>();
    const add = (id: ObjectId | undefined): void => {
      if (id && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    };
    for (const ref of selection.refs) {
      if (ref.kind === 'object') add(ref.id);
      else if (ref.kind === 'instance') add(findInstance(state, ref.id)?.object.id);
      else if (ref.kind === 'volume') add(findVolume(state, ref.id)?.object.id);
      else if (ref.kind === 'layer-range') add(findLayerRange(state, ref.id)?.object.id);
    }
    return ids;
  }

  /**
   * Load raw `catalog.json` bytes into the Rust WASM project worker so
   * `evaluate` / `planApply` can match unsynced Moonraker spools against
   * catalog filament presets.
   */
  async loadProfileCatalogBytes(bytes: Uint8Array): Promise<boolean> {
    this.assertActive();
    return this.sessionTransport.loadCatalog(bytes);
  }

  /**
   * Read-only Easy-Release Support Interface evaluation on the Rust WASM authority.
   * Returns `PLANNER_UNAVAILABLE_SUPPORT_REPORT` when running under `?project-core=typescript`
   * or degraded fallback.
   */
  async evaluateSupportInterface(params: SupportInterfaceEvaluateParams = {}): Promise<SupportInterfacePlanReport> {
    this.assertActive();
    const requestJson = encodeSupportInterfaceEvaluateRequest(params);
    const rustJson = await this.sessionTransport.supportInterface(requestJson);
    if (rustJson === undefined) return PLANNER_UNAVAILABLE_SUPPORT_REPORT;
    const reply = decodeSupportInterfaceReply(rustJson);
    return reply.report;
  }

  /**
   * Click-time Easy-Release Support Interface plan-apply RPC on the Rust WASM authority.
   * Returns a refused `PlannerUnavailable` reply when running under `?project-core=typescript`.
   */
  async planApplySupportInterface(params: SupportInterfacePlanApplyParams): Promise<SupportInterfacePlanReply> {
    this.assertActive();
    const requestJson = encodeSupportInterfacePlanApplyRequest(params);
    const rustJson = await this.sessionTransport.supportInterface(requestJson);
    if (rustJson === undefined) {
      return {
        kind: 'refused',
        report: PLANNER_UNAVAILABLE_SUPPORT_REPORT,
        reasonCode: 'PlannerUnavailable',
      };
    }
    return decodeSupportInterfaceReply(rustJson);
  }

  /**
   * Click-time Easy-Release Support Interface plan-clear RPC on the Rust WASM authority.
   */
  async planClearSupportInterface(params: SupportInterfacePlanClearParams): Promise<SupportInterfacePlanReply> {
    this.assertActive();
    const requestJson = encodeSupportInterfacePlanClearRequest(params);
    const rustJson = await this.sessionTransport.supportInterface(requestJson);
    if (rustJson === undefined) {
      return {
        kind: 'refused',
        report: PLANNER_UNAVAILABLE_SUPPORT_REPORT,
        reasonCode: 'PlannerUnavailable',
      };
    }
    return decodeSupportInterfaceReply(rustJson);
  }

  /** Read-only Short Prime Tower evaluation on the Rust WASM authority. */
  async evaluateShortPrimeTower(params: ShortPrimeTowerEvaluateParams): Promise<ShortPrimeTowerEvaluation> {
    this.assertActive();
    const requestJson = encodeShortPrimeTowerEvaluateRequest(params.plateId, params.excludedCorners ?? []);
    const rustJson = await this.sessionTransport.shortPrimeTower(requestJson);
    if (rustJson === undefined) {
      const fallback = typescriptFallbackEvaluation(params.plateId);
      this.cacheShortTowerEnvelope(params.plateId, undefined);
      return fallback;
    }
    const reply = decodeShortPrimeTowerReply(rustJson);
    const evaluation = reply.evaluation;
    this.cacheShortTowerEnvelope(params.plateId, evaluation);
    return evaluation;
  }

  /** Click-time Short Prime Tower plan-enable RPC on the Rust WASM authority. */
  async planEnableShortPrimeTower(params: ShortPrimeTowerPlanEnableParams): Promise<ShortPrimeTowerReply> {
    this.assertActive();
    const requestJson = encodeShortPrimeTowerPlanEnableRequest(
      params.plateId,
      params.guard,
      params.excludedCorners ?? [],
    );
    const rustJson = await this.sessionTransport.shortPrimeTower(requestJson);
    if (rustJson === undefined) {
      const fallback = typescriptFallbackEvaluation(params.plateId);
      return { kind: 'refused', code: 'unavailableTypescriptFallback', evaluation: fallback };
    }
    const reply = decodeShortPrimeTowerReply(rustJson);
    this.cacheShortTowerEnvelope(params.plateId, reply.evaluation);
    return reply;
  }

  /** Click-time Short Prime Tower plan-disable RPC on the Rust WASM authority. */
  async planDisableShortPrimeTower(params: ShortPrimeTowerPlanDisableParams): Promise<ShortPrimeTowerReply> {
    this.assertActive();
    const requestJson = encodeShortPrimeTowerPlanDisableRequest(params.plateId, params.guard);
    const rustJson = await this.sessionTransport.shortPrimeTower(requestJson);
    if (rustJson === undefined) {
      const fallback = typescriptFallbackEvaluation(params.plateId);
      return { kind: 'refused', code: 'unavailableTypescriptFallback', evaluation: fallback };
    }
    const reply = decodeShortPrimeTowerReply(rustJson);
    this.cacheShortTowerEnvelope(params.plateId, reply.evaluation);
    return reply;
  }

  /**
   * Atomically execute a Rust-planned Support Interface command batch as one undo entry.
   * Uses `SessionOperation::Transaction` for `<= 64` commands (verifying Rust/TS semanticHash
   * parity) and `executeStaged` via `transactionStagedWork` for larger plates (`> 64` commands).
   */
  async executeSupportInterfaceBatch(
    commands: readonly ProjectCommandWire[],
    label: string,
    options: { readonly guard?: AsyncSessionGuard; readonly signal?: AbortSignal } = {},
  ): Promise<{ readonly changed: boolean; readonly revision: number }> {
    this.assertActive();
    if (commands.length === 0) {
      return { changed: false, revision: this.session.project.getSnapshot().revision };
    }
    const guard = options.guard ?? this.asyncSession.captureGuard();
    if (commands.length <= 64) {
      const text = createIntentTextEncoder();
      const ack = await this.sessionTransport.transactionIntents(
        { version: PROJECT_INTENT_VERSION, label: text(label), commands },
        { guard },
      );
      return { changed: ack.changed, revision: ack.guard.project.revision };
    }
    const maxUnits = STATE_INPUT_LIMITS.maxUnits;
    const captured = commands.map((command) =>
      captureSmallIntent({ version: PROJECT_INTENT_VERSION, command }, maxUnits),
    );
    const staged = transactionStagedWork(label, captured, maxUnits);
    const ack = await this.sessionTransport.executeStaged(staged, { guard, signal: options.signal });
    return { changed: ack.changed, revision: ack.guard.project.revision };
  }

  /**
   * Query distinct filament colors used across the requested scope (objects, plate, or project).
   * Routes through the off-thread Rust WASM authority when active, falling back cleanly to the
   * bit-exact TypeScript mirror under `?project-core=typescript` or degraded mode.
   */
  async getModelColorUsage(scope: ModelColorScope): Promise<ModelColorUsageSummary> {
    this.assertActive();
    const requestJson = encodeProjectModelColorUsageRequest({ scope: modelColorScopeToWire(scope) });
    const rustJson = await this.sessionTransport.modelColorUsage(requestJson);
    if (rustJson !== undefined) {
      const decoded = modelColorUsageFromWire(decodeProjectModelColorUsageReply(rustJson));
      const localSnap = this.session.project.getSnapshot();
      if (decoded.hash === localSnap.hash) {
        return decoded;
      }
      console.warn('[OrcaXR][ProjectSessionBridge] modelColorUsage hash drift; using local snapshot', {
        rustRevision: decoded.revision,
        localRevision: localSnap.revision,
      });
    }
    return computeModelColorUsage(this.session.project.getSnapshot(), scope);
  }

  /** Lightweight per-volume effective filament bindings for live 3D color-remap preview. */
  getVolumeFilamentBindings(scope: ModelColorScope): ReadonlyMap<VolumeId, FilamentId | null> {
    this.assertActive();
    return computeVolumeFilamentBindings(this.session.project.getSnapshot().state, scope);
  }

  /**
   * Atomically execute simultaneous model color mappings (arbitrary swaps, cycles, chains,
   * unassigned assignment, physical/virtual targets, and optional inline virtual mixes)
   * over an explicit scope, leaving recipes, wipe towers, layer events, and forbidden roles intact.
   */
  async remapModelColors(
    scope: ModelColorScope,
    mappings: readonly ModelColorMappingEntry[],
    newMixedFilaments: readonly MixedFilament[] = [],
    options: { readonly guard?: AsyncSessionGuard; readonly signal?: AbortSignal } = {},
  ): Promise<{ readonly changed: boolean; readonly emptyEffectiveDelta: boolean; readonly revision: number }> {
    this.assertActive();
    new RemapModelColorsCommand(scope, mappings, newMixedFilaments);
    const guard = options.guard ?? this.asyncSession.captureGuard();
    const text = createIntentTextEncoder();
    const ack = await this.sessionTransport.executeIntent(
      {
        version: PROJECT_INTENT_VERSION,
        command: {
          remapModelColors: {
            scope: modelColorScopeToWire(scope),
            mappings: mappings.map((entry) => ({
              sourceFilamentId:
                entry.sourceFilamentId === null ? { absent: {} } : { value: text(entry.sourceFilamentId) },
              destinationFilamentId: text(entry.destinationFilamentId),
            })),
            newMixedFilaments: newMixedFilaments.map((mixed) => mixedFilamentWire(mixed, text)),
          },
        },
      },
      { guard, signal: options.signal },
    );
    return {
      changed: ack.changed,
      emptyEffectiveDelta: !ack.changed,
      revision: ack.guard.project.revision,
    };
  }

  /**
   * Remove a physical filament slot atomically, preserving surviving filament IDs and
   * optionally remapping all uses (objects, volumes, layer ranges, paint, wipe tower,
   * layer events, and mixed recipe components) to `replacementFilamentId`.
   */
  async removePhysicalFilament(
    filamentId: PhysicalFilamentId,
    replacementFilamentId?: FilamentId,
    options: {
      readonly guard?: AsyncSessionGuard;
      readonly signal?: AbortSignal;
      readonly clearSupportReferences?: boolean;
    } = {},
  ): Promise<{ readonly changed: boolean; readonly revision: number }> {
    this.assertActive();
    const clearSupportReferences = options.clearSupportReferences ?? false;
    new RemovePhysicalFilamentCommand(filamentId, replacementFilamentId, clearSupportReferences);
    const guard = options.guard ?? this.asyncSession.captureGuard();
    const text = createIntentTextEncoder();
    const ack = await this.sessionTransport.executeIntent(
      {
        version: PROJECT_INTENT_VERSION,
        command: {
          removePhysicalFilament: {
            filamentId: text(filamentId),
            replacementFilamentId:
              replacementFilamentId === undefined ? { absent: {} } : { value: text(replacementFilamentId) },
            clearSupportReferences,
          },
        },
      },
      { guard, signal: options.signal },
    );
    return {
      changed: ack.changed,
      revision: ack.guard.project.revision,
    };
  }

  /** Calculate a color recreation plan matching model colors to available filaments / FullSpectrum. */
  planRecreateModelColors(options?: RecreateModelColorsOptions): RecreateModelColorsPlan {
    this.assertActive();
    const snapshot = this.session.project.getSnapshot();
    const plan = planRecreateModelColors(snapshot.state, options);
    return Object.freeze({
      ...plan,
      sourceRevision: snapshot.revision,
      sourceHash: snapshot.hash,
    });
  }

  /**
   * Apply a calculated color recreation plan as one guarded intent: false when
   * it has nothing to do, a stale plan refuses before anything is submitted.
   * Tools adopted from printer slots without a candidate get IDs drawn here,
   * in slot order, so every binding names them identically.
   */
  async recreateModelColors(
    plan: RecreateModelColorsPlan,
    overrides?: ReadonlyMap<string, FilamentId>,
  ): Promise<boolean> {
    this.assertActive();
    const snapshot = this.session.project.getSnapshot();
    const prepared = prepareRecreateModelColors(snapshot, plan, this.options.idSource, overrides);
    if (!prepared) return false;
    const existing = new Set(snapshot.state.filaments.physical.map((filament) => filament.toolId));
    const candidates = new Set(prepared.candidates.map((filament) => filament.toolId));
    const adopted = new Set(
      (prepared.printerSlots ?? [])
        .map((slot) => slot.toolId)
        .filter((toolId) => !existing.has(toolId) && !candidates.has(toolId)),
    );
    const newIds = [...adopted].map(() => this.options.idSource.next('physical-filament'));
    new RecreateModelColorsCommand(
      prepared.mappings,
      prepared.newMixedFilaments,
      prepared.printerSlots,
      prepared.candidates,
    );
    await this.executeEditIntent((text) => ({
      recreateModelColors: {
        mappings: prepared.mappings.map((mapping) => ({
          sourceColor: text(mapping.sourceColor),
          destinationFilamentId: text(mapping.destinationFilamentId),
          sourceFilamentIds: mapping.sourceFilamentIds
            ? { value: mapping.sourceFilamentIds.map(text) }
            : { absent: {} },
        })),
        newMixedFilaments: prepared.newMixedFilaments.map((mixed) => mixedFilamentWire(mixed, text)),
        printerSlots: (prepared.printerSlots ?? []).map((slot) => ({
          toolId: slot.toolId,
          color: text(slot.color),
          material: text(slot.material),
          subType: slot.subType === undefined ? { absent: {} } : { value: text(slot.subType) },
          vendor: slot.vendor === undefined ? { absent: {} } : { value: text(slot.vendor) },
          presetId: slot.presetId === undefined ? { absent: {} } : { value: text(slot.presetId) },
          presetHash: slot.presetHash === undefined ? { absent: {} } : { value: text(slot.presetHash) },
          nozzleDiameterMm: slot.nozzleDiameterMm === undefined ? { absent: {} } : { value: slot.nozzleDiameterMm },
          config: slot.config === undefined ? { absent: {} } : { value: text(canonicalStringify(slot.config)) },
        })),
        candidateTools: prepared.candidates.map((filament) => ({
          toolId: filament.toolId,
          filamentId: text(filament.id),
        })),
        newFilamentIds: newIds.length > 0 ? { value: newIds.map(text) } : { absent: {} },
      },
    }));
    return true;
  }

  saveCanonical3mf(cancellation?: CancellationToken): Promise<SerializedProject> {
    this.assertActive();
    return this.session.save(cancellation);
  }

  isSessionGuardCurrent(guard: AsyncSessionGuard): boolean {
    return !this.disposed && this.asyncSession.isCurrent(guard);
  }

  captureProjectExportGuard(): ProjectExportGuard {
    this.assertActive();
    return this.session.captureExportGuard();
  }

  serializeProjectSnapshot(
    cancellation?: CancellationToken,
    options?: ProjectSerializationOptions,
  ): Promise<SerializedProjectSnapshot> {
    this.assertActive();
    return this.session.serializeSnapshot(cancellation, options);
  }

  acknowledgeProjectExport(guard: ProjectExportGuard): void {
    this.assertActive();
    this.session.acknowledgeSavedCheckpoint(guard);
  }

  openCanonical3mf(bytes: Uint8Array, cancellation?: CancellationToken): Promise<string[]> {
    this.assertActive();
    return this.session.open(bytes, cancellation);
  }

  /** Worker parse -> immutable preview -> explicit one-command replace. */
  async prepareCanonical3mfImport(
    bytes: Uint8Array,
    source: ProjectImportSource,
    cancellation?: CancellationToken,
    recoveryProof?: ProjectRecoveryProof,
  ): Promise<PreparedProjectImport> {
    this.assertActive();
    const lifecycle = new ImportCancellationController();
    this.importCancellations.add(lifecycle);
    try {
      const prepared = await this.importCoordinator.prepare(
        {
          bytes,
          source,
          mode: 'replace',
          cancellation: combinedCancellation(lifecycle.token, cancellation),
          ...(recoveryProof ? { recoveryProof } : {}),
        },
        () => this.importCancellations.delete(lifecycle),
      );
      if (this.disposed) {
        prepared.cancel('canonical workspace disposed');
        throw new Error('CanonicalWorkspaceController is disposed');
      }
      // Keep the lifecycle token while the immutable preview is live. Its
      // confirm/cancel settlement releases the token; disposal still aborts
      // every genuinely outstanding preview.
      return prepared;
    } catch (error) {
      this.importCancellations.delete(lifecycle);
      throw error;
    }
  }

  /**
   * Commit a prepared import through the guarded session route: the whole next
   * project and its assets as one staged `Import <filename>` entry. The preview's
   * own checks run first; the commit is refused, changing nothing, if an edit
   * lands in between, and the preview then stays cancellable.
   */
  confirmImport(prepared: PreparedProjectImport, confirmation: ImportCommitConfirmation): Promise<ImportCommitResult> {
    this.assertActive();
    return prepared.confirmAsync(confirmation, ({ state, assets, label }) => {
      // Captured with the preview's checks, before anything else can land.
      const guard = this.asyncSession.captureGuard();
      return this.executeStagedEdit(captureImportProjectCommand(state, assets, label, IMPORT_INPUT_LIMITS), guard);
    });
  }

  /**
   * Decode an STL/OBJ/AMF/ZIP model source and stage it as a merge import.
   * The same transactional preview/confirm contract as project import applies,
   * so a cancelled or malformed model never mutates canonical state, and the
   * commit remains one undoable command.
   */
  async prepareModelImport(
    bytes: Uint8Array,
    source: ProjectImportSource,
    options: { placement?: ModelImportPlacement; cancellation?: CancellationToken } = {},
  ): Promise<PreparedProjectImport> {
    this.assertActive();
    const lifecycle = new ImportCancellationController();
    this.importCancellations.add(lifecycle);
    const parser = new ModelImportParser({
      idSource: this.options.idSource,
      clock: () => readClock(this.options.clock),
      placement: options.placement,
    });
    const coordinator = new ProjectImportCoordinator({
      parser: {
        parse: async (request) => {
          const parsed = await parser.parse(request);
          return { ...parsed, state: this.withReconciledAutoPairs(parsed.state) };
        },
      },
      commands: this.session.commands,
      now: () => readClock(this.options.clock),
    });
    try {
      const prepared = await coordinator.prepare(
        {
          bytes,
          source,
          mode: 'merge',
          cancellation: combinedCancellation(lifecycle.token, options.cancellation),
        },
        () => this.importCancellations.delete(lifecycle),
      );
      if (this.disposed) {
        prepared.cancel('canonical workspace disposed');
        throw new Error('CanonicalWorkspaceController is disposed');
      }
      return prepared;
    } catch (error) {
      this.importCancellations.delete(lifecycle);
      throw error;
    }
  }

  /**
   * Stage a 3MF's geometry as a merge import: its objects join the open
   * project while plates, settings, filaments, and custom G-code are reported
   * as deliberately dropped. Same transactional preview/confirm contract.
   */
  async prepareGeometryImport(
    bytes: Uint8Array,
    source: ProjectImportSource,
    options: { bedAreaMm?: Readonly<AabbXY>; cancellation?: CancellationToken } = {},
  ): Promise<PreparedProjectImport> {
    this.assertActive();
    const lifecycle = new ImportCancellationController();
    this.importCancellations.add(lifecycle);
    const parser = new GeometryMergeParser({
      idSource: this.options.idSource,
      clock: () => readClock(this.options.clock),
      ...(options.bedAreaMm ? { bedAreaMm: options.bedAreaMm } : {}),
    });
    const coordinator = new ProjectImportCoordinator({
      parser: {
        parse: async (request) => {
          const parsed = await parser.parse(request);
          return { ...parsed, state: this.withReconciledAutoPairs(parsed.state) };
        },
      },
      commands: this.session.commands,
      now: () => readClock(this.options.clock),
    });
    try {
      const prepared = await coordinator.prepare(
        {
          bytes,
          source,
          mode: 'merge',
          cancellation: combinedCancellation(lifecycle.token, options.cancellation),
        },
        () => this.importCancellations.delete(lifecycle),
      );
      if (this.disposed) {
        prepared.cancel('canonical workspace disposed');
        throw new Error('CanonicalWorkspaceController is disposed');
      }
      return prepared;
    } catch (error) {
      this.importCancellations.delete(lifecycle);
      throw error;
    }
  }

  /**
   * Exposes only the immutable canonical snapshot/guard needed by the slice
   * coordinator. A failed Three projection invalidates both capture and every
   * in-flight freshness check, so invisible render drift cannot publish G-code.
   */
  createCanonicalSliceSource(): CanonicalProjectSliceSourcePort {
    this.assertActive();
    const source = new StoreProjectSliceSource(this.session.project, this.assets);
    return Object.freeze({
      capture: () => {
        this.assertActive();
        const health = this.session.getProjectionHealthSnapshot();
        if (!health.healthy) throw new UnhealthyProjectProjectionError('slice', health);
        return source.capture();
      },
      isCurrent: (guard: CanonicalProjectSliceGuard) => {
        if (this.disposed || !this.session.getProjectionHealthSnapshot().healthy) return false;
        return source.isCurrent(guard);
      },
    });
  }

  setPrinterSpaceMapping(mapping: ThreePrinterSpaceMapping): void {
    this.assertActive();
    this.surface.setPrinterSpaceMapping(mapping);
  }

  getProjectCoreStatus(): ProjectCoreStatus {
    return this.sessionTransport.status;
  }

  subscribeProjectCoreStatus(listener: (status: ProjectCoreStatus) => void): () => void {
    return this.sessionTransport.subscribeStatus(listener);
  }

  setProjectCoreForcedTypescript(): void {
    this.sessionTransport.setForcedTypescript();
  }

  markProjectCoreFallback(reason: string): void {
    this.sessionTransport.markFallback(reason);
  }

  async enableRustProjectCore(
    spawn: () => SessionWorkerPort,
    options: {
      readonly limits?: SessionOpenLimits;
      readonly generation?: () => ReturnType<typeof randomGenerationWord>;
      readonly onFallback?: (reason: string) => void;
      readonly signal?: AbortSignal;
    } = {},
  ): Promise<void> {
    this.assertActive();
    const schemaVersion = this.session.project.getSnapshot().state.schemaVersion;
    const supervisor = new ProjectSessionSupervisor({
      spawn,
      schemaVersion,
      limits: options.limits ?? DEFAULT_BROWSER_SESSION_LIMITS,
      generation: options.generation ?? randomGenerationWord,
    });
    try {
      await this.sessionTransport.adoptWorker(
        supervisor,
        {
          captureCheckpoint: () => this.captureWorkerCheckpoint(),
          isLocalGuardCurrent: (guard) => this.asyncSession.isCurrent(guard),
        },
        options.onFallback,
        options.signal,
      );
    } catch (error) {
      supervisor.dispose();
      throw error;
    }
  }

  private captureWorkerCheckpoint(): SessionCheckpoint {
    const snapshot = this.session.project.getSnapshot();
    const assets = snapshot.state.sourceAssets.map((descriptor) => {
      const payload = this.assets.peek(descriptor.id);
      if (!payload) throw new Error(`Missing canonical asset ${descriptor.id}.`);
      return payload.bytes.slice();
    });
    return {
      revision: snapshot.revision,
      semanticHash: snapshot.hash,
      assetFingerprint: this.assets.bundleFingerprint(),
      stateJson: canonicalStringify(snapshot.state),
      assets,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clipboard = undefined;
    this.transformSelectionLifetime.abort(new AsyncSessionError('disposed'));
    for (const cancellation of this.importCancellations) cancellation.cancel('canonical workspace disposed');
    this.importCancellations.clear();
    for (const unsubscribe of this.sourceUnsubscribers.splice(0)) unsubscribe();
    this.pendingChangeSources.clear();
    this.subscribers.clear();
    this.sessionTransport.dispose();
    this.asyncSession.dispose();
    this.session.dispose();
  }

  /**
   * `commands` as one guarded transaction, followed when `reconcile` holds by
   * the automatic-pair reconciliation of the state they leave. That state is
   * computed on a scratch store first, so the reconciliation carries the
   * revision and fingerprint it will meet inside the transaction, exactly as
   * the synchronous route reconciled the committed state.
   */
  private async executeEditTransaction(
    label: string,
    commands: readonly ProjectCommand[],
    wire: (text: (value: string) => number[]) => ProjectCommandWire[],
    reconcile = true,
  ): Promise<void> {
    const guard = this.asyncSession.captureGuard();
    const text = createIntentTextEncoder();
    const wired = wire(text);
    if (reconcile) {
      const before = this.session.project.getSnapshot();
      const scratch = new ProjectStore(before.state);
      const context = { project: scratch, selection: new SelectionStore(), assets: this.assets };
      for (const command of commands) command.apply(context);
      const after = scratch.getSnapshot();
      if (this.autoPairGenerationAllowed(after.state.filaments.physical.length)) {
        const reconciliation = this.reconcileAutoPairFilaments(
          after.state.filaments.physical,
          after.state.filaments.mixed,
        );
        if (reconciliation.changed) {
          wired.push({
            reconcileAutoPairs: {
              guard: { sourceRevision: before.revision + after.revision, sourceHash: text(after.hash) },
              filaments: reconciliation.filaments.map((filament) => mixedFilamentWire(filament, text)),
              label: { absent: {} },
            },
          });
        }
      }
    }
    await this.sessionTransport.transactionIntents(
      { version: PROJECT_INTENT_VERSION, label: text(label), commands: wired },
      { guard },
    );
  }

  private reconcileAutoPairFilaments(
    physical: readonly PhysicalFilament[],
    mixed: readonly MixedFilament[],
  ): FullSpectrumAutoPairReconciliation {
    return reconcileFullSpectrumAutoPairFilaments(
      physical,
      mixed,
      allocateFullSpectrumAutoPairIdentity(
        () => this.options.idSource.next('mixed-filament'),
        fullSpectrumStableNumericId,
      ),
    );
  }

  private withReconciledAutoPairs(state: ProjectState): ProjectState {
    return withReconciledAutoPairs(state, this.autoPairPolicy());
  }

  /** The live auto-pair preference and confirmations, with this project's ID source. */
  private autoPairPolicy(): SlicingAutoPairPolicy {
    return {
      allowed: (physicalCount) => this.autoPairGenerationAllowed(physicalCount),
      createId: () => this.options.idSource.next('mixed-filament'),
    };
  }

  private autoPairGenerationAllowed(physicalCount: number): boolean {
    return this.autoPairGenerationEnabled && !this.autoPairConfirmationRequired(physicalCount);
  }

  private autoPairConfirmationRequired(physicalCount: number): boolean {
    return physicalCount > 4 && !this.confirmedAutoPairPhysicalCounts.has(physicalCount);
  }

  private reconcilingSerializer(serializer: ProjectSerializerPort): ProjectSerializerPort {
    return {
      serialize: (snapshot, cancellation, options) => serializer.serialize(snapshot, cancellation, options),
      deserialize: async (bytes, cancellation) => {
        const parsed = await serializer.deserialize(bytes, cancellation);
        return { ...parsed, state: this.withReconciledAutoPairs(parsed.state) };
      },
    };
  }

  private scheduleChange(source: Exclude<CanonicalWorkspaceChangeSource, 'initial'>): void {
    if (this.disposed) return;
    this.pendingChangeSources.add(source);
    if (this.notificationScheduled) return;
    this.notificationScheduled = true;
    queueMicrotask(() => this.publishPendingChange());
  }

  private publishPendingChange(): void {
    this.notificationScheduled = false;
    if (this.disposed || this.pendingChangeSources.size === 0) return;
    const sources = Object.freeze([...this.pendingChangeSources]);
    this.pendingChangeSources.clear();
    const previous = this.lastPublishedSummary;
    const current = this.buildSummary();
    this.lastPublishedSummary = current;
    const change: CanonicalWorkspaceChange = Object.freeze({ current, previous, sources });
    for (const subscriber of [...this.subscribers]) safelyNotify(subscriber, change);
  }

  private assertSemanticObjectMutationGuard(guard: CanonicalSemanticObjectMutationGuard): ProjectState {
    if (!Number.isSafeInteger(guard.expectedRevision) || guard.expectedRevision < 0) {
      throw new Error('Expected semantic-object revision must be a non-negative safe integer');
    }
    if (!guard.sourceHash.trim()) throw new Error('Semantic-object source hash cannot be empty');
    const project = this.session.project.getSnapshot();
    if (project.revision !== guard.expectedRevision || project.hash !== guard.sourceHash) {
      throw new StaleCanonicalSemanticObjectMutationError();
    }
    if (!findObject(project.state, guard.objectId)) throw new Error(`Unknown object ${guard.objectId}`);
    return project.state;
  }

  private assertVirtualFilamentMutationGuard(guard: CanonicalVirtualFilamentMutationGuard): ProjectState {
    if (!Number.isSafeInteger(guard.expectedRevision) || guard.expectedRevision < 0) {
      throw new Error('Expected virtual-filament revision must be a non-negative safe integer');
    }
    if (!guard.sourceHash.trim()) throw new Error('Virtual-filament source hash cannot be empty');
    const project = this.session.project.getSnapshot();
    if (project.revision !== guard.expectedRevision || project.hash !== guard.sourceHash) {
      throw new StaleCanonicalVirtualFilamentMutationError();
    }
    return project.state;
  }

  private assertPlateMutationRevision(expectedRevision: number | undefined): void {
    if (expectedRevision === undefined) return;
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      throw new Error('Expected plate revision must be a non-negative safe integer');
    }
    if (this.session.project.getSnapshot().revision !== expectedRevision) {
      throw new StaleCanonicalPlateMutationError();
    }
  }

  private assertActive(): void {
    if (this.disposed) throw new Error('CanonicalWorkspaceController is disposed');
  }
}

function splitToObjectsResult(
  sourceObjectId: ObjectId,
  strategy: CanonicalSplitToObjectsConfirmation['strategy'],
  identities: readonly SeparatedObjectIdentity[],
  parts: readonly PreparedVolumeSplitPart[],
): CanonicalSplitToObjectsResult {
  return deepFreeze({
    sourceObjectId,
    strategy,
    objectIds: identities.map((identity) => identity.objectId),
    instanceIds: identities.flatMap((identity) => identity.instanceIds),
    volumeIds: identities.map((identity) => identity.sourceVolumeId),
    assetIds: [...new Set(parts.map((part) => part.asset.descriptor.id))],
  });
}

function extractTriangleMesh(geometry: THREE.BufferGeometry): {
  positions: Float32Array;
  indices: Uint32Array;
} {
  const position = geometry.getAttribute('position');
  if (!position || position.itemSize < 3) throw new Error('BufferGeometry needs an xyz position attribute');
  if (!Number.isSafeInteger(position.count) || position.count < 3) {
    throw new Error('BufferGeometry needs at least three vertices');
  }
  const index = geometry.getIndex();
  const indexCount = index?.count ?? position.count;
  if (!Number.isSafeInteger(indexCount) || indexCount < 3 || indexCount % 3 !== 0) {
    throw new Error('BufferGeometry must contain complete triangles');
  }
  if (
    geometry.drawRange.start !== 0 ||
    (geometry.drawRange.count !== Number.POSITIVE_INFINITY && geometry.drawRange.count !== indexCount)
  ) {
    throw new Error('BufferGeometry draw ranges must cover the complete triangle topology');
  }

  const positions = new Float32Array(position.count * 3);
  for (let vertex = 0; vertex < position.count; vertex += 1) {
    const offset = vertex * 3;
    const x = position.getX(vertex);
    const y = position.getY(vertex);
    const z = position.getZ(vertex);
    if (![x, y, z].every(Number.isFinite)) throw new Error('BufferGeometry positions must be finite');
    positions[offset] = x;
    positions[offset + 1] = y;
    positions[offset + 2] = z;
  }

  const indices = new Uint32Array(indexCount);
  for (let cursor = 0; cursor < indexCount; cursor += 1) {
    const vertex = index ? index.getX(cursor) : cursor;
    if (!Number.isSafeInteger(vertex) || vertex < 0 || vertex >= position.count || vertex > 0xffff_ffff) {
      throw new Error(`BufferGeometry index ${vertex} is outside the position attribute`);
    }
    indices[cursor] = vertex;
  }
  // One closed surface: a generated geometry arrives as a triangle soup the engine cannot slice.
  return weldTriangleMesh(positions, indices);
}

function findReusableMeshAsset(candidates: readonly AssetPayload[], staged: AssetPayload): AssetPayload | undefined {
  const digestMatches = candidates
    .filter((candidate) => candidate.descriptor.digest === staged.descriptor.digest)
    // Code-unit order: the runtime's locale must not choose which asset a model shares.
    .sort((left, right) => compareCanonicalText(left.descriptor.id, right.descriptor.id));
  if (digestMatches.length === 0) return undefined;
  const compatible = digestMatches.find((candidate) => meshAssetsMatch(candidate, staged));
  if (compatible) return compatible;
  return reusableMeshAsset(digestMatches[0], staged);
}

function reusableMeshAsset(existing: AssetPayload, staged: AssetPayload): AssetPayload {
  if (existing.descriptor.kind !== 'mesh' || !existing.descriptor.mesh) {
    throw new Error(`Asset digest ${staged.descriptor.digest} is already owned by a non-mesh asset`);
  }
  if (!meshAssetsMatch(existing, staged)) {
    throw new Error(`Asset digest ${staged.descriptor.digest} does not identify the same mesh topology`);
  }
  return existing;
}

function meshAssetsMatch(left: AssetPayload, right: AssetPayload): boolean {
  return (
    left.descriptor.kind === 'mesh' &&
    right.descriptor.kind === 'mesh' &&
    left.descriptor.mesh !== undefined &&
    right.descriptor.mesh !== undefined &&
    canonicalStringify(left.descriptor.mesh) === canonicalStringify(right.descriptor.mesh) &&
    left.bytes.byteLength === right.bytes.byteLength &&
    left.bytes.every((byte, index) => byte === right.bytes[index])
  );
}

function freezeTransform(transform: Transform): Transform {
  return Object.freeze({
    translationMm: Object.freeze([...transform.translationMm]) as Transform['translationMm'],
    rotation: Object.freeze([...transform.rotation]) as Transform['rotation'],
    scale: Object.freeze([...transform.scale]) as Transform['scale'],
  });
}

function boundedName(value: string | undefined, fallback: string): string {
  return value?.trim() ? requireBoundedText(value, 'Name', MAX_UI_NAME_LENGTH) : fallback;
}

function boundedFilename(value: string | undefined): string | undefined {
  if (value === undefined || !value.trim()) return undefined;
  return requireBoundedText(value, 'Source filename', MAX_FILENAME_LENGTH);
}

function requireBoundedText(value: string, label: string, maxLength: number): string {
  const normalized = value.trim();
  if (!normalized) throw new Error(`${label} cannot be empty`);
  if (normalized.length > maxLength) throw new Error(`${label} cannot exceed ${maxLength} characters`);
  if (Array.from(normalized).some((character) => (character.codePointAt(0) ?? 0) < 0x20)) {
    throw new Error(`${label} cannot contain control characters`);
  }
  return normalized;
}

function nextAvailableName(prefix: string, names: readonly string[]): string {
  const occupied = new Set(names);
  for (let number = 1; ; number += 1) {
    const candidate = `${prefix} ${number}`;
    if (!occupied.has(candidate)) return candidate;
  }
}

function readClock(clock: CanonicalWorkspaceClock): string {
  const value = clock();
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error('Canonical workspace clock returned an invalid timestamp');
  return date.toISOString();
}

/** Later changes win, so a combined reset applies both fields per instance. */

function combinedCancellation(primary: CancellationToken, secondary?: CancellationToken): CancellationToken {
  return Object.freeze({
    get aborted() {
      return primary.aborted || secondary?.aborted === true;
    },
    get reason() {
      return primary.aborted ? primary.reason : secondary?.reason;
    },
  });
}

function summarizeSceneProjection(status: ThreeProjectProjectionStatus): CanonicalSceneProjectionSummary {
  switch (status.state) {
    case 'idle':
    case 'disposed':
      return Object.freeze({ state: status.state });
    case 'ready':
      return Object.freeze({
        state: status.state,
        sourceRevision: status.sourceRevision,
        sourceHash: status.sourceHash,
      });
    case 'failed':
      return Object.freeze({
        state: status.state,
        code: status.code,
        sourceRevision: status.sourceRevision,
        sourceHash: status.sourceHash,
        message: boundedProjectionMessage(status.message),
      });
  }
}

function boundedProjectionMessage(message: string): string {
  return Array.from(message, (character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f) ? ' ' : character;
  })
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

function freezeObjectsTreeSelection(selection: SelectionSnapshot): CanonicalObjectsTreeSelection {
  const refs = selection.refs.filter(isObjectTreeEntityRef).map((ref) => Object.freeze({ ...ref }));
  const primary = selection.primary && isObjectTreeEntityRef(selection.primary) ? selection.primary : undefined;
  return Object.freeze({
    refs: Object.freeze(refs),
    ...(primary ? { primary: Object.freeze({ ...primary }) } : {}),
  });
}

function isObjectTreeEntityRef(ref: SelectionRef): ref is ObjectTreeEntityRef {
  return ref.kind !== 'project' && ref.kind !== 'filament';
}

function semanticSelectionContext(
  state: ProjectState,
  primary: SelectionRef,
):
  | {
      readonly object: ProjectObject;
      readonly selectedVolumeId?: VolumeId;
      readonly selectedLayerRangeId?: LayerRangeId;
    }
  | undefined {
  switch (primary.kind) {
    case 'object': {
      const found = findObject(state, primary.id);
      return found ? { object: found.object } : undefined;
    }
    case 'volume': {
      const found = findVolume(state, primary.id);
      return found ? { object: found.object, selectedVolumeId: found.volume.id } : undefined;
    }
    case 'instance': {
      const found = findInstance(state, primary.id);
      return found ? { object: found.object } : undefined;
    }
    case 'layer-range': {
      const found = findLayerRange(state, primary.id);
      return found ? { object: found.object, selectedLayerRangeId: found.layerRange.id } : undefined;
    }
    case 'plate':
    case 'project':
    case 'filament':
      return undefined;
  }
}

function assertObjectsTreeEntityExists(state: ProjectState, ref: ObjectTreeEntityRef): void {
  const exists =
    ref.kind === 'plate'
      ? findPlate(state, ref.id)
      : ref.kind === 'object'
        ? findObject(state, ref.id)
        : ref.kind === 'volume'
          ? findVolume(state, ref.id)
          : ref.kind === 'instance'
            ? findInstance(state, ref.id)
            : findLayerRange(state, ref.id);
  if (!exists) throw new Error(`Unknown ${ref.kind} ${ref.id}`);
}

function safelyNotify(subscriber: CanonicalWorkspaceSubscriber, change: CanonicalWorkspaceChange): void {
  try {
    subscriber(change);
  } catch {
    // Read-only UI observers cannot veto canonical state or poison peers.
  }
}

function createPrimitiveCubeGeometry(size = 10): { positions: number[]; indices: number[] } {
  const h = size / 2;
  const positions = [
    // Front face
    -h,
    -h,
    h,
    h,
    -h,
    h,
    h,
    h,
    h,
    -h,
    h,
    h,
    // Back face
    -h,
    -h,
    -h,
    -h,
    h,
    -h,
    h,
    h,
    -h,
    h,
    -h,
    -h,
    // Top face
    -h,
    h,
    -h,
    -h,
    h,
    h,
    h,
    h,
    h,
    h,
    h,
    -h,
    // Bottom face
    -h,
    -h,
    -h,
    h,
    -h,
    -h,
    h,
    -h,
    h,
    -h,
    -h,
    h,
    // Right face
    h,
    -h,
    -h,
    h,
    h,
    -h,
    h,
    h,
    h,
    h,
    -h,
    h,
    // Left face
    -h,
    -h,
    -h,
    -h,
    -h,
    h,
    -h,
    h,
    h,
    -h,
    h,
    -h,
  ];
  const indices = [
    0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 8, 9, 10, 8, 10, 11, 12, 13, 14, 12, 14, 15, 16, 17, 18, 16, 18, 19, 20, 21, 22,
    20, 22, 23,
  ];
  // Four corners a face, welded into one closed box as every stored mesh is (`meshWeld.ts`).
  const welded = weldTriangleMesh(Float32Array.from(positions), Uint32Array.from(indices));
  return { positions: Array.from(welded.positions), indices: Array.from(welded.indices) };
}

function createPrimitiveCylinderGeometry(
  radius: number,
  height: number,
  radialSegments = 16,
): { positions: number[]; indices: number[] } {
  const positions: number[] = [];
  const indices: number[] = [];
  const halfH = height / 2;

  const topCenterIndex = 0;
  positions.push(0, 0, halfH);

  const bottomCenterIndex = 1;
  positions.push(0, 0, -halfH);

  const topRingStart = 2;
  for (let i = 0; i < radialSegments; i++) {
    const theta = (i / radialSegments) * Math.PI * 2;
    positions.push(radius * Math.cos(theta), radius * Math.sin(theta), halfH);
  }

  const bottomRingStart = topRingStart + radialSegments;
  for (let i = 0; i < radialSegments; i++) {
    const theta = (i / radialSegments) * Math.PI * 2;
    positions.push(radius * Math.cos(theta), radius * Math.sin(theta), -halfH);
  }

  for (let i = 0; i < radialSegments; i++) {
    const next = (i + 1) % radialSegments;
    indices.push(topCenterIndex, topRingStart + i, topRingStart + next);
  }

  for (let i = 0; i < radialSegments; i++) {
    const next = (i + 1) % radialSegments;
    indices.push(bottomCenterIndex, bottomRingStart + next, bottomRingStart + i);
  }

  for (let i = 0; i < radialSegments; i++) {
    const next = (i + 1) % radialSegments;
    const tCurrent = topRingStart + i;
    const tNext = topRingStart + next;
    const bCurrent = bottomRingStart + i;
    const bNext = bottomRingStart + next;

    indices.push(tCurrent, bCurrent, tNext);
    indices.push(tNext, bCurrent, bNext);
  }

  return { positions, indices };
}

/** A browser kebab-case name as its contract's camelCase enum value. */
function camelWire<T extends string>(value: string): T {
  return value.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()) as T;
}

function brimEarWire(point: BrimEarPoint) {
  return {
    positionMm: [point.positionMm[0], point.positionMm[1], point.positionMm[2]],
    headFrontRadiusMm: point.headFrontRadiusMm,
  };
}

/** One facet stroke in the shared intent contract's encoding. */
function facetStrokeWire(
  request: FacetStrokeRequest<FacetAnnotationChannel>,
  text: (value: string) => number[],
): Extract<ProjectCommandWire, { facetStroke: unknown }>['facetStroke'] {
  const ranges = (input: readonly TriangleRange[]) =>
    input.map((range) => ({ start: range.start, endExclusive: range.endExclusive }));
  const operation = request.operation;
  const value = (paint: unknown) => {
    if (typeof paint === 'boolean') return { flag: paint };
    if (typeof paint === 'string') return { text: text(paint) };
    throw new Error('A painted facet value is a filament ID, a state name or a flag');
  };
  return {
    guard: {
      revision: request.guard.revision,
      hash: text(request.guard.hash),
      volumeId: text(request.guard.volumeId),
      topologyRevision: request.guard.topologyRevision,
      triangleCount: request.guard.triangleCount,
    },
    channel: request.channel,
    operation:
      operation.mode === 'reset'
        ? { reset: {} }
        : operation.mode === 'erase'
          ? { erase: { ranges: ranges(operation.ranges) } }
          : { paint: { ranges: ranges(operation.ranges), value: value(operation.value) } },
    label: request.label === undefined ? { absent: {} } : { value: text(request.label) },
  };
}
