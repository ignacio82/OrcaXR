/**
 * Pure TypeScript wire adapter for the Rust `orcaxr-project::supports::interface`
 * single tagged RPC (`SupportInterfaceRequest` / `SupportInterfaceReply`).
 *
 * Domain-pure: zero DOM, Three.js, or XRBlocks imports.
 */
import {
  decodeProjectSupportInterfaceReply,
  encodeProjectSupportInterfaceRequest,
  type ProjectCommandWire,
  type ProjectMachineSupportCapabilityWire,
  type ProjectMoonrakerFilamentSlotWire,
  type ProjectSupportCandidateSourceWire,
  type ProjectSupportInterfaceCandidateWire,
  type ProjectSupportInterfaceDiagnosticWire,
  type ProjectSupportInterfacePlanReportWire,
  type ProjectSupportInterfacePolymerGroupWire,
  type ProjectSupportInterfaceReplyWire,
  type ProjectSupportInterfaceRequestWire,
  type ProjectSupportInterfaceScopeWire,
  type ProjectSupportInterfaceSkippedObjectWire,
  type ProjectSupportInterfaceStatusWire,
  type ProjectSupportRemovalMethodWire,
} from '../../../../contracts/generated/project-intents';
import { createIntentTextEncoder } from '../PreparedProjectCommands';
import { sessionText } from '../ProjectSessionClient';

export type SupportInterfaceStatus = ProjectSupportInterfaceStatusWire;
export type MachineSupportCapability = ProjectMachineSupportCapabilityWire;
export type SupportInterfaceScope = ProjectSupportInterfaceScopeWire;
export type SupportRemovalMethod = ProjectSupportRemovalMethodWire;
export type SupportCandidateSource = ProjectSupportCandidateSourceWire;

export interface SupportInterfaceExternalSlot {
  readonly slotIndex: number;
  readonly colorHex: string;
  readonly material: string;
  readonly materialRaw?: string;
  readonly subType?: string;
  readonly vendor?: string;
  readonly present?: boolean;
  readonly nozzleDiameterMm?: number;
}

export interface SupportInterfaceCandidate {
  readonly slot: number;
  readonly filamentId?: string;
  readonly source: SupportCandidateSource;
  readonly adoptable: boolean;
  readonly matchedPresetId?: string;
  readonly materialFamily: string;
  readonly displayName: string;
  readonly removalMethod: SupportRemovalMethod;
  readonly priority: number;
  readonly blockedReasonCode?: string;
}

export interface SupportInterfacePolymerGroup {
  readonly polymerFamily: string;
  readonly activeSlot?: number;
  readonly objectIds: readonly string[];
  readonly candidates: readonly SupportInterfaceCandidate[];
}

export interface SupportInterfaceSkippedObject {
  readonly objectId: string;
  readonly reasonCode: string;
  readonly polymers: readonly string[];
}

export interface SupportInterfaceDiagnostic {
  readonly code: string;
  readonly severity: string;
  readonly targetSlot?: number;
  readonly objectIds: readonly string[];
}

export interface SupportInterfacePlanReport {
  readonly status: SupportInterfaceStatus;
  readonly customized: boolean;
  readonly scope?: SupportInterfaceScope;
  readonly hardwareClass: MachineSupportCapability;
  readonly groups: readonly SupportInterfacePolymerGroup[];
  readonly skippedObjects: readonly SupportInterfaceSkippedObject[];
  readonly eligibleUncoveredCount: number;
  readonly warnings: readonly SupportInterfaceDiagnostic[];
  readonly conflicts: readonly SupportInterfaceDiagnostic[];
  readonly impactCodes: readonly string[];
  readonly wipeTowerClearanceMm?: number;
}

export type SupportInterfacePlanReply =
  | {
      readonly kind: 'evaluated';
      readonly report: SupportInterfacePlanReport;
    }
  | {
      readonly kind: 'planned';
      readonly report: SupportInterfacePlanReport;
      readonly commands: readonly ProjectCommandWire[];
      readonly undoLabel: string;
      readonly requiresPrinterConfirm: boolean;
      readonly confirmSlot?: number;
      readonly confirmPresetName?: string;
    }
  | {
      readonly kind: 'refused';
      readonly report: SupportInterfacePlanReport;
      readonly reasonCode: string;
    };

export interface SupportInterfaceEvaluateParams {
  readonly plateId?: string;
  readonly externalSlots?: readonly SupportInterfaceExternalSlot[];
}

