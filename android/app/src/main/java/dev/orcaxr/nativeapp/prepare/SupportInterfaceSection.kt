package dev.orcaxr.nativeapp.prepare

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.project.ProjectModel

enum class SupportUiMode { OFF, STANDARD, INTERFACE }

private fun decodeUnits(units: List<Int>): String = String(CharArray(units.size) { units[it].toChar() })

fun activeSupportUiMode(
    report: ProjectIntents.SupportInterfacePlanReport?,
    standardEnabled: Boolean,
): SupportUiMode = when (report?.status) {
    ProjectIntents.SupportInterfaceStatus.Active,
    ProjectIntents.SupportInterfaceStatus.Partial,
    ProjectIntents.SupportInterfaceStatus.Conflict,
    -> SupportUiMode.INTERFACE
    else -> if (standardEnabled) SupportUiMode.STANDARD else SupportUiMode.OFF
}

fun hasActionableCandidate(report: ProjectIntents.SupportInterfacePlanReport?): Boolean {
    if (report == null) return false
    return report.groups.any { group ->
        group.candidates.any { candidate ->
            val blocked = candidate.blockedReasonCode is ProjectIntents.OptionalText.Value
            val usable = candidate.source == ProjectIntents.SupportCandidateSource.InProject || candidate.adoptable
            !blocked && usable
        }
    }
}

@Composable
private fun removalLabel(method: ProjectIntents.SupportRemovalMethod): String = when (method) {
    ProjectIntents.SupportRemovalMethod.PeelOff -> stringResource(R.string.support_interface_removal_peel_off)
    ProjectIntents.SupportRemovalMethod.WaterSoluble -> stringResource(R.string.support_interface_removal_water_soluble)
    ProjectIntents.SupportRemovalMethod.SolventSoluble -> stringResource(R.string.support_interface_removal_solvent_soluble)
}

@Composable
private fun diagnosticText(code: String): String = when (code) {
    "UnsupportedHardware" -> stringResource(R.string.support_interface_diag_unsupported_hardware)
    "UnsupportedHardwareConflict" -> stringResource(R.string.support_interface_diag_unsupported_hardware_conflict)
    "SamePolymerZeroGap" -> stringResource(R.string.support_interface_diag_same_polymer_zero_gap)
    "ZeroInterfaceLayersWeld" -> stringResource(R.string.support_interface_diag_zero_interface_layers_weld)
    "RaftWeldConflict" -> stringResource(R.string.support_interface_diag_raft_weld_conflict)
    "WaveOverhangsConflict" -> stringResource(R.string.support_interface_diag_wave_overhangs_conflict)
    "MissingWipeTower" -> stringResource(R.string.support_interface_diag_missing_wipe_tower)
    "SpiralModeBlocked" -> stringResource(R.string.support_interface_diag_spiral_mode_blocked)
    "PrintByObjectBlocked" -> stringResource(R.string.support_interface_diag_print_by_object_blocked)
    "VariableLayerHeightBlocked" -> stringResource(R.string.support_interface_diag_variable_layer_height_blocked)
    "PetgMatteBlocked" -> stringResource(R.string.support_interface_diag_petg_matte_blocked)
    "DedicatedSupportUnknownTarget" -> stringResource(R.string.support_interface_diag_dedicated_support_unknown_target)
    "BedTempVentingAdvisory", "BedVitrificationVentingAdvisory" ->
        stringResource(R.string.support_interface_diag_bed_temp_venting_advisory)
    "DryFilamentAdvisory", "MoistureSensitiveSupportAdvisory" ->
        stringResource(R.string.support_interface_diag_dry_filament_advisory)
    "SmallNozzleAdvisory" -> stringResource(R.string.support_interface_diag_small_nozzle_advisory)
    "MixedNozzleAdvisory" -> stringResource(R.string.support_interface_diag_mixed_nozzle_advisory)
    "MaterialVariantAdvisory", "VariantAdvisory" ->
        stringResource(R.string.support_interface_diag_material_variant_advisory)
    "WipeTowerNoSpace", "WipeTowerNoClearance", "WipeTowerInvalidBed" ->
        stringResource(R.string.support_interface_diag_wipe_tower_no_space)
    "ManualSupportNoEnforcersAdvisory" ->
        stringResource(R.string.support_interface_diag_manual_support_no_enforcers)
    "MixedPlateWipeTowerCohesionAdvisory" ->
        stringResource(R.string.support_interface_diag_mixed_plate_cohesion)
    "NoCompatibleFilament" ->
        stringResource(R.string.support_interface_subtitle_no_candidate)
    else -> code
}

@Composable
private fun conflictActionLabel(code: String): String = when (code) {
    "RaftWeldConflict" -> stringResource(R.string.support_interface_action_disable_raft)
    "WaveOverhangsConflict" -> stringResource(R.string.support_interface_action_disable_wave_overhangs)
    "UnsupportedHardwareConflict" -> stringResource(R.string.support_interface_action_switch_standard)
    else -> stringResource(R.string.support_interface_action_fix_now)
}

