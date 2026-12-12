package dev.orcaxr.nativeapp.project

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.orcaxr.core.FilamentOption
import dev.orcaxr.nativeapp.R

/**
 * Non-modal Change Model Colors sheet shared across:
 * - Android 2D phones (anchored overlay surface — never `ModalBottomSheet` so 3D orbiting stays live)
 * - Android 2D foldables & tablets (`StudioShell`'s `sidePanelSlot`)
 * - Android XR (`SpatialCockpit`'s Right `SpatialInspector` slot with 58 dp minimum touch targets
 *   and inline expandable swatch grids — zero nested `DropdownMenu`s).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ChangeModelColorsSheet(
    state: ChangeModelColorsDraftState,
    onSelectScope: (ChangeModelColorsScopeMode) -> Unit,
    onUpdateSelection: () -> Unit,
    onReload: () -> Unit,
    onSelectDestination: (String?, String) -> Unit,
    onSwapFirstTwo: () -> Unit,
    onAutoMatch: () -> Unit,
    onReset: () -> Unit,
    onOpenVirtualLibrary: (() -> Unit)? = null,
    onApply: () -> Unit,
    onCancel: () -> Unit,
    modifier: Modifier = Modifier,
    xrMode: Boolean = false,
) {
    val minTouch: Dp = if (xrMode) 58.dp else 44.dp
    var expandedRowKey by remember(state.scopeMode, state.revision) { mutableStateOf<String?>(null) }

    Surface(
        modifier = modifier.semantics { testTag = "change_model_colors_sheet" },
        shape = RoundedCornerShape(14.dp),
        tonalElevation = 4.dp,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            // Header
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = stringResource(R.string.change_colors_title),
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                )
                TextButton(
                    onClick = onCancel,
                    enabled = !state.applying,
                    modifier = Modifier.defaultMinSize(minHeight = minTouch),
                ) {
                    Text(stringResource(R.string.change_colors_cancel))
                }
            }

            // Live preview pill
            if (state.activeChangeCount > 0 && !state.stale) {
                Surface(
                    shape = RoundedCornerShape(999.dp),
                    color = MaterialTheme.colorScheme.primaryContainer,
                ) {
                    Text(
                        text = stringResource(R.string.change_colors_previewing),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onPrimaryContainer,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                    )
                }
            }

            // Optional Voice handoff context note
            state.handoffNote?.let { note ->
                WarningCard(text = note, isError = false)
            }

            // Scope selector
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                ScopeButton(
                    label = stringResource(R.string.change_colors_scope_selected),
                    selected = state.scopeMode == ChangeModelColorsScopeMode.SELECTED,
                    enabled = (state.pinnedObjectIds.isNotEmpty() || state.selectionDrifted) && !state.applying,
                    minHeight = minTouch,
                    onClick = { onSelectScope(ChangeModelColorsScopeMode.SELECTED) },
                    modifier = Modifier.weight(1f),
                )
                ScopeButton(
                    label = stringResource(R.string.change_colors_scope_active_plate),
                    selected = state.scopeMode == ChangeModelColorsScopeMode.ACTIVE_PLATE,
                    enabled = !state.applying,
                    minHeight = minTouch,
                    onClick = { onSelectScope(ChangeModelColorsScopeMode.ACTIVE_PLATE) },
                    modifier = Modifier.weight(1f),
                )
                ScopeButton(
                    label = stringResource(R.string.change_colors_scope_project),
                    selected = state.scopeMode == ChangeModelColorsScopeMode.PROJECT,
                    enabled = !state.applying,
                    minHeight = minTouch,
                    onClick = { onSelectScope(ChangeModelColorsScopeMode.PROJECT) },
                    modifier = Modifier.weight(1f),
                )
            }

            // Selection drift chip
            if (state.selectionDrifted) {
                OutlinedButton(
                    onClick = onUpdateSelection,
                    enabled = !state.applying,
                    modifier = Modifier
                        .fillMaxWidth()
                        .defaultMinSize(minHeight = minTouch),
                ) {
                    Text(stringResource(R.string.change_colors_update_selection))
                }
            }

            // Stale / unknown outcome / error banners
            if (state.stale) {
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = MaterialTheme.colorScheme.errorContainer,
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            text = stringResource(R.string.change_colors_warning_stale),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onErrorContainer,
                            modifier = Modifier.weight(1f),
                        )
                        Spacer(Modifier.width(8.dp))
                        Button(
                            onClick = onReload,
                            modifier = Modifier.defaultMinSize(minHeight = minTouch),
                        ) {
                            Text(stringResource(R.string.change_colors_reload))
                        }
                    }
                }
            } else if (state.unknownOutcome) {
                WarningCard(text = stringResource(R.string.change_colors_unknown_outcome), isError = true)
            } else if (state.errorMessage != null) {
                WarningCard(text = state.errorMessage, isError = true)
            }

            // Quick tools bar: Swap, Auto-Match, Reset, Virtual Library
            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (state.canSwap) {
                    OutlinedButton(
                        onClick = onSwapFirstTwo,
                        enabled = !state.applying && !state.loading,
                        modifier = Modifier.defaultMinSize(minHeight = minTouch),
                    ) {
                        Text("⇄ ${stringResource(R.string.change_colors_swap)}")
                    }
                }
                OutlinedButton(
                    onClick = onAutoMatch,
                    enabled = !state.applying && !state.loading && state.rows.isNotEmpty(),
                    modifier = Modifier.defaultMinSize(minHeight = minTouch),
                ) {
                    Text(stringResource(R.string.change_colors_auto_match))
                }
                if (state.activeChangeCount > 0) {
                    OutlinedButton(
                        onClick = onReset,
                        enabled = !state.applying,
                        modifier = Modifier.defaultMinSize(minHeight = minTouch),
                    ) {
                        Text(stringResource(R.string.change_colors_reset))
                    }
                }
                if (onOpenVirtualLibrary != null) {
                    OutlinedButton(
                        onClick = onOpenVirtualLibrary,
                        enabled = !state.applying,
                        modifier = Modifier.defaultMinSize(minHeight = minTouch),
                    ) {
                        Text(stringResource(R.string.change_colors_create_virtual))
                    }
                }
            }

            HorizontalDivider()

            // Scrollable rows + inline swatch pickers
            Column(
                modifier = Modifier
                    .weight(1f, fill = false)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (state.rows.isEmpty()) {
                    Text(
                        text = stringResource(R.string.change_colors_no_colors),
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(vertical = 8.dp),
                    )
                } else {
                    val optionsById = remember(state.options) { state.options.associateBy { it.id } }
                    val physical = remember(state.options) { state.options.filter { !it.mixed } }
                    val virtual = remember(state.options) { state.options.filter { it.mixed } }

                    for (row in state.rows) {
                        val stagedDest = state.draftDestinations[row.sourceFilamentId]
                        val effectiveDestId = stagedDest ?: row.sourceFilamentId
                        val destOption = effectiveDestId?.let(optionsById::get)
                        val expanded = expandedRowKey == row.key

                        Surface(
                            shape = RoundedCornerShape(10.dp),
                            color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
                            border = if (stagedDest != null) BorderStroke(1.dp, MaterialTheme.colorScheme.primary) else null,
                        ) {
                            Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .defaultMinSize(minHeight = minTouch)
                                        .clickable(enabled = !state.applying) {
                                            expandedRowKey = if (expanded) null else row.key
                                        },
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    ColorDot(row.colorHex, size = 18.dp)
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = row.name,
                                            style = MaterialTheme.typography.bodyMedium,
                                            fontWeight = FontWeight.Medium,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        val summary = row.countsSummary()
                                        if (summary.isNotEmpty()) {
                                            Text(
                                                text = summary,
                                                style = MaterialTheme.typography.labelSmall,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            )
                                        }
                                    }
                                    Text("→", style = MaterialTheme.typography.titleMedium)
                                    ColorDot(destOption?.color ?: row.colorHex, size = 18.dp)
                                    Text(
                                        text = destOption?.name ?: stringResource(R.string.change_colors_default_unassigned),
                                        style = MaterialTheme.typography.bodySmall,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(0.85f),
                                    )
                                }

                                if (expanded) {
                                    HorizontalDivider()
                                    if (physical.isNotEmpty()) {
                                        SwatchGridSection(
                                            title = stringResource(R.string.change_colors_physical_filaments),
                                            options = physical,
                                            selectedId = effectiveDestId,
                                            enabled = !state.applying,
                                            minHeight = minTouch,
                                            onPick = { opt ->
                                                onSelectDestination(row.sourceFilamentId, opt.id)
                                                expandedRowKey = null
                                            },
                                        )
                                    }
                                    if (virtual.isNotEmpty()) {
                                        SwatchGridSection(
                                            title = stringResource(R.string.change_colors_virtual_filaments),
                                            options = virtual,
                                            selectedId = effectiveDestId,
                                            enabled = !state.applying,
                                            minHeight = minTouch,
                                            onPick = { opt ->
                                                onSelectDestination(row.sourceFilamentId, opt.id)
                                                expandedRowKey = null
                                            },
                                        )
                                    }
                                }
                            }
                        }
                    }
                }

                // Pre-apply warnings
                val w = state.warnings
                if (w.mergeConflict) {
                    WarningCard(text = stringResource(R.string.change_colors_warning_merge), isError = false)
                }
                if (w.materialMismatch) {
                    WarningCard(text = stringResource(R.string.change_colors_warning_material), isError = false)
                }
                if (w.sharedCopyInstanceCount > 0L) {
                    WarningCard(
                        text = stringResource(R.string.change_colors_warning_shared_copy, w.sharedCopyInstanceCount.toString()),
                        isError = false,
                    )
                }
                if (w.wipeTowerUntouched) {
                    WarningCard(text = stringResource(R.string.change_colors_warning_wipe_tower), isError = false)
                }
                if (w.layerEventUntouchedCount > 0L) {
                    WarningCard(
                        text = stringResource(R.string.change_colors_warning_layer_events, w.layerEventUntouchedCount.toString()),
                        isError = false,
                    )
                }
            }

            // Footer
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedButton(
                    onClick = onCancel,
                    enabled = !state.applying,
                    modifier = Modifier
                        .weight(1f)
                        .defaultMinSize(minHeight = minTouch),
                ) {
                    Text(stringResource(R.string.change_colors_cancel))
                }
                Button(
                    onClick = onApply,
                    enabled = !state.applying && !state.loading && !state.stale && state.activeChangeCount > 0,
                    modifier = Modifier
                        .weight(1f)
                        .defaultMinSize(minHeight = minTouch),
                ) {
                    Text(
                        if (state.activeChangeCount > 0) {
                            stringResource(R.string.change_colors_apply_changes, state.activeChangeCount.toString())
                        } else {
                            stringResource(R.string.change_colors_apply)
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun ScopeButton(
    label: String,
    selected: Boolean,
    enabled: Boolean,
    minHeight: Dp,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    if (selected) {
        Button(
            onClick = onClick,
            enabled = enabled,
            modifier = modifier.defaultMinSize(minHeight = minHeight),
        ) {
            Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    } else {
        OutlinedButton(
            onClick = onClick,
            enabled = enabled,
            modifier = modifier.defaultMinSize(minHeight = minHeight),
        ) {
            Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SwatchGridSection(
    title: String,
    options: List<FilamentOption>,
    selectedId: String?,
    enabled: Boolean,
    minHeight: Dp,
    onPick: (FilamentOption) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
            text = title,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            for (opt in options) {
                val selected = opt.id == selectedId
                Surface(
                    shape = RoundedCornerShape(8.dp),
                    color = if (selected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface,
                    border = BorderStroke(
                        width = if (selected) 2.dp else 1.dp,
                        color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                    ),
                    modifier = Modifier
                        .defaultMinSize(minHeight = minHeight)
                        .clickable(enabled = enabled && opt.enabled) { onPick(opt) },
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        ColorDot(opt.color, size = 14.dp)
                        val prefix = if (!opt.mixed && opt.toolId != null) "T${opt.toolId!! + 1} " else ""
                        Text(
                            text = "$prefix${opt.name}",
                            style = MaterialTheme.typography.labelMedium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ColorDot(hex: String, size: Dp) {
    val color = remember(hex) {
        val norm = ColorMath.normalizeHex(hex)?.removePrefix("#")
        val rgb = norm?.toIntOrNull(16) ?: 0xB8BEC8
        Color(0xFF000000.toInt() or rgb)
    }
    Box(
        modifier = Modifier
            .size(size)
            .clip(CircleShape)
            .background(color)
            .border(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = 0.5f), CircleShape),
    )
}

@Composable
private fun WarningCard(text: String, isError: Boolean) {
    Surface(
        shape = RoundedCornerShape(8.dp),
        color = if (isError) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.tertiaryContainer,
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.bodySmall,
            color = if (isError) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onTertiaryContainer,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 10.dp, vertical = 8.dp),
        )
    }
}