export interface SupportInterfacePlanApplyParams {
  readonly plateId?: string;
  readonly externalSlots?: readonly SupportInterfaceExternalSlot[];
  readonly candidateSlot?: number;
  readonly polymerFamily?: string;
  readonly targetObjectId?: string;
}

export interface SupportInterfacePlanClearParams {
  readonly plateId?: string;
  readonly keepStandardSupports: boolean;
}

/** Fallback report surfaced when `?project-core=typescript` or degraded mode disables the Rust planner. */
export const PLANNER_UNAVAILABLE_SUPPORT_REPORT: SupportInterfacePlanReport = Object.freeze({
  status: 'unavailable',
  customized: false,
  hardwareClass: 'unsupportedHardware',
  groups: [],
  skippedObjects: [],
  eligibleUncoveredCount: 0,
  warnings: [
    Object.freeze({
      code: 'PlannerUnavailable',
      severity: 'info',
      objectIds: [],
    }),
  ],
  conflicts: [],
  impactCodes: [],
});

function externalSlotsToWire(
  slots: readonly SupportInterfaceExternalSlot[] | undefined,
): readonly ProjectMoonrakerFilamentSlotWire[] {
  if (!slots || slots.length === 0) return [];
  const encode = createIntentTextEncoder();
  return slots.map((slot) => ({
    slotIndex: slot.slotIndex,
    colorHex: encode(slot.colorHex),
    material: encode(slot.material),
    materialRaw: slot.materialRaw ? { value: encode(slot.materialRaw) } : { absent: {} },
    subType: slot.subType ? { value: encode(slot.subType) } : { absent: {} },
    vendor: encode(slot.vendor ?? ''),
    present: slot.present === undefined ? { absent: {} } : { value: slot.present },
    nozzleDiameterMm: slot.nozzleDiameterMm === undefined ? { absent: {} } : { value: slot.nozzleDiameterMm },
  }));
}

export function encodeSupportInterfaceEvaluateRequest(params: SupportInterfaceEvaluateParams): string {
  const encode = createIntentTextEncoder();
  const wire: ProjectSupportInterfaceRequestWire = {
    evaluate: {
      plateId: params.plateId ? { value: encode(params.plateId) } : { absent: {} },
      externalSlots: externalSlotsToWire(params.externalSlots),
    },
  };
  return encodeProjectSupportInterfaceRequest(wire);
}

export function encodeSupportInterfacePlanApplyRequest(params: SupportInterfacePlanApplyParams): string {
  const encode = createIntentTextEncoder();
  const wire: ProjectSupportInterfaceRequestWire = {
    planApply: {
      plateId: params.plateId ? { value: encode(params.plateId) } : { absent: {} },
      externalSlots: externalSlotsToWire(params.externalSlots),
      candidateSlot: params.candidateSlot !== undefined ? { value: params.candidateSlot } : { absent: {} },
      polymerFamily: params.polymerFamily ? { value: encode(params.polymerFamily) } : { absent: {} },
      targetObjectId: params.targetObjectId ? { value: encode(params.targetObjectId) } : { absent: {} },
    },
  };
  return encodeProjectSupportInterfaceRequest(wire);
}

export function encodeSupportInterfacePlanClearRequest(params: SupportInterfacePlanClearParams): string {
  const encode = createIntentTextEncoder();
  const wire: ProjectSupportInterfaceRequestWire = {
    planClear: {
      plateId: params.plateId ? { value: encode(params.plateId) } : { absent: {} },
      keepStandardSupports: params.keepStandardSupports,
    },
  };
  return encodeProjectSupportInterfaceRequest(wire);
}

function decodeCandidate(wire: ProjectSupportInterfaceCandidateWire): SupportInterfaceCandidate {
  return {
    slot: wire.slot,
    ...('value' in wire.filamentId ? { filamentId: sessionText(wire.filamentId.value) } : {}),
    source: wire.source,
    adoptable: wire.adoptable,
    ...('value' in wire.matchedPresetId ? { matchedPresetId: sessionText(wire.matchedPresetId.value) } : {}),
    materialFamily: sessionText(wire.materialFamily),
    displayName: sessionText(wire.displayName),
    removalMethod: wire.removalMethod,
    priority: wire.priority,
    ...('value' in wire.blockedReasonCode ? { blockedReasonCode: sessionText(wire.blockedReasonCode.value) } : {}),
  };
}

