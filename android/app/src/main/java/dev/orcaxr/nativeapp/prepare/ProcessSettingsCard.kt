package dev.orcaxr.nativeapp.prepare

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.project.InspectorPanel
import dev.orcaxr.nativeapp.project.ProjectModel
import dev.orcaxr.nativeapp.ui.studio.StudioBadgeTone
import dev.orcaxr.nativeapp.ui.studio.StudioCollapsibleCard
import dev.orcaxr.nativeapp.ui.studio.StudioNumericField
import dev.orcaxr.nativeapp.ui.studio.StudioSelectRow

/**
 * Compact Process & Slicing Settings card on [StudioCollapsibleCard], [StudioSelectRow],
 * full-row touch-compliant switches (no fixed `100.dp` labels), and 2-up [StudioNumericField]s
 * committing on IME `Done` or blur rather than on every typed character.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ProcessSettingsCard(
    project: ProjectModel,
    modifier: Modifier = Modifier,
    paneWidthDp: Int = 360,
) {
    LaunchedEffect(project.view.revision) {
        project.refreshPrintSettings()
    }

    val settings = project.printSettings
    var expanded by rememberSaveable { mutableStateOf(true) }
    val minTouch = LocalMinimumInteractiveComponentSize.current
    val compactPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp)

    val badgeText = if (settings.hasOverrides) {
        stringResource(R.string.settings_badge_overrides, settings.totalOverridesCount)
    } else {
        stringResource(R.string.settings_badge_profile)
    }

    StudioCollapsibleCard(
        title = stringResource(R.string.prepare_process_settings),
        expanded = expanded,
        onToggle = { expanded = !expanded },
        badge = badgeText,
        badgeTone = if (settings.hasOverrides) StudioBadgeTone.Accent else StudioBadgeTone.Neutral,
        paneWidthDp = paneWidthDp,
        modifier = modifier,
        trailingHeader = {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (settings.hasOverrides) {
                    TextButton(
                        onClick = project::resetPrintSettings,
                        shape = MaterialTheme.shapes.small,
                        contentPadding = compactPadding,
                    ) {
                        Text(stringResource(R.string.settings_reset_overrides), style = MaterialTheme.typography.labelMedium)
                    }
                }
                FilledTonalButton(
                    onClick = { project.inspector.open(InspectorPanel.Settings("project")) },
                    shape = MaterialTheme.shapes.small,
                    contentPadding = compactPadding,
                ) {
                    Text(stringResource(R.string.prepare_all_settings), style = MaterialTheme.typography.labelMedium)
                }
            }
        },
    ) {
        // ---- Section 1: Brim / Bed Adhesion ----
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterVertically),
            ) {
                Text(
                    text = stringResource(R.string.settings_group_brim),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.semantics { heading() },
                )
                if (settings.isBrimDisabled) {
                    Button(
                        onClick = { project.setPrintSetting(ProcessSettings.KEY_BRIM_TYPE, ProcessSettings.BRIM_TYPE_AUTO) },
                        shape = MaterialTheme.shapes.small,
                        contentPadding = compactPadding,
                    ) {
                        Text(stringResource(R.string.settings_brim_enable), style = MaterialTheme.typography.labelMedium)
                    }
                } else {
                    OutlinedButton(
                        onClick = { project.setPrintSetting(ProcessSettings.KEY_BRIM_TYPE, ProcessSettings.BRIM_TYPE_NO_BRIM) },
                        shape = MaterialTheme.shapes.small,
                        contentPadding = compactPadding,
                    ) {
                        Text(stringResource(R.string.settings_brim_disable), style = MaterialTheme.typography.labelMedium)
                    }
                }
            }

            var brimMenuOpen by remember { mutableStateOf(false) }
            val currentBrimLabelRes = ProcessSettings.BRIM_TYPES.firstOrNull { it.first == settings.brimType }?.second
                ?: R.string.settings_brim_type_auto

            Box(Modifier.fillMaxWidth()) {
                StudioSelectRow(
                    label = stringResource(R.string.settings_brim_type),
                    value = stringResource(currentBrimLabelRes),
                    onClick = { brimMenuOpen = true },
                )
                DropdownMenu(expanded = brimMenuOpen, onDismissRequest = { brimMenuOpen = false }) {
                    for ((typeKey, labelRes) in ProcessSettings.BRIM_TYPES) {
                        DropdownMenuItem(
                            text = {
                                Text(
                                    stringResource(labelRes),
                                    fontWeight = if (typeKey == settings.brimType) FontWeight.Bold else FontWeight.Normal,
                                )
                            },
                            modifier = Modifier.heightIn(min = minTouch),
                            onClick = {
                                brimMenuOpen = false
                                project.setPrintSetting(ProcessSettings.KEY_BRIM_TYPE, typeKey)
                            },
                        )
                    }
                }
            }

            if (!settings.isBrimDisabled) {
                StudioNumericField(
                    label = stringResource(R.string.settings_brim_width),
                    value = settings.brimWidthMm.toString(),
                    unit = "mm",
                    onCommit = { raw ->
                        val parsed = raw.toDoubleOrNull() ?: return@StudioNumericField false
                        if (parsed < 0.0) return@StudioNumericField false
                        project.setPrintSetting(ProcessSettings.KEY_BRIM_WIDTH, parsed)
                        true
                    },
                )
            }
        }

        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

        // ---- Section 2: Supports ----
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = minTouch)
                    .toggleable(
                        value = settings.enableSupport,
                        role = Role.Switch,
                        onValueChange = { project.setPrintSetting(ProcessSettings.KEY_ENABLE_SUPPORT, if (it) "1" else "0") },
                    ),
            ) {
                Text(
                    text = stringResource(R.string.settings_support_enable),
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.weight(1f).semantics { heading() },
                )
                Switch(checked = settings.enableSupport, onCheckedChange = null)
            }

            if (settings.enableSupport) {
                var typeMenuOpen by remember { mutableStateOf(false) }
                val currentTypeLabelRes = ProcessSettings.SUPPORT_TYPES.firstOrNull { it.first == settings.supportType }?.second
                    ?: R.string.settings_support_type_normal_auto

                Box(Modifier.fillMaxWidth()) {
                    StudioSelectRow(
                        label = stringResource(R.string.settings_support_type),
                        value = stringResource(currentTypeLabelRes),
                        onClick = { typeMenuOpen = true },
                    )
                    DropdownMenu(expanded = typeMenuOpen, onDismissRequest = { typeMenuOpen = false }) {
                        for ((typeKey, labelRes) in ProcessSettings.SUPPORT_TYPES) {
                            DropdownMenuItem(
                                text = {
                                    Text(
                                        stringResource(labelRes),
                                        fontWeight = if (typeKey == settings.supportType) FontWeight.Bold else FontWeight.Normal,
                                    )
                                },
                                modifier = Modifier.heightIn(min = minTouch),
                                onClick = {
                                    typeMenuOpen = false
                                    project.setPrintSetting(ProcessSettings.KEY_SUPPORT_TYPE, typeKey)
                                },
                            )
                        }
                    }
                }

                var styleMenuOpen by remember { mutableStateOf(false) }
                val currentStyleLabelRes = ProcessSettings.SUPPORT_STYLES.firstOrNull { it.first == settings.supportStyle }?.second
                    ?: R.string.settings_support_style_default

                Box(Modifier.fillMaxWidth()) {
                    StudioSelectRow(
                        label = stringResource(R.string.settings_support_style),
                        value = stringResource(currentStyleLabelRes),
                        onClick = { styleMenuOpen = true },
                    )
                    DropdownMenu(expanded = styleMenuOpen, onDismissRequest = { styleMenuOpen = false }) {
                        for ((styleKey, labelRes) in ProcessSettings.SUPPORT_STYLES) {
                            DropdownMenuItem(
                                text = {
                                    Text(
                                        stringResource(labelRes),
                                        fontWeight = if (styleKey == settings.supportStyle) FontWeight.Bold else FontWeight.Normal,
                                    )
                                },
                                modifier = Modifier.heightIn(min = minTouch),
                                onClick = {
                                    styleMenuOpen = false
                                    project.setPrintSetting(ProcessSettings.KEY_SUPPORT_STYLE, styleKey)
                                },
                            )
                        }
                    }
                }

                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = minTouch)
                        .toggleable(
                            value = settings.supportOnBuildPlateOnly,
                            role = Role.Switch,
                            onValueChange = { project.setPrintSetting(ProcessSettings.KEY_SUPPORT_ON_BUILD_PLATE_ONLY, if (it) "1" else "0") },
                        ),
                ) {
                    Text(
                        text = stringResource(R.string.settings_support_on_plate_only),
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.weight(1f),
                    )
                    Switch(checked = settings.supportOnBuildPlateOnly, onCheckedChange = null)
                }
            }
        }

        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

        // ---- Section 3: Infill & Quality (2-up tabular StudioNumericFields) ----
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                text = stringResource(R.string.settings_group_quality_infill),
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.semantics { heading() },
            )
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                StudioNumericField(
                    label = stringResource(R.string.settings_infill_density),
                    value = settings.sparseInfillDensity.removeSuffix("%"),
                    unit = "%",
                    modifier = Modifier.weight(1f),
                    onCommit = { raw ->
                        val cleaned = raw.removeSuffix("%").trim()
                        val pct = cleaned.toDoubleOrNull() ?: return@StudioNumericField false
                        if (pct < 0.0 || pct > 100.0) return@StudioNumericField false
                        val formatted = if (cleaned.endsWith("%")) cleaned else "$cleaned%"
                        project.setPrintSetting(ProcessSettings.KEY_SPARSE_INFILL_DENSITY, formatted)
                        true
                    },
                )
                StudioNumericField(
                    label = stringResource(R.string.settings_wall_loops),
                    value = settings.wallLoops.toString(),
                    modifier = Modifier.weight(1f),
                    onCommit = { raw ->
                        val count = raw.toIntOrNull() ?: return@StudioNumericField false
                        if (count < 0) return@StudioNumericField false
                        project.setPrintSetting(ProcessSettings.KEY_WALL_LOOPS, count)
                        true
                    },
                )
            }
        }
    }
}
