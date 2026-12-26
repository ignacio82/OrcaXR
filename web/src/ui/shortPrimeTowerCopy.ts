/**
 * Plain-language localized copy for the Short Prime Tower (No Sparse Layers)
 * surface across DOM and WebXR UIs.
 *
 * Avoids the middle-dot character because pseudo-localization uses it as
 * padding and strips it in `unpseudo()`.
 */
import { t } from '../l10n/t';
import type {
  ShortPrimeTowerEvaluation,
  ShortPrimeTowerStatus,
  ShortTowerFailureMode,
  ShortTowerWitness,
} from '../project/objects/shortPrimeTower';

export interface ShortPrimeTowerUiSummary {
  readonly headline: string;
  readonly cause: string;
  readonly badge: string | null;
  readonly canToggleOn: boolean;
  readonly isEnabled: boolean;
  readonly needsAction: boolean;
  readonly actionKind: 'none' | 'enable' | 'autoMove' | 'disable';
  readonly actionLabel: string | null;
}

export function isShortTowerEnabledStatus(status: ShortPrimeTowerStatus): boolean {
  return status === 'enabledSafe' || status === 'enabledNeedsRelocation' || status === 'enabledBlocked';
}

export function shortPrimeTowerReasonText(evaluation: ShortPrimeTowerEvaluation, blockingPartLabel?: string): string {
  const deficit = evaluation.clearanceDeficitMm !== undefined ? `${evaluation.clearanceDeficitMm.toFixed(1)} mm` : null;
  const part = blockingPartLabel ?? (evaluation.blockingObjectIds.length > 0 ? evaluation.blockingObjectIds[0] : null);

  switch (evaluation.status) {
    case 'enabledSafe':
      return t(
        'ui.shortPrimeTower.statusEnabledSafe',
        'Prime tower skips layers without toolchanges. Printhead and gantry clearances are verified.',
      );
    case 'available':
      return t(
        'ui.shortPrimeTower.statusAvailable',
        'Saves filament and print time by printing the prime tower only on layers with toolchanges.',
      );
    case 'availableWithRelocation':
      return t(
        'ui.shortPrimeTower.statusAvailableRelocate',
        'Enabling will move the prime tower to a clear corner with full printhead and gantry clearance.',
      );
    case 'enabledNeedsRelocation':
      return part && deficit
        ? t(
            'ui.shortPrimeTower.statusNeedsRelocationPart',
            '{part} intrudes into the printhead clearance zone by {deficit}. Move the tower to a clear corner before slicing.',
            { part, deficit },
          )
        : t(
            'ui.shortPrimeTower.statusNeedsRelocation',
            'The current prime tower position lacks clearance. Move the tower to the suggested clear corner before slicing.',
          );
    case 'enabledBlocked':
    case 'blocked':
      if (evaluation.reasonCode === 'modelHeightExceedsSafeZCeiling') {
        return t(
          'ui.shortPrimeTower.reasonHeightCeiling',
          'A model exceeds the safe printhead lift ceiling for short prime tower travel.',
        );
      }
      if (part && deficit) {
        return t(
          'ui.shortPrimeTower.reasonBlockedPart',
          '{part} blocks every corner by {deficit}. Move or scale parts, or use a full-height prime tower.',
          { part, deficit },
        );
      }
      return t(
        'ui.shortPrimeTower.reasonBlocked',
        'Not enough free build-plate clearance for the printhead shroud and gantry bar. Move a part or use a full-height tower.',
      );
    case 'notNeededSingleMaterial':
      return t(
        'ui.shortPrimeTower.reasonSingleMaterial',
        'Only one filament is used on this plate. Short Prime Tower applies to multi-material prints.',
      );
    case 'unavailableUnverifiedPrinter':
      return t(
        'ui.shortPrimeTower.reasonUnverifiedPrinter',
        'Printhead and gantry clearance geometry is only verified for Snapmaker U1 and Elegoo Centauri Carbon.',
      );
    case 'unavailableCustomToolchangeGcode':
      return t(
        'ui.shortPrimeTower.reasonCustomGcode',
        'Custom machine or filament G-code hooks are active. Restore bundled hooks to enable clearance-checked short prime tower.',
      );
    case 'unavailableIncompatibleMode':
      return shortTowerIncompatibleDetail(evaluation.reasonCode);
    case 'unavailableTypescriptFallback':
      return t(
        'ui.shortPrimeTower.reasonTypescriptFallback',
        'Short Prime Tower requires the Rust project core for clearance verification.',
      );
  }
}

