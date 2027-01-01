package dev.orcaxr.nativeapp.shell

import android.content.res.Configuration
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.movableContentOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import dev.orcaxr.core.Diagnostics
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.ai.VoiceActivePill
import dev.orcaxr.nativeapp.ai.VoiceAssistantViewModel
import dev.orcaxr.nativeapp.device.CameraTab
import dev.orcaxr.nativeapp.device.DeviceModel
import dev.orcaxr.nativeapp.device.DeviceScreen
import dev.orcaxr.nativeapp.device.WorkspacePrinterDrawer
import dev.orcaxr.nativeapp.exports.DiagnosticsLog
import dev.orcaxr.nativeapp.mcp.McpShellLayoutSnapshot
import dev.orcaxr.nativeapp.mcp.RendererTelemetryHost
import dev.orcaxr.nativeapp.prepare.PrepareModel
import dev.orcaxr.nativeapp.prepare.PrepareScreen
import dev.orcaxr.nativeapp.preview.PreviewDisplayMode
import dev.orcaxr.nativeapp.preview.PreviewModel
import dev.orcaxr.nativeapp.preview.PreviewScreen
import dev.orcaxr.nativeapp.preview.ToolpathViewport
import dev.orcaxr.nativeapp.preview.ToolpathViewportMode
import dev.orcaxr.nativeapp.project.ChangeModelColorsSheet
import dev.orcaxr.nativeapp.project.ProjectModel
import dev.orcaxr.nativeapp.project.ProjectScreen
import dev.orcaxr.nativeapp.workspace.WorkspaceChromeMode
import dev.orcaxr.nativeapp.workspace.WorkspaceScreen
import java.util.Locale

