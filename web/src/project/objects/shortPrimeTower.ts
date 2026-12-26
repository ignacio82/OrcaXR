/**
 * Domain-pure wire adapter for Clearance-Checked "Short Prime Tower (No Sparse Layers)".
 *
 * All clearance geometry, kinematic envelopes, 9-hook validation, and placement planning
 * live in shared Rust (`orcaxr_project::placement::short_tower`). When the Rust project
 * core is unavailable (`?project-core=typescript` or degraded fallback), this module
 * fails closed with the Web-only `unavailableTypescriptFallback` status.
 */
import {
  decodeProjectShortPrimeTowerReply,
  encodeProjectShortPrimeTowerRequest,
  type ProjectClearanceEnvelopeWire,
  type ProjectShortPrimeTowerEvaluationWire,
  type ProjectShortPrimeTowerReplyWire,
  type ProjectShortPrimeTowerStatusWire,
  type ProjectShortTowerEnvelopeWire,
  type ProjectShortTowerFailureModeWire,
  type ProjectShortTowerVerificationStatusWire,
  type ProjectShortTowerWitnessWire,
  type ProjectWipeTowerBiasNameWire,
  type ProjectWipeTowerRectWire,
} from '../../../../contracts/generated/project-intents';
import { wireText, wireUnits } from '../annotations/FacetRegionExchange';
import type { PlateId } from '../domain/ids';
import type { ProjectPlate, ProjectState } from '../domain/model';

export type ShortPrimeTowerStatus = ProjectShortPrimeTowerStatusWire | 'unavailableTypescriptFallback';
export type ShortTowerFailureMode = ProjectShortTowerFailureModeWire;
export type ShortTowerVerificationStatus = ProjectShortTowerVerificationStatusWire;
export type WipeTowerBiasWire = ProjectWipeTowerBiasNameWire;

export interface ShortTowerRect {
  readonly xMin: number;
  readonly yMin: number;
  readonly xMax: number;
  readonly yMax: number;
}

export interface ClearanceEnvelope {
  readonly bedRectMm: ShortTowerRect;
  readonly maxSafeZMm: number;
  readonly shroudExtentsMm: {
    readonly negX: number;
    readonly posX: number;
    readonly negY: number;
    readonly posY: number;
  };
  readonly gantryRodClearanceMm: number;
  readonly gantryYBandMm: { readonly negY: number; readonly posY: number };
  readonly dockMacroSafeZMarginMm: number;
  readonly startPurgeKeepoutsMm: readonly ShortTowerRect[];
  readonly bedExcludeRectsMm: readonly ShortTowerRect[];
  readonly expectedTowerRectMm?: ShortTowerRect;
}

export interface ShortTowerWitness {
  readonly lineNumber: number;
  readonly failureMode: ShortTowerFailureMode;
  readonly nozzleXyzMm: readonly [number, number, number];
  readonly obstacleXyzMm: readonly [number, number, number];
  readonly requiredClearanceMm: number;
  readonly actualClearanceMm: number;
}

export interface ShortTowerEnvelope {
  readonly shroudBoxMm: ShortTowerRect;
  readonly gantryBandBoxMm: ShortTowerRect;
  readonly safeHeightCeilingMm: number;
  readonly witness?: ShortTowerWitness;
}

export interface ShortPrimeTowerVerification {
  readonly enabled: boolean;
  readonly status: ShortTowerVerificationStatus;
  readonly gcodeOutputHash: string;
  readonly hardwareProfileId?: string;
  readonly witness?: ShortTowerWitness;
}

export interface ShortPrimeTowerEvaluation {
  readonly status: ShortPrimeTowerStatus;
  readonly reasonCode?: string;
  readonly plateId: PlateId;
  readonly blockingObjectIds: readonly string[];
  readonly clearanceDeficitMm?: number;
  readonly suggestedPositionMm?: readonly [number, number];
  readonly suggestedRotationDeg?: number;
  readonly hardwareProfileLabel?: string;
  readonly envelope?: ClearanceEnvelope;
}

export type ShortPrimeTowerReply =
  | { readonly kind: 'evaluation'; readonly evaluation: ShortPrimeTowerEvaluation }
  | {
      readonly kind: 'plan';
      readonly evaluation: ShortPrimeTowerEvaluation;
      readonly commands: readonly unknown[];
      readonly undoLabel: string;
    }
  | {
      readonly kind: 'refused';
      readonly code: string;
      readonly evaluation: ShortPrimeTowerEvaluation;
    };

export interface ShortPrimeTowerEvaluateParams {
  readonly plateId: PlateId;
  readonly excludedCorners?: readonly WipeTowerBiasWire[];
}