@Composable
private fun subtitleText(
    report: ProjectIntents.SupportInterfacePlanReport?,
    mode: SupportUiMode,
): String = when (report?.status) {
    ProjectIntents.SupportInterfaceStatus.EmptyPlate ->
        stringResource(R.string.support_interface_subtitle_empty_plate)
    ProjectIntents.SupportInterfaceStatus.Unavailable ->
        if (report.hardwareClass == ProjectIntents.MachineSupportCapability.UnsupportedHardware) {
            stringResource(R.string.support_interface_subtitle_unsupported_hardware)
        } else {
            stringResource(R.string.support_interface_subtitle_no_candidate)
        }
    ProjectIntents.SupportInterfaceStatus.Conflict ->
        stringResource(R.string.support_interface_subtitle_conflict)
    ProjectIntents.SupportInterfaceStatus.Partial ->
        stringResource(R.string.support_interface_subtitle_partial)
    ProjectIntents.SupportInterfaceStatus.Active ->
        stringResource(R.string.support_interface_subtitle_active)
    else ->
        if (mode == SupportUiMode.STANDARD) {
            stringResource(R.string.support_interface_subtitle_standard)
        } else {
            stringResource(R.string.support_interface_subtitle_off)
        }
}

/**
 * Shared 3-mode Quick Supports / Easy-Release Support Interface section rendered
 * identically in 2D/foldable [ProcessSettingsCard] and Android XR [SpatialInspector]
 * (honoring [minTouchTarget] such as `XrSpatialTokens.MinTouchTarget`).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SupportInterfaceSection(
    project: ProjectModel,
    minTouchTarget: Dp,
    textColor: Color = MaterialTheme.colorScheme.onSurface,
    mutedTextColor: Color = MaterialTheme.colorScheme.onSurfaceVariant,
    modifier: Modifier = Modifier,
) {
    val report = project.supportInterfaceReport
    val settings = project.printSettings
    val mode = activeSupportUiMode(report, settings.enableSupport)
    val busy = project.busy
    val canApplyEasyRelease = !busy &&
        report != null &&
        report.status != ProjectIntents.SupportInterfaceStatus.EmptyPlate &&
        report.status != ProjectIntents.SupportInterfaceStatus.Unavailable &&
        (mode == SupportUiMode.INTERFACE || hasActionableCandidate(report))
    val compactPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp)

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = stringResource(R.string.support_interface_title),
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = textColor,
                modifier = Modifier.semantics { heading() },
            )
            if (report?.customized == true) {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = MaterialTheme.colorScheme.secondaryContainer,
                ) {
                    Text(
                        text = stringResource(R.string.support_interface_customized),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSecondaryContainer,
                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                    )
                }
            }
        }

        val modeAria = stringResource(R.string.support_interface_mode_aria)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .semantics { contentDescription = modeAria },
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            val modeButtons = listOf(
                Triple(SupportUiMode.OFF, R.string.support_interface_mode_off, !busy),
                Triple(SupportUiMode.STANDARD, R.string.support_interface_mode_standard, !busy),
                Triple(SupportUiMode.INTERFACE, R.string.support_interface_mode_easy_release, canApplyEasyRelease),
            )
            for ((itemMode, labelRes, enabled) in modeButtons) {
                val isSelected = mode == itemMode
                val label = stringResource(labelRes)
                val buttonMod = Modifier
                    .weight(1f)
                    .heightIn(min = minTouchTarget)
                    .semantics {
                        role = Role.RadioButton
                        selected = isSelected
                    }
                val onClick = {
                    when (itemMode) {
                        SupportUiMode.OFF -> project.clearSupportInterface(keepStandardSupports = false)
                        SupportUiMode.STANDARD -> project.clearSupportInterface(keepStandardSupports = true)
                        SupportUiMode.INTERFACE -> project.applySupportInterface()
                    }
                }
                if (isSelected) {
                    Button(
                        onClick = onClick,
                        enabled = enabled,
                        shape = MaterialTheme.shapes.small,
                        contentPadding = compactPadding,
                        modifier = buttonMod,
                    ) {
                        Text(label, style = MaterialTheme.typography.labelMedium, maxLines = 1)
                    }
                } else {
                    OutlinedButton(
                        onClick = onClick,
                        enabled = enabled,
                        shape = MaterialTheme.shapes.small,
                        contentPadding = compactPadding,
                        modifier = buttonMod,
                    ) {
                        Text(label, style = MaterialTheme.typography.labelMedium, maxLines = 1)
                    }
                }
            }
        }

        Text(
            text = subtitleText(report, mode),
            style = MaterialTheme.typography.bodySmall,
            color = mutedTextColor,
        )

        project.supportInterfaceError?.let { errorCode ->
            Surface(
                shape = MaterialTheme.shapes.small,
                color = MaterialTheme.colorScheme.errorContainer,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    text = diagnosticText(errorCode),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onErrorContainer,
                    modifier = Modifier.padding(8.dp),
                )
            }
        }

        if (report != null && report.groups.isNotEmpty() && report.status != ProjectIntents.SupportInterfaceStatus.EmptyPlate) {
            val showGroupHeaders = report.groups.size > 1
            for (group in report.groups) {
                val polymer = decodeUnits(group.polymerFamily)
                val activeSlot = (group.activeSlot as? ProjectIntents.OptionalCounter.Value)?.value
                if (showGroupHeaders) {
                    Text(
                        text = stringResource(
                            R.string.support_interface_polymer_group_header,
                            polymer,
                            group.objectIds.size.toString(),
                        ),
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = mutedTextColor,
                    )
                }
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    for (candidate in group.candidates) {
                        val blocked = candidate.blockedReasonCode is ProjectIntents.OptionalText.Value ||
                            (candidate.source == ProjectIntents.SupportCandidateSource.PrinterUnsynced && !candidate.adoptable)
                        val selected = activeSlot != null && activeSlot == candidate.slot
                        val displayName = decodeUnits(candidate.displayName)
                        val headLabel = stringResource(
                            R.string.support_interface_candidate_label,
                            candidate.slot.toString(),
                            displayName,
                        )
                        val sourceLabel = if (candidate.source == ProjectIntents.SupportCandidateSource.InProject) {
                            stringResource(R.string.support_interface_source_in_project)
                        } else {
                            stringResource(R.string.support_interface_source_on_printer, candidate.slot.toString())
                        }
                        val fullChip = "$headLabel · ${removalLabel(candidate.removalMethod)} · $sourceLabel"
                        FilterChip(
                            selected = selected,
                            enabled = !busy && !blocked,
                            onClick = {
                                project.applySupportInterface(
                                    candidateSlot = candidate.slot.toInt(),
                                    polymerFamily = polymer,
                                )
                            },
                            label = { Text(fullChip, style = MaterialTheme.typography.labelSmall) },
                            modifier = Modifier.heightIn(min = minTouchTarget),
                        )
                    }
                }
            }
        }

        if (report != null && report.skippedObjects.isNotEmpty()) {
            Surface(
                shape = MaterialTheme.shapes.small,
                color = MaterialTheme.colorScheme.surfaceVariant,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    text = stringResource(
                        R.string.support_interface_skipped_objects,
                        report.skippedObjects.size.toString(),
                    ),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(8.dp),
                )
            }
        }

        if (report != null &&
            report.status == ProjectIntents.SupportInterfaceStatus.Partial &&
            report.eligibleUncoveredCount > 0L
        ) {
            Surface(
                shape = MaterialTheme.shapes.small,
                color = MaterialTheme.colorScheme.secondaryContainer,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(
                    modifier = Modifier.padding(8.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = stringResource(
                            R.string.support_interface_partial_uncovered,
                            report.eligibleUncoveredCount.toString(),
                        ),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSecondaryContainer,
                    )
                    FilledTonalButton(
                        onClick = { project.applySupportInterface() },
                        enabled = !busy,
                        shape = MaterialTheme.shapes.small,
                        contentPadding = compactPadding,
                        modifier = Modifier.heightIn(min = minTouchTarget),
                    ) {
                        Text(
                            stringResource(R.string.support_interface_apply_remaining),
                            style = MaterialTheme.typography.labelMedium,
                        )
                    }
                }
            }
        }

        if (report != null && report.conflicts.isNotEmpty()) {
            for (conflict in report.conflicts) {
                val code = decodeUnits(conflict.code)
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = MaterialTheme.colorScheme.errorContainer,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.error),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = diagnosticText(code),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                        )
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Button(
                                onClick = { project.fixSupportInterfaceConflict(code) },
                                enabled = !busy,
                                shape = MaterialTheme.shapes.small,
                                contentPadding = compactPadding,
                                modifier = Modifier.heightIn(min = minTouchTarget),
                            ) {
                                Text(conflictActionLabel(code), style = MaterialTheme.typography.labelMedium)
                            }
                            if (code != "UnsupportedHardwareConflict") {
                                OutlinedButton(
                                    onClick = { project.clearSupportInterface(keepStandardSupports = true) },
                                    enabled = !busy,
                                    shape = MaterialTheme.shapes.small,
                                    contentPadding = compactPadding,
                                    modifier = Modifier.heightIn(min = minTouchTarget),
                                ) {
                                    Text(
                                        stringResource(R.string.support_interface_action_switch_standard),
                                        style = MaterialTheme.typography.labelMedium,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        if (report != null && report.warnings.isNotEmpty()) {
            for (warning in report.warnings) {
                val code = decodeUnits(warning.code)
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = MaterialTheme.colorScheme.surfaceVariant,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        text = diagnosticText(code),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(8.dp),
                    )
                }
            }
        }
    }
}