/**
 * Extracted 2D/foldable root shell orchestrating:
 * - Reserved 48 dp [StudioHeaderBar]
 * - Single invariant `WorkWithPrinterDrawer` host (never branching above it)
 * - Hoisted `movableContentOf` slots (`sidePanelSlot`, `workspaceViewport`, `previewViewport`, `cameraViewport`)
 * - Tabletop & stacked-Preview IME occlusion with zero `SwapChain` teardown or touch pass-through
 * - In-window `OverlaySlot` hosting [WorkspacePrinterDrawer] and [VoiceActivePill]
 * - Debug [FoldPostureSource] root override wrapper for deterministic instrumented posture tests.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun StudioShell(
    destinations: List<ShellDestination>,
    area: Int,
    onSelectArea: (Int) -> Unit,
    ready: Boolean,
    startupStateText: Int,
    posture: FoldingPosture,
    project: ProjectModel,
    prepare: PrepareModel,
    preview: PreviewModel,
    device: DeviceModel,
    voiceModel: VoiceAssistantViewModel,
    telemetryHost: RendererTelemetryHost,
    printerDrawerOpen: Boolean,
    onSetPrinterDrawerOpen: (Boolean) -> Unit,
    snackbar: SnackbarHostState,
    onOpenPalette: () -> Unit,
    onRunAction: (String) -> Unit,
    onToggleXrSpace: (() -> Unit)?,
    onLayoutChanged: (FoldingPosture, McpShellLayoutSnapshot) -> Unit,
    modifier: Modifier = Modifier,
) {
    val debugOverride by FoldPostureSource.override.collectAsState()
    val undoLabel = stringResource(R.string.project_undo)
    LaunchedEffect(project.changeModelColorsUndoToken) {
        if (project.changeModelColorsUndoToken > 0) {
            val text = project.message ?: return@LaunchedEffect
            val result = snackbar.showSnackbar(message = text, actionLabel = undoLabel)
            if (result == SnackbarResult.ActionPerformed) {
                project.undo()
            }
        }
    }
    val baseDensity = LocalDensity.current
    val baseConfig = LocalConfiguration.current
    val baseDirection = LocalLayoutDirection.current

    val effectiveDensity = remember(baseDensity, debugOverride?.fontScale) {
        val fs = debugOverride?.fontScale
        if (fs != null) Density(baseDensity.density, fs) else baseDensity
    }
    val effectiveDirection = debugOverride?.layoutDirection ?: baseDirection
    val effectiveConfig = remember(baseConfig, debugOverride?.fontScale, debugOverride?.localeTag) {
        val fs = debugOverride?.fontScale
        val tag = debugOverride?.localeTag
        if (fs == null && tag == null) {
            baseConfig
        } else {
            Configuration(baseConfig).apply {
                if (fs != null) fontScale = fs
                if (tag != null) setLocale(Locale.forLanguageTag(tag))
            }
        }
    }

    CompositionLocalProvider(
        LocalDensity provides effectiveDensity,
        LocalLayoutDirection provides effectiveDirection,
        LocalConfiguration provides effectiveConfig,
    ) {
        val rootMod = modifier
            .let { m ->
                val w = debugOverride?.windowWidthDp
                val h = debugOverride?.windowHeightDp
                when {
                    w != null && h != null -> m.width(w.dp).height(h.dp)
                    w != null -> m.width(w.dp).fillMaxHeight()
                    h != null -> m.fillMaxWidth().height(h.dp)
                    else -> m.fillMaxSize()
                }
            }
        BoxWithConstraints(rootMod) {
            val density = LocalDensity.current
            val widthDp = debugOverride?.windowWidthDp ?: maxWidth.value.toInt()
            val heightDp = debugOverride?.windowHeightDp ?: maxHeight.value.toInt()
            val isRtl = LocalLayoutDirection.current == LayoutDirection.Rtl
            val imeVisible = debugOverride?.imeVisible ?: WindowInsets.isImeVisible

            val systemAndCutout = WindowInsets.systemBars.union(WindowInsets.displayCutout)
            val statusCutoutTopDp = with(density) {
                systemAndCutout.getTop(this).toDp().value.toInt()
            }
            val leftInsetDp = debugOverride?.leftInsetDp ?: with(density) { systemAndCutout.getLeft(this, LayoutDirection.Ltr).toDp().value.toInt() }
            val rightInsetDp = debugOverride?.rightInsetDp ?: with(density) { systemAndCutout.getRight(this, LayoutDirection.Ltr).toDp().value.toInt() }
            val topInsetDp = debugOverride?.topInsetDp ?: (statusCutoutTopDp + 48)
            val bottomNavInsetDp = with(density) { systemAndCutout.getBottom(this).toDp().value.toInt() }
            val bottomInsetDp = debugOverride?.bottomInsetDp ?: (bottomNavInsetDp + 64)

            var panelCollapsed by rememberSaveable { mutableStateOf(false) }
            LaunchedEffect(posture) {
                if (posture != FoldingPosture.FlatUnfolded) panelCollapsed = false
            }

            val shellArea = when (area) {
                R.string.nav_prepare -> ShellArea.Prepare
                R.string.nav_preview -> ShellArea.Preview
                R.string.nav_device -> ShellArea.Device
                R.string.nav_project -> ShellArea.Project
                else -> ShellArea.Workspace
            }
            val liveTwinActive = device.liveTwin.active
            val layout = remember(
                widthDp, heightDp, shellArea, posture, panelCollapsed,
                leftInsetDp, rightInsetDp, topInsetDp, bottomInsetDp, isRtl, density.fontScale,
                liveTwinActive,
            ) {
                ShellLayout.of(
                    widthDp = widthDp,
                    area = shellArea,
                    posture = posture,
                    heightDp = heightDp,
                    panelCollapsed = panelCollapsed,
                    leftInsetDp = leftInsetDp,
                    rightInsetDp = rightInsetDp,
                    topInsetDp = topInsetDp,
                    bottomInsetDp = bottomInsetDp,
                    isRtl = isRtl,
                    fontScale = density.fontScale,
                    liveTwinActive = liveTwinActive,
                )
            }

            SideEffect {
                onLayoutChanged(
                    posture,
                    McpShellLayoutSnapshot(
                        windowWDp = widthDp,
                        windowHDp = heightDp,
                        nav = if (layout.navigation == Navigation.Bar) "bar" else "rail",
                        panelWDp = layout.panelWidthDp,
                        viewport = layout.viewport?.name?.lowercase(),
                        hingeDp = layout.hingeSpacerDp,
                    ),
                )
            }

            LaunchedEffect(posture, layout.navigation, layout.splitOrientation, layout.panelWidthDp) {
                DiagnosticsLog.record(
                    Diagnostics.Level.INFO,
                    "shell",
                    "posture=${posture.telemetryName} nav=${layout.navigation} split=${layout.splitOrientation} panel=${layout.panelWidthDp}dp",
                )
            }

            val voiceState by voiceModel.state.collectAsState()
            LaunchedEffect(voiceState.active, widthDp) {
                if (voiceState.active && widthDp < 600 && printerDrawerOpen) {
                    onSetPrinterDrawerOpen(false)
                }
            }

            val saveableHolder = rememberSaveableStateHolder()

            // Hoisted movable GPU viewport slots: survive FlatUnfolded <-> Book <-> Tabletop <-> Drawer.
            val workspaceViewport = remember(project, telemetryHost) {
                movableContentOf<WorkspaceSlotArgs> { args ->
                    WorkspaceScreen(
                        model = project,
                        modifier = args.modifier,
                        chromeMode = args.chromeMode,
                        renderActive = args.renderActive,
                        telemetrySlot = telemetryHost.workspace,
                        verticalHingeDp = args.verticalHingeDp,
                        horizontalHingeDp = args.horizontalHingeDp,
                    )
                }
            }
            val toolpathViewport = remember(preview, project, device, telemetryHost) {
                movableContentOf<Modifier, Boolean, ToolpathViewportMode> { mod, renderActive, mode ->
                    ToolpathViewport(
                        model = preview,
                        bed = project.view.bed,
                        modifier = mod,
                        mode = mode,
                        device = if (mode == ToolpathViewportMode.LiveTwin) device else null,
                        renderActive = renderActive,
                        telemetrySlot = if (mode == ToolpathViewportMode.LiveTwin) telemetryHost.liveTwin else telemetryHost.preview,
                        showDualPaneCornerChip = mode == ToolpathViewportMode.Preview,
                    )
                }
            }
            val cameraViewport = remember(device) {
                movableContentOf<Modifier, Boolean> { mod, renderActive ->
                    Box(mod.padding(16.dp)) {
                        CameraTab(model = device, renderActive = renderActive)
                    }
                }
            }

            // Hoisted movable side-panel slot wrapped in SaveableStateHolder to retain scroll & warnings across postures/collapse.
            val sidePanelSlot = remember(project, prepare, preview, device) {
                movableContentOf<Modifier, Int, ShellLayout> { mod, activeArea, currentLayout ->
                    saveableHolder.SaveableStateProvider(key = activeArea) {
                        Box(mod) {
                            if (project.changeModelColors.isOpen && currentLayout.panelWidthDp > 0) {
                                ChangeModelColorsSheet(
                                    state = project.changeModelColors,
                                    onSelectScope = project::selectChangeColorsScope,
                                    onUpdateSelection = project::updateChangeColorsSelection,
                                    onReload = project::reloadChangeColorsAfterStale,
                                    onSelectDestination = project::setChangeColorsDestination,
                                    onSwapFirstTwo = project::swapChangeColorsFirstTwo,
                                    onAutoMatch = project::autoMatchChangeColors,
                                    onReset = project::resetChangeColorsDraft,
                                    onApply = project::applyChangeModelColors,
                                    onCancel = project::closeChangeModelColors,
                                    modifier = Modifier.fillMaxSize().padding(8.dp),
                                )
                            } else {
                            when (activeArea) {
                                R.string.nav_prepare -> PrepareScreen(
                                    model = prepare,
                                    project = project,
                                    device = device,
                                    modifier = Modifier.fillMaxSize(),
                                    useTwoColumnControls = currentLayout.useTwoColumnControls,
                                )
                                R.string.nav_preview -> PreviewScreen(
                                    model = preview,
                                    modifier = Modifier.fillMaxSize(),
                                    bed = project.view.bed,
                                    project = project,
                                    prepare = prepare,
                                    device = device,
                                    onNavigateToArea = onSelectArea,
                                    displayMode = PreviewDisplayMode.ControlsOnly,
                                    showLayerSliders = true,
                                    useTwoColumnControls = currentLayout.useTwoColumnControls,
                                )
                                R.string.nav_device -> DeviceScreen(
                                    model = device,
                                    modifier = Modifier.fillMaxSize(),
                                    cameraPaneActive = currentLayout.viewport == Viewport.Camera,
                                    liveTwinPaneActive = device.liveTwin.active,
                                )
                                R.string.nav_project -> ProjectScreen(
                                    model = project,
                                    prepare = prepare,
                                    modifier = Modifier.fillMaxSize(),
                                )
                            }
                            }
                        }
                    }
                }
            }

            Scaffold(
                topBar = {
                    if (ready) {
                        StudioHeaderBar(
                            area = area,
                            layout = layout,
                            project = project,
                            device = device,
                            voiceModel = voiceModel,
                            panelCollapsed = panelCollapsed,
                            onTogglePanel = { panelCollapsed = !panelCollapsed },
                            onOpenPalette = onOpenPalette,
                            onRunAction = onRunAction,
                            onTogglePrinterDrawer = { onSetPrinterDrawerOpen(!printerDrawerOpen) },
                            onToggleXrSpace = onToggleXrSpace,
                        )
                    }
                },
                bottomBar = {
                    if (ready && layout.navigation == Navigation.Bar) {
                        ShellBar(
                            destinations = destinations,
                            selected = area,
                            onSelect = onSelectArea,
                            verticalHingeDp = layout.verticalHingeDp,
                        )
                    }
                },
                snackbarHost = { SnackbarHost(snackbar) },
                contentWindowInsets = WindowInsets.safeDrawing,
            ) { scaffolded ->
                val contentMod = Modifier
                    .fillMaxSize()
                    .padding(scaffolded)
                    .consumeWindowInsets(scaffolded)
                    .imePadding()

                if (!ready) {
                    Column(
                        contentMod,
                        verticalArrangement = androidx.compose.foundation.layout.Arrangement.Center,
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text(stringResource(R.string.app_name), style = MaterialTheme.typography.headlineLarge)
                        Text(stringResource(startupStateText), style = MaterialTheme.typography.bodyLarge)
                    }
                } else {
                    // Single invariant Row parent: never branches above the WorkWithPrinterDrawer host.
                    Row(contentMod) {
                        if (layout.navigation == Navigation.Rail) {
                            ShellRail(destinations, area, onSelectArea)
                        }
                        Box(Modifier.weight(1f).fillMaxHeight()) {
                            // Work area arranged by standard Row/Column/Box hosting movableContentOf slots.
                            val renderViewport: @Composable (Viewport, Modifier, Boolean) -> Unit = { vp, vpMod, active ->
                                when (vp) {
                                    Viewport.Workspace -> workspaceViewport(
                                        WorkspaceSlotArgs(
                                            modifier = vpMod,
                                            chromeMode = WorkspaceChromeMode.CompanionViewport,
                                            renderActive = active,
                                            verticalHingeDp = layout.verticalHingeDp,
                                            horizontalHingeDp = layout.horizontalHingeDp,
                                        ),
                                    )
                                    Viewport.Toolpath -> toolpathViewport(
                                        vpMod,
                                        active,
                                        if (area == R.string.nav_device && liveTwinActive) ToolpathViewportMode.LiveTwin else ToolpathViewportMode.Preview,
                                    )
                                    Viewport.Camera -> cameraViewport(vpMod, active)
                                }
                            }

                            val viewport = layout.viewport
                            when {
                                viewport != null && layout.splitOrientation == SplitOrientation.Vertical -> {
                                    // Tabletop split: viewport above horizontal crease, controls below.
                                    // While IME is visible, pause upper viewport, clamp height to non-zero inside imePadding,
                                    // hide occluded semantics, and expand opaque sidePanelSlot with pointer consumption.
                                    BoxWithConstraints(Modifier.fillMaxSize()) {
                                        val availableHeightDp = maxHeight.value.toInt().coerceAtLeast(1)
                                        val viewportHeightDp = if (imeVisible) {
                                            minOf(layout.topPaneHeightDp, availableHeightDp).coerceAtLeast(1)
                                        } else {
                                            layout.topPaneHeightDp.coerceAtLeast(1)
                                        }
                                        val vpMod = Modifier
                                            .fillMaxWidth()
                                            .height(viewportHeightDp.dp)
                                            .then(if (imeVisible) Modifier.clearAndSetSemantics {} else Modifier)
                                        if (imeVisible) {
                                            renderViewport(viewport, vpMod, false)
                                            Surface(
                                                color = MaterialTheme.colorScheme.background,
                                                modifier = Modifier
                                                    .fillMaxSize()
                                                    .zIndex(1f)
                                                    .pointerInput(Unit) {},
                                            ) {
                                                sidePanelSlot(Modifier.fillMaxSize(), area, layout)
                                            }
                                        } else {
                                            Column(Modifier.fillMaxSize()) {
                                                renderViewport(viewport, vpMod, true)
                                                if (layout.hingeSpacerDp > 0) {
                                                    Spacer(Modifier.height(layout.hingeSpacerDp.dp))
                                                }
                                                sidePanelSlot(Modifier.fillMaxWidth().weight(1f), area, layout)
                                            }
                                        }
                                    }
                                }

                                viewport != null -> {
                                    // Horizontal split: FlatUnfolded, Book, or Expanded desktop.
                                    Row(Modifier.fillMaxSize()) {
                                        if (!panelCollapsed && layout.panelWidthDp > 0) {
                                            sidePanelSlot(Modifier.width(layout.panelWidthDp.dp).fillMaxHeight(), area, layout)
                                        }
                                        if (layout.hingeSpacerDp > 0) {
                                            Spacer(Modifier.width(layout.hingeSpacerDp.dp))
                                        }
                                        renderViewport(viewport, Modifier.weight(1f).fillMaxHeight(), true)
                                    }
                                }

                                area == R.string.nav_workspace -> {
                                    workspaceViewport(
                                        WorkspaceSlotArgs(
                                            modifier = Modifier.fillMaxSize(),
                                            chromeMode = WorkspaceChromeMode.Standard2D,
                                            renderActive = true,
                                            verticalHingeDp = layout.verticalHingeDp,
                                            horizontalHingeDp = layout.horizontalHingeDp,
                                        ),
                                    )
                                }

                                area == R.string.nav_preview -> {
                                    // Folded or Rigid Medium Tablet stacked Preview: 50%/50% (viewport >= 200 dp), IME occlusion safe.
                                    BoxWithConstraints(Modifier.fillMaxSize()) {
                                        val availableHeightDp = maxHeight.value.toInt().coerceAtLeast(1)
                                        val halfDp = (availableHeightDp / 2).coerceAtLeast(200).coerceAtMost(availableHeightDp)
                                        if (imeVisible) {
                                            toolpathViewport(
                                                Modifier.fillMaxWidth().height(halfDp.coerceAtLeast(1).dp).clearAndSetSemantics {},
                                                false,
                                                ToolpathViewportMode.Preview,
                                            )
                                            Surface(
                                                color = MaterialTheme.colorScheme.background,
                                                modifier = Modifier
                                                    .fillMaxSize()
                                                    .zIndex(1f)
                                                    .pointerInput(Unit) {},
                                            ) {
                                                sidePanelSlot(Modifier.fillMaxSize(), area, layout)
                                            }
                                        } else {
                                            Column(Modifier.fillMaxSize()) {
                                                toolpathViewport(Modifier.fillMaxWidth().height(halfDp.dp), true, ToolpathViewportMode.Preview)
                                                sidePanelSlot(Modifier.fillMaxWidth().weight(1f), area, layout)
                                            }
                                        }
                                    }
                                }

                                area == R.string.nav_device && liveTwinActive -> {
                                    // Compact Flat Live Twin: single unbranched Column across imeVisible transitions so
                                    // the SurfaceView never reparents (`swapChainRecreations == 0`).
                                    BoxWithConstraints(Modifier.fillMaxSize()) {
                                        val availableHeightDp = maxHeight.value.toInt().coerceAtLeast(1)
                                        val topHeightDp = if (imeVisible) {
                                            1
                                        } else {
                                            (availableHeightDp * 45 / 100).coerceAtLeast(180).coerceAtMost(availableHeightDp)
                                        }
                                        Column(Modifier.fillMaxSize()) {
                                            toolpathViewport(
                                                Modifier
                                                    .fillMaxWidth()
                                                    .height(topHeightDp.dp)
                                                    .then(if (imeVisible) Modifier.clearAndSetSemantics {} else Modifier),
                                                !imeVisible,
                                                ToolpathViewportMode.LiveTwin,
                                            )
                                            sidePanelSlot(Modifier.fillMaxWidth().weight(1f), area, layout)
                                        }
                                    }
                                }

                                else -> {
                                    sidePanelSlot(Modifier.fillMaxSize(), area, layout)
                                }
                            }

                            // In-window OverlaySlot: non-overlapping TopCenter VoiceActivePill, non-modal ChangeModelColorsSheet, and Printer Monitor overlay.
                            VoiceActivePill(
                                model = voiceModel,
                                onOpenFullAssistant = { onRunAction("help_ai_assistant") },
                                modifier = Modifier
                                    .align(Alignment.TopCenter)
                                    .padding(top = 8.dp, start = 12.dp, end = 12.dp)
                                    .zIndex(2f),
                            )

                            // Phone / compact posture (< 600 dp or collapsed side panel): non-modal bottom-anchored sheet
                            // WITHOUT a full-screen scrim so 3D viewport orbiting stays live during preview.
                            if (project.changeModelColors.isOpen && layout.panelWidthDp == 0) {
                                ChangeModelColorsSheet(
                                    state = project.changeModelColors,
                                    onSelectScope = project::selectChangeColorsScope,
                                    onUpdateSelection = project::updateChangeColorsSelection,
                                    onReload = project::reloadChangeColorsAfterStale,
                                    onSelectDestination = project::setChangeColorsDestination,
                                    onSwapFirstTwo = project::swapChangeColorsFirstTwo,
                                    onAutoMatch = project::autoMatchChangeColors,
                                    onReset = project::resetChangeColorsDraft,
                                    onApply = project::applyChangeModelColors,
                                    onCancel = project::closeChangeModelColors,
                                    modifier = Modifier
                                        .align(Alignment.BottomCenter)
                                        .fillMaxWidth()
                                        .heightIn(max = 380.dp)
                                        .padding(horizontal = 12.dp, vertical = 12.dp)
                                        .zIndex(2.5f)
                                        .pointerInput(Unit) {},
                                )
                            }

                            val printerPermitted = area != R.string.nav_device && area != R.string.nav_project
                            if (printerPermitted && printerDrawerOpen) {
                                if (widthDp < 600) {
                                    // Folded < 600 dp: in-window scrim + bottom-anchored OutlinedCard (keeps UiInspector/PixelCopy intact).
                                    Box(
                                        modifier = Modifier
                                            .fillMaxSize()
                                            .background(Color.Black.copy(alpha = 0.45f))
                                            .zIndex(3f)
                                            .clickable(
                                                interactionSource = remember { MutableInteractionSource() },
                                                indication = null,
                                                onClick = { onSetPrinterDrawerOpen(false) },
                                            ),
                                    ) {
                                        WorkspacePrinterDrawer(
                                            model = device,
                                            onClose = { onSetPrinterDrawerOpen(false) },
                                            modifier = Modifier
                                                .align(Alignment.BottomCenter)
                                                .fillMaxWidth()
                                                .padding(horizontal = 12.dp, vertical = 12.dp)
                                                .pointerInput(Unit) {},
                                        )
                                    }
                                } else {
                                    WorkspacePrinterDrawer(
                                        model = device,
                                        onClose = { onSetPrinterDrawerOpen(false) },
                                        modifier = Modifier
                                            .align(Alignment.TopEnd)
                                            .padding(top = 12.dp, end = 12.dp, bottom = 12.dp)
                                            .zIndex(3f),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

private data class WorkspaceSlotArgs(
    val modifier: Modifier,
    val chromeMode: WorkspaceChromeMode,
    val renderActive: Boolean,
    val verticalHingeDp: IntRange?,
    val horizontalHingeDp: IntRange?,
)
