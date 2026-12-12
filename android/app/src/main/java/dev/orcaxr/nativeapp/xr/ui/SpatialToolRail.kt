package dev.orcaxr.nativeapp.xr.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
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
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.device.DeviceDisplayMode
import dev.orcaxr.nativeapp.device.DeviceModel
import dev.orcaxr.nativeapp.device.DeviceScreen
import dev.orcaxr.nativeapp.prepare.PrepareModel
import dev.orcaxr.nativeapp.prepare.PrepareScreen
import dev.orcaxr.nativeapp.preview.PreviewDisplayMode
import dev.orcaxr.nativeapp.preview.PreviewModel
import dev.orcaxr.nativeapp.preview.PreviewScreen
import dev.orcaxr.nativeapp.project.ProjectModel
import dev.orcaxr.nativeapp.project.ProjectScreen
import dev.orcaxr.nativeapp.shell.ActionTexts
import dev.orcaxr.nativeapp.shell.AppActions
import dev.orcaxr.nativeapp.shell.LocalActionRunner
import dev.orcaxr.nativeapp.theme.OrcaActionGlyphs
import dev.orcaxr.nativeapp.workspace.ActiveWorkspaceToolCard

/**
 * Spatial Left Context Dock for Android XR Full Space, hosted inside the Left
 * [androidx.xr.compose.subspace.SpatialPanel] of the curved cockpit row.
 *
 * Adapts its content to all 5 navigation areas (`Workspace`, `Prepare`, `Preview`, `Project`, `Device`)
 * while keeping active Workspace tool cards (`PaintPanel`, `MeasureCard`, `VariableLayerHeightCard`,
 * `CutToolCard`, `BrimEarsCard`, `EmbossCard`, `SvgPartCard`, `layingFlat`) off the 3D viewport.
 */
@Composable
fun SpatialLeftDock(
    activeArea: Int,
    projectModel: ProjectModel,
    prepareModel: PrepareModel,
    previewModel: PreviewModel,
    deviceModel: DeviceModel,
    onNavigateToArea: (Int) -> Unit,
    modifier: Modifier = Modifier,
    isPinned: Boolean = false,
    onTogglePin: () -> Unit = {}
) {
    val headerTitle = when (activeArea) {
        R.string.nav_prepare -> stringResource(R.string.nav_prepare)
        R.string.nav_preview -> stringResource(R.string.nav_preview)
        R.string.nav_project -> stringResource(R.string.nav_project)
        R.string.nav_device -> stringResource(R.string.nav_device)
        else -> stringResource(R.string.xr_panel_tools)
    }

    Surface(
        modifier = modifier
            .fillMaxSize()
            .spatialPanel(),
        color = Color.Transparent,
        shape = RoundedCornerShape(XrSpatialTokens.CornerRadiusParent)
    ) {
        Column(
            modifier = Modifier
                .padding(XrSpatialTokens.PanelPadding)
                .fillMaxSize()
        ) {
            // Header with area title and Pin toggle
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = headerTitle,
                    style = MaterialTheme.typography.titleMedium,
                    color = XrSpatialTokens.ColorText,
                    modifier = Modifier.semantics { heading() }
                )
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
            }

            when (activeArea) {
                R.string.nav_prepare -> {
                    CompactSpatialToolStrip(projectModel)
                    ActiveWorkspaceToolCard(projectModel, Modifier.fillMaxWidth())
                    HorizontalDivider(
                        modifier = Modifier.padding(vertical = 8.dp),
                        color = XrSpatialTokens.ColorLine
                    )
                    PrepareScreen(
                        model = prepareModel,
                        project = projectModel,
                        device = deviceModel,
                        modifier = Modifier
                            .fillMaxWidth()
                            .weight(1f)
                    )
                }

                R.string.nav_preview -> {
                    PreviewScreen(
                        model = previewModel,
                        modifier = Modifier
                            .fillMaxWidth()
                            .weight(1f),
                        bed = projectModel.view.bed,
                        project = projectModel,
                        prepare = prepareModel,
                        device = deviceModel,
                        onNavigateToArea = onNavigateToArea,
                        displayMode = PreviewDisplayMode.ControlsOnly
                    )
                }

                R.string.nav_project -> {
                    ActiveWorkspaceToolCard(projectModel, Modifier.fillMaxWidth())
                    ProjectScreen(
                        model = projectModel,
                        prepare = prepareModel,
                        modifier = Modifier
                            .fillMaxWidth()
                            .weight(1f)
                    )
                }

                R.string.nav_device -> {
                    DeviceScreen(
                        model = deviceModel,
                        modifier = Modifier
                            .fillMaxWidth()
                            .weight(1f),
                        displayMode = DeviceDisplayMode.PrintersAndDiscoveryOnly
                    )
                }

                else -> {
                    SpatialToolRailList(
                        model = projectModel,
                        modifier = Modifier
                            .fillMaxWidth()
                            .weight(1f)
                    )
                }
            }
        }
    }
}

/**
 * Standalone Spatial Tool Rail composable for direct use in Workspace mode.
 */
@Composable
fun SpatialToolRail(
    model: ProjectModel,
    modifier: Modifier = Modifier,
    isPinned: Boolean = false,
    onTogglePin: () -> Unit = {}
) {
    Surface(
        modifier = modifier
            .fillMaxSize()
            .spatialPanel(),
        color = Color.Transparent,
        shape = RoundedCornerShape(XrSpatialTokens.CornerRadiusParent)
    ) {
        Column(
            modifier = Modifier
                .padding(XrSpatialTokens.PanelPadding)
                .fillMaxHeight()
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Text(
                    text = stringResource(R.string.xr_panel_tools),
                    style = MaterialTheme.typography.titleMedium,
                    color = XrSpatialTokens.ColorText,
                    modifier = Modifier.semantics { heading() }
                )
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
            }

            SpatialToolRailList(
                model = model,
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f)
            )
        }
    }
}