function shortTowerIncompatibleDetail(reasonCode?: string): string {
  switch (reasonCode) {
    case 'printSequenceByObject':
      return t(
        'ui.shortPrimeTower.incompatByObject',
        'Incompatible with print-by-object sequence. Switch to print by layer to use Short Prime Tower.',
      );
    case 'spiralVase':
      return t('ui.shortPrimeTower.incompatSpiralVase', 'Incompatible with spiral vase mode.');
    case 'timelapseSmooth':
      return t(
        'ui.shortPrimeTower.incompatTimelapseSmooth',
        'Incompatible with smooth timelapse mode because the printhead parks away from the tower.',
      );
    case 'draftShield':
      return t('ui.shortPrimeTower.incompatDraftShield', 'Incompatible with draft shield enabled.');
    case 'raftLayers':
      return t('ui.shortPrimeTower.incompatRaft', 'Incompatible with raft layers enabled.');
    case 'tallSkirt':
      return t('ui.shortPrimeTower.incompatTallSkirt', 'Incompatible with multi-layer skirts.');
    case 'independentSupportLayerHeight':
      return t(
        'ui.shortPrimeTower.incompatIndepSupport',
        'Incompatible with independent support layer height while supports are enabled.',
      );
    case 'adaptiveLayerHeight':
      return t(
        'ui.shortPrimeTower.incompatAdaptiveLayer',
        'Incompatible with variable layer height profiles or layer-height range overrides.',
      );
    case 'nonZeroExtruderOffset':
      return t('ui.shortPrimeTower.incompatExtruderOffset', 'Incompatible with non-zero extruder XY offsets.');
    case 'singleExtruderPriming':
      return t('ui.shortPrimeTower.incompatSemmPriming', 'Incompatible with single-extruder multi-material priming.');
    case 'primeTowerDisabled':
      return t('ui.shortPrimeTower.incompatTowerDisabled', 'Enable the prime tower on this plate first.');
    default:
      return t('ui.shortPrimeTower.incompatGeneric', 'Current print settings are incompatible with Short Prime Tower.');
  }
}

