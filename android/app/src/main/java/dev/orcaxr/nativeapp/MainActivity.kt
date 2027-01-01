package dev.orcaxr.nativeapp

import android.content.ContentResolver
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Rect
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.view.DragEvent
import android.view.KeyEvent
import android.view.PixelCopy
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.background
import androidx.compose.foundation.draganddrop.dragAndDropTarget
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.movableContentOf
import androidx.lifecycle.lifecycleScope
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draganddrop.DragAndDropEvent
import androidx.compose.ui.draganddrop.DragAndDropTarget
import androidx.compose.ui.draganddrop.toAndroidDragEvent
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowInfoTracker
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import dev.orcaxr.core.CoreCompatibility
import dev.orcaxr.core.DocumentOwners
import dev.orcaxr.core.ProjectActionState
import dev.orcaxr.nativeapp.device.CameraTab
import dev.orcaxr.nativeapp.device.DeviceConfirmationDialogs
import dev.orcaxr.nativeapp.device.DeviceModel
import dev.orcaxr.nativeapp.device.DeviceScreen
import dev.orcaxr.nativeapp.device.WorkspacePrinterDrawer
import dev.orcaxr.nativeapp.prepare.FollowSlicing
import dev.orcaxr.nativeapp.exports.DiagnosticsLog
import dev.orcaxr.nativeapp.exports.ExportCommands
import dev.orcaxr.nativeapp.exports.ExportHost
import dev.orcaxr.nativeapp.exports.ExportModel
import dev.orcaxr.nativeapp.prepare.PrepareCommands
import dev.orcaxr.nativeapp.prepare.PrepareModel
import dev.orcaxr.nativeapp.prepare.PrepareScreen
import dev.orcaxr.nativeapp.preview.PreviewModel
import dev.orcaxr.nativeapp.preview.PreviewScreen
import dev.orcaxr.nativeapp.project.DropIntake
import dev.orcaxr.nativeapp.project.ProjectModel
import dev.orcaxr.nativeapp.project.ProjectScreen
import dev.orcaxr.nativeapp.send.SendDialog
import dev.orcaxr.nativeapp.mcp.McpContext
import dev.orcaxr.nativeapp.mcp.McpManager
import dev.orcaxr.nativeapp.mcp.UiInspector
import dev.orcaxr.nativeapp.shell.AboutDialog
import dev.orcaxr.nativeapp.shell.AiAssistantDialog
import dev.orcaxr.nativeapp.shell.AppActions
import dev.orcaxr.nativeapp.shell.CheckUpdatesDialog
import dev.orcaxr.nativeapp.shell.CommandPalette
import dev.orcaxr.nativeapp.shell.FoldPostureSource
import dev.orcaxr.nativeapp.shell.LanguageDialog
import dev.orcaxr.nativeapp.shell.LocalActionRunner
import dev.orcaxr.nativeapp.shell.StudioShell
import dev.orcaxr.nativeapp.shell.LocalActionStates
import dev.orcaxr.nativeapp.shell.LocalCommandPalette
import dev.orcaxr.nativeapp.shell.McpSettingsDialog
import dev.orcaxr.nativeapp.shell.PresetLibraryDialog
import dev.orcaxr.nativeapp.shell.SetupWizardDialog
import dev.orcaxr.nativeapp.shell.ShortcutsDialog
import dev.orcaxr.nativeapp.shell.TipOfTheDayDialog
import dev.orcaxr.nativeapp.shell.TutorialDialog
import dev.orcaxr.nativeapp.shell.FocusVisibleTheme
import java.io.ByteArrayOutputStream
import java.util.Base64
import java.util.concurrent.CompletableFuture
import dev.orcaxr.nativeapp.theme.MotionPreference
import dev.orcaxr.nativeapp.theme.OrcaMotionScope
import dev.orcaxr.nativeapp.shell.FoldingPosture
import dev.orcaxr.nativeapp.shell.Navigation
import dev.orcaxr.nativeapp.shell.ShellArea
import dev.orcaxr.nativeapp.shell.ShellBar
import dev.orcaxr.nativeapp.shell.ShellDestination
import dev.orcaxr.nativeapp.shell.ShellLayout
import dev.orcaxr.nativeapp.shell.ShellRail
import dev.orcaxr.nativeapp.shell.SplitOrientation
import dev.orcaxr.nativeapp.shell.Viewport
import dev.orcaxr.nativeapp.theme.LocalThemeSwitch
import dev.orcaxr.nativeapp.theme.OrcaTheme
import dev.orcaxr.nativeapp.theme.ThemeChoice
import dev.orcaxr.nativeapp.theme.ThemePreference
import dev.orcaxr.nativeapp.theme.ThemeSwitchState
import dev.orcaxr.nativeapp.workspace.WorkspaceScreen
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/** The shell. Product areas are added only with complete shared workflows: the
 * workspace preview, Prepare's slicing of the active plate on the external
 * slicer (and sending it to the Device area's printer), the Preview area's
 * G-code viewer over the shared G-code preview, the Device area's printers
 * over the shared printer core, and the Project area's documents over the
 * shared project session.
 *
 * The areas follow the plan's order (Prepare, Preview, Device, Project) after
 * the Workspace, which stays first as the home the app opens on: it shows the
 * plate being prepared, as desktop Orca's Prepare view does, and needs no
 * printer, slicer or document before it shows anything.
 *
 * The window's width arranges them ([ShellLayout]): a bottom bar on a phone,
 * a rail from 600 dp, and from 840 dp the area's panel beside the Workspace
 * (or, in Preview, the toolpath view), as the browser's sidebar beside its
 * viewport. Every control is reached with Tab and Shift+Tab and operated with
 * Enter or Space, with its focus shown ([FocusVisibleTheme]); a dialog is a
 * window of its own, so the focus stays in it and wraps. Files dropped on the
 * window load as the browser's drop does ([DropIntake]). Ctrl/⌘ K, from
 * anywhere, opens the browser's command palette ([CommandPalette]) over the
 * area shown; it, the Workspace's toolbar and the context menus run the
 * catalogue's actions as the menus do ([runAction]).
 *
 * It wears the browser's design tokens ([OrcaTheme]): light or dark as the
 * system is, unless the browser's theme switch (in the Workspace) chose one
 * on this device. It draws edge to edge: content stays clear of the system
 * bars and a display cutout, and above the keyboard while one is up.
 */
