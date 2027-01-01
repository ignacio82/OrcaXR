import type { PrintJobConfirmation } from '../printer/PrinterSessionController';
import { initializationBlock, initializationBlockReason } from '../startup/InitializationPolicy';
/**
 * ActionRegistry — the ONE declaration of everything OrcaXR can do.
 *
 * Both shells render from this list, so presentation reachability cannot drift
 * silently. A surface-specific exclusion must live here with an exact reason;
 * for example, an XR control is withheld while its only completion flow is a
 * DOM dialog.
 * Presentation metadata and executable capability truth are deliberately
 * separate. A visible control can therefore describe an unavailable upstream
 * outcome without pretending that a status message is an implementation.
 *
 * Handlers receive an {@link ActionContext} plus bounded transient invocation
 * data — they never touch presentation nodes, so the same guarded code path
 * runs from DOM, XR, keyboard, automation, or the command palette.
 */
import type { EmbossRecipePatch } from '../workspace/OrcaWorkspace';
import type { ActionContext } from './ActionContext';
import type { FilamentId, PlateId } from '../project/domain/ids';
import type { ConfigMap } from '../project/domain/model';
import type { ObjectTreeEntityRef } from '../project/objects';
import type { ScopedOverrideTarget } from '../project/scopedOverrides';
import type { PrinterConsoleOperation } from '../printer/PrinterConsole';
import type { PrinterStorageOperation } from '../printer/PrinterStorage';
import type { PresetLibraryOperation } from '../settings/presets/PresetLibrary';
import type { CalibrationHistoryOperation } from '../project/calibration/history';
import type { AssemblyAlignmentKind } from '../project/objects/assembly';
import type { PaintChannel, PaintToolKind } from '../project/painting/PaintStrokeService';
import type { GcodePreviewViewPatch } from '../slicer/GcodePreviewSession';
import type {
  CanonicalFilamentAssignableEntityRef,
  CanonicalLayerEventMutationRequest,
  CanonicalSemanticLayerRangeRequest,
  CanonicalSemanticVolumeRoleRequest,
  CanonicalVirtualFilamentMutationRequest,
} from '../workspace/CanonicalWorkspaceController';
import type { RecreateModelColorsOptions } from '../project/filaments/recreateModelColors';
import type { ModelColorScope } from '../project/filaments/colorUsage';
import {
  parityHelpHrefForTask,
  parityTaskForAction,
  registryMetadataTestId,
  type ParityTaskId,
} from './CapabilityEvidence';
import type { UiStateShape } from './UiState';
import type { AsyncSessionAcknowledgement, AsyncSessionGuard } from '../project/AsyncEditorSession';
import type { InstanceTransformChange } from '../project/objects/transformCommands';
import type { InstanceId } from '../project/domain/ids';
import type { Vec3 } from '../project/domain/model';

/** Top-level taxonomy. Powers the Add/Tools menus, inspector, command palette. */
export type GroupId =
  | 'file'
  | 'edit'
  | 'view'
  | 'scene'
  | 'paint'
  | 'slice'
  | 'filament'
  | 'output'
  | 'calibration'
  | 'advanced'
  | 'help'
  | 'system';

/**
 * Where an action surfaces:
 *  - `primary`   — always-visible primary bar (Load / Slice / Preview / Download)
 *  - `toolbar`   — the left tool rail (modal gizmos, paint)
 *  - `menu`      — grouped `Add ▾` / `Tools ▾` popovers
 *  - `inspector` — contextual controls inside the right inspector panel
 * Every action is also reachable by name from the command palette.
 */
export type Disclosure = 'primary' | 'toolbar' | 'menu' | 'inspector';

export type CapabilityStatus = 'implemented' | 'partial' | 'unavailable' | 'blocked';

export type ActionSurface =
  | 'dom-scene'
  | 'xr-scene'
  | 'dom-primary'
  | 'dom-toolbar'
  | 'dom-menu'
  | 'dom-inspector'
  | 'dom-context'
  | 'command-palette'
  | 'keyboard'
  | 'xr-primary'
  | 'xr-toolbar'
  | 'xr-menu'
  | 'xr-inspector'
  | 'xr-context'
  | 'automation';

/**
 * What a context menu was opened *on* (P11.2).
 *
 * Upstream has two: right-click a model and right-click the bed. Empty space is
 * the plate rather than a third target, because that is what a right-click on
 * the bed means to the person doing it — "do something to this plate" — and a
 * menu that split them would ask the operator to know where the plate ends.
 */
export type ContextTarget = 'object' | 'plate';

export type PrerequisiteId =
  | 'has-model'
  | 'has-selection'
  | 'has-model-selection'
  | 'has-instance-selection'
  | 'has-clipboard'
  | 'has-gcode'
  | 'preview-available'
  | 'has-two-models'
  | 'has-multiple-plates'
  | 'not-slicing'
  | 'preflight-clear'
  | 'projection-healthy'
  | 'printer-printing'
  | 'printer-paused'
  | 'printer-job-active'
  | 'printer-connected';

export interface Capability {
  status: CapabilityStatus;
  /** Required unless status is implemented. Shown verbatim when disabled. */
  reason?: string;
  surfaces: readonly ActionSurface[];
  prerequisites: readonly PrerequisiteId[];
  /**
   * Evidence IDs for this declared status. `actions.registry.metadata-only.*`
   * proves registry metadata/reachability only, never behavioral acceptance.
   */
  testIds: readonly string[];
  /** Exact owning task in the pinned parity plan. */
  parityTaskId: ParityTaskId;
  /** Link to the owning task's real, linkable phase heading. */
  helpHref: string;
}

