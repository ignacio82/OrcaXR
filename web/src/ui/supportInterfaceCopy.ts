/**
 * Shared plain-language localized copy and mode helpers for the Easy-Release
 * Support Interface across DOM `#card-process` and WebXR `XrSettingsPanel`.
 */
import { t } from '../l10n/t';
import type {
  SupportInterfaceCandidate,
  SupportInterfaceDiagnostic,
  SupportInterfacePlanReport,
  SupportRemovalMethod,
} from '../project/supports/supportInterface';

export type SupportMode = 'off' | 'standard' | 'interface';

export function supportInterfaceActiveMode(
  report: SupportInterfacePlanReport,
  standardSupportsEnabled: boolean,
): SupportMode {
  if (report.status === 'active' || report.status === 'partial' || report.status === 'conflict') {
    return 'interface';
  }
  return standardSupportsEnabled ? 'standard' : 'off';
}

export function supportInterfaceRemovalLabel(method: SupportRemovalMethod): string {
  switch (method) {
    case 'peelOff':
      return t('ui.supportInterface.removalPeelOff', 'Peel-off');
    case 'waterSoluble':
      return t('ui.supportInterface.removalWaterSoluble', 'Water-soluble');
    case 'solventSoluble':
      return t('ui.supportInterface.removalSolventSoluble', 'Solvent-soluble');
  }
}

export function supportInterfaceSourceBadge(candidate: SupportInterfaceCandidate): string {
  if (candidate.source === 'inProject') {
    return t('ui.supportInterface.sourceInProject', 'In project');
  }
  return t('ui.supportInterface.sourceOnPrinter', 'On printer - Head {head} (adds to project)', {
    head: String(candidate.slot),
  });
}

export function supportInterfaceDiagnosticText(diagnostic: SupportInterfaceDiagnostic): string {
  switch (diagnostic.code) {
    case 'PlannerUnavailable':
      return t(
        'ui.supportInterface.diagPlannerUnavailable',
        'Easy-release support interface requires the Rust project core.',
      );
    case 'UnsupportedHardware':
      return t(
        'ui.supportInterface.diagUnsupportedHardware',
        'Easy-release support interface requires a multi-head toolchanger printer.',
      );
    case 'UnsupportedHardwareConflict':
      return t(
        'ui.supportInterface.diagUnsupportedHardwareConflict',
        'This printer cannot safely run a multi-material support interface. Switch to standard supports before slicing.',
      );
    case 'SamePolymerZeroGap':
      return t(
        'ui.supportInterface.diagSamePolymerZeroGap',
        'Support interface uses the same material as the model with zero vertical gap, which will weld supports to the part.',
      );
    case 'ZeroInterfaceLayersWeld':
      return t(
        'ui.supportInterface.diagZeroInterfaceLayersWeld',
        'Zero interface layers with zero gap will weld supports to the model.',
      );
    case 'RaftWeldConflict':
      return t(
        'ui.supportInterface.diagRaftWeldConflict',
        'Raft layers conflict with an easy-release support interface and can bond the bottom of the part.',
      );
    case 'WaveOverhangsConflict':
      return t(
        'ui.supportInterface.diagWaveOverhangsConflict',
        'Wave overhangs conflict with an easy-release support interface. Disable wave overhangs or switch to standard supports.',
      );
    case 'MissingWipeTower':
      return t(
        'ui.supportInterface.diagMissingWipeTower',
        'A prime tower is required for reliable multi-head support interface swaps.',
      );
    case 'SpiralModeBlocked':
      return t(
        'ui.supportInterface.diagSpiralModeBlocked',
        'Spiral vase mode does not support multi-material support interfaces.',
      );
    case 'PrintByObjectBlocked':
      return t(
        'ui.supportInterface.diagPrintByObjectBlocked',
        'Print-by-object sequence does not support multi-material support interfaces.',
      );
    case 'VariableLayerHeightBlocked':
      return t(
        'ui.supportInterface.diagVariableLayerHeightBlocked',
        'Adaptive or variable layer height is active on this plate and conflicts with prime-tower support interfaces.',
      );
    case 'PetgMatteBlocked':
      return t(
        'ui.supportInterface.diagPetgMatteBlocked',
        'PETG Matte bonds strongly to PLA and is blocked as an easy-release interface.',
      );
    case 'DedicatedSupportUnknownTarget':
      return t(
        'ui.supportInterface.diagDedicatedSupportUnknownTarget',
        'Verify this dedicated support filament is rated for your model material.',
      );
    case 'BedTempVentingAdvisory':
    case 'BedVitrificationVentingAdvisory':
      return t(
        'ui.supportInterface.diagBedTempVentingAdvisory',
        'Keep the enclosure door open or top vented to prevent heat creep when pairing PLA and PETG.',
      );
    case 'DryFilamentAdvisory':
    case 'MoistureSensitiveSupportAdvisory':
      return t(
        'ui.supportInterface.diagDryFilamentAdvisory',
        'Dry moisture-sensitive support filament before printing for clean separation.',
      );
    case 'SmallNozzleAdvisory':
      return t(
        'ui.supportInterface.diagSmallNozzleAdvisory',
        'Nozzles 0.25 mm or smaller may require extra tuning for multi-material support interfaces.',
      );
    case 'MixedNozzleAdvisory':
      return t(
        'ui.supportInterface.diagMixedNozzleAdvisory',
        'Mixed nozzle diameters detected across heads; verify layer height compatibility.',
      );
    case 'MaterialVariantAdvisory':
    case 'VariantAdvisory':
      return t(
        'ui.supportInterface.diagMaterialVariantAdvisory',
        'Specialty or composite filament blends can vary in peel strength; test on a small overhang first.',
      );
    case 'WipeTowerNoSpace':
    case 'WipeTowerNoClearance':
    case 'WipeTowerInvalidBed':
      return t(
        'ui.supportInterface.diagWipeTowerNoSpace',
        'Not enough free build-plate space to place the prime tower.',
      );
    case 'ManualSupportNoEnforcersAdvisory':
      return t(
        'ui.supportInterface.diagManualSupportNoEnforcers',
        'Manual supports are selected; paint support enforcers on overhangs to generate easy-release interfaces.',
      );
    case 'MixedPlateWipeTowerCohesionAdvisory':
      return t(
        'ui.supportInterface.diagMixedPlateCohesion',
        'Mixed-polymer plate: the prime tower is bound to the primary model filament for layer adhesion.',
      );
    case 'NoCompatibleFilament':
      return t(
        'ui.supportInterface.diagNoCompatibleFilament',
        'No compatible easy-release support filament is available in the project or connected printer.',
      );
    default:
      return diagnostic.code;
  }
}