class MainActivity : ComponentActivity() {
    private val device: DeviceModel by viewModels()
    private val project: ProjectModel by viewModels()
    private val preview: PreviewModel by viewModels()
    private val prepare: PrepareModel by viewModels()
    private val exports: ExportModel by viewModels()
    private val voiceModel: dev.orcaxr.nativeapp.ai.VoiceAssistantViewModel by viewModels()
    internal val telemetryHost = dev.orcaxr.nativeapp.mcp.RendererTelemetryHost()
    @Volatile private var latestPostureTag: String = FoldingPosture.Flat.telemetryName
    @Volatile private var latestShellLayout = dev.orcaxr.nativeapp.mcp.McpShellLayoutSnapshot()
    @Volatile private var latestPrinterDrawerOpen: Boolean = false
    private var focusManager: androidx.compose.ui.focus.FocusManager? = null
    /** The area shown; an opened or shared document switches to the Project area, a finished slice to Preview. */
    private var area by mutableIntStateOf(R.string.nav_workspace)
    private val themePreference by lazy { ThemePreference(this) }
    private val motionPreference by lazy { MotionPreference(this) }
    /** The theme chosen with the switch on this device, if any (otherwise the system's decides). */
    private var themeChoice by mutableStateOf<String?>(null)
    /** In-app preference to suppress animations across the app. */
    private var reduceMotion by mutableStateOf(false)
    /** Whether the command palette is open (Ctrl/⌘ K, or a search button). */
    private var palette by mutableStateOf(false)
    /** Whether the floating 2D/Foldable Workspace Printer Drawer is open. */
    private var printerDrawerOpen by mutableStateOf(false)
    /** Pending host-enforced confirmation handoff for Voice/AI Easy-Release spool adoption. */
    private var pendingSupportInterfaceHandoff by mutableStateOf<dev.orcaxr.nativeapp.ai.VoiceHandoff.SupportInterface?>(null)
    /** Whether the keyboard opened it: someone typing on keys needs no on-screen keyboard over it. */
    private var paletteFromKeys = false
    /** Whether the window's arrangement shows the Workspace's 3D view now. */
    private var workspaceShown = true
    private val xrAdapter by lazy { dev.orcaxr.nativeapp.xr.XrCapabilityAdapter.create(this, lifecycleScope) }

    /**
     * Runs catalogue action [id] as the menus run it (`ProjectModel.perform`),
     * showing first the area it needs: the Project area for a document action
     * (its pickers and dialogs carry it out), the Workspace for a camera view
     * or a tool that takes its touch.
     */
    private fun runAction(id: String) {
        if (id == "help_search") {
            paletteFromKeys = false
            palette = true
            return
        }
        if (id == "spatial_toggle_space") {
            if (xrAdapter.capabilities.value.spaceMode == dev.orcaxr.nativeapp.xr.XrSpaceMode.FULL_SPACE) {
                xrAdapter.requestHomeSpace()
            } else {
                xrAdapter.requestFullSpace()
            }
            return
        }
        if (id == "printer_show_status") {
            val inFullSpaceNow = xrAdapter.capabilities.value.spaceMode == dev.orcaxr.nativeapp.xr.XrSpaceMode.FULL_SPACE
            if (!inFullSpaceNow && area != R.string.nav_device && area != R.string.nav_project) {
                printerDrawerOpen = !printerDrawerOpen
            }
            return
        }
        if (id == "printer_toggle_light") {
            device.toggleCavityLight()
            return
        }
        if (id == "printer_pause_after_layer") {
            area = R.string.nav_device
            device.openPauseAfterLayerPrompt()
            return
        }
        if (id == "printer_toggle_follow") {
            val inFullSpace = xrAdapter.capabilities.value.spaceMode == dev.orcaxr.nativeapp.xr.XrSpaceMode.FULL_SPACE
            device.toggleFollowPrint(useBackgroundFgs = !inFullSpace)
            return
        }
        if (id == "printer_open_live_twin") {
            area = R.string.nav_device
            device.openLiveTwin()
            return
        }
        if (id == "printer_try_demo") {
            area = R.string.nav_device
            device.toggleDemoMode()
            return
        }
        if (AppActions.needsPreview(id)) {
            if (id == "preview_export_growth_video") {
                area = R.string.nav_preview
                preview.exportGrowthVideo()
            }
            return
        }
        if (id == "printer_preview_stored_file") {
            area = R.string.nav_device
            val selected = device.files.selected?.path?.let { units -> String(CharArray(units.size) { units[it].toChar() }) }
            if (selected != null) device.previewStoredFile(selected)
            return
        }
        if (id == "printer_inspect_filaments") {
            device.queryFilamentSlots().whenComplete { slots, err ->
                if (err != null) {
                    project.reportMessage(err.message ?: "Printer query failed")
                } else {
                    project.syncFilamentsFromPrinter(slots)
                }
            }
            return
        }
        if (id == "recreate_model_colors_fullspectrum") {
            device.queryFilamentSlots().whenComplete { slots, _ ->
                project.openRecreateColors(slots ?: emptyList())
            }
            return
        }
        if (id == "model_remap_colors") {
            project.openChangeModelColors()
            return
        }
        if (AppActions.needsExport(id)) {
            // Clear focus so any active numeric field commits before export runs.
            focusManager?.clearFocus(force = true)
            project.afterPendingWork { exports.perform(id) }
            return
        }
        if (AppActions.needsPrepare(id)) {
            // Slice, Slice All Plates, Cancel Slice and Send: flush focused numeric edits first.
            focusManager?.clearFocus(force = true)
            project.afterPendingWork {
                area = R.string.nav_prepare
                prepare.ask(id)
            }
            return
        }
        if (id == "file_save_project" || id == "file_save_project_as") {
            focusManager?.clearFocus(force = true)
            project.afterPendingWork {
                if (AppActions.needsProject(id)) area = R.string.nav_project
                project.perform(id)
            }
            return
        }
        if (AppActions.needsProject(id)) area = R.string.nav_project
        if (AppActions.needsWorkspace(id) && !workspaceShown) area = R.string.nav_workspace
        project.perform(id)
    }

    /** [action] as the app enables it: the Prepare area's four as its buttons are, from its state and the Device area's;
     * the exports as the core's gate judges them with the Prepare area's facts, one at a time. */
    private fun actionState(action: ProjectActionState): ProjectActionState {
        if (action.id == "printer_show_status") {
            val inFullSpaceNow = xrAdapter.capabilities.value.spaceMode == dev.orcaxr.nativeapp.xr.XrSpaceMode.FULL_SPACE
            val available = !inFullSpaceNow && area != R.string.nav_device && area != R.string.nav_project
            return action.copy(enabled = available, reason = null)
        }
        if (action.id == "printer_toggle_light") {
            val enabled = device.state.connected && device.state.hasCavityLed
            return action.copy(enabled = enabled, reason = if (enabled) null else action.reason)
        }
        if (action.id == "printer_pause_after_layer") {
            val jobState = device.state.snapshot?.state
            val activePrint = jobState == dev.orcaxr.core.ProjectIntents.PrintJobState.Printing ||
                jobState == dev.orcaxr.core.ProjectIntents.PrintJobState.Paused
            val enabled = device.state.connected && device.state.hasPauseAtLayer && activePrint
            return action.copy(enabled = enabled, reason = if (enabled) null else action.reason)
        }
        if (action.id == "printer_preview_stored_file") {
            val enabled = device.state.connected && device.files.selected != null
            return action.copy(enabled = enabled, reason = if (enabled) null else action.reason)
        }
        if (action.id == "printer_toggle_follow") {
            val enabled = device.state.connected && device.state.activeId != null && !device.state.demoMode
            return action.copy(enabled = enabled, reason = if (enabled) null else action.reason)
        }
        if (action.id == "printer_open_live_twin") {
            val jobState = device.state.snapshot?.state
            val activePrint = jobState == dev.orcaxr.core.ProjectIntents.PrintJobState.Printing ||
                jobState == dev.orcaxr.core.ProjectIntents.PrintJobState.Paused
            val enabled = device.state.connected && activePrint && !device.liveTwin.active
            return action.copy(enabled = enabled, reason = if (enabled) null else action.reason)
        }
        if (action.id == "printer_try_demo") {
            return action.copy(enabled = true, reason = null)
        }
        if (action.id == "preview_export_growth_video") {
            val enabled = preview.state.toolpath != null && !preview.state.videoExporting
            return action.copy(enabled = enabled, reason = if (enabled) null else action.reason)
        }
        if (action.id == "send_to_printer" && device.state.demoMode) {
            return action.copy(enabled = false, reason = "Disabled in Demo U1 mode.")
        }
        if (action.id == "view_perspective_toggle" || action.id == "view_auto_perspective") {
            return action.copy(enabled = project.view.ready, reason = null)
        }
        if (AppActions.needsExport(action.id)) return ExportCommands.state(action, prepare.state.actions, exports.busy)
        if (!AppActions.needsPrepare(action.id)) return action
        val view = project.view
        val plate = view.activePlate
        val facts = PrepareCommands.Facts.of(prepare.state, plate?.id, plate?.objects, view.revision, device.state.connected, device.sendState.busy)
        return PrepareCommands.state(action, facts)
    }