/** Transient, non-canonical target data supplied by a presentation surface. */
export interface ActionInvocation {
  /** Complete stable-ID poses. Local ownership/cancellation stay outside the wire payload. */
  readonly transformEdit?: TransformEditRequest;
  readonly layOnFace?: { readonly instanceId: InstanceId; readonly localNormal: Vec3 };
  /** A failed startup capability; omitted to recover all failed capabilities. */
  readonly startupFeatureId?: string;
  readonly recoverySessionId?: string;
  /** Exact plate selected by a plate-local control; omitted for the active plate. */
  plateId?: PlateId;
  /** Revision-bound target emitted by the canonical plate manager. */
  plateTarget?: {
    readonly plateId: PlateId;
    readonly sourceRevision: number;
  };
  /** Bounded canonical plate rename request. */
  plateRename?: {
    readonly plateId: PlateId;
    readonly nextName: string;
    readonly sourceRevision: number;
  };
  /** Complete ordered plate-ID permutation from one canonical snapshot. */
  plateReorder?: {
    readonly orderedPlateIds: readonly PlateId[];
    readonly sourceRevision: number;
  };
  /** Canonical include/exclude request for one plate. */
  platePrintable?: {
    readonly plateId: PlateId;
    readonly printable: boolean;
    readonly sourceRevision: number;
  };
  /** Auto-place wipe tower invocation options. */
  wipeTowerAuto?: {
    readonly enabled?: boolean;
    readonly plateId?: PlateId;
  };
  /** Optional wave-overhang calibration coupon preset (`screening` default). */
  readonly waveCouponPreset?: 'screening' | 'cantilever';
  /** Optional parameters for `support_interface_apply` and `support_interface_clear`. */
  readonly supportInterface?: {
    readonly candidateSlot?: number;
    readonly polymerFamily?: string;
    readonly targetObjectId?: string;
    readonly keepStandardSupports?: boolean;
  };
  /** Optional parameters for `short_prime_tower_apply` and `short_prime_tower_disable`. */
  readonly shortPrimeTower?: {
    readonly excludedCorners?: readonly ('backLeft' | 'backRight' | 'frontLeft' | 'frontRight' | 'largestClearance')[];
  };
  /** Complete raw engine-wire settings maps guarded by their canonical source. */
  projectSettingsApply?: {
    readonly inheritedConfig: Readonly<ConfigMap>;
    readonly overrides: Readonly<ConfigMap>;
    readonly sourceRevision: number;
    readonly sourceHash: string;
  };
  /**
   * Complete next override map for one addressed node, guarded by the snapshot
   * it was drafted against. The map is the whole scope, not a patch, so an
   * omitted key means "inherit" rather than "leave alone".
   */
  scopedSettingsApply?: {
    readonly target: ScopedOverrideTarget;
    readonly overrides: Readonly<ConfigMap>;
    readonly sourceRevision: number;
    readonly sourceHash: string;
  };
  /** One printer-storage operation requested by a storage surface (P9.5). */
  printerStorage?: PrinterStorageOperation;
  /** One console command or macro invocation requested by a console surface (P9.6). */
  printerConsole?: PrinterConsoleOperation;
  /** Offset into the printer's own job ordering, for a paged history surface. */
  printHistoryStart?: number;
  /** Camera the surface wants shown; omitted keeps the current selection. */
  printerCameraUid?: string;
  /** Single-use confirmation bound to the intent captured at gesture start. */
  printJobConfirmation?: PrintJobConfirmation;
  /** One calibration-ledger change requested by a history surface (P8.5). */
  calibrationHistory?: CalibrationHistoryOperation;
  /** One preset-library change requested by a setup surface (P6.4). */
  presetLibrary?: PresetLibraryOperation;
  /** Exact canonical entity set requested by an Objects surface. */
  objectsSelection?: {
    readonly refs: readonly ObjectTreeEntityRef[];
    readonly primary?: ObjectTreeEntityRef;
  };
  /** Bounded canonical rename request from an inline Objects editor. */
  objectsRename?: {
    readonly entity: Extract<ObjectTreeEntityRef, { kind: 'object' | 'volume' }>;
    readonly name: string;
  };
  /** Canonical row requested by an Objects reveal control. */
  objectsReveal?: ObjectTreeEntityRef;
  /** Revision-guarded stable-ID assignment requested by an Objects inspector. */
  objectsFilamentAssignment?: {
    readonly entities: readonly CanonicalFilamentAssignableEntityRef[];
    readonly filamentId: FilamentId | null;
    readonly sourceRevision: number;
    readonly sourceHash: string;
  };
  /** Revision/hash/object-bound conversion of one existing semantic volume. */
  semanticVolumeRole?: CanonicalSemanticVolumeRoleRequest;
  /** Revision/hash/object-bound height-range lifecycle request. */
  semanticLayerRange?: CanonicalSemanticLayerRangeRequest;
  /** Revision-guarded add/edit/delete of one authored layer event. */
  layerEventMutation?: CanonicalLayerEventMutationRequest;
  /** Complete revision/hash-guarded FullSpectrum add/edit/duplicate/toggle/delete request. */
  virtualFilamentMutation?: CanonicalVirtualFilamentMutationRequest;
  /** Explicit app preference plus the pinned count-bound confirmation, when required. */
  fullSpectrumAutoPairPreference?: {
    readonly enabled: boolean;
    readonly confirmedPhysicalCount?: number;
  };
  /** Bounded filament remap request across all canonical usages. */
  filamentRemap?: {
    readonly sourceIds: readonly FilamentId[];
    readonly destinationId: FilamentId;
  };
  /** Options for matching/recreating model colors using available filaments / FullSpectrum. */
  recreateModelColors?: RecreateModelColorsOptions;
  /** Optional explicit scope when opening Change Model Colors (`model_remap_colors`). */
  changeModelColorsScope?: ModelColorScope;
  /**
   * Bounded colour-paint configuration from a paint surface. `filamentId`
   * carries a stable physical or mixed identity; `null` selects erase-to-inherit.
   */
  /** Bounded G-code preview view change from a viewer surface. */
  previewView?: GcodePreviewViewPatch;
  paintConfiguration?: {
    /** Facet channel the next stroke authors. */
    readonly channel?: PaintChannel;
    /** Assigned state for a non-colour channel, e.g. `enforce`. */
    readonly channelState?: string | boolean;
    readonly filamentId?: FilamentId | null;
    readonly mode?: 'paint' | 'erase';
    readonly tool?: PaintToolKind;
    readonly radiusMm?: number;
    readonly smartFillAngleDegrees?: number;
    readonly heightRangeMm?: number;
    readonly gapAreaMm2?: number;
  };
  /**
   * Bounded Smart Paint change from the assistant panel. Consent is explicit
   * per payload kind, and a region destination is a stable canonical state —
   * never a predicted colour.
   */
  smartPaint?: {
    readonly consent?: { readonly geometry?: boolean; readonly image?: boolean };
    readonly prompt?: string;
    /** Base64 reference image, or `null` to detach the current one. */
    readonly imageBase64?: string | null;
    readonly region?: { readonly id: string; readonly value: string | boolean | null };
  };
  /** Index of the placed brim ear to remove. */
  brimEarIndex?: number;
  /** Front radius, in millimetres, for the next placed brim ear. */
  brimEarRadiusMm?: number;
  /** Percent of triangles to remove, matching the pinned decimate ratio. */
  simplifyRatio?: number;
  /**
   * Drive decimation by quadric error instead of by count — the pinned
   * `use_count` switch, inverted. When set, `simplifyMaxError` is the limit and
   * `simplifyRatio` is ignored.
   */
  simplifyByError?: boolean;
  /** Largest quadric error a collapse may cost, when driving by error. */
  simplifyMaxError?: number;
  /** Exploded-view factor; 1 is fully assembled. View state, never canonical. */
  explosionFactor?: number;
  /** Which pinned calibration the parameter surface is configuring. */
  calibrationWorkflowId?: string;
  /** One calibration parameter, as typed; the form owns the parsing. */
  calibrationParameter?: { readonly key: string; readonly text: string };
  /**
   * Bounded emboss request. The font arrives as bytes the operator picked: a
   * browser cannot enumerate installed fonts and the CSP forbids fetching one,
   * so there is no name-only form of this parameter.
   */
  emboss?: {
    readonly font?: { readonly name: string; readonly bytes: Uint8Array };
    readonly recipe?: EmbossRecipePatch;
  };
  /**
   * Bounded SVG-part request. The drawing arrives as text the operator picked;
   * nothing is fetched, so there is no URL form of this parameter.
   */
  svg?: {
    readonly drawing?: { readonly name: string; readonly source: string };
    readonly size?: { readonly depthMm?: number; readonly widthMm?: number };
  };
  /** Bounded assembly alignment request from the Measure panel. */
  assemblyAlignment?: {
    readonly kind: AssemblyAlignmentKind;
    /** Millimetres for `parallel-distance`, degrees for `around-face-center`. */
    readonly parameter?: number;
  };
  /** Bounded `.3mf` `Auxiliaries/` attachment request from the Project card or command surface. */
  auxiliary?: {
    readonly path?: string;
    readonly newPath?: string;
    readonly bytes?: Uint8Array;
    readonly mediaType?: string;
    readonly label?: string;
  };
  /** Bounded external CAD/mesh model import request routed from MCP automation. */
  externalModelImport?: ExternalModelImportInvocation;
}

