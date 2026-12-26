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
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.project.ProjectModel

fun isShortPrimeTowerEnabled(status: ProjectIntents.ShortPrimeTowerStatus?): Boolean = when (status) {
    ProjectIntents.ShortPrimeTowerStatus.EnabledSafe,
    ProjectIntents.ShortPrimeTowerStatus.EnabledNeedsRelocation,
    ProjectIntents.ShortPrimeTowerStatus.EnabledBlocked,
    -> true
    else -> false
}

fun canEnableShortPrimeTower(status: ProjectIntents.ShortPrimeTowerStatus?): Boolean = when (status) {
    ProjectIntents.ShortPrimeTowerStatus.Available,
    ProjectIntents.ShortPrimeTowerStatus.AvailableWithRelocation,
    ProjectIntents.ShortPrimeTowerStatus.EnabledSafe,
    ProjectIntents.ShortPrimeTowerStatus.EnabledNeedsRelocation,
    -> true
    else -> false
}

private fun decodeUtf16Units(units: List<Int>): String = String(CharArray(units.size) { units[it].toChar() })

/**
 * Shared clearance-checked "Short Prime Tower (No Sparse Layers)" control
 * rendered in both 2D/foldable [ProcessSettingsCard] and Android XR
 * [SpatialInspector] (honoring [minTouchTarget], e.g. `58.dp` in XR).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ShortPrimeTowerSection(
    project: ProjectModel,
    minTouchTarget: Dp,
    onReslice: (() -> Unit)? = null,
    textColor: Color = MaterialTheme.colorScheme.onSurface,
    mutedTextColor: Color = MaterialTheme.colorScheme.onSurfaceVariant,
    modifier: Modifier = Modifier,
) {
    LaunchedEffect(project.view.revision, project.view.activePlate?.id) {
        project.refreshShortPrimeTower()
    }

    val evaluation = project.shortPrimeTowerEvaluation
    val failure = project.shortPrimeTowerLastFailure
    val busy = project.busy
    val status = evaluation?.status
    val enabled = isShortPrimeTowerEnabled(status)
    val canEnable = canEnableShortPrimeTower(status)
    val easyReleaseActive = activeSupportUiMode(project.supportInterfaceReport, project.printSettings.enableSupport) == SupportUiMode.INTERFACE
    val compactPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp)

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = minTouchTarget),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = stringResource(R.string.short_prime_tower_title),
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = textColor,
                modifier = Modifier
                    .weight(1f)
                    .semantics { heading() },
            )
            Switch(
                checked = enabled,
                enabled = !busy && (enabled || canEnable),
                onCheckedChange = { checked ->
                    if (checked) project.applyShortPrimeTower() else project.disableShortPrimeTower()
                },
            )
        }

        if (evaluation == null) {
            Text(
                text = stringResource(R.string.short_prime_tower_checking),
                style = MaterialTheme.typography.bodySmall,
                color = mutedTextColor,
            )
            return
        }

        if (easyReleaseActive && !enabled && canEnable) {
            FilterChip(
                selected = false,
                enabled = !busy,
                onClick = { project.applyShortPrimeTower() },
                label = { Text(stringResource(R.string.short_prime_tower_shortcut_chip)) },
                modifier = Modifier.heightIn(min = minTouchTarget),
            )
        }

        val reasonCode = (evaluation.reasonCode as? ProjectIntents.OptionalText.Value)?.let { decodeUtf16Units(it.value) }
        val headlineRes = when (status) {
            ProjectIntents.ShortPrimeTowerStatus.EnabledSafe -> R.string.short_prime_tower_headline_enabled_safe
            ProjectIntents.ShortPrimeTowerStatus.Available -> R.string.short_prime_tower_headline_available
            ProjectIntents.ShortPrimeTowerStatus.AvailableWithRelocation -> R.string.short_prime_tower_headline_available_relocate
            ProjectIntents.ShortPrimeTowerStatus.EnabledNeedsRelocation -> R.string.short_prime_tower_headline_needs_move
            ProjectIntents.ShortPrimeTowerStatus.EnabledBlocked -> R.string.short_prime_tower_headline_enabled_blocked
            else -> R.string.short_prime_tower_headline_unavailable
        }
        val causeRes = when (status) {
            ProjectIntents.ShortPrimeTowerStatus.EnabledSafe -> R.string.short_prime_tower_status_enabled_safe
            ProjectIntents.ShortPrimeTowerStatus.Available -> R.string.short_prime_tower_status_available
            ProjectIntents.ShortPrimeTowerStatus.AvailableWithRelocation -> R.string.short_prime_tower_status_available_relocate
            ProjectIntents.ShortPrimeTowerStatus.EnabledNeedsRelocation -> R.string.short_prime_tower_status_needs_relocation
            ProjectIntents.ShortPrimeTowerStatus.EnabledBlocked,
            ProjectIntents.ShortPrimeTowerStatus.Blocked,
            -> if (reasonCode == "modelHeightExceedsSafeZCeiling") {
                R.string.short_prime_tower_reason_height_ceiling
            } else {
                R.string.short_prime_tower_reason_blocked
            }
            ProjectIntents.ShortPrimeTowerStatus.NotNeededSingleMaterial -> R.string.short_prime_tower_reason_single_material
            ProjectIntents.ShortPrimeTowerStatus.UnavailableUnverifiedPrinter -> R.string.short_prime_tower_reason_unverified_printer
            ProjectIntents.ShortPrimeTowerStatus.UnavailableCustomToolchangeGcode -> R.string.short_prime_tower_reason_custom_gcode
            ProjectIntents.ShortPrimeTowerStatus.UnavailableIncompatibleMode -> R.string.short_prime_tower_incompat_generic
            null -> R.string.short_prime_tower_checking
        }

        val needsAction = status == ProjectIntents.ShortPrimeTowerStatus.EnabledNeedsRelocation ||
            status == ProjectIntents.ShortPrimeTowerStatus.EnabledBlocked
        val borderColor = if (needsAction) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.outlineVariant

        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = MaterialTheme.shapes.small,
            border = BorderStroke(1.dp, borderColor),
            color = if (needsAction) MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.35f) else Color.Transparent,
        ) {
            Column(
                modifier = Modifier.padding(10.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = stringResource(headlineRes),
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold,
                    color = textColor,
                )
                Text(
                    text = stringResource(causeRes),
                    style = MaterialTheme.typography.bodySmall,
                    color = mutedTextColor,
                )

                val actionLabelRes = when (status) {
                    ProjectIntents.ShortPrimeTowerStatus.Available -> R.string.short_prime_tower_action_enable
                    ProjectIntents.ShortPrimeTowerStatus.AvailableWithRelocation -> R.string.short_prime_tower_action_enable_move
                    ProjectIntents.ShortPrimeTowerStatus.EnabledNeedsRelocation -> R.string.short_prime_tower_action_auto_move
                    ProjectIntents.ShortPrimeTowerStatus.EnabledBlocked -> R.string.short_prime_tower_action_use_full_height
                    else -> null
                }
                if (actionLabelRes != null) {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Button(
                            onClick = {
                                if (status == ProjectIntents.ShortPrimeTowerStatus.EnabledBlocked) {
                                    project.disableShortPrimeTower()
                                } else {
                                    project.applyShortPrimeTower()
                                }
                            },
                            enabled = !busy,
                            shape = MaterialTheme.shapes.small,
                            contentPadding = compactPadding,
                            modifier = Modifier.heightIn(min = minTouchTarget),
                        ) {
                            Text(stringResource(actionLabelRes), style = MaterialTheme.typography.labelMedium)
                        }
                    }
                }
            }
        }

        if (failure != null && failure.status != "passed") {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                shape = MaterialTheme.shapes.small,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.error),
                color = MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.45f),
            ) {
                Column(
                    modifier = Modifier.padding(10.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = stringResource(R.string.short_prime_tower_verify_blocked_headline),
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = FontWeight.SemiBold,
                        color = textColor,
                    )
                    Text(
                        text = failure.witness?.let { w ->
                            "${w.failureMode.name} at line ${w.lineNumber}"
                        } ?: stringResource(R.string.short_prime_tower_verify_blocked_unverifiable),
                        style = MaterialTheme.typography.bodySmall,
                        color = mutedTextColor,
                    )
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Button(
                            onClick = {
                                project.retryShortPrimeTowerAnotherCorner {
                                    onReslice?.invoke()
                                }
                            },
                            enabled = !busy,
                            shape = MaterialTheme.shapes.small,
                            contentPadding = compactPadding,
                            modifier = Modifier.heightIn(min = minTouchTarget),
                        ) {
                            Text(stringResource(R.string.short_prime_tower_action_retry_corner), style = MaterialTheme.typography.labelMedium)
                        }
                        OutlinedButton(
                            onClick = { project.disableShortPrimeTower() },
                            enabled = !busy,
                            shape = MaterialTheme.shapes.small,
                            contentPadding = compactPadding,
                            modifier = Modifier.heightIn(min = minTouchTarget),
                        ) {
                            Text(stringResource(R.string.short_prime_tower_action_use_full_height), style = MaterialTheme.typography.labelMedium)
                        }
                    }
                }
            }
        }
    }
}