    /** A document another app opened or shared with OrcaXR, if [intent] carries one. */
    private fun incoming(intent: Intent?): Uri? = when (intent?.action) {
        Intent.ACTION_VIEW -> intent.data
        Intent.ACTION_SEND -> if (Build.VERSION.SDK_INT >= ANDROID_13) {
            intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        } else {
            @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_STREAM)
        }
        else -> null
    }

    companion object {
        const val EXTRA_NAV_AREA = "dev.orcaxr.nativeapp.NAV_AREA"
        const val EXTRA_PRINTER_ID = "dev.orcaxr.nativeapp.PRINTER_ID"
        const val EXTRA_DEVICE_TAB = "dev.orcaxr.nativeapp.DEVICE_TAB"
        const val EXTRA_PAUSE_CONFIRM = "dev.orcaxr.nativeapp.PAUSE_CONFIRM"
        const val EXTRA_EXPECTED_FILENAME = "dev.orcaxr.nativeapp.EXPECTED_FILENAME"
        const val EXTRA_INSPECT_HEAD = "dev.orcaxr.nativeapp.INSPECT_HEAD"
    }

    /** Opens a handed-over document here — or, when another window already holds it, brings that
     * window forward instead (a window opened just for it then closes): one writer per document. */
    private fun handle(intent: Intent?, created: Boolean) {
        val pauseConfirm = intent?.getBooleanExtra(EXTRA_PAUSE_CONFIRM, false) == true
        if (intent?.getStringExtra(EXTRA_NAV_AREA) == "device" || pauseConfirm) {
            area = R.string.nav_device
            val printerId = intent?.getStringExtra(EXTRA_PRINTER_ID)
            val expectedFilename = intent?.getStringExtra(EXTRA_EXPECTED_FILENAME)
            if (pauseConfirm) {
                device.requestPauseConfirmation(printerId, expectedFilename)
            } else if (!printerId.isNullOrEmpty()) {
                device.activate(printerId)
            }
            if (intent?.getStringExtra(EXTRA_DEVICE_TAB) == "camera") {
                device.requestedTab = dev.orcaxr.nativeapp.device.DeviceTab.Camera
            }
        }
        val uri = incoming(intent) ?: return
        val holder = DocumentOwners.process.holder(uri.toString())
        if (holder != null && holder !== project.owner) {
            holder.focus()
            if (created) finish()
            return
        }
        val shared = uri.scheme == ContentResolver.SCHEME_CONTENT
        val name = displayName(uri, shared)
        val type = intent?.type ?: if (shared) mimeType(uri) else null
        val plan = DropIntake.plan(listOf(DropIntake.Dropped(uri.toString(), name, type, shared)))
        if (plan.refusals.isNotEmpty()) {
            project.reportMessage(plan.refusals.joinToString("\n"))
            return
        }
        plan.gcode?.let {
            area = R.string.nav_preview
            preview.open(uri)
        }
        if (plan.project.isNotEmpty()) {
            area = R.string.nav_project
            project.intake(plan.project)
        }
    }

    /**
     * Loads the files a drop carries, as the browser's drop does: models and
     * projects one after another through the Project area, G-code in
     * Preview; what cannot be loaded goes to [refuse] in the browser's words.
     * False when the drop carried no file at all (dragged text, say).
     */
    private fun drop(drag: DragEvent, refuse: (String) -> Unit): Boolean {
        val clip = drag.clipData ?: return false
        val uris = (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }
        if (uris.isEmpty()) return false
        // Read access to what was dropped, for as long as this window lives: an import or Open reads it later, on a worker.
        if (uris.any { it.scheme == ContentResolver.SCHEME_CONTENT }) requestDragAndDropPermissions(drag)
        val plan = DropIntake.plan(uris.map { uri ->
            val shared = uri.scheme == ContentResolver.SCHEME_CONTENT
            DropIntake.Dropped(uri.toString(), displayName(uri, shared), if (shared) mimeType(uri) else null, shared)
        })
        if (plan.refusals.isNotEmpty()) refuse(plan.refusals.joinToString("\n"))
        plan.gcode?.let { gcode -> preview.open(uris.first { it.toString() == gcode.uri }) }
        if (plan.project.isNotEmpty()) project.intake(plan.project)
        when (plan.area) {
            ShellArea.Project -> area = R.string.nav_project
            ShellArea.Preview -> area = R.string.nav_preview
            else -> Unit
        }
        return true
    }

    private fun displayName(uri: Uri, shared: Boolean): String = (if (shared) {
        try {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst() && !cursor.isNull(0)) cursor.getString(0) else null
            }
        } catch (_: RuntimeException) {
            null
        }
    } else {
        null
    }) ?: uri.lastPathSegment ?: "document"

    private fun mimeType(uri: Uri): String? = try {
        contentResolver.getType(uri)
    } catch (_: RuntimeException) {
        null
    }

    override fun onStart() {
        super.onStart()
        dev.orcaxr.nativeapp.send.PrintMonitorService.setUiForeground(true)
    }

    override fun onStop() {
        dev.orcaxr.nativeapp.send.PrintMonitorService.setUiForeground(false)
        super.onStop()
        // The system may end the app once it is out of sight, and a window closed or swiped
        // away finishes it without asking: keep unsaved work now (not what was just discarded).
        // A swiped-away task's process can be ended moments after this returns, before a capture
        // left running finishes, so the capture is waited for, briefly, as Android itself waits
        // for pending preference writes when an activity stops. A capture still behind longer
        // work goes on; the timed capture has kept all but the last few seconds.
        val capture = project.captureNow() ?: return
        try {
            capture.get(LEAVE_CAPTURE_WAIT_MS, TimeUnit.MILLISECONDS)
        } catch (_: TimeoutException) {
        } catch (_: ExecutionException) {
        }
    }

    private fun initMcp() {
        voiceModel.captureUtteranceContext = {
            dev.orcaxr.nativeapp.ai.VoiceUtteranceContext(
                guard = runCatching { project.workspace.captureSessionGuard().getNow(null) }.getOrNull(),
                selectedObjectIds = project.selectedObjectIds(),
            )
        }
        voiceModel.onColorRemapHandoff = { handoff ->
            runOnUiThread {
                project.openChangeModelColors(
                    initialScope = handoff.scopeMode,
                    explicitObjectIds = handoff.explicitObjectIds,
                    prefillDestinations = handoff.prefillDestinations.takeIf { it.isNotEmpty() },
                    handoffNote = handoff.handoffNote,
                    capturedGuard = handoff.capturedGuard,
                )
            }
        }
        voiceModel.onSupportInterfaceHandoff = { handoff ->
            runOnUiThread {
                pendingSupportInterfaceHandoff = handoff
            }
        }
        device.onFilamentSlotsObserved = { slots ->
            project.updatePassivePrinterSlots(slots)
        }
        device.onConnectionSessionChanged = {
            project.bumpPrinterSessionGeneration()
        }
        project.fetchPrinterFilamentSlots = {
            device.queryFilamentSlots()
        }
        McpManager.initialize(
            appContext = applicationContext,
            mcpContext = object : McpContext {
                override val project: ProjectModel get() = this@MainActivity.project
                override val prepare: PrepareModel get() = this@MainActivity.prepare
                override val device: DeviceModel get() = this@MainActivity.device
                override val preview: PreviewModel get() = this@MainActivity.preview

                override val activeArea: String
                    get() = when (this@MainActivity.area) {
                        R.string.nav_prepare -> "prepare"
                        R.string.nav_preview -> "preview"
                        R.string.nav_device -> "device"
                        R.string.nav_project -> "project"
                        else -> "workspace"
                    }

                override fun navigateTo(area: String): Boolean {
                    val resId = when (area.lowercase().trim()) {
                        "workspace", "model", "3d" -> R.string.nav_workspace
                        "prepare", "slice", "slicing" -> R.string.nav_prepare
                        "preview", "gcode", "layers" -> R.string.nav_preview
                        "device", "printer", "printers" -> R.string.nav_device
                        "project", "files", "documents" -> R.string.nav_project
                        else -> return false
                    }
                    runOnUiThread { this@MainActivity.area = resId }
                    return true
                }

                override val foldingPosture: String get() = latestPostureTag
                override val shellLayout get() = latestShellLayout
                override val printerDrawerOpen: Boolean get() = latestPrinterDrawerOpen
                override val voiceStatus get() = voiceModel.latestMcpStatus
                override val workspaceMetrics get() = telemetryHost.workspace.latestMetrics()
                override val previewMetrics get() = telemetryHost.preview.latestMetrics()

                override fun gatedActionsForActiveArea(): List<dev.orcaxr.nativeapp.mcp.McpGatedAction> {
                    val future = CompletableFuture<List<dev.orcaxr.nativeapp.mcp.McpGatedAction>>()
                    runOnUiThread {
                        try {
                            val ids = when (this@MainActivity.area) {
                                R.string.nav_prepare -> listOf("slice_active_plate", "slice_all_plates", "slice_cancel")
                                R.string.nav_preview -> listOf("send_to_printer", "file_export_gcode")
                                R.string.nav_device -> listOf("printer_test_connection", "printer_pause_print", "printer_cancel_print")
                                R.string.nav_project -> listOf("file_save_project", "file_import_model")
                                else -> listOf("edit_delete_selected", "edit_undo", "edit_redo")
                            }
                            val byId = project.view.actions
                            val result = ids.mapNotNull { id ->
                                val base = byId[id] ?: return@mapNotNull null
                                val evaluated = actionState(base)
                                dev.orcaxr.nativeapp.mcp.McpGatedAction(
                                    id = evaluated.id,
                                    enabled = evaluated.enabled,
                                    reason = evaluated.reason.orEmpty(),
                                )
                            }
                            future.complete(result)
                        } catch (_: Throwable) {
                            future.complete(emptyList())
                        }
                    }
                    return try {
                        future.get(3, java.util.concurrent.TimeUnit.SECONDS)
                    } catch (_: Throwable) {
                        emptyList()
                    }
                }

                override val activeDialog: String?
                    get() = when {
                        this@MainActivity.printerDrawerOpen -> "printer_drawer"
                        this@MainActivity.device.sendConfirmation != null -> "send_confirmation"
                        this@MainActivity.palette -> "command_palette"
                        this@MainActivity.project.showMcpSettingsDialog -> "mcp_settings"
                        this@MainActivity.project.pendingParametricOverride != null -> "parametric_override"
                        this@MainActivity.project.showAiAssistantDialog -> "ai_assistant"
                        this@MainActivity.project.showShortcutsDialog -> "shortcuts"
                        this@MainActivity.project.showAboutDialog -> "about"
                        this@MainActivity.project.showLanguageDialog -> "language"
                        this@MainActivity.project.showTutorialDialog -> "tutorial"
                        this@MainActivity.project.showTipOfTheDayDialog -> "tip_of_the_day"
                        this@MainActivity.project.showCheckUpdatesDialog -> "check_updates"
                        this@MainActivity.project.showSetupWizardDialog -> "setup_wizard"
                        this@MainActivity.project.showPresetLibraryDialog -> "preset_library"
                        this@MainActivity.project.showCalibrationParametersDialog -> "calibration_parameters"
                        this@MainActivity.project.showCalibrationInstructionsDialog -> "calibration_instructions"
                        this@MainActivity.project.showCalibrationHistoryDialog -> "calibration_history"
                        this@MainActivity.project.showCalibrationRecordDialog -> "calibration_record"
                        this@MainActivity.project.showCalibrationCompareDialog -> "calibration_compare"
                        this@MainActivity.project.smartPaintSession != null -> "smart_paint"
                        else -> null
                    }

                override fun dismissActiveDialog(): String? {
                    val current = activeDialog ?: return null
                    runOnUiThread {
                        when (current) {
                            "printer_drawer" -> this@MainActivity.printerDrawerOpen = false
                            "send_confirmation" -> this@MainActivity.device.answerSend(dev.orcaxr.nativeapp.send.SendDialogView.CANCEL)
                            "command_palette" -> this@MainActivity.palette = false
                            "mcp_settings" -> this@MainActivity.project.dismissMcpSettingsDialog()
                            "parametric_override" -> this@MainActivity.project.resolveParametricOverride(
                                dev.orcaxr.nativeapp.mcp.tools.ModelingTools.OverrideDecision.CANCEL,
                            )
                            "ai_assistant" -> this@MainActivity.project.dismissAiAssistantDialog()
                            "shortcuts" -> this@MainActivity.project.dismissShortcutsDialog()
                            "about" -> this@MainActivity.project.dismissAboutDialog()
                            "language" -> this@MainActivity.project.dismissLanguageDialog()
                            "tutorial" -> this@MainActivity.project.dismissTutorialDialog()
                            "tip_of_the_day" -> this@MainActivity.project.dismissTipOfTheDayDialog()
                            "check_updates" -> this@MainActivity.project.dismissCheckUpdatesDialog()
                            "setup_wizard" -> this@MainActivity.project.dismissSetupWizardDialog()
                            "preset_library" -> this@MainActivity.project.dismissPresetLibraryDialog()
                            "calibration_parameters" -> this@MainActivity.project.dismissCalibrationParametersDialog()
                            "calibration_instructions" -> this@MainActivity.project.dismissCalibrationInstructionsDialog()
                            "calibration_history" -> this@MainActivity.project.dismissCalibrationHistoryDialog()
                            "calibration_record" -> this@MainActivity.project.dismissCalibrationRecordDialog()
                            "calibration_compare" -> this@MainActivity.project.dismissCalibrationCompareDialog()
                            "smart_paint" -> this@MainActivity.project.cancelSmartPaint()
                        }
                    }
                    return current
                }

                override fun runAction(actionId: String): Boolean {
                    val future = java.util.concurrent.CompletableFuture<Boolean>()
                    runOnUiThread {
                        try {
                            this@MainActivity.runAction(actionId)
                            future.complete(true)
                        } catch (t: Throwable) {
                            future.complete(false)
                        }
                    }
                    return try { future.get(5, java.util.concurrent.TimeUnit.SECONDS) } catch (_: Exception) { false }
                }

                override fun captureScreenshot(width: Int, height: Int, format: String): CompletableFuture<String> =
                    captureWindowScreenshot(width, height, format)

                override fun runOnMain(block: () -> Unit) {
                    runOnUiThread(block)
                }

                override fun getRecentLogs(filter: String?, limit: Int): List<String> =
                    dev.orcaxr.nativeapp.mcp.McpLogBuffer.get(filter, limit)

                override fun getUiTree(): Map<String, Any?> {
                    val future = CompletableFuture<Map<String, Any?>>()
                    runOnUiThread {
                        try {
                            future.complete(UiInspector.dumpTree(window.decorView))
                        } catch (t: Throwable) {
                            future.complete(mapOf("error" to (t.message ?: t.javaClass.simpleName)))
                        }
                    }
                    return try {
                        future.get(5, java.util.concurrent.TimeUnit.SECONDS)
                    } catch (t: Throwable) {
                        mapOf("error" to (t.message ?: "timeout"))
                    }
                }

                override fun getInteractiveElements(): List<Map<String, Any?>> {
                    val future = CompletableFuture<List<Map<String, Any?>>>()
                    runOnUiThread {
                        try {
                            future.complete(UiInspector.getInteractiveElements(window.decorView))
                        } catch (t: Throwable) {
                            future.complete(emptyList())
                        }
                    }
                    return try {
                        future.get(5, java.util.concurrent.TimeUnit.SECONDS)
                    } catch (t: Throwable) {
                        emptyList()
                    }
                }

                override fun clickElement(target: String, role: String?): Boolean {
                    val future = CompletableFuture<Boolean>()
                    runOnUiThread {
                        try {
                            future.complete(UiInspector.clickElement(window.decorView, target, role))
                        } catch (t: Throwable) {
                            future.complete(false)
                        }
                    }
                    return try {
                        future.get(5, java.util.concurrent.TimeUnit.SECONDS)
                    } catch (t: Throwable) {
                        false
                    }
                }

                override fun setTextInput(text: String, target: String?): Boolean {
                    val future = CompletableFuture<Boolean>()
                    runOnUiThread {
                        try {
                            future.complete(UiInspector.setTextInput(window.decorView, text, target))
                        } catch (t: Throwable) {
                            future.complete(false)
                        }
                    }
                    return try {
                        future.get(5, java.util.concurrent.TimeUnit.SECONDS)
                    } catch (t: Throwable) {
                        false
                    }
                }
            },
        )
    }

    private fun captureWindowScreenshot(width: Int, height: Int, format: String): CompletableFuture<String> {
        val future = CompletableFuture<String>()
        val view = window.decorView
        val w = view.width.coerceAtLeast(1)
        val h = view.height.coerceAtLeast(1)
        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val location = IntArray(2)
        view.getLocationInWindow(location)
        val rect = Rect(location[0], location[1], location[0] + w, location[1] + h)

        PixelCopy.request(window, rect, bitmap, { copyResult ->
            if (copyResult == PixelCopy.SUCCESS) {
                val finalBitmap = if (width > 0 && height > 0 && (width != w || height != h)) {
                    Bitmap.createScaledBitmap(bitmap, width, height, true)
                } else {
                    bitmap
                }
                val baos = ByteArrayOutputStream()
                val compressFormat = if (format == "jpeg" || format == "jpg") Bitmap.CompressFormat.JPEG else Bitmap.CompressFormat.PNG
                finalBitmap.compress(compressFormat, 85, baos)
                val base64 = Base64.getEncoder().encodeToString(baos.toByteArray())
                future.complete(base64)
            } else {
                future.completeExceptionally(RuntimeException("PixelCopy failed with error code $copyResult"))
            }
        }, Handler(Looper.getMainLooper()))
        return future
    }

    override fun onDestroy() {
        McpManager.close()
        xrAdapter.close()
        super.onDestroy()
    }

    /**
     * The browser's edit shortcuts (web/src/actions/groups/edit.ts): Ctrl/Meta+Z undoes,
     * Ctrl/Meta+Shift+Z and Ctrl+Y redo, Delete deletes the selected model and Escape
     * deselects all; Ctrl/Meta+C, +X and +V copy, cut and paste a model (the platform's
     * keys; the browser's catalogue leaves them to page text); G, R and S choose the
     * gizmo's Move, Rotate and Scale (`groups/scene.ts`) — only when nothing focused
     * took the key, as the browser leaves a text field its own editing keys. Ctrl/⌘ K and the
     * paint palette's digits are taken before any control ([windowKey]).
     */
    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        // Reached only by keys no focused view consumed.
        val command = event.isCtrlPressed || event.isMetaPressed
        val plain = !command && !event.isShiftPressed && !event.isAltPressed
        val handled = event.repeatCount == 0 && when {
            // With nothing focused, the window's own keys arrive here rather than through the content's preview.
            windowKey(event) -> true
            command && keyCode == KeyEvent.KEYCODE_Z && !event.isShiftPressed -> project.undoShortcut()
            command && keyCode == KeyEvent.KEYCODE_Z && event.isShiftPressed -> project.redoShortcut()
            event.isCtrlPressed && !event.isShiftPressed && keyCode == KeyEvent.KEYCODE_Y -> project.redoShortcut()
            plain && keyCode == KeyEvent.KEYCODE_FORWARD_DEL -> project.deleteShortcut()
            // Escape ends a paint stroke in flight before it deselects, as the browser's painter takes it first.
            plain && keyCode == KeyEvent.KEYCODE_ESCAPE -> project.paint.escape() || project.escapeShortcut()
            // The platform's clipboard keys for the browser's Copy, Cut and Paste of a model.
            command && !event.isShiftPressed && keyCode == KeyEvent.KEYCODE_C -> project.clipboardShortcut("edit_copy")
            command && !event.isShiftPressed && keyCode == KeyEvent.KEYCODE_X -> project.clipboardShortcut("edit_cut")
            command && !event.isShiftPressed && keyCode == KeyEvent.KEYCODE_V -> project.clipboardShortcut("edit_paste")
            // G, R and S choose the gizmo's Move, Rotate and Scale, on the Workspace (the catalogue's shortcuts).
            plain && keyCode == KeyEvent.KEYCODE_G -> gizmoKey("tool_move")
            plain && keyCode == KeyEvent.KEYCODE_R -> gizmoKey("tool_rotate")
            plain && keyCode == KeyEvent.KEYCODE_S -> gizmoKey("tool_scale")
            else -> false
        }
        return handled || super.onKeyDown(keyCode, event)
    }

    /** A gizmo tool's key: the tool, shown on the Workspace, when the core enables it; answers whether it applied. */
    private fun gizmoKey(id: String): Boolean = project.gizmoShortcut(id).also { if (it) runAction(id) }

    /**
     * The keys the browser takes on its window before any control, answering
     * whether [event] was one: Ctrl/⌘ K opens or closes the command palette
     * from anywhere, a text field too (the browser's `keydown` listener on
     * `window`); and `1`–`9` choose the paint palette's numbered rows whenever
     * the paint tool is on, unless a text field takes the typing — whatever
     * control the keyboard focused (a toolbar button, a chip), which used to
     * swallow the digit. The content's root previews every key before the
     * focused control ([onPreviewKeyEvent]); [onKeyDown] takes them when
     * nothing is focused.
     */
    private fun windowKey(event: KeyEvent): Boolean {
        if (event.action != KeyEvent.ACTION_DOWN || event.repeatCount != 0) return false
        val command = event.isCtrlPressed || event.isMetaPressed
        if (command && !event.isShiftPressed && !event.isAltPressed && event.keyCode == KeyEvent.KEYCODE_K) {
            paletteFromKeys = !palette
            palette = !palette
            return true
        }
        val plain = !command && !event.isShiftPressed && !event.isAltPressed
        return plain && event.keyCode in KeyEvent.KEYCODE_1..KeyEvent.KEYCODE_9 && project.paint.state.active && !typing() &&
            project.paint.chooseNumber(event.keyCode - KeyEvent.KEYCODE_0)
    }

    /** Whether a text field has the typing now (the input method serves one). */
    private fun typing(): Boolean = getSystemService(InputMethodManager::class.java)?.isAcceptingText == true

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putInt(AREA, area)
        outState.putBoolean(PRINTER_DRAWER_OPEN, printerDrawerOpen)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent, created = false)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        themeChoice = themePreference.stored
        reduceMotion = motionPreference.reduceMotion
        enableEdgeToEdge()
        project.taskId = taskId
        prepare.bind(project)
        exports.bind(project, prepare, device::diagnosticsPrinter)
        initMcp()
        if (savedInstanceState == null) {
            handle(intent, created = true)
        } else {
            area = savedInstanceState.getInt(AREA, area)
            printerDrawerOpen = savedInstanceState.getBoolean(PRINTER_DRAWER_OPEN, false)
        }
        setContent {
            // Back with unsaved changes, from any area, asks in the Project area first.
            BackHandler(enabled = project.view.dirty) {
                area = R.string.nav_project
                project.leave(::finish)
            }
            // Dismissing an open floating printer drawer takes priority over leaving the project.
            BackHandler(enabled = printerDrawerOpen) {
                printerDrawerOpen = false
            }
            // A finished slice opens in Preview, as desktop Orca turns to its preview once a plate is sliced.
            val sliced = prepare.sliced
            LaunchedEffect(sliced) {
                sliced ?: return@LaunchedEffect
                preview.openSlice(sliced.file, sliced.name, sliced.revision)
                area = R.string.nav_preview
                prepare.slicedShown()
            }
            // Output of a state the project has left is withdrawn wherever it is shown.
            val revision = project.view.revision
            LaunchedEffect(revision) { preview.projectChanged(revision) }
            // The credentials this device holds now are struck from every diagnostic event recorded while it does.
            val token = prepare.state.token
            val apiKey = device.state.apiKey
            LaunchedEffect(token, apiKey) { DiagnosticsLog.secrets = listOf(token, apiKey).filter { it.isNotEmpty() } }
            var state by remember { mutableIntStateOf(R.string.workspace_loading) }
            LaunchedEffect(Unit) {
                state = withContext(Dispatchers.Default) {
                    try {
                        CoreCompatibility.verify()
                        R.string.workspace_development
                    } catch (_: LinkageError) {
                        R.string.workspace_unavailable
                    } catch (_: IllegalStateException) {
                        R.string.workspace_unavailable
                    }
                }
            }
            val dark = ThemeChoice.dark(themeChoice, isSystemInDarkTheme())
            // The system bars' icons follow the theme shown, not only the system's.
            LaunchedEffect(dark) {
                val bars = if (dark) SystemBarStyle.dark(TRANSPARENT) else SystemBarStyle.light(TRANSPARENT, TRANSPARENT)
                enableEdgeToEdge(statusBarStyle = bars, navigationBarStyle = bars)
            }
            val switch = remember(dark) {
                ThemeSwitchState(dark) {
                    val chosen = ThemeChoice.toggled(dark)
                    themePreference.stored = chosen
                    themeChoice = chosen
                }
            }
            val xrCapabilities by xrAdapter.capabilities.collectAsState()
            val inFullSpace = xrCapabilities.spaceMode == dev.orcaxr.nativeapp.xr.XrSpaceMode.FULL_SPACE
            OrcaTheme(inFullSpace || dark) { CompositionLocalProvider(
                androidx.compose.material3.LocalMinimumInteractiveComponentSize provides
                    if (inFullSpace) dev.orcaxr.nativeapp.xr.ui.XrSpatialTokens.MinTouchTarget else 48.dp,
                dev.orcaxr.nativeapp.xr.LocalXrAdapter provides xrAdapter,
                dev.orcaxr.nativeapp.xr.LocalXrCapabilities provides xrCapabilities,
                LocalThemeSwitch provides switch,
                LocalCommandPalette provides {
                    paletteFromKeys = false
                    palette = true
                },
                LocalActionRunner provides ::runAction,
                LocalActionStates provides remember { { action: ProjectActionState -> actionState(action) } },
            ) { OrcaMotionScope(reduceMotion) { FocusVisibleTheme {
                val currentFocusManager = androidx.compose.ui.platform.LocalFocusManager.current
                androidx.compose.runtime.SideEffect { focusManager = currentFocusManager }
                val ready = state == R.string.workspace_development
                val windowLayoutInfo by remember(this) {
                    WindowInfoTracker.getOrCreate(this).windowLayoutInfo(this)
                }.collectAsState(initial = null)
                val density = LocalDensity.current
                val debugOverride by FoldPostureSource.override.collectAsState()
                val posture = remember(windowLayoutInfo, density, debugOverride) {
                    FoldPostureSource.resolvePosture(windowLayoutInfo, density.density)
                }
                LaunchedEffect(area, inFullSpace) {
                    if (inFullSpace || area == R.string.nav_device || area == R.string.nav_project) {
                        printerDrawerOpen = false
                    }
                }
                androidx.compose.runtime.SideEffect {
                    latestPrinterDrawerOpen = printerDrawerOpen
                }
                val snackbar = remember { SnackbarHostState() }
                // A drop's refusals and an export's outcome: each one's own, so the same words shown again show again.
                var refused by remember { mutableStateOf<Refusal?>(null) }
                ExportHost(exports, prepare, show = { refused = Refusal(it) }, run = ::runAction)
                LaunchedEffect(refused) {
                    refused?.let { snackbar.showSnackbar(it.text, withDismissAction = true, duration = SnackbarDuration.Long) }
                }
                LaunchedEffect(project.messageSeq) {
                    if (project.messageSeq > 0) {
                        project.message?.let { snackbar.showSnackbar(it, withDismissAction = true, duration = SnackbarDuration.Long) }
                    }
                }
                // Over the window while a file is dragged across it, as the browser's drop overlay.
                var over by remember { mutableStateOf(false) }
                val target = remember {
                    object : DragAndDropTarget {
                        override fun onEntered(event: DragAndDropEvent) {
                            over = true
                        }

                        override fun onExited(event: DragAndDropEvent) {
                            over = false
                        }

                        override fun onEnded(event: DragAndDropEvent) {
                            over = false
                        }

                        override fun onDrop(event: DragAndDropEvent): Boolean {
                            over = false
                            return drop(event.toAndroidDragEvent()) { refused = Refusal(it) }
                        }
                    }
                }
                Box(
                    Modifier.fillMaxSize()
                        // Before whichever control has the focus: the window's own keys (Ctrl/⌘ K, the paint palette's digits).
                        .onPreviewKeyEvent { event -> windowKey(event.nativeKeyEvent) }
                        .dragAndDropTarget(shouldStartDragAndDrop = { ready }, target = target),
                ) {
                    if (inFullSpace) {
                        workspaceShown = area == R.string.nav_workspace || area == R.string.nav_prepare || area == R.string.nav_project
                        dev.orcaxr.nativeapp.xr.ui.SpatialCockpit(
                            activeArea = area,
                            onSelectArea = { area = it },
                            projectModel = project,
                            prepareModel = prepare,
                            previewModel = preview,
                            deviceModel = device,
                            telemetryHost = telemetryHost,
                            modifier = Modifier.fillMaxSize(),
                            overlayContent = {
                                Box(Modifier.fillMaxSize()) {
                                    if (ready) {
                                        dev.orcaxr.nativeapp.ai.VoiceActivePill(
                                            model = voiceModel,
                                            onOpenFullAssistant = { project.openAiAssistantDialog() },
                                            modifier = Modifier
                                                .align(Alignment.TopCenter)
                                                .padding(16.dp),
                                        )
                                        Box(
                                            Modifier
                                                .align(Alignment.BottomEnd)
                                                .padding(16.dp)
                                        ) {
                                            dev.orcaxr.nativeapp.ai.VoiceHeaderTrigger(
                                                model = voiceModel,
                                                onOpenFullAssistant = { project.openAiAssistantDialog() },
                                            )
                                        }
                                    }
                                    SnackbarHost(
                                        hostState = snackbar,
                                        modifier = Modifier
                                            .align(Alignment.BottomCenter)
                                            .padding(16.dp)
                                    )
                                }
                            }
                        )
                    } else {
                        StudioShell(
                            destinations = AREAS,
                            area = area,
                            onSelectArea = { area = it },
                            ready = ready,
                            startupStateText = state,
                            posture = posture,
                            project = project,
                            prepare = prepare,
                            preview = preview,
                            device = device,
                            voiceModel = voiceModel,
                            telemetryHost = telemetryHost,
                            printerDrawerOpen = printerDrawerOpen,
                            onSetPrinterDrawerOpen = { printerDrawerOpen = it },
                            snackbar = snackbar,
                            onOpenPalette = {
                                paletteFromKeys = false
                                palette = true
                            },
                            onRunAction = ::runAction,
                            onToggleXrSpace = if (xrCapabilities.isSpatialSupported) {
                                { runAction("spatial_toggle_space") }
                            } else {
                                null
                            },
                            onLayoutChanged = { activePosture, snapshot ->
                                latestPostureTag = activePosture.telemetryName
                                latestShellLayout = snapshot
                                workspaceShown = area == R.string.nav_workspace || snapshot.viewport == "workspace"
                            },
                            modifier = Modifier.fillMaxSize(),
                        )
                    }
                    if (over) DropPrompt()
                }
                // Destructive print/object confirmations wait above whichever area is shown (single host).
                DeviceConfirmationDialogs(device, device.state)
                // A send's confirmation waits above whichever area is shown: the operator may have moved on.
                device.sendConfirmation?.let { pending ->
                    SendDialog(
                        view = pending.view,
                        onDecide = device::answerSend,
                        keepLiveUpdate = device.state.keepLiveUpdateWhilePrinting,
                        onKeepLiveUpdateChanged = device::setKeepLiveUpdateWhilePrinting,
                        onUseAlreadyUploaded = device::useAlreadyUploaded,
                        onEvaluateSpoolman = device::evaluateSpoolmanForHeadMap,
                        onFetchFileToRemap = device::fetchFileToRemap,
                    )
                }
                // The command palette, over whichever area is shown, once the app is ready.
                if (palette && ready) {
                    // What the palette's Slice and Send are judged by, kept current while it is open, whichever area shows.
                    FollowSlicing(prepare, project)
                    CommandPalette(project, paletteFromKeys, onDismiss = { palette = false }, run = ::runAction)
                }
                val urlToOpen = project.urlRequest
                LaunchedEffect(urlToOpen) {
                    urlToOpen?.let { url ->
                        project.urlHandled()
                        try {
                            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                        } catch (_: Exception) {}
                    }
                }
                if (project.showShortcutsDialog) ShortcutsDialog(project::dismissShortcutsDialog)
                if (project.showAboutDialog) AboutDialog(project::dismissAboutDialog)
                if (project.showMcpSettingsDialog) McpSettingsDialog(project::dismissMcpSettingsDialog)
                project.pendingParametricOverride?.let { pending ->
                    dev.orcaxr.nativeapp.project.ParametricOverrideDialog(
                        pending = pending,
                        onOverwrite = {
                            project.resolveParametricOverride(
                                dev.orcaxr.nativeapp.mcp.tools.ModelingTools.OverrideDecision.OVERWRITE,
                            )
                        },
                        onForkNewObject = {
                            project.resolveParametricOverride(
                                dev.orcaxr.nativeapp.mcp.tools.ModelingTools.OverrideDecision.FORK_NEW_OBJECT,
                            )
                        },
                        onCancel = {
                            project.resolveParametricOverride(
                                dev.orcaxr.nativeapp.mcp.tools.ModelingTools.OverrideDecision.CANCEL,
                            )
                        },
                    )
                }
                if (project.showAiAssistantDialog) {
                    AiAssistantDialog(
                        onDismiss = project::dismissAiAssistantDialog,
                        onSupportInterfaceHandoff = { pendingSupportInterfaceHandoff = it },
                    )
                }
                pendingSupportInterfaceHandoff?.let { handoff ->
                    androidx.compose.material3.AlertDialog(
                        onDismissRequest = { pendingSupportInterfaceHandoff = null },
                        title = {
                            androidx.compose.material3.Text(
                                androidx.compose.ui.res.stringResource(R.string.support_interface_voice_confirm_title),
                            )
                        },
                        text = {
                            androidx.compose.material3.Text(
                                androidx.compose.ui.res.stringResource(
                                    R.string.support_interface_voice_confirm_detail,
                                    handoff.confirmSlot.toString(),
                                    handoff.safePresetName,
                                ),
                            )
                        },
                        confirmButton = {
                            androidx.compose.material3.Button(
                                onClick = {
                                    val slot = handoff.confirmSlot
                                    pendingSupportInterfaceHandoff = null
                                    project.applySupportInterface(candidateSlot = slot)
                                },
                            ) {
                                androidx.compose.material3.Text(
                                    androidx.compose.ui.res.stringResource(R.string.support_interface_voice_confirm_apply),
                                )
                            }
                        },
                        dismissButton = {
                            androidx.compose.material3.TextButton(
                                onClick = { pendingSupportInterfaceHandoff = null },
                            ) {
                                androidx.compose.material3.Text(
                                    androidx.compose.ui.res.stringResource(R.string.parametric_override_cancel),
                                )
                            }
                        },
                    )
                }
                if (project.showLanguageDialog) LanguageDialog(project::dismissLanguageDialog)
                if (project.showTutorialDialog) TutorialDialog(project::dismissTutorialDialog)
                if (project.showTipOfTheDayDialog) TipOfTheDayDialog(project::dismissTipOfTheDayDialog)
                if (project.showCheckUpdatesDialog) CheckUpdatesDialog(project::dismissCheckUpdatesDialog)
                if (project.showSetupWizardDialog) SetupWizardDialog(project::dismissSetupWizardDialog, onGoToPrepare = {
                    area = R.string.nav_prepare
                    project.dismissSetupWizardDialog()
                })
                if (project.showPresetLibraryDialog) PresetLibraryDialog(project::dismissPresetLibraryDialog, onOpenPrepare = {
                    area = R.string.nav_prepare
                    project.dismissPresetLibraryDialog()
                })
                if (project.showCalibrationParametersDialog) {
                    project.activeCalibrationWorkflow?.let { workflowId ->
                        dev.orcaxr.nativeapp.project.CalibrationParametersDialog(
                            workflowId = workflowId,
                            conditionsJson = project.currentCalibrationConditionsJson(),
                            onDismiss = project::dismissCalibrationParametersDialog,
                            onGenerate = project::beginCalibrationSession,
                            onExportLineProgram = project::exportCalibrationLineProgram,
                        )
                    }
                }
                if (project.showCalibrationInstructionsDialog) {
                    project.calibrationInstructionsPlanJson?.let { planJson ->
                        dev.orcaxr.nativeapp.project.CalibrationInstructionsDialog(
                            planJson = planJson,
                            onDismiss = project::dismissCalibrationInstructionsDialog,
                        )
                    }
                }
                if (project.showCalibrationHistoryDialog) {
                    dev.orcaxr.nativeapp.project.CalibrationHistoryDialog(
                        historyStore = project.calibrationStore,
                        conditionsJson = project.currentCalibrationConditionsJson(),
                        onDismiss = project::dismissCalibrationHistoryDialog,
                        onRecordResult = {
                            project.dismissCalibrationHistoryDialog()
                            project.showCalibrationRecordDialog = true
                        },
                        onCompare = project::openCalibrationCompare,
                        onRerun = project::rerunCalibrationRecord,
                        onApply = project::applyCalibrationRecord,
                    )
                }
                if (project.showCalibrationRecordDialog) {
                    dev.orcaxr.nativeapp.project.CalibrationRecordResultDialog(
                        onDismiss = project::dismissCalibrationRecordDialog,
                        onSave = project::recordCalibrationResult,
                    )
                }
                if (project.showCalibrationCompareDialog) {
                    val left = project.calibrationCompareLeft
                    val right = project.calibrationCompareRight
                    if (left != null && right != null) {
                        dev.orcaxr.nativeapp.project.CalibrationCompareDialog(
                            leftJson = left,
                            rightJson = right,
                            onDismiss = project::dismissCalibrationCompareDialog,
                        )
                    }
                }
                project.smartPaintSession?.let { session ->
                    dev.orcaxr.nativeapp.project.SmartPaintDialog(
                        session = session,
                        filaments = project.view.filaments.options.filter { !it.mixed },
                        onDismiss = project::cancelSmartPaint,
                        onPropose = project::requestSmartPaintProposal,
                        onApply = project::applySmartPaint,
                    )
                }
            } } } }
        }
    }
}