export interface ExternalModelImportOutcome {
  readonly objectIds: readonly string[];
  readonly classification: 'static_mesh' | 'imported_brep_baked' | 'parametric_recipe_attached';
  readonly editableParams: boolean;
  readonly maxDimensionMm?: number;
  readonly minDimensionMm?: number;
  readonly bedWidthMm: number;
  readonly bedDepthMm: number;
  readonly bedHeightMm?: number;
  readonly notices: readonly string[];
  readonly printability?: Readonly<Record<string, unknown>>;
}

export interface ExternalModelImportInvocation {
  readonly filename: string;
  readonly bytes: Uint8Array;
  readonly targetPlateId?: string;
  readonly onOutcome?: (outcome: ExternalModelImportOutcome) => void;
}

export interface TransformEditRequest {
  readonly changes: readonly InstanceTransformChange[];
  readonly gestureId?: string;
  readonly guard?: AsyncSessionGuard;
  readonly signal?: AbortSignal;
}

/** A result is an actual command acknowledgement, never a later queried snapshot. */
export interface ActionResult {
  readonly kind: 'project-edit';
  readonly acknowledgement: AsyncSessionAcknowledgement<void>;
}
export type ActionInvocationResult =
  | { readonly invoked: false; readonly reason: string }
  | { readonly invoked: true; readonly result: void | ActionResult };

