package dev.orcaxr.nativeapp.xr.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import androidx.xr.compose.spatial.Orbiter
import androidx.xr.compose.spatial.OrbiterPosition
import androidx.xr.compose.spatial.SpatialElevationLevel
import androidx.xr.compose.spatial.Subspace
import androidx.xr.compose.subspace.SpatialCurvedRow
import androidx.xr.compose.subspace.SpatialMainPanel
import androidx.xr.compose.subspace.SpatialPanel
import androidx.xr.compose.subspace.layout.ResizePolicy
import androidx.xr.compose.subspace.layout.SpatialAlignment
import androidx.xr.compose.subspace.layout.SpatialArrangement
import androidx.xr.compose.subspace.layout.SubspaceModifier
import androidx.xr.compose.subspace.layout.movable
import androidx.xr.compose.subspace.layout.requiredHeight
import androidx.xr.compose.subspace.layout.requiredSizeIn
import androidx.xr.compose.subspace.layout.requiredWidth
import androidx.xr.compose.subspace.layout.resizable
import androidx.xr.compose.unit.DpVolumeOffset
import androidx.xr.compose.unit.DpVolumeSize
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.device.DeviceDisplayMode
import dev.orcaxr.nativeapp.device.DeviceModel
import dev.orcaxr.nativeapp.device.DeviceScreen
import dev.orcaxr.nativeapp.prepare.PrepareModel
import dev.orcaxr.nativeapp.preview.PreviewDisplayMode
import dev.orcaxr.nativeapp.preview.PreviewModel
import dev.orcaxr.nativeapp.preview.PreviewScreen
import dev.orcaxr.nativeapp.project.ProjectModel
import dev.orcaxr.nativeapp.theme.OrcaTheme
import dev.orcaxr.nativeapp.workspace.WorkspaceChromeMode
import dev.orcaxr.nativeapp.workspace.WorkspaceScreen

@Composable
private fun SpatialDarkSurface(content: @Composable () -> Unit) {
    OrcaTheme(dark = true) {
        CompositionLocalProvider(
            LocalMinimumInteractiveComponentSize provides XrSpatialTokens.MinTouchTarget,
            content = content,
        )
    }
}

/**
 * Multi-Panel Spatial Cockpit for Android XR Full Space (`androidx.xr.compose`).
 *
 * Arranges the slicer into three non-overlapping spatial panels along a curved 3D arc
 * ([SpatialCurvedRow], `curveRadius = 825.dp`, `spacedBy = 20.dp`) with Top and Bottom
 * [Orbiter]s anchored to the Center Viewport (`SpatialMainPanel`):
 * 1. Top [Orbiter]: [SpatialMenuBar] floating above the Center Viewport at `SpatialElevationLevel.Level2`.
 * 2. Left [SpatialPanel]: [SpatialLeftDock] (wrapping [SpatialToolRail]) hosting area-specific tools and controls (`Workspace`,
 *    `Prepare`, `Preview`, `Project`, `Device`) plus active contextual tool parameter cards.
 * 3. Center [SpatialMainPanel]: The Activity's main window hosting the 3D Filament build plate
 *    ([WorkspaceScreen] in `SpatialViewport` mode), 3D G-code toolpath ([PreviewScreen] in
 *    `ViewportOnly` mode), or active printer dashboard ([DeviceScreen] in `ActivePrinterOnly` mode),
 *    preserving the `SurfaceView` and all root dialogs across Home/Full Space transitions.
 * 4. Right [SpatialPanel]: [SpatialInspector] hosting Plates, Object Hierarchy, Filaments, and
 *    Scoped Settings.
 * 5. Bottom [Orbiter]: [SpatialPreviewScrubber] in Preview mode or [SpatialViewportHudBar] in
 *    Workspace/Prepare/Project modes.
 */