export interface ShortPrimeTowerPlanEnableParams {
  readonly plateId: PlateId;
  readonly guard: { readonly sourceRevision: number; readonly sourceHash: string };
  readonly excludedCorners?: readonly WipeTowerBiasWire[];
}

export interface ShortPrimeTowerPlanDisableParams {
  readonly plateId: PlateId;
  readonly guard: { readonly sourceRevision: number; readonly sourceHash: string };
}

export interface ShortPrimeTowerActionOutcome {
  readonly ok: boolean;
  readonly evaluation: ShortPrimeTowerEvaluation;
  readonly reasonCode?: string;
}

export interface ShortPrimeTowerPort {
  getEvaluation(): ShortPrimeTowerEvaluation | null;
  getLastVerificationFailure(): ShortPrimeTowerVerification | null;
  getBlockingObjectLabel(objectId: string): string | undefined;
  isBusy(): boolean;
  subscribe(listener: () => void): () => void;
  refresh(): Promise<ShortPrimeTowerEvaluation>;
  enable(options?: { readonly excludedCorners?: readonly WipeTowerBiasWire[] }): Promise<ShortPrimeTowerActionOutcome>;
  disable(): Promise<ShortPrimeTowerActionOutcome>;
  retryAnotherCornerAndReslice(): Promise<boolean>;
  showCollision(): void;
}

export function effectivePlateNoSparseLayers(state: ProjectState, plate: ProjectPlate): boolean {
  if (plate.wipeTower?.noSparseLayers !== undefined) {
    return plate.wipeTower.noSparseLayers;
  }
  const raw = state.config.wipe_tower_no_sparse_layers;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw !== 0 && !Number.isNaN(raw);
  if (typeof raw === 'string') {
    const t = raw.trim().toLowerCase();
    return t === '1' || t === 'true' || t === 'yes' || t === 'on';
  }
  if (Array.isArray(raw) && raw.length > 0) {
    const first = raw[0];
    if (typeof first === 'boolean') return first;
    if (typeof first === 'number') return first !== 0;
    if (typeof first === 'string') {
      const t = first.trim().toLowerCase();
      return t === '1' || t === 'true' || t === 'yes' || t === 'on';
    }
  }
  return false;
}

export function fallbackEvaluation(plateId: PlateId): ShortPrimeTowerEvaluation {
  return {
    status: 'unavailableTypescriptFallback',
    reasonCode: 'typescript_fallback_mode',
    plateId,
    blockingObjectIds: [],
  };
}

export const typescriptFallbackEvaluation = fallbackEvaluation;

export function encodeShortPrimeTowerEvaluateRequest(
  plateId: PlateId,
  excludedCorners: readonly WipeTowerBiasWire[] = [],
): string {
  return encodeProjectShortPrimeTowerRequest({
    evaluate: {
      plateId: wireUnits(plateId),
      excludedCorners: [...excludedCorners.slice(0, 4)],
    },
  });
}

export function encodeShortPrimeTowerPlanEnableRequest(
  plateId: PlateId,
  guard: { readonly sourceRevision: number; readonly sourceHash: string },
  excludedCorners: readonly WipeTowerBiasWire[] = [],
): string {
  return encodeProjectShortPrimeTowerRequest({
    planEnable: {
      plateId: wireUnits(plateId),
      excludedCorners: [...excludedCorners.slice(0, 4)],
      guard: {
        sourceRevision: guard.sourceRevision,
        sourceHash: wireUnits(guard.sourceHash),
      },
    },
  });
}

export function encodeShortPrimeTowerPlanDisableRequest(
  plateId: PlateId,
  guard: { readonly sourceRevision: number; readonly sourceHash: string },
): string {
  return encodeProjectShortPrimeTowerRequest({
    planDisable: {
      plateId: wireUnits(plateId),
      guard: {
        sourceRevision: guard.sourceRevision,
        sourceHash: wireUnits(guard.sourceHash),
      },
    },
  });
}

function decodeRect(r: ProjectWipeTowerRectWire): ShortTowerRect {
  return { xMin: r.xMin, yMin: r.yMin, xMax: r.xMax, yMax: r.yMax };
}

function decodeEnvelope(e: ProjectClearanceEnvelopeWire): ClearanceEnvelope {
  return {
    bedRectMm: decodeRect(e.bedRectMm),
    maxSafeZMm: e.maxSafeZMm,
    shroudExtentsMm: { ...e.shroudExtentsMm },
    gantryRodClearanceMm: e.gantryRodClearanceMm,
    gantryYBandMm: { ...e.gantryYBandMm },
    dockMacroSafeZMarginMm: e.dockMacroSafeZMarginMm,
    startPurgeKeepoutsMm: e.startPurgeKeepoutsMm.map(decodeRect),
    bedExcludeRectsMm: e.bedExcludeRectsMm.map(decodeRect),
    ...('value' in e.expectedTowerRectMm ? { expectedTowerRectMm: decodeRect(e.expectedTowerRectMm.value) } : {}),
  };
}