export type ActionHandler = (
  ctx: ActionContext,
  invocation: Readonly<ActionInvocation>,
  surface?: ActionSurface,
) => void | ActionResult | Promise<void | ActionResult>;

/** Source presentation before ActionRegistry attaches validated capability truth. */
export interface ActionDefinition {
  /** Stable id; matches the MCP tool id where a 1:1 tool exists. */
  id: string;
  label: string;
  /** Semantic icon key resolved by `ui/icons.ts` for each shell. */
  icon: string;
  group: GroupId;
  disclosure: Disclosure;
  /**
   * For `disclosure: 'menu'` actions: which header menu they live under. The
   * order here is the left-to-right menu-bar order, mirroring Snapmaker Orca's
   * File / Edit / View / Add / Tools / Calibration / Help menu bar.
   */
  menuSection?: MenuSection;
  /** One-line description for tooltips / the command palette. */
  hint?: string;
  /** For toolbar tools: the tool this action selects (drives active state). */
  tool?: string;
  /**
   * Context menus this action belongs to, if any (P11.2).
   *
   * A context menu is a *placement*, not a second catalog: an action names the
   * targets it makes sense on, and every shell renders the same set with the
   * same availability. An action that needs a payload the menu cannot supply
   * stays out — a row that can only report "pick one first" is worse than no
   * row, because the operator already picked one.
   */
  context?: readonly ContextTarget[];
  /**
   * Canonical Android MCP tool this action drives, when one exists. Several UI
   * actions may map onto one tool (e.g. the six `add_primitive_*` buttons →
   * `add_primitive`). The parity test asserts every `mcpTool` is a real member
   * of the 163-tool MCP surface, tying the web UI to the canonical catalogue.
   */
  mcpTool?: string;
  /** Keyboard gestures routed through this same registry entry. */
  shortcuts?: readonly string[];
  /** Default true. Return false to render disabled for the given state. */
  isEnabled?(s: Readonly<UiStateShape>): boolean;
  /** Default true. Return false to hide entirely for the given state. */
  isVisible?(s: Readonly<UiStateShape>): boolean;
  /**
   * Exact reason this action is intentionally withheld from immersive XR.
   * Use this only when the current handler crosses into a DOM-only flow; the
   * registry then omits the XR presentation surface instead of advertising a
   * control that cannot be completed in-headset.
   */
  xrUnsupportedReason?: string;
  /** Omitted for unavailable/blocked outcomes. */
  run?: ActionHandler;
}

/** Fully normalized entry returned by ActionRegistry. */
export type Action = ActionDefinition & { readonly capability: Capability };

/**
 * One action's user-facing text, read from the active catalogue.
 *
 * Four fields carry text an operator reads: the label, the tooltip, the reason
 * a control is disabled, and the reason it is absent from XR. The last two are
 * shown verbatim when something is withheld, which is precisely the moment an
 * untranslated sentence is least excusable — the operator is already blocked
 * and is being told why.
 */
function localizeAction(action: Action, source: ActionTextSource): Action {
  const label = source.t(`action.${action.id}.label`, action.label);
  const hint = action.hint === undefined ? undefined : source.t(`action.${action.id}.hint`, action.hint);
  const xrUnsupportedReason =
    action.xrUnsupportedReason === undefined
      ? undefined
      : source.t(`action.${action.id}.xrUnsupported`, action.xrUnsupportedReason);
  const reason =
    action.capability.reason === undefined
      ? undefined
      : source.t(`action.${action.id}.reason`, action.capability.reason);
  if (
    label === action.label &&
    hint === action.hint &&
    xrUnsupportedReason === action.xrUnsupportedReason &&
    reason === action.capability.reason
  ) {
    // The reference language resolves to the declared text, so identity is kept
    // rather than allocating a copy of the whole catalog per read.
    return action;
  }
  return {
    ...action,
    label,
    ...(hint === undefined ? {} : { hint }),
    ...(xrUnsupportedReason === undefined ? {} : { xrUnsupportedReason }),
    capability: reason === undefined ? action.capability : { ...action.capability, reason },
  };
}

/**
 * Why an action is hidden or disabled, so a surface (or a native shell, which
 * ports this registry) can explain it in its own words; `reason` stays the
 * English text.
 */
export type AvailabilityCode =
  | 'unknown-action'
  | 'not-offered'
  | 'xr-unsupported'
  | 'not-applicable'
  | 'capability'
  | 'unavailable'
  | 'startup-failed'
  | 'startup-loading'
  | 'prerequisite'
  | 'not-available';

export type ActionAvailability =
  | { state: 'hidden'; reason: string; code: AvailabilityCode }
  | { state: 'disabled'; reason: string; code: AvailabilityCode; prerequisite?: PrerequisiteId }
  | { state: 'enabled' };

/**
 * Menu-bar sections, in left-to-right order. Mirrors Snapmaker Orca's menu bar
 * (File / Edit / View / … Help) so a user of desktop Orca finds every command
 * where they expect it. `add` and `tools` are OrcaXR's consolidation of Orca's
 * top 3D toolbar (add primitive / import) and object operations.
 */
