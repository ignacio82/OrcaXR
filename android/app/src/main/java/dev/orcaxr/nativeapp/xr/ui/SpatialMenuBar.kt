package dev.orcaxr.nativeapp.xr.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.project.ProjectModel
import dev.orcaxr.nativeapp.shell.LocalActionRunner
import dev.orcaxr.nativeapp.shell.LocalCommandPalette
import dev.orcaxr.nativeapp.theme.OrcaActionGlyphs
import dev.orcaxr.nativeapp.xr.LocalXrAdapter
import dev.orcaxr.nativeapp.xr.LocalXrCapabilities

/**
 * Spatial Menu Bar for Android XR Full Space, hosted inside a Top [androidx.xr.compose.spatial.Orbiter]
 * anchored to the Center Viewport Panel (`SpatialMainPanel`).
 *
 * Hosts the five navigation destinations (`Workspace`, `Prepare`, `Preview`, `Device`, `Project`),
 * quick actions (`Save`, `Undo`, `Redo`), command palette trigger, Inspector toggle, Passthrough
 * environment toggle, spatial recenter, and return to Home Space.
 */
@Composable
fun SpatialMenuBar(
    activeArea: Int,
    onSelectArea: (Int) -> Unit,
    model: ProjectModel,
    modifier: Modifier = Modifier,
    showInspector: Boolean = true,
    onToggleInspector: () -> Unit = {},
    showPrinterMonitor: Boolean = false,
    onTogglePrinterMonitor: () -> Unit = {},
    onRecenter: () -> Unit = {}
) {
    val run = LocalActionRunner.current
    val openPalette = LocalCommandPalette.current
    val xrAdapter = LocalXrAdapter.current
    val xrCapabilities = LocalXrCapabilities.current
    val areas = listOf(
        R.string.nav_workspace,
        R.string.nav_prepare,
        R.string.nav_preview,
        R.string.nav_device,
        R.string.nav_project
    )

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = XrSpatialTokens.MinTouchTarget)
            .spatialPanel(strong = true),
        color = Color.Transparent,
        shape = RoundedCornerShape(XrSpatialTokens.CornerRadiusParent)
    ) {
        Row(
            modifier = Modifier
                .padding(horizontal = 16.dp, vertical = 6.dp)
                .fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween
        ) {
            // Navigation tabs
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                for (areaRes in areas) {
                    val isSelected = areaRes == activeArea
                    val areaName = stringResource(areaRes)
                    Box(
                        modifier = Modifier
                            .heightIn(min = XrSpatialTokens.MinTouchTarget)
                            .clip(RoundedCornerShape(XrSpatialTokens.CornerRadiusChild))
                            .spatialPanel(strong = isSelected, radius = XrSpatialTokens.CornerRadiusChild)
                            .clickable(role = Role.Tab) { onSelectArea(areaRes) }
                            .padding(horizontal = 16.dp, vertical = 8.dp)
                            .semantics { contentDescription = areaName },
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            text = areaName,
                            style = MaterialTheme.typography.titleSmall,
                            color = if (isSelected) XrSpatialTokens.ColorMintBright else XrSpatialTokens.ColorText
                        )
                    }
                }
            }

            // Quick actions & Spatial controls
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                // Save
                IconButton(
                    onClick = { run("file_save_project") },
                    enabled = !model.busy,
                    modifier = Modifier.size(XrSpatialTokens.MinTouchTarget)
                ) {
                    Icon(
                        painter = painterResource(R.drawable.ic_symbol_save),
                        contentDescription = stringResource(R.string.project_save),
                        tint = XrSpatialTokens.ColorText
                    )
                }

                // Undo
                val canUndo = model.view.undo != null && !model.busy
                IconButton(
                    onClick = { run("edit_undo") },
                    enabled = canUndo,
                    modifier = Modifier.size(XrSpatialTokens.MinTouchTarget)
                ) {
                    Icon(
                        painter = painterResource(R.drawable.ic_symbol_undo),
                        contentDescription = stringResource(R.string.project_undo),
                        tint = if (canUndo) XrSpatialTokens.ColorText else XrSpatialTokens.ColorTextDim
                    )
                }

                // Redo
                val canRedo = model.view.redo != null && !model.busy
                IconButton(
                    onClick = { run("edit_redo") },
                    enabled = canRedo,
                    modifier = Modifier.size(XrSpatialTokens.MinTouchTarget)
                ) {
                    Icon(
                        painter = painterResource(R.drawable.ic_symbol_redo),
                        contentDescription = stringResource(R.string.project_redo),
                        tint = if (canRedo) XrSpatialTokens.ColorText else XrSpatialTokens.ColorTextDim
                    )
                }

                // Search / Command Palette
                IconButton(
                    onClick = openPalette,
                    modifier = Modifier.size(XrSpatialTokens.MinTouchTarget)
                ) {
                    Icon(
                        painter = painterResource(OrcaActionGlyphs.search),
                        contentDescription = stringResource(R.string.palette_open),
                        tint = XrSpatialTokens.ColorText
                    )
                }

                // Toggle Right Spatial Inspector Panel
                IconButton(
                    onClick = onToggleInspector,
                    modifier = Modifier.size(XrSpatialTokens.MinTouchTarget)
                ) {
                    Icon(
                        painter = painterResource(R.drawable.ic_symbol_layers),
                        contentDescription = stringResource(R.string.xr_panel_inspector),
                        tint = if (showInspector) XrSpatialTokens.ColorMintBright else XrSpatialTokens.ColorTextMuted
                    )
                }

                // Toggle Floating Spatial Printer Monitor Panel
                IconButton(
                    onClick = onTogglePrinterMonitor,
                    modifier = Modifier.size(XrSpatialTokens.MinTouchTarget)
                ) {
                    Icon(
                        painter = painterResource(R.drawable.ic_symbol_videocam),
                        contentDescription = stringResource(R.string.xr_action_printer_monitor),
                        tint = if (showPrinterMonitor) XrSpatialTokens.ColorMintBright else XrSpatialTokens.ColorTextMuted
                    )
                }

                // Passthrough toggle (when supported by the XR runtime)
                if (xrCapabilities.supportsPassthroughControl) {
                    IconButton(
                        onClick = { xrAdapter?.setPassthroughEnabled(!xrCapabilities.passthroughEnabled) },
                        modifier = Modifier.size(XrSpatialTokens.MinTouchTarget)
                    ) {
                        Icon(
                            painter = painterResource(R.drawable.ic_symbol_visibility),
                            contentDescription = "Toggle Passthrough",
                            tint = if (xrCapabilities.passthroughEnabled) XrSpatialTokens.ColorMintBright else XrSpatialTokens.ColorTextMuted
                        )
                    }
                }

                // Recenter Cockpit
                IconButton(
                    onClick = onRecenter,
                    modifier = Modifier.size(XrSpatialTokens.MinTouchTarget)
                ) {
                    Icon(
                        painter = painterResource(R.drawable.ic_symbol_explore),
                        contentDescription = stringResource(R.string.xr_action_recenter),
                        tint = XrSpatialTokens.ColorMintBright
                    )
                }

                // Return to Home Space
                IconButton(
                    onClick = { xrAdapter?.requestHomeSpace() },
                    modifier = Modifier.size(XrSpatialTokens.MinTouchTarget)
                ) {
                    Icon(
                        painter = painterResource(R.drawable.ic_symbol_view_in_ar),
                        contentDescription = stringResource(R.string.xr_action_home_space),
                        tint = XrSpatialTokens.ColorMint
                    )
                }
            }
        }
    }
}