/** The browser's drop affordance over the window: a dashed outline round its words, read out as they appear. */
@Composable
private fun DropPrompt() {
    val accent = MaterialTheme.colorScheme.primary
    Box(
        Modifier.fillMaxSize().padding(16.dp)
            .background(MaterialTheme.colorScheme.surfaceContainerHighest, RoundedCornerShape(12.dp))
            .drawBehind {
                val width = 2.dp.toPx()
                drawRoundRect(
                    accent,
                    cornerRadius = CornerRadius(12.dp.toPx()),
                    style = Stroke(width, pathEffect = PathEffect.dashPathEffect(floatArrayOf(8.dp.toPx(), 6.dp.toPx()))),
                )
            }
            .semantics { liveRegion = LiveRegionMode.Polite },
        contentAlignment = Alignment.Center,
    ) {
        Text(
            stringResource(R.string.drop_prompt),
            Modifier.padding(24.dp),
            style = MaterialTheme.typography.titleMedium,
            textAlign = TextAlign.Center,
        )
    }
}

/** What a drop refused (or an export did), shown once. */
private class Refusal(val text: String)

/** The area an `R.string.nav_*` label names. */
private fun shellArea(label: Int): ShellArea = when (label) {
    R.string.nav_prepare -> ShellArea.Prepare
    R.string.nav_preview -> ShellArea.Preview
    R.string.nav_device -> ShellArea.Device
    R.string.nav_project -> ShellArea.Project
    else -> ShellArea.Workspace
}

/** The areas in the bar's and rail's order, with generated Material Symbol icons. */
private val AREAS = listOf(
    ShellDestination(R.string.nav_workspace, R.drawable.ic_symbol_grid_view),
    ShellDestination(R.string.nav_prepare, R.drawable.ic_symbol_tune),
    ShellDestination(R.string.nav_preview, R.drawable.ic_symbol_layers),
    ShellDestination(R.string.nav_device, R.drawable.ic_symbol_print),
    ShellDestination(R.string.nav_project, R.drawable.ic_symbol_folder_open),
)

/** System bars drawn over the app's own background: no scrim. */
private const val TRANSPARENT = android.graphics.Color.TRANSPARENT

private const val AREA = "area"
private const val PRINTER_DRAWER_OPEN = "printer_drawer_open"
private const val ANDROID_13 = 33

/** How long a stopping activity waits for its unsaved work to be captured; a capture still
 * running then (behind longer work, or a large project) is left to finish on its own. */
private const val LEAVE_CAPTURE_WAIT_MS = 2_000L