export type MenuSection = 'file' | 'edit' | 'view' | 'add' | 'tools' | 'calibration' | 'help';

export const MENU_SECTIONS: readonly { id: MenuSection; label: string }[] = [
  { id: 'file', label: 'File' },
  { id: 'edit', label: 'Edit' },
  { id: 'view', label: 'View' },
  { id: 'add', label: 'Add' },
  { id: 'tools', label: 'Tools' },
  { id: 'calibration', label: 'Calibration' },
  { id: 'help', label: 'Help' },
];

export interface ActionGroup {
  id: GroupId;
  label: string;
  icon: string;
  /** Sort order in menus / group selectors. */
  order: number;
}

/**
 * The XR menu's own section for everything the DOM shell puts in its
 * inspector. It is not an upstream menu, so it is named here rather than in
 * {@link MENU_SECTIONS}.
 */
export const XR_PANELS_SECTION_ID = 'xr-panels';

export const GROUPS: readonly ActionGroup[] = [
  { id: 'file', label: 'File', icon: 'file', order: 0 },
  { id: 'edit', label: 'Edit', icon: 'edit', order: 1 },
  { id: 'view', label: 'View', icon: 'view', order: 2 },
  { id: 'scene', label: 'Scene', icon: 'scene', order: 3 },
  { id: 'paint', label: 'Paint', icon: 'paint', order: 4 },
  { id: 'slice', label: 'Slice', icon: 'slice', order: 5 },
  { id: 'filament', label: 'Filament', icon: 'filament', order: 6 },
  { id: 'output', label: 'Output', icon: 'output', order: 7 },
  { id: 'calibration', label: 'Calibration', icon: 'calibration', order: 8 },
  { id: 'advanced', label: 'Advanced', icon: 'advanced', order: 9 },
  { id: 'help', label: 'Help', icon: 'help', order: 10 },
  { id: 'system', label: 'System', icon: 'system', order: 11 },
];

const CANONICAL_CUTOVER_GATED_REASONS = {} as const satisfies Readonly<Record<string, string>>;

const CANONICAL_CUTOVER_GATED_IDS = new Set<string>(Object.keys(CANONICAL_CUTOVER_GATED_REASONS));

const UNAVAILABLE_REASONS: Readonly<Record<string, string>> = {
  ...CANONICAL_CUTOVER_GATED_REASONS,
  help_config_folder: 'Browsers cannot reveal a native config folder; the web adaptation is not implemented yet.',
  // Not "not yet": the renderer's camera is created and owned by xrblocks as a
  // PerspectiveCamera, and inside a session WebXR supplies its own projection
  // matrix per view. Forcing an orthographic matrix onto it would render
  // orthographically while `Raycaster` still branched on the camera type, so
  // every pick would be computed against a projection the user is not looking
  // through — right-looking and wrong. Recorded as ADAPT-14.
  view_perspective_toggle:
    'Orthographic projection is unavailable: the render camera belongs to the XR runtime, which supplies its own perspective projection. See ADAPT-14.',
  view_auto_perspective:
    "Auto-switching needs an orthographic mode, which the XR runtime's camera does not offer. See ADAPT-14.",
  view_show_gcode_window: 'The G-code text inspector is not implemented yet.',
  tool_hollow:
    'Model hollowing (GLGizmoHollow) is SLA-only in pinned Snapmaker OrcaSlicer v2.3.5 and is not applicable to FFF printers (P5.3).',
};

const INSTANCE_SELECTION_PREREQUISITES = new Set([
  'edit_cut',
  'edit_copy',
  'edit_duplicate',
  'repair_model',
  'simplify_model',
  'drop_to_bed',
  'split_to_objects',
  'split_to_parts',
  'add_modifier',
  'add_support_enforcer',
  'add_support_blocker',
  'add_height_range',
  'set_negative_part',
  'variable_layer_height',
  'add_magnet',
  'tool_move',
  'tool_rotate',
  'tool_scale',
  'tool_lay_on_face',
  'tool_face_detector',
  'tool_paint',
  'tool_cut',
  'tool_smart_paint',
  'tool_smart_paint_image',
]);
const MODEL_SELECTION_PREREQUISITES = new Set(['edit_delete_selected', 'delete_models']);
const SELECTION_PREREQUISITES = new Set(['edit_deselect_all']);
const MODEL_PREREQUISITES = new Set([
  'edit_delete_all',
  'file_export_stl',
  'file_export_3mf',
  'view_show_labels',
  'view_show_overhang',
  'view_show_wireframe',
]);
const GCODE_PREREQUISITES = new Set([
  'file_export_gcode',
  'file_export_obj',
  'save_gcode_to_downloads',
  'send_to_printer',
]);
const TWO_MODEL_PREREQUISITES = new Set(['mesh_boolean_union', 'mesh_boolean_subtract', 'mesh_boolean_intersection']);