@Composable
fun SpatialCockpit(
    activeArea: Int,
    onSelectArea: (Int) -> Unit,
    projectModel: ProjectModel,
    prepareModel: PrepareModel,
    previewModel: PreviewModel,
    deviceModel: DeviceModel,
    modifier: Modifier = Modifier,
    telemetryHost: dev.orcaxr.nativeapp.mcp.RendererTelemetryHost? = null,
    overlayContent: (@Composable () -> Unit)? = null,
    modalSheet: (@Composable () -> Unit)? = null
) {
    val density = LocalDensity.current
    var isToolRailPinned by rememberSaveable { mutableStateOf(false) }
    var isViewportPinned by rememberSaveable { mutableStateOf(false) }
    var isInspectorPinned by rememberSaveable { mutableStateOf(false) }
    var isScrubberPinned by rememberSaveable { mutableStateOf(false) }
    var isPrinterMonitorPinned by rememberSaveable { mutableStateOf(false) }
    var showInspector by rememberSaveable { mutableStateOf(true) }
    androidx.compose.runtime.LaunchedEffect(projectModel.changeModelColors.isOpen) {
        if (projectModel.changeModelColors.isOpen) showInspector = true
    }
    var showPrinterMonitor by rememberSaveable { mutableStateOf(false) }
    var showTabletopPreview by rememberSaveable { mutableStateOf(false) }
    var recenterEpoch by rememberSaveable { mutableIntStateOf(0) }

    val defaultLeftWidth = if (activeArea == R.string.nav_project) {
        XrSpatialTokens.LeftDockProjectWidth
    } else {
        XrSpatialTokens.LeftDockWidth
    }
    var leftWidth by remember(recenterEpoch, activeArea == R.string.nav_project) {
        mutableStateOf(defaultLeftWidth)
    }
    var leftHeight by remember(recenterEpoch) {
        mutableStateOf(XrSpatialTokens.CockpitPanelHeight)
    }
    var centerWidth by remember(recenterEpoch) {
        mutableStateOf(XrSpatialTokens.CenterViewportWidth)
    }
    var centerHeight by remember(recenterEpoch) {
        mutableStateOf(XrSpatialTokens.CockpitPanelHeight)
    }
    var rightWidth by remember(recenterEpoch) {
        mutableStateOf(XrSpatialTokens.RightInspectorWidth)
    }
    var rightHeight by remember(recenterEpoch) {
        mutableStateOf(XrSpatialTokens.CockpitPanelHeight)
    }
    var monitorWidth by remember(recenterEpoch) {
        mutableStateOf(SpatialPrinterMonitorLayout.DefaultWidth)
    }
    var monitorHeight by remember(recenterEpoch) {
        mutableStateOf(SpatialPrinterMonitorLayout.DefaultHeight)
    }

    val onRecenter = {
        isToolRailPinned = false
        isViewportPinned = false
        isInspectorPinned = false
        isScrubberPinned = false
        isPrinterMonitorPinned = false
        showInspector = true
        recenterEpoch += 1
    }

    // Tear down Live Twin session & GPU buffers immediately when leaving the Device area in XR.
    androidx.compose.runtime.LaunchedEffect(activeArea) {
        if (activeArea != R.string.nav_device && deviceModel.liveTwin.active) {
            deviceModel.closeLiveTwin()
        }
    }

    // Center Stage content rendered in the Activity's main composition (hosted in 3D by SpatialMainPanel)
    SpatialDarkSurface {
        Box(
            modifier = modifier
                .fillMaxSize()
                .background(XrSpatialTokens.ColorBgDeep)
        ) {
        when (activeArea) {
            R.string.nav_preview -> {
                PreviewScreen(
                    model = previewModel,
                    modifier = Modifier.fillMaxSize(),
                    bed = projectModel.view.bed,
                    project = projectModel,
                    prepare = prepareModel,
                    device = deviceModel,
                    onNavigateToArea = onSelectArea,
                    displayMode = PreviewDisplayMode.ViewportOnly
                )
            }

            R.string.nav_device -> {
                if (deviceModel.liveTwin.active) {
                    dev.orcaxr.nativeapp.preview.ToolpathViewport(
                        model = previewModel,
                        bed = projectModel.view.bed,
                        modifier = Modifier.fillMaxSize(),
                        mode = dev.orcaxr.nativeapp.preview.ToolpathViewportMode.LiveTwin,
                        device = deviceModel,
                        renderActive = true,
                        telemetrySlot = telemetryHost?.liveTwin,
                        isXrSurface = true,
                    )
                } else {
                    DeviceScreen(
                        model = deviceModel,
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(top = 12.dp, bottom = 12.dp),
                        displayMode = DeviceDisplayMode.ActivePrinterOnly
                    )
                }
            }

            else -> {
                WorkspaceScreen(
                    model = projectModel,
                    modifier = Modifier.fillMaxSize(),
                    chromeMode = WorkspaceChromeMode.SpatialViewport
                )
            }
        }

        if (overlayContent != null) {
            overlayContent()
        }

        if (modalSheet != null) {
            Box(
                modifier = Modifier
                    .align(Alignment.Center)
                    .padding(24.dp)
            ) {
                modalSheet()
            }
        }
    }
    }

    // Top Menu Bar Orbiter anchored above the Center SpatialMainPanel
    Orbiter(
        position = OrbiterPosition.TopCenter(
            offset = DpVolumeOffset(
                x = 0.dp,
                y = XrSpatialTokens.OrbiterEdgeOffset,
                z = SpatialElevationLevel.Level2
            )
        )
    ) {
        SpatialDarkSurface {
            SpatialMenuBar(
                activeArea = activeArea,
                onSelectArea = onSelectArea,
                model = projectModel,
                modifier = Modifier.widthIn(min = 760.dp, max = 960.dp),
                showInspector = showInspector,
                onToggleInspector = { showInspector = !showInspector },
                showPrinterMonitor = showPrinterMonitor,
                onTogglePrinterMonitor = { showPrinterMonitor = !showPrinterMonitor },
                onRecenter = onRecenter
            )
        }
    }

    // Bottom Scrubber / Viewport Camera HUD Orbiter anchored below the Center SpatialMainPanel
    if (activeArea != R.string.nav_device || deviceModel.liveTwin.active) {
        Orbiter(
            position = OrbiterPosition.BottomCenter(
                offset = DpVolumeOffset(
                    x = 0.dp,
                    y = -XrSpatialTokens.OrbiterEdgeOffset,
                    z = SpatialElevationLevel.Level2
                )
            )
        ) {
            SpatialDarkSurface {
                if (activeArea == R.string.nav_device && deviceModel.liveTwin.active) {
                    dev.orcaxr.nativeapp.device.LiveTwinPanel(
                        state = deviceModel.liveTwin,
                        canPauseAtLayer = deviceModel.state.hasPauseAtLayer,
                        onSelectCameraMode = deviceModel::setLiveTwinCameraMode,
                        onScrubLayer = deviceModel::scrubLiveTwinLayer,
                        onReturnToLive = deviceModel::returnLiveTwinToLive,
                        onPauseAfterLayer = { layer -> deviceModel.setPauseAfterLayer(layer.toLong()) },
                        onSkipPiece = { pieceName -> deviceModel.requestExcludeObject(pieceName) },
                        onDismissPiece = deviceModel::dismissSelectedLiveTwinPiece,
                        onCloseLiveTwin = deviceModel::closeLiveTwin,
                        modifier = Modifier.widthIn(min = 560.dp, max = 760.dp),
                    )
                } else if (activeArea == R.string.nav_preview) {
                    SpatialPreviewScrubber(
                        model = previewModel,
                        modifier = Modifier.widthIn(min = 560.dp, max = 760.dp),
                        isPinned = isScrubberPinned,
                        onTogglePin = { isScrubberPinned = !isScrubberPinned },
                        showTabletopPreview = showTabletopPreview,
                        onToggleTabletopPreview = { showTabletopPreview = !showTabletopPreview }
                    )
                } else {
                    SpatialViewportHudBar(
                        model = projectModel,
                        showTabletopPreview = showTabletopPreview,
                        onToggleTabletopPreview = { showTabletopPreview = !showTabletopPreview }
                    )
                }
            }
        }
    }

    // 3D Multi-Panel Subspace Cockpit
    Subspace(
        modifier = SubspaceModifier.requiredSizeIn(
            minWidth = 1800.dp,
            maxWidth = 3400.dp,
            minHeight = 640.dp,
            maxHeight = 1200.dp
        )
    ) {
        key(recenterEpoch) {
            SpatialCurvedRow(
                curveRadius = XrSpatialTokens.CockpitCurveRadius,
                verticalAlignment = SpatialAlignment.CenterVertically,
                horizontalArrangement = SpatialArrangement.spacedBy(XrSpatialTokens.CockpitPanelSpacing)
            ) {
                // 1. Left Context Dock SpatialPanel
                SpatialPanel(
                    modifier = SubspaceModifier
                        .requiredWidth(leftWidth)
                        .requiredHeight(leftHeight)
                        .movable(enabled = !isToolRailPinned)
                        .resizable(
                            enabled = !isToolRailPinned,
                            minimumSize = DpVolumeSize(300.dp, 460.dp, 0.dp),
                            maximumSize = DpVolumeSize(560.dp, 900.dp, 0.dp),
                            maintainAspectRatio = false,
                            resizePolicy = ResizePolicy.custom { event ->
                                with(density) {
                                    leftWidth = event.size.width.toDp().coerceIn(300.dp, 560.dp)
                                    leftHeight = event.size.height.toDp().coerceIn(460.dp, 900.dp)
                                }
                            }
                        )
                ) {
                    SpatialDarkSurface {
                        SpatialLeftDock(
                            activeArea = activeArea,
                            projectModel = projectModel,
                            prepareModel = prepareModel,
                            previewModel = previewModel,
                            deviceModel = deviceModel,
                            onNavigateToArea = onSelectArea,
                            isPinned = isToolRailPinned,
                            onTogglePin = { isToolRailPinned = !isToolRailPinned }
                        )
                    }
                }

                // 2. Center Viewport Stage SpatialMainPanel (hosts the Activity's main composition)
                SpatialMainPanel(
                    modifier = SubspaceModifier
                        .requiredWidth(centerWidth)
                        .requiredHeight(centerHeight)
                        .movable(enabled = !isViewportPinned)
                        .resizable(
                            enabled = !isViewportPinned,
                            minimumSize = DpVolumeSize(640.dp, 480.dp, 0.dp),
                            maximumSize = DpVolumeSize(1400.dp, 960.dp, 0.dp),
                            maintainAspectRatio = false,
                            resizePolicy = ResizePolicy.custom { event ->
                                with(density) {
                                    centerWidth = event.size.width.toDp().coerceIn(640.dp, 1400.dp)
                                    centerHeight = event.size.height.toDp().coerceIn(480.dp, 960.dp)
                                }
                            }
                        )
                )

                // 3. Right Inspector SpatialPanel
                if (showInspector) {
                    SpatialPanel(
                        modifier = SubspaceModifier
                            .requiredWidth(rightWidth)
                            .requiredHeight(rightHeight)
                            .movable(enabled = !isInspectorPinned)
                            .resizable(
                                enabled = !isInspectorPinned,
                                minimumSize = DpVolumeSize(320.dp, 460.dp, 0.dp),
                                maximumSize = DpVolumeSize(560.dp, 900.dp, 0.dp),
                                maintainAspectRatio = false,
                                resizePolicy = ResizePolicy.custom { event ->
                                    with(density) {
                                        rightWidth = event.size.width.toDp().coerceIn(320.dp, 560.dp)
                                        rightHeight = event.size.height.toDp().coerceIn(460.dp, 900.dp)
                                    }
                                }
                            )
                    ) {
                        SpatialDarkSurface {
                            SpatialInspector(
                                model = projectModel,
                                isPinned = isInspectorPinned,
                                onTogglePin = { isInspectorPinned = !isInspectorPinned },
                                onClose = { showInspector = false }
                            )
                        }
                    }
                }

                // 4. Floating Spatial Printer Monitor Panel (live camera + telemetry + job controls)
                if (showPrinterMonitor) {
                    SpatialPanel(
                        modifier = SubspaceModifier
                            .requiredWidth(monitorWidth)
                            .requiredHeight(monitorHeight)
                            .movable(enabled = !isPrinterMonitorPinned)
                            .resizable(
                                enabled = !isPrinterMonitorPinned,
                                minimumSize = DpVolumeSize(
                                    SpatialPrinterMonitorLayout.MinWidth,
                                    SpatialPrinterMonitorLayout.MinHeight,
                                    0.dp,
                                ),
                                maximumSize = DpVolumeSize(
                                    SpatialPrinterMonitorLayout.MaxWidth,
                                    SpatialPrinterMonitorLayout.MaxHeight,
                                    0.dp,
                                ),
                                maintainAspectRatio = false,
                                resizePolicy = ResizePolicy.custom { event ->
                                    with(density) {
                                        monitorWidth = event.size.width.toDp().coerceIn(
                                            SpatialPrinterMonitorLayout.MinWidth,
                                            SpatialPrinterMonitorLayout.MaxWidth,
                                        )
                                        monitorHeight = event.size.height.toDp().coerceIn(
                                            SpatialPrinterMonitorLayout.MinHeight,
                                            SpatialPrinterMonitorLayout.MaxHeight,
                                        )
                                    }
                                }
                            )
                    ) {
                        SpatialDarkSurface {
                            SpatialPrinterMonitor(
                                model = deviceModel,
                                onClose = { showPrinterMonitor = false },
                                isPinned = isPrinterMonitorPinned,
                                onTogglePin = { isPrinterMonitorPinned = !isPrinterMonitorPinned },
                            )
                        }
                    }
                }

                // 5. True 1:1 Physical-Scale Tabletop Preview Control Badge (360×96 dp)
                if (showTabletopPreview) {
                    SpatialPanel(
                        modifier = SubspaceModifier
                            .requiredWidth(SpatialTabletopLayout.BadgeWidth)
                            .requiredHeight(SpatialTabletopLayout.BadgeHeight)
                            .movable(enabled = true)
                    ) {
                        SpatialDarkSurface {
                            SpatialTabletopPreview(
                                model = projectModel,
                                onClose = { showTabletopPreview = false },
                                liveTwinActive = deviceModel.liveTwin.active,
                            )
                        }
                    }
                }
            }
        }
    }
}