export function supportInterfaceConflictActionLabel(code: string): string {
  switch (code) {
    case 'RaftWeldConflict':
      return t('ui.supportInterface.actionDisableRaft', 'Disable raft');
    case 'WaveOverhangsConflict':
      return t('ui.supportInterface.actionDisableWaveOverhangs', 'Disable wave overhangs');
    case 'UnsupportedHardwareConflict':
      return t('ui.supportInterface.actionSwitchStandard', 'Switch to Standard');
    default:
      return t('ui.supportInterface.actionFixNow', 'Fix now');
  }
}

export function supportInterfaceSubtitle(report: SupportInterfacePlanReport, mode: SupportMode): string {
  if (report.status === 'emptyPlate') {
    return t('ui.supportInterface.subtitleEmptyPlate', 'Add a model to configure easy-release support interfaces.');
  }
  if (report.status === 'unavailable') {
    if (report.hardwareClass === 'unsupportedHardware') {
      return t(
        'ui.supportInterface.subtitleUnsupportedHardware',
        'Available on multi-head toolchanger printers with a compatible support material.',
      );
    }
    return t(
      'ui.supportInterface.subtitleNoCandidate',
      'Load a dedicated support spool or complementary PLA/PETG spool to enable easy-release interfaces.',
    );
  }
  if (report.status === 'conflict') {
    return t(
      'ui.supportInterface.subtitleConflict',
      'Support interface has a conflict that could weld supports to the model.',
    );
  }
  if (report.status === 'partial') {
    return t('ui.supportInterface.subtitlePartial', 'Easy-release interface is active on some parts on this plate.');
  }
  if (report.status === 'active') {
    return t(
      'ui.supportInterface.subtitleActive',
      'Zero-gap interface layers use a dedicated or complementary spool so supports peel off cleanly.',
    );
  }
  return mode === 'standard'
    ? t('ui.supportInterface.subtitleStandard', 'Same-material supports with standard release gap.')
    : t('ui.supportInterface.subtitleOff', 'Supports are off. Choose Standard or Easy-Release Interface.');
}

export function hasActionableSupportCandidate(report: SupportInterfacePlanReport): boolean {
  return report.groups.some((group) =>
    group.candidates.some(
      (candidate) => !candidate.blockedReasonCode && (candidate.source === 'inProject' || candidate.adoptable),
    ),
  );
}