function prerequisitesFor(action: ActionDefinition): PrerequisiteId[] {
  const prerequisites: PrerequisiteId[] = [];
  if (INSTANCE_SELECTION_PREREQUISITES.has(action.id)) prerequisites.push('has-instance-selection');
  else if (MODEL_SELECTION_PREREQUISITES.has(action.id)) prerequisites.push('has-model-selection');
  else if (SELECTION_PREREQUISITES.has(action.id)) prerequisites.push('has-selection');
  if (MODEL_PREREQUISITES.has(action.id)) prerequisites.push('has-model');
  if (GCODE_PREREQUISITES.has(action.id)) prerequisites.push('has-gcode');
  if (action.id === 'toggle_preview' || action.id === 'preview_export_growth_video') {
    prerequisites.push('preview-available');
  }
  if (TWO_MODEL_PREREQUISITES.has(action.id)) prerequisites.push('has-two-models');
  if (action.id === 'edit_paste') prerequisites.push('has-clipboard');
  if (action.id === 'delete_plate') prerequisites.push('has-multiple-plates');
  if (action.id === 'file_save_project' || action.id === 'file_save_project_as') {
    prerequisites.push('projection-healthy');
  }
  if (action.id === 'slice_active_plate') {
    prerequisites.push('has-model', 'not-slicing', 'preflight-clear', 'projection-healthy');
  }
  if (action.id === 'printer_pause_print') prerequisites.push('printer-printing');
  if (action.id === 'printer_resume_print') prerequisites.push('printer-paused');
  if (
    action.id === 'printer_cancel_print' ||
    action.id === 'printer_pause_after_layer' ||
    action.id === 'printer_open_live_twin'
  ) {
    prerequisites.push('printer-job-active');
  }
  if (action.id === 'printer_toggle_light' || action.id === 'printer_toggle_follow') {
    prerequisites.push('printer-connected');
  }
  // Deliberately not gated on a job: a hard stop is what an operator reaches
  // for when the machine is doing something it should not be doing at all.
  return [...new Set(prerequisites)];
}

/**
 * Menu actions that also own a dedicated inspector control. Orca keeps these in
 * a menu, but the panel that configures them carries the same action as a
 * button; without the extra surface that button would be silently hidden.
 */
const INSPECTOR_MIRRORED = new Set([
  'send_to_printer',
  'view_webcam',
  'printer_preview_stored_file',
  'preview_export_growth_video',
  'printer_try_demo',
  // The Project page carries Open and Save beside what they act on, the way
  // upstream's Project tab does. Same action, second place to reach it.
  'file_open_project',
  'file_save_project',
]);

function surfacesFor(action: ActionDefinition): ActionSurface[] {
  const surfaces: ActionSurface[] = ['command-palette'];
  if (action.disclosure === 'primary') {
    surfaces.push('dom-primary');
    if (!action.xrUnsupportedReason) surfaces.push('xr-primary');
  } else if (action.disclosure === 'toolbar') {
    surfaces.push('dom-toolbar');
    if (!action.xrUnsupportedReason) surfaces.push('xr-toolbar');
  } else if (action.disclosure === 'menu') {
    surfaces.push('dom-menu');
    if (!action.xrUnsupportedReason) surfaces.push('xr-menu');
  } else {
    surfaces.push('dom-inspector');
    // An inspector action is reachable in XR through the Panels menu. Without
    // this, every printer, preset, calibration, and settings control would be
    // silently absent from the headset rather than declared unsupported — the
    // registry test below refuses that outcome.
    if (!action.xrUnsupportedReason) surfaces.push('xr-inspector');
  }
  if (INSPECTOR_MIRRORED.has(action.id) && !surfaces.includes('dom-inspector')) surfaces.push('dom-inspector');
  if (['tool_move', 'tool_rotate', 'tool_scale'].includes(action.id)) {
    surfaces.push('dom-inspector', 'dom-scene');
    if (!action.xrUnsupportedReason) surfaces.push('xr-scene');
  }
  if (action.id === 'tool_lay_on_face') surfaces.push('dom-scene');
  if (action.context?.length) {
    surfaces.push('dom-context');
    // Same rule as every other XR surface: an action withheld from the headset
    // for a stated reason is withheld here too, rather than advertised on a
    // panel where it cannot be completed.
    if (!action.xrUnsupportedReason) surfaces.push('xr-context');
  }
  if (action.shortcuts?.length) surfaces.push('keyboard');
  if (action.mcpTool) surfaces.push('automation');
  return surfaces;
}

function capabilityFor(action: ActionDefinition): Capability {
  const unavailableReason = UNAVAILABLE_REASONS[action.id];
  const status: CapabilityStatus = unavailableReason ? 'unavailable' : 'partial';
  const parityTaskId = parityTaskForAction(action.id);
  return {
    status,
    reason:
      unavailableReason ??
      `Local behavior exists, but Snapmaker v2.3.5 parity has not passed its full acceptance and evidence gate. Tracked by ${parityTaskId}.`,
    surfaces: surfacesFor(action),
    prerequisites: prerequisitesFor(action),
    testIds: status === 'unavailable' ? [] : [registryMetadataTestId(action.id, parityTaskId)],
    parityTaskId,
    helpHref: parityHelpHrefForTask(parityTaskId),
  };
}

const PREREQUISITES: Readonly<
  Record<
    PrerequisiteId,
    {
      met: (state: Readonly<UiStateShape>) => boolean;
      reason: string;
    }
  >
