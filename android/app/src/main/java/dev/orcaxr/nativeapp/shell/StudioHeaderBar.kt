package dev.orcaxr.nativeapp.shell

import android.content.res.Configuration
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.ai.VoiceAssistantViewModel
import dev.orcaxr.nativeapp.ai.VoiceHeaderTrigger
import dev.orcaxr.nativeapp.device.DeviceModel
import dev.orcaxr.nativeapp.project.ProjectModel
import dev.orcaxr.nativeapp.theme.LocalOrcaTheme
import dev.orcaxr.nativeapp.theme.LocalThemeSwitch
import dev.orcaxr.nativeapp.theme.OrcaActionGlyphs
import dev.orcaxr.nativeapp.theme.OrcaThemes
import dev.orcaxr.nativeapp.theme.ThemeSwitch
import dev.orcaxr.nativeapp.xr.LocalXrCapabilities

/**
 * Reserved 48 dp top utility chrome bar replacing floating TopEnd buttons, FABs,
 * and WorkspaceScreen's overloaded top row. The chrome [Surface] extends behind
 * the status bar and display cutout for edge-to-edge rendering while interactive
 * controls stay strictly clear of [windowInsets] (top status/caption bars and
 * top/horizontal display cutouts and side navigation bars). Enforces three
 * explicit width tiers measured against the inset-free usable width:
 * - `< 560 dp`: `<= 4` end slots (`CommandPalette`, `VoiceHeaderTrigger` if ready else `Save`,
 *   `ThemeSwitch` on Workspace else `Printer Monitor` on Prepare/Preview, overflow menu).
 * - `560..759 dp`: inline `Save`, `CommandPalette` (icon only), `VoiceHeaderTrigger`,
 *   `Printer Monitor` (when permitted), `ThemeSwitch`, overflow (`Undo`, `Redo`, `AI`, `MCP`, `XR`).
 * - `>= 760 dp`: promotes `Undo` and `Redo` inline, appends `⌘K` pill only when hardware
 *   keyboard is attached and `fontScale < 1.5f`.
 */
