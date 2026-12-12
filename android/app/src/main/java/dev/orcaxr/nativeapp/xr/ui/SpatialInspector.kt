package dev.orcaxr.nativeapp.xr.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.core.ProjectRowSelection
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.project.ChangeModelColorsSheet
import dev.orcaxr.nativeapp.project.ProjectModel
import dev.orcaxr.nativeapp.shell.LocalActionRunner

private fun text(units: List<Int>): String = String(CharArray(units.size) { units[it].toChar() })

private fun swatchColor(hex: String): Color =
    runCatching { Color(0xff000000 or hex.removePrefix("#").toLong(16)) }.getOrDefault(Color.Gray)

/**
 * Spatial Inspector and Object Tree for Android XR Full Space, matching
 * the WebXR XrObjectsPanel and inspector design.
 *
 * Placed on the operator's right (+37° azimuth, -11° elevation, 0.95 m radius).
 * Displays 3 tabs (Objects & Plates, Filaments & Full-Spectrum, Scoped Settings)
 * with 58 mm minimum interactive touch targets.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SpatialInspector(
    model: ProjectModel,
    modifier: Modifier = Modifier,
    isPinned: Boolean = false,
    onTogglePin: () -> Unit = {},
    onClose: () -> Unit = {}
) {
    val run = LocalActionRunner.current
    val view = model.view
    val plates = view.plateList
    val rows = view.rows
    var activeTab by remember { mutableIntStateOf(0) }

    val tabTitles = listOf(
        R.string.xr_inspector_tab_objects,
        R.string.xr_inspector_tab_filaments,
        R.string.xr_inspector_tab_settings
    )

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .fillMaxHeight()
            .spatialPanel(),
        color = Color.Transparent,
        shape = RoundedCornerShape(XrSpatialTokens.CornerRadiusParent)
    ) {
        Column(
            modifier = Modifier
                .padding(XrSpatialTokens.PanelPadding)
                .fillMaxHeight()
        ) {
            if (model.changeModelColors.isOpen) {
                ChangeModelColorsSheet(
                    state = model.changeModelColors,
                    onSelectScope = model::selectChangeColorsScope,
                    onUpdateSelection = model::updateChangeColorsSelection,
                    onReload = model::reloadChangeColorsAfterStale,
                    onSelectDestination = model::setChangeColorsDestination,
                    onSwapFirstTwo = model::swapChangeColorsFirstTwo,
                    onAutoMatch = model::autoMatchChangeColors,
                    onReset = model::resetChangeColorsDraft,
                    onApply = model::applyChangeModelColors,
                    onCancel = model::closeChangeModelColors,
                    xrMode = true,
                    modifier = Modifier.fillMaxWidth().weight(1f),
                )
            } else {
            // Header with Title, Pin toggle, and Close button
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = stringResource(R.string.xr_panel_inspector),
                    style = MaterialTheme.typography.titleMedium,
                    color = XrSpatialTokens.ColorText,
                    modifier = Modifier.semantics { heading() }
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconButton(
                        onClick = onTogglePin,
                        modifier = Modifier.size(XrSpatialTokens.MinTouchTarget)
                    ) {
                        Icon(
                            painter = painterResource(
                                if (isPinned) R.drawable.ic_symbol_commit else R.drawable.ic_symbol_crop_free
                            ),
                            contentDescription = stringResource(
                                if (isPinned) R.string.xr_action_unpin else R.string.xr_action_pin
                            ),
                            tint = if (isPinned) XrSpatialTokens.ColorMint else XrSpatialTokens.ColorTextMuted
                        )
                    }
                    IconButton(
                        onClick = onClose,
                        modifier = Modifier.size(XrSpatialTokens.MinTouchTarget)
                    ) {
                        Icon(
                            painter = painterResource(R.drawable.ic_symbol_disabled_by_default),
                            contentDescription = stringResource(R.string.inspector_close),
                            tint = XrSpatialTokens.ColorTextMuted
                        )
                    }
                }
            }

            // 3-Tab Selector (Objects & Plates | Filaments & Full-Spectrum | Scoped Settings)
            FlowRow(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                tabTitles.forEachIndexed { idx, titleRes ->
                    val isSelected = activeTab == idx
                    FilterChip(
                        selected = isSelected,
                        onClick = { activeTab = idx },
                        modifier = Modifier.heightIn(min = XrSpatialTokens.MinTouchTarget),
                        label = { Text(stringResource(titleRes)) },
                        colors = FilterChipDefaults.filterChipColors(
                            selectedContainerColor = XrSpatialTokens.ColorMint.copy(alpha = 0.25f),
                            selectedLabelColor = XrSpatialTokens.ColorMintBright,
                            containerColor = XrSpatialTokens.ColorPanelSoft,
                            labelColor = XrSpatialTokens.ColorText
                        )
                    )
                }
            }

            // Scrollable contents
            Column(
                modifier = Modifier
                    .weight(1f)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(14.dp)
            ) {
                when (activeTab) {
                    0 -> {
                        // Section: Plates
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text(
                                    text = stringResource(R.string.xr_inspector_plates_header, plates.size),
                                    style = MaterialTheme.typography.labelMedium,
                                    color = XrSpatialTokens.ColorMint
                                )
                                IconButton(
                                    onClick = { run("add_plate") },
                                    enabled = !model.busy,
                                    modifier = Modifier.size(XrSpatialTokens.MinTouchTarget)
                                ) {
                                    Icon(
                                        painter = painterResource(R.drawable.ic_symbol_add),
                                        contentDescription = stringResource(R.string.xr_inspector_add_plate),
                                        tint = XrSpatialTokens.ColorMintBright
                                    )
                                }
                            }

                            FlowRow(
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                for (p in plates) {
                                    val isActive = p.active
                                    FilterChip(
                                        selected = isActive,
                                        onClick = { if (!isActive) model.activatePlate(p.id) },
                                        modifier = Modifier.heightIn(min = XrSpatialTokens.MinTouchTarget),
                                        label = { Text(p.name.ifEmpty { stringResource(R.string.xr_rail_group_plate) }) },
                                        colors = FilterChipDefaults.filterChipColors(
                                            selectedContainerColor = XrSpatialTokens.ColorMint.copy(alpha = 0.25f),
                                            selectedLabelColor = XrSpatialTokens.ColorMintBright,
                                            containerColor = XrSpatialTokens.ColorPanelSoft,
                                            labelColor = XrSpatialTokens.ColorText
                                        )
                                    )
                                }
                            }
                        }

                        // Section: Hierarchy & Objects
                        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(
                                text = stringResource(R.string.xr_inspector_objects_header, rows.size),
                                style = MaterialTheme.typography.labelMedium,
                                color = XrSpatialTokens.ColorMint
                            )

                            if (rows.isEmpty()) {
                                Box(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(vertical = 12.dp),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Text(
                                        text = stringResource(R.string.xr_inspector_no_objects),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = XrSpatialTokens.ColorTextDim
                                    )
                                }
                            } else {
                                for (row in rows) {
                                    val isSelected = row.selected
                                    val rowKey = text(row.key)
                                    val rowLabel = text(row.label)
                                    val isPrintable = row.indicators.printable != ProjectIntents.ObjectTreePrintable.NotPrintable

                                    Box(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .heightIn(min = XrSpatialTokens.MinTouchTarget)
                                            .clip(RoundedCornerShape(XrSpatialTokens.CornerRadiusChild))
                                            .spatialPanel(strong = isSelected, radius = XrSpatialTokens.CornerRadiusChild)
                                            .clickable(role = Role.Button) { model.selectRow(rowKey, ProjectRowSelection.Replace) }
                                            .padding(horizontal = 12.dp, vertical = 8.dp)
                                    ) {
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.SpaceBetween
                                        ) {
                                            Text(
                                                text = rowLabel.ifEmpty { stringResource(R.string.xr_inspector_item_fallback) },
                                                style = MaterialTheme.typography.bodyMedium,
                                                color = if (isSelected) XrSpatialTokens.ColorMintBright else XrSpatialTokens.ColorText
                                            )

                                            IconButton(
                                                onClick = { run("toggle_printable") },
                                                enabled = !model.busy,
                                                modifier = Modifier.size(XrSpatialTokens.MinTouchTarget)
                                            ) {
                                                Icon(
                                                    painter = painterResource(
                                                        if (isPrintable) R.drawable.ic_symbol_check else R.drawable.ic_symbol_disabled_by_default
                                                    ),
                                                    contentDescription = stringResource(R.string.xr_inspector_toggle_printability),
                                                    tint = if (isPrintable) XrSpatialTokens.ColorMint else XrSpatialTokens.ColorWarn
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        // Quick Slice & Plate Actions
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            OutlinedButton(
                                onClick = { run("slice_active_plate") },
                                enabled = !model.busy,
                                modifier = Modifier.heightIn(min = XrSpatialTokens.MinTouchTarget)
                            ) {
                                Text(stringResource(R.string.prepare_slice))
                            }
                            OutlinedButton(
                                onClick = { run("add_height_range") },
                                enabled = !model.busy,
                                modifier = Modifier.heightIn(min = XrSpatialTokens.MinTouchTarget)
                            ) {
                                Text(stringResource(R.string.action_add_height_range))
                            }
                        }
                    }

                    1 -> {
                        // Tab 1: Filaments & Full-Spectrum
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(
                                text = stringResource(R.string.paint_filaments),
                                style = MaterialTheme.typography.labelMedium,
                                color = XrSpatialTokens.ColorMint
                            )
                            for (option in view.filaments.options) {
                                Box(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .heightIn(min = XrSpatialTokens.MinTouchTarget)
                                        .clip(RoundedCornerShape(XrSpatialTokens.CornerRadiusChild))
                                        .spatialPanel(strong = false, radius = XrSpatialTokens.CornerRadiusChild)
                                        .clickable(enabled = !model.busy, role = Role.Button) {
                                            run("objects_assign_filament")
                                        }
                                        .padding(horizontal = 12.dp, vertical = 8.dp),
                                    contentAlignment = Alignment.CenterStart
                                ) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                                    ) {
                                        Box(
                                            modifier = Modifier
                                                .size(22.dp)
                                                .background(swatchColor(option.color), RoundedCornerShape(4.dp))
                                                .border(1.dp, XrSpatialTokens.ColorLineStrong, RoundedCornerShape(4.dp))
                                        )
                                        Column {
                                            Text(
                                                text = option.name,
                                                style = MaterialTheme.typography.bodyMedium,
                                                color = XrSpatialTokens.ColorText
                                            )
                                            val subtitle = option.material ?: option.distributionMode.orEmpty()
                                            if (subtitle.isNotEmpty()) {
                                                Text(
                                                    text = subtitle,
                                                    style = MaterialTheme.typography.labelSmall,
                                                    color = XrSpatialTokens.ColorTextMuted
                                                )
                                            }
                                        }
                                    }
                                }
                            }

                            OutlinedButton(
                                onClick = { run("model_remap_colors") },
                                enabled = !model.busy && view.hasObjects,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = XrSpatialTokens.MinTouchTarget)
                            ) {
                                Text(stringResource(R.string.action_model_remap_colors))
                            }

                            OutlinedButton(
                                onClick = { run("printer_inspect_filaments") },
                                enabled = !model.busy,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = XrSpatialTokens.MinTouchTarget)
                            ) {
                                Text(stringResource(R.string.action_printer_inspect_filaments))
                            }

                            OutlinedButton(
                                onClick = { run("recreate_model_colors_fullspectrum") },
                                enabled = !model.busy,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = XrSpatialTokens.MinTouchTarget)
                            ) {
                                Text(stringResource(R.string.action_recreate_model_colors_fullspectrum))
                            }

                            OutlinedButton(
                                onClick = { run("filament_virtual_mutate") },
                                enabled = !model.busy,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = XrSpatialTokens.MinTouchTarget)
                            ) {
                                Text(stringResource(R.string.action_filament_virtual_mutate))
                            }
                        }
                    }

                    2 -> {
                        // Tab 2: Scoped & Process Settings
                        val ps = model.printSettings
                        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text(
                                text = stringResource(R.string.prepare_process_settings),
                                style = MaterialTheme.typography.labelMedium,
                                color = XrSpatialTokens.ColorMint
                            )

                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = XrSpatialTokens.MinTouchTarget),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text(
                                    text = stringResource(R.string.settings_support_enable),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = XrSpatialTokens.ColorText
                                )
                                Switch(
                                    checked = ps.enableSupport,
                                    onCheckedChange = { model.setPrintSetting("enable_support", it) },
                                    enabled = !model.busy
                                )
                            }

                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = XrSpatialTokens.MinTouchTarget),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text(
                                    text = stringResource(R.string.settings_brim_enable),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = XrSpatialTokens.ColorText
                                )
                                val brimEnabled = ps.brimType != "no_brim"
                                Switch(
                                    checked = brimEnabled,
                                    onCheckedChange = {
                                        model.setPrintSetting("brim_type", if (it) "auto_brim" else "no_brim")
                                    },
                                    enabled = !model.busy
                                )
                            }

                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = XrSpatialTokens.MinTouchTarget),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Text(
                                    text = stringResource(R.string.action_hint_auto_place_wipe),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = XrSpatialTokens.ColorText
                                )
                                Switch(
                                    checked = model.wipeTowerAuto,
                                    onCheckedChange = { model.switchWipeTowerAuto(it) },
                                    enabled = !model.busy
                                )
                            }

                            OutlinedButton(
                                onClick = { run("settings_apply_scoped") },
                                enabled = !model.busy,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = XrSpatialTokens.MinTouchTarget)
                            ) {
                                Text(stringResource(R.string.action_settings_apply_scoped))
                            }

                            OutlinedButton(
                                onClick = { run("settings_apply_project") },
                                enabled = !model.busy,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = XrSpatialTokens.MinTouchTarget)
                            ) {
                                Text(stringResource(R.string.prepare_all_settings))
                            }

                            OutlinedButton(
                                onClick = { model.resetPrintSettings() },
                                enabled = !model.busy,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = XrSpatialTokens.MinTouchTarget)
                            ) {
                                Text(stringResource(R.string.settings_reset_overrides))
                            }
                        }
                    }
                }
            }
            }
        }
    }
}