> = {
  'has-model': { met: (state) => state.modelCount > 0, reason: 'Load or create a model first.' },
  'has-selection': { met: (state) => state.hasSelection, reason: 'Select a model first.' },
  'has-model-selection': { met: (state) => state.hasModelSelection, reason: 'Select a model first.' },
  'has-instance-selection': {
    met: (state) => state.hasInstanceSelection,
    reason: 'Select a model instance for this action.',
  },
  'has-clipboard': { met: (state) => state.hasClipboard, reason: 'Copy or cut a model first.' },
  'has-gcode': { met: (state) => state.gcodeReady, reason: 'Slice successfully first.' },
  'preview-available': {
    met: (state) => state.mode === 'preview' || state.gcodeReady,
    reason: 'Slice successfully first.',
  },
  'has-two-models': { met: (state) => state.modelCount >= 2, reason: 'Add at least two models first.' },
  'has-multiple-plates': { met: (state) => state.plateCount > 1, reason: 'The only build plate cannot be deleted.' },
  'not-slicing': { met: (state) => !state.isSlicing, reason: 'Wait for the current slice to finish or cancel it.' },
  'preflight-clear': { met: (state) => !state.preflightBlocked, reason: 'Resolve blocking preflight errors first.' },
  'projection-healthy': {
    met: (state) => state.projectionHealthy,
    reason:
      'The 3D project projection failed for this revision; recover or reopen the project before saving or slicing.',
  },
  // Printer lifecycle prerequisites read the machine's own reported state, so a
  // job started from the printer's screen enables these exactly as one sent
  // from here does.
  'printer-printing': {
    met: (state) => state.printerJobState === 'printing',
    reason: 'The connected printer is not printing.',
  },
  'printer-paused': {
    met: (state) => state.printerJobState === 'paused',
    reason: 'The connected printer has no paused print.',
  },
  'printer-job-active': {
    met: (state) => state.printerJobState === 'printing' || state.printerJobState === 'paused',
    reason: 'The connected printer has no job to act on.',
  },
  'printer-connected': {
    met: (state) => state.printerJobState !== 'disconnected',
    reason: 'Connect to a printer first.',
  },
};

/**
 * Reads localized text for the registry (P10.4).
 *
 * Structurally typed rather than importing `Localizer`, so the registry — which
 * every headless test builds — does not acquire a localization dependency to
 * hold English text it already has.
 */
export interface ActionTextSource {
  t(id: string, source: string): string;
  readonly locale: string;
}

export class ActionRegistry {
  private actions: Action[] = [];
  private byId = new Map<string, Action>();
  private textSource?: ActionTextSource;
  private localized?: { locale: string; actions: Action[]; byId: Map<string, Action> };

  /** Register one action (throws on duplicate id — a parity/wiring bug). */
  add(definition: ActionDefinition): this {
    const capability = capabilityFor(definition);
    const canonicalCutoverGate = CANONICAL_CUTOVER_GATED_IDS.has(definition.id);
    if (
      (capability.status === 'unavailable' || capability.status === 'blocked') &&
      definition.run &&
      !canonicalCutoverGate
    ) {
      throw new Error(`ActionRegistry: ${capability.status} action "${definition.id}" must not have a handler`);
    }
    if ((capability.status === 'implemented' || capability.status === 'partial') && !definition.run) {
      throw new Error(`ActionRegistry: executable action "${definition.id}" has no handler`);
    }
    if (capability.status !== 'implemented' && !capability.reason?.trim()) {
      throw new Error(`ActionRegistry: ${capability.status} action "${definition.id}" needs a reason`);
    }
    if ((capability.status === 'implemented' || capability.status === 'partial') && capability.testIds.length === 0) {
      throw new Error(`ActionRegistry: executable action "${definition.id}" needs a test mapping`);
    }
    // Keep legacy implementations unreachable during the store-first cutover.
    // The registry is the invocation boundary, and only this exact audited set
    // may have a catalog handler deliberately stripped at registration time.
    const action: Action = {
      ...definition,
      ...(canonicalCutoverGate ? { run: undefined } : {}),
      capability,
    };
    if (this.byId.has(action.id)) {
      throw new Error(`ActionRegistry: duplicate action id "${action.id}"`);
    }
    this.byId.set(action.id, action);
    this.actions.push(action);
    return this;
  }

  addAll(actions: Iterable<ActionDefinition>): this {
    for (const a of actions) this.add(a);
    return this;
  }

  /**
   * Render this catalog in the operator's language.
   *
   * Localization is applied *here* rather than at each of the dozens of places
   * that draw a label, because a menu that translated and a tooltip that did
   * not is worse than an untranslated app: it looks like the translation is
   * broken rather than absent. Every shell already reads text through `all()`
   * and `get()`, so one seam covers DOM, XR, the palette, and context menus.
   *
   * Ids are derived from the action id, which is what lets the extractor take
   * them straight off the registry — there is no second table to maintain and
   * no way to add an action whose label escapes the catalogue.
   */
  useTextSource(source: ActionTextSource | undefined): this {
    this.textSource = source;
    this.localized = undefined;
    return this;
  }

  get(id: string): Action | undefined {
    return this.view().byId.get(id);
  }

  all(): readonly Action[] {
    return this.view().actions;
  }

  /** The catalog as declared, in English, whatever language is active. */
  allSource(): readonly Action[] {
    return this.actions;
  }

  /**
   * The localized view, rebuilt only when the language changes.
   *
   * Without a text source the declared objects are returned unchanged, so a
   * headless caller keeps referential identity and pays nothing.
   */
  private view(): { actions: Action[]; byId: Map<string, Action> } {
    const source = this.textSource;
    if (!source) return { actions: this.actions, byId: this.byId };
    if (this.localized?.locale === source.locale) return this.localized;
    const actions = this.actions.map((action) => localizeAction(action, source));
    const byId = new Map(actions.map((action) => [action.id, action]));
    this.localized = { locale: source.locale, actions, byId };
    return this.localized;
  }

