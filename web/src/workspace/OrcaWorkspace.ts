import type { AsyncTransformGesture } from './AsyncTransformGesture';
import { selectionEqual } from '../project/selection';
import type { FeatureInitializationRegistry } from '../startup/FeatureInitialization';
import type { ProjectSerializerPort, ProjectRecoveryProof } from '../project/ports';
import type { ProjectCoreStatus } from '../project/ProjectCoreAuthority';
import type { SessionWorkerPort } from '../project/ProjectSessionWorker';
import type { UnsavedProjectDecision } from '../ui/UnsavedProjectDecision';
import type {
  ProjectPersistenceController,
  PersistenceProjectPort,
  NavigationReason,
  RecoverySessionSummary,
} from '../persistence/ProjectPersistenceController';
/**
 * OrcaXR Web — Phase 2 workspace.
 *
 * A build plate whose Three/XR scene is a one-way projection of the canonical
 * project controller. Manipulation commits stable-ID commands back to that
 * controller; save and slice serialize the same canonical state.
 */
import * as THREE from 'three';
import { printOverwriteLabel } from '../ui/PrintSubmissionLabels';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import {
  DEFAULT_EMBOSS_TEXT_CONFIGURATION,
  type EmbossFontProperty,
  type EmbossProjection,
  type EmbossTextConfiguration,
  type EmbossedMesh,
  type GlyphOutlineSource,
} from '../project/objects/emboss';
import { readTrueTypeOutlines } from '../project/objects/truetypeOutlines';
import { DEFAULT_SVG_PART_DEPTH_MM, readSvgDrawing } from '../project/objects/svgCommands';
import { stlExportedStatus } from '../project/objects/stlExport';
import { CONFIG_EXPORT_FILENAME, plateGcodeFilename, toolpathObjFilename } from '../project/outputNames';
import type { MagnetSpec } from '../features/MagnetOp';
import { describeDiscovery, type DiscoveryOutcome } from '../printer/PrinterDirectory';
import type { ProjectSummaryInput } from '../diagnostics/DiagnosticsBundle';
import type {
  FilamentId,
  InstanceId,
  LayerRangeId,
  ObjectId,
  PhysicalFilamentId,
  PlateId,
  VolumeId,
} from '../project/domain/ids';
import { UuidIdSource } from '../project/domain/ids';
import { canonicalStringify } from '../project/domain/canonical';
import type {
  ConfigMap,
  FacetRefinementEncoding,
  JsonValue,
  MixedFilament,
  Transform,
  Vec3,
} from '../project/domain/model';
import type { FacetAnnotationGuard } from '../project/annotations';
import { paintOverlayFacets } from '../project/painting/PaintOverlay';
import {
  collapseFacetRefinementRoots,
  type FacetRefinedRootSet,
  facetRefinementAssignedLeafCount,
} from '../project/domain/facetRefinement';
import type { FullSpectrumAutoPairGenerationPreferences } from '../project/filaments/autoPairReconciliation';
import type { RecreateModelColorsPlan, RecreateModelColorsOptions } from '../project/filaments/recreateModelColors';
import type { ModelColorMappingEntry } from '../project/filaments/commands';
import { colorDeltaE2000 } from '../project/filaments/mixedFilamentAuthoring';
import type { ModelColorScope, ModelColorUsageSummary } from '../project/filaments/colorUsage';
import type { ChangeModelColorsController, ChangeModelColorsHost } from './ChangeModelColorsController';
import { askRecreateModelColors } from '../ui/dom/RecreateModelColorsDialog';
import type { ImportCommitConfirmation, ProjectImportPreview } from '../project/import/types';
import type { ObjectTreeEntityRef } from '../project/objects';
import {
  SlicePreflightError,
  type CanonicalProjectSliceGuard,
  type CanonicalSlicePreflightResult,
  type SliceJobStatus,
} from '../project/slicing';
import type { ProjectSettingsOverrideGuard, ProjectSettingsOverrideSnapshot } from '../project/settingsOverrides';
import type {
  ScopedOverrideGuard,
  ScopedOverrideSnapshot,
  ScopedOverrideTarget,
  ScopedOverrideTargetOption,
} from '../project/scopedOverrides';
import { UnsupportedModelFormatError, detectModelFormat } from '../project/import/formats';
import type { ExternalModelImportInvocation, ExternalModelImportOutcome } from '../actions/ActionRegistry';
import { decodeStl } from '../project/import/formats/stl';
import { DEFAULT_MODEL_IMPORT_LIMITS } from '../project/import/formats/types';
import type { LayerEventType } from '../project/domain/model';
import type { PrintJobCommand } from '../printer/PrintJobControl';
import type { PrintJobCommandIntent, PrintJobConfirmation } from '../printer/PrinterSessionController';
import type { PrintJobIntent } from '../printer/PrintJobSubmission';
import type { PrintWorkflowConfirmation, PrintWorkflowDecision } from '../printer/PrintWorkflowController';
import type { PrintStartOptionId } from '../printer/PrintStartOptions';
import type { PrinterConsoleOperation } from '../printer/PrinterConsole';
import type { PrinterStorageOperation } from '../printer/PrinterStorage';
import type { PresetLibraryOperation } from '../settings/presets/PresetLibrary';
import type { CalibrationHistoryOperation } from '../project/calibration/history';
import {
  HoldToConfirm,
  type GuardedPrinterAction,
  type PrinterStatusSummary,
  type PrinterStatusTone,
} from '../printer/PrinterStatusSummary';
import { summarizeGcodeToolUsage } from '../printer/PrintToolMapping';
import type { ArrangeRegion } from '../project/objects/arrange';
import { printableAreaRect, type WipeTowerPick } from '../project/objects/wipeTowerPlacement';
import type { WipeTowerGhost } from '../project/objects/wipeTowerGhost';
import { parseThumbnailList } from '../slicer/GcodeThumbnails';
import type { SliceThumbnailPort } from '../slicer/CanonicalSlicerClientRoute';
import { PlateThumbnailRenderer, plateThumbnailMeshes } from './PlateThumbnailRenderer';
import { rotateVector } from '../project/objects/transformOperations';
import { summarizeGcodeArtifact, type GcodeArtifactSummary } from '../slicer/GcodeArtifactSummary';
import { scanWaveOverhangGcodeTs, type WaveScanReport } from '../slicer/waveGcodeScan';
import { describeSliceStatus, sliceStatusFigures } from '../slicer/SliceStatus';
import { GCODE_PREVIEW_MODES } from '../slicer/GcodePreviewModel';
import {
  GCODE_PREVIEW_MOVE_FILTERS,
  type GcodePreviewSessionPort,
  type GcodePreviewSessionFactory,
  type GcodePreviewWindowState,
  type GcodePreviewSessionSource,
  type GcodePreviewViewPatch,
  type GcodePreviewViewState,
} from '../slicer/GcodePreviewSession';
import { exportToolpathsToObj } from '../slicer/GcodeToolpath';
import { GcodePreviewSurface, type GcodePreviewSurfaceOptions } from '../ui/preview/GcodePreviewSurface';
import { CURRENT_THREE_WORLD_UNITS_PER_MM, getThreeProjectEntity } from '../project/surfaces/ThreeProjectSurface';
import {
  DEFAULT_CHANNEL_VALUE,
  PaintStrokeService,
  channelLabel,
  type PaintChannel,
  type PaintToolKind,
  type PaintToolSettings,
} from '../project/painting/PaintStrokeService';
import { SIMPLIFY_DEFAULT_MAX_ERROR } from '../project/objects/simplify';
import type { SimplifyConfiguration } from '../project/objects/simplify';
import { BRIM_EAR_MAX_RADIUS_MM, BRIM_EAR_MIN_RADIUS_MM } from '../project/objects/brimEarCommands';
import type { AiPaintSession } from '../project/painting/AiPaintSession';
import {
  SurfaceFeatureExtractor,
  describeSurfaceFeature,
  measureSurfaceFeatures,
  transformSurfaceFeature,
  type SurfaceFeature,
} from '../project/objects/measure';
import type { AssemblyAlignmentKind } from '../project/objects/assembly';
import { GEMINI_PAINT_PROVIDER_ID, LazyGeminiAiPaintPort } from '../features/aiPaintProvider';
import { paintPaletteColors, type PaintPalette } from '../project/painting/paintPalette';
import { channelOverlayColors, paintStateColor } from '../project/painting/paintOverlayColors';
import type { PaintPlacement } from '../project/painting/PaintPlacement';
import {
  CanonicalWorkspaceController,
  type CanonicalFilamentAssignableEntityRef,
  type CanonicalFilamentAssignmentSnapshot,
  type CanonicalAutoPairReconciliationConfirmation,
  type CanonicalAutoPairReconciliationResult,
  type CanonicalAutoPairPolicySnapshot,
  type CanonicalLayerEventMutationRequest,
  type CanonicalLayerEventSnapshot,
  type CanonicalObjectsTreeSnapshot,
  type CanonicalSemanticLayerRangeRequest,
  type CanonicalSemanticObjectEditorSnapshot,
  type CanonicalSemanticVolumeRoleRequest,
  type CanonicalSplitToObjectsConfirmation,
  type CanonicalVirtualFilamentLibrarySnapshot,
  type CanonicalVirtualFilamentMutationRequest,
  type CanonicalWorkspaceSummary,
} from './CanonicalWorkspaceController';
import type { PreparedSimplify } from './CanonicalWorkspaceController';
import { runCanonicalSplitToObjectsFlow } from './CanonicalSplitToObjectsFlow';
import { CanonicalWorkspaceSlicer } from './CanonicalWorkspaceSlicer';
import {
  primaryTransformEdit,
  type MultiInstanceTransformMode,
  type MultiInstanceTransformOrigin,
} from './multiInstanceTransform';
import { gizmoDragChanges, transformFromObject } from './transformGizmoChanges';
import { selectedInstanceOrigins, transformProxyPose } from './transformProxy';
import { authoredProjectPreflightTarget, catalogPreflightTarget } from './AuthoredSlicingTarget';
import { deriveLiveProfilePreflightConstraints, LiveProfileSlicePreflight } from './ProfilePreflightConstraints';
import { PaintOverlayRegistry, type PaintOverlayColorMeta } from './PaintOverlayRegistry';

import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import type { ActionRegistry, ActionSurface, TransformEditRequest, ActionInvocation } from '../actions/ActionRegistry';
import {
  AsyncSessionError,
  type AsyncSessionAcknowledgement,
  type AsyncSessionGuard,
} from '../project/AsyncEditorSession';
import { type ContextTarget } from '../actions/ActionRegistry';
import type { ActionContext } from '../actions/ActionContext';
import type { CanonicalUiFacts } from '../actions/canonicalUiFacts';
import { xrBlocksUiAdapter } from '../ui/xr/XrUiAdapter';
import { SceneGestureGuard, type SceneGestureSnapshot } from '../ui/xr/SceneGestureGuard';
import { DEFAULT_BRIM_EAR_DETECTION, detectBrimEars } from '../project/objects/brimEarDetection';
import { projectExplosion } from '../project/objects/assembly';
import { assemblyFailedStatus, assemblySnapshot, planAssemblyStep, type AssemblySnapshot } from './AssemblyAlignment';
import type { CalibrationJobPlan, CalibrationJobPrerequisites } from '../project/calibration/types';
import { stepCalibrationValue } from '../project/calibration/stepper';
import { pressureAdvanceLineProgram } from '../project/calibration/lineProgram';
import { extractMachineEnvelope, wrapInMachineEnvelope } from '../project/calibration/machineEnvelope';
import { loadCalibrationResource } from '../project/calibration/resources';
import type { CalibrationFormField, CalibrationFormPreview } from '../project/calibration/form';
import type { ScopedStepperSurface, ScopedStepperView } from '../settings/editor/scopedStepper';
import { primitiveFileName, primitiveGeometry, type PrimitiveKind } from '../project/objects/primitives';
import { geometryBedPlacement } from './geometryPlacement';
import { BRIM_EAR_COLORS, BRIM_EAR_DISC_HEIGHT_MM } from '../project/objects/brimEarPreview';
import { CalibrationRampGenerator } from '../features/CalibrationRampGenerator';
import { recentProjectsStore } from '../project/persistence/recentProjects';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';

/** A classified right-click in the 3D scene (P11.2). */
export interface SceneContextRequest {
  readonly target: ContextTarget;
  /** The instance under the pointer, so the menu can name what it will act on. */
  readonly instanceId: InstanceId | null;
  readonly clientX: number;
  readonly clientY: number;
}

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;
import * as xb from 'xrblocks';
import {
  UICore,
  UICard,
  UIPanel,
  UIText,
  UIImage as XRImage,
  raycastSortFunction,
  ManipulationBehavior,
} from 'xrblocks/addons/uiblocks/src/index.js';

import { FilamentPalette } from './FilamentPalette';
import {
  catalogDefaultProfile,
  editFilamentSlots,
  filamentPresetChoices,
  headSelectionFromProfile,
  liveSlicingConfiguration,
  machinePresetChoices,
  matchPresetOption,
  processPresetChoices,
  profileExtruderCount,
  projectFilamentSlots,
  resolvedProfileSlots,
  resolveProfileSelection,
  resolveProfileSelectionByNames,
  synchronizedHeadSlots,
  unambiguousProfileScalar,
  type HeadFilamentSelection,
  type LiveProfileSlots,
  type LiveSlicingChoice,
  type ProfileSelectionOutcome,
  type WorkspacePresetId,
  type WorkspacePresetOption,
  type WorkspaceProfileSelectionFeedback,
  type WorkspaceProfileSelectionRequest,
} from './CatalogSlicingConfiguration';
import { bedSizeFromProfile, ProfileCatalog, type SlicerProfile } from '../slicer/ProfileLoader';
import { wipeTowerKeepOut, workspaceBed, type WorkspaceBed } from './WorkspaceBed';
import { eulerFromQuaternion, withTransformFieldInput } from './TransformFields';
import { SlicerClient, type AttestedProjectRoute } from '../slicer/SlicerClient';
import { engineSupports } from '../slicer/pinnedEngineProvenance';
import type { WaveOverhangsPort, WaveOverhangsProjectSnapshot } from '../settings/waveOverhangs';
import {
  PLANNER_UNAVAILABLE_SUPPORT_REPORT,
  type SupportInterfaceExternalSlot,
  type SupportInterfacePlanReport,
  type SupportInterfacePort,
} from '../project/supports/supportInterface';
import {
  cornerOfTowerPosition,
  effectivePlateNoSparseLayers,
  fallbackEvaluation,
  type ShortPrimeTowerActionOutcome,
  type ShortPrimeTowerEvaluation,
  type ShortPrimeTowerPort,
  type ShortPrimeTowerVerification,
  type WipeTowerBiasWire,
} from '../project/objects/shortPrimeTower';
import { ShortPrimeTowerVerificationError } from '../project/slicing/SliceJobCoordinator';
import type { SliceOutputVerifierPort } from '../project/slicing/types';
import type { DiagnosticLevel } from '../diagnostics/DiagnosticsBundle';
import {
  filamentPresetAgreesWithSlot,
  matchFilamentPreset,
  type FilamentPresetCandidate,
  type ReportedFilamentSlot,
} from '../slicer/filamentPresetMatch';
import { exportProfileConfigJson, parseConfigJson } from '../features/ConfigIO';
import { virtualFilamentsFromConfig, type VirtualFilament } from '../features/MixedFilamentPreview';
import { xrIcon } from '../ui/icons';
import { domThemes, tokens, type DomThemeName } from '../ui/tokens';
import {
  XR_PINNABLE,
  XR_PIXEL_SIZE,
  XR_SURFACES,
  anchoredTransform,
  droppedTransform,
  surfaceTransform,
  xrSurface,
  type XrSurfaceId,
  type XrSurfaceSpec,
  type XrWorkspaceMode,
} from '../ui/xr/XrLayout';
import type { XrImmersiveShell, XrCardHandle, XrShellHost } from '../ui/xr/XrImmersiveShell';

/**
 * The immersive shell's module, fetched on demand.
 *
 * Types are erased, so naming it here costs nothing; the runtime import is the
 * single `import('../ui/xr/immersive')` in {@link OrcaWorkspace.loadImmersiveShell}.
 */
type XrUiModule = typeof import('../ui/xr/immersive');
import type { XrDeskPlate } from '../ui/xr/XrDesk';
import type { XrRailStepper, XrRailSwatch } from '../ui/xr/XrToolRail';
import type { XrPrinterStatusSummary } from '../ui/xr/XrMenuBar';
import type { GcodePreviewPanelState } from '../ui/dom/GcodePreviewPanel';
import { t } from '../l10n/t';

/**
 * A card that failed to build.
 *
 * One malformed surface must not take the immersive shell down with it, and the
 * shell must not have to null-check every card it draws into — so a failure
 * becomes a detached panel that quietly accepts everything and is never shown.
 */
function nullXrCard(): XrCardHandle<UIPanel> {
  const content = new UIPanel({ width: '100%', height: '100%', flexDirection: 'column' });
  return { content, show: () => {}, hide: () => {}, reset: () => {}, place: () => {} };
}

/**
 * The dot beside the printer's name in the menu bar.
 *
 * Colour is never the only carrier: the chip prints the headline and the detail
 * beside it, so an operator who cannot separate amber from green reads the same
 * state from the words.
 */
const XR_PRINTER_TONE_COLORS: Readonly<Record<PrinterStatusTone, string>> = {
  idle: tokens.color.textMuted,
  active: tokens.color.ok,
  attention: tokens.color.warn,
  danger: tokens.color.danger,
  unknown: tokens.color.textMuted,
};

/** The world point an opaque anchor names, if it names one. */
function anchorPoint(anchor: unknown): THREE.Vector3 | null {
  if (anchor instanceof THREE.Vector3) return anchor;
  if (anchor instanceof THREE.Object3D) return anchor.getWorldPosition(new THREE.Vector3());
  return null;
}

/**
 * Text the XR font atlas can actually draw.
 *
 * Troika's atlas does not carry a few typographic symbols that profile display
 * names and status lines use (notably ·, ×, —, –), and a missing glyph renders
 * as a blank box in the middle of a sentence.
 */
function xrSafeText(text: string): string {
  return text
    .replaceAll('·', '-')
    .replaceAll('×', 'x')
    .replaceAll('…', '...')
    .replaceAll('—', '-')
    .replaceAll('–', '-');
}

export type {
  WorkspacePresetId,
  WorkspacePresetOption,
  WorkspaceProfileSelectionFeedback,
  WorkspaceProfileSelectionRequest,
} from './CatalogSlicingConfiguration';

/** Fallback bed until the profile catalog loads. */
/** Height the given layer prints at, from the inspection layer index. */
function layerPrintZ(
  layers: { readonly layerIds: Uint32Array; readonly zMm: Float32Array },
  layer: number,
): number | undefined {
  const ordinal = layers.layerIds.indexOf(layer);
  return ordinal < 0 ? undefined : layers.zMm[ordinal];
}

/** One authorable layer event and whether the current profile can perform it. */
export interface LayerEventCapability {
  readonly type: LayerEventType;
  readonly label: string;
  readonly supported: boolean;
  readonly reason?: string;
}

/** Operator-facing names for each authored layer event. */
const LAYER_EVENT_LABELS: Readonly<Record<LayerEventType, string>> = Object.freeze({
  'color-change': 'colour change',
  pause: 'pause',
  'tool-change': 'tool change',
  template: 'template G-code',
  custom: 'custom G-code',
});

/**
 * How long a pinch is held before it means "show me this thing's menu".
 *
 * Half a second is the same threshold the DOM shell uses for a touch long-press
 * (`LONG_PRESS_DELAY_MS` in `ObjectsPanel`), so the gesture is learned once.
 */
const XR_LONG_PRESS_MS = 500;

const PLATE_MM = 200;
const MM = 0.001;

/**
 * The workspaces the flat shell's tab strip offers, in its order.
 *
 * Paint is deliberately absent: on a screen it is a *tool* in the model
 * toolbar, and it is the same tool in the headset's rail. Offering it as a
 * fourth workspace here taught the two shells different ideas of what painting
 * is.
 */
type XrWorkspace = XrWorkspaceMode;

/**
 * Whether this page was opened to inspect the immersive shell on a desktop.
 *
 * The XRBlocks simulator starts in the ordinary app too, so "the simulator is
 * running" is not the same question as "show me the XR panels".
 */
function xrUiReviewRequested(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('xrui') === '1';
  } catch {
    // No location (tests, workers): reviewing is a browser-only affordance.
    return false;
  }
}

/**
 * How the build plate is dressed on each surface.
 *
 * `xr` is the app's own identity — a dark, lit tray with amber rings and a
 * grab bar, because in a headset the plate is an object you can take hold of.
 * The two flat skins are a desktop slicer's bed: an unlit tray in the theme's
 * own greys with a quiet grid and no grab affordances, so the window reads as
 * one surface from the sidebar to the plate.
 */
export type PlateAppearance = 'xr' | 'flat-light' | 'flat-dark';

interface PlateSkin {
  plate: number;
  opacity: number;
  roughness: number;
  metalness: number;
  gridMajor: number;
  gridMinor: number;
  gridOpacity: number;
  origin: number;
  grabAffordances: boolean;
}

/** A window theme's plate: its colours are the theme's tokens (`domThemes[theme].plate`). */
function flatPlateSkin(theme: DomThemeName, gridOpacity: number): PlateSkin {
  const colour = (hex: string) => parseInt(hex.slice(1), 16);
  const plate = domThemes[theme].plate;
  return {
    plate: colour(plate.fill),
    opacity: 1,
    roughness: 0.85,
    metalness: 0.05,
    gridMajor: colour(plate.gridMajor),
    gridMinor: colour(plate.gridMinor),
    gridOpacity,
    origin: colour(plate.origin),
    grabAffordances: false,
  };
}

const PLATE_SKINS: Readonly<Record<PlateAppearance, PlateSkin>> = {
  xr: {
    plate: 0x0d141c,
    opacity: 0.85,
    roughness: 0.2,
    metalness: 0.8,
    gridMajor: 0xff6d00,
    gridMinor: 0xff8a3d,
    gridOpacity: 0.15,
    origin: 0xff6d00,
    grabAffordances: true,
  },
  'flat-light': flatPlateSkin('light', 0.85),
  'flat-dark': flatPlateSkin('dark', 0.7),
};

function rgbaToHex(color: readonly [number, number, number, number]): string {
  const channel = (value: number) =>
    Math.max(0, Math.min(255, Math.round(value * 255)))
      .toString(16)
      .padStart(2, '0');
  return `#${channel(color[0])}${channel(color[1])}${channel(color[2])}`;
}

function previewRenderFailureMessage(error: unknown): string {
  const detail = (error instanceof Error ? error.message : String(error))
    .replaceAll(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 240);
  if (/rendered segments|segment limit/i.test(detail)) {
    return 'Preview unavailable: this G-code exceeds the safe renderer segment limit. Show fewer layers or move classes and try again.';
  }
  if (/Float32 world domain|surface transform|printer-to-world transform/i.test(detail)) {
    return 'Preview unavailable: the printer-to-world transform is outside the safe renderer domain. Reset the workspace or printer profile and try again.';
  }
  if (/sidecar|path-point|path point|path kind|arc record/i.test(detail)) {
    return 'Preview unavailable: this G-code path failed safety validation. Re-slice the plate or open a different G-code file.';
  }
  return `Preview unavailable: the toolpath could not be rendered safely${detail ? ` (${detail})` : ''}. Re-slice the plate or open a different G-code file.`;
}

/** Derived colour overlays never occlude or intercept the canonical mesh. */
const PAINT_OVERLAY_MATERIAL = new THREE.MeshStandardMaterial({
  vertexColors: true,
  roughness: 0.85,
  metalness: 0,
  polygonOffset: true,
  polygonOffsetFactor: -2,
  polygonOffsetUnits: -2,
});
const PAINT_PREVIEW_MATERIAL = new THREE.MeshBasicMaterial({
  vertexColors: true,
  transparent: true,
  opacity: 0.55,
  polygonOffset: true,
  polygonOffsetFactor: -4,
  polygonOffsetUnits: -4,
});
/** Visual magnification of the whole workspace: true-scale 3D-print beds
 *  read tiny in XR. Uniform, so transform baking cancels it exactly. */
const WORKSPACE_SCALE = 1.75;
/** Fallback pose before the XR session gives us a head pose. */
const PLATE_Y = 1.2;
const PLATE_Z = -0.7;

/** Copy an arbitrary ArrayBuffer view into an owned, Blob/File-safe buffer. */
function ownedArrayBuffer(view: ArrayBufferView<ArrayBufferLike>): ArrayBuffer {
  const copy = new Uint8Array(view.byteLength);
  copy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
  return copy.buffer;
}

function cryptographicRandomWord(): number {
  if (!globalThis.crypto?.getRandomValues) {
    throw new Error('Cryptographically secure project ID generation is unavailable');
  }
  const word = new Uint32Array(1);
  globalThis.crypto.getRandomValues(word);
  return word[0] / 0x1_0000_0000;
}

/**
 * The local filament every selected scope already shares, or undefined when
 * they differ — the same rule the flat bar uses, so the two agree about what
 * "current" means.
 */
function uniformLocalFilament(snapshot: CanonicalFilamentAssignmentSnapshot): FilamentId | null | undefined {
  let choice: FilamentId | null | undefined;
  for (const [index, scope] of snapshot.scopes.entries()) {
    const local = scope.localFilamentId ?? null;
    if (index === 0) choice = local;
    else if (choice !== local) return undefined;
  }
  return choice;
}

function canonicalPreflightUnavailable(plateId: PlateId, error: unknown): CanonicalSlicePreflightResult {
  const detail = (error instanceof Error ? error.message : String(error))
    .replaceAll(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 240);
  const issue = Object.freeze({
    id: 'slice-preflight:invalid-project-state:canonical-source-unavailable',
    code: 'invalid-project-state' as const,
    detailCode: 'canonical-source-unavailable',
    severity: 'error' as const,
    message: `Canonical slice preflight is unavailable${detail ? `: ${detail}` : '.'}`,
    help: 'Resolve the canonical project or projection error before slicing. The scene projection is never used as fallback validation.',
    entities: Object.freeze([{ kind: 'project' as const }]),
    actions: Object.freeze([]),
  });
  return Object.freeze({
    plateId,
    canSlice: false,
    blockingCount: 1,
    issues: Object.freeze([issue]),
    printableInstanceIds: Object.freeze([]),
    usedFilamentIds: Object.freeze([]),
  });
}

/** One plated model: its source geometry, the display mesh, and the grab proxy. */
type ProjectedModelEntry = {
  instanceId: InstanceId;
  objectId: ObjectId;
  plateId: PlateId;
  volumeId: VolumeId;
  raw: THREE.BufferGeometry;
  display: THREE.Mesh;
  viewer: THREE.Object3D;
};

interface ActiveTransformGesture {
  readonly owner: AsyncTransformGesture;
  readonly id: string;
  readonly origins: readonly MultiInstanceTransformOrigin[];
  readonly initialPivotTransform: Transform;
}

interface GeometryLoadOptions {
  preservePrinterXY?: boolean;
  preservePrinterZ?: boolean;
  deferPostAdd?: boolean;
  deferBoundsTree?: boolean;
}

export type WorkspaceGizmoTool =
  | 'move'
  | 'rotate'
  | 'scale'
  | 'lay_on_face'
  | 'measure'
  | 'brim_ears'
  | 'paint'
  | 'support_paint'
  | 'seam_paint'
  | 'fuzzy_skin'
  | 'emboss'
  | 'svg';

/** Group name for the on-model ear discs, parented to a part's display mesh. */
const BRIM_EAR_PREVIEW_NAME = 'brimEarPreview';

/** Read-only view a brim-ear surface renders. */
export interface BrimEarSnapshot {
  readonly active: boolean;
  /** Object the next placement lands on, when exactly one part is in scope. */
  readonly objectId?: ObjectId;
  readonly radiusMm: number;
  readonly ears: readonly { readonly positionMm: Vec3; readonly headFrontRadiusMm: number }[];
  /**
   * Indices into `ears` that reach neither the part nor an ear that does, and
   * so will print an island of brim holding nothing down.
   */
  readonly stranded: readonly number[];
  readonly hint: string;
  /** Present only when `stranded` is non-empty; a surface should show it. */
  readonly warning?: string;
}

/** A bounded change to the emboss recipe; absent fields keep their value. */
export type EmbossRecipePatch = Partial<Omit<EmbossTextConfiguration, 'font' | 'projection'>> & {
  readonly font?: Partial<EmbossFontProperty>;
  readonly projection?: Partial<EmbossProjection>;
};

/** Read-only view an emboss surface renders. */
export interface EmbossSnapshot {
  readonly active: boolean;
  /** Object a new embossed part would be added to, when one part is in scope. */
  readonly objectId?: ObjectId;
  /** Volume whose recipe an edit would re-cut, when an embossed part is selected. */
  readonly volumeId?: VolumeId;
  /** Name of the loaded font, or undefined when the operator has chosen none. */
  readonly fontName?: string;
  readonly configuration: EmbossTextConfiguration;
  readonly hint: string;
}

/** Read-only view an SVG-part surface renders. */
export interface SvgPartSnapshot {
  readonly active: boolean;
  /** Object a new part would be added to, when one part is in scope. */
  readonly objectId?: ObjectId;
  /** Volume an edit would re-cut, when an SVG part is selected. */
  readonly volumeId?: VolumeId;
  /** Name of the loaded drawing, or undefined when none has been chosen. */
  readonly fileName?: string;
  readonly depthMm: number;
  /** Requested width in millimetres; undefined keeps the drawing's own size. */
  readonly widthMm?: number;
  /** What the loaded drawing contains that cannot become solid geometry. */
  readonly unsupported: readonly { readonly element: string; readonly detail: string }[];
  readonly hint: string;
}

export type { AssemblySnapshot } from './AssemblyAlignment';

/** Read-only view a measurement readout renders; every number is canonical. */
export interface MeasureSnapshot {
  readonly active: boolean;
  readonly picks: readonly {
    readonly kind: SurfaceFeature['kind'];
    readonly summary: string;
    /** Circle diameter in millimetres, when the pick is a circle. */
    readonly diameterMm?: number;
  }[];
  readonly distanceMm?: number;
  readonly distanceKind?: 'strict' | 'infinite';
  readonly distanceXyzMm?: readonly [number, number, number];
  readonly angleDeg?: number;
  /** Exact reason a value the pinned engine computes is withheld here. */
  readonly unsupportedReason?: string;
  readonly hint: string;
}

/** Modal tools that author facet annotations, and the channel each authors. */
export const PAINT_TOOL_CHANNELS: Readonly<Record<string, PaintChannel>> = Object.freeze({
  paint: 'color',
  support_paint: 'support',
  seam_paint: 'seam',
  fuzzy_skin: 'fuzzySkin',
});

/** The tools whose handles TransformControls draws; every other tool hides them. */
const TRANSFORM_TOOLS: ReadonlySet<WorkspaceGizmoTool> = new Set<WorkspaceGizmoTool>(['move', 'rotate', 'scale']);

/** Read-only view a Smart Paint surface renders; every number is canonical. */
export interface SmartPaintSnapshot {
  readonly providerId: string;
  readonly unavailableReason?: string;
  readonly channel: PaintChannel;
  readonly consent: { readonly geometry: boolean; readonly image: boolean };
  readonly prompt: string;
  readonly imageAttached: boolean;
  readonly busy: boolean;
  readonly error?: string;
  readonly preview?: {
    readonly channel: PaintChannel;
    readonly coverage: number;
    readonly confidence: number;
    readonly unassignedFacetCount: number;
    readonly assignable: boolean;
    readonly regions: readonly {
      readonly id: string;
      readonly label: string;
      readonly confidence: number;
      readonly coverage: number;
      readonly facetCount: number;
      readonly value: string | boolean | null;
    }[];
  };
}

export interface WorkspaceAutomationSnapshot {
  workspaceMode: 'Prepare' | 'Preview';
  activePlateId: PlateId;
  gizmoTool: WorkspaceGizmoTool;
  selectedProfileId: string | null;
  placedModelsTotalAllPlates: number;
  plates: { id: PlateId; label: string; count: number; active: boolean }[];
  placedModels: {
    id: string;
    label: string;
    plateId: PlateId;
    translateXmm: number;
    translateYmm: number;
    translateZmm: number;
    rotXDeg: number;
    rotYDeg: number;
    rotZDeg: number;
    scaleXPct: number;
    scaleYPct: number;
    scaleZPct: number;
  }[];
}

export interface OrcaWorkspaceOptions {
  readonly initialization?: FeatureInitializationRegistry;
  readonly projectSerializer?: ProjectSerializerPort;
  readonly fullSpectrumAutoPairPreferences?: FullSpectrumAutoPairGenerationPreferences;
  /** Renderer dependency seam used to fail closed without constructing test-sized GPU buffers. */
  readonly previewSessionFactory?: GcodePreviewSessionFactory;
  readonly previewSurfaceFactory?: (options: GcodePreviewSurfaceOptions) => WorkspacePreviewSurface;
  /**
   * Already-loaded profile corpus, so a caller with no network (a test, an
   * offline harness) drives the real preset graph instead of an empty one.
   */
  readonly catalog?: ProfileCatalog;
}

export type WorkspacePreviewSurface = Pick<GcodePreviewSurface, 'clear' | 'render' | 'setVisible'>;

export class OrcaWorkspace extends xb.Script {
  private persistence?: ProjectPersistenceController;
  private recoverySessions: readonly RecoverySessionSummary[] = [];
  private recoveryStatus = '';
  public onRequestRecoveryView: (() => void) | null = null;
  public onRequestApplicationUpdate: (() => Promise<void>) | null = null;
  private uiCore: UICore;
  private readonly lifecycleDisposers: Array<() => void> = [];
  private disposed = false;
  private slicer = new SlicerClient();
  /** True once a post-import local-engine warm-up has been scheduled. */
  private slicerWarmupQueued = false;
  private catalog = new ProfileCatalog();
  private readonly initialization?: FeatureInitializationRegistry;
  private profile: SlicerProfile | null = null;
  /** Prevent the asynchronous catalog default from overwriting an import's
   * canonical slicing configuration while its preview is open or after commit. */
  private projectImportInProgress = false;
  private importedProjectOwnsSlicingConfiguration = false;
  /** Live bed size (mm) — from the active profile's printable_area. */
  private bedMm = { x: PLATE_MM, y: PLATE_MM };
  /**
   * How the build plate is dressed.
   *
   * In a headset the plate is a *grabbable object* floating in a room, so it
   * carries the app's own dark-and-amber identity plus the rings and bar that
   * say "you can take hold of this". In a desktop window it is the bed of a
   * slicer, and it is dressed like one: a light tray with a quiet grid, no
   * grab affordances, and no glow. The same geometry either way.
   */
  private plateAppearance: PlateAppearance = 'flat-light';
  private plateAnchor = new THREE.Object3D();
  /** Everything spatial lives in this group: scaled up for legibility and
   *  re-posed in front of the user when the XR session starts. */
  private workspace = new THREE.Group();
  /** Sole mutable owner of project/model/plate/selection/history state. */
  private readonly canonicalProject: CanonicalWorkspaceController;
  private activeCanonicalSlicer: CanonicalWorkspaceSlicer | null = null;
  /** A slice is waiting for queued edits or its route before it owns the slicer. */
  private sliceStarting = false;

  /** Read-only compatibility projection while the surrounding shell migrates. */
  private get plates(): ReadonlyArray<{
    id: PlateId;
    label: string;
    models: readonly ProjectedModelEntry[];
  }> {
    const summary = this.canonicalProject.getSummary();
    return summary.plates.map((plate) => ({
      id: plate.id,
      label: plate.name,
      models: this.projectedModels(plate.id),
    }));
  }

  private get activePlateId(): PlateId {
    return this.canonicalProject.getSummary().activePlateId;
  }

  private get models(): ProjectedModelEntry[] {
    return this.projectedModels(this.activePlateId);
  }
  /** Fired on plate add/remove/switch so the DOM plate bar can re-render. */
  public onPlatesChanged: (() => void) | null = null;
  /** The model actions like Repair / Delete / Boolean / Auto-orient act on.
   *  Set by selectModel and auto-selected on load; previously undeclared, which
   *  silently made all those actions no-op ("select a model first"). */
  private get selectedModel(): ProjectedModelEntry | null {
    const selected = this.canonicalProject.getSummary().primaryInstanceId;
    if (!selected) return null;
    return this.projectedModels().find((entry) => entry.instanceId === selected) ?? null;
  }
  /** Fired when the selection changes so the UI can enable selection actions. */
  public onSelectionChanged: ((hasSelection: boolean) => void) | null = null;
  /** Fired when the selected model is transformed (moved, rotated, scaled). */
  public onSelectionTransformChanged: (() => void) | null = null;
  /** Canonical revision/history/health snapshot for both UI shells. */
  public onCanonicalStateChanged: ((summary: CanonicalWorkspaceSummary) => void) | null = null;
  public onSliceStateChanged: ((isSlicing: boolean) => void) | null = null;
  /** Slice/status progress as a percentage, or undefined when nothing runs. */
  private lastStatusPercent: number | undefined;
  private publishedGcode: {
    readonly gcode: string;
    readonly outputHash: string;
    readonly plateId: PlateId;
    readonly guard: CanonicalProjectSliceGuard;
    readonly shortPrimeTowerVerification?: ShortPrimeTowerVerification;
  } | null = null;
  /** Per-plate artifacts from the last all-plate slice, guarded as one set. */
  private publishedPlateGcode: {
    readonly plates: ReadonlyMap<
      PlateId,
      {
        gcode: string;
        byteLength: number;
        warnings: readonly string[];
        shortPrimeTowerVerification?: ShortPrimeTowerVerification;
      }
    >;
    readonly guard: CanonicalProjectSliceGuard;
  } | null = null;
  private previewSurface: WorkspacePreviewSurface | null = null;
  private readonly previewSurfaceFactory: (options: GcodePreviewSurfaceOptions) => WorkspacePreviewSurface;
  private previewSession: GcodePreviewSessionPort | null = null;
  private readonly previewSessionFactory: GcodePreviewSessionFactory;
  private previewAbort?: AbortController;
  private previewLoading = false;
  private previewRequest = 0;
  private previewSummary: GcodeArtifactSummary | null = null;
  private previewWaveScan: WaveScanReport | null = null;
  private previewOn = false;
  private previewUnsupportedReason: string | null = null;
  /** Fires when the preview session, view, or projection changes. */
  public onPreviewStateChanged: (() => void) | null = null;
  /** Injected by the shell: opens a standalone G-code picker. */
  public onRequestOpenGcode: (() => void) | null = null;
  /**
   * Injected by the shell: a right-click in the scene, already classified.
   *
   * The workspace owns picking, so it answers *what* was right-clicked and
   * leaves *what to offer* to the shell that owns the action catalog.
   */
  public onRequestSceneContextMenu: ((request: SceneContextRequest) => void) | null = null;
  private needsRecenter = false;

  public orbitControls: OrbitControls | null = null;
  private selectionCanvas: HTMLCanvasElement | null = null;
  private transformControls: TransformControls | null = null;
  private readonly transformProxy = new THREE.Object3D();
  private transformGestureSequence = 0;
  private activeTransformGesture: ActiveTransformGesture | undefined;
  private readonly transformGestureOwners = new Set<AsyncTransformGesture>();
  public onStatusChanged: ((text: string, percent?: number) => void) | null = null;
  public onDownloadReady: ((ready: boolean) => void) | null = null;
  /** When true, sliceNow computes wipe_tower_x/y from the plated models. */
  public wipeTowerAuto = false;
  /**
   * Painted (multi-colour) slicing. ON since patch 0075: the engine's
   * multi-material tool-ordering OOBs (empty filament_map/flush-matrix
   * indexing in `calc_filament_change_info_by_toolorder`,
   * `cal_most_used_extruder`'s heap-corrupting write, and the silent
   * layer-wipe in `reorder_extruders_for_minimum_flush_volume`) are fixed,
   * the never-called `init_filament_option_keys()` now runs so
   * `set_num_filaments` actually sizes the per-filament vectors, and the
   * wasm shim normalizes them post-overrides. Verified under Node
   * (wasm/test_slice_painted.mjs) with and without a prime tower.
   */
  public paintedSliceEnabled = true;
  /** Fired whenever canonical active-plate preflight evidence changes. */
  public onPreflight: ((result: CanonicalSlicePreflightResult) => void) | null = null;
  private preflightResult: CanonicalSlicePreflightResult | null = null;
  private preflightRecomputeQueued = false;

  constructor(
    private readonly actionRegistry: ActionRegistry,
    options: OrcaWorkspaceOptions = {},
  ) {
    super();
    this.previewSessionFactory =
      options.previewSessionFactory ??
      (async (gcode, source, signal) => {
        const { WorkerGcodePreviewSession } = await import('../slicer/WorkerGcodePreviewSession');
        return WorkerGcodePreviewSession.create(gcode, source, signal);
      });
    this.previewSurfaceFactory =
      options.previewSurfaceFactory ?? ((surfaceOptions) => new GcodePreviewSurface(surfaceOptions));
    if (options.catalog) this.catalog = options.catalog;
    this.initialization = options.initialization;
    this.canonicalProject = CanonicalWorkspaceController.createEmpty({
      idSource: new UuidIdSource(cryptographicRandomWord),
      clock: () => new Date(),
      projectSerializer: options.projectSerializer,
      parent: this.workspace,
      mapping: {
        bedSizeMm: [PLATE_MM, PLATE_MM],
        worldUnitsPerMm: CURRENT_THREE_WORLD_UNITS_PER_MM,
      },
      initialProjectConfig: {
        printable_area: [`0x0`, `${PLATE_MM}x0`, `${PLATE_MM}x${PLATE_MM}`, `0x${PLATE_MM}`],
      },
      ...(options.fullSpectrumAutoPairPreferences
        ? { fullSpectrumAutoPairPreferences: options.fullSpectrumAutoPairPreferences }
        : {}),
    });
    this.uiCore = new UICore(this);
    this.palette.onChanged = () => {
      this.synchronizeHeadSlotLengths();
      void this.applyLiveSlicingConfiguration();
      this.xrShell?.draw();
      this.onPaletteChanged?.();
      this.recomputePreflight();
    };
    const unsubscribeCanonical = this.canonicalProject.subscribe(
      (change) => {
        if (change.sources.includes('project')) {
          this.markPublishedGcodeStale();
          this.revalidatePublishedGcode();
          this.onPlatesChanged?.();
          this.queuePreflightRecompute();
          this.refreshPaintOverlays();
          if (change.previous && change.previous.projectId !== change.current.projectId) this.projectReplaced();
          else if (this.explosionFactor !== 1) this.applyExplosion();
        }
        if (change.sources.includes('selection') || change.sources.includes('project')) {
          if ([...this.transformGestureOwners].some((owner) => !owner.selectionCurrent()))
            this.cancelTransformGestures();
          if (!this.activeTransformGesture) this.syncTransformProxy();
          // Every selection path lands here — click, select-all, the Objects
          // tree, an action — so the outline follows the canonical selection
          // rather than the one call site that happened to change it.
          this.refreshSelectionOutlines();
          this.refreshXrSelectionFilaments();
          this.onSelectionChanged?.(this.canonicalProject.getObjectsTree().selection.refs.length > 0);
        }
        this.onCanonicalStateChanged?.(change.current);
      },
      { emitCurrent: false },
    );
    this.lifecycleDisposers.push(unsubscribeCanonical);
  }

  /**
   * A new or opened project replaced the last one: its picks named the old
   * project's parts and its exploded view the old assembly, so the Measure
   * tool starts a fresh pair and the view is assembled again.
   */
  private projectReplaced(): void {
    if (this.measurePicks.length > 0) {
      this.measurePicks = [];
      this.refreshMeasureAnnotation();
      this.onMeasureStateChanged?.();
    }
    if (this.explosionFactor !== 1) {
      this.explosionFactor = 1;
      this.onExplosionChanged?.();
    }
  }

  private queuePreflightRecompute(): void {
    if (this.disposed || this.preflightRecomputeQueued || this.activeTransformGesture || this.drag) return;
    this.preflightRecomputeQueued = true;
    queueMicrotask(() => {
      this.preflightRecomputeQueued = false;
      if (this.disposed || this.activeTransformGesture || this.drag) return;
      this.recomputePreflight();
    });
  }

  /** Stable-ID scene projection; never a mutable model authority. */
  private projectedModels(plateId?: PlateId): ProjectedModelEntry[] {
    const entries: ProjectedModelEntry[] = [];
    for (const viewer of this.canonicalProject.surface.root.children) {
      const instance = getThreeProjectEntity(viewer);
      if (!instance || instance.kind !== 'instance' || (plateId && instance.plateId !== plateId)) continue;
      const display = viewer.children.find((child): child is THREE.Mesh => {
        const entity = getThreeProjectEntity(child);
        return child instanceof THREE.Mesh && entity?.kind === 'volume';
      });
      const volume = display ? getThreeProjectEntity(display) : undefined;
      if (!display || !volume?.volumeId) continue;
      entries.push({
        instanceId: instance.instanceId,
        objectId: instance.objectId,
        plateId: instance.plateId,
        volumeId: volume.volumeId,
        raw: display.geometry,
        display,
        viewer,
      });
    }
    return entries;
  }

  /** Read-only canonical transform of one instance, for diagnostics and E2E. */
  public getInstanceTransform(instanceId: InstanceId): Transform | undefined {
    return this.canonicalProject.getInstanceTransform(instanceId);
  }

  /** Read-only live boundary for diagnostics/E2E; returned summaries are immutable. */
  public getCanonicalSummary() {
    return this.canonicalProject.getSummary();
  }

  /** Typed canonical persistence boundary; no scene objects cross this port. */
  public createPersistenceProjectPort(): PersistenceProjectPort {
    return {
      read: () => {
        const summary = this.canonicalProject.getSummary();
        return {
          guard: this.canonicalProject.captureProjectExportGuard(),
          name: summary.projectName,
          dirty: summary.dirty,
        };
      },
      subscribe: (listener) => this.canonicalProject.subscribe(() => listener(), { emitCurrent: false }),
      serialize: (purpose, cancellation) => this.canonicalProject.serializeProjectSnapshot(cancellation, { purpose }),
      acknowledge: (guard) => this.canonicalProject.acknowledgeProjectExport(guard),
    };
  }

  public getProjectCoreStatus(): ProjectCoreStatus {
    return this.canonicalProject.getProjectCoreStatus();
  }

  public subscribeProjectCoreStatus(listener: (status: ProjectCoreStatus) => void): () => void {
    return this.canonicalProject.subscribeProjectCoreStatus(listener);
  }

  public setProjectCoreForcedTypescript(): void {
    this.canonicalProject.setProjectCoreForcedTypescript();
  }

  public markProjectCoreFallback(reason: string): void {
    this.canonicalProject.markProjectCoreFallback(reason);
  }

  public adoptRustProjectCore(
    spawn: () => SessionWorkerPort,
    onFallback?: (reason: string) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    return this.canonicalProject.enableRustProjectCore(spawn, { onFallback, signal });
  }

  public connectProjectPersistence(controller: ProjectPersistenceController): void {
    if (this.disposed) {
      controller.dispose();
      throw new Error('The workspace is closed.');
    }
    if (this.persistence) throw new Error('Project persistence is already connected.');
    this.persistence = controller;
    this.lifecycleDisposers.push(() => {
      controller.dispose();
      this.persistence = undefined;
    });
  }

  public updateRecoveryDirectory(rows: readonly RecoverySessionSummary[], message: string): void {
    if (this.disposed) return;
    this.recoverySessions = rows.map((row) => Object.freeze({ ...row }));
    this.recoveryStatus = message;
    this.refreshXrSheet();
  }

  public async projectRecovery(operation: 'recover' | 'download' | 'discard', id?: string): Promise<void> {
    if (!id) {
      if (xb.core.renderer?.xr?.isPresenting) {
        await this.loadImmersiveShell();
        if (!this.disposed) this.openXrSheet('xr-project-workspace');
      } else this.onRequestRecoveryView?.();
      return;
    }
    if (!this.persistence) throw new Error('Project recovery is unavailable.');
    if (operation === 'recover') await this.persistence.recoverSession(id);
    else if (operation === 'download') await this.persistence.downloadRecovery(id);
    else await this.persistence.discardRecovery(id);
  }

  public guardProjectNavigation(reason: NavigationReason): Promise<boolean> {
    if (this.persistence) return this.persistence.guardNavigation(reason);
    return Promise.resolve(!this.canonicalProject.getSummary().dirty);
  }

  /** The action registry's facts the canonical session decides. */
  public getCanonicalUiFacts(): CanonicalUiFacts {
    return this.canonicalProject.getUiFacts();
  }

  /** Read-only canonical hierarchy/selection snapshot for DOM and XR Objects surfaces. */
  public getObjectsTreeSnapshot(): CanonicalObjectsTreeSnapshot {
    return this.canonicalProject.getObjectsTree();
  }

  /** Observe canonical command boundaries without exposing mutable stores. */
  public subscribeCanonicalState(listener: () => void): () => void {
    return this.canonicalProject.subscribe(() => listener(), { emitCurrent: false });
  }

  /** Commit a typed Objects-tree selection through the canonical selection owner. */
  public setObjectsTreeSelection(
    refs: readonly ObjectTreeEntityRef[],
    primary: ObjectTreeEntityRef | undefined = refs.at(-1),
  ): void {
    this.canonicalProject.setObjectsTreeSelection(refs, primary);
  }

  /** Revision-bound filament options/effective assignments for the current Objects selection. */
  public getFilamentAssignmentSnapshot(refs?: readonly ObjectTreeEntityRef[]): CanonicalFilamentAssignmentSnapshot {
    return this.canonicalProject.getFilamentAssignmentSnapshot(refs);
  }

  /** Commit one guarded stable-ID assignment transaction across heterogeneous scopes. */
  public setFilamentAssignments(
    entities: readonly CanonicalFilamentAssignableEntityRef[],
    filamentId: FilamentId | null,
    guard: Readonly<{ sourceRevision: number; sourceHash: string }>,
  ): Promise<boolean> {
    return this.canonicalProject.setFilamentAssignments(entities, filamentId, guard);
  }

  /** Revision-bound physical/virtual library for the shared FullSpectrum editor. */
  public getVirtualFilamentLibrarySnapshot(): CanonicalVirtualFilamentLibrarySnapshot {
    return this.canonicalProject.getVirtualFilamentLibrarySnapshot();
  }

  /** Revision-bound layer events for the active plate, in print order. */
  public getLayerEventSnapshot(): CanonicalLayerEventSnapshot {
    return this.canonicalProject.getLayerEventSnapshot();
  }

  /**
   * Which event kinds the selected printer profile can actually perform.
   *
   * Pause, template, and colour change take their body from a profile setting;
   * when that setting is empty the engine emits an empty marker and the printer
   * does nothing. Offering such an event would be a silent no-op, so it is
   * reported as unsupported with the exact missing key instead.
   */
  public getLayerEventCapabilities(): readonly LayerEventCapability[] {
    const bodyKey: Readonly<Partial<Record<LayerEventType, string>>> = {
      pause: 'machine_pause_gcode',
      template: 'template_custom_gcode',
      'color-change': 'color_change_gcode',
    };
    return Object.freeze(
      (['pause', 'color-change', 'template', 'custom'] as const).map((type) => {
        const key = bodyKey[type];
        const value = key ? unambiguousProfileScalar(this.profile?.config[key]) : undefined;
        const supported = key === undefined || (value !== undefined && value.length > 0);
        return Object.freeze({
          type,
          label: LAYER_EVENT_LABELS[type],
          supported,
          ...(supported ? {} : { reason: `The selected printer profile has no ${key}.` }),
        });
      }),
    );
  }

  /**
   * One guarded layer-event change. Authoring an event changes what the machine
   * will do mid-print, so the published artifact is revalidated immediately:
   * the G-code on disk no longer matches the project that produced it.
   */
  public async mutateLayerEvent(request: CanonicalLayerEventMutationRequest): Promise<void> {
    await this.canonicalProject.mutateLayerEvent(request);
    this.revalidatePublishedGcode();
    this.setStatus(
      request.operation === 'delete'
        ? 'Removed the layer event; slice again to apply it.'
        : request.operation === 'edit'
          ? 'Updated the layer event; slice again to apply it.'
          : `Added a ${LAYER_EVENT_LABELS[request.type]} at ${request.topZMm.toFixed(2)} mm; slice again to apply it.`,
    );
  }

  /** One registry-routed, guarded canonical FullSpectrum lifecycle request. */
  public async mutateVirtualFilament(request: CanonicalVirtualFilamentMutationRequest): Promise<void> {
    const result = await this.canonicalProject.mutateVirtualFilament(request);
    this.revalidatePublishedGcode();
    this.onSelectionChanged?.(false);
    this.setStatus(
      result.operation === 'delete'
        ? result.outcome === 'tombstoned'
          ? 'Deleted the virtual filament as a reference-preserving tombstone.'
          : 'Deleted the virtual filament.'
        : result.operation === 'set-enabled'
          ? 'Updated virtual filament availability.'
          : result.operation === 'edit'
            ? 'Updated the virtual filament recipe.'
            : result.operation === 'duplicate'
              ? 'Duplicated the virtual filament recipe.'
              : 'Added the virtual filament recipe.',
    );
  }

  /** Apply the explicit app-level auto-pair preference through canonical reconciliation. */
  public async configureFullSpectrumAutoPairs(
    enabled: boolean,
    confirmation?: CanonicalAutoPairReconciliationConfirmation,
  ): Promise<CanonicalAutoPairReconciliationResult> {
    const result = await this.canonicalProject.setFullSpectrumAutoPairGenerationEnabled(enabled, confirmation);
    this.setStatus(
      !enabled
        ? 'Automatic virtual-filament pairs are off; existing recipes were preserved.'
        : result.status === 'confirmation-required'
          ? `Confirm generation of ${result.projectedPairCount} automatic pairs for ${result.physicalCount} physical filaments.`
          : result.status === 'reconciled'
            ? `Generated the complete ${result.projectedPairCount}-pair virtual-filament set.`
            : 'Automatic virtual-filament pairs are enabled and already current.',
    );
    return result;
  }

  public getFullSpectrumAutoPairPolicySnapshot(): CanonicalAutoPairPolicySnapshot {
    return this.canonicalProject.getFullSpectrumAutoPairPolicySnapshot();
  }

  /** Semantic role/range projection for the current typed Objects selection. */
  public getSemanticObjectEditorSnapshot(): CanonicalSemanticObjectEditorSnapshot | undefined {
    return this.canonicalProject.getSemanticObjectEditorSnapshot();
  }

  public createLayerRangeId(): LayerRangeId {
    return this.canonicalProject.createLayerRangeId();
  }

  public async convertSemanticVolumeRole(request: CanonicalSemanticVolumeRoleRequest): Promise<void> {
    await this.canonicalProject.convertSemanticVolumeRole(request);
    this.revalidatePublishedGcode();
    this.setStatus(t('workspace.orcaWorkspace.updatedTheSelectedPartRole', 'Updated the selected part role.'));
  }

  public async editSemanticLayerRange(request: CanonicalSemanticLayerRangeRequest): Promise<void> {
    await this.canonicalProject.editSemanticLayerRange(request);
    this.revalidatePublishedGcode();
    this.onSelectionChanged?.(false);
    this.setStatus(
      t('workspace.orcaWorkspace.updatedTheSelectedObjectHeight', 'Updated the selected object height ranges.'),
    );
  }

  /** Rename only entity kinds with a canonical editable-name command. */
  public async renameObjectsTreeEntity(
    entity: Extract<ObjectTreeEntityRef, { kind: 'object' | 'volume' }>,
    name: string,
  ): Promise<void> {
    if (entity.kind === 'object') await this.canonicalProject.renameObject(entity.id, name);
    else await this.canonicalProject.renameVolume(entity.id, name);
  }

  /** Select, activate the owning plate, and frame an Objects row in the DOM scene. */
  public async revealObjectsTreeEntity(entity: ObjectTreeEntityRef): Promise<void> {
    const tree = this.canonicalProject.getObjectsTree().projection;
    const rowKey = tree.entityRowKeys.get(`${entity.kind}:${entity.id}`);
    let row = rowKey ? tree.rowsByKey.get(rowKey) : undefined;
    let plateId: PlateId | undefined;
    let objectId: ObjectId | undefined;
    while (row) {
      if (row.entity?.kind === 'plate') plateId = row.entity.id;
      if (row.entity?.kind === 'object') objectId = row.entity.id;
      row = row.parentKey ? tree.rowsByKey.get(row.parentKey) : undefined;
    }
    if (!plateId) throw new Error(`Objects row ${entity.kind}:${entity.id} has no owning plate`);
    const wasActive = this.canonicalProject.getSummary().activePlateId === plateId;
    const expectedSelection = wasActive
      ? this.canonicalProject.getObjectsTree().selection
      : { refs: [{ kind: 'plate' as const, id: plateId }], primary: { kind: 'plate' as const, id: plateId } };
    const acknowledgement = await this.canonicalProject.activatePlate(plateId);
    // Activation may have committed while a newer edit or selection superseded
    // this reveal. Its late presentation must not replace that newer intent.
    if (
      this.disposed ||
      !this.canonicalProject.isSessionGuardCurrent(acknowledgement.guard) ||
      this.canonicalProject.getSummary().activePlateId !== plateId ||
      !selectionEqual(this.canonicalProject.getObjectsTree().selection, expectedSelection)
    )
      return;
    this.canonicalProject.setObjectsTreeSelection([entity], entity);

    const targets: THREE.Object3D[] = [];
    if (entity.kind === 'instance') {
      const instance = this.canonicalProject.surface.getInstanceGroup(entity.id);
      if (instance) targets.push(instance);
    } else {
      for (const model of this.projectedModels(plateId)) {
        if (entity.kind === 'object' && model.objectId !== entity.id) continue;
        if (entity.kind === 'volume' && model.volumeId !== entity.id) continue;
        if (entity.kind === 'layer-range' && model.objectId !== objectId) continue;
        targets.push(entity.kind === 'volume' ? model.display : model.viewer);
      }
    }
    if (this.orbitControls && targets.length > 0) {
      const bounds = new THREE.Box3();
      for (const target of targets) {
        target.updateWorldMatrix(true, true);
        bounds.expandByObject(target, true);
      }
      if (!bounds.isEmpty()) {
        this.orbitControls.target.copy(bounds.getCenter(new THREE.Vector3()));
        this.orbitControls.update();
      }
    }
    this.setStatus(`Revealed ${tree.rowsByKey.get(rowKey!)?.label ?? entity.kind} in the scene.`);
  }

  private synchronizeHeadSlotLengths(): void {
    const slots = synchronizedHeadSlots(this.profile, this.headFilaments, this.headNozzles, this.palette.count());
    this.headFilaments = slots.heads;
    this.headNozzles = slots.nozzles;
  }

  async init() {
    if (xb.core.input.raycaster) {
      xb.core.input.raycaster.sortFunction = raycastSortFunction;
    }
    xb.core.input.addReticles();

    this.addLights();
    // NOTE: the group is NOT scaled — XR Blocks' DragManager (platform
    // translate, rotation cylinder, panel pinch) breaks inside scaled
    // ancestors. Sizes are multiplied by WORKSPACE_SCALE directly.
    this.add(this.workspace);
    this.addBuildPlate();

    // Do not fetch the large local WASM slicer during first paint. Most first
    // visits are spent choosing a printer or inspecting the workspace; the
    // warm-up is scheduled after the first model arrives instead.
    // Profiles are a required capability with a visible, idempotent retry.
    const loadProfiles = () => {
      if (this.initialization) {
        void this.initialization.run('profiles', async (scope) => {
          this.lifecycleDisposers.push(() => scope.dispose());
          await scope.load(this.loadRequiredProfiles(scope.signal));
        });
      } else {
        const abort = new AbortController();
        this.lifecycleDisposers.push(() => abort.abort());
        void this.loadRequiredProfiles(abort.signal).catch((error) => {
          if (!this.disposed)
            this.setStatus(
              t('startup.profileError', 'Printer profiles: {reason}', {
                reason: error instanceof Error ? error.message : String(error),
              }),
            );
        });
      }
    };
    loadProfiles();
    const onOnline = () => {
      if (this.catalog.profiles.length === 0 && !this.disposed) loadProfiles();
    };
    window.addEventListener('online', onOnline);
    this.lifecycleDisposers.push(() => window.removeEventListener('online', onOnline));
    this.lifecycleDisposers.push(
      this.canonicalProject.subscribeProjectCoreStatus((status) => {
        if (status.authority === 'rust-wasm') void this.syncCatalogToProjectCore();
        void this.refreshSupportInterfaceEvaluation();
        void this.refreshShortPrimeTowerEvaluation();
      }),
    );
    this.lifecycleDisposers.push(
      this.subscribeCanonicalState(() => {
        void this.refreshSupportInterfaceEvaluation();
        void this.refreshShortPrimeTowerEvaluation();
      }),
    );
    this.slicer.onProgress = (p) => this.setStatus(`Slicing... ${p.message}`, p.percent);

    this.workspace.position.set(0, PLATE_Y, PLATE_Z);
    xb.core.camera.position.set(0, PLATE_Y + 0.35, PLATE_Z + 0.55);
    xb.core.camera.lookAt(0, PLATE_Y + 0.03, PLATE_Z);

    // To guarantee transient user activation for the file picker, we must
    // trigger it synchronously from the native WebXR select event, not
    // from XRBlocks' async loop or SpatialPanel's onTriggered.
    let activeSession: XRSession | null = null;
    const onSelect = () => this.checkLoadButtonAndTrigger();
    const onSessionStart = () => {
      activeSession?.removeEventListener('select', onSelect);
      const session = xb.core.renderer.xr.getSession();
      activeSession = session;
      session?.addEventListener('select', onSelect);
    };
    xb.core.renderer.xr.addEventListener('sessionstart', onSessionStart);
    this.lifecycleDisposers.push(() => {
      xb.core.renderer.xr.removeEventListener('sessionstart', onSessionStart);
      activeSession?.removeEventListener('select', onSelect);
      activeSession = null;
    });
  }

  private async loadRequiredProfiles(signal: AbortSignal): Promise<void> {
    if (this.catalog.profiles.length === 0) await this.catalog.load(signal);
    if (signal.aborted) throw signal.reason;
    if (this.disposed) throw new Error('The workspace is closed.');
    if (this.catalog.profiles.length === 0)
      throw new Error('No usable printer profiles were loaded. Retry when the connection is available.');
    await this.applyCatalogDefaultProfile();
    void this.syncCatalogToProjectCore();
  }

  /** Release every listener, subscription, UI card, and owned GPU resource. */
  override dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearToolpathPreview();
    this.unsavedDecisionResolve?.('cancel');

    this.actionContext = undefined;
    this.actionStateRefreshers.clear();
    this.sceneGestureGuard.dispose();
    this.cancelTransformGestures();
    this.cancelPaintStroke();
    this.paintOverlays.clear((overlay) => this.disposeOverlayResource(overlay));
    this.paintServiceInstance = null;
    this.onPaintStateChanged = null;
    for (const dispose of this.lifecycleDisposers.splice(0).reverse()) dispose();
    this.palette.onChanged = null;
    this.activeCanonicalSlicer?.dispose();
    this.activeCanonicalSlicer = null;
    this.canonicalProject.dispose();
    this.uiCore.dispose();
    this.orbitControls?.dispose();
    this.orbitControls = null;
    if (this.transformControls) {
      this.transformControls.detach();
      this.remove(this.transformControls.getHelper());
      this.transformControls.dispose();
      this.transformControls = null;
    }

    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    this.workspace.traverse((object) => {
      const renderable = object as THREE.Mesh | THREE.LineSegments;
      if (renderable.geometry) geometries.add(renderable.geometry);
      if (Array.isArray(renderable.material)) {
        for (const material of renderable.material) materials.add(material);
      } else if (renderable.material) {
        materials.add(renderable.material);
      }
    });
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    this.clear();
  }

  /** Where 2D navigation should orbit: the build plate's center. Derived
   *  from the live workspace pose so camera and plate can't drift apart. */
  public plateFocus(): THREE.Vector3 {
    return this.workspace.position.clone().add(new THREE.Vector3(0, 0.03, 0));
  }

  /**
   * Snap the 2D camera to a preset view (Orca's View menu). World axes: +X =
   * printer right, +Y = up, +Z = toward the viewer (printer front), so the
   * offsets below read as the named face. No-op visually in XR (the headset
   * drives the camera and OrbitControls is disabled), harmless if called there.
   */
  public setCameraView(view: string) {
    this.frameCameraView(view);
    this.setStatus(`View: ${view}`);
  }

  /**
   * Put the camera on one of the named views without announcing it.
   *
   * Every offset is a multiple of the plate's own span rather than a fixed
   * distance in metres, so a 400 mm bed is framed the same way a 180 mm one is:
   * filling the viewport, which is what a slicer's default view does. A fixed
   * 0.6 m happened to be right for a 200 mm plate and only for that.
   */
  public frameCameraView(view: string) {
    const cam = xb.core.camera;
    const t = this.plateFocus();
    const span = Math.max(this.bedMm.x, this.bedMm.y) * MM * WORKSPACE_SCALE;
    const R = span * 2.15;
    // Tiny Z on top/bottom avoids the straight-down gimbal lock in OrbitControls.
    const OFF: Record<string, [number, number, number]> = {
      default: [0, span, span * 1.7],
      top: [0, R, 0.0015],
      bottom: [0, -R, 0.0015],
      front: [0, span * 0.17, R],
      rear: [0, span * 0.17, -R],
      left: [-R, span * 0.17, 0],
      right: [R, span * 0.17, 0],
    };
    const o = OFF[view] ?? OFF.default;
    cam.position.set(t.x + o[0], t.y + o[1], t.z + o[2]);
    cam.lookAt(t);
    if (this.orbitControls) {
      this.orbitControls.target.copy(t);
      this.orbitControls.update();
    }
  }

  public setup2DControls(canvas: HTMLCanvasElement) {
    this.transformControls = new TransformControls(xb.core.camera, canvas);
    const onDraggingChanged = (event: { value: unknown }) => {
      if (this.orbitControls) this.orbitControls.enabled = !event.value;
      if (event.value) {
        this.cancelTransformGestures();
        this.transformGestureSequence += 1;
        this.syncTransformProxy();
        const selection = this.captureSelectedInstanceOrigins();
        if (selection) {
          const id = `transform-controls:${this.transformGestureSequence}`;
          this.activeTransformGesture = {
            id,
            origins: selection.origins,
            initialPivotTransform: transformFromObject(this.transformProxy),
            owner: this.ownTransformGesture(
              selection.origins.map((origin) => origin.instanceId),
              id,
              'dom-scene',
            ),
          };
        }
      } else {
        const gesture = this.activeTransformGesture;
        this.activeTransformGesture = undefined;
        if (gesture) void this.finishTransformGesture(gesture.owner, this.transformGestureSequence);
        else this.syncTransformProxy();
      }
    };
    const onTransformChanged = () => {
      const gesture = this.activeTransformGesture;
      if (!gesture) return;
      const current = transformFromObject(this.transformProxy);
      try {
        gesture.owner.update(
          gizmoDragChanges(gesture.origins, gesture.initialPivotTransform, current, this.transformMode()),
        );
      } catch (error) {
        this.cancelTransformGestures();
        this.setStatus(
          t('workspace.orcaWorkspace.transformStopped', 'Transform stopped: {reason}', {
            reason: (error as Error).message,
          }),
        );
        this.syncTransformProxy();
      }
    };
    this.transformControls.addEventListener('dragging-changed', onDraggingChanged);
    this.transformControls.addEventListener('objectChange', onTransformChanged);
    const controls = this.transformControls;
    this.lifecycleDisposers.push(() => {
      controls.removeEventListener('dragging-changed', onDraggingChanged);
      controls.removeEventListener('objectChange', onTransformChanged);
    });
    this.canonicalProject.surface.root.add(this.transformProxy);
    this.add(this.transformControls.getHelper());

    if (this.models.length > 0) {
      this.selectModel(this.models[this.models.length - 1]);
    } else {
      this.unselectModel();
    }

    this.setupSelectionRaycaster(canvas);
  }

  /** Handler seam: mutations reach this method only after registry availability checks. */
  public applyTransformEdit(request: TransformEditRequest): Promise<AsyncSessionAcknowledgement<void>> {
    const { changes, gestureId, guard, signal } = request;
    return changes.length === 1
      ? this.canonicalProject.setInstanceTransform(changes[0].instanceId, changes[0].transform, gestureId, {
          guard,
          signal,
        })
      : this.canonicalProject.setInstanceTransforms(changes, gestureId, { guard, signal });
  }

  public async applyLayOnFace(request: NonNullable<ActionInvocation['layOnFace']>): Promise<void> {
    await this.canonicalProject.layInstanceOnFace(request.instanceId, request.localNormal);
  }

  private async invokeTransformEdit(
    mode: MultiInstanceTransformMode,
    request: TransformEditRequest,
    surface: ActionSurface,
  ): Promise<AsyncSessionAcknowledgement<void>> {
    const context = this.actionContext;
    if (!context || this.disposed) throw new Error('The editing surface is closed.');
    const completion = await this.actionRegistry.invokeWithResult(`tool_${mode}`, surface, context, context.ui.get(), {
      transformEdit: request,
    });
    if (!completion.invoked) throw new Error(completion.reason);
    if (!completion.result || completion.result.kind !== 'project-edit')
      throw new Error('The transform could not be confirmed. Review the current model before editing again.');
    return completion.result.acknowledgement;
  }

  private ownTransformGesture(ids: readonly InstanceId[], id: string, surface: ActionSurface): AsyncTransformGesture {
    const mode = this.transformMode();
    const owner = this.canonicalProject.beginTransformGesture(ids, id, (changes, guard, signal) =>
      this.invokeTransformEdit(mode, { changes, gestureId: id, guard, signal }, surface),
    );
    this.transformGestureOwners.add(owner);
    return owner;
  }

  private cancelTransformGestures(): void {
    this.transformGestureSequence += 1;
    for (const owner of this.transformGestureOwners) owner.cancel();
    this.transformGestureOwners.clear();
    this.activeTransformGesture = undefined;
    this.drag = null;
  }

  private async finishTransformGesture(owner: AsyncTransformGesture, sequence: number): Promise<void> {
    try {
      await owner.finish();
    } catch (error) {
      if (!this.disposed && sequence === this.transformGestureSequence)
        this.setStatus(
          t('workspace.orcaWorkspace.transformStopped', 'Transform stopped: {reason}', {
            reason: (error as Error).message,
          }),
        );
    } finally {
      this.transformGestureOwners.delete(owner);
      if (!this.disposed && sequence === this.transformGestureSequence) {
        this.syncTransformProxy();
        this.revalidatePublishedGcode();
        this.recomputePreflight();
        this.onSelectionTransformChanged?.();
      }
    }
  }

  public selectModel(entry: ProjectedModelEntry, extendSelection = false) {
    // Track the selection in both shells so Repair / Delete / Boolean /
    // Auto-orient have a target; the transform gizmo is 2D-only.
    if (extendSelection) {
      const selected = this.canonicalProject.getSummary().selectedInstanceIds;
      const next = selected.includes(entry.instanceId)
        ? selected.filter((instanceId) => instanceId !== entry.instanceId)
        : [...selected, entry.instanceId];
      this.canonicalProject.setObjectsTreeSelection(
        next.map((instanceId) => ({ kind: 'instance', id: instanceId })),
        next.length > 0 ? { kind: 'instance', id: next.at(-1)! } : undefined,
      );
    } else {
      this.canonicalProject.selectInstance(entry.instanceId);
    }
    this.syncTransformProxy();
    if (this.transformControls && !xb.core.renderer.xr.isPresenting && this.selectedModel) {
      this.add(this.transformControls.getHelper());
      this.transformControls.attach(this.transformProxy);
      this.transformControls.getHelper().visible = true;
      this.setTool(this.tool);
      this.setStatus(`Selected model`);
    } else if (this.transformControls && !this.selectedModel) {
      this.transformControls.detach();
      this.transformControls.getHelper().visible = false;
      this.remove(this.transformControls.getHelper());
    }
    if (this.onSelectionChanged) this.onSelectionChanged(this.selectedModel !== null);
  }

  /** Select every visible instance on the active plate by stable identity. */
  public selectAllModels(): void {
    const entries = this.models;
    if (entries.length === 0) {
      this.unselectModel();
      return;
    }
    const refs = entries.map((entry) => ({ kind: 'instance' as const, id: entry.instanceId }));
    this.canonicalProject.setObjectsTreeSelection(refs, refs.at(-1));
    this.syncTransformProxy();
    if (this.transformControls && !xb.core.renderer.xr.isPresenting) {
      this.add(this.transformControls.getHelper());
      this.transformControls.attach(this.transformProxy);
      this.transformControls.getHelper().visible = true;
      this.setTool(this.tool);
    }
    this.setStatus(`Selected ${entries.length} model${entries.length === 1 ? '' : 's'}`);
    this.onSelectionChanged?.(true);
  }

  /** Drop every selected active-plate instance independently onto canonical Z=0. */
  public async dropSelectedToBed(): Promise<void> {
    const selection = this.captureSelectedInstanceOrigins();
    if (!selection) {
      this.setStatus(
        t('workspace.orcaWorkspace.selectAModelInstanceTo', 'Select a model instance to drop to the bed.'),
      );
      return;
    }
    const result = await this.canonicalProject.dropInstancesToBed(selection.origins.map((origin) => origin.instanceId));
    if (this.disposed) return;
    this.syncTransformProxy();
    this.revalidatePublishedGcode();
    this.recomputePreflight();
    this.onSelectionTransformChanged?.();
    const moved = result.instances.filter((instance) => instance.deltaZMm !== 0).length;
    this.setStatus(
      moved === 0
        ? result.instances.length === 1
          ? 'The selected model is already on the bed.'
          : 'The selected models are already on the bed.'
        : `Dropped ${moved} model${moved === 1 ? '' : 's'} to the bed.`,
    );
  }

  public getSelectedModelPosition(): THREE.Vector3 | null {
    const selected = this.selectedModel;
    const instance = selected ? this.canonicalProject.getInstance(selected.instanceId) : undefined;
    return instance ? new THREE.Vector3().fromArray(instance.transform.translationMm) : null;
  }
  public getSelectedModelRotation(): THREE.Euler | null {
    const selected = this.selectedModel;
    const instance = selected ? this.canonicalProject.getInstance(selected.instanceId) : undefined;
    return instance ? new THREE.Euler(...eulerFromQuaternion(instance.transform.rotation)) : null;
  }
  /** The selected (primary) instance's canonical transform, which the inspector's fields show. */
  public getSelectedModelTransform(): Transform | null {
    const selected = this.selectedModel;
    const instance = selected ? this.canonicalProject.getInstance(selected.instanceId) : undefined;
    return instance ? instance.transform : null;
  }
  public getSelectedModelScale(): THREE.Vector3 | null {
    const selected = this.selectedModel;
    const instance = selected ? this.canonicalProject.getInstance(selected.instanceId) : undefined;
    return instance ? new THREE.Vector3().fromArray(instance.transform.scale) : null;
  }
  public async setSelectedModelPosition(x: number, y: number, z: number) {
    const selected = this.selectedModel;
    const instance = selected ? this.canonicalProject.getInstance(selected.instanceId) : undefined;
    if (!selected || !instance) return;
    await this.commitSelectedPrimaryTransform(withTransformFieldInput('move', instance.transform, [x, y, z]), 'move');
    if (this.disposed) return;
    this.syncTransformProxy();
    this.revalidatePublishedGcode();
    this.onSelectionTransformChanged?.();
  }
  public async setSelectedModelRotation(x: number, y: number, z: number) {
    const selected = this.selectedModel;
    const instance = selected ? this.canonicalProject.getInstance(selected.instanceId) : undefined;
    if (!selected || !instance) return;
    await this.commitSelectedPrimaryTransform(
      withTransformFieldInput('rotate', instance.transform, [x, y, z]),
      'rotate',
    );
    if (this.disposed) return;
    this.syncTransformProxy();
    this.revalidatePublishedGcode();
    this.onSelectionTransformChanged?.();
  }
  public async setSelectedModelScale(x: number, y: number, z: number) {
    const selected = this.selectedModel;
    const instance = selected ? this.canonicalProject.getInstance(selected.instanceId) : undefined;
    if (!selected || !instance) return;
    await this.commitSelectedPrimaryTransform(withTransformFieldInput('scale', instance.transform, [x, y, z]), 'scale');
    if (this.disposed) return;
    this.syncTransformProxy();
    this.revalidatePublishedGcode();
    this.onSelectionTransformChanged?.();
  }

  public unselectModel() {
    this.canonicalProject.clearSelection();
    if (this.transformControls) {
      this.transformControls.detach();
      this.transformControls.getHelper().visible = false;
      this.remove(this.transformControls.getHelper());
      this.setStatus(t('workspace.orcaWorkspace.modelUnselected', 'Model unselected'));
    }
    if (this.onSelectionChanged) this.onSelectionChanged(false);
  }

  /**
   * One tool at a time, as Orca's gizmos: the transform handles stand over a
   * selection only while Move, Rotate or Scale is the tool. Under any other a
   * press that began on a handle was a drag as well as the tool's stroke,
   * click or pick (TransformControls listens on the same canvas), and the
   * handles hid what was painted or measured.
   */
  private syncTransformControlsVisibility(): void {
    const controls = this.transformControls;
    if (!controls) return;
    const shown =
      TRANSFORM_TOOLS.has(this.tool) &&
      this.canonicalProject.getSummary().selectedInstanceIds.length > 0 &&
      xb.core.renderer?.xr?.isPresenting !== true;
    if (shown) {
      this.add(controls.getHelper());
      controls.attach(this.transformProxy);
      controls.getHelper().visible = true;
    } else {
      controls.detach();
      controls.getHelper().visible = false;
      this.remove(controls.getHelper());
    }
  }

  private syncTransformProxy(): void {
    const selection = this.captureSelectedInstanceOrigins();
    if (!selection) {
      if (this.transformControls) {
        this.transformControls.detach();
        this.transformControls.getHelper().visible = false;
        this.remove(this.transformControls.getHelper());
      }
      return;
    }
    const pose = transformProxyPose(
      selection,
      (instanceId) => this.canonicalProject.getInstance(instanceId),
      (instanceIds) => this.canonicalProject.getInstanceBounds(instanceIds),
    );
    if (!pose) return;
    this.transformProxy.position.fromArray(pose.position);
    this.transformProxy.quaternion.fromArray(pose.quaternion);
    this.transformProxy.scale.fromArray(pose.scale);
    this.transformProxy.updateMatrix();
    this.transformProxy.updateMatrixWorld(true);
  }

  private captureSelectedInstanceOrigins():
    | {
        readonly primaryInstanceId: InstanceId;
        readonly origins: readonly MultiInstanceTransformOrigin[];
      }
    | undefined {
    return selectedInstanceOrigins(this.canonicalProject.getSummary(), (instanceId) =>
      this.canonicalProject.getInstance(instanceId),
    );
  }

  private async commitSelectedPrimaryTransform(
    currentPrimaryTransform: Transform,
    mode: MultiInstanceTransformMode,
    surface: ActionSurface = 'dom-inspector',
  ): Promise<void> {
    const selection = this.captureSelectedInstanceOrigins();
    if (!selection) return;
    const changes = primaryTransformEdit(selection.origins, selection.primaryInstanceId, currentPrimaryTransform, mode);
    await this.invokeTransformEdit(mode, { changes }, surface);
  }

  private transformMode(): MultiInstanceTransformMode {
    return this.tool === 'rotate' ? 'rotate' : this.tool === 'scale' ? 'scale' : 'move';
  }

  /**
   * A screen point where clicking really does hit this instance (automation).
   *
   * Where the model's *centre* projects is not the same question, and answering
   * that one is what made this necessary: the fixture's own model has a
   * projected centre that no ray through it intersects, which is ordinary for a
   * shape that is not convex. So this searches the model's projected extent and
   * returns a point **the picker itself confirms**, or null when there is
   * genuinely none — a browser test that clicks a guessed pixel is a test that
   * fails whenever the camera moves.
   */
  public getInstancePickPoint(instanceId: InstanceId): { clientX: number; clientY: number } | null {
    const canvas = this.selectionCanvas;
    const entry = this.models.find((model) => model.instanceId === instanceId);
    if (!canvas || !entry) return null;
    const rect = canvas.getBoundingClientRect();
    const box = new THREE.Box3().setFromObject(entry.display);
    if (box.isEmpty()) return null;
    let left = Number.POSITIVE_INFINITY;
    let right = Number.NEGATIVE_INFINITY;
    let top = Number.POSITIVE_INFINITY;
    let bottom = Number.NEGATIVE_INFINITY;
    for (const x of [box.min.x, box.max.x]) {
      for (const y of [box.min.y, box.max.y]) {
        for (const z of [box.min.z, box.max.z]) {
          const projected = new THREE.Vector3(x, y, z).project(xb.core.camera);
          const clientX = rect.left + ((projected.x + 1) / 2) * rect.width;
          const clientY = rect.top + ((1 - projected.y) / 2) * rect.height;
          left = Math.min(left, clientX);
          right = Math.max(right, clientX);
          top = Math.min(top, clientY);
          bottom = Math.max(bottom, clientY);
        }
      }
    }
    left = Math.max(left, rect.left);
    right = Math.min(right, rect.right);
    top = Math.max(top, rect.top);
    bottom = Math.min(bottom, rect.bottom);
    if (!(right > left) || !(bottom > top)) return null;
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const steps = 8;
    for (let row = 0; row <= steps; row += 1) {
      for (let column = 0; column <= steps; column += 1) {
        const clientX = left + ((right - left) * column) / steps;
        const clientY = top + ((bottom - top) * row) / steps;
        pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, xb.core.camera);
        if (raycaster.intersectObject(entry.display, true).length > 0) return { clientX, clientY };
      }
    }
    return null;
  }

  /** True when this instance is already part of the canonical selection. */
  private isInstanceSelected(instanceId: InstanceId): boolean {
    return this.canonicalProject.getSummary().selectedInstanceIds.includes(instanceId);
  }

  private setupSelectionRaycaster(canvas: HTMLCanvasElement) {
    this.selectionCanvas = canvas;
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downX = 0,
      downY = 0;

    const pointerRay = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, xb.core.camera);
      return raycaster;
    };

    const onPointerDown = (event: PointerEvent) => {
      downX = event.clientX;
      downY = event.clientY;
      if (!(this.tool in PAINT_TOOL_CHANNELS) || xb.core.renderer.xr.isPresenting || event.button !== 0) return;
      if (this.beginPaintStroke(pointerRay(event), event.pointerId)) {
        // A paint gesture owns the pointer: orbiting would fight the stroke.
        if (this.orbitControls) this.orbitControls.enabled = false;
        canvas.setPointerCapture?.(event.pointerId);
        event.preventDefault();
      }
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!this.paintStroke || event.pointerId !== this.paintStroke.pointerId) return;
      const [hit] = pointerRay(event).intersectObject(this.paintStroke.display, false);
      if (hit) this.samplePaintStroke(hit);
    };

    const finishPaintGesture = (event: PointerEvent, cancelled: boolean) => {
      if (!this.paintStroke || event.pointerId !== this.paintStroke.pointerId) return false;
      canvas.releasePointerCapture?.(event.pointerId);
      if (cancelled) this.cancelPaintStroke();
      // The stroke reports its own outcome when the session acknowledges it.
      else void this.endPaintStroke();
      if (this.orbitControls) this.orbitControls.enabled = true;
      return true;
    };

    const onPointerUp = (event: PointerEvent) => {
      if (finishPaintGesture(event, false)) return;
      if (xb.core.renderer.xr.isPresenting) return;
      if (this.tool in PAINT_TOOL_CHANNELS) return;
      if (this.tool === 'lay_on_face') {
        const dragX = Math.abs(event.clientX - downX);
        const dragY = Math.abs(event.clientY - downY);
        if (dragX <= 10 && dragY <= 10) void this.layPickedFacetOnBed(pointerRay(event));
        return;
      }
      if (this.tool === 'measure') {
        const dragX = Math.abs(event.clientX - downX);
        const dragY = Math.abs(event.clientY - downY);
        if (dragX <= 10 && dragY <= 10) this.pickMeasureFeature(pointerRay(event));
        return;
      }
      if (this.tool === 'brim_ears') {
        const dragX = Math.abs(event.clientX - downX);
        const dragY = Math.abs(event.clientY - downY);
        if (dragX <= 10 && dragY <= 10) this.placeBrimEar(pointerRay(event));
        return;
      }
      if (this.transformControls && (this.transformControls as unknown as { dragging: boolean }).dragging) return;

      const dx = event.clientX - downX;
      const dy = event.clientY - downY;
      if (Math.abs(dx) > 10 || Math.abs(dy) > 10) return; // It was a drag

      const rect = canvas.getBoundingClientRect();
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

      raycaster.setFromCamera(pointer, xb.core.camera);

      // Don't unselect if they clicked the transform gizmo directly
      if (this.transformControls && (this.transformControls as unknown as { axis: string | null }).axis !== null) {
        return;
      }

      let hitModel = false;
      for (const entry of this.models) {
        const intersects = raycaster.intersectObject(entry.display, true);
        if (intersects.length > 0) {
          hitModel = true;
          this.selectModel(entry, event.shiftKey || event.ctrlKey || event.metaKey);
          break;
        }
      }

      if (!hitModel) {
        this.unselectModel();
      }
    };
    const onPointerCancel = (event: PointerEvent) => {
      finishPaintGesture(event, true);
    };
    const onPaintEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !this.paintStroke) return;
      this.cancelPaintStroke();
      if (this.orbitControls) this.orbitControls.enabled = true;
      this.setStatus(t('workspace.orcaWorkspace.paintStrokeCancelled', 'Paint stroke cancelled.'));
    };
    /**
     * Right-click classifies what is under the pointer and selects it (P11.2).
     *
     * Selecting first is what makes the menu truthful: every object action is
     * gated on the selection, so a menu opened without selecting would offer
     * rows disabled for a reason the operator just disproved by clicking the
     * model. Upstream behaves the same way, and it is the behaviour that lets
     * one action model serve the menu bar and the right-click alike.
     */
    const onContextMenu = (event: MouseEvent) => {
      if (xb.core.renderer.xr.isPresenting) return;
      const rect = canvas.getBoundingClientRect();
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, xb.core.camera);
      let target: ContextTarget = 'plate';
      let instanceId: InstanceId | null = null;
      for (const entry of this.models) {
        if (raycaster.intersectObject(entry.display, true).length > 0) {
          target = 'object';
          instanceId = entry.instanceId;
          // Additive selection is deliberately not honoured here: a right-click
          // that silently extended a selection would run the chosen action on
          // models the operator did not point at.
          if (!this.isInstanceSelected(entry.instanceId)) this.selectModel(entry, false);
          break;
        }
      }
      if (!this.onRequestSceneContextMenu) return;
      event.preventDefault();
      this.onRequestSceneContextMenu({ target, instanceId, clientX: event.clientX, clientY: event.clientY });
    };

    canvas.addEventListener('contextmenu', onContextMenu);
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', onPaintEscape);
    this.lifecycleDisposers.push(() => {
      canvas.removeEventListener('contextmenu', onContextMenu);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('keydown', onPaintEscape);
    });
  }

  private tool: WorkspaceGizmoTool = 'move';
  /** The set of filament slots — shared by paint, 3MF display, and slicing. */
  public palette = new FilamentPalette();
  /** Virtual (mixed) filaments adopted from the loaded FullSpectrum 3MF —
   *  read-only in the UI; their display colors match the desktop app. */
  public virtualFilaments: VirtualFilament[] = [];
  private wipeTowerGhost: THREE.Group | null = null;
  private headFilaments: HeadFilamentSelection[] = [];
  private headNozzles: string[] = [];
  private applyingProfile = false;
  private headsContainer: UIPanel | null = null;
  private xrSelectionFilamentContainer: UIPanel | null = null;

  // ---------------------------------------------------------------------------
  // Canonical colour painting (P4.2–P4.4)
  // ---------------------------------------------------------------------------

  private paintServiceInstance: PaintStrokeService | null = null;
  private paintOverlays = new PaintOverlayRegistry<THREE.Mesh, VolumeId, THREE.Mesh, PaintOverlayColorMeta>();
  private activeColorRemapPreview: {
    readonly revision: number;
    readonly scopeObjectIds: ReadonlySet<ObjectId> | null;
    readonly colorBySource: ReadonlyMap<FilamentId | null, string>;
  } | null = null;
  private paintPreviewOverlay: THREE.Mesh | null = null;
  private paintPreviewHiddenOverlay: THREE.Mesh | null = null;
  private paintStroke: {
    volumeId: VolumeId;
    display: THREE.Mesh;
    /** Where the part sits on the bed, so the brush measures bed millimetres. */
    placement?: PaintPlacement;
    triangles: Set<number>;
    channel: PaintChannel;
    mode: 'paint' | 'erase';
    value?: JsonValue;
    refinement?: FacetRefinedRootSet;
    guard?: FacetAnnotationGuard;
    previousLocal?: THREE.Vector3;
    pointerId: number;
  } | null = null;
  private paintSettings: PaintToolSettings = { tool: 'circle', radiusMm: 4, smartFillAngleDegrees: 30 };
  private paintFilamentId: FilamentId | undefined;
  private paintMode: 'paint' | 'erase' = 'paint';
  private paintChannel: PaintChannel = 'color';
  /** Assigned state for the non-colour channels, e.g. support `enforce`. */
  private paintChannelValue: Record<Exclude<PaintChannel, 'color'>, JsonValue> = { ...DEFAULT_CHANNEL_VALUE };

  private get paintService(): PaintStrokeService {
    if (!this.paintServiceInstance) this.paintServiceInstance = this.canonicalProject.createPaintStrokeService();
    return this.paintServiceInstance;
  }

  /**
   * Painted-facet total of one channel (the active paint channel by default),
   * for diagnostics, automation, and end-to-end verification.
   */
  public getPaintedFacetCount(channel?: PaintChannel, plateId?: PlateId): number {
    const target = channel ?? PAINT_TOOL_CHANNELS[this.tool] ?? this.paintChannel;
    let total = 0;
    for (const snapshot of this.canonicalProject
      .getFacetOverlayByVolume(target, plateId ?? this.activePlateId)
      .values()) {
      if (snapshot.refinement) total += facetRefinementAssignedLeafCount(snapshot.refinement);
      else for (const assignment of snapshot.assignments) total += assignment.triangles.length;
    }
    return total;
  }

  /** Palette rows for paint surfaces; every row carries a stable identity. */
  public getPaintPalette(includeUnavailable = false): PaintPalette {
    return this.canonicalProject.getPaintPalette({ includeUnavailable });
  }

  public getPaintToolState(): {
    readonly settings: PaintToolSettings;
    readonly filamentId?: FilamentId;
    readonly mode: 'paint' | 'erase';
    readonly active: boolean;
    readonly channel: PaintChannel;
    readonly channelState: JsonValue;
  } {
    return Object.freeze({
      settings: Object.freeze({ ...this.paintSettings }),
      ...(this.paintFilamentId ? { filamentId: this.paintFilamentId } : {}),
      mode: this.paintMode,
      active: this.tool in PAINT_TOOL_CHANNELS,
      channel: this.paintChannel,
      channelState:
        this.paintChannel === 'color'
          ? (this.paintFilamentId ?? null)
          : this.paintChannelValue[this.paintChannel as Exclude<PaintChannel, 'color'>],
    });
  }

  /** Select the facet channel the next stroke authors. */
  public setPaintChannel(channel: PaintChannel): void {
    this.paintChannel = channel;
    if (channel !== 'color' && this.paintMode === 'paint') {
      this.paintChannelValue[channel as Exclude<PaintChannel, 'color'>] ??=
        DEFAULT_CHANNEL_VALUE[channel as Exclude<PaintChannel, 'color'>];
    }
    this.refreshPaintOverlays();
    this.onPaintStateChanged?.();
  }

  /** Choose the assigned state for a non-colour channel (enforce/block, ...). */
  public setPaintChannelState(state: JsonValue): void {
    if (this.paintChannel === 'color') return;
    this.paintChannelValue[this.paintChannel as Exclude<PaintChannel, 'color'>] = state;
    this.paintMode = 'paint';
    this.setStatus(`Paint ${channelLabel(this.paintChannel)}: ${String(state)}`);
    this.onPaintStateChanged?.();
  }

  /** Value the next stroke assigns, or undefined when erasing. */
  private activePaintValue(): JsonValue | undefined {
    if (this.paintMode === 'erase') return undefined;
    if (this.paintChannel === 'color') return this.paintFilamentId;
    return this.paintChannelValue[this.paintChannel as Exclude<PaintChannel, 'color'>];
  }

  /** Choose the stable filament a stroke assigns; `undefined` erases. */
  public setPaintFilament(filamentId: FilamentId | undefined): void {
    if (filamentId) {
      const entry = this.getPaintPalette(true).entries.find(
        (candidate: PaintPalette['entries'][number]) => candidate.filamentId === filamentId,
      );
      if (!entry) {
        this.setStatus(t('workspace.orcaWorkspace.thatFilamentIsNotIn', 'That filament is not in this project.'));
        return;
      }
      if (!entry.selectable) {
        this.setStatus(entry.unavailableReason ?? 'That filament cannot be painted.');
        return;
      }
      this.paintFilamentId = filamentId;
      this.paintMode = 'paint';
      this.setStatus(`Paint colour: ${entry.name}`);
    } else {
      this.paintFilamentId = undefined;
      this.paintMode = 'erase';
      this.setStatus(t('workspace.orcaWorkspace.paintColourEraseToDefault', 'Paint colour: erase to default'));
    }
    this.onPaintStateChanged?.();
  }

  /** Select a palette row by its displayed `1`–`9` shortcut. */
  public setPaintFilamentByNumber(keyboardNumber: number): boolean {
    const entry = this.getPaintPalette().entries.find(
      (candidate: PaintPalette['entries'][number]) => candidate.keyboardNumber === keyboardNumber,
    );
    if (!entry?.filamentId) return false;
    this.setPaintFilament(entry.filamentId);
    return true;
  }

  public setPaintTool(tool: PaintToolKind): void {
    this.paintSettings = { ...this.paintSettings, tool };
    this.setStatus(`Paint tool: ${tool}`);
    this.onPaintStateChanged?.();
  }

  public setPaintSettings(settings: Partial<PaintToolSettings>): void {
    this.paintSettings = { ...this.paintSettings, ...settings };
    this.onPaintStateChanged?.();
  }

  public setPaintMode(mode: 'paint' | 'erase'): void {
    this.paintMode = mode;
    this.onPaintStateChanged?.();
  }

  /** Erase every colour facet on the selected volumes ("Erase all"). */
  public async eraseAllPaint(): Promise<number> {
    const volumes = this.paintableSelectedVolumes();
    if (volumes.length === 0) {
      this.setStatus(`Select a model to erase its ${channelLabel(this.paintChannel)} painting.`);
      return 0;
    }
    let cleared = 0;
    for (const volumeId of volumes) {
      const result = await this.paintService.submitClear(volumeId, this.paintChannel);
      if (result.status === 'applied') cleared += 1;
    }
    this.refreshPaintOverlays();
    this.setStatus(
      cleared > 0
        ? `Erased ${channelLabel(this.paintChannel)} painting on ${cleared} part(s).`
        : 'Nothing was painted.',
    );
    return cleared;
  }

  // ---------------------------------------------------------------------
  // Smart Paint (P4.9). The assistant only proposes; every mutation below
  // goes through the same canonical paint service manual strokes use.
  // ---------------------------------------------------------------------

  private smartPaintSessionInstance: AiPaintSession | null = null;
  private smartPaintConsent: { geometry: boolean; image: boolean } = { geometry: false, image: false };
  private smartPaintPrompt = '';
  private smartPaintImageBase64: string | undefined;
  private smartPaintBusy = false;
  private smartPaintError: string | undefined;
  public onSmartPaintStateChanged: (() => void) | null = null;

  private get smartPaintSession(): AiPaintSession {
    if (!this.smartPaintSessionInstance) {
      this.smartPaintSessionInstance = this.canonicalProject.createAiPaintSession(new LazyGeminiAiPaintPort());
    }
    return this.smartPaintSessionInstance;
  }

  /** Everything a Smart Paint surface renders; no value is invented here. */
  public getSmartPaintSnapshot(): SmartPaintSnapshot {
    const volumes = this.paintableSelectedVolumes();
    const preview = this.smartPaintSessionInstance?.current;
    return Object.freeze({
      providerId: GEMINI_PAINT_PROVIDER_ID,
      ...(volumes.length === 1
        ? {}
        : {
            unavailableReason:
              volumes.length === 0
                ? 'Select one model part to use Smart Paint.'
                : `Smart Paint works on one part at a time; ${volumes.length} are selected.`,
          }),
      channel: this.paintChannel,
      consent: Object.freeze({ ...this.smartPaintConsent }),
      prompt: this.smartPaintPrompt,
      imageAttached: this.smartPaintImageBase64 !== undefined,
      busy: this.smartPaintBusy,
      ...(this.smartPaintError ? { error: this.smartPaintError } : {}),
      ...(preview
        ? {
            preview: Object.freeze({
              channel: preview.channel,
              coverage: preview.coverage,
              confidence: preview.confidence,
              unassignedFacetCount: preview.unassignedTriangleCount,
              assignable: preview.assignable,
              regions: Object.freeze(
                preview.regions.map((region) =>
                  Object.freeze({
                    id: region.id,
                    label: region.label,
                    confidence: region.confidence,
                    coverage: region.coverage,
                    facetCount: region.triangleIndices.length,
                    value: (region.value ?? null) as string | boolean | null,
                  }),
                ),
              ),
            }),
          }
        : {}),
    });
  }

  public setSmartPaintConsent(next: { geometry?: boolean; image?: boolean }): void {
    this.smartPaintConsent = {
      geometry: next.geometry ?? this.smartPaintConsent.geometry,
      image: next.image ?? this.smartPaintConsent.image,
    };
    this.onSmartPaintStateChanged?.();
  }

  public setSmartPaintPrompt(prompt: string): void {
    this.smartPaintPrompt = prompt;
    this.onSmartPaintStateChanged?.();
  }

  public attachSmartPaintImage(imageBase64: string | null): void {
    this.smartPaintImageBase64 = imageBase64 ?? undefined;
    if (imageBase64 === null) this.smartPaintConsent = { ...this.smartPaintConsent, image: false };
    this.onSmartPaintStateChanged?.();
  }

  /** Ask the assistant. Canonical state is untouched on every outcome. */
  public async requestSmartPaint(): Promise<void> {
    const volumes = this.paintableSelectedVolumes();
    if (volumes.length !== 1) {
      this.smartPaintError = 'Select exactly one model part before asking the assistant.';
      this.onSmartPaintStateChanged?.();
      return;
    }
    this.smartPaintBusy = true;
    this.smartPaintError = undefined;
    this.onSmartPaintStateChanged?.();
    try {
      const outcome = await this.smartPaintSession.request({
        volumeId: volumes[0],
        channel: this.paintChannel,
        prompt: this.smartPaintPrompt,
        ...(this.smartPaintImageBase64 !== undefined ? { imageBase64: this.smartPaintImageBase64 } : {}),
        consent: {
          ...this.smartPaintConsent,
          providerId: GEMINI_PAINT_PROVIDER_ID,
          grantedAt: new Date().toISOString(),
        },
      });
      if (outcome.status === 'failed') {
        this.smartPaintError = outcome.message;
        this.setStatus(`Smart Paint: ${outcome.message}`);
      } else if (outcome.status === 'cancelled') {
        this.setStatus(
          t('workspace.orcaWorkspace.smartPaintWasCancelledNothing', 'Smart Paint was cancelled; nothing changed.'),
        );
      } else {
        this.setStatus(
          `Smart Paint proposed ${outcome.preview.regions.length} region(s). Choose a destination, then apply.`,
        );
      }
    } finally {
      this.smartPaintBusy = false;
      this.refreshSmartPaintPreview();
      this.onSmartPaintStateChanged?.();
    }
  }

  public assignSmartPaintRegion(regionId: string, value: string | boolean | null): void {
    if (!this.smartPaintSessionInstance?.current) return;
    this.smartPaintSessionInstance.assignRegion(regionId, (value ?? undefined) as never);
    this.refreshSmartPaintPreview();
    this.onSmartPaintStateChanged?.();
  }

  /** Drop the mask. There is nothing to unwind, because nothing was applied. */
  public cancelSmartPaint(): void {
    this.smartPaintSessionInstance?.cancel();
    this.smartPaintError = undefined;
    this.clearPaintPreview();
    this.setStatus(
      t('workspace.orcaWorkspace.smartPaintMaskDiscardedThe', 'Smart Paint mask discarded; the project is unchanged.'),
    );
    this.onSmartPaintStateChanged?.();
  }

  /** Commit the corrected mask as exactly one undoable command. */
  public async applySmartPaint(): Promise<void> {
    const session = this.smartPaintSessionInstance;
    if (!session?.current) return;
    let outcome: Awaited<ReturnType<typeof session.apply>>;
    try {
      outcome = await session.apply();
    } catch (error) {
      this.smartPaintError = error instanceof Error ? error.message : String(error);
      this.setStatus(
        t('workspace.orcaWorkspace.smartPaintFailed', 'Smart Paint failed: {reason}', { reason: this.smartPaintError }),
      );
      this.onSmartPaintStateChanged?.();
      return;
    }
    switch (outcome.status) {
      case 'applied':
        this.setStatus(`Smart Paint applied to ${outcome.facetCount} facet(s). Undo restores the previous painting.`);
        break;
      case 'stale':
        this.smartPaintError = 'The project changed while the mask was open; ask again before applying.';
        this.setStatus(this.smartPaintError);
        break;
      case 'cancelled':
        this.setStatus(
          t('workspace.orcaWorkspace.smartPaintWasCancelledNothing2', 'Smart Paint was cancelled; nothing changed.'),
        );
        break;
      default:
        this.setStatus(
          t(
            'workspace.orcaWorkspace.chooseADestinationForAt',
            'Choose a destination for at least one region before applying.',
          ),
        );
    }
    this.clearPaintPreview();
    this.refreshPaintOverlays();
    this.refreshSmartPaintPreview();
    this.onSmartPaintStateChanged?.();
  }

  /** Draw the current mask over the model, using each region's destination. */
  private refreshSmartPaintPreview(): void {
    const preview = this.smartPaintSessionInstance?.current;
    if (!preview) {
      this.clearPaintPreview();
      return;
    }
    const target = this.paintTargets().find((record) => record.volumeId === preview.volumeId);
    if (!target) {
      this.clearPaintPreview();
      return;
    }
    const colors = channelOverlayColors(preview.channel, paintPaletteColors(this.getPaintPalette(true)));
    const assignments: { triangles: number[]; value: string }[] = [];
    const colorByKey = new Map<string, string>();
    for (const region of preview.regions) {
      if (region.triangleIndices.length === 0) continue;
      const key = `smart:${region.id}`;
      // An unassigned region still previews, in neutral white, so the operator
      // can see what the assistant found before choosing a destination.
      colorByKey.set(
        key,
        paintStateColor(
          colors,
          region.value === undefined ? { kind: 'unpainted' } : { kind: 'assigned', value: region.value as JsonValue },
        ),
      );
      assignments.push({ triangles: [...region.triangleIndices], value: key });
    }
    if (assignments.length === 0) {
      this.clearPaintPreview();
      return;
    }
    this.clearPaintPreview();
    const geometry = this.buildPaintOverlayGeometry(target.display, assignments, colorByKey);
    if (!geometry) return;
    const mesh = new THREE.Mesh(geometry, PAINT_PREVIEW_MATERIAL.clone());
    mesh.name = 'smart-paint-preview';
    mesh.raycast = () => {};
    mesh.renderOrder = 3;
    target.display.add(mesh);
    this.paintPreviewOverlay = mesh;
  }

  // ---------------------------------------------------------------------
  // Measure (P5.3.1). Picks resolve to canonical surface features in world
  // millimetres; nothing here mutates the project.
  // ---------------------------------------------------------------------

  private measureExtractors = new Map<string, SurfaceFeatureExtractor>();
  private measurePicks: { feature: SurfaceFeature; instanceId?: InstanceId }[] = [];
  public onMeasureStateChanged: (() => void) | null = null;

  /** Activate the measurement tool and start a fresh pair of picks. */
  public measureTool(): void {
    this.setTool('measure');
    this.measurePicks = [];
    this.setStatus(
      t(
        'workspace.orcaWorkspace.measureClickTwoFeaturesA',
        'Measure: click two features (a face, edge, corner, or hole).',
      ),
    );
    this.onMeasureStateChanged?.();
  }

  public clearMeasureSelection(): void {
    this.measurePicks = [];
    this.refreshMeasureAnnotation();
    this.setStatus(t('workspace.orcaWorkspace.measurementCleared', 'Measurement cleared.'));
    this.onMeasureStateChanged?.();
  }

  /**
   * Draw the current pair's measured line, or take it away: it shows only
   * while the Measure tool has two picks. It used to be drawn only by a
   * snapshot of two picks and never taken away, so Clear, a finished
   * alignment and leaving the tool all left the last line standing.
   */
  private refreshMeasureAnnotation(): void {
    if (this.tool !== 'measure' || this.measurePicks.length < 2) {
      this.drawMeasureAnnotation(null);
      return;
    }
    const result = measureSurfaceFeatures(this.measurePicks[0].feature, this.measurePicks[1].feature);
    this.drawMeasureAnnotation(result.distanceStrict ?? result.distanceInfinite ?? null);
  }

  public getMeasureSnapshot(): MeasureSnapshot {
    const active = this.tool === 'measure';
    const picks = this.measurePicks.map(({ feature }) => ({
      kind: feature.kind,
      summary: describeSurfaceFeature(feature),
      ...(feature.kind === 'circle' ? { diameterMm: feature.radius * 2 } : {}),
    }));
    if (this.measurePicks.length < 2) {
      this.drawMeasureAnnotation(null);
      return Object.freeze({
        active,
        picks: Object.freeze(picks),
        hint: active
          ? this.measurePicks.length === 0
            ? 'Click the first feature to measure from.'
            : 'Click the second feature to measure to.'
          : 'Choose the Measure tool, then click two features.',
      });
    }
    const result = measureSurfaceFeatures(this.measurePicks[0].feature, this.measurePicks[1].feature);
    const distance = result.distanceStrict ?? result.distanceInfinite;
    // Drawn as well as reported. Upstream annotates the model, and until now
    // the answer existed only in a DOM panel — which is also the reason the
    // measure actions were withheld from XR.
    this.drawMeasureAnnotation(distance ?? null);
    return Object.freeze({
      active,
      picks: Object.freeze(picks),
      ...(distance ? { distanceMm: distance.distance } : {}),
      ...(distance ? { distanceKind: result.distanceStrict ? ('strict' as const) : ('infinite' as const) } : {}),
      ...(result.distanceXyz
        ? { distanceXyzMm: Object.freeze([...result.distanceXyz] as [number, number, number]) }
        : {}),
      ...(result.angle ? { angleDeg: (result.angle.angle * 180) / Math.PI } : {}),
      ...(result.unsupported === 'non-parallel-circle-pair'
        ? {
            unsupportedReason:
              'Two circles in non-parallel planes need the engine’s polynomial solver, which this build does not carry.',
          }
        : {}),
      hint: 'Click another feature to start a new measurement.',
    });
  }

  /** Scene group holding the current measurement's line and label. */
  private measureAnnotation: THREE.Group | null = null;

  /**
   * Draw the measurement on the model (P5.3.1).
   *
   * A line between the two points the engine actually measured between, and the
   * distance beside it. The endpoints come from the measurement result rather
   * than from the picked features, because those differ: a point-to-plane
   * distance is measured to the *foot* of the perpendicular, and drawing to the
   * plane's origin instead would show a line that is not the length reported
   * next to it.
   *
   * Removed and rebuilt on every call rather than updated, because a stale
   * annotation left beside a new number is worse than none.
   */
  private drawMeasureAnnotation(
    distance: { readonly distance: number; readonly from: Vec3; readonly to: Vec3 } | null,
  ): void {
    if (this.measureAnnotation) {
      this.workspace.remove(this.measureAnnotation);
      this.measureAnnotation.traverse((node) => {
        if (node instanceof THREE.Line) node.geometry.dispose();
        if (node instanceof THREE.Sprite) {
          const material = node.material as THREE.SpriteMaterial;
          material.map?.dispose();
          material.dispose();
        }
      });
      this.measureAnnotation = null;
    }
    if (!distance) return;

    // Printer millimetres into the workspace, as the surface root maps them;
    // each end on its part as an exploded view draws it.
    const root = this.canonicalProject.surface.root;
    root.updateMatrix();
    const shifted = (point: Vec3, pick: { instanceId?: InstanceId } | undefined) => {
      const offset = pick?.instanceId ? this.explosionOffsetMm(pick.instanceId) : [0, 0, 0];
      return new THREE.Vector3(point[0] + offset[0], point[1] + offset[1], point[2] + offset[2]).applyMatrix4(
        root.matrix,
      );
    };
    const from = shifted(distance.from, this.measurePicks[0]);
    const to = shifted(distance.to, this.measurePicks[1]);
    const group = new THREE.Group();
    group.name = 'measureAnnotation';
    const line = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([from, to]),
      new THREE.LineBasicMaterial({ color: 0xffc107, depthTest: false, transparent: true }),
    );
    // Drawn over the model on purpose: a dimension hidden inside the geometry
    // it describes is a dimension nobody can read.
    line.renderOrder = 3;
    line.raycast = () => {};
    group.add(line);

    const label = this.makeLabelSprite(`${Number(distance.distance.toFixed(3))} mm`);
    label.position.copy(from.clone().add(to).multiplyScalar(0.5));
    label.renderOrder = 4;
    group.add(label);
    this.workspace.add(group);
    this.measureAnnotation = group;
  }

  /**
   * Which pinned assembly alignments the two picks allow (`assemblySnapshot`).
   * The second pick's instance is the one that would move, so a pair on one
   * instance offers nothing to align.
   */
  public getAssemblySnapshot(): AssemblySnapshot {
    return assemblySnapshot(this.measurePicks);
  }

  /**
   * Commit one pinned alignment as a single undoable instance transform: the
   * flow's step (`planAssemblyStep`) for the two picks, committed through the
   * guarded transform command when it moves the second pick's instance.
   */
  public async applyAssemblyAlignment(kind: AssemblyAlignmentKind, parameter?: number): Promise<boolean> {
    const picks = this.measurePicks;
    const step = planAssemblyStep(picks, kind, parameter, (id) => this.canonicalProject.getInstanceTransform(id));
    if (step.outcome !== 'move') {
      this.setStatus(step.status);
      if (step.outcome === 'failed') this.onMeasureStateChanged?.();
      return false;
    }
    try {
      await this.canonicalProject.setInstanceTransform(step.instanceId, step.transform);
      if (this.disposed || this.measurePicks !== picks) return true;
      this.recomputePreflight();
      // The picks describe where the faces *were*; keep them honest.
      this.measurePicks = [];
      this.refreshMeasureAnnotation();
      this.setStatus(step.status);
      this.onMeasureStateChanged?.();
      return true;
    } catch (error) {
      if (this.disposed || this.measurePicks !== picks) return false;
      this.setStatus(assemblyFailedStatus((error as Error).message));
      this.onMeasureStateChanged?.();
      return false;
    }
  }

  // ---------------------------------------------------------------------
  // Brim ears (P5.3.6). Each placement is one undoable canonical command.
  // ---------------------------------------------------------------------

  private brimEarRadiusMm = 5;
  public onBrimEarStateChanged: (() => void) | null = null;

  /**
   * Adopt the filaments a connected printer reports as loaded. The caller
   * supplies the slots it read, so this stays testable and the transport stays
   * out of the workspace.
   */
  public async syncFilamentsFromPrinter(
    slots: readonly {
      slotIndex: number;
      colorHex: string;
      material: string;
      materialRaw?: string;
      subType?: string;
      vendor: string;
    }[],
  ): Promise<boolean> {
    if (slots.length === 0) {
      this.setStatus(
        t(
          'workspace.orcaWorkspace.thePrinterReportedNoLoaded',
          'The printer reported no loaded filament slots; nothing was changed.',
        ),
      );
      return false;
    }
    try {
      const summary = await this.canonicalProject.syncPhysicalFilamentsFromPrinter(
        slots.map((slot) => ({
          toolId: slot.slotIndex,
          color: slot.colorHex,
          material: slot.material,
          ...(slot.subType ? { subType: slot.subType } : {}),
          ...(slot.vendor ? { vendor: slot.vendor } : {}),
        })),
      );
      // A tool the printer did not report is kept, not deleted: objects may be
      // assigned to it, and an empty slot is not a reason to strip that.
      const extra =
        summary.extra.length > 0
          ? ` ${summary.extra.length} project tool(s) are not loaded in the printer and were kept.`
          : '';
      const changed = summary.applied.length + summary.added.length;
      if (changed === 0) {
        this.setStatus(`Project filaments already match the printer.${extra}`);
        return false;
      }
      // The canonical filaments now say what the printer reported, but on a
      // catalog-driven profile the *bound filament preset* is what supplies the
      // material the slice is checked against, and it still names whatever the
      // profile defaulted to. Leaving the two disagreeing reported the machine's
      // own filament as unsupported ("PLA is not supported on tool 1"), and the
      // next profile touch would have overwritten the sync outright, because
      // `applyLiveSlicingConfiguration` rebuilds canonical filaments from the
      // palette and the head presets.
      const rebound = this.adoptPrinterFilamentPresets(slots);
      await this.slicingConfigurationSettled();
      this.refreshPaintOverlays();
      this.recomputePreflight();
      this.onProfileChanged?.();
      const parts = [
        summary.applied.length > 0 ? `updated ${summary.applied.length}` : '',
        summary.added.length > 0 ? `added ${summary.added.length}` : '',
      ].filter(Boolean);
      const unmatched =
        rebound.unmatched.length > 0
          ? ` No filament preset for ${rebound.unmatched
              .map((entry) => `${entry.material} on tool ${entry.toolId + 1}`)
              .join(', ')} is available for this printer and process, so ${
              rebound.unmatched.length === 1 ? 'that tool keeps' : 'those tools keep'
            } the previous preset — pick one, or the slice will refuse the mismatch.`
          : '';
      // Rebinding a preset is its own canonical change, so the sync is no longer
      // a single undo step and saying otherwise would be wrong.
      const undo =
        rebound.rebound.length > 0
          ? ` Tool ${rebound.rebound.map((toolId) => toolId + 1).join(', ')} also moved to a matching filament preset; undo steps back through both changes.`
          : ' Undo restores the previous palette.';
      this.setStatus(`Synced filaments from the printer: ${parts.join(' and ')}.${undo}${extra}${unmatched}`);
      return true;
    } catch (error) {
      this.setStatus(`Filament sync failed: ${(error as Error).message}`);
      return false;
    }
  }

  /**
   * Point each reported tool at a filament preset that actually declares the
   * material the printer says is loaded, and adopt its colour.
   *
   * Only the catalog-driven path needs this: an imported project's embedded
   * filament configuration is its own preflight authority, and the canonical
   * sync already updated `filament_type` there. A material with no compatible
   * preset is reported rather than silently bound to something else.
   */
  private adoptPrinterFilamentPresets(
    slots: readonly {
      slotIndex: number;
      colorHex: string;
      material: string;
      materialRaw?: string;
      subType?: string;
      vendor?: string;
    }[],
  ): {
    rebound: number[];
    unmatched: Array<{ toolId: number; material: string }>;
  } {
    const rebound: number[] = [];
    const unmatched: Array<{ toolId: number; material: string }> = [];
    const profile = this.profile;
    if (!profile || this.importedProjectOwnsSlicingConfiguration) return { rebound, unmatched };

    const candidates = this.filamentPresetCandidates(profile);
    const nextPresetIds = this.headFilaments.map((selection) => selection.presetId);
    let changed = false;
    for (const slot of slots) {
      const toolId = slot.slotIndex;
      if (toolId < 0 || toolId >= this.headFilaments.length) continue;
      if (slot.colorHex) this.palette.setColor(toolId, slot.colorHex);
      const reported: ReportedFilamentSlot = {
        material: slot.material.trim(),
        ...(slot.materialRaw?.trim() ? { materialRaw: slot.materialRaw.trim() } : {}),
        ...(slot.subType?.trim() ? { subType: slot.subType.trim() } : {}),
        ...(slot.vendor?.trim() ? { vendor: slot.vendor.trim() } : {}),
      };
      if (!reported.material) continue;
      // A preset the machine's own facts already describe is the operator's to
      // keep: an unreported grade must not drag a deliberate Silk choice back
      // to the plain preset. Only a preset the report contradicts is rebound.
      const bound = candidates.find((candidate) => candidate.presetId === nextPresetIds[toolId]);
      if (bound && filamentPresetAgreesWithSlot(bound, reported)) continue;
      const match = matchFilamentPreset(candidates, reported);
      if (!match) {
        unmatched.push({ toolId, material: slot.material });
        continue;
      }
      if (nextPresetIds[toolId] === match.presetId) continue;
      nextPresetIds[toolId] = match.presetId;
      rebound.push(toolId);
      changed = true;
    }
    if (changed) this.selectProfilePresets({ filamentPresetIds: nextPresetIds });
    else void this.applyLiveSlicingConfiguration();
    return { rebound, unmatched };
  }

  /** Every filament preset the active printer and process can actually use. */
  private filamentPresetCandidates(profile: SlicerProfile): FilamentPresetCandidate<WorkspacePresetId>[] {
    if (!profile.machinePresetId || !profile.processPresetId) return [];
    const candidates: FilamentPresetCandidate<WorkspacePresetId>[] = [];
    for (const candidate of this.catalog.profiles) {
      if (
        candidate.machinePresetId !== profile.machinePresetId ||
        candidate.processPresetId !== profile.processPresetId ||
        !candidate.filamentPresetId
      ) {
        continue;
      }
      const material = unambiguousProfileScalar(candidate.config['filament_type'])?.trim();
      if (!material) continue;
      const isSupportRaw = unambiguousProfileScalar(candidate.config['filament_is_support'])?.trim().toLowerCase();
      const isSolubleRaw = unambiguousProfileScalar(candidate.config['filament_soluble'])?.trim().toLowerCase();
      const isSupport = isSupportRaw === '1' || isSupportRaw === 'true';
      const isSoluble = isSolubleRaw === '1' || isSolubleRaw === 'true';
      candidates.push({
        presetId: candidate.filamentPresetId as WorkspacePresetId,
        presetName: candidate.filamentPresetName ?? candidate.filamentName,
        material,
        ...(candidate.filamentVendor ? { vendor: candidate.filamentVendor } : {}),
        ...(isSupport ? { isSupport: true } : {}),
        ...(isSoluble ? { isSoluble: true } : {}),
      });
    }
    return candidates;
  }

  private embossFont?: { name: string; source: GlyphOutlineSource };
  private embossRecipe: EmbossTextConfiguration = DEFAULT_EMBOSS_TEXT_CONFIGURATION;
  public onEmbossStateChanged: (() => void) | null = null;

  public embossTool(): void {
    this.setTool('emboss');
    this.setStatus(
      this.embossFont
        ? 'Emboss: type the text, then add it to the selected part.'
        : 'Emboss: choose a .ttf font file first — the browser cannot read your installed fonts.',
    );
    this.onEmbossStateChanged?.();
  }

  /**
   * Load a font the operator chose. Nothing is fetched: a browser cannot list
   * installed fonts and the app CSP forbids requesting one, so the bytes always
   * come from a file the operator picked.
   */
  public loadEmbossFont(name: string, bytes: Uint8Array): boolean {
    try {
      const source = readTrueTypeOutlines(bytes, this.embossRecipe.font.collection);
      this.embossFont = { name, source };
      this.embossRecipe = {
        ...this.embossRecipe,
        styleName: this.embossRecipe.styleName || name,
        fontDescriptor: name,
        fontDescriptorType: 'file_name',
      };
      this.setStatus(`Loaded ${name} for embossing.`);
      this.onEmbossStateChanged?.();
      return true;
    } catch (error) {
      this.setStatus(`Could not read that font: ${(error as Error).message}`);
      this.onEmbossStateChanged?.();
      return false;
    }
  }

  /** Merge a partial recipe change without losing the rest of the settings. */
  public setEmbossRecipe(patch: EmbossRecipePatch): void {
    const { font, projection, ...rest } = patch;
    this.embossRecipe = {
      ...this.embossRecipe,
      ...rest,
      font: { ...this.embossRecipe.font, ...(font ?? {}) },
      projection: { ...this.embossRecipe.projection, ...(projection ?? {}) },
    };
    this.onEmbossStateChanged?.();
  }

  public getEmbossSnapshot(): EmbossSnapshot {
    const objectId = this.brimEarTargetObject();
    const volumeId = this.embossTargetVolume();
    return Object.freeze({
      active: this.tool === 'emboss',
      ...(objectId ? { objectId } : {}),
      ...(volumeId ? { volumeId } : {}),
      ...(this.embossFont ? { fontName: this.embossFont.name } : {}),
      configuration: Object.freeze({ ...this.embossRecipe }),
      hint: !this.embossFont
        ? 'Choose a .ttf font file; the browser cannot read the fonts installed on this machine.'
        : volumeId
          ? 'Editing the selected text re-cuts its mesh; undo restores the previous cut.'
          : objectId
            ? 'Adds the text as a new part of the selected model.'
            : 'Select one model part to add the text to.',
    });
  }

  /** Add the current recipe to the selected object, or re-cut a selected text part. */
  public async applyEmboss(): Promise<boolean> {
    const font = this.embossFont;
    if (!font) {
      this.setStatus(t('workspace.orcaWorkspace.chooseATtfFontFile', 'Choose a .ttf font file before embossing.'));
      return false;
    }
    const volumeId = this.embossTargetVolume();
    try {
      const mesh = volumeId
        ? await this.canonicalProject.editEmbossText(volumeId, this.embossRecipe, font.source)
        : await this.addEmbossToSelectedObject(font.source);
      if (!mesh) return false;
      const notes: string[] = [];
      if (mesh.missingCodePoints.length > 0) {
        notes.push(
          `${font.name} has no glyph for ${mesh.missingCodePoints
            .map((point) => String.fromCodePoint(point))
            .join(' ')}`,
        );
      }
      // An open mesh still prints, but it prints wrong; say so rather than let
      // the slicer quietly repair it into something the operator did not ask for.
      if (mesh.openEdgeCount > 0) notes.push(`${mesh.openEdgeCount} edges did not close`);
      this.setStatus(
        notes.length > 0
          ? `Embossed the text — ${notes.join('; ')}.`
          : `Embossed the text as ${mesh.triangleCount} triangles.`,
      );
      this.onEmbossStateChanged?.();
      return true;
    } catch (error) {
      this.setStatus(`Emboss failed: ${(error as Error).message}`);
      return false;
    }
  }

  private async addEmbossToSelectedObject(source: GlyphOutlineSource): Promise<EmbossedMesh | undefined> {
    const objectId = this.brimEarTargetObject();
    if (!objectId) {
      this.setStatus(
        t('workspace.orcaWorkspace.selectOneModelPartTo', 'Select one model part to add embossed text to.'),
      );
      return undefined;
    }
    return (await this.canonicalProject.addEmbossText(objectId, this.embossRecipe, source)).mesh;
  }

  /** The selected volume, when it is itself embossed text an edit would re-cut. */
  private embossTargetVolume(): VolumeId | undefined {
    const volumes = this.paintableSelectedVolumes();
    if (volumes.length !== 1) return undefined;
    return this.canonicalProject.getDrawnPart(volumes[0])?.text ? volumes[0] : undefined;
  }

  private svgDrawing?: { name: string; source: string };
  private svgDepthMm = DEFAULT_SVG_PART_DEPTH_MM;
  private svgWidthMm?: number;
  public onSvgStateChanged: (() => void) | null = null;

  /**
   * Ask the shell to build, preview, and export a diagnostics bundle.
   *
   * The workspace owns the facts, not the file: the shell decides how to show
   * the privacy preview and how to hand over a download, because both differ
   * between DOM and XR and neither belongs in canonical logic.
   */
  public onRequestStartupRecovery: ((featureId?: string) => Promise<void>) | null = null;

  public onRequestDiagnosticsExport: (() => Promise<void> | void) | null = null;

  public exportDiagnostics(): void {
    if (!this.onRequestDiagnosticsExport) {
      this.setStatus(
        t(
          'workspace.orcaWorkspace.diagnosticsExportIsUnavailableIn',
          'Diagnostics export is unavailable in this shell.',
        ),
      );
      return;
    }
    void this.onRequestDiagnosticsExport();
  }

  /** The project's shape, with no geometry: counts and names only. */
  public diagnosticsProjectSummary(): ProjectSummaryInput {
    return this.canonicalProject.diagnosticsProjectSummary();
  }

  public svgPartTool(): void {
    this.setTool('svg');
    this.setStatus(
      this.svgDrawing
        ? 'SVG part: set the size, then add it to the selected part.'
        : 'SVG part: choose an .svg file to cut.',
    );
    this.onSvgStateChanged?.();
  }

  /** Load a drawing the operator picked. Nothing is fetched. */
  public loadSvgDrawing(name: string, source: string): boolean {
    try {
      const shapes = readSvgDrawing(source);
      this.svgDrawing = { name, source };
      const notes = shapes.unsupported.length > 0 ? ` ${shapes.unsupported.length} part(s) of it cannot be cut.` : '';
      this.setStatus(`Loaded ${name} at ${shapes.sizeMm[0].toFixed(1)} x ${shapes.sizeMm[1].toFixed(1)} mm.${notes}`);
      this.onSvgStateChanged?.();
      return true;
    } catch (error) {
      this.svgDrawing = undefined;
      this.setStatus(`Could not read that drawing: ${(error as Error).message}`);
      this.onSvgStateChanged?.();
      return false;
    }
  }

  public setSvgPartSize(patch: { depthMm?: number; widthMm?: number }): void {
    if (patch.depthMm !== undefined) this.svgDepthMm = patch.depthMm;
    if (patch.widthMm !== undefined) this.svgWidthMm = patch.widthMm > 0 ? patch.widthMm : undefined;
    this.onSvgStateChanged?.();
  }

  public getSvgPartSnapshot(): SvgPartSnapshot {
    const objectId = this.brimEarTargetObject();
    const volumeId = this.svgTargetVolume();
    let unsupported: readonly { element: string; detail: string }[] = [];
    if (this.svgDrawing) {
      try {
        unsupported = readSvgDrawing(this.svgDrawing.source).unsupported.map((entry) => ({
          element: entry.element,
          detail: entry.detail,
        }));
      } catch {
        unsupported = [];
      }
    }
    return Object.freeze({
      active: this.tool === 'svg',
      ...(objectId ? { objectId } : {}),
      ...(volumeId ? { volumeId } : {}),
      ...(this.svgDrawing ? { fileName: this.svgDrawing.name } : {}),
      depthMm: this.svgDepthMm,
      ...(this.svgWidthMm !== undefined ? { widthMm: this.svgWidthMm } : {}),
      unsupported: Object.freeze(unsupported),
      hint: !this.svgDrawing
        ? 'Choose an .svg file; its filled shapes become a solid part.'
        : volumeId
          ? 'Changing the size re-cuts the selected part; undo restores it.'
          : objectId
            ? 'Adds the drawing as a new part of the selected model.'
            : 'Select one model part to add the drawing to.',
    });
  }

  /** Cut the loaded drawing into the selection, or re-cut a selected SVG part. */
  public async applySvgPart(): Promise<boolean> {
    const drawing = this.svgDrawing;
    if (!drawing) {
      this.setStatus(t('workspace.orcaWorkspace.chooseAnSvgFileBefore', 'Choose an .svg file before adding a part.'));
      return false;
    }
    const options = {
      fileName: drawing.name,
      depthMm: this.svgDepthMm,
      ...(this.svgWidthMm !== undefined ? { widthMm: this.svgWidthMm } : {}),
    };
    try {
      const volumeId = this.svgTargetVolume();
      let prepared;
      if (volumeId) {
        prepared = await this.canonicalProject.editSvgPart(volumeId, drawing.source, options);
      } else {
        const objectId = this.brimEarTargetObject();
        if (!objectId) {
          this.setStatus(
            t('workspace.orcaWorkspace.selectOneModelPartTo2', 'Select one model part to add the drawing to.'),
          );
          return false;
        }
        prepared = (await this.canonicalProject.addSvgPart(objectId, drawing.source, options)).prepared;
      }
      // Anything the drawing asked for that a solid cannot express is named
      // rather than quietly missing from the result.
      const notes = prepared.unsupported.length > 0 ? ` Not cut: ${prepared.unsupported[0].detail}` : '';
      const open = prepared.mesh.openEdgeCount > 0 ? ` ${prepared.mesh.openEdgeCount} edges did not close.` : '';
      this.setStatus(
        `Cut ${drawing.name} at ${prepared.sizeMm[0].toFixed(1)} x ${prepared.sizeMm[1].toFixed(1)} mm.${notes}${open}`,
      );
      this.onSvgStateChanged?.();
      return true;
    } catch (error) {
      this.setStatus(`SVG part failed: ${(error as Error).message}`);
      return false;
    }
  }

  private svgTargetVolume(): VolumeId | undefined {
    const volumes = this.paintableSelectedVolumes();
    if (volumes.length !== 1) return undefined;
    return this.canonicalProject.getDrawnPart(volumes[0])?.svg ? volumes[0] : undefined;
  }

  /**
   * One call for both halves of an ear change: the panel and the model.
   *
   * They are wired together rather than side by side deliberately — a preview
   * that can be updated independently of the list is a preview that will
   * eventually disagree with it, and the whole point of this one is to be
   * believed.
   */
  private notifyBrimEarChange(): void {
    this.refreshBrimEarPreview();
    this.onBrimEarStateChanged?.();
  }

  public brimEarsTool(): void {
    this.setTool('brim_ears');
    this.setStatus(
      t('workspace.orcaWorkspace.brimEarsClickTheModel', 'Brim ears: click the model where an ear should sit.'),
    );
    this.notifyBrimEarChange();
  }

  public setBrimEarRadius(radiusMm: number): void {
    if (!Number.isFinite(radiusMm) || radiusMm < BRIM_EAR_MIN_RADIUS_MM || radiusMm > BRIM_EAR_MAX_RADIUS_MM) {
      this.setStatus(`A brim ear radius must be between ${BRIM_EAR_MIN_RADIUS_MM} and ${BRIM_EAR_MAX_RADIUS_MM} mm.`);
      return;
    }
    this.brimEarRadiusMm = radiusMm;
    this.notifyBrimEarChange();
  }

  public getBrimEarSnapshot(): BrimEarSnapshot {
    const objectId = this.brimEarTargetObject();
    const ears = objectId ? this.canonicalProject.getBrimEars(objectId) : Object.freeze([]);
    const stranded = this.strandedBrimEars(objectId);
    return Object.freeze({
      active: this.tool === 'brim_ears',
      ...(objectId ? { objectId } : {}),
      radiusMm: this.brimEarRadiusMm,
      ears,
      stranded,
      hint: objectId
        ? 'Click the model to place an ear; each placement undoes on its own.'
        : 'Select one model part to place brim ears on it.',
      ...(stranded.length > 0
        ? {
            warning:
              stranded.length === 1
                ? 'One ear does not reach the part and will hold nothing down.'
                : `${stranded.length} ears do not reach the part and will hold nothing down.`,
          }
        : {}),
    });
  }

  /**
   * Which of this object's ears reach neither the part nor an ear that does.
   *
   * The pinned gizmo paints these red (`GLGizmoBrimEars::find_single`), and the
   * reason to port it is that nothing else ever says so: a stranded ear slices
   * cleanly, prints a small island of brim, and holds nothing. Silence is the
   * failure mode this whole feature keeps producing.
   */
  private strandedBrimEars(objectId: ObjectId | undefined): readonly number[] {
    if (!objectId) return Object.freeze([]);
    return Object.freeze([...(this.canonicalProject.getBrimEarView(objectId)?.stranded ?? [])]);
  }

  /**
   * Draw each placed ear as the pinned flat disc, on the model, in the pinned
   * colours — grey where it will work, red where it will not.
   *
   * The discs are children of the part's own display mesh, so they inherit its
   * transform for free and cannot drift out of step with it. Their scale is
   * then divided back out by the part's world scale, which is the pinned
   * `instance_scaling_matrix_inverse`: an ear is a fixed number of millimetres
   * on the bed, so a marker that grew with a scaled-up model would be lying
   * about the size of the thing it stands for.
   *
   * Shown only while the tool is active, as upstream shows it only while the
   * gizmo is open.
   */
  private refreshBrimEarPreview(): void {
    const objectId = this.brimEarTargetObject();
    const stranded = new Set(this.tool === 'brim_ears' ? this.strandedBrimEars(objectId) : []);
    const root = this.canonicalProject.surface.root;
    const instances = new Map<THREE.Object3D, ObjectId>();
    for (const target of this.paintTargets()) {
      // Older previews hung on the part itself; clear both places.
      for (const holder of [target.display, target.display.parent]) {
        const existing = holder?.getObjectByName(BRIM_EAR_PREVIEW_NAME);
        if (!holder || !existing || existing.parent !== holder) continue;
        holder.remove(existing);
        existing.traverse((node) => {
          if (node instanceof THREE.Mesh) {
            node.geometry.dispose();
            (node.material as THREE.Material).dispose();
          }
        });
      }
      if (target.display.parent) instances.set(target.display.parent, target.objectId);
    }
    if (this.tool !== 'brim_ears' || !objectId) return;
    const ears = this.canonicalProject.getBrimEars(objectId);
    if (ears.length === 0) return;
    // Ears are object-local, so each instance of the object shows its discs;
    // a disc is the ear's printed size, so only the instance's own scale is
    // undone, not the scene's millimetre mapping above it.
    for (const [instance, owner] of instances) {
      if (owner !== objectId) continue;
      instance.updateWorldMatrix(true, false);
      const instanceScale = new THREE.Vector3();
      new THREE.Matrix4()
        .copy(root.matrixWorld)
        .invert()
        .multiply(instance.matrixWorld)
        .decompose(new THREE.Vector3(), new THREE.Quaternion(), instanceScale);
      const group = new THREE.Group();
      group.name = BRIM_EAR_PREVIEW_NAME;
      group.raycast = () => {};
      ears.forEach((ear, index) => {
        const paint = stranded.has(index) ? BRIM_EAR_COLORS.error : BRIM_EAR_COLORS.default;
        const disc = new THREE.Mesh(
          new THREE.CylinderGeometry(ear.headFrontRadiusMm, ear.headFrontRadiusMm, BRIM_EAR_DISC_HEIGHT_MM, 32),
          new THREE.MeshBasicMaterial({
            color: paint.color,
            transparent: paint.opacity < 1,
            opacity: paint.opacity,
            depthWrite: false,
          }),
        );
        // Three's cylinder stands on Y; an ear lies flat on the bed's XY.
        disc.rotation.x = Math.PI / 2;
        disc.position.set(ear.positionMm[0], ear.positionMm[1], ear.positionMm[2]);
        // Scale is applied before rotation, so it is in the cylinder's own
        // frame: its Y is the height axis, which the rotation sends to Z.
        const inverse = (value: number): number => (value === 0 ? 1 : 1 / value);
        disc.scale.set(inverse(instanceScale.x), inverse(instanceScale.z), inverse(instanceScale.y));
        disc.raycast = () => {};
        disc.renderOrder = 2;
        group.add(disc);
      });
      instance.add(group);
    }
  }

  /**
   * Place ears on every corner of the selected part that would peel (P5.3.6).
   *
   * The detection reads the display mesh's own geometry, which is the space
   * ears are stored in — the same space `placeBrimEar` converts a click into —
   * so a detected point and a clicked one mean the same thing.
   */
  public async autoPlaceBrimEars(): Promise<boolean> {
    const objectId = this.brimEarTargetObject();
    if (!objectId) {
      this.setStatus(
        t('workspace.orcaWorkspace.selectOneModelPartBefore', 'Select one model part before placing brim ears on it.'),
      );
      return false;
    }
    // Ears are object-local, so the corners come from every model part moved
    // into object space, not from one part's own frame.
    const mesh = this.canonicalProject.getObjectModelMesh(objectId);
    if (!mesh || mesh.indices.length === 0) {
      this.setStatus(
        t('workspace.orcaWorkspace.thatPartHasNoGeometry', 'That part has no geometry to read corners from.'),
      );
      return false;
    }
    const detected = detectBrimEars(mesh.positions, mesh.indices, {
      ...DEFAULT_BRIM_EAR_DETECTION,
      headFrontRadiusMm: this.brimEarRadiusMm,
    });
    if (detected.ears.length === 0) {
      this.setStatus(`No ears placed. ${detected.reason ?? ''}`.trim());
      return false;
    }
    try {
      await this.canonicalProject.addBrimEars(
        objectId,
        detected.ears.map((ear) => ear.point),
      );
    } catch (error) {
      this.setStatus(
        t('workspace.orcaWorkspace.brimEarsFailed', 'Brim ears: {reason}', { reason: (error as Error).message }),
      );
      return false;
    }
    // Open the tool so the discs are on the model. In the DOM shell the panel
    // already shows the result, but in a headset the scene is the only report
    // there is — placing eight ears and showing nothing would be a false
    // success, and this action is reachable in XR precisely because it is not.
    // Before the status: opening a tool says so, which would replace it.
    if (this.tool !== 'brim_ears') this.setTool('brim_ears');
    this.setStatus(
      `Placed ${detected.ears.length} brim ear${detected.ears.length === 1 ? '' : 's'} on the corners that would lift; one undo removes them all.`,
    );
    this.notifyBrimEarChange();
    return true;
  }

  public async clearBrimEars(): Promise<boolean> {
    const objectId = this.brimEarTargetObject();
    if (!objectId) {
      this.setStatus(
        t('workspace.orcaWorkspace.selectOneModelPartBefore2', 'Select one model part before clearing its brim ears.'),
      );
      return false;
    }
    if (this.canonicalProject.getBrimEars(objectId).length === 0) {
      this.setStatus(t('workspace.orcaWorkspace.thatPartHasNoBrim', 'That part has no brim ears.'));
      return false;
    }
    try {
      await this.canonicalProject.clearBrimEars(objectId);
    } catch (error) {
      this.setStatus(
        t('workspace.orcaWorkspace.brimEarsFailed', 'Brim ears: {reason}', { reason: (error as Error).message }),
      );
      return false;
    }
    this.setStatus(t('workspace.orcaWorkspace.clearedTheBrimEarsUndo', 'Cleared the brim ears; undo restores them.'));
    this.notifyBrimEarChange();
    return true;
  }

  public async removeBrimEar(index: number): Promise<boolean> {
    const objectId = this.brimEarTargetObject();
    if (!objectId) return false;
    try {
      await this.canonicalProject.removeBrimEar(objectId, index);
      this.setStatus(t('workspace.orcaWorkspace.removedABrimEar', 'Removed a brim ear.'));
      this.notifyBrimEarChange();
      return true;
    } catch (error) {
      this.setStatus(`Brim ear: ${(error as Error).message}`);
      return false;
    }
  }

  /** The single object brim ears apply to, or undefined when it is ambiguous. */
  private brimEarTargetObject(): ObjectId | undefined {
    const volumes = new Set(this.paintableSelectedVolumes());
    const objects = new Set(
      this.paintTargets()
        .filter((record) => volumes.has(record.volumeId))
        .map((record) => record.objectId),
    );
    return objects.size === 1 ? [...objects][0] : undefined;
  }

  /** Place one ear where the ray meets the model, in object-local millimetres. */
  private placeBrimEar(raycaster: THREE.Raycaster): boolean {
    const objectId = this.brimEarTargetObject();
    if (!objectId) {
      this.setStatus(
        t('workspace.orcaWorkspace.selectOneModelPartBefore3', 'Select one model part before placing brim ears.'),
      );
      return false;
    }
    // The nearest of the object's parts the ray meets; the ear is object-local,
    // so the point is read in its instance's frame, not the part's own.
    let nearest: { target: ReturnType<OrcaWorkspace['paintTargets']>[number]; hit: THREE.Intersection } | undefined;
    for (const target of this.paintTargets()) {
      if (target.objectId !== objectId) continue;
      const [hit] = raycaster.intersectObject(target.display, false);
      if (hit && (!nearest || hit.distance < nearest.hit.distance)) nearest = { target, hit };
    }
    if (nearest) {
      if (this.previewsVolume(nearest.target.volumeId)) return this.refusePreviewedPick();
      const instance = nearest.target.display.parent!;
      instance.updateWorldMatrix(true, false);
      const local = instance.worldToLocal(nearest.hit.point.clone());
      // An ear is a first-layer feature, so it takes the object's base height
      // rather than wherever on the model the ray landed: the pinned engine
      // discards any ear whose transformed world Z is above the bed
      // (`Brim.cpp:867`), which silently dropped every ear placed up a wall.
      const baseZ = this.canonicalProject.getBrimEarView(objectId)?.baseZMm ?? local.z;
      const radiusMm = this.brimEarRadiusMm;
      // The click is handled once it lands on the part; the session commits
      // the ear and reports success or its refusal when it acknowledges.
      void this.canonicalProject
        .addBrimEar(objectId, { positionMm: [local.x, local.y, baseZ], headFrontRadiusMm: radiusMm })
        .then(
          () => {
            this.setStatus(`Placed a ${radiusMm} mm brim ear.`);
            this.notifyBrimEarChange();
          },
          (error: unknown) => this.setStatus(`Brim ear: ${error instanceof Error ? error.message : String(error)}`),
        );
      return true;
    }
    this.setStatus(
      t('workspace.orcaWorkspace.clickTheSelectedModelTo', 'Click the selected model to place a brim ear.'),
    );
    return false;
  }

  /**
   * Resolve a ray to a canonical surface feature in world millimetres, on the
   * nearest part it meets — the visible one, not the first in scene order.
   */
  private pickMeasureFeature(raycaster: THREE.Raycaster): boolean {
    let nearest: { target: ReturnType<OrcaWorkspace['paintTargets']>[number]; hit: THREE.Intersection } | undefined;
    for (const target of this.paintTargets()) {
      const [hit] = raycaster.intersectObject(target.display, false);
      if (!hit || hit.faceIndex === undefined || hit.faceIndex === null) continue;
      if (!nearest || hit.distance < nearest.hit.distance) nearest = { target, hit };
    }
    if (nearest) {
      const { target, hit } = nearest;
      if (this.previewsVolume(target.volumeId)) return this.refusePreviewedPick();
      const faceIndex = hit.faceIndex as number;
      try {
        const extractor = this.measureExtractorFor(target.volumeId);
        if (!extractor) {
          this.setStatus(t('workspace.orcaWorkspace.clickAModelSurfaceTo', 'Click a model surface to measure it.'));
          return false;
        }
        const local = target.display.worldToLocal(hit.point.clone());
        const localFeature = extractor.featureAt(faceIndex, [local.x, local.y, local.z]);
        // Features measure in printer millimetres (the instance's and the
        // volume's own transforms): the surface root above them only maps
        // printer space into the scaled, Y-up scene. An exploded view moves
        // the instance's group on screen alone, so the feature is placed where
        // the project places the part: a measurement or an alignment read off
        // the exploded positions would be off by the explosion.
        const m = this.withAssembledInstance(target.display, () => {
          target.display.updateWorldMatrix(true, false);
          const root = this.canonicalProject.surface.root;
          return new THREE.Matrix4().copy(root.matrixWorld).invert().multiply(target.display.matrixWorld).elements;
        });
        // Three stores column-major; the measure port takes row-major.
        const worldFeature = transformSurfaceFeature(localFeature, [
          m[0],
          m[4],
          m[8],
          m[12],
          m[1],
          m[5],
          m[9],
          m[13],
          m[2],
          m[6],
          m[10],
          m[14],
          m[3],
          m[7],
          m[11],
          m[15],
        ]);
        if (!worldFeature) {
          this.setStatus(
            t(
              'workspace.orcaWorkspace.thatHoleIsScaledUnevenly',
              'That hole is scaled unevenly, so it has no single radius to measure.',
            ),
          );
          this.onMeasureStateChanged?.();
          return false;
        }
        // A third pick starts a new measurement rather than silently replacing one.
        if (this.measurePicks.length >= 2) this.measurePicks = [];
        // The instance the ray met: an object's instances share its volumes.
        this.measurePicks.push({ feature: worldFeature, instanceId: target.instanceId });
        this.refreshMeasureAnnotation();
        this.setStatus(`Measure: picked ${describeSurfaceFeature(worldFeature)}.`);
        this.onMeasureStateChanged?.();
        return true;
      } catch (error) {
        this.setStatus(`Measure failed: ${(error as Error).message}`);
        return false;
      }
    }
    this.setStatus(t('workspace.orcaWorkspace.clickAModelSurfaceTo', 'Click a model surface to measure it.'));
    return false;
  }

  /**
   * Features depend only on the mesh bytes, and an asset ID names immutable
   * bytes, so extractors are cached by the volume's source asset: a mesh
   * replaced by another of the same counts is never measured stale.
   */
  private measureExtractorFor(volumeId: VolumeId): SurfaceFeatureExtractor | undefined {
    const key = this.canonicalProject.getVolumeSourceAssetId(volumeId);
    if (!key) return undefined;
    const cached = this.measureExtractors.get(key);
    if (cached) return cached;
    const mesh = this.canonicalProject.getVolumeMesh(volumeId);
    if (!mesh) return undefined;
    const extractor = new SurfaceFeatureExtractor(mesh);
    this.measureExtractors.set(key, extractor);
    return extractor;
  }

  /**
   * Model parts the current selection paints, simplifies and repairs: the
   * selected parts, the parts of selected objects and of selected instances'
   * objects, or every model part on the plate when no part, object or instance
   * is selected. A selected instance — what a click on a model selects — used
   * to be ignored, so a clicked model was simplified, repaired or erased with
   * every other model on the plate. Helper volumes are never painted, so they
   * are never erased either.
   */
  private paintableSelectedVolumes(): VolumeId[] {
    const refs = this.canonicalProject.getObjectsTree().selection.refs;
    const selected = new Set(refs.filter((ref) => ref.kind === 'volume').map((ref) => ref.id as VolumeId));
    const instanceIds = new Set(refs.filter((ref) => ref.kind === 'instance').map((ref) => ref.id as string));
    const targets = this.paintTargets().filter((record) => getThreeProjectEntity(record.display)?.role === 'model');
    const objectIds = new Set<string>([
      ...refs.filter((ref) => ref.kind === 'object').map((ref) => ref.id as string),
      // An instance shares its object's parts and paint.
      ...targets.filter((record) => instanceIds.has(record.instanceId)).map((record) => record.objectId as string),
    ]);
    const volumes: VolumeId[] = [];
    for (const record of targets) {
      if (
        selected.has(record.volumeId) ||
        objectIds.has(record.objectId) ||
        (selected.size === 0 && objectIds.size === 0)
      ) {
        volumes.push(record.volumeId);
      }
    }
    return [...new Set(volumes)];
  }

  /** Every rendered volume mesh on the active plate, with canonical identity. */
  private paintTargets(): { volumeId: VolumeId; objectId: ObjectId; instanceId: InstanceId; display: THREE.Mesh }[] {
    const targets: { volumeId: VolumeId; objectId: ObjectId; instanceId: InstanceId; display: THREE.Mesh }[] = [];
    for (const viewer of this.canonicalProject.surface.root.children) {
      const instance = getThreeProjectEntity(viewer);
      if (!instance || instance.kind !== 'instance' || instance.plateId !== this.activePlateId) continue;
      for (const child of viewer.children) {
        const entity = getThreeProjectEntity(child);
        if (!(child instanceof THREE.Mesh) || entity?.kind !== 'volume' || !entity.volumeId) continue;
        targets.push({
          volumeId: entity.volumeId,
          objectId: instance.objectId,
          instanceId: instance.instanceId,
          display: child,
        });
      }
    }
    return targets;
  }

  /**
   * Whether a simplify preview draws this part: its displays show the
   * decimated mesh, whose facets, normals and surface are not the project's.
   */
  private previewsVolume(volumeId: VolumeId): boolean {
    return this.simplifyPreview?.prepared.some((entry) => entry.volumeId === volumeId) ?? false;
  }

  /**
   * Refuse a tool's pick on a previewed part. Painting, measuring, laying flat
   * or placing a brim ear there would read the preview's geometry as the
   * project's — a facet number of another mesh, a decimated normal, a point
   * off the model — so until Apply installs the preview or Cancel restores the
   * model, the part is only looked at. The nearest part is the one refused: a
   * previewed part hides what lies behind it.
   */
  private refusePreviewedPick(): false {
    this.setStatus(
      t(
        'workspace.orcaWorkspace.thatPartShowsASimplify',
        'That part shows a simplify preview; apply or cancel it first.',
      ),
    );
    return false;
  }

  /**
   * Begin a paint gesture at this canvas ray on the nearest paintable part it
   * meets — the visible one, not the first in scene order.
   */
  private beginPaintStroke(raycaster: THREE.Raycaster, pointerId: number): boolean {
    let nearest: { target: ReturnType<OrcaWorkspace['paintTargets']>[number]; hit: THREE.Intersection } | undefined;
    for (const target of this.paintTargets()) {
      const [hit] = raycaster.intersectObject(target.display, false);
      if (!hit || hit.faceIndex === undefined || hit.faceIndex === null) continue;
      if (!nearest || hit.distance < nearest.hit.distance) nearest = { target, hit };
    }
    if (!nearest) return false;
    if (this.previewsVolume(nearest.target.volumeId)) return this.refusePreviewedPick();
    const value = this.activePaintValue();
    const instance = this.canonicalProject.getInstanceTransform(nearest.target.instanceId);
    const volume = this.canonicalProject.getVolumeTransform(nearest.target.volumeId);
    this.paintStroke = {
      volumeId: nearest.target.volumeId,
      display: nearest.target.display,
      ...(instance && volume ? { placement: { instance, volume } } : {}),
      triangles: new Set<number>(),
      channel: this.paintChannel,
      mode: this.paintMode,
      ...(value !== undefined ? { value } : {}),
      pointerId,
    };
    this.samplePaintStroke(nearest.hit);
    return true;
  }

  /** Accumulate one pointer sample without touching canonical state. */
  private samplePaintStroke(hit: THREE.Intersection): void {
    const stroke = this.paintStroke;
    if (!stroke || hit.faceIndex === undefined || hit.faceIndex === null) return;
    const local = stroke.display.worldToLocal(hit.point.clone());
    const camera = stroke.display.worldToLocal(xb.core.camera.getWorldPosition(new THREE.Vector3()));
    try {
      const preview = this.paintService.previewStroke({
        hit: {
          volumeId: stroke.volumeId,
          triangleIndex: hit.faceIndex,
          localPoint: [local.x, local.y, local.z],
          localCameraPosition: [camera.x, camera.y, camera.z],
          ...(stroke.previousLocal
            ? { previousLocalPoint: [stroke.previousLocal.x, stroke.previousLocal.y, stroke.previousLocal.z] as const }
            : {}),
          ...(stroke.placement ? { placement: stroke.placement } : {}),
        },
        settings: this.paintSettings,
        channel: stroke.channel,
        ...(stroke.value !== undefined ? { value: stroke.value as never } : {}),
        mode: stroke.mode,
        ...(stroke.refinement ? { refinement: stroke.refinement as never } : {}),
        ...(stroke.guard ? { guard: stroke.guard } : {}),
      });
      for (const triangle of preview.triangleIndices) stroke.triangles.add(triangle);
      if (preview.refinementAfter) stroke.refinement = preview.refinementAfter;
      stroke.guard ??= preview.guard;
      stroke.previousLocal = local;
      this.renderPaintPreview(
        stroke.display,
        stroke.triangles,
        preview.refinementAfter,
        preview.topologyRevision,
        preview.triangleCount,
        stroke.channel,
        stroke.value,
      );
    } catch (error) {
      this.setStatus(`Paint failed: ${(error as Error).message}`);
      this.cancelPaintStroke();
    }
  }

  /** Commit the accumulated gesture as exactly one undoable stroke. */
  private async endPaintStroke(): Promise<void> {
    const stroke = this.paintStroke;
    this.paintStroke = null;
    this.clearPaintPreview();
    if (!stroke || stroke.triangles.size === 0) return;
    try {
      const result = stroke.refinement
        ? await this.paintService.submitRefinement({
            volumeId: stroke.volumeId,
            channel: stroke.channel,
            encoding: stroke.refinement as never,
            mode: stroke.mode,
            ...(stroke.guard ? { guard: stroke.guard } : {}),
          })
        : await this.paintService.submitTriangles({
            volumeId: stroke.volumeId,
            triangleIndices: [...stroke.triangles].sort((left, right) => left - right),
            channel: stroke.channel,
            ...(stroke.value !== undefined ? { value: stroke.value as never } : {}),
            mode: stroke.mode,
            ...(stroke.guard ? { guard: stroke.guard } : {}),
          });
      if (result.status === 'applied') {
        const label = channelLabel(stroke.channel);
        this.setStatus(stroke.mode === 'erase' ? `Erased ${label} facets.` : `Painted ${label} facets.`);
      }
    } catch (error) {
      this.setStatus(`Paint failed: ${(error as Error).message}`);
    }
    this.refreshPaintOverlays();
  }

  private cancelPaintStroke(): void {
    this.paintStroke = null;
    this.clearPaintPreview();
  }

  /** Rebuild every derived colour overlay from canonical annotations. */
  public refreshPaintOverlays(): void {
    if (this.disposed) return;
    // The visible overlay is the channel the active tool authors; Prepare keeps
    // showing colour so filament intent stays visible outside painting.
    const channel = PAINT_TOOL_CHANNELS[this.tool] ?? 'color';
    const facets = this.canonicalProject.getFacetOverlayByVolume(channel, this.activePlateId);
    const colors = channelOverlayColors(channel, paintPaletteColors(this.getPaintPalette(true)));
    const live = new Set<THREE.Mesh>();
    for (const target of this.paintTargets()) {
      const snapshot = facets.get(target.volumeId);
      const existing = this.paintOverlays.get(target.display);
      if (!snapshot) {
        if (existing) this.disposeOverlay(target.display, existing);
        continue;
      }
      live.add(target.display);
      let colorMeta: PaintOverlayColorMeta | undefined;
      const geometry = this.buildPaintOverlayGeometry(
        target.display,
        snapshot.assignments,
        colors,
        snapshot.refinement,
        snapshot.topologyRevision,
        snapshot.triangleCount,
        channel,
        channel === 'color'
          ? (meta) => {
              colorMeta = { ...meta, objectId: target.objectId };
            }
          : undefined,
      );
      if (!geometry) {
        if (existing) this.disposeOverlay(target.display, existing);
        continue;
      }
      if (existing) {
        existing.geometry.dispose();
        existing.geometry = geometry;
        this.paintOverlays.setMeta(target.display, colorMeta);
        if (existing.parent !== target.display) target.display.add(existing);
      } else {
        const overlay = new THREE.Mesh(geometry, PAINT_OVERLAY_MATERIAL.clone());
        overlay.name = 'paint-overlay';
        overlay.raycast = () => {};
        overlay.renderOrder = 2;
        target.display.add(overlay);
        this.paintOverlays.set(target.display, target.volumeId, overlay, colorMeta);
      }
    }
    this.paintOverlays.prune(live, (overlay) => this.disposeOverlayResource(overlay));
    if (this.activeColorRemapPreview) {
      const currentRev = this.canonicalProject.getProjectSnapshot().revision;
      if (currentRev !== this.activeColorRemapPreview.revision) {
        this.clearColorRemapPreview();
      } else {
        this.recolorPaintOverlaysInPlace(
          this.activeColorRemapPreview.scopeObjectIds,
          this.activeColorRemapPreview.colorBySource,
        );
      }
    }
  }

  private disposeOverlay(display: THREE.Mesh, overlay: THREE.Mesh): void {
    this.paintOverlays.delete(display);
    this.disposeOverlayResource(overlay);
  }

  private disposeOverlayResource(overlay: THREE.Mesh): void {
    overlay.removeFromParent();
    overlay.geometry.dispose();
    (overlay.material as THREE.Material).dispose();
  }

  private buildPaintOverlayGeometry(
    display: THREE.Mesh,
    assignments: readonly { triangles: number[]; value: JsonValue }[],
    colors: ReadonlyMap<string, string>,
    refinement?: FacetRefinementEncoding,
    topologyRevision = 0,
    triangleCount?: number,
    channel: PaintChannel = this.paintChannel,
    onColorMeta?: (meta: PaintOverlayColorMeta) => void,
  ): THREE.BufferGeometry | null {
    const source = display.geometry;
    const position = source.getAttribute('position');
    const index = source.getIndex();
    if (!position || !index) return null;
    const mesh = {
      vertices: Array.from(
        { length: position.count },
        (_, vertex) => [position.getX(vertex), position.getY(vertex), position.getZ(vertex)] as const,
      ),
      triangles: Array.from(
        { length: index.count / 3 },
        (_, triangle) =>
          [index.getX(triangle * 3), index.getX(triangle * 3 + 1), index.getX(triangle * 3 + 2)] as const,
      ),
    };
    const facets = paintOverlayFacets(
      mesh,
      channel,
      assignments.map((assignment) => ({
        triangles: assignment.triangles,
        state: { kind: 'assigned', value: assignment.value },
      })),
      refinement ? { refinement, topologyRevision, triangleCount: triangleCount ?? mesh.triangles.length } : {},
    );
    if (facets.stateIndices.length === 0) return null;
    const baseColors = facets.states.map((state) => paintStateColor(colors, state));
    const stateColors = baseColors.map((hex) => new THREE.Color(hex));
    if (onColorMeta) {
      onColorMeta({
        stateIndices: Array.from(facets.stateIndices),
        stateFilamentIds: facets.states.map((state) =>
          state.kind === 'assigned' && typeof state.value === 'string' ? state.value : null,
        ),
        baseColors,
      });
    }
    const positions = facets.positions;
    const vertexColors = new Float32Array(positions.length);
    facets.stateIndices.forEach((state, slot) => {
      const color = stateColors[state];
      for (let corner = 0; corner < 3; corner += 1) {
        const offset = slot * 9 + corner * 3;
        vertexColors[offset] = color.r;
        vertexColors[offset + 1] = color.g;
        vertexColors[offset + 2] = color.b;
      }
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(vertexColors, 3));
    geometry.computeVertexNormals();
    return geometry;
  }

  /** Show the in-flight selection before it becomes a canonical command. */
  private renderPaintPreview(
    display: THREE.Mesh,
    triangles: ReadonlySet<number>,
    refinement?: FacetRefinedRootSet,
    topologyRevision = 0,
    triangleCount?: number,
    channel: PaintChannel = this.paintChannel,
    value: JsonValue | undefined = this.activePaintValue(),
  ): void {
    this.clearPaintPreview();
    if (triangles.size === 0) return;
    let geometry: THREE.BufferGeometry | null;
    if (refinement) {
      const canonicalOverlay = this.paintOverlays.get(display);
      if (canonicalOverlay) {
        canonicalOverlay.visible = false;
        this.paintPreviewHiddenOverlay = canonicalOverlay;
      }
      // The in-flight tree is the dense working form; the overlay wants the
      // same split the canonical store would take.
      const collapsed = collapseFacetRefinementRoots(refinement.roots);
      geometry = this.buildPaintOverlayGeometry(
        display,
        collapsed.assignments,
        channelOverlayColors(channel, paintPaletteColors(this.getPaintPalette(true))),
        collapsed.encoding,
        topologyRevision,
        triangleCount,
        channel,
      );
    } else {
      const previewColor = paintStateColor(
        channelOverlayColors(channel, paintPaletteColors(this.getPaintPalette(true))),
        value === undefined ? { kind: 'unpainted' } : { kind: 'assigned', value },
      );
      geometry = this.buildPaintOverlayGeometry(
        display,
        [{ triangles: [...triangles], value: 'preview' }],
        new Map([['preview', previewColor]]),
      );
    }
    if (!geometry) return;
    const preview = new THREE.Mesh(geometry, PAINT_PREVIEW_MATERIAL.clone());
    preview.name = 'paint-preview';
    preview.raycast = () => {};
    preview.renderOrder = 3;
    display.add(preview);
    this.paintPreviewOverlay = preview;
  }

  private clearPaintPreview(): void {
    if (this.paintPreviewHiddenOverlay) {
      this.paintPreviewHiddenOverlay.visible = true;
      this.paintPreviewHiddenOverlay = null;
    }
    if (!this.paintPreviewOverlay) return;
    this.paintPreviewOverlay.removeFromParent();
    this.paintPreviewOverlay.geometry.dispose();
    (this.paintPreviewOverlay.material as THREE.Material).dispose();
    this.paintPreviewOverlay = null;
  }

  /** Number of models currently on the plate. */
  get modelCount(): number {
    return this.models.length;
  }

  get extruderCount(): number {
    return profileExtruderCount(this.profile);
  }

  public getHeadFilament(index: number): string {
    return this.headFilaments[index]?.name ?? '';
  }

  public getHeadFilamentPresetId(index: number): WorkspacePresetId | undefined {
    return this.headFilaments[index]?.presetId;
  }

  public getHeadNozzle(index: number): string {
    return this.headNozzles[index] ?? '0.4';
  }

  public setHeadFilament(index: number, filament: string): void {
    const option = this.getProfileOptions().filamentOptions.find(
      (candidate) => candidate.name === filament || candidate.label === filament,
    );
    if (!option) {
      this.publishProfileSelectionFeedback({
        applied: false,
        severity: 'error',
        messages: [`Filament preset ${JSON.stringify(filament)} is unavailable for the active printer and process.`],
      });
      return;
    }
    this.setHeadFilamentPreset(index, option.id);
  }

  public setHeadFilamentPreset(index: number, filamentPresetId: WorkspacePresetId): void {
    if (index < 0 || index >= this.headFilaments.length) return;
    if (this.headFilaments[index]?.presetId === filamentPresetId) return;
    const filamentPresetIds = this.headFilaments.map((selection) => selection.presetId);
    filamentPresetIds[index] = filamentPresetId;
    this.selectProfilePresets({ filamentPresetIds });
  }

  public setHeadNozzle(index: number, nozzle: string): void {
    const outcome = editFilamentSlots(this.liveFilamentSlots(), { kind: 'nozzle', index, nozzle });
    if (outcome.kind !== 'edited') return;
    this.headFilaments = [...outcome.slots.heads];
    this.headNozzles = [...outcome.slots.nozzles];
    void this.applyLiveSlicingConfiguration();
    this.recomputePreflight();
    this.rebuildHeadsPanel();
  }

  public addFilamentSlot(): void {
    const outcome = editFilamentSlots(this.liveFilamentSlots(), { kind: 'add' });
    if (outcome.kind === 'refused') {
      this.setStatus(
        t('workspace.orcaWorkspace.the16SlotFilamentLimit', 'The 16-slot filament limit has been reached.'),
      );
      return;
    }
    if (outcome.kind !== 'edited') return;
    this.applyFilamentSlots(outcome.slots);
    void this.applyLiveSlicingConfiguration();
    this.rebuildHeadsPanel();
    this.onProfileChanged?.();
  }

  public removeAuxiliaryFilamentSlot(index: number): void {
    const config = this.canonicalProject.getSlicingConfiguration();
    const physical = config.filaments.physical;
    const extruders = Math.max(1, this.extruderCount);
    const target = physical[index];
    if (target && index >= extruders && physical.length > 1) {
      void this.removePhysicalFilamentSlotCanonically(target.id, extruders);
      return;
    }
    const outcome = editFilamentSlots(this.liveFilamentSlots(), { kind: 'remove', index });
    if (outcome.kind !== 'edited') return;
    this.applyFilamentSlots(outcome.slots);
    void this.applyLiveSlicingConfiguration();
    this.rebuildHeadsPanel();
    this.onProfileChanged?.();
  }

  private async removePhysicalFilamentSlotCanonically(targetId: PhysicalFilamentId, extruders: number): Promise<void> {
    try {
      const usage = await this.canonicalProject.getModelColorUsage({ kind: 'project' });
      const config = this.canonicalProject.getSlicingConfiguration();
      const target = config.filaments.physical.find((f) => f.id === targetId);
      if (!target) return;
      const entry = usage.entries.find((e) => e.filamentId === targetId);
      const usedByMixed = config.filaments.mixed.some((m) => m.components.some((c) => c.filamentId === targetId));
      const hasUsage =
        usedByMixed ||
        (entry !== undefined &&
          (entry.objectCount > 0 ||
            entry.volumeCount > 0 ||
            entry.layerRangeCount > 0 ||
            entry.layerEventCount > 0 ||
            entry.paintedFacetCount > 0 ||
            entry.referencedByWipeTower ||
            entry.referencedByLayerEventCount > 0));
      let replacementId: FilamentId | undefined;
      if (hasUsage) {
        const candidates = config.filaments.physical.filter((f) => f.enabled && f.id !== targetId);
        if (candidates.length === 0) return;
        const preferred = candidates.filter((f) => f.toolId < extruders);
        const pool = preferred.length > 0 ? preferred : candidates;
        let best = pool[0];
        let bestDelta = Number.POSITIVE_INFINITY;
        for (const cand of pool) {
          try {
            const d = colorDeltaE2000(target.color, cand.color);
            if (d < bestDelta - 1e-6) {
              bestDelta = d;
              best = cand;
            }
          } catch {
            // Keep current best if hex color is malformed
          }
        }
        replacementId = best.id;
      }
      await this.canonicalProject.removePhysicalFilament(targetId, replacementId);
      const updatedPhysical = this.canonicalProject.getSlicingConfiguration().filaments.physical;
      if (updatedPhysical.length > 0) {
        const slots = projectFilamentSlots(updatedPhysical, this.palette.list());
        this.applyFilamentSlots(slots);
      }
      this.rebuildHeadsPanel();
      this.onProfileChanged?.();
    } catch (error) {
      console.warn('[OrcaXR] Failed to remove filament slot:', error);
    }
  }

  /** The live choice the slot edits read: the profile, each slot's filament and nozzle, and the palette. */
  private liveFilamentSlots(): LiveSlicingChoice {
    return {
      profile: this.profile,
      heads: this.headFilaments,
      nozzles: this.headNozzles,
      palette: this.palette.list(),
    };
  }

  /**
   * After undo or redo the palette, each slot's filament and its nozzle are the
   * project's own filaments again, adopted as an opened project's are, so the
   * next slot or profile edit starts from what the project holds: the palette
   * kept beside the project used to stay as it was, and the next edit brought
   * an undone slot (or colour, or nozzle) back. Nothing is committed — the
   * project already holds these. A project that slices as authored commits no
   * palette edit, so it keeps the palette it was opened with.
   */
  private followProjectFilaments(): void {
    if (!this.profile) return;
    const physical = this.canonicalProject.getSlicingConfiguration().filaments.physical;
    if (physical.length === 0) return;
    const slots = projectFilamentSlots(physical, this.palette.list());
    const current = { heads: this.headFilaments, nozzles: this.headNozzles, palette: this.palette.list() };
    if (canonicalStringify(slots) === canonicalStringify(current)) return;
    this.headFilaments = [...slots.heads];
    this.headNozzles = [...slots.nozzles];
    // Adopting is not an edit: the palette's change must not commit a configuration.
    this.applyingProfile = true;
    try {
      this.palette.replace(slots.palette);
    } finally {
      this.applyingProfile = false;
    }
    this.rebuildHeadsPanel();
    this.onProfileChanged?.();
  }

  /** Adopts edited slots: their filaments and nozzles, then the palette, whose change commits them. */
  private applyFilamentSlots(slots: LiveProfileSlots): void {
    this.headFilaments = [...slots.heads];
    this.headNozzles = [...slots.nozzles];
    this.palette.replace(slots.palette);
  }
  private drag: {
    controller: THREE.Object3D;
    entry: ProjectedModelEntry;
    startControllerLocal: THREE.Vector3;
    startTransform: Transform;
    gestureId: string;
    owner: AsyncTransformGesture;
    moved: boolean;
  } | null = null;
  private readonly sceneGestureGuard = new SceneGestureGuard<unknown>();

  /** Read-only counters for simulator/headset input-lifecycle evidence. */
  public getXrInputLifecycleSnapshot(): SceneGestureSnapshot {
    return this.sceneGestureGuard.snapshot();
  }

  private controllerHitsUi(controller: unknown): boolean {
    const input = xb.core.input as unknown as {
      intersectionsForController: Map<unknown, THREE.Intersection[]>;
    };
    const cards = new Set<THREE.Object3D>(this.uiCore.cards);
    return (input.intersectionsForController.get(controller) ?? []).some((intersection) => {
      let object: THREE.Object3D | null = intersection.object;
      while (object) {
        if (cards.has(object)) return true;
        object = object.parent;
      }
      return false;
    });
  }

  /** Modal manipulation: a pinch that lands anywhere on the model starts
   *  a drag whose meaning is the active tool (OrcaSlicer-style). */
  onSelectStart(event: { target: unknown }) {
    const input = xb.core.input as unknown as {
      intersectionsForController: Map<unknown, THREE.Intersection[]>;
    };
    const ints = input.intersectionsForController.get(event.target) ?? [];

    // A trigger press on an armed printer control owns the whole gesture: it
    // must not also paint or manipulate through the card behind it.
    if (this.beginPrinterHold(event.target)) {
      if (this.drag?.controller === event.target) this.cancelTransformGestures();
      this.sceneGestureGuard.begin(event.target, true);
      return;
    }

    if (this.drag?.controller === event.target) this.cancelTransformGestures();
    this.beginXrLongPress(event.target, ints[0]);
    // A select that lands on UI owns the complete gesture. Remember that
    // decision so later `selecting` frames cannot paint/manipulate through the
    // card after doing their own model-only raycast.
    if (!this.sceneGestureGuard.begin(event.target, this.controllerHitsUi(event.target))) return;

    const first = ints[0];
    if (!first) return;
    const entry = this.models.find(({ viewer }) => {
      let o: THREE.Object3D | null = first.object;
      while (o) {
        if (o === viewer) return true;
        o = o.parent;
      }
      return false;
    });
    if (!entry) return;

    const controller = event.target as THREE.Object3D;
    this.selectModel(entry);
    const instance = this.canonicalProject.getInstance(entry.instanceId);
    if (!instance) return;
    this.cancelTransformGestures();
    this.transformGestureSequence += 1;
    const startControllerLocal = this.workspace.worldToLocal(controller.getWorldPosition(new THREE.Vector3()));
    this.drag = {
      controller,
      entry,
      startControllerLocal,
      startTransform: instance.transform,
      gestureId: `xr-transform:${this.transformGestureSequence}`,
      moved: false,
      owner: this.ownTransformGesture([entry.instanceId], `xr-transform:${this.transformGestureSequence}`, 'xr-scene'),
    };
  }

  onSelecting(event: { target: unknown }) {
    if (!this.sceneGestureGuard.allow(event.target, this.controllerHitsUi(event.target))) {
      if (this.drag?.controller === event.target) this.cancelTransformGestures();
      return;
    }

    const d = this.drag;
    if (!d || event.target !== d.controller) return;
    const entry = d.entry;
    // Projection records are rebuilt on every read; their object identity is
    // not the identity of a model or its currently mounted scene node.
    if (
      entry.plateId !== this.activePlateId ||
      this.canonicalProject.surface.getInstanceGroup(entry.instanceId) !== entry.viewer
    ) {
      this.cancelTransformGestures();
      return;
    }
    const local = this.workspace.worldToLocal(d.controller.getWorldPosition(new THREE.Vector3()));
    const delta = local.clone().sub(d.startControllerLocal);
    const printerDelta = new THREE.Vector3(
      delta.x / CURRENT_THREE_WORLD_UNITS_PER_MM,
      -delta.z / CURRENT_THREE_WORLD_UNITS_PER_MM,
      delta.y / CURRENT_THREE_WORLD_UNITS_PER_MM,
    );
    let next: Transform | undefined;
    if (this.tool === 'move') {
      next = {
        ...d.startTransform,
        translationMm: [
          THREE.MathUtils.clamp(d.startTransform.translationMm[0] + printerDelta.x, 0, this.bedMm.x),
          THREE.MathUtils.clamp(d.startTransform.translationMm[1] + printerDelta.y, 0, this.bedMm.y),
          Math.max(0, d.startTransform.translationMm[2] + printerDelta.z),
        ],
      };
      this.setStatus(
        t('workspace.orcaWorkspace.dragPosition', 'x {x}  y {y} mm')
          .replace('{x}', next.translationMm[0].toFixed(1))
          .replace('{y}', next.translationMm[1].toFixed(1)),
      );
    } else if (this.tool === 'rotate') {
      // Horizontal hand sweep = yaw: 25 cm of travel = a full turn.
      const angle = (delta.x / 0.25) * Math.PI * 2;
      const rotation = new THREE.Quaternion()
        .setFromAxisAngle(new THREE.Vector3(0, 0, 1), angle)
        .multiply(new THREE.Quaternion().fromArray(d.startTransform.rotation))
        .normalize();
      next = {
        ...d.startTransform,
        rotation: [rotation.x, rotation.y, rotation.z, rotation.w],
      };
      this.setStatus(
        t('workspace.orcaWorkspace.dragRotation', 'rotate {deg}°').replace(
          '{deg}',
          THREE.MathUtils.radToDeg(angle).toFixed(0),
        ),
      );
    } else if (this.tool === 'scale') {
      // Vertical hand travel = scale: +25 cm doubles, −25 cm halves.
      const f = Math.pow(2, delta.y / 0.25);
      const sNew = THREE.MathUtils.clamp(d.startTransform.scale[0] * f, 0.05, 20);
      next = { ...d.startTransform, scale: [sNew, sNew, sNew] };
      this.setStatus(
        t('workspace.orcaWorkspace.dragScale', 'scale {percent}%').replace('{percent}', (sNew * 100).toFixed(0)),
      );
    }
    if (next) {
      d.moved ||=
        next.translationMm.some((v, i) => Math.abs(v - d.startTransform.translationMm[i]) > 1e-6) ||
        next.rotation.some((v, i) => Math.abs(v - d.startTransform.rotation[i]) > 1e-6) ||
        next.scale.some((v, i) => Math.abs(v - d.startTransform.scale[i]) > 1e-6);
      try {
        d.owner.update([{ instanceId: entry.instanceId, transform: next }]);
      } catch (error) {
        this.cancelTransformGestures();
        this.setStatus(
          t('workspace.orcaWorkspace.transformStopped', 'Transform stopped: {reason}', {
            reason: (error as Error).message,
          }),
        );
      }
    }
  }

  /** After any drag ends, keep models seated on the plate and inside it. */
  onSelectEnd(event?: { target: unknown }) {
    if (this.printerHoldController !== null && (!event || event.target === this.printerHoldController)) {
      this.endPrinterHold();
    }
    if (event) this.sceneGestureGuard.end(event.target);
    else this.sceneGestureGuard.clear();
    const endedDrag = this.drag;
    this.endXrLongPress(event?.target, endedDrag);
    if (!endedDrag || (event && event.target !== endedDrag.controller)) return;
    this.drag = null;
    void this.finishTransformGesture(endedDrag.owner, this.transformGestureSequence);
  }

  /**
   * The long-pinch that opens the spatial context menu (P11.2).
   *
   * A headset has no right button, and `xr-context` is a surface the registry
   * has always declared while nothing drew it. Holding a pinch on a model or on
   * the bed is the gesture that answers "what can I do with *this*", and it has
   * to be told apart from the two things that share the same button: a tap,
   * which selects, and a drag, which transforms. So a press is only a long
   * pinch if it was held past {@link XR_LONG_PRESS_MS}, moved the model by
   * nothing, and did not land on a panel.
   */
  private xrLongPress: { controller: unknown; startedAt: number; point: THREE.Vector3 | null } | null = null;

  private beginXrLongPress(controller: unknown, hit: THREE.Intersection | undefined): void {
    // A press that landed on a card belongs to the card. `sceneGestureGuard`
    // has already decided that by the time this runs.
    this.xrLongPress = this.controllerHitsUi(controller)
      ? null
      : { controller, startedAt: performance.now(), point: hit ? hit.point.clone() : null };
  }

  private endXrLongPress(controller: unknown, drag: OrcaWorkspace['drag']): void {
    const press = this.xrLongPress;
    this.xrLongPress = null;
    if (!press || (controller !== undefined && controller !== press.controller)) return;
    if (performance.now() - press.startedAt < XR_LONG_PRESS_MS) return;
    // A hold that moved the model is a slow drag, not a request for a menu.
    if (drag && this.movedDuringDrag(drag)) return;
    this.openXrContextMenu(press.point ?? undefined);
  }

  /** Whether a drag actually changed the transform it started from. */
  private movedDuringDrag(drag: NonNullable<OrcaWorkspace['drag']>): boolean {
    if (drag.moved) return true;
    const instance = this.canonicalProject.getInstance(drag.entry.instanceId);
    if (!instance) return false;
    const from = drag.startTransform;
    const to = instance.transform;
    return (
      from.translationMm.some((value, index) => Math.abs(value - to.translationMm[index]) > 1e-6) ||
      from.rotation.some((value, index) => Math.abs(value - to.rotation[index]) > 1e-6) ||
      from.scale.some((value, index) => Math.abs(value - to.scale[index]) > 1e-6)
    );
  }

  /** Complete printers in deterministic catalog order, keyed by canonical graph ID. */
  private machinePresetChoices(): WorkspacePresetOption[] {
    return machinePresetChoices(this.catalog.profiles);
  }

  /** Compatibility-filtered processes for one exact printer preset. */
  private processPresetChoices(machinePresetId: WorkspacePresetId | undefined): WorkspacePresetOption[] {
    return processPresetChoices(this.catalog.profiles, machinePresetId);
  }

  /** Compatibility-filtered filaments for one exact printer/process pair. */
  private filamentPresetChoices(
    machinePresetId: WorkspacePresetId | undefined,
    processPresetId: WorkspacePresetId | undefined,
  ): WorkspacePresetOption[] {
    return filamentPresetChoices(this.catalog.profiles, machinePresetId, processPresetId);
  }

  private async applyCatalogDefaultProfile(): Promise<void> {
    if (this.profile || this.projectImportInProgress || this.importedProjectOwnsSlicingConfiguration) return;
    const fallback = catalogDefaultProfile(this.catalog);
    if (!fallback) return;
    const before = this.canonicalProject.getSummary();
    const isPristineStartup =
      before.revision === 0 && !before.dirty && before.objectCount === 0 && before.history.undoCount === 0;
    if (fallback.machinePresetId && fallback.processPresetId && fallback.filamentPresetId) {
      this.selectProfilePresets({
        machinePresetId: fallback.machinePresetId,
        processPresetId: fallback.processPresetId,
        filamentPresetIds: [fallback.filamentPresetId],
      });
    } else {
      this.setProfile(fallback);
    }
    if (!isPristineStartup) return;
    // Initial catalog defaults establish a new document's baseline. No authored
    // revision may take this path, including edits made while profiles loaded
    // or while the defaults were committing: only the defaults' own commit may
    // stand between the pristine document and the reset.
    await this.slicingConfigurationSettled();
    const after = this.canonicalProject.getSummary();
    if (this.disposed || after.objectCount !== 0 || after.history.undoCount > 1 || after.history.redoCount !== 0)
      return;
    this.canonicalProject.resetProject();
  }

  /**
   * Compose the operator's installation and authored presets into the profile
   * corpus (P6.4). Installed once, then re-run on every library change.
   *
   * Composition is applied to the *fetched* corpus every time rather than to
   * the last composed one, so uninstalling a printer restores it instead of
   * narrowing the catalog one step further with each edit.
   */
  public installCatalogComposer(compose: (catalog: unknown) => unknown): void {
    this.catalog.compose = compose;
    if (this.catalog.rawCatalog !== undefined) this.recomposeProfileCatalog();
  }

  /** The exact profile corpus as fetched, for a shell that builds a library over it. */
  public getRawProfileCatalog(): unknown {
    return this.catalog.rawCatalog;
  }

  /**
   * Recompile the corpus after a library change, and re-resolve the selection.
   * A printer the operator just uninstalled is no longer in the compiled
   * profiles, so holding on to it would leave the shell slicing against a
   * machine its own picker no longer offers.
   */
  public recomposeProfileCatalog(): void {
    if (!this.catalog.recompose()) return;
    // Re-point at the *new* object for the same triple rather than keeping the
    // one compiled before. Exact preset attestation is decided by identity
    // (`catalog.profiles.includes`), so a surviving-but-stale object would
    // silently drop this project out of exact-profile preflight.
    const current = this.profile;
    if (current) {
      this.profile = this.catalog.profiles.find((candidate) => candidate.id === current.id) ?? null;
    }
    this.applyCatalogDefaultProfile().catch((error: unknown) =>
      this.setStatus(
        t('workspace.orcaWorkspace.profileDefaultsFailed', 'Profile defaults failed: {reason}', {
          reason: error instanceof Error ? error.message : String(error),
        }),
      ),
    );
    this.onProfileChanged?.();
  }

  /** Snapshot for pickers: current selection + available choices. */
  getProfileOptions() {
    const cur = this.profile;
    const machinePresetId = cur?.machinePresetId;
    const processPresetId = cur?.processPresetId;
    const machineOptions = this.machinePresetChoices();
    const processOptions = this.processPresetChoices(machinePresetId);
    const filamentOptions = this.filamentPresetChoices(machinePresetId, processPresetId);
    return {
      machine: cur?.machineName ?? '',
      process: cur?.processName ?? '',
      filament: cur?.filamentName ?? '',
      machinePresetId,
      processPresetId,
      filamentPresetIds: Object.freeze(this.headFilaments.map((selection) => selection.presetId)),
      machineOptions: Object.freeze(machineOptions),
      processOptions: Object.freeze(processOptions),
      filamentOptions: Object.freeze(filamentOptions),
      machines: machineOptions.map((choice) => choice.label),
      processes: processOptions.map((choice) => choice.label),
      filaments: filamentOptions.map((choice) => choice.label),
      unavailableReasons: Object.freeze(
        this.catalog.diagnostics
          .filter((diagnostic) => diagnostic.severity === 'error')
          .map((diagnostic) => diagnostic.message),
      ),
    };
  }

  /** Process + filament choices for an arbitrary machine (setup wizard). */
  choicesForMachine(machine: string, process = '') {
    const machineOption = matchPresetOption(this.machinePresetChoices(), machine);
    const processOptions = this.processPresetChoices(machineOption?.id);
    const processOption = matchPresetOption(processOptions, process) ?? processOptions[0];
    const filamentOptions = this.filamentPresetChoices(machineOption?.id, processOption?.id);
    return {
      processPresetId: processOption?.id,
      processOptions: Object.freeze(processOptions),
      filamentOptions: Object.freeze(filamentOptions),
      processes: processOptions.map((choice) => choice.label),
      filaments: filamentOptions.map((choice) => choice.label),
    };
  }

  /** Legacy name adapter. Exact scoped matches reconcile through stable IDs. */
  setProfileByNames(machine: string, process: string, filament: string) {
    return this.applyProfileSelection(
      resolveProfileSelectionByNames(this.catalog, this.liveProfileChoice(), machine, process, filament),
    );
  }

  /** Fires whenever the active profile changes (2D pickers re-render). */
  public onProfileChanged: (() => void) | null = null;
  /** Reconciliation feedback for DOM/XR substitution and unavailable notices. */
  public onProfileSelectionResult: ((feedback: WorkspaceProfileSelectionFeedback) => void) | null = null;
  public onRequestNewProjectConfirmation: ((dirty: boolean) => boolean | Promise<boolean>) | null = null;
  /** Composition-root review of the canonical object and every affected instance. */
  public onRequestSplitToObjectsConfirmation:
    ((confirmation: CanonicalSplitToObjectsConfirmation) => boolean | Promise<boolean>) | null = null;

  /** Cycle one dimension of the profile triple (public: panel + tests). */
  cycleProfilePart(part: 'machine' | 'process' | 'filament') {
    const current = this.getProfileOptions();
    if (!current.machinePresetId || !current.processPresetId) return;
    const cycle = (list: readonly WorkspacePresetOption[], id: WorkspacePresetId | undefined) => {
      const index = list.findIndex((choice) => choice.id === id);
      return list[index < 0 ? 0 : (index + 1) % list.length];
    };
    if (part === 'machine') {
      const next = cycle(current.machineOptions, current.machinePresetId);
      if (next) this.selectProfilePresets({ machinePresetId: next.id });
    } else if (part === 'process') {
      const next = cycle(current.processOptions, current.processPresetId);
      if (next) this.selectProfilePresets({ processPresetId: next.id });
    } else {
      const next = cycle(current.filamentOptions, current.filamentPresetIds[0]);
      if (!next) return;
      const filamentPresetIds = [...current.filamentPresetIds];
      filamentPresetIds[0] = next.id;
      this.selectProfilePresets({ filamentPresetIds });
    }
  }

  /**
   * Reconcile exact graph identities and commit only a complete
   * printer/process/all-slot result. Compatible process and filament choices
   * survive printer/process changes; resolver substitutions are reported.
   */
  public selectProfilePresets(request: WorkspaceProfileSelectionRequest): WorkspaceProfileSelectionFeedback {
    return this.applyProfileSelection(resolveProfileSelection(this.catalog, this.liveProfileChoice(), request));
  }

  private liveProfileChoice() {
    return { profile: this.profile, heads: this.headFilaments };
  }

  /** Apply a reconciled selection's exact profiles, then report it. */
  private applyProfileSelection(outcome: ProfileSelectionOutcome): WorkspaceProfileSelectionFeedback {
    if (outcome.profiles) {
      this.applyResolvedProfile(
        outcome.profiles[0],
        outcome.profiles.map((profile) => headSelectionFromProfile(profile)),
      );
    }
    return this.publishProfileSelectionFeedback(outcome.feedback);
  }

  private publishProfileSelectionFeedback(
    feedback: WorkspaceProfileSelectionFeedback,
  ): WorkspaceProfileSelectionFeedback {
    const frozen = Object.freeze({
      ...feedback,
      messages: Object.freeze([...feedback.messages]),
    });
    if (feedback.severity !== 'info') this.setStatus(feedback.messages.join('\n'));
    this.onProfileSelectionResult?.(frozen);
    return frozen;
  }

  public setProfile(p: SlicerProfile) {
    this.applyResolvedProfile(p, []);
  }

  private applyResolvedProfile(p: SlicerProfile, resolvedHeads: readonly HeadFilamentSelection[]) {
    this.importedProjectOwnsSlicingConfiguration = false;
    this.applyingProfile = true;
    try {
      this.profile = p;
      // The palette grows to the profile's extruders, up to its slot limit.
      const slots = resolvedProfileSlots(p, resolvedHeads, this.palette.list());
      while (this.palette.count() < slots.palette.length) this.palette.add();
      this.headFilaments = [...slots.heads];
      this.headNozzles = [...slots.nozzles];
    } finally {
      this.applyingProfile = false;
    }
    void this.applyLiveSlicingConfiguration();

    this.rebuildHeadsPanel();
    this.refreshXrProfileValues();

    if (this.onProfileChanged) this.onProfileChanged();
    this.bedMm = bedSizeFromProfile(p.config);
    this.rebuildPlate();
    this.rebuildWipeTowerGhost();
    this.setStatus(`profile: ${p.displayName}\nbed ${this.bedMm.x}×${this.bedMm.y} mm`);
    this.recomputePreflight();
  }

  private createLiveProfilePreflight(): LiveProfileSlicePreflight {
    const slicing = this.canonicalProject.getSlicingConfiguration();
    const toolCount = slicing.printer.toolCount;
    const shortTowerLookup = (plateId: PlateId): ShortPrimeTowerEvaluation | undefined =>
      this.shortPrimeTowerEvaluationsByPlate.get(plateId) ??
      (plateId === this.activePlateId ? (this.shortPrimeTowerEvaluation ?? undefined) : undefined);
    // An imported project slices as authored, so its own embedded printer and
    // filament configuration is the attested target; a catalog selection must
    // still resolve exact presets.
    if (this.importedProjectOwnsSlicingConfiguration && !this.profile) {
      return new LiveProfileSlicePreflight(
        deriveLiveProfilePreflightConstraints(authoredProjectPreflightTarget(slicing)),
        shortTowerLookup,
      );
    }
    return new LiveProfileSlicePreflight(
      deriveLiveProfilePreflightConstraints(
        catalogPreflightTarget(
          this.catalog.profiles,
          this.profile,
          this.headFilaments.map((head) => head?.presetId),
          toolCount,
        ),
      ),
      shortTowerLookup,
    );
  }

  private slicingCommits: Promise<void> = Promise.resolve();
  private slicingCommitQueued = false;

  /**
   * Commit the exact profile/filament state consumed by canonical save and
   * slice, through the guarded asynchronous session route. Commits run one at
   * a time and each reads the live profile state when it runs, so a request
   * made while one is queued joins it rather than committing a stale view.
   * Never rejects: a refused commit is reported as status, so a synchronous
   * UI flow may leave it running.
   */
  private applyLiveSlicingConfiguration(): Promise<void> {
    if (!this.profile || this.applyingProfile || this.disposed || this.slicingCommitQueued) {
      return this.slicingCommits;
    }
    this.slicingCommitQueued = true;
    this.slicingCommits = this.slicingCommits.then(async () => {
      this.slicingCommitQueued = false;
      // A commit refused as stale lost a race with an edit that landed while
      // it was queued. Recomputing it reads that edit and the live profile
      // afresh, so retrying is a new edit, not a rebase of the refused one.
      for (let attempt = 1; ; attempt++) {
        try {
          await this.commitLiveSlicingConfiguration();
          return;
        } catch (error) {
          const stale = error instanceof AsyncSessionError && error.code === 'stale';
          if (stale && attempt < 4) continue;
          this.setStatus(
            t('workspace.orcaWorkspace.profileChangeFailed', 'Profile change failed: {reason}', {
              reason: error instanceof Error ? error.message : String(error),
            }),
          );
          return;
        }
      }
    });
    return this.slicingCommits;
  }

  /** Resolves once every requested profile commit has been acknowledged or refused. */
  public slicingConfigurationSettled(): Promise<void> {
    return this.slicingCommits;
  }

  /**
   * Resolves once every edit requested so far — profile commits first, since
   * they submit from their own queue — is acknowledged or refused. Slice, save
   * and export capture after this, never before a queued edit lands.
   */
  public async editsSettled(): Promise<void> {
    await this.slicingConfigurationSettled();
    await this.canonicalProject.settled();
  }

  private async commitLiveSlicingConfiguration(): Promise<void> {
    const profile = this.profile;
    if (!profile || this.applyingProfile || this.disposed) return;
    this.synchronizeHeadSlotLengths();
    const configuration = liveSlicingConfiguration(
      this.catalog,
      { profile, palette: this.palette.list(), heads: this.headFilaments, nozzles: this.headNozzles },
      this.canonicalProject.getSlicingConfiguration(),
    );
    if (!configuration) return;
    await this.canonicalProject.applySlicingConfiguration(configuration);
    if (this.disposed) return;
    this.bedMm = bedSizeFromProfile(profile.config);
    this.canonicalProject.setPrinterSpaceMapping({
      bedSizeMm: [this.bedMm.x, this.bedMm.y],
      worldUnitsPerMm: CURRENT_THREE_WORLD_UNITS_PER_MM,
    });
    // What reads the committed configuration refreshes once it is committed.
    this.recomputePreflight();
    this.onProfileChanged?.();
  }

  private synchronizePrinterMappingFromCanonicalConfig(): void {
    const [x, y] = workspaceBed(this.canonicalProject.getSlicingConfiguration().config).sizeMm;
    this.bedMm = { x, y };
    this.canonicalProject.setPrinterSpaceMapping({
      bedSizeMm: [this.bedMm.x, this.bedMm.y],
      worldUnitsPerMm: CURRENT_THREE_WORLD_UNITS_PER_MM,
    });
    this.rebuildPlate();
    this.rebuildWipeTowerGhost();
  }

  onXRSessionStarted() {
    // Head pose isn't valid yet on the session-start callback; recenter on
    // the next update tick.
    this.needsRecenter = true;

    // The TransformControls plane is infinite and invisible. If left in the scene,
    // it blocks ALL WebXR hand raycasts. We must physically remove it.
    if (this.transformControls) {
      this.transformControls.enabled = false;
      this.transformControls.detach();
      this.transformControls.getHelper().visible = false;
      this.remove(this.transformControls.getHelper());
    }

    // OrbitControls fights the WebXR camera. Disable it.
    if (this.orbitControls) {
      this.orbitControls.enabled = false;
    }

    // Enable XR drag for models
    for (const m of this.models) {
      (m.viewer as any).draggable = true;
      m.viewer.traverse((o) => {
        delete (o as any).draggingMode;
      });
    }

    void this.showXrSurfaces();
  }

  onXRSessionEnded() {
    this.unsavedDecisionResolve?.('cancel');
    this.importDecisionResolve?.(null);
    if (this.orbitControls) {
      this.orbitControls.enabled = true;
    }

    // Disable XR drag for models (rely on TransformControls in 2D)
    for (const m of this.models) {
      (m.viewer as any).draggable = false;
      m.viewer.traverse((o) => {
        (o as any).draggingMode = xb.DragManager.DO_NOT_DRAG;
      });
    }

    // Restore 2D selection
    if (this.models.length > 0) {
      this.selectModel(this.models[this.models.length - 1]);
    }

    this.xrShell?.hide();
    this.openSheetPage = null;
  }

  onSimulatorStarted() {
    this.needsRecenter = true;
    // Reviewing the immersive shell on a desktop is opt-in, and it has to be:
    // the simulator runs in the ordinary flat app as well, so revealing the XR
    // cards here put the headset's action desk and tool rail on top of the
    // desktop UI. `?xrui=1` is for looking at the spatial layout without a
    // headset; everything else gets the flat shell it asked for.
    if (xrUiReviewRequested()) void this.showXrSurfaces();
  }

  /**
   * Reveal the cockpit a session starts with.
   *
   * Menus, the palette and the sheet are opened deliberately; showing them on
   * entry buries the plate under panels nobody asked for.
   */
  private async showXrSurfaces(): Promise<void> {
    await this.loadImmersiveShell();
    this.xrShell?.show();
    // The session's own recentre very likely ran while the chunk was still in
    // flight, and it can only place cards that exist. Ask for another one now
    // that they do, or the whole cockpit sits at its construction pose.
    this.needsRecenter = true;
  }

  update(_time: number, _frame: XRFrame) {
    // A hold has to show its own progress or it is indistinguishable from a
    // control that ignored the press.
    if (this.printerHoldController !== null) {
      const state = this.printerHold.poll();
      if (state.phase === 'holding') this.paintPrinterHold(state.command, state.progress);
    }
    this.liveTwinFrameHook?.();
    this.renderNavigator();
    if (this.needsRecenter) {
      const cam = xb.core.camera;
      if (cam.position.lengthSq() > 1e-6) {
        this.needsRecenter = false;
        this.recenterInFrontOfUser();
      }
    }
  }

  /** Park the plate ~0.85 m ahead of the head, 0.45 m below eye level,
   *  facing the user — like the Android app's workspace placement. */
  private recenterInFrontOfUser() {
    const cam = xb.core.camera;
    const fwd = new THREE.Vector3();
    cam.getWorldDirection(fwd);
    fwd.y = 0;
    if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
    fwd.normalize();
    const pos = cam.getWorldPosition(new THREE.Vector3()).addScaledVector(fwd, 0.85);
    pos.y = Math.max(cam.getWorldPosition(new THREE.Vector3()).y - 0.45, 0.35);
    this.workspace.position.copy(pos);
    const yaw = Math.atan2(fwd.x, fwd.z) + Math.PI;
    this.workspace.rotation.set(0, yaw, 0);
    this.workspace.updateMatrixWorld(true);

    // Every card is placed by `ui/xr/XrLayout`, which expresses the
    // arrangement as angles around the head rather than as metres beside the
    // plate, and turns each surface to face the operator. Placing them here by
    // hand is what produced a row of parallel panels read at a glancing angle,
    // overlapping each other while the rest of the room stayed empty.
    //
    // A recentre moves everything except what the operator has pinned. That is
    // the whole contract that makes a grabbable panel safe: the way home is
    // always one gesture, and the operator chooses which panels ignore it.
    const head = { position: cam.getWorldPosition(new THREE.Vector3()), forward: fwd };
    const pinned = new Set(this.xrShell ? XR_PINNABLE.filter((id) => this.xrShell?.state.isPinned(id)) : []);
    for (const spec of XR_SURFACES) {
      if (pinned.has(spec.id)) continue;
      const card = this.xrCardObjects.get(spec.id);
      if (card) this.placeXrSurface(card, spec.id, head);
    }
  }

  /** Move one card onto its layout surface around `head`. */
  private placeXrSurface(
    card: { position: THREE.Vector3; quaternion: THREE.Quaternion; updateMatrixWorld(force?: boolean): void } | null,
    id: XrSurfaceId,
    head: { position: THREE.Vector3; forward: THREE.Vector3 },
  ): void {
    if (!card) return;
    const { position, quaternion } = surfaceTransform(xrSurface(id), head);
    card.position.copy(position);
    card.quaternion.copy(quaternion);
    card.updateMatrixWorld(true);
  }

  private addLights() {
    this.add(new THREE.HemisphereLight(0xbbbbbb, 0x888888, 3));
    const light = new THREE.DirectionalLight(0xffffff, 2);
    light.position.set(0.5, 2, 0.5);
    this.add(light);
  }

  private plateParts = new THREE.Group();

  private addBuildPlate() {
    this.workspace.add(this.plateParts);
    this.rebuildPlate();

    // Anchor at the plate's top-center, carrying the visual magnification:
    // baking relativizes against it, so the scale cancels exactly.
    this.plateAnchor.position.set(0, 0, 0);
    this.plateAnchor.scale.setScalar(WORKSPACE_SCALE);
    this.workspace.add(this.plateAnchor);
    this.plateAnchor.updateMatrixWorld(true);
  }

  /**
   * Dress the plate for the surface it is being seen on, and rebuild it.
   * Cheap and idempotent: the geometry is a box, a grid and a few rings.
   */
  setPlateAppearance(appearance: PlateAppearance): void {
    if (this.plateAppearance === appearance) return;
    this.plateAppearance = appearance;
    this.rebuildPlate();
  }

  /** (Re)build plate/grid/grab-bar sized to the active profile's bed. */
  private rebuildPlate() {
    this.plateParts.clear();
    const sx = this.bedMm.x * MM * WORKSPACE_SCALE;
    const sz = this.bedMm.y * MM * WORKSPACE_SCALE;
    const maxDim = Math.max(sx, sz);
    const skin = PLATE_SKINS[this.plateAppearance];

    const plate = new THREE.Mesh(
      new THREE.BoxGeometry(sx, 0.006, sz),
      new THREE.MeshStandardMaterial({
        color: skin.plate,
        roughness: skin.roughness,
        metalness: skin.metalness,
        transparent: true,
        opacity: skin.opacity,
      }),
    );
    plate.name = 'plate';
    plate.position.set(0, -0.003, 0);
    this.plateParts.add(plate);

    const grid = new THREE.GridHelper(maxDim, 10, skin.gridMajor, skin.gridMinor);
    grid.position.set(0, 0.0002, 0);
    grid.scale.set(sx / maxDim, 1, sz / maxDim);
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = skin.gridOpacity;
    grid.raycast = () => {};
    this.plateParts.add(grid);

    const createRing = (radius: number, color: number, opacity: number, yOffset: number) => {
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(radius, 0.002, 16, 64),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity }),
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = yOffset;
      ring.raycast = () => {};
      return ring;
    };

    // The rings and the bar are grab affordances: they say the whole workspace
    // can be picked up and moved, which is true in a headset and meaningless
    // behind a mouse. A desktop window gets the bed alone.
    if (skin.grabAffordances) {
      const rBase = maxDim * 0.6;
      this.plateParts.add(createRing(rBase * 0.5, 0xff8a3d, 0.5, -0.01));
      this.plateParts.add(createRing(rBase * 0.75, 0xffb74d, 0.55, -0.02));
      this.plateParts.add(createRing(rBase, 0xff6d00, 0.7, -0.03));
    }

    const dot = new THREE.Mesh(
      new THREE.CircleGeometry(0.01, 32),
      new THREE.MeshBasicMaterial({ color: skin.origin, transparent: true, opacity: 0.8 }),
    );
    dot.rotation.x = -Math.PI / 2;
    dot.position.y = 0.0003;
    dot.raycast = () => {};
    this.plateParts.add(dot);

    if (skin.grabAffordances) {
      const bar = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.012, sx * 0.5),
        new THREE.MeshStandardMaterial({
          color: 0xff6d00,
          roughness: 0.3,
          emissive: 0xff6d00,
          emissiveIntensity: 0.2,
        }),
      );
      bar.name = 'grabBar';
      bar.rotation.z = Math.PI / 2;
      bar.position.set(0, 0.005, sz / 2 + 0.045);
      (bar as unknown as { draggingMode: unknown }).draggingMode = xb.DragManager.TRANSLATING;
      this.plateParts.add(bar);
    }
    (this.workspace as unknown as { draggable: boolean }).draggable = skin.grabAffordances;
  }

  /**
   * (Re)build the semi-transparent prime/purge tower ghost on the active plate
   * from the canonical tower (`wipeTowerGhost.ts`, the shared core's too): its
   * square body at `wipe_tower_x/y` — the libslic3r frame, the body's
   * front-left corner — as wide as the footprint the preflight checks, as tall
   * as the plate's tallest model part (a stand-in on a plate with none), and
   * the brim and rib wall outlined flat on the bed around it. A placement
   * ghost, like the desktop plate before slicing: the real tower's depth
   * depends on purge volumes.
   */
  public rebuildWipeTowerGhost() {
    if (this.wipeTowerGhost) {
      this.workspace.remove(this.wipeTowerGhost);
      this.wipeTowerGhost = null;
    }
    let ghost: WipeTowerGhost | undefined;
    try {
      ghost = this.canonicalProject.wipeTowerGhost(this.activePlateId);
    } catch {
      return;
    }
    if (!ghost) return;

    const vis = MM * WORKSPACE_SCALE;
    const w = ghost.widthMm * vis;
    const h = ghost.heightMm * vis;

    const group = new THREE.Group();
    group.name = 'wipeTowerGhost';
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(w, h, w),
      new THREE.MeshStandardMaterial({
        color: 0x9e9e9e,
        roughness: 0.7,
        transparent: true,
        opacity: 0.35,
        depthWrite: false,
      }),
    );
    box.raycast = () => {}; // decorative: never swallow picks
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(box.geometry),
      new THREE.LineBasicMaterial({ color: 0xcfd8dc, transparent: true, opacity: 0.8 }),
    );
    edges.raycast = () => {};
    group.add(box, edges);

    // The brim and the rib wall print outside the body, and the operator has no
    // other way to see how much bed they claim. Outlined flat on the plate so
    // an overhanging tower reads as overhanging.
    if (ghost.marginMm > 0) {
      const side = w + 2 * ghost.marginMm * vis;
      const footprint = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.PlaneGeometry(side, side)),
        new THREE.LineBasicMaterial({ color: 0xffb74d, transparent: true, opacity: 0.65 }),
      );
      footprint.rotation.x = -Math.PI / 2;
      footprint.position.y = -h / 2 + 0.0005;
      footprint.raycast = () => {};
      group.add(footprint);
    }

    // Bed corner-origin (x, y) → workspace: bed centre at origin, printer +Y
    // toward the back (world -Z). The box's centre, so its corner is (x, y).
    const [xMm, yMm] = ghost.positionMm;
    const towerCx = (xMm + ghost.widthMm / 2 - this.bedMm.x / 2) * vis;
    const towerCz = (this.bedMm.y / 2 - (yMm + ghost.widthMm / 2)) * vis;
    group.position.set(towerCx, h / 2, towerCz);

    // Progressive-disclosure 3D printhead shroud & CoreXY gantry clearance envelope
    // when Short Prime Tower is active (plus collision witness marker if blocked).
    const env = ghost.shortTowerEnvelope;
    if (env) {
      const blocked =
        Boolean(env.witness) ||
        this.shortPrimeTowerEvaluation?.status === 'enabledBlocked' ||
        this.shortPrimeTowerEvaluation?.status === 'enabledNeedsRelocation';
      const envelopeColor = blocked ? 0xef5350 : 0x26c6da;
      const shroudW = Math.max(0.001, (env.shroudBoxMm.xMax - env.shroudBoxMm.xMin) * vis);
      const shroudD = Math.max(0.001, (env.shroudBoxMm.yMax - env.shroudBoxMm.yMin) * vis);
      const shroudH = Math.max(h, Math.min(env.safeHeightCeilingMm, ghost.heightMm + 10) * vis);
      const shroudCx = ((env.shroudBoxMm.xMin + env.shroudBoxMm.xMax) * 0.5 - this.bedMm.x / 2) * vis;
      const shroudCz = (this.bedMm.y / 2 - (env.shroudBoxMm.yMin + env.shroudBoxMm.yMax) * 0.5) * vis;
      const shroudEdges = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(shroudW, shroudH, shroudD)),
        new THREE.LineBasicMaterial({ color: envelopeColor, transparent: true, opacity: blocked ? 0.85 : 0.55 }),
      );
      shroudEdges.position.set(shroudCx - towerCx, shroudH / 2 - h / 2, shroudCz - towerCz);
      shroudEdges.raycast = () => {};
      group.add(shroudEdges);

      const bandW = Math.max(0.001, (env.gantryBandBoxMm.xMax - env.gantryBandBoxMm.xMin) * vis);
      const bandD = Math.max(0.001, (env.gantryBandBoxMm.yMax - env.gantryBandBoxMm.yMin) * vis);
      const bandCx = ((env.gantryBandBoxMm.xMin + env.gantryBandBoxMm.xMax) * 0.5 - this.bedMm.x / 2) * vis;
      const bandCz = (this.bedMm.y / 2 - (env.gantryBandBoxMm.yMin + env.gantryBandBoxMm.yMax) * 0.5) * vis;
      const bandMesh = new THREE.Mesh(
        new THREE.PlaneGeometry(bandW, bandD),
        new THREE.MeshBasicMaterial({
          color: envelopeColor,
          transparent: true,
          opacity: blocked ? 0.18 : 0.1,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      );
      bandMesh.rotation.x = -Math.PI / 2;
      bandMesh.position.set(bandCx - towerCx, -h / 2 + 0.001, bandCz - towerCz);
      bandMesh.raycast = () => {};
      group.add(bandMesh);

      if (env.witness) {
        const obsX = (env.witness.obstacleXyzMm[0] - this.bedMm.x / 2) * vis - towerCx;
        const obsY = env.witness.obstacleXyzMm[2] * vis - h / 2;
        const obsZ = (this.bedMm.y / 2 - env.witness.obstacleXyzMm[1]) * vis - towerCz;
        const nozX = (env.witness.nozzleXyzMm[0] - this.bedMm.x / 2) * vis - towerCx;
        const nozY = env.witness.nozzleXyzMm[2] * vis - h / 2;
        const nozZ = (this.bedMm.y / 2 - env.witness.nozzleXyzMm[1]) * vis - towerCz;
        const marker = new THREE.Mesh(
          new THREE.SphereGeometry(Math.max(0.003, 3.0 * vis), 12, 12),
          new THREE.MeshBasicMaterial({ color: 0xff1744 }),
        );
        marker.position.set(obsX, obsY, obsZ);
        marker.raycast = () => {};
        group.add(marker);
        const lineGeo = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(nozX, nozY, nozZ),
          new THREE.Vector3(obsX, obsY, obsZ),
        ]);
        const line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: 0xff5252 }));
        line.raycast = () => {};
        group.add(line);
      }
    }

    this.wipeTowerGhost = group;
    this.workspace.add(group);
  }

  private async addStlModel(url: string, color: number) {
    const raw = await new STLLoader().loadAsync(url);
    this.library.push({ name: 'cube_20mm.stl', geometry: raw });
    await this.addModelFromGeometry(raw, color, {}, url.split('/').pop() ?? 'Imported model');
    if (this.transformControls && this.models.length > 0) {
      this.selectModel(this.models[this.models.length - 1]);
    }
  }

  /** Model library: everything uploaded on the 2D page plus the default
   *  cube. The XR panel's swap button cycles through it. */
  private library: { name: string; geometry: THREE.BufferGeometry }[] = [];
  private libraryIndex = 0;
  /** Injected by main.ts: triggers the browser download of a gcode blob. */
  onDownloadGcode: ((gcode: string) => void) | null = null;
  /** Generic file save (STL/3MF export). Wired to a browser download in main.ts. */
  onDownloadFile: ((name: string, data: BlobPart, mime: string) => void) | null = null;
  /** Composition-root confirmation for the immutable worker import preview. */
  onProjectImportPreview:
    ((preview: ProjectImportPreview, signal?: AbortSignal) => Promise<ImportCommitConfirmation | null>) | null = null;
  /** Injected by main.ts: requests the browser to open the file picker. */
  onRequestLoadStl: (() => void) | null = null;
  onRequestChangeModelColors:
    ((options?: { readonly scope?: ModelColorScope; readonly surface?: ActionSurface }) => void) | null = null;
  changeModelColorsController: ChangeModelColorsController | null = null;

  public createChangeModelColorsHost(callbacks?: {
    readonly onApplied?: (message: string, canUndo: boolean) => void;
    readonly openVirtualFilamentLibrary?: () => void;
  }): ChangeModelColorsHost {
    return {
      getProjectState: () => {
        const snap = this.canonicalProject.getProjectSnapshot();
        return { revision: snap.revision, hash: snap.hash, state: snap.state };
      },
      captureSessionGuard: () => this.canonicalProject.captureSessionGuard(),
      getSelectedObjectIds: () => this.canonicalProject.getSelectedObjectIds(),
      getActivePlateId: () => this.activePlateId,
      getModelColorUsage: (scope) => this.getModelColorUsage(scope),
      remapModelColors: (scope, mappings, newMixedFilaments, options) =>
        this.remapModelColors(scope, mappings, newMixedFilaments, options),
      setColorRemapPreview: (revision, scopeObjectIds, colorBySource) =>
        this.setColorRemapPreview(revision, scopeObjectIds, colorBySource),
      clearColorRemapPreview: () => this.clearColorRemapPreview(),
      undo: async () => {
        await this.undo();
      },
      refreshAfterUnknownOutcome: () => {
        this.refreshPaintOverlays();
        this.recomputePreflight();
      },
      ...(callbacks?.onApplied ? { onApplied: callbacks.onApplied } : {}),
      ...(callbacks?.openVirtualFilamentLibrary
        ? { openVirtualFilamentLibrary: callbacks.openVirtualFilamentLibrary }
        : {}),
    };
  }

  public openXrChangeModelColors(): void {
    this.xrShell?.openChangeModelColors();
  }

  public refreshXrInspector(): void {
    this.xrShell?.refreshState();
  }
  /** Injected by main.ts: opens a .zip-filtered picker (Import Zip Archive). */
  onRequestLoadZip: (() => void) | null = null;
  /** Injected by main.ts: opens a .3mf picker for Open Project. */
  onRequestLoadProject: (() => void) | null = null;
  /** Injected by main.ts: opens a .json picker for Import Config. */
  onRequestLoadConfig: (() => void) | null = null;
  /** Injected by main.ts: opens a file picker for importing into Auxiliaries/. */
  onRequestLoadAuxiliary: (() => void) | null = null;
  /** Injected by the live typed printer composition root. */
  onRequestPrinterConnectionTest: (() => Promise<void>) | null = null;
  /** Injected by the live typed printer composition root. */
  onRequestPrinterFilamentInspection: (() => Promise<void>) | null = null;
  /** Injected by the live typed printer composition root to query loaded filament slots directly. */
  onRequestPrinterFilamentQuery:
    ((signal?: AbortSignal) => Promise<readonly SupportInterfaceExternalSlot[] | null>) | null = null;
  /** Injected by main.ts to record sanitized diagnostics into the session support bundle. */
  onDiagnosticEvent: ((level: DiagnosticLevel, scope: string, message: string, data?: unknown) => void) | null = null;
  /** Injected by the live typed printer composition root; owns confirmation. */
  onRequestPrintSubmission: ((intent: PrintJobIntent) => Promise<void>) | null = null;
  /** Injected by the live typed printer composition root; owns confirmation. */
  onRequestPrintJobCommand:
    ((command: PrintJobCommand, options?: { readonly confirmation?: PrintJobConfirmation }) => Promise<void>) | null =
    null;
  /** Injected by the live typed printer composition root; owns confirmation. */
  onRequestPrinterStorage: ((operation: PrinterStorageOperation) => Promise<void>) | null = null;
  /** Injected by the live typed printer composition root; owns confirmation. */
  onRequestPrinterConsole: ((operation: PrinterConsoleOperation) => Promise<void>) | null = null;
  /** Injected by the live typed printer composition root. */
  onRequestPrintHistory: ((start: number) => Promise<void>) | null = null;
  /** Injected by the live typed printer composition root. */
  onRequestPrinterCamera: ((uid?: string) => Promise<void>) | null = null;
  /** Injected by the shell that owns the calibration ledger (P8.5). */
  onRequestCalibrationHistory: ((operation: CalibrationHistoryOperation) => Promise<void>) | null = null;
  /** Injected by the shell that owns preset persistence (P6.4). */
  onRequestPresetLibrary: ((operation: PresetLibraryOperation) => Promise<void>) | null = null;
  /** Injected by the shell that owns the compact printer status surface (P9.7). */
  onTogglePrinterStatusBar: (() => void) | null = null;
  /** Live status for the spatial card; the shell owns the connection (P9.7). */
  onReadPrinterStatus: (() => { summary: PrinterStatusSummary; actions: readonly GuardedPrinterAction[] }) | null =
    null;
  /** Run one guarded lifecycle command that completed its hold in XR (P9.7). */
  onCapturePrinterCommandIntent: ((command: PrintJobCommand) => PrintJobCommandIntent | undefined) | null = null;
  onRunPrinterStatusCommand: ((intent: PrintJobCommandIntent) => Promise<void>) | null = null;
  /** Re-open a session the spatial card reports as lost (P9.7). */
  onReconnectPrinter: (() => Promise<void>) | null = null;
  /** Toggle chamber LED on the active printer (Wave 1 P9.4). */
  onTogglePrinterLight: (() => Promise<void>) | null = null;
  /** Prompt/arm pause-after-layer on the active printer (Wave 1 P9.4). */
  onPromptPauseAfterLayer: (() => Promise<void>) | null = null;
  /** Toggle Follow Print alerts for the active printer (Wave 3). */
  onTogglePrinterFollow: (() => Promise<void>) | null = null;
  /** Open Live 3D Print Twin for the active print job (Wave 4). */
  onOpenLiveTwin: (() => Promise<void>) | null = null;
  /** Export animated offscreen growth video of the current preview (Wave 5). */
  onExportGrowthVideo: (() => Promise<void>) | null = null;
  /** Toggle isolated offline simulated Snapmaker U1 session (Wave 5). */
  onToggleDemoPrinter: (() => Promise<void>) | null = null;
  /** Returns whether isolated offline Demo U1 mode is currently active. */
  onReadDemoMode: (() => boolean) | null = null;
  /** Read-only structured printer status snapshot for WebMCP `get_printer_status`. */
  onReadPrinterStatusForMcp: (() => Record<string, unknown>) | null = null;
  /** Read-only Live 3D Print Twin status snapshot for WebMCP `get_live_twin_status`. */
  onReadLiveTwinStatusForMcp: (() => Record<string, unknown>) | null = null;
  private liveTwinFrameHook: (() => void) | null = null;

  public async testPrinterConnection(): Promise<void> {
    if (!this.onRequestPrinterConnectionTest) {
      this.setStatus(
        t(
          'workspace.orcaWorkspace.printerConnectionIsUnavailableIn',
          'Printer connection is unavailable in this shell.',
        ),
      );
      return;
    }
    await this.onRequestPrinterConnectionTest();
  }

  public async inspectPrinterFilaments(): Promise<void> {
    if (!this.onRequestPrinterFilamentInspection) {
      this.setStatus(
        t(
          'workspace.orcaWorkspace.printerFilamentInspectionIsUnavailable',
          'Printer filament inspection is unavailable in this shell.',
        ),
      );
      return;
    }
    await this.onRequestPrinterFilamentInspection();
  }

  /**
   * Hand the guarded artifact for the active plate to the shell's print
   * submission flow. Only a revalidated artifact is offered, so a project edited
   * after slicing can never be sent as if it were current.
   */
  public async sendToPrinter(): Promise<void> {
    if (!this.onRequestPrintSubmission) {
      this.setStatus(
        t('workspace.orcaWorkspace.sendingToAPrinterIs', 'Sending to a printer is unavailable in this shell.'),
      );
      return;
    }
    const gcode = this.getLastGcode();
    if (!gcode) {
      this.setStatus(
        t(
          'workspace.orcaWorkspace.sliceTheActivePlateBefore',
          'Slice the active plate before sending it to the printer.',
        ),
      );
      return;
    }
    const summary = this.canonicalProject.getSummary();
    const plate = summary.plates.find((candidate) => candidate.id === summary.activePlateId);
    const plateName = plate?.name ?? 'Plate';
    const published = this.publishedGcode;
    if (!published || published.plateId !== summary.activePlateId) {
      this.setStatus(
        t(
          'workspace.orcaWorkspace.sliceTheActivePlateBefore',
          'Slice the active plate before sending it to the printer.',
        ),
      );
      return;
    }
    await this.onRequestPrintSubmission({
      filename: `${summary.projectName}_${plateName}.gcode`,
      gcode,
      plateName,
      usage: summarizeGcodeToolUsage(gcode),
      artifact: Object.freeze({ ...published.guard, outputHash: published.outputHash, plateId: published.plateId }),
      ...(published.shortPrimeTowerVerification
        ? { shortPrimeTowerVerification: published.shortPrimeTowerVerification }
        : {}),
      isCurrent: () =>
        this.publishedGcode === published && this.activePlateId === published.plateId && this.getLastGcode() === gcode,
    });
  }

  /**
   * Ask the shell to run one printer lifecycle command. The workspace holds no
   * printer state of its own: the shell owns the connection, the live snapshot
   * the operator is looking at, and any confirmation the command needs.
   */
  public async controlPrintJob(
    command: PrintJobCommand,
    options?: { readonly confirmation?: PrintJobConfirmation },
  ): Promise<void> {
    if (!this.onRequestPrintJobCommand) {
      this.setStatus(
        t('workspace.orcaWorkspace.printerControlsAreUnavailableIn', 'Printer controls are unavailable in this shell.'),
      );
      return;
    }
    await this.onRequestPrintJobCommand(command, options);
  }

  /**
   * Ask the shell to act on a file that is already on the printer (P9.5).
   *
   * The workspace does not browse the machine itself for the same reason it
   * does not hold a socket: the file list belongs to the connection, and a
   * cached copy would let a delete act on something the printer no longer has.
   */
  public async operatePrinterStorage(operation: PrinterStorageOperation): Promise<void> {
    if (!this.onRequestPrinterStorage) {
      this.setStatus(
        t('workspace.orcaWorkspace.printerStorageIsUnavailableIn', 'Printer storage is unavailable in this shell.'),
      );
      return;
    }
    await this.onRequestPrinterStorage(operation);
  }

  /**
   * Ask the shell to run one console command or macro (P9.6).
   *
   * The workspace deliberately does not classify the command itself: what a
   * command does depends on what the machine is doing right now, and only the
   * connection knows that.
   */
  public async operatePrinterConsole(operation: PrinterConsoleOperation): Promise<void> {
    if (!this.onRequestPrinterConsole) {
      this.setStatus(
        t(
          'workspace.orcaWorkspace.thePrinterConsoleIsUnavailable',
          'The printer console is unavailable in this shell.',
        ),
      );
      return;
    }
    await this.onRequestPrinterConsole(operation);
  }

  /** Ask the shell for one page of the printer's own job history (P9.6). */
  public async loadPrintHistory(start = 0): Promise<void> {
    if (!this.onRequestPrintHistory) {
      this.setStatus(
        t('workspace.orcaWorkspace.printHistoryIsUnavailableIn', 'Print history is unavailable in this shell.'),
      );
      return;
    }
    await this.onRequestPrintHistory(start);
  }

  /** Discover the printer's cameras, optionally selecting one (P9.6). */
  public async viewPrinterCamera(uid?: string): Promise<void> {
    if (!this.onRequestPrinterCamera) {
      this.setStatus(
        t('workspace.orcaWorkspace.printerCamerasAreUnavailableIn', 'Printer cameras are unavailable in this shell.'),
      );
      return;
    }
    await this.onRequestPrinterCamera(uid);
  }

  /**
   * Ask the shell to change which printers are installed, or which presets the
   * operator has authored (P6.4).
   *
   * The workspace consumes the composed catalog but never owns it: the library
   * has to outlive a reload, which means storage, and storage belongs to the
   * shell for the same reason the printer socket does.
   */
  /**
   * Show or hide the glanceable printer status (P9.7). The surface follows the
   * live job on its own; this only overrides whether it is on screen, so an
   * operator can pin it while preparing or dismiss it while it is idle.
   */
  public togglePrinterStatusBar(): void {
    if (!this.onTogglePrinterStatusBar) {
      this.setStatus(
        t(
          'workspace.orcaWorkspace.thePrinterStatusSurfaceIs',
          'The printer status surface is unavailable in this shell.',
        ),
      );
      return;
    }
    this.onTogglePrinterStatusBar();
  }

  public async togglePrinterLight(): Promise<void> {
    if (!this.onTogglePrinterLight) {
      this.setStatus(
        t('workspace.orcaWorkspace.printerLightUnavailable', 'Chamber light control is unavailable in this shell.'),
      );
      return;
    }
    await this.onTogglePrinterLight();
  }

  public async promptPauseAfterLayer(): Promise<void> {
    if (!this.onPromptPauseAfterLayer) {
      this.setStatus(
        t(
          'workspace.orcaWorkspace.pauseAfterLayerUnavailable',
          'Pause after layer control is unavailable in this shell.',
        ),
      );
      return;
    }
    await this.onPromptPauseAfterLayer();
  }

  public async togglePrinterFollow(): Promise<void> {
    if (!this.onTogglePrinterFollow) {
      this.setStatus(
        t('workspace.orcaWorkspace.printerFollowUnavailable', 'Print alert following is unavailable in this shell.'),
      );
      return;
    }
    await this.onTogglePrinterFollow();
  }

  public async openLiveTwin(): Promise<void> {
    if (!this.onOpenLiveTwin) {
      this.setStatus(
        t('workspace.orcaWorkspace.liveTwinUnavailable', 'Live 3D Print Twin is unavailable in this shell.'),
      );
      return;
    }
    await this.onOpenLiveTwin();
  }

  public async exportGrowthVideo(): Promise<void> {
    if (!this.onExportGrowthVideo) {
      this.setStatus(
        t('workspace.orcaWorkspace.growthVideoUnavailable', 'Growth video export is unavailable in this shell.'),
      );
      return;
    }
    await this.onExportGrowthVideo();
  }

  public async toggleDemoPrinter(): Promise<void> {
    if (!this.onToggleDemoPrinter) {
      this.setStatus(t('workspace.orcaWorkspace.demoUnavailable', 'Demo U1 mode is unavailable in this shell.'));
      return;
    }
    await this.onToggleDemoPrinter();
  }

  public isDemoModeActive(): boolean {
    return this.onReadDemoMode?.() ?? false;
  }

  public getWorkspaceSceneGroup(): THREE.Object3D {
    return this.workspace;
  }

  public getWorkspaceScale(): number {
    return WORKSPACE_SCALE;
  }

  public setLiveTwinFrameHook(hook: (() => void) | null): void {
    this.liveTwinFrameHook = hook;
  }

  public getPrinterStatusForMcp(): Record<string, unknown> {
    if (!this.onReadPrinterStatusForMcp) {
      return {
        connected: false,
        state: 'disconnected',
      };
    }
    return this.onReadPrinterStatusForMcp();
  }

  public getLiveTwinStatusForMcp(): Record<string, unknown> {
    if (!this.onReadLiveTwinStatusForMcp) {
      return {
        active: false,
        mode: 'off',
        live_layer: 1,
        target_layer: 1,
        active_physical_head: null,
        tracker_state: 'printing',
        excluded_objects: [],
      };
    }
    return this.onReadLiveTwinStatusForMcp();
  }

  /**
   * Ask the shell to change the calibration ledger (P8.5).
   *
   * The workspace does not hold the ledger for the same reason it does not hold
   * the preset library: a record has to outlive the project it was measured in,
   * which means storage, and storage belongs to the shell.
   */
  public async operateCalibrationHistory(operation: CalibrationHistoryOperation): Promise<void> {
    if (!this.onRequestCalibrationHistory) {
      this.setStatus(
        t(
          'workspace.orcaWorkspace.calibrationHistoryIsUnavailableIn',
          'Calibration history is unavailable in this shell.',
        ),
      );
      return;
    }
    await this.onRequestCalibrationHistory(operation);
  }

  public async operatePresetLibrary(operation: PresetLibraryOperation): Promise<void> {
    if (!this.onRequestPresetLibrary) {
      this.setStatus(
        t('workspace.orcaWorkspace.printerAndPresetSetupIs', 'Printer and preset setup is unavailable in this shell.'),
      );
      return;
    }
    await this.onRequestPresetLibrary(operation);
  }

  // --- Import / Export Config (Orca File → Import / Export Config) -----
  /** Serialise the active profile's config to a JSON bundle string (or null). */
  public buildConfigJson(): string | null {
    // The picker's names are the profile's own (`getProfileOptions`).
    return this.profile ? exportProfileConfigJson(this.profile) : null;
  }

  /** Download the active config as JSON (File → Export Config). */
  public exportActiveConfig() {
    const json = this.buildConfigJson();
    if (!json) {
      this.setStatus(t('workspace.orcaWorkspace.noActiveProfileToExport', 'No active profile to export.'));
      return;
    }
    if (this.onDownloadFile) this.onDownloadFile(CONFIG_EXPORT_FILENAME, json, 'application/json');
    this.setStatus(t('workspace.orcaWorkspace.exportedConfig', 'Exported config.'));
  }

  /** Apply an imported config bundle over the current profile (File → Import Config). */
  public importConfig(text: string): boolean {
    const b = parseConfigJson(text);
    if (!b) {
      this.setStatus(t('workspace.orcaWorkspace.notAValidConfigFile', 'Not a valid config file.'));
      return false;
    }
    // Merge over the current config so a partial bundle still yields a working
    // profile (a full OrcaXR export replaces it outright).
    const merged = { ...(this.profile?.config ?? {}), ...b.config };
    this.setProfile({
      id: 'imported',
      displayName: `${b.machineName} (imported)`,
      machineName: b.machineName,
      processName: b.processName,
      filamentName: b.filamentName,
      config: merged,
    });
    this.setStatus(`Imported config — ${Object.keys(b.config).length} keys.`);
    return true;
  }
  /** Injected by main.ts: renders a simple informational modal (Help menu). */
  onShowModal: ((spec: { title: string; bodyHtml: string }) => void) | null = null;
  /** Injected by main.ts: opens the interactive printer/filament setup wizard. */
  onShowSetupWizard: (() => void) | null = null;

  /** Show a titled informational modal, or fall back to the status line in XR. */
  /** Injected by the shell; owns a live, searchable help surface. */
  public onShowHelpSearch: (() => void) | null = null;

  /** Injected by main.ts: opens the language picker (P10.4). */
  public onShowLanguagePicker: (() => void) | null = null;

  public showLanguagePicker(): void {
    if (this.onShowLanguagePicker) this.onShowLanguagePicker();
    else
      this.setStatus(
        t(
          'workspace.orcaWorkspace.languageSelectionIsUnavailableIn',
          'Language selection is unavailable in this shell.',
        ),
      );
  }

  public showHelpSearch(): void {
    if (this.onShowHelpSearch) this.onShowHelpSearch();
    else
      this.setStatus(
        t('workspace.orcaWorkspace.helpSearchIsUnavailableIn', 'Help search is unavailable in this shell.'),
      );
  }

  public showModal(title: string, bodyHtml: string) {
    if (this.onShowModal) this.onShowModal({ title, bodyHtml });
    else this.setStatus(title);
  }

  /**
   * Import one model source (STL, OBJ, AMF, or a ZIP of those) through the
   * canonical transactional route: signature-first decode, immutable preview,
   * explicit confirmation for anything repaired or dropped, then one undoable
   * command. A cancelled, malformed, or unsupported source leaves the project
   * untouched. Returns how many objects were added, or 0 when cancelled.
   */
  async importModelFile(name: string, bytes: ArrayBuffer | Uint8Array): Promise<number> {
    const source = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (source.byteLength === 0) throw new Error(`${name} is empty.`);
    if (this.projectImportInProgress) throw new Error('Another import preview is already open.');
    this.projectImportInProgress = true;
    try {
      const before = new Set(this.projectedModels().map((entry) => entry.instanceId));
      const prepared = await this.canonicalProject.prepareModelImport(
        source,
        { filename: name },
        { placement: { bedAreaMm: this.placementBed().areaMm, dropToBed: true } },
      );
      const preview = prepared.preview;
      let committed = false;
      try {
        if (preview.blocked) {
          const errors = preview.diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
          throw new Error(
            `${name} cannot be imported: ${errors[0]?.message ?? 'the preview reported an unresolved problem'}`,
          );
        }
        if (preview.requiredAcknowledgementIds.length > 0) {
          // Repairs, conflicts, and dropped fields always need a human decision.
          const confirm = this.onProjectImportPreview;
          if (!confirm) throw new Error('This import changes or drops source data and needs a confirmation surface.');
          const decision = await confirm(preview);
          if (!decision) {
            this.setStatus(t('workspace.orcaWorkspace.importCancelled', 'Import cancelled.'));
            return 0;
          }
          await this.canonicalProject.confirmImport(prepared, decision);
        } else {
          await this.canonicalProject.confirmImport(prepared, { confirmed: true, acknowledgedNoticeIds: [] });
        }
        committed = true;
      } finally {
        if (!committed) prepared.cancel('model import did not commit');
      }

      const added = this.projectedModels().filter((entry) => !before.has(entry.instanceId));
      added.forEach((entry, index) => {
        if (this.wireframeOn) this.applyWireframe(entry, true);
        if (this.labelsOn) this.applyLabel(entry, this.models.length - added.length + index, true);
        if (this.overhangOn) this.applyOverhang(entry, true);
      });
      this.refreshSelectionOutlines();
      const last = added[added.length - 1];
      if (last) this.selectModel(last);
      this.recomputePreflight();
      this.warmSlicerAfterFirstModel();
      const objects = new Set(added.map((entry) => entry.objectId)).size;
      this.setStatus(
        `Imported ${name} — ${objects} object${objects === 1 ? '' : 's'}.` + this.describeImportRepairs(preview),
      );
      return objects;
    } finally {
      this.projectImportInProgress = false;
    }
  }

  /**
   * Import only the geometry of a 3MF into the open project. Plates, project
   * settings, the source filament library, and custom G-code are reported as
   * dropped in the same transactional preview the model importer uses.
   */
  public async importProjectGeometry(name: string, bytes: ArrayBuffer | Uint8Array): Promise<number> {
    const source = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (source.byteLength === 0) throw new Error(`${name} is empty.`);
    if (this.projectImportInProgress) throw new Error('Another import preview is already open.');
    this.projectImportInProgress = true;
    try {
      const before = new Set(this.projectedModels().map((entry) => entry.instanceId));
      const prepared = await this.canonicalProject.prepareGeometryImport(
        source,
        { filename: name },
        { bedAreaMm: this.placementBed().areaMm },
      );
      const preview = prepared.preview;
      let committed = false;
      try {
        if (preview.blocked) {
          const errors = preview.diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
          throw new Error(
            `${name} cannot be imported: ${errors[0]?.message ?? 'the preview reported an unresolved problem'}`,
          );
        }
        const confirm = this.onProjectImportPreview;
        if (!confirm) throw new Error('Geometry import needs an explicit confirmation surface.');
        const decision = await confirm(preview);
        if (!decision) {
          this.setStatus(t('workspace.orcaWorkspace.importCancelled2', 'Import cancelled.'));
          return 0;
        }
        await this.canonicalProject.confirmImport(prepared, decision);
        committed = true;
      } finally {
        if (!committed) prepared.cancel('geometry import did not commit');
      }

      const added = this.projectedModels().filter((entry) => !before.has(entry.instanceId));
      const last = added[added.length - 1];
      if (last) this.selectModel(last);
      this.recomputePreflight();
      this.warmSlicerAfterFirstModel();
      const objects = new Set(added.map((entry) => entry.objectId)).size;
      this.setStatus(`Imported geometry from ${name} — ${objects} object${objects === 1 ? '' : 's'}.`);
      return objects;
    } finally {
      this.projectImportInProgress = false;
    }
  }

  /**
   * One intake for every supported file, routed by content signature: a 3MF
   * opens as a project (or merges as geometry when asked), mesh containers
   * merge as models, and G-code opens read-only in the viewer.
   */
  public async openFile(
    name: string,
    bytes: ArrayBuffer | Uint8Array,
    options: { threeMfMode?: 'project' | 'geometry' } = {},
  ): Promise<'project' | 'geometry' | 'model' | 'gcode' | 'cancelled'> {
    const source = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let detection;
    try {
      detection = detectModelFormat(source, name);
    } catch (error) {
      // G-code and unknown containers still get a precise message below.
      if (/\.(gcode|gco|g)$/i.test(name)) {
        return (await this.openGcodeForPreview(new TextDecoder('utf-8', { fatal: false }).decode(source), name))
          ? 'gcode'
          : 'cancelled';
      }
      throw error;
    }
    if (detection.format === 'gcode') {
      return (await this.openGcodeForPreview(new TextDecoder('utf-8', { fatal: false }).decode(source), name))
        ? 'gcode'
        : 'cancelled';
    }
    if (detection.format === 'project-3mf') {
      if (options.threeMfMode === 'geometry') {
        return (await this.importProjectGeometry(name, source)) > 0 ? 'geometry' : 'cancelled';
      }
      const owned = new ArrayBuffer(source.byteLength);
      new Uint8Array(owned).set(source);
      return (await this.openProject(owned, name)) ? 'project' : 'cancelled';
    }
    return (await this.importModelFile(name, source)) > 0 ? 'model' : 'cancelled';
  }

  /**
   * Compatibility entry point for callers that import one model buffer.
   * Returns true when at least one object was added.
   */
  async loadModelFromBuffer(name: string, buf: ArrayBuffer): Promise<boolean> {
    return (await this.importModelFile(name, buf)) > 0;
  }

  /**
   * Import every supported model inside a .zip archive (Orca File → Import Zip
   * Archive) as one atomic transaction. Returns how many objects were added.
   */
  async importZipArchive(buf: ArrayBuffer, name = 'archive.zip'): Promise<number> {
    return this.importModelFile(name, buf);
  }

  /**
   * Non-interactive transactional import entry point for MCP `model_import`
   * automation (routed exclusively through `ActionRegistry` `model_import_external`).
   */
  async importExternalModelForAutomation(request: ExternalModelImportInvocation): Promise<ExternalModelImportOutcome> {
    const source = request.bytes;
    const name = request.filename;
    if (source.byteLength === 0) throw new Error(`${name} is empty.`);
    if (this.projectImportInProgress) throw new Error('Another import preview is already open.');
    const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
    const bed = this.placementBed();
    const bedWidthMm = Math.max(0, bed.areaMm.xMax - bed.areaMm.xMin);
    const bedDepthMm = Math.max(0, bed.areaMm.yMax - bed.areaMm.yMin);
    const bedHeightMm = bed.volumeMm ? bed.volumeMm.maxMm[2] : undefined;

    this.projectImportInProgress = true;
    try {
      const beforeInstances = new Set(this.projectedModels().map((entry) => entry.instanceId));
      const is3mf = ext === '3mf';
      const prepared = is3mf
        ? await this.canonicalProject.prepareGeometryImport(source, { filename: name }, { bedAreaMm: bed.areaMm })
        : await this.canonicalProject.prepareModelImport(
            source,
            { filename: name },
            { placement: { bedAreaMm: bed.areaMm, dropToBed: true } },
          );
      const preview = prepared.preview;
      let committed = false;
      try {
        if (preview.blocked) {
          const errors = preview.diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
          throw new Error(
            `${name} cannot be imported: ${errors[0]?.message ?? 'the preview reported an unresolved problem'}`,
          );
        }
        await this.canonicalProject.confirmImport(prepared, {
          confirmed: true,
          acknowledgedNoticeIds: [...preview.requiredAcknowledgementIds],
        });
        committed = true;
      } finally {
        if (!committed) prepared.cancel('automation model import did not commit');
      }

      const added = this.projectedModels().filter((entry) => !beforeInstances.has(entry.instanceId));
      added.forEach((entry, index) => {
        if (this.wireframeOn) this.applyWireframe(entry, true);
        if (this.labelsOn) this.applyLabel(entry, this.models.length - added.length + index, true);
        if (this.overhangOn) this.applyOverhang(entry, true);
      });
      this.refreshSelectionOutlines();
      const last = added[added.length - 1];
      if (last) this.selectModel(last);
      this.recomputePreflight();
      this.warmSlicerAfterFirstModel();

      const objectIds = [...new Set(added.map((entry) => entry.objectId))];
      let maxDim: number | undefined;
      let minDim: number | undefined;
      for (const entry of added) {
        const box = new THREE.Box3().setFromObject(entry.display);
        if (!box.isEmpty()) {
          // Scene is Y-up metres; convert extents to Z-up mm
          const dx = (box.max.x - box.min.x) * 1000;
          const dy = (box.max.z - box.min.z) * 1000;
          const dz = (box.max.y - box.min.y) * 1000;
          const localMax = Math.max(dx, dy, dz);
          const localMin = Math.min(dx, dy, dz);
          maxDim = maxDim === undefined ? localMax : Math.max(maxDim, localMax);
          minDim = minDim === undefined ? localMin : Math.min(minDim, localMin);
        }
      }

      const classification: ExternalModelImportOutcome['classification'] =
        ext === 'step' || ext === 'stp' ? 'imported_brep_baked' : 'static_mesh';
      const notices = preview.diagnostics.map((d) => d.message);
      return {
        objectIds,
        classification,
        editableParams: false,
        maxDimensionMm: maxDim,
        minDimensionMm: minDim,
        bedWidthMm,
        bedDepthMm,
        bedHeightMm,
        notices,
        printability: {
          fits_build_volume:
            maxDim === undefined || maxDim <= Math.max(bedWidthMm, bedDepthMm, bedHeightMm ?? 0) + 0.05,
          bed_width_mm: bedWidthMm,
          bed_depth_mm: bedDepthMm,
          bed_height_mm: bedHeightMm ?? null,
        },
      };
    } catch (error) {
      if (error instanceof UnsupportedModelFormatError && error.reasonCode === 'requires-native-kernel') {
        const stepErr = new Error(error.message);
        (stepErr as Error & { code?: string }).code = 'step_converter_unavailable';
        throw stepErr;
      }
      throw error;
    } finally {
      this.projectImportInProgress = false;
    }
  }

  /**
   * Load a model source by URL (tests + built-in samples). The bytes take the
   * same signature-first transactional route as a picked file, so a served
   * file never gets a second, more permissive decoder.
   */
  async loadModelFromUrl(url: string): Promise<void> {
    const t0 = performance.now();
    console.log('[orcaxr-load] fetching', url);
    const name = url.split('/').pop() ?? url;

    if (url.toLowerCase().endsWith('.3mf')) {
      throw new Error('3MF URLs must use the canonical project-open preview flow.');
    }
    this.setStatus(`Downloading ${name}...`);
    this.setProgress(10);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Could not download ${name}: HTTP ${response.status}`);
    const bytes = await response.arrayBuffer();
    this.setStatus(`Building scene...`);
    this.setProgress(90);
    await this.importModelFile(name, bytes);
    this.setProgress(undefined);
    console.log('[orcaxr-load] scene setup done at', Math.round(performance.now() - t0), 'ms');
  }

  /** Replace the current model with [raw] (STL geometry: mm, Z-up). */
  async loadModelFromGeometry(raw: THREE.BufferGeometry, name: string, options: GeometryLoadOptions = {}) {
    this.library.push({ name, geometry: raw });
    this.libraryIndex = this.library.length - 1;
    await this.addModelFromGeometry(raw, 0x4fc3f7, options, name);
    if (!options.deferPostAdd) this.setStatus(`Loaded ${name}.`);
  }

  /**
   * Drop a stock primitive on the bed (printer-frame Z-up).
   *
   * The shapes live in `project/objects/primitives.ts` so their dimensions can
   * be measured without a browser; this only places what that module built.
   */
  public async addPrimitive(kind: PrimitiveKind): Promise<void> {
    await this.loadModelFromGeometry(primitiveGeometry(kind), primitiveFileName(kind));
    this.setStatus(`Added ${kind}.`);
  }

  private couponCadClient: {
    evalDraft(draftId: string, recipeJson: string): Promise<unknown>;
    extractDraftBodies(draftId: string): Promise<{
      readonly bodies: readonly { readonly positions: Float32Array; readonly indices: Uint32Array }[];
    }>;
    dispose(): void;
  } | null = null;

  /**
   * Evaluate and add a parametric Wave Overhangs calibration coupon (`screening`
   * default or `cantilever`) through the lazy `core-cad` worker (`CadWorkerClient`).
   */
  public async addWaveCalibrationCoupon(preset: 'screening' | 'cantilever' = 'screening'): Promise<void> {
    const [{ WAVE_COUPON_RECIPES }, cadMod, modelingMod] = await Promise.all([
      import('../cad/generated/waveCoupons'),
      import('../cad/CadWorkerClient'),
      import('../mcp/ModelingTools'),
    ]);
    const queryGuard =
      typeof window !== 'undefined'
        ? modelingMod.isParametricDisabledByQuery(window.location.search)
        : { disabled: false };
    if (queryGuard.disabled) {
      this.setStatus(
        queryGuard.reason ?? t('workspace.waveCoupon.parametricDisabled', 'Parametric CAD authoring is disabled.'),
      );
      return;
    }
    const recipeJson = WAVE_COUPON_RECIPES[preset] ?? WAVE_COUPON_RECIPES.screening;
    const client = (this.couponCadClient ??= new cadMod.CadWorkerClient());
    const draftId = `wave-coupon-${preset}-${Date.now()}`;
    await client.evalDraft(draftId, recipeJson);
    const { bodies } = await client.extractDraftBodies(draftId);
    const body = bodies[0];
    if (!body || body.positions.length === 0 || body.indices.length === 0) {
      this.setStatus(
        t('workspace.waveCoupon.generateFailed', 'Failed to generate wave overhang test coupon geometry.'),
      );
      return;
    }
    const indexed = new THREE.BufferGeometry();
    indexed.setAttribute('position', new THREE.BufferAttribute(body.positions, 3));
    indexed.setIndex(new THREE.BufferAttribute(body.indices, 1));
    indexed.computeVertexNormals();
    const geometry = indexed.toNonIndexed();
    indexed.dispose();
    const displayName =
      preset === 'cantilever'
        ? 'Wave Overhangs Cantilever Coupon (2 Notches)'
        : 'Wave Overhangs Screening Coupon (1 Notch)';
    await this.loadModelFromGeometry(geometry, displayName);
    this.setStatus(t('workspace.waveCoupon.added', 'Added {name}.', { name: displayName }));
  }

  /** Drop a calibration test model (temperature/overhang tower or XYZ cube). */
  public async addCalibration(
    kind:
      | 'tower'
      | 'cube'
      | 'flow_pass1'
      | 'flow_pass2'
      | 'flow_yolo'
      | 'flow_yolo_perfectionist'
      | 'pressure_advance'
      | 'retraction'
      | 'max_flow'
      | 'vfa'
      | 'tolerance'
      | 'input_shaping_frequency'
      | 'input_shaping_damping'
      | 'junction_deviation',
  ) {
    const gen = new CalibrationRampGenerator();
    let geo: THREE.BufferGeometry;
    let filename = `calib_${kind}.stl`;
    switch (kind) {
      case 'tower':
        geo = gen.generateTemperatureTower();
        filename = 'temp_tower.stl';
        break;
      case 'cube':
        geo = gen.generateCalibrationCube();
        filename = 'calibration_cube.stl';
        break;
      case 'flow_pass1':
        geo = gen.generateFlowPass1();
        break;
      case 'flow_pass2':
        geo = gen.generateFlowPass2();
        break;
      case 'flow_yolo':
        geo = gen.generateFlowYolo();
        break;
      case 'flow_yolo_perfectionist':
        geo = gen.generateFlowYoloPerfectionist();
        break;
      case 'pressure_advance':
        geo = gen.generatePressureAdvance();
        break;
      case 'retraction':
        geo = gen.generateRetraction();
        break;
      case 'max_flow':
        geo = gen.generateMaxFlow();
        break;
      case 'vfa':
        geo = gen.generateVfa();
        break;
      case 'tolerance':
        geo = gen.generateTolerance();
        break;
      case 'input_shaping_frequency':
        geo = gen.generateInputShapingFrequency();
        break;
      case 'input_shaping_damping':
        geo = gen.generateInputShapingDamping();
        break;
      case 'junction_deviation':
        geo = gen.generateJunctionDeviation();
        break;
    }
    // The operator's project is put aside rather than added to (P8.3). A
    // calibration is a separate errand: it prints a test object, gets measured,
    // and is thrown away, and doing that in the middle of someone's plate
    // leaves them to notice and undo it. Opening a session is idempotent, so
    // adding a second calibration replaces the first rather than nesting.
    const opened = this.canonicalProject.beginCalibrationSession();
    await this.loadModelFromGeometry(geo.toNonIndexed(), filename);
    this.setStatus(
      opened
        ? `Added calibration ${kind}. Your project is held aside — finish or discard the calibration to get it back.`
        : `Added calibration ${kind}.`,
    );
    this.onCalibrationSessionChanged?.();
  }

  /**
   * The printer, nozzle, filament, and process facts a calibration is compiled
   * against, read from the live project (P8.3).
   *
   * Every field comes from the canonical config rather than a default, because
   * the compiler uses these to decide what will fit on the bed and what
   * temperatures are safe — a plausible-looking stand-in would produce a
   * preview of a machine the operator does not have. Where the config genuinely
   * does not carry a value, the fallback is the conservative one: a smaller
   * bed, a narrower temperature window, a slower machine. A calibration refused
   * for not fitting is a nuisance; one accepted because the bed was assumed
   * larger than it is crashes a toolhead.
   */
  public calibrationPrerequisites(): CalibrationJobPrerequisites {
    const config = this.canonicalProject.getSlicingConfiguration().config as Record<string, unknown>;
    const num = (key: string, fallback: number): number => {
      const raw = config[key];
      const value = Array.isArray(raw) ? raw[0] : raw;
      const parsed = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
      return Number.isFinite(parsed) ? parsed : fallback;
    };
    const text = (key: string, fallback: string): string => {
      const raw = config[key];
      const value = Array.isArray(raw) ? raw[0] : raw;
      return typeof value === 'string' && value.length > 0 ? value : fallback;
    };
    const nozzleDiameterMm = num('nozzle_diameter', 0.4);
    const layerHeightMm = num('layer_height', 0.2);
    return {
      printer: {
        id: `printer:${text('printer_model', 'unknown')}`,
        manufacturer: text('printer_vendor', 'Unknown'),
        model: text('printer_model', 'Unknown'),
        bedWidthMm: this.bedMm.x,
        bedDepthMm: this.bedMm.y,
        buildHeightMm: num('printable_height', 100),
        maxPrintSpeedMmPerS: num('machine_max_speed_x', 200),
        maxAccelerationMmPerS2: num('machine_max_acceleration_x', 1000),
      },
      nozzle: {
        diameterMm: nozzleDiameterMm,
        minTemperatureC: num('nozzle_temperature_range_low', 170),
        maxTemperatureC: num('nozzle_temperature_range_high', 300),
        // Upstream's own guidance, and the reason this is derived rather than
        // read: no config key states a maximum layer height.
        maxLayerHeightMm: nozzleDiameterMm * 0.8,
      },
      filament: {
        id: `filament:${text('filament_settings_id', 'unknown')}`,
        name: text('filament_settings_id', 'Unknown filament'),
        material: text('filament_type', 'PLA'),
        minTemperatureC: num('nozzle_temperature_range_low', 190),
        maxTemperatureC: num('nozzle_temperature_range_high', 240),
        flowRatio: num('filament_flow_ratio', 1),
        maxVolumetricSpeedMm3PerS: num('filament_max_volumetric_speed', 12),
        retractionLengthMm: num('retraction_length', 0.8),
      },
      process: {
        id: `process:${text('print_settings_id', 'unknown')}`,
        layerHeightMm,
        firstLayerHeightMm: num('initial_layer_print_height', layerHeightMm),
        lineWidthMm: num('line_width', nozzleDiameterMm * 1.125),
        outerWallSpeedMmPerS: num('outer_wall_speed', 60),
        defaultAccelerationMmPerS2: num('default_acceleration', 1000),
        xyHoleCompensationMm: num('xy_hole_compensation', 0),
        xyContourCompensationMm: num('xy_contour_compensation', 0),
      },
      firmware: {
        flavor: 'klipper',
        nozzleTemperature: true,
        pressureAdvance: true,
        inputShaping: true,
        junctionDeviation: false,
        maxInputShapingFrequencyHz: 500,
      },
    };
  }

  // --- Calibration parameters (P8.3) -----------------------------------
  /**
   * The workflow being configured and the edits typed into it.
   *
   * Held here rather than in the shell so the same state is reachable from the
   * DOM panel, from an XR surface, and from an MCP tool. A panel that owns its
   * own field values is a panel only that panel can drive, which is the rule
   * this project sets against itself: every action an operator can take must be
   * an action the registry can take.
   */
  private calibrationWorkflowId = 'temperature-tower';
  private calibrationEdits: Record<string, string> = {};
  /**
   * Build a complete pressure-advance sweep program (P8.2, P8.3).
   *
   * The two sweeps are generated G-code rather than sliced projects, and a
   * generated program still has to prepare the machine. Rather than write a
   * preamble — the U1's is 5,623 characters of template — this borrows the one
   * the engine already produced for a real slice, which is why a sliced project
   * is the precondition rather than an inconvenience.
   *
   * Returns the program, or a reason it could not be built. Never returns a
   * partial program: an operator who receives a file expects to be able to
   * print it.
   */
  public buildCalibrationSweepProgram():
    { readonly gcode: string; readonly filename: string } | { readonly reason: string } {
    const donor = this.getLastGcode();
    if (!donor) {
      return {
        reason:
          'Slice any project on this printer first. The sweep borrows your machine’s own start sequence from a real slice, ' +
          'because writing one by hand would skip bed levelling and nozzle cleaning.',
      };
    }
    const workflow = this.calibrationWorkflowId;
    try {
      const preview = this.calibrationFormPreview;
      const plan = preview?.plan ?? null;
      if (!plan) return { reason: 'The calibration parameters do not compile, so there is nothing to build.' };
      const config = this.canonicalProject.getSlicingConfiguration().config as Record<string, unknown>;
      const num = (key: string, fallback: number): number => {
        const raw = config[key];
        const value = Array.isArray(raw) ? raw[0] : raw;
        const parsed = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''));
        return Number.isFinite(parsed) ? parsed : fallback;
      };
      const body = pressureAdvanceLineProgram(plan, {
        layerHeightMm: num('initial_layer_print_height', 0.2),
        lineWidthMm: num('line_width', 0.42),
        filamentDiameterMm: num('filament_diameter', 1.75),
        printFeedMmPerMin: num('initial_layer_speed', 50) * 60,
        travelFeedMmPerMin: num('travel_speed', 200) * 60,
      });
      const program = wrapInMachineEnvelope(body.body, extractMachineEnvelope(donor));
      return { gcode: program, filename: `${workflow}.gcode` };
    } catch (error) {
      return { reason: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * Place a single-gauge calibration from its upstream resource (P8.2).
   *
   * `tolerance-extension` looked like six pieces needing six settings, and it
   * is not. Its six effects carry no engine overrides at all, and the plan's
   * required envelope — 57.937 × 14.401 × 6.401 mm — is the gauge's own
   * bounding box plus a fit margin, measured at 57.936 × 14.400 × 6.400. Six
   * copies of a 57.9 mm part cannot sit at the 38.6 mm spacing the effects
   * give; they would overlap by nineteen millimetres. The effects are the
   * *reading key* for one gauge whose clearances are cut into the geometry, and
   * the sheet from `calibrationInstructions` is where they belong.
   *
   * So this places it once. The envelope check is what keeps that honest: if a
   * future plan really did want several copies, its envelope would be wider
   * than one gauge and this refuses rather than quietly printing a single part
   * where six were meant.
   */
  public async placeSingleGaugeCalibration(
    plan: CalibrationJobPlan,
    geometry: THREE.BufferGeometry,
  ): Promise<{ readonly placed: number } | { readonly reason: string }> {
    if (plan.effects.some((effect) => effect.engineOverrides.length > 0)) {
      return { reason: `${plan.definitionId} has per-piece settings, so it is not a single-gauge calibration.` };
    }
    geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    if (!box) return { reason: 'The gauge has no geometry to place.' };
    const size = [box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z];
    const envelope = plan.geometry.requiredEnvelopeMm;
    // A millimetre of slack: the plan's envelope carries a small fit margin,
    // and the comparison is about "one copy or several", not about precision.
    const matchesOneCopy = size.every((value, index) => Math.abs(value - envelope[index]) < 1);
    if (!matchesOneCopy) {
      return {
        reason:
          `${plan.definitionId} wants an envelope of ${envelope.join(' × ')} mm but the gauge is ` +
          `${size.map((value) => value.toFixed(3)).join(' × ')} mm, so this is not one copy of it.`,
      };
    }
    await this.canonicalProject.importGeometry(geometry, { name: plan.label });
    return { placed: 1 };
  }

  /**
   * Load and place the calibration geometry a workflow needs (P8.2, P8.3).
   *
   * The bytes go through `loadCalibrationResource`, so a resource that is not
   * the audited one refuses the whole placement rather than being printed. That
   * matters here more than it looks: the compiler's bed-fit numbers were
   * audited from those exact bytes, and different geometry under the same name
   * would place a calibration off the plate with nothing complaining.
   *
   * Only the single-gauge shape is handled. The flow families come through
   * `applyFlowCalibrationResource`, and the line sweeps are generated programs
   * rather than placements — asking this to cover them would mean one function
   * pretending three different mechanisms are one.
   */
  public async placeCalibrationGeometry(): Promise<{ readonly placed: number } | { readonly reason: string }> {
    const preview = this.calibrationFormPreview;
    const plan = preview?.plan ?? null;
    if (!plan) return { reason: 'The calibration parameters do not compile, so there is nothing to place.' };
    const resource = (plan.geometry.resources as readonly any[]).find((entry) => entry.role === 'model');
    if (!resource) return { reason: `${plan.definitionId} names no model resource to place.` };
    let bytes: Uint8Array;
    try {
      bytes = await loadCalibrationResource(resource);
    } catch (error) {
      return { reason: error instanceof Error ? error.message : String(error) };
    }
    const geometry = new STLLoader().parse(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    );
    const opened = this.canonicalProject.beginCalibrationSession();
    const result = await this.placeSingleGaugeCalibration(plan, geometry);
    if ('reason' in result) {
      // A refused placement must not leave the operator inside an empty
      // calibration session they did not ask for.
      if (opened) this.canonicalProject.cancelCalibrationSession();
      return result;
    }
    this.setStatus(`Placed ${plan.label}. ${opened ? 'Your project is held aside.' : ''}`.trim());
    this.onCalibrationSessionChanged?.();
    return result;
  }

  // --- Exploded assembly view (P5.3.2) ---------------------------------
  /** 1 is assembled; above that the parts move apart. View state only. */
  private explosionFactor = 1;
  public onExplosionChanged: (() => void) | null = null;

  public getExplosionFactor(): number {
    return this.explosionFactor;
  }

  /**
   * Move the rendered parts apart without moving the project (P5.3.2).
   *
   * The acceptance is explicit that explosion is a view-only projection which
   * never mutates canonical placement, so this writes to the *display* objects
   * and nothing else — the offsets are applied to the Three group each instance
   * projects into, and the canonical transform behind it is untouched. That is
   * why the factor is workspace state rather than a command: an exploded view
   * that entered undo history would be an edit pretending to be a camera.
   *
   * `projectExplosion` returns offsets that are exactly zero at factor 1, so
   * assembling again restores the projected positions rather than approximating
   * them back.
   */
  public setExplosionFactor(factor: number): boolean {
    if (!Number.isFinite(factor) || factor < 1) {
      this.setStatus(
        t(
          'workspace.orcaWorkspace.anExplosionFactorMustBe',
          'An explosion factor must be at least 1, where 1 is fully assembled.',
        ),
      );
      return false;
    }
    this.explosionFactor = factor;
    this.applyExplosion();
    this.onExplosionChanged?.();
    return true;
  }

  /**
   * Re-place every rendered instance for the current factor, from where the
   * project places it now (upstream recomputes its exploded view from the
   * current placement on every frame). The offsets used to compose from a
   * baseline captured the first time a part was exploded and never renewed,
   * so a part moved since — an alignment, a drag, an undo — jumped back to
   * where it had been on the next adjustment, and every project change
   * reassembled the view while the factor still read exploded.
   */
  private applyExplosion(): void {
    const entries = this.models.filter((entry) => entry.viewer.parent);
    const inputs: { id: string; centerMm: Vec3 }[] = [];
    for (const entry of entries) {
      const transform = this.canonicalProject.getInstanceTransform(entry.instanceId);
      if (transform) inputs.push({ id: String(entry.instanceId), centerMm: transform.translationMm });
    }
    const offsets = new Map(projectExplosion(inputs, this.explosionFactor).map((o) => [o.id, o.offsetMm]));
    for (const { id, centerMm } of inputs) {
      const entry = entries.find((candidate) => String(candidate.instanceId) === id);
      const offset = offsets.get(id);
      if (!entry || !offset) continue;
      entry.viewer.position.set(centerMm[0] + offset[0], centerMm[1] + offset[1], centerMm[2] + offset[2]);
    }
    if (this.measureAnnotation) this.refreshMeasureAnnotation();
  }

  /** How far the exploded view moves an instance's parts on screen (printer mm); zero when assembled. */
  private explosionOffsetMm(instanceId: InstanceId): Vec3 {
    if (this.explosionFactor === 1) return [0, 0, 0];
    const viewer = this.canonicalProject.surface.getInstanceGroup(instanceId);
    const transform = this.canonicalProject.getInstanceTransform(instanceId);
    if (!viewer || !transform) return [0, 0, 0];
    const [x, y, z] = transform.translationMm;
    return [viewer.position.x - x, viewer.position.y - y, viewer.position.z - z];
  }

  /**
   * Run [read] with [display]'s instance group where the project places it,
   * then put it back where the exploded view draws it; assembled, nothing moves.
   */
  private withAssembledInstance<T>(display: THREE.Object3D, read: () => T): T {
    const viewer = display.parent;
    const instanceId = viewer ? getThreeProjectEntity(viewer)?.instanceId : undefined;
    const transform = instanceId ? this.canonicalProject.getInstanceTransform(instanceId) : undefined;
    if (this.explosionFactor === 1 || !viewer || !transform) return read();
    const shown = viewer.position.clone();
    viewer.position.fromArray(transform.translationMm);
    viewer.updateMatrix();
    try {
      return read();
    } finally {
      viewer.position.copy(shown);
      viewer.updateMatrix();
      display.updateWorldMatrix(true, false);
    }
  }

  public onCalibrationParametersChanged: (() => void) | null = null;

  public getCalibrationWorkflowId(): string {
    return this.calibrationWorkflowId;
  }

  public getCalibrationEdits(): Readonly<Record<string, string>> {
    return { ...this.calibrationEdits };
  }

  /** Choose which calibration the parameter surface is configuring. */
  public setCalibrationWorkflow(id: string): boolean {
    // Not validated here on purpose. The pinned definitions are the authority
    // on which calibrations exist, and `buildCalibrationForm` already reports
    // an unknown one as `unknown-definition`. Importing the inventory to check
    // it a second time pulled the whole generated catalog into the main chunk
    // — 54 KB every visitor pays for a check that was already being made.
    if (this.calibrationWorkflowId === id) return true;
    this.calibrationWorkflowId = id;
    // Edits belong to the calibration they were typed for: two definitions can
    // share a parameter key and mean different things by it, so carrying them
    // across would apply one workflow's numbers to another's parameters.
    this.calibrationEdits = {};
    this.onCalibrationParametersChanged?.();
    return true;
  }

  /** Set one parameter, as text — parsing belongs to the form, not here. */
  public setCalibrationParameter(key: string, text: string): boolean {
    if (key.length === 0) {
      this.setStatus(t('workspace.orcaWorkspace.aCalibrationParameterNeedsA', 'A calibration parameter needs a name.'));
      return false;
    }
    this.calibrationEdits = { ...this.calibrationEdits, [key]: text };
    this.onCalibrationParametersChanged?.();
    return true;
  }

  /** Put the definition's own defaults back. */
  public resetCalibrationParameters(): boolean {
    if (Object.keys(this.calibrationEdits).length === 0) return false;
    this.calibrationEdits = {};
    this.onCalibrationParametersChanged?.();
    return true;
  }

  public onCalibrationSessionChanged: (() => void) | null = null;

  /** Whether a calibration currently owns the editor instead of the project. */
  public get calibrationSessionOpen(): boolean {
    return this.canonicalProject.calibrationSessionOpen;
  }

  /** Give the operator their project back, exactly as it was. */
  public discardCalibrationSession(): boolean {
    if (!this.canonicalProject.cancelCalibrationSession()) {
      this.setStatus(t('workspace.orcaWorkspace.thereIsNoCalibrationTo', 'There is no calibration to discard.'));
      return false;
    }
    // Same refresh the New Project path performs after a wholesale canonical
    // reset: the scene, the toolpath preview, and every surface that caches a
    // published result have to follow the state rather than the other way round.
    this.clearToolpathPreview();
    this.publishedGcode = null;
    this.onDownloadReady?.(false);
    this.onSelectionChanged?.(false);
    this.onPlatesChanged?.();
    this.setStatus(
      t(
        'workspace.orcaWorkspace.calibrationDiscardedYourProjectIs',
        'Calibration discarded; your project is back exactly as it was.',
      ),
    );
    this.onCalibrationSessionChanged?.();
    return true;
  }

  /** Keep the calibration as the project, and let the held one go. */
  public keepCalibrationSession(): boolean {
    if (!this.canonicalProject.keepCalibrationSession()) {
      this.setStatus(t('workspace.orcaWorkspace.thereIsNoCalibrationTo2', 'There is no calibration to keep.'));
      return false;
    }
    this.setStatus(
      t(
        'workspace.orcaWorkspace.keptTheCalibrationAsYour',
        'Kept the calibration as your project; the held one was discarded.',
      ),
    );
    this.onCalibrationSessionChanged?.();
    return true;
  }

  // ---- Multi-plate --------------------------------------------------------
  public get plateCount(): number {
    return this.canonicalProject.getSummary().plates.length;
  }
  public getPlates(): { id: PlateId; label: string; count: number; active: boolean }[] {
    return this.canonicalProject.getSummary().plates.map((plate) => ({
      id: plate.id,
      label: plate.name,
      count: plate.instanceCount,
      active: plate.active,
    }));
  }

  /** Read-only, serializable boundary used by diagnostics and permissioned automation. */
  public getAutomationSnapshot(): WorkspaceAutomationSnapshot {
    const plates = this.getPlates();
    return {
      workspaceMode: this.previewOn ? 'Preview' : 'Prepare',
      activePlateId: this.activePlateId,
      gizmoTool: this.tool,
      selectedProfileId: this.profile?.id ?? null,
      placedModelsTotalAllPlates: plates.reduce((sum, plate) => sum + plate.count, 0),
      plates,
      placedModels: this.models.map((model, index) => {
        const instance = this.canonicalProject.getInstance(model.instanceId)!;
        const rotation = new THREE.Euler().setFromQuaternion(
          new THREE.Quaternion().fromArray(instance.transform.rotation),
        );
        return {
          id: model.instanceId,
          label: instance.name || `Model ${index + 1}`,
          plateId: instance.plateId,
          translateXmm: instance.transform.translationMm[0],
          translateYmm: instance.transform.translationMm[1],
          translateZmm: instance.transform.translationMm[2],
          rotXDeg: THREE.MathUtils.radToDeg(rotation.x),
          rotYDeg: THREE.MathUtils.radToDeg(rotation.y),
          rotZDeg: THREE.MathUtils.radToDeg(rotation.z),
          scaleXPct: instance.transform.scale[0] * 100,
          scaleYPct: instance.transform.scale[1] * 100,
          scaleZPct: instance.transform.scale[2] * 100,
        };
      }),
    };
  }

  /** Create a new empty plate and switch to it. */
  public async addPlate(): Promise<PlateId> {
    const id = await this.canonicalProject.addPlate();
    if (!this.disposed) {
      this.setStatus(
        `Added ${this.canonicalProject.getSummary().plates.find((plate) => plate.id === id)?.name ?? 'build plate'}.`,
      );
    }
    return id;
  }

  /** Duplicate one complete canonical plate graph and activate the copy. */
  public async duplicatePlate(id: PlateId = this.activePlateId, expectedRevision?: number): Promise<PlateId> {
    const duplicateId = await this.canonicalProject.duplicatePlate(id, expectedRevision);
    if (!this.disposed) {
      const duplicate = this.canonicalProject.getSummary().plates.find((plate) => plate.id === duplicateId);
      this.setStatus(`Duplicated ${duplicate?.name ?? 'build plate'}.`);
    }
    return duplicateId;
  }

  /** @deprecated Use duplicatePlate() with the displayed canonical revision. */
  public duplicateCurrentPlate(): Promise<PlateId> {
    return this.duplicatePlate();
  }

  /** Switch the active plate; inactive plates' models are hidden, not removed. */
  public async setActivePlate(id: PlateId, expectedRevision?: number): Promise<void> {
    const before = this.canonicalProject.getSummary();
    const target = before.plates.find((plate) => plate.id === id);
    await this.canonicalProject.activatePlate(id, expectedRevision);
    if (!this.disposed && id !== before.activePlateId) this.setStatus(`Switched to ${target?.name ?? 'build plate'}.`);
  }

  /** Delete a plate (defaults to the active one); refuses the last plate. */
  public async deletePlate(id: PlateId = this.activePlateId, expectedRevision?: number): Promise<void> {
    const wasActive = id === this.canonicalProject.getSummary().activePlateId;
    await this.canonicalProject.deletePlate(id, expectedRevision);
    if (this.disposed) return;
    if (wasActive) {
      const next = this.canonicalProject.getSummary().plates.find((plate) => plate.active);
      this.setStatus(`Deleted plate; switched to ${next?.name ?? 'build plate'}.`);
    } else {
      this.setStatus(t('workspace.orcaWorkspace.plateDeleted', 'Plate deleted.'));
    }
  }

  public async renamePlate(id: PlateId, name: string, expectedRevision?: number): Promise<void> {
    await this.canonicalProject.renamePlate(id, name, expectedRevision);
    if (!this.disposed) this.setStatus(`Renamed build plate to ${name.trim()}.`);
  }

  public async reorderPlates(ids: readonly PlateId[], expectedRevision?: number): Promise<void> {
    await this.canonicalProject.reorderPlates(ids, expectedRevision);
    if (!this.disposed) this.setStatus(t('workspace.orcaWorkspace.reorderedBuildPlates', 'Reordered build plates.'));
  }

  public async setPlatePrintable(id: PlateId, printable: boolean, expectedRevision?: number): Promise<void> {
    await this.canonicalProject.setPlatePrintable(id, printable, expectedRevision);
    if (!this.disposed)
      this.setStatus(printable ? 'Included build plate in print output.' : 'Excluded build plate from print output.');
  }

  public listAuxiliaries() {
    return this.canonicalProject.listAuxiliaries();
  }

  public openAuxiliary(path: string): void {
    const exported = this.canonicalProject.exportAuxiliary(path);
    if (!this.onDownloadFile) {
      throw new Error(t('workspace.orcaWorkspace.noDownloadSurfaceAvailable', 'No download surface is available.'));
    }
    const name = exported.path.slice(exported.path.lastIndexOf('/') + 1);
    this.onDownloadFile(name, ownedArrayBuffer(exported.bytes), exported.mediaType);
    if (!this.disposed) this.setStatus(`Downloaded auxiliary ${exported.path}.`);
  }

  public async createAuxiliaryFolder(path: string): Promise<void> {
    await this.canonicalProject.createAuxiliaryFolder(path);
    if (!this.disposed) this.setStatus(`Created auxiliary folder ${path.trim()}.`);
  }

  public async renameAuxiliary(path: string, newPath: string): Promise<void> {
    await this.canonicalProject.renameAuxiliary(path, newPath);
    if (!this.disposed) this.setStatus(`Renamed auxiliary to ${newPath.trim()}.`);
  }

  public async deleteAuxiliary(path: string): Promise<void> {
    await this.canonicalProject.deleteAuxiliary(path);
    if (!this.disposed) this.setStatus(`Deleted auxiliary ${path.trim()}.`);
  }

  public async importAuxiliary(
    path: string,
    bytes: Uint8Array,
    options?: { readonly mediaType?: string; readonly label?: string },
  ): Promise<void> {
    await this.canonicalProject.importAuxiliary(path, bytes, options);
    if (!this.disposed) this.setStatus(`Imported auxiliary ${path.trim()}.`);
  }

  // --- Simplify preview (P5.3.5) --------------------------------------
  /** Decimations computed and shown, but not yet installed. */
  private simplifyPreview: {
    readonly prepared: readonly PreparedSimplify[];
    readonly restore: readonly { readonly display: THREE.Mesh; readonly geometry: THREE.BufferGeometry }[];
    readonly configuration: SimplifyConfiguration;
  } | null = null;
  public onSimplifyStateChanged: (() => void) | null = null;

  /**
   * Decimate every selected part and show the result, without committing.
   *
   * The pinned gizmo previews before it applies, and the reason is not
   * decoration: decimation is the one edit that cannot be inspected after the
   * fact, because the thing it removed is gone. What is drawn here is the exact
   * mesh {@link applySimplifyPreview} will install — the same prepared object,
   * not a second run of the same settings — so the Accept clause's "the preview
   * matches the applied result" holds by construction.
   *
   * Canonical state is untouched until apply, so cancel is a restore of the
   * display and nothing else.
   */
  public previewSimplify(configuration: SimplifyConfiguration): boolean {
    this.cancelSimplifyPreview();
    const volumes = this.paintableSelectedVolumes();
    if (volumes.length === 0) {
      this.setStatus(t('workspace.orcaWorkspace.selectAModelToSimplify', 'Select a model to simplify.'));
      return false;
    }
    const prepared: PreparedSimplify[] = [];
    try {
      for (const volumeId of volumes) {
        const result = this.canonicalProject.prepareSimplifyVolume(volumeId, configuration);
        if (result) prepared.push(result);
      }
    } catch (error) {
      this.setStatus(`Simplify failed: ${(error as Error).message}`);
      return false;
    }
    if (prepared.length === 0) {
      this.setStatus(
        configuration.useCount ? 'Nothing to simplify at that ratio.' : 'Nothing to simplify within that error limit.',
      );
      this.onSimplifyStateChanged?.();
      return false;
    }

    const byVolume = new Map(prepared.map((entry) => [entry.volumeId, entry]));
    const restore: { display: THREE.Mesh; geometry: THREE.BufferGeometry }[] = [];
    for (const target of this.paintTargets()) {
      const entry = byVolume.get(target.volumeId);
      if (!entry) continue;
      restore.push({ display: target.display, geometry: target.display.geometry });
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute([...entry.positions], 3));
      geometry.setIndex([...entry.indices]);
      geometry.computeVertexNormals();
      target.display.geometry = geometry;
    }
    this.simplifyPreview = { prepared, restore, configuration };
    const before = prepared.reduce((sum, entry) => sum + entry.beforeTriangles, 0);
    const after = prepared.reduce((sum, entry) => sum + entry.afterTriangles, 0);
    this.setStatus(`Simplify preview: ${before} → ${after} triangles. Apply keeps it; cancel restores the model.`);
    this.onSimplifyStateChanged?.();
    return true;
  }

  /** Install exactly what the preview drew, as one undoable run. */
  public async applySimplifyPreview(): Promise<boolean> {
    const session = this.simplifyPreview;
    if (!session) {
      this.setStatus(t('workspace.orcaWorkspace.thereIsNoSimplifyPreview', 'There is no simplify preview to apply.'));
      return false;
    }
    let before = 0;
    let after = 0;
    try {
      for (const entry of session.prepared) {
        const result = await this.canonicalProject.applyPreparedSimplify(entry);
        before += result.beforeTriangles;
        after += result.afterTriangles;
      }
    } catch (error) {
      // The guard refused, which means the part moved on under the preview.
      // Restore what the operator was looking at rather than leaving a stale
      // mesh on screen claiming to be the model.
      this.cancelSimplifyPreview();
      this.setStatus(`Simplify failed: ${(error as Error).message}`);
      return false;
    }
    this.simplifyPreview = null;
    this.refreshPaintOverlays();
    this.recomputePreflight();
    this.setStatus(
      `Simplified ${session.prepared.length} part(s): ${before} → ${after} triangles. ` +
        'Painting was reset; undo restores both.',
    );
    this.onSimplifyStateChanged?.();
    return true;
  }

  /** Put the original meshes back on screen; canonical state never moved. */
  public cancelSimplifyPreview(): boolean {
    const session = this.simplifyPreview;
    if (!session) return false;
    for (const entry of session.restore) {
      const previewed = entry.display.geometry;
      entry.display.geometry = entry.geometry;
      if (previewed !== entry.geometry) previewed.dispose();
    }
    this.simplifyPreview = null;
    this.onSimplifyStateChanged?.();
    return true;
  }

  /** Read-only view a simplify surface renders. */
  public getSimplifySnapshot(): {
    readonly previewing: boolean;
    readonly parts: number;
    readonly beforeTriangles: number;
    readonly afterTriangles: number;
    readonly stoppedOnError: boolean;
    readonly configuration: SimplifyConfiguration | null;
  } {
    const session = this.simplifyPreview;
    return Object.freeze({
      previewing: session !== null,
      parts: session?.prepared.length ?? 0,
      beforeTriangles: session?.prepared.reduce((sum, entry) => sum + entry.beforeTriangles, 0) ?? 0,
      afterTriangles: session?.prepared.reduce((sum, entry) => sum + entry.afterTriangles, 0) ?? 0,
      stoppedOnError: session?.prepared.some((entry) => entry.stoppedOnError) ?? false,
      configuration: session?.configuration ?? null,
    });
  }

  /** Projection-only simplification is forbidden until a canonical topology command owns it. */
  /**
   * Decimate every selected part. Each volume installs through the guarded
   * topology command, so the whole run is undoable and a failure on one part
   * leaves the rest — and the project — exactly as they were.
   */
  public async simplifySelected(decimateRatio = 50): Promise<boolean> {
    const volumes = this.paintableSelectedVolumes();
    if (volumes.length === 0) {
      this.setStatus(t('workspace.orcaWorkspace.selectAModelToSimplify2', 'Select a model to simplify.'));
      return false;
    }
    let before = 0;
    let after = 0;
    let changed = 0;
    for (const volumeId of volumes) {
      try {
        const result = await this.canonicalProject.simplifyVolume(volumeId, {
          useCount: true,
          decimateRatio,
          maxError: SIMPLIFY_DEFAULT_MAX_ERROR,
        });
        before += result.beforeTriangles;
        after += result.afterTriangles;
        if (result.afterTriangles < result.beforeTriangles) changed += 1;
      } catch (error) {
        this.setStatus(`Simplify failed: ${(error as Error).message}`);
        return false;
      }
    }
    if (changed === 0) {
      this.setStatus(t('workspace.orcaWorkspace.nothingToSimplifyAtThat', 'Nothing to simplify at that ratio.'));
      return false;
    }
    this.refreshPaintOverlays();
    this.recomputePreflight();
    this.setStatus(
      `Simplified ${changed} part(s): ${before} → ${after} triangles. Painting was reset; undo restores both.`,
    );
    return true;
  }

  public async addFromLibrary(): Promise<void> {
    if (this.library.length === 0) return;
    this.libraryIndex = (this.libraryIndex + 1) % this.library.length;
    const entry = this.library[this.libraryIndex];
    if (entry) {
      await this.addModelFromGeometry(entry.geometry, 0x4fc3f7);
      if (this.transformControls && this.models.length > 0) {
        this.selectModel(this.models[this.models.length - 1]);
      }
      this.setStatus(`Added ${entry.name}`);
    }
  }

  getLastGcode(): string | null {
    if (!this.publishedGcode) return null;
    return this.revalidatePublishedGcode();
  }

  /** Immediately withdraw output controls after a known semantic mutation. */
  private markPublishedGcodeStale(): void {
    if (!this.publishedGcode) return;
    if (this.previewSession || this.previewLoading) this.clearToolpathPreview();
    this.onDownloadReady?.(false);
  }

  /** Re-evaluate an artifact at a stable mutation boundary (for exact undo). */
  private revalidatePublishedGcode(): string | null {
    const source = this.canonicalProject.createCanonicalSliceSource();
    // Per-plate artifacts are one guarded set: drift invalidates all of them.
    if (this.publishedPlateGcode && !source.isCurrent(this.publishedPlateGcode.guard)) {
      this.publishedPlateGcode = null;
    }
    const published = this.publishedGcode;
    if (!published) return null;
    const verificationBlocked =
      Boolean(published.shortPrimeTowerVerification?.enabled) &&
      (published.shortPrimeTowerVerification?.status !== 'passed' ||
        published.shortPrimeTowerVerification.gcodeOutputHash !== published.outputHash);
    const gcode = !verificationBlocked && source.isCurrent(published.guard) ? published.gcode : null;
    if (!gcode) {
      if (this.previewSession || this.previewLoading) this.clearToolpathPreview();
    }
    this.onDownloadReady?.(gcode !== null);
    return gcode;
  }

  /** Frozen canonical base/override/effective settings projection for editor adapters. */
  public getProjectSettingsOverrideSnapshot(): ProjectSettingsOverrideSnapshot {
    return this.canonicalProject.getProjectSettingsOverrideSnapshot();
  }

  /** Active-plate wave context (active toolheads and scoped wave override presence). */
  public getWavePlateContext(): {
    readonly activeToolheads: readonly number[];
    readonly hasScopedWaveOverrides: boolean;
  } {
    return this.canonicalProject.getWavePlateContext();
  }

  /**
   * One revision/hash-guarded settings history boundary through the guarded
   * asynchronous session route; resolves once the session acknowledged the
   * command. No shadow UI state exists.
   */
  public async applyProjectSettingsOverrides(
    inheritedConfig: Readonly<ConfigMap>,
    overrides: Readonly<ConfigMap>,
    guard: ProjectSettingsOverrideGuard,
  ): Promise<ProjectSettingsOverrideSnapshot> {
    const result = await this.canonicalProject.applyProjectSettingsOverrides({ inheritedConfig, overrides }, guard);
    this.revalidatePublishedGcode();
    return result;
  }

  /** One node's overrides, its chain, and the resolved config (P6.5). */
  public getScopedOverrideSnapshot(target: ScopedOverrideTarget): ScopedOverrideSnapshot {
    return this.canonicalProject.getScopedOverrideSnapshot(target);
  }

  /** Every node a scoped edit can address, in containment order. */
  /** The settings target the current selection names, for a panel that follows it. */
  public scopedOverrideTargetIdForSelection(): string | null {
    return this.canonicalProject.scopedOverrideTargetIdForSelection();
  }

  public listScopedOverrideTargets(): readonly ScopedOverrideTargetOption[] {
    return this.canonicalProject.listScopedOverrideTargets();
  }

  /**
   * Replace one node's in-scope overrides through the guarded asynchronous
   * session route. Any scope changes what the engine will produce, so a
   * published G-code artifact stops being current here just as it does for a
   * project-wide change.
   */
  public async applyScopedOverrides(
    target: ScopedOverrideTarget,
    overrides: Readonly<ConfigMap>,
    guard: ScopedOverrideGuard,
  ): Promise<ScopedOverrideSnapshot> {
    const result = await this.canonicalProject.applyScopedOverrides(target, overrides, guard);
    this.revalidatePublishedGcode();
    return result;
  }

  private async addModelFromGeometry(
    raw: THREE.BufferGeometry,
    _color: number,
    options: GeometryLoadOptions = {},
    name?: string,
  ) {
    const transform = geometryBedPlacement(raw, this.placementBed().areaMm, options);
    const imported = await this.canonicalProject.importGeometry(raw, {
      name,
      sourceFilename: name,
      transform,
    });
    const entry = this.projectedModels().find((candidate) => candidate.instanceId === imported.instanceId);
    if (!entry) throw new Error('Canonical model projection did not produce the imported instance');
    // Keep new models consistent with active View overlays.
    if (this.wireframeOn) this.applyWireframe(entry, true);
    if (this.labelsOn) this.applyLabel(entry, this.models.length - 1, true);
    if (this.overhangOn) this.applyOverhang(entry, true);
    if (!options.deferPostAdd) {
      // Auto-select the just-loaded model so Repair / Delete / Auto-orient act
      // on it immediately (standard slicer behaviour, works in both shells).
      this.selectModel(entry);
      this.recomputePreflight();
      this.warmSlicerAfterFirstModel();
    }
    return entry;
  }

  /**
   * Warm the local engine's DOWNLOAD after import has settled — never its
   * instance.
   *
   * This used to call `slicer.load()`, which instantiates the module: a 256 MB
   * shared heap plus a preallocated pool of ten Web Workers, committed 1.2 s
   * after every single import, in the same renderer process that is holding the
   * model the operator just opened. Nothing had asked to slice yet, and on the
   * primary route nothing would have used that instance anyway — FullSpectrum
   * project slices run on `sliceWorker`, which builds its own second instance,
   * so a warmed main-thread module was a quarter-gigabyte of resident memory
   * standing by for the fallback path. When the renderer lost that bet the tab
   * was killed and reloaded, and the model went with it.
   *
   * Fetching the ~15 MB of wasm is the part that actually made a first Slice
   * feel slow, and `prefetchEngine` warms exactly that at no heap cost. The
   * module is instantiated on Slice, deduplicated as before, now from bytes
   * that are already local. An external slicer has no browser WASM cost and
   * intentionally skips this path.
   */
  private warmSlicerAfterFirstModel() {
    if (this.slicerWarmupQueued || SlicerClient.useExternalSlicer()) return;
    this.slicerWarmupQueued = true;
    window.setTimeout(() => {
      this.slicer.prefetchEngine().catch((e) => {
        console.warn('[slicer] engine prefetch failed; Slice will fetch it directly:', e);
        this.slicerWarmupQueued = false;
      });
    }, 1200);
  }

  /**
   * Build/replace the toolpath preview from G-code. Colour, filtering, and the
   * layer window all come from the bounded rich model and preview projection,
   * so the viewer never invents metadata the source does not carry.
   */
  private async showToolpathPreview(
    gcode: string,
    source: GcodePreviewSessionSource = { kind: 'slice', name: 'plate' },
  ): Promise<boolean> {
    if (this.disposed) return false;
    this.clearToolpathPreview();
    const abort = new AbortController();
    this.previewAbort = abort;
    this.previewLoading = true;
    this.onPreviewStateChanged?.();
    try {
      const session = await this.previewSessionFactory(gcode, source, abort.signal);
      if (
        abort.signal.aborted ||
        this.disposed ||
        this.previewAbort !== abort ||
        (source.kind === 'slice' && this.getLastGcode() !== gcode)
      ) {
        session.dispose?.();
        return false;
      }
      this.previewSession = session;
      this.previewSummary = session.summary ?? summarizeGcodeArtifact(gcode);
      this.previewWaveScan = session.waveScan ?? scanWaveOverhangGcodeTs(gcode);
      this.previewLoading = false;
      return this.renderPreviewProjection();
    } catch (error) {
      if (!abort.signal.aborted && this.previewAbort === abort) {
        this.previewUnsupportedReason = `Could not read the G-code: ${(error as Error).message}`;
        this.setStatus(this.previewUnsupportedReason);
      }
      return false;
    } finally {
      if (this.previewAbort === abort) {
        this.previewLoading = false;
        this.onPreviewStateChanged?.();
      }
    }
  }

  /** Redraw the active preview session; returns false when nothing is drawn. */
  private renderPreviewProjection(): boolean {
    const session = this.previewSession;
    if (!session) return false;
    try {
      if (!this.previewSurface) {
        this.previewSurface = this.previewSurfaceFactory({
          parent: this.workspace,
          worldUnitsPerMm: MM * WORKSPACE_SCALE,
          originOffsetMm: [-this.bedMm.x / 2, -this.bedMm.y / 2, 0],
        });
      }
      const projection = session.project();
      if (projection.status !== 'ready') {
        const missing = projection.missingMetadata.map((entry) => entry.message).join(' ');
        return this.deactivatePreviewRendering(
          `${projection.mode.label} needs data this G-code does not carry. ${missing}`.trim(),
        );
      }
      const result = this.previewSurface.render(session.model, projection);
      if (result.segmentCount === 0) {
        return this.deactivatePreviewRendering(
          'Preview has no drawable moves in the current layer and move filters. Widen the range or enable a move class and try again.',
        );
      }
      this.previewUnsupportedReason = null;
      this.previewOn = true;
      this.previewSurface.setVisible(true);
      // Ghost the models so the toolpath reads clearly.
      for (const model of this.models) model.viewer.visible = false;
      this.onPreviewStateChanged?.();
      return true;
    } catch (error) {
      return this.deactivatePreviewRendering(previewRenderFailureMessage(error));
    }
  }

  private deactivatePreviewRendering(reason: string): false {
    this.previewSurface?.clear();
    this.previewSurface?.setVisible(false);
    this.previewOn = false;
    this.previewUnsupportedReason = reason;
    for (const model of this.models) model.viewer.visible = true;
    this.setStatus(reason);
    this.onPreviewStateChanged?.();
    return false;
  }

  private clearToolpathPreview() {
    this.previewRequest++;
    this.previewAbort?.abort();
    this.previewAbort = undefined;
    this.previewLoading = false;
    this.previewSession?.dispose?.();
    this.previewSurface?.clear();
    this.previewSurface?.setVisible(false);
    this.previewSession = null;
    this.previewSummary = null;
    this.previewWaveScan = null;
    this.previewOn = false;
    this.previewUnsupportedReason = null;
    for (const m of this.models) m.viewer.visible = true;
    this.onPreviewStateChanged?.();
  }

  /** Read-only preview state for DOM/XR surfaces and automation. */
  public getPreviewState(): {
    readonly active: boolean;
    readonly loading: boolean;
    readonly window?: GcodePreviewWindowState;
    readonly source?: GcodePreviewSessionSource;
    readonly view?: GcodePreviewViewState;
    readonly layerBounds?: readonly [number, number];
    readonly modes: typeof GCODE_PREVIEW_MODES;
    readonly moveFilters: typeof GCODE_PREVIEW_MOVE_FILTERS;
    readonly legend: readonly { id: string; label: string; code: string; accessibleLabel: string; color: string }[];
    readonly range?: { min: number; max: number; unit: string; scale: string };
    readonly unsupportedReason?: string;
    readonly limitations: readonly string[];
    readonly layerLabel?: string;
    /** Top Z of the layer the viewer is showing; the height an authored event uses. */
    readonly layerTopZMm?: number;
    /** Events the artifact itself contains, in print order. */
    readonly ticks: readonly {
      readonly id: string;
      readonly kind: 'tool-change' | 'color-change' | 'pause' | 'custom';
      readonly label: string;
      readonly layer: number;
      readonly zMm: number;
    }[];
    /** Totals the engine wrote into this artifact; absent when it stated none. */
    readonly summary?: GcodeArtifactSummary;
    readonly waveScan?: WaveScanReport;
  } {
    const session = this.previewSession;
    const base = { modes: GCODE_PREVIEW_MODES, moveFilters: GCODE_PREVIEW_MOVE_FILTERS, loading: this.previewLoading };
    if (!session)
      return {
        active: false,
        legend: [],
        limitations: [],
        ticks: [],
        unsupportedReason: this.previewUnsupportedReason ?? undefined,
        ...base,
      };
    const projection = session.project();
    const inspection = session.inspect();
    const unsupportedReason =
      this.previewUnsupportedReason ??
      (projection.status === 'unsupported'
        ? projection.missingMetadata.map((entry) => entry.message).join(' ')
        : undefined);
    const legend =
      projection.status === 'ready'
        ? projection.legend.map((entry) => ({
            id: entry.id,
            label: entry.label,
            code: entry.code,
            accessibleLabel: entry.accessibleLabel,
            color: rgbaToHex(entry.color),
          }))
        : [];
    return {
      active: this.previewOn,
      source: session.source,
      window: session.windowState,
      view: session.getView(),
      layerBounds: session.layerBounds,
      ...base,
      legend,
      ...(projection.status === 'ready' && projection.range
        ? {
            range: {
              min: projection.range.min,
              max: projection.range.max,
              unit: projection.range.unit,
              scale: projection.range.scale,
            },
          }
        : {}),
      ...(unsupportedReason ? { unsupportedReason } : {}),
      limitations: [
        // First, because on a streamed print it explains what the viewer is
        // actually looking at.
        ...(session.windowNotice() ? [session.windowNotice()!] : []),
        ...projection.limitations.map((entry) => entry.message),
        ...inspection.limitations.map((entry) => entry.message),
      ],
      ...(inspection.layerSelection
        ? {
            layerLabel: inspection.layerSelection.accessibleLabel,
            layerTopZMm: inspection.layerSelection.lastZMm,
          }
        : {}),
      ...(this.previewSummary && !this.previewSummary.empty ? { summary: this.previewSummary } : {}),
      ...(this.previewWaveScan?.active ? { waveScan: this.previewWaveScan } : {}),
      // Report each event at the height its layer prints at. The record's own Z
      // is wherever the toolhead happened to be when the marker was emitted —
      // usually the previous layer, since the Z move follows the layer change.
      ticks: inspection.ticks.map((tick) => ({
        id: tick.id,
        kind: tick.kind,
        label: tick.label,
        layer: tick.layer,
        zMm: layerPrintZ(inspection.layers, tick.layer) ?? tick.zMm,
      })),
    };
  }

  /** Apply a bounded preview view change and redraw. */
  public async updatePreviewView(patch: GcodePreviewViewPatch): Promise<boolean> {
    const session = this.previewSession;
    if (!session) {
      this.setStatus(
        t('workspace.orcaWorkspace.sliceOrOpenGCode', 'Slice or open G-code before changing the preview.'),
      );
      return false;
    }
    const request = ++this.previewRequest;
    this.previewLoading = true;
    this.onPreviewStateChanged?.();
    try {
      await session.updateView(patch);
      if (this.previewSession !== session || request !== this.previewRequest || this.disposed) return false;
      this.previewLoading = false;
      return this.renderPreviewProjection();
    } catch (error) {
      if (this.previewSession !== session || request !== this.previewRequest || this.disposed) return false;
      // Worker failure invalidates its buffers. Clear the owner before publishing
      // the failure so state readers cannot project a disposed session.
      this.clearToolpathPreview();
      return this.deactivatePreviewRendering(`Preview: ${(error as Error).message}`);
    } finally {
      if (request === this.previewRequest) {
        this.previewLoading = false;
        this.onPreviewStateChanged?.();
      }
    }
  }

  /** Open a standalone G-code artifact in the viewer without touching the project. */
  public async openGcodeForPreview(gcode: string, name: string): Promise<boolean> {
    if (!gcode.trim()) {
      this.setStatus(`${name} is empty.`);
      return false;
    }
    if (!(await this.showToolpathPreview(gcode, { kind: 'file', name }))) return false;
    const session = this.previewSession;
    if (!session) return false;
    const layers = session.layerBounds;
    this.setStatus(`Viewing ${name} — layers ${layers[0]}–${layers[1]}.`);
    return true;
  }

  /** Toggle between toolpath preview and model view (panel + tests). */
  async togglePreview(): Promise<boolean> {
    if (this.previewSession || this.previewLoading) {
      this.clearToolpathPreview();
      this.setStatus(t('workspace.orcaWorkspace.modelView', 'model view'));
      return true;
    } else {
      const gcode = this.getLastGcode();
      if (!gcode) {
        this.setStatus(
          this.publishedGcode
            ? 'project changed — slice again to preview current toolpaths'
            : 'slice first to preview toolpaths',
        );
        return false;
      }
      if (!(await this.showToolpathPreview(gcode))) return false;
      this.setStatus(t('workspace.orcaWorkspace.toolpathPreview', 'toolpath preview'));
      return true;
    }
  }

  /** Apply one stepper increment of the active tool to the target model. */
  async nudgeSelected(dir: -1 | 1) {
    const selected = this.selectedModel;
    const instance = selected ? this.canonicalProject.getInstance(selected.instanceId) : undefined;
    if (!selected || !instance) {
      this.setStatus(t('workspace.orcaWorkspace.noModel', 'no model'));
      return;
    }
    let transform = instance.transform;
    let mode: MultiInstanceTransformMode = 'move';
    let status: string;
    if (this.tool === 'rotate') {
      const delta = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), dir * (Math.PI / 12));
      const rotation = delta.multiply(new THREE.Quaternion().fromArray(transform.rotation)).normalize();
      transform = { ...transform, rotation: [rotation.x, rotation.y, rotation.z, rotation.w] };
      mode = 'rotate';
      status = `rotation step: ${dir > 0 ? '+' : '-'}15°`;
    } else if (this.tool === 'scale') {
      const next = THREE.MathUtils.clamp(transform.scale[0] * (1 + dir * 0.1), 0.05, 40);
      transform = { ...transform, scale: [next, next, next] };
      mode = 'scale';
      status = `scale: ${Math.round(next * 100)}%`;
    } else {
      const x = THREE.MathUtils.clamp(transform.translationMm[0] + dir * 5, 0, this.bedMm.x);
      transform = { ...transform, translationMm: [x, transform.translationMm[1], transform.translationMm[2]] };
      status = `x: ${Math.round(x)} mm`;
    }
    await this.commitSelectedPrimaryTransform(transform, mode, 'xr-scene');
    if (this.disposed) return;
    this.syncTransformProxy();
    this.setStatus(status);
  }

  /** Fires when the filament palette changes (2D UI re-renders). */
  public onPaletteChanged: (() => void) | null = null;
  /** Fires when the paint tool, colour, or mode changes (DOM/XR surfaces). */
  public onPaintStateChanged: (() => void) | null = null;

  /**
   * The headset's half of one-press filament assignment.
   *
   * The flat shell puts a chip bar under a model the moment it is selected;
   * this is the same canonical action on the Profiles card, so a selection made
   * with a controller ray can be given a filament without leaving the headset
   * for the inspector's confirming selector. Both surfaces read the same
   * revision-guarded snapshot and both invoke `objects_assign_filament`, so
   * neither can drift into a second assignment path.
   */
  private refreshXrSelectionFilaments(): void {
    const panel = this.xrSelectionFilamentContainer;
    if (!panel) return;
    for (const child of [...panel.children]) {
      try {
        panel.remove(child);
      } catch {
        /* already detached */
      }
    }
    if (this.disposed) return;
    const snapshot = this.getFilamentAssignmentSnapshot();
    // Nothing assignable is not a message here either — the row simply is not
    // part of the card.
    if (snapshot.scopes.length === 0 || snapshot.unsupportedSelection.length > 0) return;

    const label =
      snapshot.scopes.length === 1
        ? snapshot.scopes[0].label
        : `${snapshot.scopes.length} ${t('workspace.orcaWorkspace.selectedScopes', 'selected')}`;
    panel.add(
      new UIText(t('workspace.orcaWorkspace.filamentForSelection', 'FILAMENT FOR SELECTION').toUpperCase(), {
        fontSize: 11,
        fontWeight: 'bold',
        color: '#8a94a0',
      }),
    );
    panel.add(new UIText(label, { fontSize: 14, color: '#ffffff' }));

    const current = uniformLocalFilament(snapshot);
    const row = new UIPanel({ width: '100%', flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' });
    for (const option of [
      ...snapshot.options.filter((candidate) => candidate.kind === 'physical'),
      ...snapshot.options.filter((candidate) => candidate.kind === 'mixed'),
    ]) {
      if (!option.enabled) continue;
      const swatch = new UIPanel({
        width: 35,
        height: 35,
        cornerRadius: 4,
        fillColor: option.color,
        strokeWidth: 2,
        strokeColor: current === option.id ? '#ffffff' : '#444444',
        onClick: () => {
          this.assignSelectionFilamentFromXr(option.id);
          return true;
        },
      });
      row.add(swatch);
    }
    const clear = new UIPanel({
      height: 35,
      paddingLeft: 10,
      paddingRight: 10,
      justifyContent: 'center',
      alignItems: 'center',
      cornerRadius: 4,
      fillColor: '#ffffff14',
      strokeWidth: 2,
      strokeColor: current === null ? '#ffffff' : '#444444',
      onClick: () => {
        this.assignSelectionFilamentFromXr(null);
        return true;
      },
    });
    clear.add(new UIText(t('workspace.orcaWorkspace.defaultFilament', 'Default'), { fontSize: 12, color: '#ffffff' }));
    row.add(clear);
    panel.add(row);
  }

  /** One press in XR, through the same registry action the flat shell uses. */
  private assignSelectionFilamentFromXr(filamentId: FilamentId | null): void {
    const context = this.actionContext;
    if (!context) return;
    const snapshot = this.getFilamentAssignmentSnapshot();
    if (snapshot.scopes.length === 0 || snapshot.unsupportedSelection.length > 0) return;
    void this.actionRegistry
      .invoke('objects_assign_filament', 'xr-inspector', context, context.ui.get(), {
        objectsFilamentAssignment: {
          entities: snapshot.scopes.map((scope) => scope.entity),
          filamentId,
          sourceRevision: snapshot.sourceRevision,
          sourceHash: snapshot.sourceHash,
        },
      })
      .then(() => this.refreshXrSelectionFilaments());
  }

  /**
   * Injected by main.ts after construction. The XR tool card routes button
   * clicks through this so the immersive shell runs the SAME action handlers as
   * the DOM shell (structural parity). Read at click time, so it can be set
   * after the (eagerly-built, hidden) cards are constructed.
   */
  private _actionContext?: ActionContext;
  private actionStateUnsubscribe: (() => void) | null = null;
  private readonly actionStateRefreshers = new Set<() => void>();

  public get actionContext(): ActionContext | undefined {
    return this._actionContext;
  }

  public set actionContext(value: ActionContext | undefined) {
    this.actionStateUnsubscribe?.();
    this.actionStateUnsubscribe = null;
    this._actionContext = value;
    if (!value) return;
    // Exactly one subscription owns all XR capability-state refreshes. Panels
    // register render callbacks even when they are constructed before main.ts
    // injects the ActionContext.
    this.actionStateUnsubscribe = value.ui.subscribe(() => {
      for (const refresh of this.actionStateRefreshers) refresh();
    });
  }

  private registerActionStateRefresher(refresh: () => void): void {
    this.actionStateRefreshers.add(refresh);
    if (this.actionContext) refresh();
  }
  /** Every immersive surface, and the shell that draws on them. */
  private xrCards: Record<XrSurfaceId, XrCardHandle<UIPanel>> | null = null;
  private readonly xrCardObjects = new Map<XrSurfaceId, UICard>();
  private xrShell: XrImmersiveShell<UIPanel, XRImage, UIText> | null = null;
  /** The sheet's content, refilled per page. */
  private sheetRoot: UIPanel | null = null;
  private openSheetPage: string | null = null;
  /** Live profile values shown in the XR profile rows. Icons alone made it
   * impossible to know what a click would change without looking back at 2D. */
  private xrProfileValueLabels: { part: 'machine' | 'process' | 'filament'; value: UIText }[] = [];
  /** The spatial printer controls (P9.7) and everything they repaint. */
  private printerStatusHeadline: UIText | null = null;
  private printerStatusDetail: UIText | null = null;
  private printerStatusRecovery: UIText | null = null;
  private printerStatusProgressFill: UIPanel | null = null;
  private printerStatusControls: UIPanel | null = null;
  private printerStatusHoldNote: UIText | null = null;
  private printerStatusHoldFills = new Map<PrintJobCommand, UIPanel>();
  private printerStatusActions: readonly GuardedPrinterAction[] = [];
  /** The control a ray is currently over; a trigger press starts its hold. */
  private printerHoldTarget: GuardedPrinterAction | null = null;
  private printerHoldController: unknown = null;
  private readonly printerHold = new HoldToConfirm<PrintJobCommandIntent>();
  private xrMode: XrWorkspace = 'prepare';

  /**
   * Build every spatial surface and hand them to {@link XrImmersiveShell}.
   *
   * The workspace owns cards, poses and the scene; the shell owns what is drawn
   * on them. Splitting it that way is what makes the immersive UI testable at
   * all: before it, panel construction was interleaved with scene code, and the
   * only way to find out whether a control was wired to the thing it claimed to
   * change was to put a headset on.
   *
   * A malformed optional card must never make immersive editing unusable, so
   * each card is built independently and a failure names its own surface.
   */
  private buildXrSurfaces(xrUi: XrUiModule) {
    const cards = {} as Record<XrSurfaceId, XrCardHandle<UIPanel>>;
    for (const spec of XR_SURFACES) {
      try {
        cards[spec.id] = this.createXrCard(spec.id);
      } catch (e) {
        console.error(`[orcaxr] XR ${spec.id} surface failed to build`, e);
        cards[spec.id] = nullXrCard();
      }
    }
    this.xrCards = cards;
    // The sheet carries the page-sized surfaces the inspector cannot hold:
    // the Device and Project workspaces, the print-submission dialog.
    this.sheetRoot = new UIPanel({
      width: '100%',
      height: '100%',
      flexDirection: 'column',
      gap: 8,
      overflow: 'scroll',
    });
    if (cards.sheet.content) this.uiAppend(cards.sheet.content, this.sheetRoot);

    this.xrShell = new xrUi.XrImmersiveShell<UIPanel, XRImage, UIText>(
      xrBlocksUiAdapter,
      cards,
      this.createXrShellHost(),
      (content, state, pinned, handlers) =>
        xrUi.renderXrPreviewScrubber(xrBlocksUiAdapter, content, state, handlers, { pinned }),
    );
    this.registerActionStateRefresher(() => this.xrShell?.refreshState());
    this.xrShell.draw();
  }

  private uiAppend(parent: UIPanel, child: UIPanel): void {
    parent.add(child);
  }

  /** The immersive shell's module and the load that is fetching it. */
  private xrUi: XrUiModule | null = null;
  private xrUiLoad: Promise<XrUiModule | null> | null = null;

  /**
   * Fetch the immersive shell and build its surfaces, once.
   *
   * Taken when a session starts rather than during first paint: a phone or a
   * laptop that never enters XR should not fetch, parse and lay out a spatial
   * UI it will not show. The chunk is precached by the service worker, so this
   * is a local read even offline.
   *
   * A bad uikit prop in a panel must not kill everything around it — the July
   * 2026 "menus stuck in Loading profiles" outage was exactly that, via an
   * invalid margin — so a failure is reported and the flat shell continues.
   */
  public async loadImmersiveShell(): Promise<XrUiModule | null> {
    if (this.disposed) return null;
    if (this.xrUi) return this.xrUi;
    const install = (module: XrUiModule) => {
      if (this.disposed) throw new Error('The workspace is closed.');
      this.buildXrSurfaces(module);
      this.xrUi = module;
      return module;
    };
    this.xrUiLoad ??= this.initialization
      ? this.initialization
          .run('xr', async (scope) => {
            const module = await scope.import(import('../ui/xr/immersive'));
            scope.defer(() => {
              for (const card of Object.values(this.xrCards ?? {})) {
                card.hide();
                card.reset();
              }
              this.xrShell = null;
              this.xrUi = null;
            });
            return install(module);
          })
          .then((result) => (result.ready ? result.value : null))
      : import('../ui/xr/immersive').then(install).catch((error) => {
          console.error('[orcaxr] the immersive shell failed to load', error);
          return null;
        });
    return this.xrUiLoad;
  }

  /** One spatial card, sized and posed from its own {@link XrSurfaceSpec}. */
  private createXrCard(id: XrSurfaceId): XrCardHandle<UIPanel> {
    const spec = xrSurface(id);
    const card = this.uiCore.createCard({
      name: `Xr-${id}`,
      sizeX: spec.sizeX,
      sizeY: spec.sizeY,
      pixelSize: XR_PIXEL_SIZE,
      width: Math.round(spec.sizeX / XR_PIXEL_SIZE),
      position: new THREE.Vector3(0, PLATE_Y + 0.4, PLATE_Z),
      alignItems: 'center',
      behaviors:
        // Only a grabbable surface gets a manipulator. An anchored one is where
        // the operator looks when they are lost, so it may not be picked up by
        // accident; a transient one is gone before it could be moved.
        spec.layer === 'grabbable'
          ? [
              new ManipulationBehavior({
                draggable: true,
                faceCamera: true,
                manipulationMargin: 12,
                manipulationCornerRadius: 16,
              }),
            ]
          : [],
    });
    // XRBlocks' recursive raycaster does not check Object3D.visible. A hidden
    // menu must prune its children, otherwise it can still consume a trigger.
    card.raycast = () => (card.visible ? undefined : false);
    card.setProperties({ display: 'none' });
    card.visible = false;
    const content = new UIPanel({
      width: '100%',
      height: '100%',
      flexDirection: 'column',
      fillColor: '#00000000',
    });
    card.add(content);
    this.xrCardObjects.set(id, card);
    return {
      content,
      show: () => {
        card.setProperties({ display: 'flex' });
        card.show();
      },
      hide: () => {
        // Hide through UIKit too, so child shader layers do not remain active
        // for hand-touch bounds work while their Three ancestor is invisible.
        card.setProperties({ display: 'none' });
        card.hide();
      },
      reset: () => {
        for (const child of [...content.children]) {
          try {
            content.remove(child);
          } catch {
            /* already detached */
          }
        }
      },
      place: (anchor: unknown) => this.placeXrCard(card, spec, anchor),
    };
  }

  /**
   * Put one card where its surface says, or beside whatever opened it.
   *
   * A transient surface is drawn at its trigger — a menu under its own title, a
   * context menu at the fingertip — because "which menu is this?" has no other
   * answer in a headset. Everything else takes its place in the layout.
   */
  private placeXrCard(
    card: { position: THREE.Vector3; quaternion: THREE.Quaternion; updateMatrixWorld(force?: boolean): void },
    spec: XrSurfaceSpec,
    anchor: unknown,
  ): void {
    const head = this.headPose();
    const point = anchorPoint(anchor);
    const transform = !point
      ? surfaceTransform(spec, head)
      : // A menu drops out of its own title: it takes the azimuth from the
        // control that opened it and keeps its own height, so it hangs below
        // the bar. Everything else spawned at a point belongs *at* that point.
        spec.id === 'menu'
        ? droppedTransform(spec, point, head)
        : anchoredTransform(spec, point, head);
    card.position.copy(transform.position);
    card.quaternion.copy(transform.quaternion);
    card.updateMatrixWorld(true);
  }

  private headPose(): { position: THREE.Vector3; forward: THREE.Vector3 } {
    const cam = xb.core.camera;
    const forward = new THREE.Vector3();
    cam.getWorldDirection(forward);
    return { position: cam.getWorldPosition(new THREE.Vector3()), forward };
  }

  /**
   * The narrow face the immersive shell sees of this workspace.
   *
   * Everything it can ask for is here, which is also the list of what a headset
   * needs that a screen does not already have: the same registry, the same
   * canonical projections, and a handful of callbacks.
   */
  private createXrShellHost(): XrShellHost {
    return {
      registry: this.actionRegistry,
      actionState: () => this.actionContext?.ui.get() ?? null,
      invoke: (action, surface, invocation) => {
        if (!this.actionContext) return;
        void this.actionRegistry
          .invoke(action, surface, this.actionContext, this.actionContext.ui.get(), invocation)
          .catch((error: unknown) => {
            if (!this.disposed) this.setStatus(xrSafeText(error instanceof Error ? error.message : String(error)));
          });
      },
      workspaceMode: () => this.xrMode,
      changeModelColors: () => this.changeModelColorsController,
      setWorkspaceMode: (mode) => this.setXrMode(mode),
      modeDetail: () => this.xrModeDetail(),
      printerStatus: () => this.xrPrinterSummary(),
      recenter: () => {
        this.needsRecenter = true;
        this.setStatus(t('workspace.orcaWorkspace.recenteringWorkspace', 'Recentering workspace…'));
      },
      exitSession: () => {
        void xb.core.renderer.xr.getSession()?.end();
      },
      plates: () => this.xrPlates(),
      statusLine: () => xrSafeText(this.lastStatusText),
      progress: () => (this.lastStatusPercent === undefined ? null : this.lastStatusPercent / 100),
      objects: () => {
        try {
          const snapshot = this.getObjectsTreeSnapshot();
          return {
            projection: snapshot.projection,
            selection: snapshot.selection,
            defaultExpandedKeys: snapshot.projection.defaultExpandedKeys,
          };
        } catch {
          // Reading the tree needs a canonical project, and a shell that opened
          // a frame early must say "no project" rather than take the app down.
          return null;
        }
      },
      selectObject: (entity) => {
        this.setObjectsTreeSelection([entity], entity);
      },
      selectionActions: () => this.xrSelectionActions(),
      settingsView: () => this.scopedSettingsPort?.getView() ?? null,
      supportInterface: () => this.getSupportInterfacePort(),
      shortPrimeTower: () => this.getShortPrimeTowerPort(),
      cycleSettingsTarget: (direction) => this.scopedSettingsPort?.cycleTarget(direction),
      stepSetting: (fieldId, direction) => this.scopedSettingsPort?.step(fieldId, direction),
      setSettingValue: (fieldId, raw) => this.scopedSettingsPort?.setValue(fieldId, raw),
      waveOverhangs: () => {
        try {
          return this.waveOverhangsPort?.getState() ?? null;
        } catch {
          // Like the Objects tree: a shell that draws before a canonical
          // project exists says "no project" rather than taking the app down.
          return null;
        }
      },
      applyWaveOverhangs: (next, basis) => this.applyXrWaveOverhangs(next, basis),
      contextTarget: () => (this.canonicalProject.getSummary().selectedInstanceIds.length > 0 ? 'object' : 'plate'),
      contextLabel: () => this.xrContextLabel(),
      previewState: () => this.getPreviewState() as unknown as GcodePreviewPanelState,
      updatePreview: (patch) => {
        if (!this.actionContext) return;
        void this.actionRegistry.invoke(
          'preview_configure',
          'xr-inspector',
          this.actionContext,
          this.actionContext.ui.get(),
          { previewView: patch },
        );
      },
      authorLayerEvent: (type, topZMm) => {
        // The headset authors through the same registry action as the DOM.
        if (!this.actionContext) return;
        const summary = this.canonicalProject.getSummary();
        void this.actionRegistry
          .invoke('layer_event_mutate', 'xr-inspector', this.actionContext, this.actionContext.ui.get(), {
            layerEventMutation: {
              expectedRevision: summary.revision,
              sourceHash: summary.projectHash,
              operation: 'add',
              type,
              topZMm,
            },
          })
          .catch((error: unknown) => this.setStatus(error instanceof Error ? error.message : String(error)));
      },
      activeTool: () => this.tool || null,
      paintSwatches: () => this.xrPaintSwatches(),
      selectPaintSwatch: (id) => {
        // Choosing a colour is not choosing a channel: the rail's swatches are
        // only up while a paint tool already owns it, so the active tool stays
        // exactly as it was.
        this.setPaintFilament(id as FilamentId);
        this.xrShell?.draw();
      },
      toolSteppers: () => this.xrToolSteppers(),
      stepToolSetting: (id, direction) => this.stepXrToolSetting(id, direction),
      pinchAnchor: () => this.xrPinchAnchor,
    };
  }

  /** The live second line under each workspace tab. */
  private xrModeDetail(): Readonly<Record<XrWorkspace, string>> {
    const state = this.actionContext?.ui.get();
    const preview = this.getPreviewState();
    const printer = this.onReadPrinterStatus?.()?.summary;
    return {
      prepare: `${state?.modelCount ?? 0} models, ${state?.plateCount ?? 1} plates`,
      preview: preview?.active ? xrSafeText(preview.layerLabel ?? 'sliced') : 'not sliced',
      device: printer?.present ? xrSafeText(printer.headline) : 'not connected',
      project: state?.dirty ? 'unsaved changes' : 'saved',
    };
  }

  /** What the menu bar's status chip says. */
  private xrPrinterSummary(): XrPrinterStatusSummary | null {
    const summary = this.onReadPrinterStatus?.()?.summary;
    if (!summary || !summary.present) return null;
    return {
      label: xrSafeText(summary.headline),
      detail: xrSafeText(summary.detail ?? ''),
      color: XR_PRINTER_TONE_COLORS[summary.tone],
    };
  }

  private xrPlates(): readonly XrDeskPlate[] {
    try {
      const summary = this.canonicalProject.getSummary();
      return summary.plates.map((plate) => ({
        id: plate.id,
        sourceRevision: summary.revision,
        label: plate.name,
        modelCount: plate.instanceCount,
        active: plate.id === summary.activePlateId,
      }));
    } catch {
      return [];
    }
  }

  /** What the Objects panel offers for the current selection. */
  private xrSelectionActions(): readonly { id: string; label: string; enabled: boolean }[] {
    const state = this.actionContext?.ui.get();
    if (!state) return [];
    const ids = [
      'edit_duplicate',
      'add_modifier',
      'add_height_range',
      'add_negative_part',
      'split_to_parts',
      'objects_assign_filament',
      'delete_models',
    ];
    const out: { id: string; label: string; enabled: boolean }[] = [];
    for (const id of ids) {
      const action = this.actionRegistry.get(id);
      if (!action) continue;
      const availability = this.actionRegistry.availability(action, 'xr-inspector', state);
      if (availability.state === 'hidden') continue;
      out.push({ id, label: action.label, enabled: availability.state === 'enabled' });
    }
    return out;
  }

  private xrContextLabel(): string {
    const summary = this.canonicalProject.getSummary();
    if (summary.selectedInstanceIds.length === 0) return t('workspace.orcaWorkspace.thisPlate', 'This plate');
    return t('workspace.orcaWorkspace.selection', 'Selection');
  }

  /** Where a long-pinch happened, so a transient surface opens beside it. */
  private xrPinchAnchor: THREE.Vector3 | null = null;

  /** Open the spatial context menu at `point` (P11.2). */
  public openXrContextMenu(point?: THREE.Vector3): void {
    this.xrPinchAnchor = point ? point.clone() : null;
    this.xrShell?.openContextMenu();
  }

  private setXrMode(mode: XrWorkspace) {
    this.xrMode = mode;
    if (this.actionContext) {
      if (mode === 'device' || mode === 'project') {
        // Device and Project are pages on a screen and sheets in a headset —
        // the same content, reached from the same tab, without disturbing what
        // the plate is showing. That is exactly what the flat shell does: its
        // pages leave the mode alone.
        this.openXrSheet(mode === 'device' ? 'xr-device-workspace' : 'xr-project-workspace');
      } else {
        this.closeXrSheet();
        const previewOpen = this.previewSession !== null || this.previewLoading;
        if (mode === 'preview') {
          this.actionContext.setMode('preview');
          if (!previewOpen) this.actionContext.togglePreview();
        } else {
          if (previewOpen) this.actionContext.togglePreview();
          this.actionContext.setMode('prepare');
        }
      }
    }
    this.xrShell?.draw();
  }

  /** Show one page-sized surface. Only ever one at a time. */
  public openXrSheet(id: string): void {
    const card = this.xrCards?.sheet;
    const root = this.sheetRoot;
    if (!card || !root) return;
    if (this.openSheetPage === 'xr-unsaved-project' && id !== this.openSheetPage)
      this.unsavedDecisionResolve?.('cancel');
    this.importDecisionResolve?.(null);
    if (this.openSheetPage === 'xr-project-import' && id !== this.openSheetPage) this.importDecisionResolve?.(null);
    this.openSheetPage = id;
    for (const child of [...root.children]) {
      try {
        root.remove(child);
      } catch {
        /* already detached */
      }
    }
    if (id === 'xr-device-workspace') this.populateXrDeviceWorkspace(root);
    else if (id === 'xr-project-workspace') this.populateXrProjectWorkspace(root);
    else if (id === 'xr-print-submission') this.populateXrPrintSubmission(root);
    else if (id === 'xr-unsaved-project')
      this.xrUi?.renderXrUnsavedProjectDialog(xrBlocksUiAdapter, root, this.unsavedProjectName, (choice) =>
        this.unsavedDecisionResolve?.(choice),
      );
    else if (id === 'xr-project-import' && this.xrImportPreview)
      this.xrUi?.renderXrProjectImportDialog(xrBlocksUiAdapter, root, this.xrImportPreview, (decision) =>
        this.importDecisionResolve?.(decision),
      );
    card.place(null);
    card.show();
  }

  public closeXrSheet(): void {
    const cancelSubmission = this.openSheetPage === 'xr-print-submission' ? this.printSubmissionResolve : null;
    const cancelUnsaved = this.openSheetPage === 'xr-unsaved-project' ? this.unsavedDecisionResolve : null;
    const cancelImport = this.openSheetPage === 'xr-project-import' ? this.importDecisionResolve : null;
    this.openSheetPage = null;
    cancelImport?.(null);
    cancelSubmission?.({ choice: 'cancel' });
    cancelUnsaved?.('cancel');
    this.xrCards?.sheet.hide();
  }

  /** Repaint the open page after an outside change. */
  private refreshXrSheet(): void {
    if (this.openSheetPage) this.openXrSheet(this.openSheetPage);
  }
  /**
   * Calibration parameters as steppers, which is how a headset does numbers.
   *
   * Several actions across this registry are withheld from XR with the same
   * sentence — "no in-headset number entry exists yet" — and that was true. A
   * text field needs a keyboard nobody wants in a headset, but a calibration
   * parameter does not need free text: the pinned definition carries a `step`
   * and a `range`, so the only values worth reaching are the ones a decrement
   * and an increment walk through. Bounds come from the definition rather than
   * from this surface, so a stepper cannot offer a value the compiler would
   * refuse.
   *
   * Choices cycle and booleans toggle for the same reason: the definition
   * enumerates them, so there is nothing to type.
   */
  private addXrCalibrationParameters(root: UIPanel): void {
    const preview = this.calibrationFormPreview;
    if (!preview) return;
    for (const field of preview.fields) {
      if (!field.editable) continue;
      const row = new UIPanel({
        width: '100%',
        paddingLeft: 12,
        paddingRight: 12,
        paddingTop: 8,
        paddingBottom: 8,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        cornerRadius: 9,
        fillColor: '#ffffff08',
      });
      const unit = field.unit ? ` ${field.unit}` : '';
      const value = new UIText(`${field.text}${unit}`, { fontSize: 15, color: '#eef2f6', flexShrink: 0 });
      row.add(new UIText(field.label, { fontSize: 15, color: '#c7ced6', flexGrow: 1, flexShrink: 1 }));
      row.add(this.xrStepButton('−', () => this.stepCalibrationField(field, -1)));
      row.add(value);
      row.add(this.xrStepButton('+', () => this.stepCalibrationField(field, 1)));
      root.add(row);
    }
  }

  /**
   * The active tool's own numbers, drawn on the rail beside the tool.
   *
   * These were withheld from XR because they are typed into a DOM field, and a
   * bounded number does not have to be typed. Only settings whose limits are
   * known are offered — a stepper with no bounds is a text field with extra
   * presses, and would let a headset reach a value the DOM would have refused.
   *
   * The emboss recipe is deliberately absent: its blocker is *text*, not a
   * number, and the keyboard rather than a stepper is what answers it.
   */
  private xrToolSteppers(): readonly XrRailStepper[] {
    const rows: XrRailStepper[] = [];
    const ears = this.getBrimEarSnapshot();
    if (ears.objectId) {
      rows.push({ id: 'brim-ear-radius', label: 'Brim ear radius', value: `${ears.radiusMm}`, unit: 'mm' });
    }
    const svg = this.getSvgPartSnapshot();
    if (svg.active) {
      rows.push({ id: 'svg-depth', label: 'SVG depth', value: `${svg.depthMm}`, unit: 'mm' });
      if (svg.widthMm !== undefined) {
        rows.push({ id: 'svg-width', label: 'SVG width', value: `${svg.widthMm}`, unit: 'mm' });
      }
    }
    return rows;
  }

  /** One press on a rail stepper. Bounds come from the command, never here. */
  private stepXrToolSetting(id: string, direction: 1 | -1): void {
    if (id === 'brim-ear-radius') {
      const ears = this.getBrimEarSnapshot();
      this.setBrimEarRadius(
        Math.min(
          BRIM_EAR_MAX_RADIUS_MM,
          Math.max(BRIM_EAR_MIN_RADIUS_MM, Number((ears.radiusMm + direction * 0.5).toFixed(1))),
        ),
      );
      return;
    }
    const svg = this.getSvgPartSnapshot();
    if (id === 'svg-depth') {
      // Depth is what makes the drawing solid, so it may not reach zero: a
      // zero-depth part is geometry the slicer will silently discard.
      this.setSvgPartSize({ depthMm: Math.min(50, Math.max(0.2, Number((svg.depthMm + direction * 0.2).toFixed(1)))) });
      return;
    }
    if (id === 'svg-width' && svg.widthMm !== undefined) {
      this.setSvgPartSize({ widthMm: Math.min(300, Math.max(1, Number((svg.widthMm + direction).toFixed(1)))) });
    }
  }

  /** The canonical palette, as the rail's paint strip draws it. */
  private xrPaintSwatches(): readonly XrRailSwatch[] {
    if (!(this.tool in PAINT_TOOL_CHANNELS)) return [];
    const swatches: XrRailSwatch[] = [];
    let index = 0;
    for (const entry of this.getPaintPalette().entries) {
      index += 1;
      if (!entry.filamentId || !entry.selectable) continue;
      swatches.push({
        id: String(entry.filamentId),
        label: String(index),
        color: entry.displayColor,
        selected: entry.filamentId === this.paintFilamentId,
      });
    }
    return swatches;
  }

  /**
   * The wave-overhang card's read and commit path; installed by the composition
   * root, which hands the flat card the same port, so a press in the headset is
   * the same canonical command a click is on the screen.
   */
  private waveOverhangsPort: WaveOverhangsPort | null = null;
  private unsubscribeWaveOverhangs: (() => void) | null = null;

  public setWaveOverhangsPort(port: WaveOverhangsPort | null): void {
    this.unsubscribeWaveOverhangs?.();
    this.waveOverhangsPort = port;
    // An edit from the flat card has to show in an open headset panel; nothing
    // else redraws it, and a panel showing a value the project no longer holds
    // is worse than a hitch.
    this.unsubscribeWaveOverhangs = port?.subscribe?.(() => this.redrawXrWaveOverhangs()) ?? null;
    this.redrawXrWaveOverhangs();
  }

  /** Rebuild the inspector only while it shows the wave panel; nothing else on it changed. */
  private redrawXrWaveOverhangs(): void {
    if (this.xrShell?.state.activePanel === 'wave-overhangs') this.xrShell.draw('inspector');
  }

  private applyXrWaveOverhangs(next: Record<string, unknown>, basis: WaveOverhangsProjectSnapshot): void {
    const port = this.waveOverhangsPort;
    if (!port) return;
    // A commit changes the canonical project, and the subscription installed
    // with the port redraws the panel. A refused one changes nothing, so the
    // panel is redrawn here to show the value the project still holds.
    const refused = (error: unknown) => {
      port.onError?.(error);
      this.xrShell?.state.setWaveError(error instanceof Error ? error.message : String(error));
      this.redrawXrWaveOverhangs();
    };
    const committed = () => {
      if (!port.subscribe) this.redrawXrWaveOverhangs();
    };
    try {
      const result = port.apply(next, basis);
      if (result instanceof Promise) void result.then(committed, refused);
      else committed();
    } catch (error) {
      refused(error);
    }
  }

  /** The scoped-settings engine; installed by the shell that owns the catalog. */
  private scopedSettingsPort: ScopedStepperSurface | null = null;
  private xrScopedValueTexts: ReadonlyMap<string, { node: UIText; unit: string }> = new Map();
  private xrScopedSignature = '';

  public setScopedSettingsPort(port: ScopedStepperSurface | null): void {
    this.scopedSettingsPort = port;
    this.refreshXrScopedSettings();
  }

  /** The rows the headset is showing; the automation seam an e2e run drives. */
  public getScopedSettingsView(): ScopedStepperView | null {
    return this.scopedSettingsPort?.getView() ?? null;
  }

  /** Edit a named node, the way selecting a model does; the automation seam. */
  public selectScopedSettingsTarget(targetId: string): void {
    this.scopedSettingsPort?.selectTarget(targetId);
  }

  /** One press, addressed the way the rendered row addresses it. */
  public stepScopedSetting(fieldId: string, direction: 1 | -1): void {
    this.scopedSettingsPort?.step(fieldId, direction);
  }

  /**
   * Bring the open panel up to date after a press or an outside edit.
   *
   * A press changes one number, and rebuilding forty rows of spatial panels to
   * show it costs a visible hitch — so the common case writes the new text into
   * the row that already exists. The panel is rebuilt only when the *shape*
   * changed: a different node, a different row set, a message that appeared.
   */
  public refreshXrScopedSettings(): void {
    this.xrShell?.draw();
  }

  // ---- Easy-Release Support Interface (Phase 3 Item 17) ------------------
  private passivePrinterSlots: readonly SupportInterfaceExternalSlot[] = [];
  private printerSessionGeneration = 0;
  private supportInterfaceReport: SupportInterfacePlanReport = PLANNER_UNAVAILABLE_SUPPORT_REPORT;
  private supportInterfaceBusy = false;
  private supportInterfaceRefreshToken = 0;
  private supportInterfaceCatalogSynced = false;
  private readonly supportInterfaceListeners = new Set<() => void>();
  private inFlightPrinterVerify: Promise<readonly SupportInterfaceExternalSlot[] | null> | null = null;
  private supportInterfacePortInstance: SupportInterfacePort | null = null;

  /**
   * Feed a passive Moonraker slot snapshot for read-only Easy-Release evaluation.
   * Never mutates canonical `ProjectState`.
   */
  public setPassivePrinterFilamentSlots(slots: readonly SupportInterfaceExternalSlot[]): void {
    this.passivePrinterSlots = Object.freeze([...slots]);
    void this.refreshSupportInterfaceEvaluation();
  }

  /**
   * Bump the printer connection generation on disconnect/host switch so any
   * in-flight click-time verification aborts cleanly without mutating.
   */
  public bumpPrinterSessionGeneration(): void {
    this.printerSessionGeneration += 1;
    this.passivePrinterSlots = [];
    void this.refreshSupportInterfaceEvaluation();
  }

  private async syncCatalogToProjectCore(): Promise<void> {
    if (this.disposed) return;
    const raw = this.catalog.rawCatalog;
    if (raw === undefined) return;
    try {
      const composed = this.catalog.compose ? this.catalog.compose(raw) : raw;
      const bytes = new TextEncoder().encode(JSON.stringify(composed));
      const ok = await this.canonicalProject.loadProfileCatalogBytes(bytes);
      if (ok && !this.disposed) {
        this.supportInterfaceCatalogSynced = true;
        void this.refreshSupportInterfaceEvaluation();
      }
    } catch {
      // Non-fatal: in-project candidates still work even if catalog sync fails.
    }
  }

  private emitSupportInterfaceChange(): void {
    for (const listener of this.supportInterfaceListeners) {
      try {
        listener();
      } catch {
        // Ignore broken UI subscribers.
      }
    }
    if (this.xrShell?.state.activePanel === 'settings') {
      this.xrShell.draw('inspector');
    }
  }

  public async refreshSupportInterfaceEvaluation(): Promise<SupportInterfacePlanReport> {
    if (this.disposed) return this.supportInterfaceReport;
    const token = ++this.supportInterfaceRefreshToken;
    try {
      const report = await this.canonicalProject.evaluateSupportInterface({
        plateId: this.activePlateId,
        externalSlots: this.passivePrinterSlots,
      });
      if (token !== this.supportInterfaceRefreshToken || this.disposed) return this.supportInterfaceReport;
      this.supportInterfaceReport = report;
      this.emitSupportInterfaceChange();
      return report;
    } catch {
      return this.supportInterfaceReport;
    }
  }

  private isStandardSupportsEnabledOnProject(): boolean {
    try {
      const snapshot = this.getProjectSettingsOverrideSnapshot();
      const raw = snapshot.overrides['enable_support'] ?? snapshot.inheritedConfig['enable_support'];
      return raw === true || raw === 1 || raw === '1' || raw === 'true';
    } catch {
      return false;
    }
  }

  private async fetchVerifiedPrinterSlots(timeoutMs = 2500): Promise<readonly SupportInterfaceExternalSlot[] | null> {
    if (!this.onRequestPrinterFilamentQuery) return null;
    if (this.inFlightPrinterVerify) return this.inFlightPrinterVerify;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let task: Promise<readonly SupportInterfaceExternalSlot[] | null> | null = null;
    task = (async (): Promise<readonly SupportInterfaceExternalSlot[] | null> => {
      try {
        const result = await Promise.race([
          this.onRequestPrinterFilamentQuery!(controller.signal),
          new Promise<null>((resolve) => {
            controller.signal.addEventListener('abort', () => resolve(null), { once: true });
          }),
        ]);
        return result && result.length > 0 ? result : null;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
        if (this.inFlightPrinterVerify === task) this.inFlightPrinterVerify = null;
      }
    })();
    this.inFlightPrinterVerify = task;
    return task;
  }

  private describeSupportInterfaceRefusal(reasonCode: string): string {
    switch (reasonCode) {
      case 'PlannerUnavailable':
        return t(
          'workspace.supportInterface.refusedPlannerUnavailable',
          'Easy-release support interface requires the Rust project core.',
        );
      case 'EmptyPlate':
        return t('workspace.supportInterface.refusedEmptyPlate', 'Add a model to the plate first.');
      case 'UnsupportedHardware':
        return t(
          'workspace.supportInterface.refusedUnsupportedHardware',
          'Easy-release support interface requires a multi-head toolchanger printer.',
        );
      case 'NoCompatibleCandidate':
        return t(
          'workspace.supportInterface.refusedNoCandidate',
          'No compatible easy-release support material is loaded for this model.',
        );
      case 'PresetUnmatched':
        return t(
          'workspace.supportInterface.refusedPresetUnmatched',
          'No matching filament preset was found for the selected printer head.',
        );
      case 'WipeTowerNoSpace':
        return t(
          'workspace.supportInterface.refusedWipeTowerNoSpace',
          'Not enough free build-plate space to place the prime tower safely. Move or remove a part and try again.',
        );
      default:
        return t(
          'workspace.supportInterface.refusedGeneric',
          'Could not apply easy-release support interface ({reason}).',
          {
            reason: reasonCode,
          },
        );
    }
  }

  public async applySupportInterface(options?: {
    readonly plateId?: string;
    readonly candidateSlot?: number;
    readonly polymerFamily?: string;
    readonly targetObjectId?: string;
  }): Promise<boolean> {
    if (this.disposed) return false;
    this.supportInterfaceBusy = true;
    this.emitSupportInterfaceChange();
    const sessionGen = this.printerSessionGeneration;
    try {
      if (!this.supportInterfaceCatalogSynced) {
        await this.syncCatalogToProjectCore();
      }
      const guard = this.canonicalProject.captureSessionGuard();
      const verifiedSlots = await this.fetchVerifiedPrinterSlots(2500);
      if (this.disposed) return false;
      if (this.printerSessionGeneration !== sessionGen) {
        this.onDiagnosticEvent?.(
          'warning',
          'support_interface.drift_detected',
          'Printer connection changed during support interface verification.',
          { selectedHead: options?.candidateSlot },
        );
        this.setStatus(
          t(
            'workspace.supportInterface.printerDrift',
            'Printer connection changed while checking loaded spools. Please try again.',
          ),
        );
        return false;
      }
      if (verifiedSlots) {
        this.passivePrinterSlots = Object.freeze([...verifiedSlots]);
      }
      const reply = await this.canonicalProject.planApplySupportInterface({
        plateId: options?.plateId ?? this.activePlateId,
        externalSlots: this.passivePrinterSlots,
        candidateSlot: options?.candidateSlot,
        polymerFamily: options?.polymerFamily,
        targetObjectId: options?.targetObjectId,
      });
      this.supportInterfaceReport = reply.report;
      this.onDiagnosticEvent?.(
        'info',
        'support_interface.plan',
        `Planned easy-release support interface (${reply.kind}).`,
        {
          kind: reply.kind,
          status: reply.report.status,
          selectedHead:
            reply.kind === 'planned' ? (reply.confirmSlot ?? options?.candidateSlot) : options?.candidateSlot,
          requiresPrinterConfirm: reply.kind === 'planned' ? reply.requiresPrinterConfirm : false,
        },
      );
      if (reply.kind === 'refused') {
        if (reply.reasonCode === 'PresetUnmatched') {
          this.onDiagnosticEvent?.(
            'warning',
            'support_interface.slot_adopt_failed',
            'Failed to adopt printer spool for easy-release support interface.',
            { reasonCode: reply.reasonCode, selectedHead: options?.candidateSlot },
          );
        }
        this.setStatus(this.describeSupportInterfaceRefusal(reply.reasonCode));
        return false;
      }
      if (reply.kind !== 'planned' || reply.commands.length === 0) {
        return false;
      }
      const result = await this.canonicalProject.executeSupportInterfaceBatch(reply.commands, reply.undoLabel, {
        guard,
      });
      this.onDiagnosticEvent?.('info', 'support_interface.apply', 'Applied easy-release support interface batch.', {
        changed: result.changed,
        commandCount: reply.commands.length,
        selectedHead: reply.confirmSlot ?? options?.candidateSlot,
      });
      if (result.changed) {
        this.refreshPaintOverlays();
        this.recomputePreflight();
        this.onProfileChanged?.();
      }
      await this.refreshSupportInterfaceEvaluation();
      this.setStatus(
        t(
          'workspace.supportInterface.applied',
          'Easy-release support interface enabled. Undo restores all changed settings in one step.',
        ),
      );
      return true;
    } catch (error) {
      this.setStatus(
        t('workspace.supportInterface.applyFailed', 'Easy-release support interface failed: {reason}', {
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
      return false;
    } finally {
      this.supportInterfaceBusy = false;
      this.emitSupportInterfaceChange();
    }
  }

  public async clearSupportInterface(options?: {
    readonly plateId?: string;
    readonly keepStandardSupports?: boolean;
  }): Promise<boolean> {
    if (this.disposed) return false;
    const keepStandardSupports = options?.keepStandardSupports ?? false;
    this.supportInterfaceBusy = true;
    this.emitSupportInterfaceChange();
    try {
      const reply = await this.canonicalProject.planClearSupportInterface({
        plateId: options?.plateId ?? this.activePlateId,
        keepStandardSupports,
      });
      this.supportInterfaceReport = reply.report;
      if (reply.kind === 'refused') {
        this.setStatus(this.describeSupportInterfaceRefusal(reply.reasonCode));
        return false;
      }
      if (reply.kind === 'planned' && reply.commands.length > 0) {
        const result = await this.canonicalProject.executeSupportInterfaceBatch(reply.commands, reply.undoLabel);
        this.onDiagnosticEvent?.('info', 'support_interface.clear', 'Cleared easy-release support interface.', {
          keepStandardSupports,
          changed: result.changed,
          commandCount: reply.commands.length,
        });
        if (result.changed) {
          this.refreshPaintOverlays();
          this.recomputePreflight();
          this.onProfileChanged?.();
        }
      } else if (keepStandardSupports && !this.isStandardSupportsEnabledOnProject()) {
        const snap = this.getProjectSettingsOverrideSnapshot();
        await this.applyProjectSettingsOverrides(
          snap.inheritedConfig as unknown as Readonly<ConfigMap>,
          { ...(snap.overrides as unknown as Readonly<ConfigMap>), enable_support: '1' },
          { sourceRevision: snap.sourceRevision, sourceHash: snap.sourceHash },
        );
      } else if (!keepStandardSupports && this.isStandardSupportsEnabledOnProject()) {
        const snap = this.getProjectSettingsOverrideSnapshot();
        await this.applyProjectSettingsOverrides(
          snap.inheritedConfig as unknown as Readonly<ConfigMap>,
          { ...(snap.overrides as unknown as Readonly<ConfigMap>), enable_support: '0' },
          { sourceRevision: snap.sourceRevision, sourceHash: snap.sourceHash },
        );
      }
      await this.refreshSupportInterfaceEvaluation();
      this.setStatus(
        keepStandardSupports
          ? t('workspace.supportInterface.switchedStandard', 'Switched to standard supports.')
          : t('workspace.supportInterface.turnedOff', 'Supports turned off.'),
      );
      return true;
    } catch (error) {
      this.setStatus(
        t('workspace.supportInterface.clearFailed', 'Could not update support settings: {reason}', {
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
      return false;
    } finally {
      this.supportInterfaceBusy = false;
      this.emitSupportInterfaceChange();
    }
  }

  public async fixSupportInterfaceConflict(code: string): Promise<boolean> {
    if (this.disposed) return false;
    try {
      if (code === 'RaftWeldConflict') {
        const snap = this.getProjectSettingsOverrideSnapshot();
        await this.applyProjectSettingsOverrides(
          snap.inheritedConfig as unknown as Readonly<ConfigMap>,
          { ...(snap.overrides as unknown as Readonly<ConfigMap>), raft_layers: '0' },
          { sourceRevision: snap.sourceRevision, sourceHash: snap.sourceHash },
        );
        await this.refreshSupportInterfaceEvaluation();
        return true;
      }
      if (code === 'WaveOverhangsConflict') {
        const snap = this.getProjectSettingsOverrideSnapshot();
        await this.applyProjectSettingsOverrides(
          snap.inheritedConfig as unknown as Readonly<ConfigMap>,
          { ...(snap.overrides as unknown as Readonly<ConfigMap>), wave_overhangs: '0' },
          { sourceRevision: snap.sourceRevision, sourceHash: snap.sourceHash },
        );
        await this.refreshSupportInterfaceEvaluation();
        return true;
      }
      if (code === 'MissingWipeTower') {
        return this.applySupportInterface();
      }
      if (code === 'UnsupportedHardwareConflict') {
        return this.clearSupportInterface({ keepStandardSupports: true });
      }
      // SamePolymerZeroGap / ZeroInterfaceLayersWeld: prefer re-applying a compatible material, else switch to Standard.
      const hasCandidate = this.supportInterfaceReport.groups.some((group) =>
        group.candidates.some(
          (candidate) => !candidate.blockedReasonCode && (candidate.source === 'inProject' || candidate.adoptable),
        ),
      );
      return hasCandidate ? this.applySupportInterface() : this.clearSupportInterface({ keepStandardSupports: true });
    } catch (error) {
      this.setStatus(
        t('workspace.supportInterface.fixFailed', 'Could not fix support conflict: {reason}', {
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
      return false;
    }
  }

  public getSupportInterfacePort(): SupportInterfacePort {
    this.supportInterfacePortInstance ??= {
      getReport: () => this.supportInterfaceReport,
      isBusy: () => this.supportInterfaceBusy,
      isStandardSupportsEnabled: () => this.isStandardSupportsEnabledOnProject(),
      subscribe: (listener) => {
        this.supportInterfaceListeners.add(listener);
        return () => {
          this.supportInterfaceListeners.delete(listener);
        };
      },
      refresh: () => this.refreshSupportInterfaceEvaluation(),
      setSupportsOff: () => this.clearSupportInterface({ keepStandardSupports: false }),
      setStandardSupports: () => this.clearSupportInterface({ keepStandardSupports: true }),
      applyEasyRelease: (opts) => this.applySupportInterface(opts),
      fixConflict: (code) => this.fixSupportInterfaceConflict(code),
    };
    return this.supportInterfacePortInstance;
  }

  // ---- Short Prime Tower (No Sparse Layers) -------------------------------
  private shortPrimeTowerEvaluation: ShortPrimeTowerEvaluation | null = null;
  private readonly shortPrimeTowerEvaluationsByPlate = new Map<PlateId, ShortPrimeTowerEvaluation>();
  private shortPrimeTowerBusy = false;
  private shortPrimeTowerRefreshToken = 0;
  private shortPrimeTowerExcludedCorners: WipeTowerBiasWire[] = [];
  private shortPrimeTowerLastFailure: ShortPrimeTowerVerification | null = null;
  private readonly shortPrimeTowerListeners = new Set<() => void>();
  private shortPrimeTowerPortInstance: ShortPrimeTowerPort | null = null;

  private emitShortPrimeTowerChange(): void {
    for (const listener of this.shortPrimeTowerListeners) {
      try {
        listener();
      } catch {
        // Ignore broken UI subscribers.
      }
    }
    if (this.xrShell?.state.activePanel === 'settings') {
      this.xrShell.draw('inspector');
    }
  }

  public async refreshShortPrimeTowerEvaluation(plateId?: PlateId): Promise<ShortPrimeTowerEvaluation> {
    const targetPlateId = plateId ?? this.activePlateId;
    if (this.disposed) {
      return this.shortPrimeTowerEvaluation ?? fallbackEvaluation(targetPlateId);
    }
    const token = ++this.shortPrimeTowerRefreshToken;
    try {
      const evaluation = await this.canonicalProject.evaluateShortPrimeTower({
        plateId: targetPlateId,
        excludedCorners: [],
      });
      if (this.disposed) return evaluation;
      this.shortPrimeTowerEvaluationsByPlate.set(targetPlateId, evaluation);
      if (targetPlateId === this.activePlateId && token === this.shortPrimeTowerRefreshToken) {
        this.shortPrimeTowerEvaluation = evaluation;
        this.rebuildWipeTowerGhost();
        this.recomputePreflight();
        this.emitShortPrimeTowerChange();
      }
      return evaluation;
    } catch {
      return this.shortPrimeTowerEvaluation ?? fallbackEvaluation(targetPlateId);
    }
  }

  public async applyShortPrimeTower(options?: {
    readonly plateId?: string;
    readonly excludedCorners?: readonly WipeTowerBiasWire[];
  }): Promise<ShortPrimeTowerActionOutcome> {
    const targetPlateId = (options?.plateId ?? this.activePlateId) as PlateId;
    if (this.disposed) {
      return { ok: false, evaluation: fallbackEvaluation(targetPlateId), reasonCode: 'disposed' };
    }
    this.shortPrimeTowerBusy = true;
    this.emitShortPrimeTowerChange();
    try {
      const guard = this.canonicalProject.captureSessionGuard();
      const snapshot = this.canonicalProject.getProjectSnapshot();
      const reply = await this.canonicalProject.planEnableShortPrimeTower({
        plateId: targetPlateId,
        guard: { sourceRevision: snapshot.revision, sourceHash: snapshot.hash },
        excludedCorners: options?.excludedCorners ?? [],
      });
      this.shortPrimeTowerEvaluationsByPlate.set(targetPlateId, reply.evaluation);
      if (targetPlateId === this.activePlateId) {
        this.shortPrimeTowerEvaluation = reply.evaluation;
      }
      if (reply.kind === 'refused') {
        this.setStatus(
          t('workspace.shortPrimeTower.refused', 'Short Prime Tower cannot be enabled ({reason}).', {
            reason: reply.code,
          }),
        );
        return { ok: false, evaluation: reply.evaluation, reasonCode: reply.code };
      }
      if (reply.kind === 'plan' && reply.commands.length > 0) {
        const result = await this.canonicalProject.executeSupportInterfaceBatch(
          reply.commands as Parameters<CanonicalWorkspaceController['executeSupportInterfaceBatch']>[0],
          reply.undoLabel,
          { guard },
        );
        if (result.changed) {
          this.shortPrimeTowerLastFailure = null;
          this.canonicalProject.setShortTowerWitness(targetPlateId, undefined);
          this.rebuildWipeTowerGhost();
          this.recomputePreflight();
          this.onProfileChanged?.();
        }
      }
      const latest = await this.refreshShortPrimeTowerEvaluation(targetPlateId);
      this.setStatus(
        t(
          'workspace.shortPrimeTower.enabled',
          'Short Prime Tower enabled with verified printhead and gantry clearance. Undo restores all changes in one step.',
        ),
      );
      return { ok: true, evaluation: latest };
    } catch (error) {
      this.setStatus(
        t('workspace.shortPrimeTower.enableFailed', 'Short Prime Tower failed: {reason}', {
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
      return {
        ok: false,
        evaluation: this.shortPrimeTowerEvaluation ?? fallbackEvaluation(targetPlateId),
        reasonCode: 'error',
      };
    } finally {
      this.shortPrimeTowerBusy = false;
      this.emitShortPrimeTowerChange();
    }
  }

  public async disableShortPrimeTower(options?: { readonly plateId?: string }): Promise<ShortPrimeTowerActionOutcome> {
    const targetPlateId = (options?.plateId ?? this.activePlateId) as PlateId;
    if (this.disposed) {
      return { ok: false, evaluation: fallbackEvaluation(targetPlateId), reasonCode: 'disposed' };
    }
    this.shortPrimeTowerBusy = true;
    this.emitShortPrimeTowerChange();
    try {
      const guard = this.canonicalProject.captureSessionGuard();
      const snapshot = this.canonicalProject.getProjectSnapshot();
      const reply = await this.canonicalProject.planDisableShortPrimeTower({
        plateId: targetPlateId,
        guard: { sourceRevision: snapshot.revision, sourceHash: snapshot.hash },
      });
      this.shortPrimeTowerEvaluationsByPlate.set(targetPlateId, reply.evaluation);
      if (targetPlateId === this.activePlateId) {
        this.shortPrimeTowerEvaluation = reply.evaluation;
      }
      if (reply.kind === 'refused') {
        return { ok: false, evaluation: reply.evaluation, reasonCode: reply.code };
      }
      if (reply.kind === 'plan' && reply.commands.length > 0) {
        await this.canonicalProject.executeSupportInterfaceBatch(
          reply.commands as Parameters<CanonicalWorkspaceController['executeSupportInterfaceBatch']>[0],
          reply.undoLabel,
          { guard },
        );
      }
      this.shortPrimeTowerExcludedCorners = [];
      this.shortPrimeTowerLastFailure = null;
      this.canonicalProject.setShortTowerWitness(targetPlateId, undefined);
      this.rebuildWipeTowerGhost();
      this.recomputePreflight();
      const latest = await this.refreshShortPrimeTowerEvaluation(targetPlateId);
      this.setStatus(t('workspace.shortPrimeTower.disabled', 'Switched back to a full-height prime tower.'));
      return { ok: true, evaluation: latest };
    } catch (error) {
      this.setStatus(
        t('workspace.shortPrimeTower.disableFailed', 'Could not disable Short Prime Tower: {reason}', {
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
      return {
        ok: false,
        evaluation: this.shortPrimeTowerEvaluation ?? fallbackEvaluation(targetPlateId),
        reasonCode: 'error',
      };
    } finally {
      this.shortPrimeTowerBusy = false;
      this.emitShortPrimeTowerChange();
    }
  }

  public async retryShortPrimeTowerAnotherCorner(): Promise<boolean> {
    const snapshot = this.canonicalProject.getProjectSnapshot();
    const plate = snapshot.state.plates.find((candidate) => candidate.id === this.activePlateId);
    const env = this.shortPrimeTowerEvaluation?.envelope;
    if (plate?.wipeTower && env) {
      const currentCorner = cornerOfTowerPosition(env.bedRectMm, plate.wipeTower.positionMm);
      if (
        !this.shortPrimeTowerExcludedCorners.includes(currentCorner) &&
        this.shortPrimeTowerExcludedCorners.length < 4
      ) {
        this.shortPrimeTowerExcludedCorners = [...this.shortPrimeTowerExcludedCorners, currentCorner];
      }
    }
    const outcome = await this.applyShortPrimeTower({
      plateId: this.activePlateId,
      excludedCorners: this.shortPrimeTowerExcludedCorners,
    });
    if (!outcome.ok) return false;
    await this.sliceNow();
    return true;
  }

  public focusShortTowerWitness(): void {
    const blockingId = this.shortPrimeTowerEvaluation?.blockingObjectIds[0];
    if (blockingId) {
      void this.revealObjectsTreeEntity({ kind: 'object', id: blockingId as ObjectId });
      return;
    }
    void this.revealObjectsTreeEntity({ kind: 'plate', id: this.activePlateId });
  }

  public getShortPrimeTowerPort(): ShortPrimeTowerPort {
    this.shortPrimeTowerPortInstance ??= {
      getEvaluation: () => this.shortPrimeTowerEvaluation,
      getLastVerificationFailure: () => this.shortPrimeTowerLastFailure,
      getBlockingObjectLabel: (objectId: string) => {
        const snap = this.canonicalProject.getProjectSnapshot();
        for (const plate of snap.state.plates) {
          const obj = plate.objects.find((candidate) => candidate.id === objectId);
          if (obj) return obj.name;
        }
        return undefined;
      },
      isBusy: () => this.shortPrimeTowerBusy,
      subscribe: (listener) => {
        this.shortPrimeTowerListeners.add(listener);
        return () => {
          this.shortPrimeTowerListeners.delete(listener);
        };
      },
      refresh: () => this.refreshShortPrimeTowerEvaluation(),
      enable: (opts) => this.applyShortPrimeTower(opts),
      disable: () => this.disableShortPrimeTower(),
      retryAnotherCornerAndReslice: () => this.retryShortPrimeTowerAnotherCorner(),
      showCollision: () => this.focusShortTowerWitness(),
    };
    return this.shortPrimeTowerPortInstance;
  }

  private xrStepButton(label: string, onPress: () => void): UIPanel {
    const button = new UIPanel({
      paddingLeft: 14,
      paddingRight: 14,
      paddingTop: 6,
      paddingBottom: 6,
      cornerRadius: 8,
      fillColor: '#ffffff14',
      flexShrink: 0,
      onClick: () => {
        onPress();
        return true;
      },
      onHoverEnter: () => button.setFillColor('#ffffff28'),
      onHoverExit: () => button.setFillColor('#ffffff14'),
    });
    button.add(new UIText(label, { fontSize: 17, color: '#eef2f6' }));
    return button;
  }

  /** The form the XR surface renders; set by the shell that owns the catalog. */
  private calibrationFormPreview: CalibrationFormPreview | null = null;

  public setCalibrationFormPreview(preview: CalibrationFormPreview | null): void {
    this.calibrationFormPreview = preview;
  }

  /** One press of a stepper; the arithmetic lives with the form it edits. */
  private stepCalibrationField(field: CalibrationFormField, direction: 1 | -1): void {
    const next = stepCalibrationValue(field, direction);
    if (next !== null) this.setCalibrationParameter(field.key, next);
    // Re-render the open section so the value beside the stepper is the value
    // that was just set. Without this the number lags a press behind, which
    // reads as the control not working.
    this.xrShell?.draw();
  }

  private populateXrDeviceWorkspace(root: UIPanel): void {
    const xrUi = this.xrUi;
    if (!xrUi) return;
    // The printer's guarded lifecycle controls and the machine's active
    // profiles lead the page: both are about the machine, and both used to
    // float as cards of their own competing with the inspector for the same
    // arc of the operator's field of view.
    this.buildXrPrinterStatusPanel(root);
    this.buildXrProfilePanel(root);
    const statusData = this.onReadPrinterStatus?.();
    const summary = statusData?.summary;
    const telemetry = {
      hotendTempC: 0,
      hotendTargetC: 0,
      bedTempC: 0,
      bedTargetC: 0,
      state: (summary?.tone === 'active'
        ? 'printing'
        : summary?.tone === 'attention'
          ? 'paused'
          : summary?.tone === 'danger'
            ? 'error'
            : 'idle') as any,
      stateMessage: summary?.headline,
      progressPercent: typeof summary?.progress === 'number' ? Math.round(summary.progress * 100) : undefined,
    };

    xrUi.renderXrDeviceWorkspace(xrBlocksUiAdapter, root, {
      printerName: this.profile?.displayName ?? 'Snapmaker U1',
      telemetry,
      onPausePrint: () => {
        void this.controlPrintJob('pause');
      },
      onResumePrint: () => {
        void this.controlPrintJob('resume');
      },
      onCancelPrint: () => {
        void this.controlPrintJob('cancel');
      },
      onEmergencyStop: () => {
        void this.controlPrintJob('emergency-stop');
      },
      onClose: () => {
        this.refreshXrSheet();
      },
    });
  }

  private populateXrProjectWorkspace(root: UIPanel): void {
    const xrUi = this.xrUi;
    if (!xrUi) return;
    // `calib_configure` needs a *value*, and a menu row cannot supply one; the
    // steppers are that missing half, and they belong beside the workflow grid
    // that runs them.
    this.addXrCalibrationParameters(root);
    const summary = this.canonicalProject.getSummary();
    const recents = recentProjectsStore.list().map((r) => ({
      name: r.name,
      modelCount: r.modelCount ?? 1,
      modifiedDate: r.openedAt ? new Date(r.openedAt).toLocaleDateString() : 'Recent',
    }));

    xrUi.renderXrProjectWorkspace(xrBlocksUiAdapter, root, {
      projectName: summary.projectName,
      plateCount: summary.plates.length,
      modelCount: summary.objectCount,
      isDirty: summary.dirty,
      recentProjects: recents,
      recoverySessions: this.recoverySessions,
      recoveryStatus: this.recoveryStatus,
      onRecoveryOperation: (operation, id) => {
        if (!this.actionContext) return;
        const actionId =
          operation === 'recover'
            ? 'file_recover_project'
            : operation === 'download'
              ? 'file_download_recovery'
              : 'file_discard_recovery';
        void this.actionRegistry
          .invoke(actionId, 'xr-inspector', this.actionContext, this.actionContext.ui.get(), { recoverySessionId: id })
          .catch((error) => this.setStatus(String(error instanceof Error ? error.message : error)));
      },
      onOpenProject: () => {
        if (this.actionContext) {
          const action = this.actionRegistry.get('file_open_project');
          if (action)
            void this.actionRegistry.invoke(action, 'xr-menu', this.actionContext, this.actionContext.ui.get());
        }
      },
      onSaveProject: () => {
        if (this.actionContext) {
          const action = this.actionRegistry.get('file_save_project');
          if (action)
            void this.actionRegistry.invoke(action, 'xr-menu', this.actionContext, this.actionContext.ui.get());
        }
      },
      onExport3mf: () => {
        if (this.actionContext) {
          const action = this.actionRegistry.get('file_export_3mf');
          if (action)
            void this.actionRegistry.invoke(action, 'xr-menu', this.actionContext, this.actionContext.ui.get());
        }
      },
      onSelectCalibrationWorkflow: (workflowId) => {
        if (this.actionContext) {
          const action = this.actionRegistry.get(workflowId);
          if (action) {
            void this.actionRegistry.invoke(action, 'xr-menu', this.actionContext, this.actionContext.ui.get());
            this.refreshXrSheet();
          }
        }
      },
      onClose: () => {
        this.refreshXrSheet();
      },
    });
  }

  private printSubmissionResolve: ((decision: PrintWorkflowDecision) => void) | null = null;
  private unsavedDecisionResolve: ((decision: UnsavedProjectDecision) => void) | null = null;
  private unsavedProjectName = '';

  public async askXrUnsavedProjectDecision(projectName: string, signal?: AbortSignal): Promise<UnsavedProjectDecision> {
    if (signal?.aborted || this.disposed) return 'cancel';
    this.unsavedDecisionResolve?.('cancel');
    await this.loadImmersiveShell();
    if (signal?.aborted || this.disposed || !this.xrCards?.sheet) return 'cancel';
    this.unsavedProjectName = projectName;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (choice: UnsavedProjectDecision) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', cancel);
        this.unsavedDecisionResolve = null;
        this.closeXrSheet();
        resolve(choice);
      };
      const cancel = () => finish('cancel');
      this.unsavedDecisionResolve = finish;
      signal?.addEventListener('abort', cancel, { once: true });
      this.openXrSheet('xr-unsaved-project');
    });
  }
  private importDecisionResolve: ((decision: ImportCommitConfirmation | null) => void) | null = null;
  private xrImportPreview?: ProjectImportPreview;

  private async askXrProjectImport(
    preview: ProjectImportPreview,
    signal?: AbortSignal,
  ): Promise<ImportCommitConfirmation | null> {
    if (signal?.aborted || this.disposed) return null;
    this.importDecisionResolve?.(null);
    await this.loadImmersiveShell();
    if (signal?.aborted || this.disposed || !this.xrCards?.sheet) return null;
    this.xrImportPreview = preview;
    return new Promise((resolve) => {
      let settled = false;
      const finish = (decision: ImportCommitConfirmation | null) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', cancel);
        this.importDecisionResolve = null;
        this.xrImportPreview = undefined;
        this.closeXrSheet();
        resolve(decision);
      };
      const cancel = () => finish(null);
      this.importDecisionResolve = finish;
      signal?.addEventListener('abort', cancel, { once: true });
      this.openXrSheet('xr-project-import');
    });
  }

  private xrStartOptions = new Set<PrintStartOptionId>();
  private xrOverwrite = false;
  private pendingPrintInput: PrintWorkflowConfirmation | null = null;

  public async askXrPrintSubmission(
    input: PrintWorkflowConfirmation,
    signal?: AbortSignal,
  ): Promise<PrintWorkflowDecision> {
    if (signal?.aborted) return { choice: 'cancel' };
    this.pendingPrintInput = input;
    this.xrStartOptions.clear();
    this.xrOverwrite = false;
    await this.loadImmersiveShell();
    if (signal?.aborted) {
      this.pendingPrintInput = null;
      return { choice: 'cancel' };
    }
    return new Promise((resolve) => {
      let finished = false;
      const finish = (decision: PrintWorkflowDecision) => {
        if (finished) return;
        finished = true;
        signal?.removeEventListener('abort', onAbort);
        this.printSubmissionResolve = null;
        this.pendingPrintInput = null;
        this.closeXrSheet();
        resolve(decision);
      };
      const onAbort = () => finish({ choice: 'cancel' });
      this.printSubmissionResolve = finish;
      signal?.addEventListener('abort', onAbort, { once: true });
      this.openXrSheet('xr-print-submission');
    });
  }

  private populateXrPrintSubmission(root: UIPanel): void {
    const xrUi = this.xrUi;
    if (!xrUi) return;
    const input = this.pendingPrintInput;
    if (!input) return;

    // No fabricated slot map. This used to hand the sheet a single invented
    // "Extruder T1 / PLA / #ff6d00" row whenever any tool summary existed,
    // which drew a confident mapping for a machine nobody had asked. The
    // summary the send confirmation actually computed is shown instead, and a
    // real per-tool map can be passed the day the input carries one.
    const toolSlots: never[] = [];

    const startOptions = input.startOptions;
    xrUi.renderXrPrintSubmissionDialog(xrBlocksUiAdapter, root, {
      storedFile: input.mode === 'stored',
      startOptions: startOptions.map((option) => ({
        id: option.id,
        label: option.label,
        // Available: what it will do. Unavailable: the printer's own reason.
        detail: option.available ? option.detail : option.reason,
        available: option.available,
        enabled: this.xrStartOptions.has(option.id),
      })),
      onToggleStartOption: (requestedId: string) => {
        const option = input.startOptions.find((option) => option.id === requestedId && option.available);
        if (!option) return;
        const id = option.id;
        if (this.xrStartOptions.has(id)) this.xrStartOptions.delete(id);
        else this.xrStartOptions.add(id);
        this.refreshXrSheet();
      },
      printerName: input.endpointLabel,
      availablePrinters: [input.endpointLabel],
      filename: this.xrOverwrite ? input.overwrite.filename : input.filename,
      overwriteLabel: input.mode === 'stored' ? undefined : printOverwriteLabel(input.overwrite),
      overwriteAllowed: input.overwrite.allowed,
      overwriteEnabled: this.xrOverwrite,
      onToggleOverwrite: () => {
        if (!input.overwrite.allowed) return;
        this.xrOverwrite = !this.xrOverwrite;
        this.refreshXrSheet();
      },
      plateName: input.plateName || 'Plate 1',
      // Only what is actually known. A nozzle this workspace has never been
      // told about, a bed type nobody reported, and an estimate the slicer did
      // not produce are all left out rather than filled in with something
      // plausible — `1h 15m` and `35 g` were literals, and a headset gives an
      // operator no way to tell those from a real answer.
      ...(this.headNozzles[0] !== undefined && Number.isFinite(Number(this.headNozzles[0]))
        ? { nozzleMm: Number(this.headNozzles[0]) }
        : {}),
      /** The summary the send confirmation computed, verbatim. */
      toolSummaryText: input.toolSummary,
      toolSlots,
      readyToPrint: (input.blockers?.length ?? 0) === 0,
      blockedReason: input.blockers.join(' '),
      warnings: input.warnings,
      onSendAndPrint: () => {
        this.printSubmissionResolve?.({
          choice: 'upload-and-print',
          overwrite: this.xrOverwrite,
          startOptions: [...this.xrStartOptions],
        });
      },
      onSendOnly: () => {
        this.printSubmissionResolve?.({ choice: 'upload', overwrite: this.xrOverwrite, startOptions: [] });
      },
      onCancel: () => {
        this.printSubmissionResolve?.({ choice: 'cancel' });
      },
    });
  }

  /** Repaint the toolpath scrubber after a preview change. */
  public refreshXrPreviewScrubber() {
    this.xrShell?.refreshPreview();
  }

  /**
   * The active machine / process / filament, and the heads they imply.
   *
   * A page rather than a floating card: profiles belong to the machine, so they
   * are read where the machine is — on the Device sheet, above its telemetry —
   * instead of on a fourth panel competing with the inspector for the same arc
   * of the operator's field of view.
   */
  private buildXrProfilePanel(root: UIPanel) {
    this.xrProfileValueLabels = [];
    const header = new UIPanel({ width: '100%', flexDirection: 'row', alignItems: 'center' });
    header.add(new UIText('Profiles', { fontSize: 22, fontWeight: 'bold', color: '#ffffff' }));
    root.add(header);

    const intro = new UIText('Pinch a row to cycle its active profile.', { fontSize: 14, color: '#a0aab5' });
    root.add(intro);
    const profPanel = new UIPanel({ width: '100%', flexDirection: 'column', gap: 8 });
    const mkProf = (part: 'machine' | 'process' | 'filament', icon: string, title: string) => {
      const btn = new UIPanel({
        width: '100%',
        minHeight: 58,
        paddingLeft: 12,
        paddingRight: 12,
        justifyContent: 'flex-start',
        alignItems: 'center',
        flexDirection: 'row',
        gap: 12,
        cornerRadius: 8,
        fillColor: '#ffffff14',
        strokeWidth: 1,
        strokeColor: '#ffffff1a',
        onClick: () => {
          this.cycleProfilePart(part);
          return true;
        },
        onHoverEnter: () => {
          btn.setFillColor('#ffffff26');
        },
        onHoverExit: () => {
          btn.setFillColor('#ffffff14');
        },
      });
      btn.add(new XRImage(xrIcon(icon), { color: '#cccccc', width: 24, height: 24 }));
      const copy = new UIPanel({ flexDirection: 'column', flexGrow: 1, gap: 2 });
      copy.add(new UIText(title.toUpperCase(), { fontSize: 11, fontWeight: 'bold', color: '#8a94a0' }));
      const value = new UIText('Loading...', { fontSize: 16, fontWeight: 'bold', color: '#ffffff', flexShrink: 1 });
      copy.add(value);
      btn.add(copy);
      btn.add(new XRImage(xrIcon('chevron_right'), { color: '#ffb74d', width: 22, height: 22, flexShrink: 0 }));
      this.xrProfileValueLabels.push({ part, value });
      profPanel.add(btn);
    };
    mkProf('machine', 'printer', 'Printer');
    mkProf('process', 'tune', 'Process');
    mkProf('filament', 'filament', 'Filament');
    root.add(profPanel);

    this.headsContainer = new UIPanel({ width: '100%', flexDirection: 'column', gap: 10 });
    root.add(this.headsContainer);
    this.xrSelectionFilamentContainer = new UIPanel({ width: '100%', flexDirection: 'column', gap: 8 });
    root.add(this.xrSelectionFilamentContainer);
    this.refreshXrProfileValues();
    this.refreshXrSelectionFilaments();
  }

  /**
   * The guarded printer controls (P9.7).
   *
   * They render exactly what the phone bar renders — the same summary, the same
   * guarded actions — because both come from `PrinterStatusSummary`. What
   * differs is only the gesture: a controller ray hovers a control and the
   * trigger is *held*, which is why the hold lives in a shared state machine
   * rather than in either shell.
   *
   * The redesign collapses the printer's *summary* into the menu bar, where it
   * cannot end up over the operator's shoulder. Its *controls* stay a page:
   * pausing a running print is not something to put one pinch away from the
   * tool rail, and the Device tab is where an operator goes to do it.
   */
  private buildXrPrinterStatusPanel(root: UIPanel) {
    this.printerStatusHoldFills.clear();
    this.printerStatusHeadline = new UIText('Printer', { fontSize: 22, fontWeight: 'bold', color: '#ffffff' });
    root.add(this.printerStatusHeadline);
    this.printerStatusDetail = new UIText('', { fontSize: 14, color: '#a0aab5' });
    root.add(this.printerStatusDetail);

    const track = new UIPanel({ width: '100%', height: 6, cornerRadius: 3, fillColor: '#ffffff1f' });
    this.printerStatusProgressFill = new UIPanel({
      width: '0%',
      height: '100%',
      cornerRadius: 3,
      fillColor: '#4fc3f7',
    });
    track.add(this.printerStatusProgressFill);
    root.add(track);

    this.printerStatusRecovery = new UIText('', { fontSize: 13, color: '#ffb74d' });
    root.add(this.printerStatusRecovery);

    this.printerStatusControls = new UIPanel({ width: '100%', flexDirection: 'row', flexWrap: 'wrap', gap: 8 });
    root.add(this.printerStatusControls);

    this.printerStatusHoldNote = new UIText('', { fontSize: 12, color: '#a0aab5' });
    root.add(this.printerStatusHoldNote);

    this.refreshPrinterStatusCard();
  }

  /** Repaint the guarded controls from the shell's live status (P9.7). */
  public refreshPrinterStatusCard(): void {
    // The menu bar's status chip is repainted by the shell; these are the
    // controls, and they only exist while the Device page is open.
    this.xrShell?.refreshState();
    if (!this.printerStatusHeadline) return;
    const live = this.onReadPrinterStatus?.();
    if (!live) return;
    const { summary, actions } = live;
    // This is the explicitly opened Device page. Compact-bar presence must not
    // hide recovery controls here when the printer is idle or unreadable.

    this.printerStatusHeadline?.setText(summary.headline);
    this.printerStatusDetail?.setText(summary.detail);
    this.printerStatusRecovery?.setText(
      summary.recovery
        ? summary.recovery.retryInS === undefined
          ? summary.recovery.message
          : `${summary.recovery.message} Next try in ${summary.recovery.retryInS} s.`
        : '',
    );
    if (this.printerStatusProgressFill) {
      this.printerStatusProgressFill.setProperties({ width: `${Math.round((summary.progress ?? 0) * 100)}%` });
    }
    if (!sameGuardedActions(this.printerStatusActions, actions)) {
      this.printerStatusActions = actions;
      this.rebuildPrinterStatusControls(actions);
    }
  }

  private rebuildPrinterStatusControls(actions: readonly GuardedPrinterAction[]): void {
    const host = this.printerStatusControls;
    if (!host) return;
    this.printerHold.cancel();
    this.printerHoldTarget = null;
    this.printerHoldController = null;
    for (const child of [...host.children]) host.remove(child);
    this.printerStatusHoldFills.clear();
    for (const action of actions) {
      const btn = new UIPanel({
        flexGrow: 1,
        minWidth: 150,
        minHeight: 46,
        justifyContent: 'center',
        alignItems: 'center',
        cornerRadius: 8,
        fillColor: action.enabled ? '#ffffff14' : '#ffffff08',
        strokeWidth: 1,
        strokeColor: action.destructive ? '#ff525259' : '#ffffff1a',
        onHoverEnter: () => {
          // Hover arms the hold; the trigger press in onSelectStart begins it.
          this.printerHoldTarget = action.enabled ? action : null;
          btn.setFillColor(action.enabled ? '#ffffff26' : '#ffffff08');
        },
        onHoverExit: () => {
          if (this.printerHoldTarget?.command === action.command) {
            this.printerHoldTarget = null;
            this.abandonPrinterHold(action);
          }
          btn.setFillColor(action.enabled ? '#ffffff14' : '#ffffff08');
        },
      });
      const fill = new UIPanel({
        width: '0%',
        height: '100%',
        cornerRadius: 8,
        fillColor: action.destructive ? '#ff525233' : '#4fc3f733',
      });
      btn.add(fill);
      this.printerStatusHoldFills.set(action.command, fill);
      btn.add(
        new UIText(action.holdMs > 0 ? `Hold · ${action.label}` : action.label, {
          fontSize: 13,
          fontWeight: 'bold',
          color: action.enabled ? (action.destructive ? '#ff8a80' : '#ffffff') : '#8a94a0',
        }),
      );
      host.add(btn);
    }
  }

  /** Begin a hold when the trigger goes down on an armed control (P9.7). */
  private beginPrinterHold(controller: unknown): boolean {
    const target = this.printerHoldTarget;
    if (!target) return false;
    this.printerHoldController = controller;
    const intent = this.onCapturePrinterCommandIntent?.(target.command);
    if (!intent) return true;
    this.printerHold.press(target, intent);
    this.printerStatusHoldNote?.setText(
      target.holdMs > 0 ? (target.confirmation ?? `Keep holding to ${target.label.toLowerCase()}.`) : '',
    );
    return true;
  }

  /** Release the hold; only a satisfied one runs anything (P9.7). */
  private endPrinterHold(): void {
    const target = this.printerHoldTarget;
    const released = this.printerHold.release();
    this.printerHoldController = null;
    this.paintPrinterHold(undefined, 0);
    if (released.command && released.context) {
      this.printerStatusHoldNote?.setText('');
      void this.onRunPrinterStatusCommand?.(released.context);
      return;
    }
    if (target && target.holdMs > 0) {
      this.printerStatusHoldNote?.setText(`${target.label} needs a longer hold — nothing was sent.`);
    }
  }

  private abandonPrinterHold(action: GuardedPrinterAction): void {
    if (this.printerHold.poll().phase !== 'holding') return;
    this.printerHold.cancel();
    this.printerHoldController = null;
    this.paintPrinterHold(undefined, 0);
    if (action.holdMs > 0) this.printerStatusHoldNote?.setText(`${action.label} cancelled — nothing was sent.`);
  }

  private paintPrinterHold(command: PrintJobCommand | undefined, progress: number): void {
    for (const [key, fill] of this.printerStatusHoldFills) {
      fill.setProperties({ width: key === command ? `${Math.round(progress * 100)}%` : '0%' });
    }
  }

  private refreshXrProfileValues() {
    const p = this.profile;
    for (const item of this.xrProfileValueLabels) {
      const value = !p
        ? 'Loading...'
        : item.part === 'machine'
          ? p.machineName
          : item.part === 'process'
            ? p.processName
            : p.filamentName;
      item.value.setText(value);
    }
  }

  public setTool(tool: WorkspaceGizmoTool) {
    if (tool !== this.tool) {
      this.cancelTransformGestures();
      this.syncTransformProxy();
    }
    this.tool = tool;
    this.refreshToolButtons();
    // Before any of the early returns below: leaving the brim-ear tool has to
    // take its discs with it, and every path out of it lands here — and
    // leaving the Measure tool its measured line.
    this.refreshBrimEarPreview();
    this.refreshMeasureAnnotation();
    this.syncTransformControlsVisibility();
    const channel = PAINT_TOOL_CHANNELS[tool];
    if (channel) {
      this.paintChannel = channel;
      if (channel === 'color' && !this.paintFilamentId && this.paintMode === 'paint') {
        const first = this.getPaintPalette().entries.find((entry: PaintPalette['entries'][number]) => entry.filamentId);
        if (first?.filamentId) this.paintFilamentId = first.filamentId;
      }
      this.refreshPaintOverlays();
      this.onPaintStateChanged?.();
      this.setStatus(`Paint ${channelLabel(channel)}: drag across a model, Escape cancels.`);
      return;
    }
    if (tool === 'lay_on_face') {
      this.setStatus(
        t('workspace.orcaWorkspace.layFlatClickTheFacet', 'Lay flat: click the facet that should rest on the bed.'),
      );
      return;
    }
    this.setStatus(`tool: ${tool} - pinch-drag the model`);
    if (this.transformControls) {
      if (tool === 'move') this.transformControls.setMode('translate');
      else if (tool === 'rotate') this.transformControls.setMode('rotate');
      else if (tool === 'scale') this.transformControls.setMode('scale');
    }
  }

  public async autoOrientSelectedModel(): Promise<boolean> {
    const instances = this.selectedInstanceIdsForTransform();
    if (instances.length === 0) {
      this.setStatus(
        t('workspace.orcaWorkspace.selectAModelInstanceTo', 'Select a model instance to drop to the bed.'),
      );
      return false;
    }
    try {
      const changes = await this.canonicalProject.autoOrientInstances(instances);
      if (this.disposed) return true;
      this.syncTransformProxy();
      this.revalidatePublishedGcode();
      this.recomputePreflight();
      this.onSelectionTransformChanged?.();
      this.setStatus(`Auto-oriented ${changes.length} model${changes.length === 1 ? '' : 's'} onto the bed.`);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(`Auto-orient failed: ${message}`);
      return false;
    }
  }

  /** Stable instance IDs the transform actions operate on. */
  private selectedInstanceIdsForTransform(): InstanceId[] {
    const summary = this.canonicalProject.getSummary();
    return [...summary.selectedInstanceIds];
  }

  /** Add one shared instance of the selected model (upstream "Add instance"). */
  public async addInstanceToSelection(): Promise<boolean> {
    const duplicate = await this.canonicalProject.duplicateSelectedInstance();
    if (this.disposed) return Boolean(duplicate);
    if (!duplicate) {
      this.setStatus(t('workspace.orcaWorkspace.selectAModelToAdd', 'Select a model to add another instance.'));
      return false;
    }
    this.recomputePreflight();
    this.setStatus(
      t('workspace.orcaWorkspace.addedAnInstanceArrangeOr', 'Added an instance — arrange or move it into place.'),
    );
    return true;
  }

  /** Fill the plate's free space with copies of the selected instance. */
  public async fillPlateWithSelection(): Promise<number> {
    const primary = this.canonicalProject.getSummary().selectedInstanceIds.at(-1);
    if (!primary) {
      this.setStatus(t('workspace.orcaWorkspace.selectAModelToFill', 'Select a model to fill the plate with.'));
      return 0;
    }
    try {
      const result = await this.canonicalProject.fillPlateWithInstances(primary, {
        bedAreaMm: this.placementBed().areaMm,
        ...(this.wipeTowerExclusion() ? { exclusions: [this.wipeTowerExclusion() as ArrangeRegion] } : {}),
      });
      if (this.disposed) return result.created;
      this.recomputePreflight();
      this.setStatus(
        result.created === 0
          ? 'The plate has no free space for another copy.'
          : result.withheld > 0
            ? `Added ${result.created} copies; ${result.withheld} more slots were left free by the copy limit.`
            : `Filled the plate with ${result.created} more copies.`,
      );
      return result.created;
    } catch (error) {
      this.setStatus(`Fill bed failed: ${(error as Error).message}`);
      throw error;
    }
  }

  /** Mirror the selection across one printer axis (Edit → Mirror). */
  public async mirrorSelected(axis: 'x' | 'y' | 'z'): Promise<boolean> {
    const instances = this.selectedInstanceIdsForTransform();
    if (instances.length === 0) {
      this.setStatus(t('workspace.orcaWorkspace.selectAModelToMirror', 'Select a model to mirror.'));
      return false;
    }
    try {
      await this.canonicalProject.mirrorInstances(instances, axis);
      if (this.disposed) return true;
      this.recomputePreflight();
      this.setStatus(`Mirrored ${instances.length} model(s) on ${axis.toUpperCase()}.`);
      return true;
    } catch (error) {
      this.setStatus(`Mirror failed: ${(error as Error).message}`);
      return false;
    }
  }

  /** Clear rotation, scale, or both on the selection. */
  public async resetSelectedTransform(target: 'rotation' | 'scale' | 'both'): Promise<boolean> {
    const instances = this.selectedInstanceIdsForTransform();
    if (instances.length === 0) {
      this.setStatus(t('workspace.orcaWorkspace.selectAModelToReset', 'Select a model to reset.'));
      return false;
    }
    try {
      await this.canonicalProject.resetInstanceTransforms(instances, target);
      if (this.disposed) return true;
      this.recomputePreflight();
      this.setStatus(`Reset ${target === 'both' ? 'rotation and scale' : target} on ${instances.length} model(s).`);
      return true;
    } catch (error) {
      this.setStatus(`Reset failed: ${(error as Error).message}`);
      return false;
    }
  }

  /**
   * Lay the facet under this ray on the bed. The facet normal is taken in
   * volume space and composed with the canonical volume transform, so the
   * canonical command never reads back a rendered matrix.
   */
  private async layPickedFacetOnBed(raycaster: THREE.Raycaster): Promise<boolean> {
    // The nearest model part the ray meets: the facet the user sees.
    const hits = this.paintTargets()
      .map((target) => ({ target, hit: raycaster.intersectObject(target.display, false)[0] }))
      .filter((entry) => entry.hit?.face)
      .sort((left, right) => left.hit.distance - right.hit.distance)
      .slice(0, 1);
    for (const { target, hit } of hits) {
      if (!hit.face) continue;
      if (this.previewsVolume(target.volumeId)) return this.refusePreviewedPick();
      const instance = this.projectedModels(this.activePlateId).find(
        (entry) => entry.volumeId === target.volumeId,
      )?.instanceId;
      if (!instance) continue;
      const volume = this.canonicalProject.getVolumeTransform(target.volumeId);
      const normal = volume
        ? rotateVector([hit.face.normal.x, hit.face.normal.y, hit.face.normal.z], volume.rotation)
        : ([hit.face.normal.x, hit.face.normal.y, hit.face.normal.z] as Vec3);
      try {
        const context = this.actionContext;
        if (!context || this.disposed) return false;
        const invoked = await this.actionRegistry.invoke('tool_lay_on_face', 'dom-scene', context, context.ui.get(), {
          layOnFace: { instanceId: instance, localNormal: normal },
        });
        if (!invoked) return false;
        if (this.disposed) return true;
        this.recomputePreflight();
        this.setStatus(t('workspace.orcaWorkspace.laidTheChosenFacetOn', 'Laid the chosen facet on the bed.'));
        return true;
      } catch (error) {
        this.setStatus(`Lay flat failed: ${(error as Error).message}`);
        return false;
      }
    }
    this.setStatus(t('workspace.orcaWorkspace.clickAModelFacetTo', 'Click a model facet to lay it flat.'));
    return false;
  }

  /**
   * The bed placements use, read from the project's configuration as the
   * action runs: models are placed, centred, arranged and filled in its
   * `areaMm` and scaled into its `volumeMm` — the printable box the slice
   * preflight checks, which a printer may offset from the bed corner (the
   * drawn plate and `bedMm` start at the corner; the U1's area starts at
   * 0.5 × 1 mm).
   */
  private placementBed(): WorkspaceBed {
    return workspaceBed(this.canonicalProject.getSlicingConfiguration().config);
  }

  /**
   * Scale the selection to fill the printable volume, then place it on the bed.
   *
   * The box comes from the project's own configuration rather than a constant:
   * a factor computed against an assumed 100 mm ceiling would confidently scale
   * a model into the gantry of a shorter machine, and one centred on half the
   * bed's far corner overhangs a printable area offset from the bed corner.
   */
  public async scaleSelectionToFitPrintVolume(): Promise<boolean> {
    let instances = this.selectedInstanceIdsForTransform();
    if (instances.length === 0) instances = this.projectedModels(this.activePlateId).map((entry) => entry.instanceId);
    if (instances.length === 0) {
      this.setStatus(
        t('workspace.orcaWorkspace.addAModelBeforeScaling', 'Add a model before scaling to the build volume.'),
      );
      return false;
    }
    const volume = this.placementBed().volumeMm;
    if (volume === undefined) {
      this.setStatus(
        t(
          'workspace.orcaWorkspace.thisPrinterProfileStatesNo',
          'This printer profile states no printable height, so a fitting scale cannot be computed.',
        ),
      );
      return false;
    }
    try {
      const changed = await this.canonicalProject.scaleInstancesToFitPrintVolume(instances, volume);
      if (this.disposed) return changed > 0;
      this.recomputePreflight();
      this.setStatus(
        changed === 0
          ? 'The selection already fills the build volume.'
          : `Scaled ${changed} model(s) to the build volume.`,
      );
      return true;
    } catch (error) {
      this.setStatus(`Scale to build volume failed: ${(error as Error).message}`);
      return false;
    }
  }

  /**
   * Include or exclude the selection from the print (P2.2, P11.2).
   *
   * A toggle rather than two actions, because upstream's menu entry is one
   * checkbox: the selection's current state decides the direction, and a mixed
   * selection is made printable rather than being half-flipped.
   */
  public async toggleSelectedPrintable(): Promise<boolean> {
    const instances = this.selectedInstanceIdsForTransform();
    if (instances.length === 0) {
      this.setStatus(
        t('workspace.orcaWorkspace.selectAModelBeforeChanging', 'Select a model before changing whether it prints.'),
      );
      return false;
    }
    try {
      const printable = !this.canonicalProject.areInstancesPrintable(instances);
      const changed = await this.canonicalProject.setInstancePrintable(instances, printable);
      if (this.disposed) return changed > 0;
      this.recomputePreflight();
      this.setStatus(
        changed === 0
          ? 'No change: the selection is already in that state.'
          : `${printable ? 'Included' : 'Excluded'} ${changed} model(s) ${printable ? 'in' : 'from'} the print.`,
      );
      return true;
    } catch (error) {
      this.setStatus(`Printable toggle failed: ${(error as Error).message}`);
      return false;
    }
  }

  /** Centre the selection (or the whole plate) on the printable area. */
  public async centerSelectedOnPlate(): Promise<boolean> {
    let instances = this.selectedInstanceIdsForTransform();
    if (instances.length === 0) instances = this.projectedModels(this.activePlateId).map((entry) => entry.instanceId);
    if (instances.length === 0) {
      this.setStatus(t('workspace.orcaWorkspace.addAModelBeforeCentring', 'Add a model before centring the plate.'));
      return false;
    }
    try {
      await this.canonicalProject.centerInstancesOnPlate(instances, this.placementBed().areaMm);
      if (this.disposed) return true;
      this.recomputePreflight();
      this.setStatus(`Centred ${instances.length} model(s) on the plate.`);
      return true;
    } catch (error) {
      this.setStatus(`Centre failed: ${(error as Error).message}`);
      return false;
    }
  }
  private checkLoadButtonAndTrigger() {
    const loadButton = this.xrShell?.loadButton as unknown as THREE.Object3D | null | undefined;
    if (!loadButton || !this.onRequestLoadStl) return;
    const invokeLoadAction = () => {
      const ctx = this.actionContext;
      if (!ctx) return;
      void this.actionRegistry
        .invoke('load_model_from_path', 'xr-primary', ctx, ctx.ui.get())
        .catch((error) => console.error('[orcaxr] XR load action failed:', error));
    };
    const input = xb.core.input as unknown as {
      intersectionsForController: Map<unknown, THREE.Intersection[]>;
    };
    for (const ints of input.intersectionsForController.values()) {
      const hitLoad = ints.some((i) => {
        let o: THREE.Object3D | null = i.object;
        while (o) {
          if (o === loadButton) return true;
          o = o.parent;
        }
        return false;
      });
      if (hitLoad) {
        // Browsers strictly suppress HTML dialogs like file pickers while inside
        // an immersive WebXR session. We must end the session to return to the
        // 2D compositor, then immediately trigger the picker.
        const session = xb.core.renderer.xr.getSession();
        if (session) {
          void session.end().then(() => {
            invokeLoadAction();
          });
        } else {
          // `ActionRegistry.invoke` reaches the synchronous load handler before
          // its first await, preserving the native select's user activation.
          invokeLoadAction();
        }
        return;
      }
    }
  }

  /** The rail restyles from registry availability and the active tool. */
  private refreshToolButtons() {
    this.xrShell?.draw();
  }

  private lastStatusText = '';
  /** Update just the progress bar, keeping the current status text. */
  private setProgress(percent?: number) {
    this.setStatus(this.lastStatusText, percent);
  }

  // Public so `ActionContext` (the shared shell routing surface) can post
  // status lines — e.g. coming-soon parity placeholders and feature stubs.
  public setStatus(text: string, percent?: number) {
    if (this.disposed) return;
    this.lastStatusText = text;
    this.lastStatusPercent = percent;
    // Slice progress lives on the desk rather than on a modal panel in the
    // middle of the view: a slice takes tens of seconds and the interesting
    // part is the toolpath appearing, so covering the plate to report on the
    // plate is the wrong trade.
    this.xrShell?.refreshState();
    if (this.onStatusChanged) {
      this.onStatusChanged(text, percent);
    }
    console.log('[orcaxr-web]', text);
  }

  public rebuildHeadsPanel() {
    this.revalidatePublishedGcode();
    this.refreshXrSelectionFilaments();
    if (!this.headsContainer) return;
    const panel = this.headsContainer;
    // Remove over a COPY: removing while forEach-ing the live array skips
    // every other child, and force-assigning children = [] leaves orphans
    // whose .parent still points here → uikit "parent mismatch" on update.
    for (const c of [...panel.children]) {
      try {
        panel.remove(c);
      } catch {
        /* already detached */
      }
    }

    const exCount = this.extruderCount;
    const totalCount = this.palette.count();

    const syncBtn = new UIPanel({
      width: '100%',
      height: 35,
      justifyContent: 'center',
      alignItems: 'center',
      cornerRadius: 4,
      fillColor: '#ffffff08',
      strokeWidth: 1,
      strokeColor: '#ffffff12',
    });
    syncBtn.add(new UIText('Printer sync unavailable in XR', { fontSize: 11, color: '#9aa4af' }));
    panel.add(syncBtn);

    for (let i = 0; i < totalCount; i++) {
      const isVirtual = i >= exCount;
      const row = new UIPanel({
        width: '100%',
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 5,
      });

      const colorBtn = new UIPanel({
        width: 24,
        height: 24,
        cornerRadius: 4,
        fillColor: this.palette.colorAt(i),
        onClick: () => {
          const colors = ['#5F605F', '#E22B22', '#FEC134', '#FEFEFE', '#2196F3', '#9C27B0'];
          const idx = colors.indexOf(this.palette.colorAt(i).toUpperCase());
          this.palette.setColor(i, colors[(idx + 1) % colors.length] || colors[0]);
          this.rebuildHeadsPanel();
          return true;
        },
      });
      row.add(colorBtn);

      row.add(new UIText(isVirtual ? `V-${i + 1}:` : `Head ${i + 1}:`, { fontSize: 14, color: '#ffffff' }));

      const cycleFilament = () => {
        const choices = this.getProfileOptions().filamentOptions;
        const idx = choices.findIndex((choice) => choice.id === this.headFilaments[i]?.presetId);
        const next = choices[idx < 0 ? 0 : (idx + 1) % choices.length];
        if (next) this.setHeadFilamentPreset(i, next.id);
        return true;
      };
      const filBtn = new UIPanel({
        flexGrow: 1,
        height: 35,
        padding: 5,
        justifyContent: 'center',
        alignItems: 'center',
        cornerRadius: 4,
        fillColor: '#ffffff14',
        strokeWidth: 1,
        strokeColor: '#ffffff1a',
        onClick: cycleFilament,
      });
      filBtn.add(new UIText(this.headFilaments[i]?.name || 'None', { fontSize: 12, color: '#ffffff' }));
      row.add(filBtn);

      if (!isVirtual) {
        const cycleNozzle = () => {
          const choices = ['0.2', '0.4', '0.6', '0.8'];
          const idx = choices.indexOf(this.headNozzles[i]);
          this.setHeadNozzle(i, choices[(idx + 1) % choices.length] ?? this.headNozzles[i]);
          return true;
        };
        const nozBtn = new UIPanel({
          width: 50,
          height: 35,
          justifyContent: 'center',
          alignItems: 'center',
          cornerRadius: 4,
          fillColor: '#ffffff14',
          strokeWidth: 1,
          strokeColor: '#ffffff1a',
          onClick: cycleNozzle,
        });
        nozBtn.add(new UIText(this.headNozzles[i] + 'mm', { fontSize: 12, color: '#ffffff' }));
        row.add(nozBtn);
      } else {
        const delBtn = new UIPanel({
          width: 50,
          height: 35,
          justifyContent: 'center',
          alignItems: 'center',
          cornerRadius: 4,
          fillColor: '#d32f2f',
          onClick: () => {
            this.removeAuxiliaryFilamentSlot(i);
            return true;
          },
        });
        delBtn.add(new UIText('Del', { fontSize: 12, color: '#ffffff' }));
        row.add(delBtn);
      }

      panel.add(row);
    }

    // Virtual (mixed) filaments from the loaded FullSpectrum project —
    // read-only, desktop-parity display colors (task: UI/MCP parity).
    if (this.virtualFilaments.length > 0) {
      const header = new UIPanel({ width: '100%', height: 22, justifyContent: 'center', alignItems: 'center' });
      header.add(new UIText(`Mixed filaments (${this.virtualFilaments.length})`, { fontSize: 12, color: '#a0aab5' }));
      panel.add(header);
      for (const vf of this.virtualFilaments) {
        const row = new UIPanel({ width: '100%', flexDirection: 'row', alignItems: 'center', gap: 5 });
        row.add(new UIPanel({ width: 18, height: 18, cornerRadius: 3, fillColor: vf.color }));
        row.add(new UIText(`F${vf.id} - ${vf.label}`, { fontSize: 11, color: '#ffffff' }));
        panel.add(row);
      }
    }

    const addBtn = new UIPanel({
      width: '100%',
      height: 35,
      justifyContent: 'center',
      alignItems: 'center',
      cornerRadius: 4,
      fillColor: '#ffffff08',
      strokeWidth: 1,
      strokeColor: '#ffffff12',
    });
    addBtn.add(new UIText('Virtual filament authoring unavailable', { fontSize: 11, color: '#9aa4af' }));
    panel.add(addBtn);
  }

  public async undo(): Promise<boolean> {
    // A queued slot or profile edit lands first, so the step undone is the one the operator sees as last.
    await this.slicingConfigurationSettled();
    const changed = await this.canonicalProject.undoAsync();
    if (changed && !this.disposed) {
      this.followProjectFilaments();
      this.syncTransformProxy();
      this.revalidatePublishedGcode();
      this.setStatus(t('workspace.orcaWorkspace.undidTheLastProjectEdit', 'Undid the last project edit.'));
    }
    return changed;
  }

  public async redo(): Promise<boolean> {
    await this.slicingConfigurationSettled();
    const changed = await this.canonicalProject.redoAsync();
    if (changed && !this.disposed) {
      this.followProjectFilaments();
      this.syncTransformProxy();
      this.revalidatePublishedGcode();
      this.setStatus(t('workspace.orcaWorkspace.redidTheProjectEdit', 'Redid the project edit.'));
    }
    return changed;
  }

  public async deleteSelectedModel(): Promise<void> {
    const deleted = await this.canonicalProject.deleteSelectedInstance();
    if (!deleted) return;
    if (deleted.count && deleted.count > 1) {
      this.setStatus(t('workspace.status.modelsDeleted', '{count} models deleted.', { count: String(deleted.count) }));
    } else {
      this.setStatus(deleted.scope === 'object' ? 'Model deleted.' : 'Model instance deleted.');
    }
  }

  /** Delete every model on the ACTIVE plate (Orca's Edit → Delete all). */
  public async deleteAllModels(): Promise<boolean> {
    try {
      const count = await this.canonicalProject.deleteAllObjectsOnPlate();
      if (this.disposed) return count > 0;
      if (count > 0) {
        this.setStatus(t('workspace.orcaWorkspace.allModelsDeleted', 'All models deleted from active plate.'));
      }
      this.syncTransformProxy();
      return count > 0;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(`${t('workspace.orcaWorkspace.deleteAllFailed', 'Delete All failed')}: ${message}`);
      throw error;
    }
  }

  /**
   * New Project — clear every model on every plate, reset to a single empty
   * plate, and drop any slice output / preview. The fresh-start action from
   * Snapmaker Orca's File menu. (docs/parity.md)
   */
  public async newProject(): Promise<boolean> {
    const dirty = this.canonicalProject.getSummary().dirty;
    if (dirty) {
      const confirm = this.onRequestNewProjectConfirmation;
      const allowed = this.persistence
        ? await this.persistence.guardNavigation('new')
        : Boolean(confirm && (await confirm(true)));
      if (!allowed) {
        this.setStatus(
          t(
            'workspace.orcaWorkspace.newProjectCancelledTheCurrent',
            'New Project cancelled; the current project was not changed.',
          ),
        );
        return false;
      }
    }
    this.canonicalProject.resetProject();
    this.clearToolpathPreview();
    this.publishedGcode = null;
    this.onDownloadReady?.(false);
    this.onSelectionChanged?.(false);
    this.onPlatesChanged?.();
    this.setStatus(t('workspace.orcaWorkspace.startedANewProject', 'Started a new project.'));
    return true;
  }

  /**
   * Clone the selected model onto the same plate, offset so the copy isn't
   * hidden under the original. Mirrors Orca's Edit → Clone selected.
   */
  public async cloneSelectedModel(): Promise<void> {
    const duplicate = await this.canonicalProject.duplicateSelectedInstance();
    if (this.disposed) return;
    if (!duplicate) {
      this.setStatus(t('workspace.orcaWorkspace.selectAModelToClone', 'Select a model to clone first.'));
      return;
    }
    this.setStatus(
      t('workspace.orcaWorkspace.modelClonedUseTheMove', 'Model cloned — use the Move tool to reposition the copy.'),
    );
  }

  public async splitSelectedToObjects(): Promise<boolean> {
    const result = await runCanonicalSplitToObjectsFlow(
      this.canonicalProject,
      this.onRequestSplitToObjectsConfirmation,
      (message) => this.setStatus(message),
    );
    if (!result) return false;
    this.syncTransformProxy();
    return true;
  }

  public async splitSelectedToParts(): Promise<boolean> {
    try {
      await this.canonicalProject.splitSelectedToParts();
      this.setStatus(t('workspace.orcaWorkspace.splitToPartsSuccess', 'Split object into parts in one undoable edit.'));
      this.syncTransformProxy();
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(`${t('workspace.orcaWorkspace.splitToPartsFailed', 'Split to Parts failed')}: ${message}`);
      return false;
    }
  }

  public async addModifier(): Promise<boolean> {
    try {
      await this.canonicalProject.addHelperVolume('parameter-modifier');
      this.setStatus(t('workspace.orcaWorkspace.addedModifierVolume', 'Added modifier volume.'));
      this.syncTransformProxy();
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(`${t('workspace.orcaWorkspace.addModifierFailed', 'Add Modifier failed')}: ${message}`);
      return false;
    }
  }

  public async addSupportEnforcer(): Promise<boolean> {
    try {
      await this.canonicalProject.addHelperVolume('support-enforcer');
      this.setStatus(t('workspace.orcaWorkspace.addedSupportEnforcerVolume', 'Added support enforcer volume.'));
      this.syncTransformProxy();
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(
        `${t('workspace.orcaWorkspace.addSupportEnforcerFailed', 'Add Support Enforcer failed')}: ${message}`,
      );
      return false;
    }
  }

  public async addSupportBlocker(): Promise<boolean> {
    try {
      await this.canonicalProject.addHelperVolume('support-blocker');
      this.setStatus(t('workspace.orcaWorkspace.addedSupportBlockerVolume', 'Added support blocker volume.'));
      this.syncTransformProxy();
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(
        `${t('workspace.orcaWorkspace.addSupportBlockerFailed', 'Add Support Blocker failed')}: ${message}`,
      );
      return false;
    }
  }

  public async setNegativePart(): Promise<boolean> {
    try {
      await this.canonicalProject.setNegativePart();
      this.setStatus(t('workspace.orcaWorkspace.setNegativePartSuccess', 'Set part as negative volume.'));
      this.syncTransformProxy();
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(
        `${t('workspace.orcaWorkspace.setNegativePartFailed', 'Set as Negative Part failed')}: ${message}`,
      );
      return false;
    }
  }

  public async addHeightRange(): Promise<boolean> {
    try {
      await this.canonicalProject.addHeightRange();
      this.setStatus(t('workspace.orcaWorkspace.addedHeightRangeModifier', 'Added height-range modifier.'));
      this.syncTransformProxy();
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(
        `${t('workspace.orcaWorkspace.addHeightRangeFailed', 'Add Height-range Modifier failed')}: ${message}`,
      );
      return false;
    }
  }

  public async variableLayerHeight(): Promise<boolean> {
    try {
      await this.canonicalProject.applyAdaptiveLayerHeight();
      this.setStatus(
        t(
          'workspace.orcaWorkspace.appliedAdaptiveLayerHeight',
          'Calculated variable layer heights for selected model.',
        ),
      );
      this.syncTransformProxy();
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(
        `${t('workspace.orcaWorkspace.variableLayerHeightFailed', 'Variable Layer Height failed')}: ${message}`,
      );
      return false;
    }
  }

  public async addMagnetHole(spec?: Partial<MagnetSpec>): Promise<boolean> {
    try {
      await this.canonicalProject.addMagnetHole(spec);
      this.setStatus(t('workspace.orcaWorkspace.addedMagnetHole', 'Added magnet hole cavity to selected model.'));
      this.syncTransformProxy();
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(`${t('workspace.orcaWorkspace.addMagnetHoleFailed', 'Add Magnet Hole failed')}: ${message}`);
      return false;
    }
  }

  public scanNetwork(): DiscoveryOutcome {
    const outcome = describeDiscovery();
    this.setStatus(
      t(
        'workspace.orcaWorkspace.scanNetworkInfo',
        'A browser cannot scan your network for printers; please enter the printer address directly.',
      ),
    );
    return outcome;
  }

  public async cutSelectedByPlane(zMm?: number): Promise<boolean> {
    try {
      const result = await this.canonicalProject.cutSelectedByPlane(zMm);
      if (this.disposed) return true;
      this.syncTransformProxy();
      this.revalidatePublishedGcode();
      this.recomputePreflight();
      this.setStatus(
        `Cut model at Z=${result.zMm.toFixed(2)} mm (${result.lowerTriangles} + ${result.upperTriangles} triangles).`,
      );
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(`Cut failed: ${message}`);
      return false;
    }
  }
  // --- Edit clipboard (canonical implementation pending) ----------------
  public get hasClipboard(): boolean {
    return this.canonicalProject.hasClipboard();
  }

  public copySelectedModel(): boolean {
    try {
      const copied = this.canonicalProject.copySelectedObject();
      if (!copied) {
        this.setStatus(t('workspace.orcaWorkspace.noModelSelectedToCopy', 'Select a model to copy.'));
        return false;
      }
      this.setStatus(t('workspace.orcaWorkspace.modelCopied', 'Model copied to clipboard.'));
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(`${t('workspace.orcaWorkspace.copyFailed', 'Copy failed')}: ${message}`);
      return false;
    }
  }

  public async cutSelectedModel(): Promise<boolean> {
    try {
      const cut = await this.canonicalProject.cutSelectedObject();
      if (this.disposed) return Boolean(cut);
      if (!cut) {
        this.setStatus(t('workspace.orcaWorkspace.noModelSelectedToCut', 'Select a model to cut.'));
        return false;
      }
      this.setStatus(t('workspace.orcaWorkspace.modelCut', 'Model cut to clipboard.'));
      this.syncTransformProxy();
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(`${t('workspace.orcaWorkspace.cutFailed', 'Cut failed')}: ${message}`);
      throw error;
    }
  }

  public async pasteClipboard(): Promise<boolean> {
    try {
      const pasted = await this.canonicalProject.pasteClipboard();
      if (this.disposed) return Boolean(pasted);
      if (!pasted) {
        this.setStatus(t('workspace.orcaWorkspace.clipboardEmpty', 'Clipboard is empty.'));
        return false;
      }
      this.setStatus(t('workspace.orcaWorkspace.modelPasted', 'Model pasted onto plate.'));
      this.syncTransformProxy();
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(`${t('workspace.orcaWorkspace.pasteFailed', 'Paste failed')}: ${message}`);
      throw error;
    }
  }
  // --- View overlays (Orca View → Show Wireframe / Printable Box) ------
  private wireframeOn = false;
  private printableBox: THREE.LineSegments | null = null;

  /** Add/remove a wireframe overlay child on one model's display mesh. */
  private applyWireframe(entry: ProjectedModelEntry, on: boolean) {
    const existing = entry.display.getObjectByName('wireframeOverlay') as THREE.LineSegments | undefined;
    if (on && !existing) {
      // WireframeGeometry(raw) lives in the same coord space as display.geometry,
      // so parenting it to display inherits the exact scale/rotation/offset.
      const wire = new THREE.LineSegments(
        new THREE.WireframeGeometry(entry.raw),
        new THREE.LineBasicMaterial({ color: 0x101418, transparent: true, opacity: 0.28 }),
      );
      wire.name = 'wireframeOverlay';
      entry.display.add(wire);
    } else if (!on && existing) {
      entry.display.remove(existing);
      existing.geometry.dispose();
      (existing.material as THREE.Material).dispose();
    }
  }

  /** Toggle wireframe overlays across every model on the active plate. */
  public toggleWireframe(): boolean {
    this.wireframeOn = !this.wireframeOn;
    for (const m of this.models) this.applyWireframe(m, this.wireframeOn);
    this.setStatus(`Wireframe ${this.wireframeOn ? 'on' : 'off'}.`);
    return this.wireframeOn;
  }

  // --- Object labels (Orca View → Show Labels) ------------------------
  private labelsOn = false;

  /** A camera-facing text billboard for one model. */
  private makeLabelSprite(text: string): THREE.Sprite {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'rgba(20,24,28,0.82)';
    ctx.fillRect(0, 0, 256, 64);
    ctx.fillStyle = '#e8eaed';
    ctx.font = 'bold 34px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 128, 34);
    const mat = new THREE.SpriteMaterial({
      map: new THREE.CanvasTexture(canvas),
      depthTest: false,
      transparent: true,
    });
    const sp = new THREE.Sprite(mat);
    sp.scale.set(0.14, 0.035, 1);
    sp.raycast = () => {}; // never intercept the model grab raycast
    sp.name = 'objectLabel';
    return sp;
  }

  private applyLabel(entry: ProjectedModelEntry, idx: number, on: boolean) {
    const existing = entry.viewer.getObjectByName('objectLabel') as THREE.Sprite | undefined;
    if (on && !existing) {
      const sp = this.makeLabelSprite(`Model ${idx + 1}`);
      sp.position.set(0, 0.12, 0); // float above the model
      entry.viewer.add(sp);
    } else if (!on && existing) {
      entry.viewer.remove(existing);
      const m = existing.material as THREE.SpriteMaterial;
      m.map?.dispose();
      m.dispose();
    }
  }

  /** Toggle floating name labels on every model (Orca View → Show Labels). */
  public toggleLabels(): boolean {
    this.labelsOn = !this.labelsOn;
    this.models.forEach((m, i) => this.applyLabel(m, i, this.labelsOn));
    this.setStatus(`Object labels ${this.labelsOn ? 'on' : 'off'}.`);
    return this.labelsOn;
  }

  // --- Selection outline (Orca View → Show Selected Outline) ----------
  private outlineOn = false;

  /**
   * A silhouette, drawn as an inverted hull: the same geometry, scaled a hair
   * along its own normals, with front faces culled so only the rim shows past
   * the model. This needs no post-processing pass, which matters because the
   * XR renderer owns its own pipeline and a second pass there is not ours to
   * add.
   *
   * It deliberately draws a *silhouette* rather than a bounding box: a box says
   * where a model roughly is, which the transform gizmo already says, while an
   * outline says which model is selected when two overlap.
   */
  private applyOutline(entry: ProjectedModelEntry, on: boolean): void {
    const existing = entry.viewer.getObjectByName('selectionOutline') as THREE.Mesh | undefined;
    if (!on) {
      if (!existing) return;
      entry.viewer.remove(existing);
      existing.geometry.dispose();
      (existing.material as THREE.Material).dispose();
      return;
    }
    if (existing) return;
    const source = entry.viewer.getObjectByProperty('isMesh', true) as THREE.Mesh | undefined;
    if (!source?.geometry) return;
    const outline = new THREE.Mesh(
      source.geometry,
      new THREE.MeshBasicMaterial({
        color: 0xff9800,
        side: THREE.BackSide,
        depthWrite: false,
        transparent: true,
        opacity: 0.9,
      }),
    );
    outline.name = 'selectionOutline';
    outline.raycast = () => {}; // never intercept the model grab raycast
    outline.renderOrder = -1;
    outline.position.copy(source.position);
    outline.quaternion.copy(source.quaternion);
    outline.scale.copy(source.scale).multiplyScalar(1.02);
    entry.viewer.add(outline);
  }

  /** Refresh outlines so exactly the selected instances carry one. */
  private refreshSelectionOutlines(): void {
    if (!this.outlineOn) return;
    const selected = new Set(this.canonicalProject.getSummary().selectedInstanceIds);
    for (const entry of this.models) this.applyOutline(entry, selected.has(entry.instanceId));
  }

  /** Toggle the selection outline (Orca View → Show Selected Outline). */
  public toggleSelectionOutline(): boolean {
    this.outlineOn = !this.outlineOn;
    if (this.outlineOn) this.refreshSelectionOutlines();
    else for (const entry of this.models) this.applyOutline(entry, false);
    this.setStatus(`Selection outline ${this.outlineOn ? 'on' : 'off'}.`);
    return this.outlineOn;
  }

  /** True while outlines are drawn; read by the DOM shell's checked state. */
  public isSelectionOutlineOn(): boolean {
    return this.outlineOn;
  }

  // --- Orientation navigator (Orca View → Show 3D Navigator) -----------
  private navigatorOn = false;
  private navigatorScene: THREE.Scene | null = null;
  private navigatorCamera: THREE.PerspectiveCamera | null = null;

  /**
   * A corner axis triad that mirrors the main camera's orientation, drawn in a
   * scissored viewport after the main pass. It reports orientation rather than
   * accepting clicks: a click target this small is a miss on a touch screen and
   * a fight with a controller ray, and the named camera actions already cover
   * "put me on the front".
   */
  private buildNavigator(): void {
    if (this.navigatorScene) return;
    const scene = new THREE.Scene();
    const axes = new THREE.AxesHelper(1);
    (axes.material as THREE.Material).depthTest = false;
    scene.add(axes);
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 10);
    this.navigatorScene = scene;
    this.navigatorCamera = camera;
  }

  /** Draw the navigator, if it is on. Called after the main render pass. */
  private renderNavigator(): void {
    const renderer = xb.core.renderer;
    if (!this.navigatorOn || renderer.xr.isPresenting) return;
    this.buildNavigator();
    const scene = this.navigatorScene;
    const camera = this.navigatorCamera;
    if (!scene || !camera) return;
    const size = new THREE.Vector2();
    renderer.getSize(size);
    const extent = Math.round(Math.min(120, Math.min(size.x, size.y) * 0.22));
    if (extent < 24) return;
    // The triad shows the *main* camera's orientation, so it is placed on a
    // fixed radius along that camera's own view direction.
    const direction = new THREE.Vector3();
    xb.core.camera.getWorldDirection(direction);
    camera.position.copy(direction.multiplyScalar(-3));
    camera.up.copy(xb.core.camera.up);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();

    const margin = 12;
    renderer.setScissorTest(true);
    renderer.setViewport(size.x - extent - margin, margin, extent, extent);
    renderer.setScissor(size.x - extent - margin, margin, extent, extent);
    renderer.render(scene, camera);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, size.x, size.y);
  }

  /** Toggle the orientation navigator (Orca View → Show 3D Navigator). */
  public toggleNavigator(): boolean {
    this.navigatorOn = !this.navigatorOn;
    this.setStatus(`3D navigator ${this.navigatorOn ? 'on' : 'off'}.`);
    return this.navigatorOn;
  }

  public isNavigatorOn(): boolean {
    return this.navigatorOn;
  }

  // --- Overhang highlight (Orca View → Show Overhang) -----------------
  private overhangOn = false;

  /**
   * A red overlay mesh of just the steeply down-facing triangles (raw is Z-up,
   * so an overhang faces −Z). Rendered as a display child so it inherits the
   * model transform — and leaves display.geometry (the slice source) untouched.
   */
  private buildOverhangOverlay(raw: THREE.BufferGeometry): THREE.Mesh | null {
    const g = raw.index ? raw.toNonIndexed() : raw;
    const pos = g.getAttribute('position');
    const n = pos.count;
    const out: number[] = [];
    const a = new THREE.Vector3(),
      b = new THREE.Vector3(),
      c = new THREE.Vector3();
    const ab = new THREE.Vector3(),
      ac = new THREE.Vector3(),
      nor = new THREE.Vector3();
    for (let t = 0; t < n; t += 3) {
      a.fromBufferAttribute(pos, t);
      b.fromBufferAttribute(pos, t + 1);
      c.fromBufferAttribute(pos, t + 2);
      ab.subVectors(b, a);
      ac.subVectors(c, a);
      nor.crossVectors(ab, ac).normalize();
      if (nor.z < -0.5) out.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z); // ~>60° down
    }
    if (out.length === 0) return null;
    const og = new THREE.BufferGeometry();
    og.setAttribute('position', new THREE.BufferAttribute(new Float32Array(out), 3));
    og.computeVertexNormals();
    const mat = new THREE.MeshBasicMaterial({ color: 0xff3b30, transparent: true, opacity: 0.6, depthWrite: false });
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = -1;
    mat.polygonOffsetUnits = -1;
    const mesh = new THREE.Mesh(og, mat);
    mesh.name = 'overhangOverlay';
    mesh.raycast = () => {};
    mesh.renderOrder = 2;
    return mesh;
  }

  private applyOverhang(entry: ProjectedModelEntry, on: boolean) {
    const existing = entry.display.getObjectByName('overhangOverlay') as THREE.Mesh | undefined;
    if (on && !existing) {
      const o = this.buildOverhangOverlay(entry.raw);
      if (o) entry.display.add(o);
    } else if (!on && existing) {
      entry.display.remove(existing);
      existing.geometry.dispose();
      (existing.material as THREE.Material).dispose();
    }
  }

  /** Toggle the overhang highlight across every model (Orca View → Overhang). */
  public toggleOverhang(): boolean {
    this.overhangOn = !this.overhangOn;
    for (const m of this.models) this.applyOverhang(m, this.overhangOn);
    this.setStatus(`Overhang highlight ${this.overhangOn ? 'on' : 'off'}.`);
    return this.overhangOn;
  }

  /** Toggle the printable build-volume wire box. */
  public togglePrintableBox(): boolean {
    if (this.printableBox) {
      this.workspace.remove(this.printableBox);
      this.printableBox.geometry.dispose();
      (this.printableBox.material as THREE.Material).dispose();
      this.printableBox = null;
      this.setStatus(t('workspace.orcaWorkspace.printableBoxOff', 'Printable box off.'));
      return false;
    }
    const vis = MM * WORKSPACE_SCALE;
    const sx = this.bedMm.x * vis;
    const sz = this.bedMm.y * vis;
    // Profiles carry bed X/Y but no Z extent; 250 mm is a representative height.
    const sy = 250 * vis;
    const box = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(sx, sy, sz)),
      new THREE.LineBasicMaterial({ color: 0x4fc3f7, transparent: true, opacity: 0.5 }),
    );
    box.name = 'printableBox';
    // Workspace-local origin is the bed centre at y=0 (models sit here), so lift
    // the box by half its height to stand it on the plate.
    box.position.set(0, sy / 2, 0);
    this.workspace.add(box);
    this.printableBox = box;
    this.setStatus(t('workspace.orcaWorkspace.printableBoxOn', 'Printable box on.'));
    return true;
  }

  /**
   * Arrange the active plate's printable instances in one canonical command.
   * The wipe tower, when the project places one, is an exclusion zone so a
   * rearranged plate never collides with it.
   */
  public async arrangePlate(): Promise<number> {
    const summary = this.canonicalProject.getSummary();
    const plate = summary.plates.find((candidate) => candidate.active);
    if (!plate || plate.instanceCount === 0) {
      this.setStatus(t('workspace.orcaWorkspace.addAModelBeforeArranging', 'Add a model before arranging the plate.'));
      return 0;
    }
    try {
      const result = await this.canonicalProject.arrangePlate(this.activePlateId, {
        bedAreaMm: this.placementBed().areaMm,
        ...(this.wipeTowerExclusion() ? { exclusions: [this.wipeTowerExclusion() as ArrangeRegion] } : {}),
      });
      if (this.disposed) return result.placements.length;
      const moved = result.placements.length;
      const unplaced = result.unplacedInstanceIds.length;
      this.recomputePreflight();
      this.setStatus(
        unplaced > 0
          ? `Arranged ${moved} model(s); ${unplaced} did not fit on this plate.`
          : moved > 0
            ? `Arranged ${moved} model(s).`
            : 'The plate is already arranged.',
      );
      return moved;
    } catch (error) {
      this.setStatus(`Arrange failed: ${(error as Error).message}`);
      return 0;
    }
  }

  /** Footprint the project's prime/purge tower reserves, when it has one. */
  private wipeTowerExclusion(): ArrangeRegion | undefined {
    const summary = this.canonicalProject.getSummary();
    const plate = summary.plates.find((candidate) => candidate.id === this.activePlateId);
    return wipeTowerKeepOut(this.canonicalProject.getSlicingConfiguration().config, plate?.wipeTower);
  }

  public exportPlateStl() {
    const summary = this.canonicalProject.getSummary();
    const instanceIds = this.canonicalProject.stlExportInstanceIds(summary.selectedInstanceIds);
    try {
      const exported = this.canonicalProject.exportCanonicalStl(instanceIds);
      this.onDownloadFile?.(exported.suggestedFilename, ownedArrayBuffer(exported.bytes), exported.mediaType);
      this.setStatus(stlExportedStatus(exported.instanceCount, exported.triangleCount));
    } catch (error) {
      this.setStatus(`STL export failed: ${(error as Error).message}`);
      throw error;
    }
  }

  public exportAllObjectsAsStls() {
    const summary = this.canonicalProject.getSummary();
    const selected = this.canonicalProject.selectedActivePlateInstanceIds(summary.selectedInstanceIds);
    const instanceIds = selected.length > 0 ? selected : undefined;
    try {
      const exported = this.canonicalProject.exportCanonicalAllStls(instanceIds);
      this.onDownloadFile?.(exported.suggestedFilename, ownedArrayBuffer(exported.bytes), exported.mediaType);
      this.setStatus(t('workspace.orcaWorkspace.exportedAllStls', 'Exported all models as separate STL files.'));
    } catch (error) {
      this.setStatus(t('workspace.orcaWorkspace.stlExportFailed', 'STL export failed.'));
      throw error;
    }
  }

  /** Export the current sliced toolpaths as a downloadable Wavefront OBJ (File → Export Toolpaths as OBJ). */
  public exportToolpathsAsObj(): void {
    if (!this.publishedGcode || !this.revalidatePublishedGcode()) {
      this.setStatus(
        t('workspace.orcaWorkspace.slicePlateBeforeExportingObj', 'Slice the plate before exporting toolpaths.'),
      );
      return;
    }
    try {
      const obj = exportToolpathsToObj(this.publishedGcode.gcode);
      const activePlate = this.canonicalProject.getSummary().plates.find((p) => p.id === this.activePlateId);
      this.onDownloadFile?.(toolpathObjFilename(activePlate?.name), obj, 'model/obj');
      this.setStatus(t('workspace.orcaWorkspace.toolpathsExportedAsObj', 'Sliced toolpaths exported as OBJ.'));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(`${t('workspace.orcaWorkspace.exportObjFailed', 'Export OBJ failed')}: ${message}`);
    }
  }

  public async convertInstanceToIndependentObject(instanceId?: InstanceId): Promise<void> {
    const targetId = instanceId ?? this.canonicalProject.getSummary().selectedInstanceIds[0];
    if (!targetId) return;
    try {
      await this.canonicalProject.convertInstanceToIndependentObject(targetId);
      this.setStatus(t('workspace.orcaWorkspace.convertedToIndependent', 'Set instance as independent object.'));
    } catch (error) {
      this.setStatus(t('workspace.orcaWorkspace.setAsIndependentFailed', 'Set as independent object failed.'));
      throw error;
    }
  }

  public async remapFilaments(sourceIds: readonly FilamentId[], destinationId: FilamentId): Promise<void> {
    try {
      await this.canonicalProject.remapFilaments(sourceIds, destinationId);
      this.setStatus(t('workspace.orcaWorkspace.filamentsRemapped', 'Filaments remapped.'));
    } catch (error) {
      this.setStatus(t('workspace.orcaWorkspace.filamentRemapFailed', 'Filament remap failed.'));
      throw error;
    }
  }

  public getModelColorUsage(scope: ModelColorScope): Promise<ModelColorUsageSummary> {
    return this.canonicalProject.getModelColorUsage(scope);
  }

  public async remapModelColors(
    scope: ModelColorScope,
    mappings: readonly ModelColorMappingEntry[],
    newMixedFilaments: readonly MixedFilament[] = [],
    options: { readonly guard?: AsyncSessionGuard; readonly signal?: AbortSignal } = {},
  ): Promise<{ readonly changed: boolean; readonly emptyEffectiveDelta: boolean; readonly revision: number }> {
    this.clearColorRemapPreview();
    try {
      const receipt = await this.canonicalProject.remapModelColors(scope, mappings, newMixedFilaments, options);
      if (receipt.changed) {
        this.refreshPaintOverlays();
        this.recomputePreflight();
        this.setStatus(t('workspace.orcaWorkspace.filamentsRemapped', 'Filaments remapped.'));
      }
      return receipt;
    } catch (error) {
      this.setStatus(t('workspace.orcaWorkspace.filamentRemapFailed', 'Filament remap failed.'));
      throw error;
    }
  }

  /**
   * Applies non-destructive live color-remap preview on the Three.js surface and color paint
   * overlays without mutating canonical state, filamentMaterials, or refinement trees.
   */
  public setColorRemapPreview(
    revision: number,
    scopeObjectIds: ReadonlySet<ObjectId> | null,
    colorBySource: ReadonlyMap<FilamentId | null, string>,
  ): void {
    if (this.disposed) return;
    if (colorBySource.size === 0 || this.canonicalProject.getProjectSnapshot().revision !== revision) {
      this.clearColorRemapPreview();
      return;
    }
    this.activeColorRemapPreview = {
      revision,
      scopeObjectIds: scopeObjectIds ? new Set(scopeObjectIds) : null,
      colorBySource: new Map(colorBySource),
    };
    this.canonicalProject.surface.setColorRemapPreview(revision, scopeObjectIds, colorBySource);
    this.recolorPaintOverlaysInPlace(scopeObjectIds, colorBySource);
  }

  /** Restores canonical materials and paint overlay vertex colors, disposing transient preview caches. */
  public clearColorRemapPreview(): void {
    const hadPreview = this.activeColorRemapPreview !== null || this.canonicalProject.surface.hasColorRemapPreview;
    this.activeColorRemapPreview = null;
    this.canonicalProject.surface.clearColorRemapPreview();
    if (hadPreview) {
      this.recolorPaintOverlaysInPlace(null, null);
    }
  }

  private recolorPaintOverlaysInPlace(
    scopeObjectIds: ReadonlySet<ObjectId> | null,
    colorBySource: ReadonlyMap<FilamentId | null, string> | null,
  ): void {
    const scratch = new THREE.Color();
    for (const [, record] of this.paintOverlays.entries()) {
      const meta = record.meta;
      if (!meta) continue;
      const colorAttr = record.overlay.geometry.getAttribute('color');
      if (!(colorAttr instanceof THREE.BufferAttribute)) continue;
      const inScope =
        colorBySource !== null &&
        (scopeObjectIds === null || (meta.objectId !== undefined && scopeObjectIds.has(meta.objectId as ObjectId)));
      const stateColors = meta.baseColors.map((baseHex, idx) => {
        const fid = meta.stateFilamentIds[idx] as FilamentId | null;
        const hex = inScope && fid !== null ? (colorBySource.get(fid) ?? baseHex) : baseHex;
        return scratch.set(hex).clone();
      });
      const array = colorAttr.array as Float32Array;
      for (let slot = 0; slot < meta.stateIndices.length; slot += 1) {
        const color = stateColors[meta.stateIndices[slot]];
        if (!color) continue;
        for (let corner = 0; corner < 3; corner += 1) {
          const offset = slot * 9 + corner * 3;
          array[offset] = color.r;
          array[offset + 1] = color.g;
          array[offset + 2] = color.b;
        }
      }
      colorAttr.needsUpdate = true;
    }
  }

  public planRecreateModelColors(options?: RecreateModelColorsOptions): RecreateModelColorsPlan {
    return this.canonicalProject.planRecreateModelColors(options);
  }

  public async recreateModelColors(options?: RecreateModelColorsOptions): Promise<boolean> {
    try {
      let effectiveOptions = options;
      if (
        !effectiveOptions?.printerSlots &&
        !effectiveOptions?.candidatePhysicalFilaments &&
        this.onRequestPrinterFilamentQuery
      ) {
        try {
          const slots = await this.onRequestPrinterFilamentQuery();
          if (slots && slots.length > 0) {
            effectiveOptions = {
              ...effectiveOptions,
              printerSlots: slots.map((s) => ({
                toolId: s.slotIndex,
                color: s.colorHex,
                material: s.material,
                ...(s.subType ? { subType: s.subType } : {}),
                ...(s.vendor ? { vendor: s.vendor } : {}),
              })),
            };
          }
        } catch {
          // If printer query fails or printer is offline, plan against project physical filaments
        }
      }

      const plan = this.canonicalProject.planRecreateModelColors(effectiveOptions);
      if (plan.matches.length === 0) {
        this.setStatus(
          t('workspace.orcaWorkspace.noColorsToRecreate', 'No model colors to match; add a model to the plate first.'),
        );
        return false;
      }

      let overrides: ReadonlyMap<string, FilamentId> | undefined;
      if (typeof document !== 'undefined' && document.body) {
        const result = await askRecreateModelColors(plan, this.getVirtualFilamentLibrarySnapshot());
        if (!result.confirmed) {
          this.setStatus(t('workspace.orcaWorkspace.recreateColorsCancelled', 'Recreate model colors cancelled.'));
          return false;
        }
        overrides = result.overrides;
      }

      const applied = await this.canonicalProject.recreateModelColors(plan, overrides);
      if (applied) {
        if (plan.printerSlotsToAdopt && plan.printerSlotsToAdopt.length > 0) {
          this.adoptPrinterFilamentPresets(
            plan.printerSlotsToAdopt.map((slot) => ({
              slotIndex: slot.toolId,
              colorHex: slot.color,
              material: slot.material,
              ...(slot.subType ? { subType: slot.subType } : {}),
              ...(slot.vendor ? { vendor: slot.vendor } : {}),
            })),
          );
          this.refreshPaintOverlays();
          this.recomputePreflight();
          this.onProfileChanged?.();
        }
        this.setStatus(
          t('workspace.orcaWorkspace.recreateColorsApplied', 'Recreated model colors with available filaments.'),
        );
      }
      return applied;
    } catch (error) {
      this.setStatus(t('workspace.orcaWorkspace.recreateColorsFailed', 'Recreating model colors failed.'));
      throw error;
    }
  }

  public build3mfBytes(): Uint8Array | null {
    this.setStatus(
      t(
        'workspace.orcaWorkspace.geometryOnly3MFExportIs',
        'Geometry-only 3MF export is unavailable; use canonical project save.',
      ),
    );
    return null;
  }

  public async exportPlate3mf(): Promise<void> {
    await this.editsSettled();
    if (this.persistence) {
      await this.persistence.save();
      return;
    }
    if (this.canonicalProject.getSummary().objectCount === 0) {
      this.setStatus(t('workspace.orcaWorkspace.nothingToExportAddA', 'Nothing to export — add a model first.'));
      return;
    }
    try {
      const { serialized: saved } = await this.canonicalProject.serializeProjectSnapshot(undefined, {
        purpose: 'manual',
      });
      if (!this.onDownloadFile) throw new Error('No download surface is available.');
      const filename = saved.suggestedFilename.replace(/\.3mf$/i, '') + '-export.3mf';
      this.onDownloadFile?.(filename, ownedArrayBuffer(saved.bytes), saved.mediaType);
      this.setStatus(t('workspace.orcaWorkspace.exported3mf', 'Plated geometry exported as 3MF.'));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(`${t('workspace.orcaWorkspace.export3mfFailed', 'Export 3MF failed')}: ${message}`);
    }
  }
  /** Export a read-only canonical .3mf snapshot without clearing dirty state (used by device continuity handoff). */
  public async exportProjectArchiveBytes(): Promise<{
    readonly bytes: Uint8Array;
    readonly filename: string;
    readonly mediaType: string;
  }> {
    await this.editsSettled();
    const snapshot = await this.canonicalProject.serializeProjectSnapshot(undefined, { purpose: 'manual' });
    return {
      bytes: snapshot.serialized.bytes,
      filename: snapshot.serialized.suggestedFilename,
      mediaType: snapshot.serialized.mediaType,
    };
  }

  // --- Save / Open Project (Orca File → Save / Open Project) -----------
  /** Save the project as a downloadable OrcaXR .3mf (File → Save Project). */
  public async saveProject(): Promise<void> {
    // A save holds every edit already made, not the state a queued one replaces.
    await this.editsSettled();
    if (this.persistence) {
      await this.persistence.save();
      return;
    }
    try {
      const snapshot = await this.canonicalProject.serializeProjectSnapshot(undefined, { purpose: 'manual' });
      const saved = snapshot.serialized;
      if (!this.onDownloadFile) throw new Error('No download surface is available.');
      this.onDownloadFile(saved.suggestedFilename, ownedArrayBuffer(saved.bytes), saved.mediaType);
      this.canonicalProject.acknowledgeProjectExport(snapshot.guard);
      const summary = this.canonicalProject.getSummary();
      recentProjectsStore.add({
        name: saved.suggestedFilename,
        storageOrigin: 'local-file',
        sizeBytes: saved.bytes.byteLength,
        plateCount: summary.plates.length,
        modelCount: summary.objectCount,
      });
      const warnings = saved.warnings?.length ?? 0;
      this.setStatus(
        `Project download started${warnings > 0 ? ` (${warnings} compatibility warning(s))` : ''}. The browser controls completion of the disk write.`,
      );
    } catch (error) {
      this.setStatus(`Project save failed: ${(error as Error).message}`);
      throw error;
    }
  }

  /** Restore a scene from OrcaXR project bytes (File → Open Project). */
  public async openProject(
    bytes: ArrayBuffer,
    filename = 'project.3mf',
    recoveryProof?: ProjectRecoveryProof,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (signal?.aborted || this.disposed) return false;
    if (bytes.byteLength === 0) throw new Error('The selected project is empty.');
    if (this.projectImportInProgress) throw new Error('Another project import preview is already open.');
    this.projectImportInProgress = true;
    try {
      const prepared = await this.canonicalProject.prepareCanonical3mfImport(
        new Uint8Array(bytes),
        {
          filename,
          mediaType: 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml',
        },
        signal,
        recoveryProof,
      );
      const preview = prepared.preview;
      const confirm = this.onProjectImportPreview;
      if (!confirm) {
        prepared.cancel('no import confirmation surface');
        throw new Error('Project import needs an explicit preview confirmation surface.');
      }
      // The preview exists to put a decision in front of the operator. There
      // are exactly three: a blocked import they must read, notices that lose
      // or reinterpret what they authored, and replacing work that is already
      // open. Opening a project into an EMPTY workspace is none of those — it
      // is just opening the file they picked — so it goes straight through.
      // Anything the importer repaired on the way in is reported afterwards.
      const replacesOpenWork = this.modelCount > 0;
      const needsDecision = preview.blocked || preview.requiredAcknowledgementIds.length > 0 || replacesOpenWork;
      let committed = false;
      try {
        const decision = needsDecision
          ? xb.core.renderer?.xr?.isPresenting
            ? await this.askXrProjectImport(preview, signal)
            : await confirm(preview, signal)
          : ({ confirmed: true, acknowledgedNoticeIds: [] } as ImportCommitConfirmation);
        if (preview.blocked) {
          const errors = preview.diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
          throw new Error(
            `The project import preview is blocked by ${errors.length || 1} unresolved problem${errors.length === 1 ? '' : 's'}.`,
          );
        }
        if (!decision) {
          this.setStatus(t('workspace.orcaWorkspace.projectOpenCancelled', 'Project open cancelled.'));
          return false;
        }
        if (this.persistence && !(await this.persistence.guardNavigation(recoveryProof ? 'recover' : 'open')))
          return false;
        if (signal?.aborted || this.disposed) return false;
        await this.canonicalProject.confirmImport(prepared, decision);
        committed = true;
      } finally {
        if (!committed) prepared.cancel('project open did not commit');
      }
      this.importedProjectOwnsSlicingConfiguration = true;
      this.profile = null;
      const slicing = this.canonicalProject.getSlicingConfiguration();
      const physical = [...slicing.filaments.physical].sort((left, right) => left.toolId - right.toolId);
      const slots = projectFilamentSlots(physical, this.palette.list());
      this.headFilaments = [...slots.heads];
      this.headNozzles = [...slots.nozzles];
      this.virtualFilaments = virtualFilamentsFromConfig({
        ...slicing.config,
        filament_colour: physical.map((filament) => filament.color),
      });
      if (physical.length > 0) this.palette.replace(slots.palette);
      this.synchronizePrinterMappingFromCanonicalConfig();
      this.unselectModel();
      this.onProfileChanged?.();
      this.recomputePreflight();
      const summary = this.canonicalProject.getSummary();
      recentProjectsStore.add({
        name: filename,
        storageOrigin: 'imported-archive',
        sizeBytes: bytes.byteLength,
        plateCount: summary.plates.length,
        modelCount: summary.objectCount,
      });
      this.setStatus(
        `Opened ${summary.projectName} — ${summary.objectCount} model${summary.objectCount === 1 ? '' : 's'}, ${summary.plates.length} plate${summary.plates.length === 1 ? '' : 's'}.` +
          this.describeImportRepairs(preview),
      );
      return true;
    } finally {
      this.projectImportInProgress = false;
      this.applyCatalogDefaultProfile().catch((error: unknown) =>
        this.setStatus(
          t('workspace.orcaWorkspace.profileDefaultsFailed', 'Profile defaults failed: {reason}', {
            reason: error instanceof Error ? error.message : String(error),
          }),
        ),
      );
    }
  }

  /**
   * One clause describing what the importer fixed on the way in, or '' when it
   * fixed nothing. Repairs no longer interrupt the open (see `openProject`), so
   * this is how they stay visible: the operator is told what happened, and undo
   * steps back through the whole import as one command if they disagree.
   */
  private describeImportRepairs(preview: ProjectImportPreview): string {
    const repaired = preview.repairs.length;
    const dropped = preview.droppedFields.length;
    if (repaired === 0 && dropped === 0) return '';
    const parts: string[] = [];
    if (repaired > 0) parts.push(`repaired ${repaired} item${repaired === 1 ? '' : 's'}`);
    if (dropped > 0) parts.push(`dropped ${dropped} unsupported field${dropped === 1 ? '' : 's'}`);
    return ` Automatically ${parts.join(' and ')} — undo to step back.`;
  }

  public listRecentProjects() {
    return recentProjectsStore.list();
  }

  public openRecentProject(id?: string): void {
    const list = recentProjectsStore.list();
    if (list.length === 0) {
      this.setStatus(t('workspace.orcaWorkspace.noRecentProjectsFound', 'No recent projects found.'));
      return;
    }
    const entry = id ? list.find((item) => item.id === id) : list[0];
    if (!entry) {
      this.setStatus(t('workspace.orcaWorkspace.recentProjectNotFound', 'Recent project not found.'));
      return;
    }
    this.setStatus(
      t(
        'workspace.orcaWorkspace.selectedRecentProjectUseOpen',
        'Selected recent project: {name}. Use Open Project to choose its file.',
        { name: entry.name },
      ),
    );
  }

  /**
   * Decide where canonical work may run. The browser engine is verified by
   * `verify:artifacts`, so it is always allowed. An external server is allowed
   * once it proves which engine it runs — matching WASM artifacts, or the
   * pinned Snapmaker Orca commit with the pinned patch set for a CLI build.
   * Otherwise the operator is told precisely what failed instead of getting a
   * blanket refusal, and nothing leaves the browser.
   */
  /**
   * Reserve slicing, wait until every edit already made is acknowledged, then
   * check there is something to slice and attest the engine route. Null when
   * another slice owns the slicer, the workspace closed, `ready` refused or no
   * route attests. A slice therefore never captures a state a queued edit is
   * about to replace.
   */
  private async prepareSlice(ready: () => boolean): Promise<Extract<AttestedProjectRoute, { attested: true }> | null> {
    if (this.activeCanonicalSlicer || this.sliceStarting) return null;
    this.sliceStarting = true;
    try {
      await this.editsSettled();
      if (this.disposed || !ready()) return null;
      return await this.resolveCanonicalSliceRoute();
    } finally {
      this.sliceStarting = false;
    }
  }

  private async resolveCanonicalSliceRoute(): Promise<Extract<AttestedProjectRoute, { attested: true }> | null> {
    const attestation = await SlicerClient.attestCapturedProjectRoute();
    if (!attestation.attested) {
      this.setStatus(
        `slice failed: the external slicer is not an attested engine route. ${attestation.reason} Disable the external slicer to use the verified browser engine.`,
      );
      return null;
    }
    if (!this.attestedEngineCanSliceProject(attestation)) return null;
    return attestation;
  }

  /**
   * Refuse a route whose engine would silently ignore part of the project.
   *
   * Attestation proves which build an external server runs, and so what it can
   * do: the native CLI build carries no wave-overhang port, so it would accept a
   * project with waves on, read none of the wave keys, and return G-code that
   * prints those overhangs as if the switch were off. Better to say so before
   * anything leaves the browser than to hand back a print that fails on the bed.
   */
  private attestedEngineCanSliceProject(route: Extract<AttestedProjectRoute, { attested: true }>): boolean {
    if (!engineSupports(route.engine, 'wave-overhangs') && this.canonicalProject.usesWaveOverhangs()) {
      this.setStatus(
        t(
          'workspace.orcaWorkspace.engineLacksWaveOverhangs',
          'slice failed: wave overhangs are on, but the external slicer runs the native Snapmaker Orca CLI, which has no wave-overhang support and would print those overhangs as if they were off. Disable the external slicer to slice in the browser engine, or turn wave overhangs off.',
        ),
      );
      return false;
    }
    const state = this.canonicalProject.getProjectSnapshot().state;
    const usesShortTower = state.plates.some(
      (plate) => plate.wipeTower?.enabled && effectivePlateNoSparseLayers(state, plate),
    );
    if (usesShortTower && !engineSupports(route.engine, 'safe-no-sparse-tower')) {
      this.setStatus(
        t(
          'workspace.orcaWorkspace.engineLacksShortPrimeTower',
          'slice failed: Short Prime Tower is on, but this slicer route does not attest safe no-sparse-layers support (patch 0005). Disable the external slicer or switch to a full-height prime tower.',
        ),
      );
      return false;
    }
    return true;
  }

  public async sliceNow() {
    const route = await this.prepareSlice(() => {
      const activePlate = this.canonicalProject.getSummary().plates.find((plate) => plate.id === this.activePlateId);
      if (activePlate && activePlate.instanceCount > 0) return true;
      this.setStatus(t('workspace.orcaWorkspace.noModelsToSlice', 'No models to slice.'));
      return false;
    });
    if (!route) return;
    const supportReport = await this.refreshSupportInterfaceEvaluation();
    if (supportReport.status === 'conflict' && supportReport.conflicts.length > 0) {
      this.setStatus(
        t(
          'workspace.supportInterface.sliceBlockedConflict',
          'Slice blocked: resolve the support interface conflict in Process settings before slicing.',
        ),
      );
      return;
    }
    await this.refreshShortPrimeTowerEvaluation(this.activePlateId);
    const startedAt = performance.now();
    const preflight = this.createLiveProfilePreflight();
    const outputVerifier: SliceOutputVerifierPort = {
      verify: async (input) => {
        const { createRustShortTowerOutputVerifier } = await import('../slicer/core/RustShortTowerVerifier');
        return createRustShortTowerOutputVerifier({
          evaluateShortPrimeTower: (plateId) => this.canonicalProject.evaluateShortPrimeTower({ plateId }),
        }).verify(input);
      },
    };
    const slicer = new CanonicalWorkspaceSlicer({
      workspace: this.canonicalProject,
      client: this.slicer,
      thumbnails: this.thumbnailPort(),
      route: route.route,
      externalEngine: route.externalEngine,
      engineKind: route.engine,
      maxThreads: 4,
      preflight,
      outputVerifier,
    });
    this.activeCanonicalSlicer = slicer;
    const unsubscribe = slicer.subscribe((status) => this.renderCanonicalSliceStatus(status));
    try {
      this.markPublishedGcodeStale();
      this.onSliceStateChanged?.(true);
      const result = await slicer.startCurrentPlate().completion;
      const plate = result.plates[0];
      if (!plate) throw new Error('The canonical slicer returned no active-plate output.');
      const gcode = new TextDecoder('utf-8', { fatal: true }).decode(plate.gcode);
      this.shortPrimeTowerLastFailure = null;
      this.shortPrimeTowerExcludedCorners = [];
      this.canonicalProject.setShortTowerWitness(plate.plateId, undefined);
      this.publishedGcode = {
        gcode,
        outputHash: plate.outputHash,
        plateId: plate.plateId,
        guard: {
          sourceRevision: result.sourceRevision,
          sourceHash: result.sourceHash,
          sourceAssetHash: result.sourceAssetHash,
        },
        ...(plate.shortPrimeTowerVerification
          ? { shortPrimeTowerVerification: plate.shortPrimeTowerVerification }
          : {}),
      };
      if (!this.revalidatePublishedGcode()) {
        throw new Error('The project changed while slicing; the stale result was discarded. Slice again.');
      }
      const elapsedMs = Math.round(performance.now() - startedAt);
      this.setStatus(
        describeSliceStatus({
          elapsedMs,
          byteLength: plate.gcode.byteLength,
          ...sliceStatusFigures(gcode),
          warnings: result.warnings.length,
        }),
      );
      // The engine job is complete. Preview owns its own worker and must not
      // retain the slicing slot while indexing the artifact.
      void this.showToolpathPreview(gcode);
      return;
    } catch (e) {
      if (e instanceof SlicePreflightError) this.publishPreflightResult(e.result);
      if (e instanceof ShortPrimeTowerVerificationError) {
        this.shortPrimeTowerLastFailure = e.verification;
        this.canonicalProject.setShortTowerWitness(this.activePlateId, e.verification.witness);
        this.rebuildWipeTowerGhost();
        this.emitShortPrimeTowerChange();
      }
      this.setStatus(`slice failed: ${(e as Error).message}`);
      this.revalidatePublishedGcode();
    } finally {
      unsubscribe();
      slicer.dispose();
      if (this.activeCanonicalSlicer === slicer) this.activeCanonicalSlicer = null;
      this.onSliceStateChanged?.(false);
    }
  }

  /**
   * Slice every printable plate in one canonical job and retain a per-plate
   * result. Each plate keeps its own G-code, output hash, and warnings; the
   * active plate's result also feeds the existing preview/download path, and
   * any project drift discards the whole set rather than publishing a mix.
   */
  public async sliceAllPlates(): Promise<number> {
    const route = await this.prepareSlice(() => {
      const summary = this.canonicalProject.getSummary();
      if (summary.plates.some((plate) => plate.printable && plate.instanceCount > 0)) return true;
      this.setStatus(t('workspace.orcaWorkspace.noPrintablePlateHasModels', 'No printable plate has models to slice.'));
      return false;
    });
    if (!route) return 0;
    const startedAt = performance.now();
    for (const plate of this.canonicalProject.getSummary().plates) {
      if (plate.printable && plate.instanceCount > 0) {
        await this.refreshShortPrimeTowerEvaluation(plate.id);
      }
    }
    const outputVerifier: SliceOutputVerifierPort = {
      verify: async (input) => {
        const { createRustShortTowerOutputVerifier } = await import('../slicer/core/RustShortTowerVerifier');
        return createRustShortTowerOutputVerifier({
          evaluateShortPrimeTower: (plateId) => this.canonicalProject.evaluateShortPrimeTower({ plateId }),
        }).verify(input);
      },
    };
    const slicer = new CanonicalWorkspaceSlicer({
      workspace: this.canonicalProject,
      client: this.slicer,
      thumbnails: this.thumbnailPort(),
      route: route.route,
      externalEngine: route.externalEngine,
      engineKind: route.engine,
      maxThreads: 4,
      preflight: this.createLiveProfilePreflight(),
      outputVerifier,
    });
    this.activeCanonicalSlicer = slicer;
    const unsubscribe = slicer.subscribe((status) => this.renderCanonicalSliceStatus(status));
    try {
      this.markPublishedGcodeStale();
      this.onSliceStateChanged?.(true);
      const result = await slicer.startAllPlates().completion;
      if (result.plates.length === 0) throw new Error('The canonical slicer returned no plate output.');
      const guard = {
        sourceRevision: result.sourceRevision,
        sourceHash: result.sourceHash,
        sourceAssetHash: result.sourceAssetHash,
      };
      const decoder = new TextDecoder('utf-8', { fatal: true });
      const plates = new Map<
        PlateId,
        {
          gcode: string;
          outputHash: string;
          plateId: PlateId;
          byteLength: number;
          warnings: readonly string[];
          shortPrimeTowerVerification?: ShortPrimeTowerVerification;
        }
      >();
      for (const plate of result.plates) {
        plates.set(plate.plateId, {
          gcode: decoder.decode(plate.gcode),
          outputHash: plate.outputHash,
          plateId: plate.plateId,
          byteLength: plate.gcode.byteLength,
          warnings: plate.warnings,
          ...(plate.shortPrimeTowerVerification
            ? { shortPrimeTowerVerification: plate.shortPrimeTowerVerification }
            : {}),
        });
      }
      this.publishedPlateGcode = { plates, guard };
      const active = plates.get(this.activePlateId) ?? [...plates.values()][0];
      this.publishedGcode = active
        ? {
            gcode: active.gcode,
            outputHash: active.outputHash,
            plateId: active.plateId,
            guard,
            ...(active.shortPrimeTowerVerification
              ? { shortPrimeTowerVerification: active.shortPrimeTowerVerification }
              : {}),
          }
        : null;
      if (!this.revalidatePublishedGcode()) {
        this.publishedPlateGcode = null;
        throw new Error('The project changed while slicing; the stale results were discarded. Slice again.');
      }
      const elapsedMs = Math.round(performance.now() - startedAt);
      const totalBytes = [...plates.values()].reduce((sum, entry) => sum + entry.byteLength, 0);
      const warningCount = result.warnings.length;
      this.setStatus(
        `SLICED ${plates.size} plate(s) in ${elapsedMs} ms\n${(totalBytes / 1024).toFixed(0)} KB total` +
          (warningCount > 0 ? `, ${warningCount} warning(s)` : ''),
      );
      if (active) void this.showToolpathPreview(active.gcode);
      return plates.size;
    } catch (error) {
      if (error instanceof SlicePreflightError) this.publishPreflightResult(error.result);
      if (error instanceof ShortPrimeTowerVerificationError) {
        this.shortPrimeTowerLastFailure = error.verification;
        this.canonicalProject.setShortTowerWitness(this.activePlateId, error.verification.witness);
        this.rebuildWipeTowerGhost();
        this.emitShortPrimeTowerChange();
      }
      this.setStatus(`slice failed: ${(error as Error).message}`);
      this.revalidatePublishedGcode();
      return 0;
    } finally {
      unsubscribe();
      slicer.dispose();
      if (this.activeCanonicalSlicer === slicer) this.activeCanonicalSlicer = null;
      this.onSliceStateChanged?.(false);
    }
  }

  /** Per-plate results retained by the last all-plate slice, if still valid. */
  public getPlateSliceResults(): readonly {
    plateId: PlateId;
    name: string;
    byteLength: number;
    warnings: readonly string[];
  }[] {
    const published = this.publishedPlateGcode;
    if (!published) return [];
    const names = new Map(this.canonicalProject.getSummary().plates.map((plate) => [plate.id, plate.name]));
    return [...published.plates.entries()].map(([plateId, entry]) => ({
      plateId,
      name: names.get(plateId) ?? 'Plate',
      byteLength: entry.byteLength,
      warnings: entry.warnings,
    }));
  }

  /** Slice all printable plates if needed, then download one named G-code artifact per plate (File → Export All Plates). */
  public async exportAllPlates(): Promise<number> {
    if (this.canonicalProject.getSummary().objectCount === 0) {
      this.setStatus(t('workspace.orcaWorkspace.noPrintablePlateHasModels', 'No printable plate has models to slice.'));
      return 0;
    }
    if (!this.publishedPlateGcode || !this.revalidatePublishedGcode()) {
      const sliced = await this.sliceAllPlates();
      if (sliced === 0) return 0;
    }
    return this.downloadAllPlateGcode();
  }

  /** Download each retained plate result as its own named artifact. */
  public downloadAllPlateGcode(): number {
    const published = this.publishedPlateGcode;
    if (!published || published.plates.size === 0) {
      this.setStatus(
        t(
          'workspace.orcaWorkspace.sliceAllPlatesBeforeDownloading',
          'Slice all plates before downloading their G-code.',
        ),
      );
      return 0;
    }
    if (!this.revalidatePublishedGcode()) {
      this.setStatus(
        t(
          'workspace.orcaWorkspace.theProjectChangedSinceThe',
          'The project changed since the last slice; slice again before downloading.',
        ),
      );
      return 0;
    }
    const names = new Map(this.canonicalProject.getSummary().plates.map((plate) => [plate.id, plate.name]));
    let downloaded = 0;
    for (const [plateId, entry] of published.plates) {
      this.onDownloadFile?.(plateGcodeFilename(names.get(plateId)), entry.gcode, 'text/plain');
      downloaded += 1;
    }
    this.setStatus(`Downloaded ${downloaded} plate G-code file(s).`);
    return downloaded;
  }

  public cancelSlice(): void {
    this.activeCanonicalSlicer?.cancelAll('Cancelled by user');
  }

  private renderCanonicalSliceStatus(status: SliceJobStatus): void {
    const message = status.progressMessage ?? status.phase.replaceAll('-', ' ');
    const percent = status.progressPercent ?? Math.round((status.completedPlateCount / status.totalPlateCount) * 100);
    this.setStatus(`Slicing: ${message}`, percent);
  }

  /**
   * Projection helper retained only for explicit geometry STL export.
   * Canonical slicing and preflight read the immutable graph/assets directly.
   */
  private printerGeometries(): THREE.BufferGeometry[] {
    this.plateAnchor.updateMatrixWorld(true);
    const plateInverse = new THREE.Matrix4().copy(this.plateAnchor.matrixWorld).invert();

    const conv = new THREE.Matrix4().set(
      1000,
      0,
      0,
      this.bedMm.x / 2,
      0,
      0,
      -1000,
      this.bedMm.y / 2,
      0,
      1000,
      0,
      0,
      0,
      0,
      0,
      1,
    );

    const geometries: THREE.BufferGeometry[] = [];
    for (const entry of this.models) {
      // Update the viewer (parent) FIRST: display.updateMatrixWorld reads
      // viewer.matrixWorld as-is, and for a model added since the last render
      // frame that world matrix is still stale, which misplaces exported models.
      entry.viewer.updateMatrixWorld(true);
      entry.display.updateMatrixWorld(true);
      const rel = new THREE.Matrix4().copy(plateInverse).multiply(entry.display.matrixWorld);

      const geo = (entry.display.geometry as THREE.BufferGeometry).clone();
      geo.applyMatrix4(rel);
      geo.applyMatrix4(conv);
      geometries.push(geo);
    }
    return geometries;
  }

  /**
   * Auto-position the wipe tower on the active plate using Chebyshev clearance scoring.
   * Commits the updated position through canonical plate commands.
   */
  /**
   * The plate's picture, for the G-code's thumbnail block.
   *
   * Sizes come from the printer's own `thumbnails` value — the U1 asks for
   * `48x48/PNG, 300x300/PNG`, the Centauri for `144x144` — because that is what
   * the machine's display was built to read. A value the browser cannot honour
   * is reported once rather than silently dropped: an unread thumbnail looks
   * exactly like no thumbnail, and the operator would have no way to tell which
   * they were looking at.
   */
  private thumbnailPort(): SliceThumbnailPort {
    // The plate being sliced, which is not the active one when every plate is:
    // each plate's file shows that plate, not whichever one is on screen.
    const renderer = new PlateThumbnailRenderer({
      renderer: xb.core.renderer,
      meshes: (plateId) => plateThumbnailMeshes(this.canonicalProject.surface.root, plateId),
    });
    return {
      requests: () => {
        const config = this.canonicalProject.getSlicingConfiguration().config;
        const { requests, problems } = parseThumbnailList(config.thumbnails ?? this.profile?.config?.thumbnails);
        for (const problem of problems) {
          console.warn(`[orcaxr] thumbnails: "${problem.entry}" is ${problem.reason}; it will not be written`);
        }
        return requests;
      },
      render: (request, plateId) => {
        const savedPreview = this.activeColorRemapPreview;
        if (savedPreview) this.clearColorRemapPreview();
        try {
          return renderer.render(request, plateId);
        } finally {
          if (savedPreview && !this.disposed) {
            this.setColorRemapPreview(savedPreview.revision, savedPreview.scopeObjectIds, savedPreview.colorBySource);
          }
        }
      },
    };
  }

  public async autoPlaceWipeTower(plateId: PlateId = this.activePlateId): Promise<WipeTowerPick | undefined> {
    try {
      const pick = await this.canonicalProject.autoPlaceWipeTower(plateId, {
        // `bedMm` is the printable area's far corner, not its size, and passing
        // it as one is what placed the tower against an edge the bed does not
        // have. The printable rectangle carries the origin as well, so hand
        // that over and leave the legacy extent as a last-ditch fallback.
        ...(printableAreaRect(this.profile?.config?.printable_area)
          ? { bedRectMm: printableAreaRect(this.profile?.config?.printable_area)! }
          : {}),
        bedSizeMm: [this.bedMm.x, this.bedMm.y],
      });
      this.rebuildWipeTowerGhost();
      this.recomputePreflight();
      this.setStatus(t('workspace.orcaWorkspace.autoPlacedWipeTower', 'Auto-placed wipe tower.'));
      return pick;
    } catch {
      this.setStatus(t('workspace.orcaWorkspace.autoPlaceWipeTowerFailed', 'Auto-place wipe tower failed.'));
      return undefined;
    }
  }

  /** Toggle wipe-tower auto-positioning (Section 1 pre-flight). */
  public async setWipeTowerAuto(on: boolean): Promise<void> {
    this.wipeTowerAuto = on;
    if (on) {
      await this.autoPlaceWipeTower(this.activePlateId);
    }
    this.setStatus(
      on
        ? t('workspace.orcaWorkspace.wipeTowerAutoEnabled', 'Auto-position wipe tower enabled.')
        : t('workspace.orcaWorkspace.wipeTowerAutoDisabled', 'Auto-position wipe tower disabled.'),
    );
  }

  /** Fail closed until canonical active-plate validation has produced evidence. */
  public hasBlockingPreflight(): boolean {
    return !this.preflightResult?.canSlice;
  }

  /** Recompute the same canonical/profile-aware preflight used by slicing. */
  public recomputePreflight(): void {
    this.revalidatePublishedGcode();
    this.rebuildWipeTowerGhost();
    try {
      const snapshot = this.canonicalProject.createCanonicalSliceSource().capture();
      const result = this.createLiveProfilePreflight().evaluate(snapshot, this.activePlateId);
      this.publishPreflightResult(result);
    } catch (error) {
      this.publishPreflightResult(canonicalPreflightUnavailable(this.activePlateId, error));
    }
  }

  private publishPreflightResult(result: CanonicalSlicePreflightResult): void {
    this.preflightResult = result;
    this.onPreflight?.(result);
  }

  public async fixSelectedModel(): Promise<void> {
    const volumes = this.paintableSelectedVolumes();
    if (volumes.length === 0) {
      this.setStatus(t('workspace.orcaWorkspace.selectAModelToRepair', 'Select a model to repair.'));
      return;
    }
    for (const volumeId of volumes) {
      try {
        this.setStatus(t('workspace.orcaWorkspace.repairingModel', 'Repairing model mesh...'));
        const stlBytes = this.canonicalProject.exportVolumeToBinaryStl(volumeId);
        const repairedBuffer = await this.slicer.repair(stlBytes.buffer as ArrayBuffer);
        const decoded = decodeStl(new Uint8Array(repairedBuffer), {
          filename: 'repaired.stl',
          limits: DEFAULT_MODEL_IMPORT_LIMITS,
          format: 'stl-binary',
        });
        const repMesh = decoded.objects[0]?.volumes[0]?.mesh;
        if (!repMesh) {
          throw new Error(t('workspace.orcaWorkspace.repairReturnedEmpty', 'Repair returned empty mesh'));
        }
        await this.canonicalProject.applyRepairedVolumeMesh(volumeId, repMesh.positions, repMesh.indices);
      } catch (e: any) {
        const errorMsg = `${t('workspace.orcaWorkspace.repairFailed', 'Repair failed:')} ${e.message}`;
        this.setStatus(errorMsg);
        return;
      }
    }
    this.refreshPaintOverlays();
    this.recomputePreflight();
    this.setStatus(
      t(
        'workspace.orcaWorkspace.modelRepairedSuccess',
        'Model repaired successfully. Painting was reset; undo restores both.',
      ),
    );
  }

  public async booleanModels(op: 'UNION' | 'A_NOT_B' | 'INTERSECTION'): Promise<void> {
    const summary = this.canonicalProject.getSummary();
    const activePlateId = summary.activePlateId;
    const selected = summary.selectedInstanceIds.filter(
      (id) => this.canonicalProject.getInstance(id)?.plateId === activePlateId,
    );
    let targetId: InstanceId | undefined;
    let otherId: InstanceId | undefined;

    if (selected.length === 2) {
      targetId = selected[0];
      otherId = selected[1];
    } else if (selected.length === 1) {
      targetId = selected[0];
      const allPlateInstances = this.models
        .map((m) => m.instanceId)
        .filter((id) => this.canonicalProject.getInstance(id)?.plateId === activePlateId && id !== targetId);
      if (allPlateInstances.length === 1) {
        otherId = allPlateInstances[0];
      }
    }

    if (!targetId || !otherId) {
      this.setStatus(
        t('workspace.orcaWorkspace.selectTwoModelsForBoolean', 'Select two models on the plate for boolean operation.'),
      );
      return;
    }

    try {
      this.setStatus(t('workspace.orcaWorkspace.performingBoolean', 'Performing boolean operation...'));
      const stlA = this.canonicalProject.exportInstanceToWorldBinaryStl(targetId);
      const stlB = this.canonicalProject.exportInstanceToWorldBinaryStl(otherId);
      const resultBuffer = await this.slicer.boolean(stlA.buffer as ArrayBuffer, stlB.buffer as ArrayBuffer, op);
      const decoded = decodeStl(new Uint8Array(resultBuffer), {
        filename: 'boolean.stl',
        limits: DEFAULT_MODEL_IMPORT_LIMITS,
        format: 'stl-binary',
      });
      const mesh = decoded.objects[0]?.volumes[0]?.mesh;
      if (!mesh) {
        throw new Error(t('workspace.orcaWorkspace.booleanReturnedEmpty', 'Boolean operation returned empty mesh'));
      }
      await this.canonicalProject.applyBooleanMesh(targetId, otherId, mesh.positions, mesh.indices, op);
      this.refreshPaintOverlays();
      this.recomputePreflight();
      this.setStatus(
        t(
          'workspace.orcaWorkspace.booleanCompleted',
          'Boolean operation completed. Painting was reset; undo restores both.',
        ),
      );
    } catch (e: any) {
      const errorMsg = `${t('workspace.orcaWorkspace.booleanFailed', 'Boolean operation failed:')} ${e.message}`;
      this.setStatus(errorMsg);
    }
  }

  /**
   * Open the Smart Paint flow. The assistant is not called here: consent, the
   * prompt, and an explicit apply all happen in the panel, so activating the
   * tool never sends anything.
   */
  async smartPaint(): Promise<void> {
    this.smartPaintError = undefined;
    this.setStatus(
      this.paintableSelectedVolumes().length === 1
        ? 'Smart Paint: allow what may be sent, describe the regions, then ask the assistant.'
        : 'Select one model part to use Smart Paint.',
    );
    this.onSmartPaintStateChanged?.();
  }

  /** The same flow with a reference image; the image needs its own consent. */
  async smartPaintImage(): Promise<void> {
    this.smartPaintError = undefined;
    this.setStatus(
      this.smartPaintImageBase64 === undefined
        ? 'Attach a reference image, allow sending it, then ask the assistant.'
        : 'Smart Paint: allow sending the attached image, then ask the assistant.',
    );
    this.onSmartPaintStateChanged?.();
  }
}

/**
 * Present an imported project's embedded configuration as the preflight
 * target. Nothing is invented: the project's own effective config supplies the
 * build volume and nozzle map, and each physical filament contributes only the
 * fields it actually declares. Canonical values are projected to the same
 * engine wire strings a catalog profile carries.
 */
/** The lowest local Z of a part's own geometry — where a brim ear belongs. */
/** The lowest Z of an object's model parts in object space. */
/**
 * Whether two guarded action lists would render the same controls. Rebuilding
 * the row on every status tick would re-create the panels a ray is currently
 * hovering, which drops the hold mid-gesture.
 */
function sameGuardedActions(left: readonly GuardedPrinterAction[], right: readonly GuardedPrinterAction[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((action, index) => {
    const other = right[index];
    return (
      action.command === other.command &&
      action.enabled === other.enabled &&
      action.label === other.label &&
      action.holdMs === other.holdMs
    );
  });
}