@Composable
private fun CompactSpatialToolStrip(model: ProjectModel) {
    val run = LocalActionRunner.current
    val quickTools = listOf(
        "tool_move",
        "tool_rotate",
        "tool_scale",
        "tool_lay_on_face",
        "tool_cut",
        "tool_paint",
        "tool_support_paint",
        "arrange_all",
        "center_on_plate"
    )
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        for (id in quickTools) {
            val glyph = OrcaActionGlyphs.actions[id]
            val labelRes = ActionTexts.LABELS[id] ?: continue
            val label = stringResource(labelRes)
            val isTool = AppActions.isTool(id)
            val isActive = isTool && model.toolActive(id)
            val enabled = !model.busy
            IconButton(
                onClick = { run(id) },
                enabled = enabled,
                modifier = Modifier
                    .size(XrSpatialTokens.MinTouchTarget)
                    .clip(RoundedCornerShape(XrSpatialTokens.CornerRadiusChild))
                    .spatialPanel(strong = isActive, radius = XrSpatialTokens.CornerRadiusChild)
            ) {
                if (glyph != null) {
                    Icon(
                        painter = painterResource(glyph.icon),
                        contentDescription = label,
                        tint = if (isActive) XrSpatialTokens.ColorMintBright else XrSpatialTokens.ColorText
                    )
                } else {
                    Text(
                        text = label.take(2),
                        style = MaterialTheme.typography.labelMedium,
                        color = if (isActive) XrSpatialTokens.ColorMintBright else XrSpatialTokens.ColorText
                    )
                }
            }
        }
    }
}

@Composable
private fun SpatialToolRailList(
    model: ProjectModel,
    modifier: Modifier = Modifier
) {
    val run = LocalActionRunner.current
    Column(
        modifier = modifier.verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        ActiveWorkspaceToolCard(model, Modifier.fillMaxWidth())

        ToolGroupSection(
            title = stringResource(R.string.xr_rail_group_transform),
            actionIds = listOf(
                "tool_move",
                "tool_rotate",
                "tool_scale",
                "tool_lay_on_face",
                "tool_face_detector",
                "tool_cut",
                "tool_measure",
                "tool_assembly"
            ),
            model = model,
            onAction = run
        )

        ToolGroupSection(
            title = stringResource(R.string.xr_rail_group_paint),
            actionIds = listOf(
                "model_remap_colors",
                "tool_paint",
                "tool_support_paint",
                "tool_seam_paint",
                "tool_fuzzy_skin",
                "tool_smart_paint",
                "tool_smart_paint_image"
            ),
            model = model,
            onAction = run
        )

        ToolGroupSection(
            title = stringResource(R.string.xr_rail_group_mesh),
            actionIds = listOf(
                "variable_layer_height",
                "simplify_model",
                "repair_model",
                "split_to_objects",
                "split_to_parts",
                "mesh_boolean_union",
                "mesh_boolean_subtract",
                "mesh_boolean_intersection",
                "add_emboss",
                "tool_svg",
                "add_magnet",
                "tool_brim_ears"
            ),
            model = model,
            onAction = run
        )

        ToolGroupSection(
            title = stringResource(R.string.xr_rail_group_plate),
            actionIds = listOf(
                "arrange_all",
                "drop_to_bed",
                "center_on_plate",
                "scale_to_fit_volume",
                "auto_place_wipe",
                "delete_models"
            ),
            model = model,
            onAction = run
        )
    }
}

@Composable
private fun ToolGroupSection(
    title: String,
    actionIds: List<String>,
    model: ProjectModel,
    onAction: (String) -> Unit
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Text(
            text = title,
            style = MaterialTheme.typography.labelMedium,
            color = XrSpatialTokens.ColorMint,
            modifier = Modifier.padding(horizontal = 4.dp, vertical = 2.dp)
        )

        for (id in actionIds) {
            val glyph = OrcaActionGlyphs.actions[id]
            val labelRes = ActionTexts.LABELS[id] ?: continue
            val label = stringResource(labelRes)
            val isTool = AppActions.isTool(id)
            val isActive = isTool && model.toolActive(id)
            val enabled = !model.busy

            SpatialToolButton(
                label = label,
                iconRes = glyph?.icon,
                isActive = isActive,
                enabled = enabled,
                onClick = { onAction(id) }
            )
        }
    }
}

@Composable
private fun SpatialToolButton(
    label: String,
    iconRes: Int?,
    isActive: Boolean,
    enabled: Boolean,
    onClick: () -> Unit
) {
    val contentColor = when {
        !enabled -> XrSpatialTokens.ColorTextDim
        isActive -> XrSpatialTokens.ColorMintBright
        else -> XrSpatialTokens.ColorText
    }

    Box(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = XrSpatialTokens.MinTouchTarget)
            .clip(RoundedCornerShape(XrSpatialTokens.CornerRadiusChild))
            .spatialPanel(strong = isActive, radius = XrSpatialTokens.CornerRadiusChild)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 8.dp)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.CenterStart
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            if (iconRes != null) {
                Icon(
                    painter = painterResource(iconRes),
                    contentDescription = null,
                    tint = contentColor,
                    modifier = Modifier.size(24.dp)
                )
            }
            Text(
                text = label,
                style = MaterialTheme.typography.bodyMedium,
                color = contentColor
            )
        }
    }
}