  /** Actions with a given disclosure, optionally filtered by group. */
  byDisclosure(disclosure: Disclosure, group?: GroupId): Action[] {
    return this.view().actions.filter((a) => a.disclosure === disclosure && (group === undefined || a.group === group));
  }

  byGroup(group: GroupId): Action[] {
    return this.view().actions.filter((a) => a.group === group);
  }

  forSurface(surface: ActionSurface): Action[] {
    return this.view().actions.filter((action) => action.capability.surfaces.includes(surface));
  }

  /**
   * What a context menu on one target offers, in catalog order (P11.2).
   *
   * Order is the catalog's, not the caller's, so the same right-click gives the
   * same menu in the scene, in the Objects tree, and in the headset.
   */
  forContext(target: ContextTarget, surface: 'dom-context' | 'xr-context' = 'dom-context'): Action[] {
    return this.forSurface(surface).filter((action) => action.context?.includes(target));
  }

  availability(actionOrId: Action | string, surface: ActionSurface, state: Readonly<UiStateShape>): ActionAvailability {
    const action = typeof actionOrId === 'string' ? this.get(actionOrId) : actionOrId;
    if (!action) return { state: 'hidden', reason: 'Unknown action.', code: 'unknown-action' };
    if (!action.capability.surfaces.includes(surface)) {
      return surface.startsWith('xr-') && action.xrUnsupportedReason
        ? { state: 'hidden', reason: action.xrUnsupportedReason, code: 'xr-unsupported' }
        : { state: 'hidden', reason: `Not offered on ${surface}.`, code: 'not-offered' };
    }
    if (action.isVisible && !action.isVisible(state)) {
      return { state: 'hidden', reason: 'Not applicable in the current workspace state.', code: 'not-applicable' };
    }
    if (action.capability.status === 'unavailable' || action.capability.status === 'blocked') {
      return action.capability.reason === undefined
        ? { state: 'disabled', reason: 'Unavailable.', code: 'unavailable' }
        : { state: 'disabled', reason: action.capability.reason, code: 'capability' };
    }
    const startup = initializationBlock(action, state.initialization);
    if (startup) {
      return { state: 'disabled', reason: startup.reason, code: startup.failed ? 'startup-failed' : 'startup-loading' };
    }
    for (const prerequisite of action.capability.prerequisites) {
      const rule = PREREQUISITES[prerequisite];
      if (!rule.met(state)) return { state: 'disabled', reason: rule.reason, code: 'prerequisite', prerequisite };
    }
    if (action.isEnabled && !action.isEnabled(state)) {
      return { state: 'disabled', reason: 'Not available in the current workspace state.', code: 'not-available' };
    }
    return { state: 'enabled' };
  }

  async invoke(
    actionOrId: Action | string,
    surface: ActionSurface,
    ctx: ActionContext,
    state: Readonly<UiStateShape>,
    invocation: Readonly<ActionInvocation> = {},
  ): Promise<boolean> {
    return (await this.invokeWithResult(actionOrId, surface, ctx, state, invocation)).invoked;
  }

  /** Result-bearing invocations use the same availability boundary as ordinary actions. */
  async invokeWithResult(
    actionOrId: Action | string,
    surface: ActionSurface,
    ctx: ActionContext,
    state: Readonly<UiStateShape>,
    invocation: Readonly<ActionInvocation> = {},
  ): Promise<ActionInvocationResult> {
    const action = typeof actionOrId === 'string' ? this.get(actionOrId) : actionOrId;
    if (!action) return Object.freeze({ invoked: false, reason: 'Unknown action.' });
    const availability = this.availability(action, surface, state);
    if (availability.state !== 'enabled') {
      if (availability.state === 'disabled') {
        ctx.reportCapabilityUnavailable(action.label, availability.reason);
      }
      return Object.freeze({ invoked: false, reason: availability.reason });
    }
    const result = await action.run?.(ctx, invocation, surface);
    return Object.freeze({ invoked: true, result });
  }

  /** Compatibility wrappers for non-rendering callers; prefer availability(). */
  static enabled(a: Action, s: Readonly<UiStateShape>): boolean {
    if (a.capability.status === 'unavailable' || a.capability.status === 'blocked') return false;
    if (initializationBlockReason(a, s.initialization)) return false;
    for (const prerequisite of a.capability.prerequisites) {
      if (!PREREQUISITES[prerequisite].met(s)) return false;
    }
    return a.isEnabled ? a.isEnabled(s) : true;
  }
  static visible(a: Action, s: Readonly<UiStateShape>): boolean {
    return a.isVisible ? a.isVisible(s) : true;
  }
  static disabledReason(a: Action, s: Readonly<UiStateShape>): string | undefined {
    if (a.capability.status === 'unavailable' || a.capability.status === 'blocked') {
      return a.capability.reason;
    }
    const startup = initializationBlockReason(a, s.initialization);
    if (startup) return startup;
    for (const prerequisite of a.capability.prerequisites) {
      const rule = PREREQUISITES[prerequisite];
      if (!rule.met(s)) return rule.reason;
    }
    if (a.isEnabled && !a.isEnabled(s)) return 'Not available in the current workspace state.';
    return undefined;
  }
}