function decodeGroup(wire: ProjectSupportInterfacePolymerGroupWire): SupportInterfacePolymerGroup {
  return {
    polymerFamily: sessionText(wire.polymerFamily),
    ...('value' in wire.activeSlot ? { activeSlot: wire.activeSlot.value } : {}),
    objectIds: wire.objectIds.map(sessionText),
    candidates: wire.candidates.map(decodeCandidate),
  };
}

function decodeSkipped(wire: ProjectSupportInterfaceSkippedObjectWire): SupportInterfaceSkippedObject {
  return {
    objectId: sessionText(wire.objectId),
    reasonCode: sessionText(wire.reasonCode),
    polymers: wire.polymers.map(sessionText),
  };
}

function decodeDiagnostic(wire: ProjectSupportInterfaceDiagnosticWire): SupportInterfaceDiagnostic {
  return {
    code: sessionText(wire.code),
    severity: sessionText(wire.severity),
    ...('value' in wire.targetSlot ? { targetSlot: wire.targetSlot.value } : {}),
    objectIds: wire.objectIds.map(sessionText),
  };
}

export function decodeSupportInterfaceReport(wire: ProjectSupportInterfacePlanReportWire): SupportInterfacePlanReport {
  return {
    status: wire.status,
    customized: wire.customized,
    ...('value' in wire.scope ? { scope: wire.scope.value } : {}),
    hardwareClass: wire.hardwareClass,
    groups: wire.groups.map(decodeGroup),
    skippedObjects: wire.skippedObjects.map(decodeSkipped),
    eligibleUncoveredCount: wire.eligibleUncoveredCount,
    warnings: wire.warnings.map(decodeDiagnostic),
    conflicts: wire.conflicts.map(decodeDiagnostic),
    impactCodes: wire.impactCodes.map(sessionText),
    ...('value' in wire.wipeTowerClearanceMm ? { wipeTowerClearanceMm: wire.wipeTowerClearanceMm.value } : {}),
  };
}

export function decodeSupportInterfaceReply(json: string): SupportInterfacePlanReply {
  const wire: ProjectSupportInterfaceReplyWire = decodeProjectSupportInterfaceReply(json);
  if ('evaluated' in wire) {
    return {
      kind: 'evaluated',
      report: decodeSupportInterfaceReport(wire.evaluated.report),
    };
  }
  if ('planned' in wire) {
    return {
      kind: 'planned',
      report: decodeSupportInterfaceReport(wire.planned.report),
      commands: wire.planned.commands,
      undoLabel: sessionText(wire.planned.undoLabel),
      requiresPrinterConfirm: wire.planned.requiresPrinterConfirm,
      ...('value' in wire.planned.confirmSlot ? { confirmSlot: wire.planned.confirmSlot.value } : {}),
      ...('value' in wire.planned.confirmPresetName
        ? { confirmPresetName: sessionText(wire.planned.confirmPresetName.value) }
        : {}),
    };
  }
  return {
    kind: 'refused',
    report: decodeSupportInterfaceReport(wire.refused.report),
    reasonCode: sessionText(wire.refused.reasonCode),
  };
}

/**
 * UI-surface port shared by DOM `#card-process` (`SupportInterfacePanel`),
 * WebXR `XrSettingsPanel`, and pre-slice Conflict banners.
 */
export interface SupportInterfacePort {
  getReport(): SupportInterfacePlanReport;
  isBusy(): boolean;
  /** Whether standard supports are currently enabled on the active plate/project. */
  isStandardSupportsEnabled(): boolean;
  subscribe(listener: () => void): () => void;
  /** Refresh passive evaluation from current project + passive printer slots. */
  refresh(): Promise<SupportInterfacePlanReport>;
  /** Switch to Off (clears support interface and turns off supports). */
  setSupportsOff(): Promise<boolean>;
  /** Switch to Standard supports (clears support interface while keeping standard supports enabled). */
  setStandardSupports(): Promise<boolean>;
  /** Apply Easy-Release Support Interface (optional candidateSlot / polymerFamily / targetObjectId). */
  applyEasyRelease(options?: {
    readonly candidateSlot?: number;
    readonly polymerFamily?: string;
    readonly targetObjectId?: string;
  }): Promise<boolean>;
  /** Resolve a Conflict (e.g. RaftWeldConflict, WaveOverhangsConflict, SamePolymerZeroGap, etc.). */
  fixConflict(code: string): Promise<boolean>;
}