export function decodeWitnessWire(w: ProjectShortTowerWitnessWire): ShortTowerWitness {
  return {
    lineNumber: w.lineNumber,
    failureMode: w.failureMode,
    nozzleXyzMm: [w.nozzleXyzMm[0], w.nozzleXyzMm[1], w.nozzleXyzMm[2]],
    obstacleXyzMm: [w.obstacleXyzMm[0], w.obstacleXyzMm[1], w.obstacleXyzMm[2]],
    requiredClearanceMm: w.requiredClearanceMm,
    actualClearanceMm: w.actualClearanceMm,
  };
}

export function decodeGhostEnvelopeWire(e: ProjectShortTowerEnvelopeWire): ShortTowerEnvelope {
  return {
    shroudBoxMm: decodeRect(e.shroudBoxMm),
    gantryBandBoxMm: decodeRect(e.gantryBandBoxMm),
    safeHeightCeilingMm: e.safeHeightCeilingMm,
    ...('value' in e.witness ? { witness: decodeWitnessWire(e.witness.value) } : {}),
  };
}

function decodeEvaluation(e: ProjectShortPrimeTowerEvaluationWire): ShortPrimeTowerEvaluation {
  return {
    status: e.status,
    ...('value' in e.reasonCode ? { reasonCode: wireText(e.reasonCode.value) } : {}),
    plateId: wireText(e.plateId) as PlateId,
    blockingObjectIds: e.blockingObjectIds.map(wireText),
    ...('value' in e.clearanceDeficitMm ? { clearanceDeficitMm: e.clearanceDeficitMm.value } : {}),
    ...('value' in e.suggestedPositionMm
      ? { suggestedPositionMm: [e.suggestedPositionMm.value[0], e.suggestedPositionMm.value[1]] as const }
      : {}),
    ...('value' in e.suggestedRotationDeg ? { suggestedRotationDeg: e.suggestedRotationDeg.value } : {}),
    ...('value' in e.hardwareProfileLabel ? { hardwareProfileLabel: wireText(e.hardwareProfileLabel.value) } : {}),
    ...('value' in e.envelope ? { envelope: decodeEnvelope(e.envelope.value) } : {}),
  };
}

export function decodeShortPrimeTowerReply(json: string): ShortPrimeTowerReply {
  const wire: ProjectShortPrimeTowerReplyWire = decodeProjectShortPrimeTowerReply(json);
  if ('evaluation' in wire) {
    return { kind: 'evaluation', evaluation: decodeEvaluation(wire.evaluation) };
  }
  if ('plan' in wire) {
    return {
      kind: 'plan',
      evaluation: decodeEvaluation(wire.plan.evaluation),
      commands: wire.plan.commands,
      undoLabel: wireText(wire.plan.undoLabel),
    };
  }
  return {
    kind: 'refused',
    code: wireText(wire.refused.code),
    evaluation: decodeEvaluation(wire.refused.evaluation),
  };
}

/** Serialize a ClearanceEnvelope to the standalone JSON DTO expected by `orcaxr-gcode::ShortTowerVerifier`. */
export function serializeClearanceEnvelopeDto(envelope: ClearanceEnvelope): string {
  return JSON.stringify({
    bedRectMm: envelope.bedRectMm,
    maxSafeZMm: envelope.maxSafeZMm,
    shroudExtentsMm: envelope.shroudExtentsMm,
    gantryRodClearanceMm: envelope.gantryRodClearanceMm,
    gantryYBandMm: envelope.gantryYBandMm,
    dockMacroSafeZMarginMm: envelope.dockMacroSafeZMarginMm,
    startPurgeKeepoutsMm: envelope.startPurgeKeepoutsMm,
    bedExcludeRectsMm: envelope.bedExcludeRectsMm,
    ...(envelope.expectedTowerRectMm ? { expectedTowerRectMm: envelope.expectedTowerRectMm } : {}),
  });
}

export function cornerOfTowerPosition(bed: ShortTowerRect, positionMm: readonly [number, number]): WipeTowerBiasWire {
  const midX = (bed.xMin + bed.xMax) * 0.5;
  const midY = (bed.yMin + bed.yMax) * 0.5;
  if (positionMm[0] < midX) {
    return positionMm[1] >= midY ? 'backLeft' : 'frontLeft';
  }
  return positionMm[1] >= midY ? 'backRight' : 'frontRight';
}