@Composable
fun StudioHeaderBar(
    area: Int,
    layout: ShellLayout,
    project: ProjectModel,
    device: DeviceModel,
    voiceModel: VoiceAssistantViewModel,
    panelCollapsed: Boolean,
    onTogglePanel: () -> Unit,
    onOpenPalette: () -> Unit,
    onRunAction: (String) -> Unit,
    onTogglePrinterDrawer: () -> Unit,
    onToggleXrSpace: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
    windowInsets: WindowInsets = WindowInsets.systemBars
        .union(WindowInsets.displayCutout)
        .only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal),
) {
    val view = project.view
    val saveAction = view.actions["file_save_project"]
    val undoAction = view.actions["edit_undo"]
    val redoAction = view.actions["edit_redo"]
    val saveLabel = saveAction?.let { ActionTexts.label(it) } ?: stringResource(R.string.project_save)
    val undoLabel = undoAction?.let { ActionTexts.label(it) } ?: stringResource(R.string.project_undo)
    val redoLabel = redoAction?.let { ActionTexts.label(it) } ?: stringResource(R.string.project_redo)
    val saveEnabled = (saveAction?.enabled ?: true) && !project.busy
    val undoEnabled = (undoAction?.enabled ?: false) && !project.busy
    val redoEnabled = (redoAction?.enabled ?: false) && !project.busy

    val voiceState by voiceModel.state.collectAsState()
    val config = LocalConfiguration.current
    val fontScale = LocalDensity.current.fontScale
    val minTouch = LocalMinimumInteractiveComponentSize.current
    val themeSwitch = LocalThemeSwitch.current
    val xrCaps = LocalXrCapabilities.current
    val hasHardwareKeyboard = config.keyboard != Configuration.KEYBOARD_NOKEYS
    val printerPermitted = area != R.string.nav_device && area != R.string.nav_project
    val isWorkspace = area == R.string.nav_workspace
    var overflowOpen by remember { mutableStateOf(false) }

    Surface(
        modifier = modifier.fillMaxWidth(),
        color = LocalOrcaTheme.current.chrome,
        contentColor = MaterialTheme.colorScheme.onSurface,
    ) {
        Column(Modifier.fillMaxWidth()) {
            BoxWithConstraints(
                Modifier
                    .fillMaxWidth()
                    .windowInsetsPadding(windowInsets),
            ) {
                val widthDp = maxWidth.value.toInt()
                val tierNarrow = widthDp < 560
                val tierWide = widthDp >= 760

                val showVoiceInline = !tierNarrow || voiceState.available
                val showSaveInline = !tierNarrow || !voiceState.available
                val showUndoRedoInline = tierWide
                val showThemeInline = !tierNarrow || isWorkspace
                val showPrinterInline = printerPermitted && (!tierNarrow || !isWorkspace)
                val showShortcutPill = tierWide && hasHardwareKeyboard && fontScale < 1.5f

                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .padding(start = 8.dp, end = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    if (layout.canCollapsePanel) {
                        val desc = stringResource(
                            if (panelCollapsed) R.string.header_expand_panel else R.string.header_collapse_panel,
                        )
                        IconButton(
                            onClick = onTogglePanel,
                            modifier = Modifier.size(minTouch),
                        ) {
                            Icon(
                                painter = painterResource(
                                    if (panelCollapsed) R.drawable.ic_symbol_chevron_right else R.drawable.ic_symbol_chevron_left,
                                ),
                                contentDescription = desc,
                            )
                        }
                    }

                    Row(
                        modifier = Modifier.weight(1f).padding(start = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = view.name,
                            style = MaterialTheme.typography.titleSmall,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        if (view.dirty) {
                            Box(
                                modifier = Modifier
                                    .size(7.dp)
                                    .clip(CircleShape)
                                    .background(MaterialTheme.colorScheme.primary),
                            )
                        }
                    }

                    if (showSaveInline) {
                        IconButton(
                            onClick = { onRunAction("file_save_project") },
                            enabled = saveEnabled,
                            modifier = Modifier.size(minTouch),
                        ) {
                            Icon(
                                painter = painterResource(
                                    OrcaActionGlyphs.actions["file_save_project"]?.icon ?: R.drawable.ic_symbol_save,
                                ),
                                contentDescription = saveLabel,
                            )
                        }
                    }

                    if (showUndoRedoInline) {
                        IconButton(
                            onClick = { onRunAction("edit_undo") },
                            enabled = undoEnabled,
                            modifier = Modifier.size(minTouch),
                        ) {
                            Icon(
                                painter = painterResource(
                                    OrcaActionGlyphs.actions["edit_undo"]?.icon ?: R.drawable.ic_symbol_undo,
                                ),
                                contentDescription = undoLabel,
                            )
                        }
                        IconButton(
                            onClick = { onRunAction("edit_redo") },
                            enabled = redoEnabled,
                            modifier = Modifier.size(minTouch),
                        ) {
                            Icon(
                                painter = painterResource(
                                    OrcaActionGlyphs.actions["edit_redo"]?.icon ?: R.drawable.ic_symbol_redo,
                                ),
                                contentDescription = redoLabel,
                            )
                        }
                    }

                    if (showShortcutPill) {
                        Surface(
                            onClick = onOpenPalette,
                            shape = MaterialTheme.shapes.small,
                            color = MaterialTheme.colorScheme.surfaceContainerHighest,
                            modifier = Modifier.heightIn(min = minTouch),
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Icon(
                                    painter = painterResource(OrcaActionGlyphs.search),
                                    contentDescription = stringResource(R.string.palette_open),
                                    modifier = Modifier.size(18.dp),
                                )
                                Text(
                                    text = stringResource(R.string.palette_keys),
                                    style = OrcaThemes.numericStyle,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    } else {
                        IconButton(
                            onClick = onOpenPalette,
                            modifier = Modifier.size(minTouch),
                        ) {
                            Icon(
                                painter = painterResource(OrcaActionGlyphs.search),
                                contentDescription = stringResource(R.string.palette_open),
                            )
                        }
                    }

                    if (showVoiceInline) {
                        VoiceHeaderTrigger(
                            model = voiceModel,
                            onOpenFullAssistant = { onRunAction("help_ai_assistant") },
                        )
                    }

                    if (showPrinterInline) {
                        Box(contentAlignment = Alignment.Center) {
                            IconButton(
                                onClick = onTogglePrinterDrawer,
                                modifier = Modifier.size(minTouch),
                            ) {
                                Icon(
                                    painter = painterResource(R.drawable.ic_symbol_videocam),
                                    contentDescription = stringResource(R.string.action_printer_show_status),
                                )
                            }
                            if (device.state.connected) {
                                Box(
                                    modifier = Modifier
                                        .align(Alignment.TopEnd)
                                        .padding(top = 10.dp, end = 10.dp)
                                        .size(8.dp)
                                        .clip(CircleShape)
                                        .background(MaterialTheme.colorScheme.primary),
                                )
                            }
                        }
                    }

                    if (showThemeInline) {
                        ThemeSwitch()
                    }

                    Box {
                        IconButton(
                            onClick = { overflowOpen = true },
                            modifier = Modifier.size(minTouch),
                        ) {
                            Icon(
                                painter = painterResource(R.drawable.ic_symbol_settings),
                                contentDescription = stringResource(R.string.header_more_actions),
                            )
                        }
                        DropdownMenu(
                            expanded = overflowOpen,
                            onDismissRequest = { overflowOpen = false },
                        ) {
                            if (!showSaveInline) {
                                DropdownMenuItem(
                                    text = { Text(saveLabel) },
                                    enabled = saveEnabled,
                                    modifier = Modifier.heightIn(min = minTouch),
                                    onClick = {
                                        overflowOpen = false
                                        onRunAction("file_save_project")
                                    },
                                )
                            }
                            if (!showUndoRedoInline) {
                                DropdownMenuItem(
                                    text = { Text(undoLabel) },
                                    enabled = undoEnabled,
                                    modifier = Modifier.heightIn(min = minTouch),
                                    onClick = {
                                        overflowOpen = false
                                        onRunAction("edit_undo")
                                    },
                                )
                                DropdownMenuItem(
                                    text = { Text(redoLabel) },
                                    enabled = redoEnabled,
                                    modifier = Modifier.heightIn(min = minTouch),
                                    onClick = {
                                        overflowOpen = false
                                        onRunAction("edit_redo")
                                    },
                                )
                            }
                            if (!showVoiceInline || voiceState.available) {
                                DropdownMenuItem(
                                    text = { Text(stringResource(R.string.help_ai_assistant)) },
                                    modifier = Modifier.heightIn(min = minTouch),
                                    onClick = {
                                        overflowOpen = false
                                        onRunAction("help_ai_assistant")
                                    },
                                )
                            }
                            if (printerPermitted && !showPrinterInline) {
                                DropdownMenuItem(
                                    text = { Text(stringResource(R.string.header_printer_monitor)) },
                                    modifier = Modifier.heightIn(min = minTouch),
                                    onClick = {
                                        overflowOpen = false
                                        onTogglePrinterDrawer()
                                    },
                                )
                            }
                            if (!showThemeInline && themeSwitch != null) {
                                val switchLabel = stringResource(
                                    if (themeSwitch.dark) R.string.theme_switch_light else R.string.theme_switch_dark,
                                )
                                DropdownMenuItem(
                                    text = { Text(switchLabel) },
                                    modifier = Modifier.heightIn(min = minTouch),
                                    onClick = {
                                        overflowOpen = false
                                        themeSwitch.toggle()
                                    },
                                )
                            }
                            DropdownMenuItem(
                                text = { Text(stringResource(R.string.help_mcp_settings)) },
                                modifier = Modifier.heightIn(min = minTouch),
                                onClick = {
                                    overflowOpen = false
                                    onRunAction("help_mcp_settings")
                                },
                            )
                            if (xrCaps.isSpatialSupported && onToggleXrSpace != null) {
                                DropdownMenuItem(
                                    text = { Text(stringResource(R.string.xr_action_full_space)) },
                                    modifier = Modifier.heightIn(min = minTouch),
                                    onClick = {
                                        overflowOpen = false
                                        onToggleXrSpace()
                                    },
                                )
                            }
                        }
                    }
                }
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        }
    }
}