export function summarizeShortPrimeTowerUi(
  evaluation: ShortPrimeTowerEvaluation,
  blockingPartLabel?: string,
): ShortPrimeTowerUiSummary {
  const cause = shortPrimeTowerReasonText(evaluation, blockingPartLabel);

  switch (evaluation.status) {
    case 'enabledSafe':
      return {
        headline: t('ui.shortPrimeTower.headlineEnabledSafe', 'Short Prime Tower active'),
        cause,
        badge: t('ui.shortPrimeTower.badgeSafe', 'Clearance verified'),
        canToggleOn: true,
        isEnabled: true,
        needsAction: false,
        actionKind: 'none',
        actionLabel: null,
      };
    case 'available':
      return {
        headline: t('ui.shortPrimeTower.headlineAvailable', 'Short Prime Tower ready'),
        cause,
        badge: null,
        canToggleOn: true,
        isEnabled: false,
        needsAction: false,
        actionKind: 'enable',
        actionLabel: t('ui.shortPrimeTower.actionEnable', 'Enable Short Prime Tower'),
      };
    case 'availableWithRelocation':
      return {
        headline: t('ui.shortPrimeTower.headlineAvailableRelocate', 'Short Prime Tower ready (auto-move)'),
        cause,
        badge: t('ui.shortPrimeTower.badgeAutoMove', 'Auto-moves tower'),
        canToggleOn: true,
        isEnabled: false,
        needsAction: false,
        actionKind: 'enable',
        actionLabel: t('ui.shortPrimeTower.actionEnableMove', 'Enable and Auto-Move Tower'),
      };
    case 'enabledNeedsRelocation':
      return {
        headline: t('ui.shortPrimeTower.headlineNeedsMove', 'Prime tower needs relocation'),
        cause,
        badge: t('ui.shortPrimeTower.badgeMoveNeeded', 'Clearance drift'),
        canToggleOn: true,
        isEnabled: true,
        needsAction: true,
        actionKind: 'autoMove',
        actionLabel: t('ui.shortPrimeTower.actionAutoMove', 'Auto-Move Tower'),
      };
    case 'enabledBlocked':
      return {
        headline: t('ui.shortPrimeTower.headlineEnabledBlocked', 'Short Prime Tower blocked'),
        cause,
        badge: t('ui.shortPrimeTower.badgeBlocked', 'Blocked'),
        canToggleOn: false,
        isEnabled: true,
        needsAction: true,
        actionKind: 'disable',
        actionLabel: t('ui.shortPrimeTower.actionUseFullHeight', 'Use Full-Height Prime Tower'),
      };
    default:
      return {
        headline: t('ui.shortPrimeTower.headlineUnavailable', 'Short Prime Tower unavailable'),
        cause,
        badge: t('ui.shortPrimeTower.badgeUnavailable', 'Unavailable'),
        canToggleOn: false,
        isEnabled: false,
        needsAction: false,
        actionKind: 'none',
        actionLabel: null,
      };
  }
}

export function describeShortTowerWitness(witness: ShortTowerWitness): string {
  const mode = shortTowerFailureModeLabel(witness.failureMode);
  const gap = (witness.requiredClearanceMm - witness.actualClearanceMm).toFixed(1);
  return t(
    'ui.shortPrimeTower.witnessSummary',
    '{mode} at line {line} (X {x} mm, Y {y} mm, Z {z} mm, deficit {deficit} mm).',
    {
      mode,
      line: String(witness.lineNumber),
      x: witness.nozzleXyzMm[0].toFixed(1),
      y: witness.nozzleXyzMm[1].toFixed(1),
      z: witness.nozzleXyzMm[2].toFixed(1),
      deficit: gap,
    },
  );
}

function shortTowerFailureModeLabel(mode: ShortTowerFailureMode): string {
  switch (mode) {
    case 'toolheadShroud':
      return t('ui.shortPrimeTower.modeShroud', 'Printhead shroud collision');
    case 'gantryRodBand':
      return t('ui.shortPrimeTower.modeGantry', 'Gantry bar collision');
    case 'opaqueMacroLowZ':
      return t('ui.shortPrimeTower.modeLowZMacro', 'Low-Z toolchange or park macro');
    case 'unknownOpaqueMacro':
      return t('ui.shortPrimeTower.modeUnknownMacro', 'Unverified custom G-code macro');
    case 'lowZUnknownXy':
      return t('ui.shortPrimeTower.modeUnknownXy', 'Low-Z move with unknown toolhead position');
    case 'missingLayerMarkers':
      return t('ui.shortPrimeTower.modeMissingMarkers', 'Missing slicer layer markers');
    case 'unclosedPrimeTower':
      return t('ui.shortPrimeTower.modeUnclosedTower', 'Unclosed prime tower section');
    case 'layerZeroFootprintOverlap':
      return t('ui.shortPrimeTower.modeLayerZeroOverlap', 'First-layer tower footprint overlap');
    case 'budgetExceeded':
      return t('ui.shortPrimeTower.modeBudgetExceeded', 'Verification safety budget exceeded');
  }
}
