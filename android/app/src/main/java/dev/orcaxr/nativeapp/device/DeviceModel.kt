package dev.orcaxr.nativeapp.device

import android.app.Application
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import dev.orcaxr.core.AndroidLocalNetwork
import dev.orcaxr.core.AndroidPrinterDiscovery
import dev.orcaxr.core.AppCredentialVault
import dev.orcaxr.core.DeviceRefusal
import dev.orcaxr.core.DeviceTextStore
import dev.orcaxr.core.DeviceWorkspace
import dev.orcaxr.core.DiscoveryProbe
import dev.orcaxr.core.DiscoveryProposal
import dev.orcaxr.core.CameraFrameException
import dev.orcaxr.core.PrintHistory
import dev.orcaxr.core.Diagnostics
import dev.orcaxr.core.PrintJobCommandException
import dev.orcaxr.core.PrinterCamera
import dev.orcaxr.core.PrinterConsole
import dev.orcaxr.core.PrintJobArtifacts
import dev.orcaxr.core.PrintSendProgress
import dev.orcaxr.core.PrinterExchanges
import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.send.PrintMonitorService
import dev.orcaxr.nativeapp.send.PrinterMonitorCoordinator
import dev.orcaxr.nativeapp.send.SendDialogView
import dev.orcaxr.nativeapp.send.SendGcodeInspection
import dev.orcaxr.nativeapp.send.SendState
import dev.orcaxr.nativeapp.send.SendWords
import dev.orcaxr.nativeapp.send.SliceToSend
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionException
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** The printer directory's stored text, in a private preferences file. */
class PreferencesTextStore(context: Context, file: String, private val key: String) : DeviceTextStore {
    private val preferences = context.getSharedPreferences(file, Context.MODE_PRIVATE)
    override fun read(): String? = preferences.getString(key, null)
    override fun write(text: String) {
        check(preferences.edit().putString(key, text).commit()) { "storage_failed" }
    }
}

/** One printer as the list shows it. */
data class PrinterRow(val id: String, val name: String, val address: String)

/** A command the operator must confirm, and how to answer. */
class PendingConfirmation(val intent: ProjectIntents.PrintJobCommandIntent, val answer: CompletableFuture<Boolean>)

/** Something the operator must confirm before it is done. */
class PendingAsk(val title: String, val detail: String, val confirm: String, val action: () -> Unit)

/** A send waiting for the operator: the browser's dialog for it, and how to answer. */
class PendingSend(val view: SendDialogView, val answer: CompletableFuture<ProjectIntents.PrintWorkflowDecision>)

/** The active printer's files: the folder shown, its listing, and the file chosen. */
data class FilesView(
    val path: String = "",
    val listing: ProjectIntents.PrinterStorageListing? = null,
    val selected: ProjectIntents.PrinterStorageMetadata? = null,
    val thumbnail: Bitmap? = null,
    val loading: Boolean = false,
)

/** A page of the printer's history, each job described as the browser's panel does. */
data class HistoryView(
    val jobs: List<Pair<ProjectIntents.PrintHistoryJob, ProjectIntents.PrintHistoryJobView>> = emptyList(),
    val pager: ProjectIntents.PrintHistoryPageView? = null,
    val totals: String = "",
    val loading: Boolean = false,
)

/** The console's transcript (bounded, redacted on the way in) and the printer's macros. */
data class ConsoleView(
    val lines: List<ProjectIntents.ConsoleLine> = emptyList(),
    val macros: List<ProjectIntents.PrinterMacro> = emptyList(),
)

/** The printer's cameras, the one shown and its latest frame. */
data class CameraView(
    val cameras: List<ProjectIntents.PrinterCamera> = emptyList(),
    val selected: Int = 0,
    val frame: ByteArray? = null,
    val failure: String? = null,
    val description: String = "",
    val bitmap: Bitmap? = null,
)

/** A printer discovery found and verified, as the list shows it; [savedAs] names the saved printer at that machine. */
data class ProposalRow(val key: String, val name: String, val address: String, val needsKey: Boolean, val savedAs: String?)

/** Discovery: whether it is looking, whether it has looked, and what it proposes. */
data class DiscoveryView(val searching: Boolean = false, val searched: Boolean = false, val proposals: List<ProposalRow> = emptyList())

/** What the Device screen shows: a projection of the workspace, never a second copy of it. */
data class DeviceState(
    val printers: List<PrinterRow> = emptyList(),
    val activeId: String? = null,
    val apiKey: String = "",
    val remember: Boolean = true,
    val localNetworkBlocked: Boolean = false,
    val localNetworkGranted: Boolean = true,
    val discovery: DiscoveryView = DiscoveryView(),
    val connected: Boolean = false,
    val connecting: Boolean = false,
    /** The connection in a few words, with the transport's own code when it failed. */
    val connection: String = "",
    val summary: ProjectIntents.PrinterStatusSummary? = null,
    /** Wall-clock estimated finish time (e.g. `2:35 PM` or `Tomorrow 8:12 AM`), hidden when paused/stale/early. */
    val estimatedFinishTime: String? = null,
    val commands: List<ProjectIntents.PrintJobCommandDescriptor> = emptyList(),
    val excludeObject: ProjectIntents.ExcludeObjectState? = null,
    val spoolman: ProjectIntents.SpoolmanInventory? = null,
    val spoolBindings: Map<Int, Long> = emptyMap(),
    val keepLiveUpdateWhilePrinting: Boolean = true,
    val snapshot: ProjectIntents.PrintJobSnapshot? = null,
    val capabilities: ProjectIntents.PrinterCapabilities? = null,
    val hasCavityLed: Boolean = false,
    val hasPauseAtLayer: Boolean = false,
    val cavityLedOn: Boolean? = null,
    val pauseAfterLayer: Long? = null,
    val speedFactor: Double? = null,
    val fanSpeed: Double? = null,
    val activePhysicalHead: Long? = null,
    val heads: List<ProjectIntents.ToolHeadStatus> = emptyList(),
    val u1FirmwareTooOld: Boolean = false,
    val liveControlPending: Set<String> = emptySet(),
    val followingPrint: Boolean = false,
    val monitorState: String = "idle",
    /** True while isolated offline Demo U1 mode (`demo://u1`) is active. */
    val demoMode: Boolean = false,
)

private const val TRANSCRIPT_LINES = 200
private const val HISTORY_PAGE = 20.0

/**
 * The Device area's host adapter: it owns the [DeviceWorkspace], runs every
 * call that may block (storage, the Keystore, name resolution, the session)
 * on one worker thread, and publishes a [DeviceState] projection to Compose on
 * the main thread. Sends to the active printer run here too, through the
 * workspace's shared workflow: Prepare offers its finished slice, the
 * operator confirms in the browser's dialog ([sendConfirmation]), and [send]
 * reports progress and the outcome in the browser's words.
 */
class DeviceModel(application: Application) : AndroidViewModel(application) {
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor { runnable -> Thread(runnable, "device-model") }
    private lateinit var workspace: DeviceWorkspace
    private lateinit var finder: AndroidPrinterDiscovery
    private var subscription: AutoCloseable? = null
    private var demoAdapter: dev.orcaxr.core.DemoMoonrakerAdapter? = null
    private var demoSession: dev.orcaxr.core.PrinterSessionClient? = null
    private var demoSubscription: AutoCloseable? = null
    private var liveTwinBytes: ByteArray? = null
    private fun activeSession(): dev.orcaxr.core.PrinterSessionClient = demoSession ?: workspace.session
    private fun string(resId: Int): String = getApplication<Application>().getString(resId)
    private fun string(resId: Int, vararg args: Any): String = getApplication<Application>().getString(resId, *args)
    private val app: Application get() = getApplication()
    private var prepareTicker: Runnable? = null
    private fun stopPrepareTicker() {
        prepareTicker?.let { main.removeCallbacks(it) }
        prepareTicker = null
    }

    var state by mutableStateOf(DeviceState())
        private set
    var message by mutableStateOf<String?>(null)
        private set
    var confirmation by mutableStateOf<PendingConfirmation?>(null)
        private set
    var ask by mutableStateOf<PendingAsk?>(null)
        private set
    var files by mutableStateOf(FilesView())
        private set
    var history by mutableStateOf(HistoryView())
        private set
    var console by mutableStateOf(ConsoleView())
        private set
    var cameras by mutableStateOf(CameraView())
        private set
    /** The send in progress or the last one's outcome, in the browser's status words. */
    var sendState by mutableStateOf(SendState())
        private set
    /** The confirmation a send waits for, shown above every area. */
    var sendConfirmation by mutableStateOf<PendingSend?>(null)
        private set
    /** Wave 4 Live 3D Print Twin observable state (isolated from PreviewModel & ProjectState). */
    var liveTwin by mutableStateOf(LiveTwinState())
        private set
    private val motionTimeline = MotionTimeline()
    private val exclusionJournal by lazy { ExclusionStopLayerJournal(app) }
    private var liveTwinScene: dev.orcaxr.renderer.filament.FilamentScene? = null
    private var liveTwinPlan: dev.orcaxr.core.LivePrintPlanClient? = null
    private var liveTwinSession: dev.orcaxr.core.TwinSessionClient? = null
    private var liveTwinFile: java.io.File? = null
    private var liveTwinJobKey: String? = null
    private var liveTwinTicker: Runnable? = null
    private val liveTwinNozzleBuf = FloatArray(3)
    var requestedTab by mutableStateOf<DeviceTab?>(null)
    var pauseAfterLayerPromptOpen by mutableStateOf(false)
        private set

    // Worker-thread state: the client the transcript listens to, and the camera's routes.
    private var listened: dev.orcaxr.core.MoonrakerClient? = null
    private var listening: AutoCloseable? = null
    private val transcript = ArrayDeque<ProjectIntents.ConsoleLine>()
    private var routes: List<ProjectIntents.CameraMechanism> = emptyList()
    private var route = 0
    private var routeResetCount = 0
    private var u1MonitorActive = false
    private var u1MonitorStartedMs = 0L
    private var lastFrameSignature: Long = 0L
    private val frameDecoder = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "OrcaXRCamDecode").apply { isDaemon = true }
    }
    private val cameraFetch = CameraFetchCoordinator()
    private var searched = false
    @Volatile private var lastTransportError: String? = null
    @Volatile private var lastSentSlice: SliceToSend? = null
    @Volatile private var pendingStartStoredAfterCancel: String? = null
    @Volatile private var userCancelledSend: Boolean = false

    init {
        work {
            workspace = DeviceWorkspace(
                PreferencesTextStore(application, "orcaxr.printers", "directory"),
                // One record with Prepare's slicer token: neither area overwrites the other's change.
                AppCredentialVault.shared(application),
                AndroidLocalNetwork.permission(application),
                // The transport's diagnostics (redacted by the core) reach logcat in debuggable builds only.
                logger = { log ->
                    val text = log.toString()
                    if (application.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0) {
                        android.util.Log.d("OrcaXRPrinter", text)
                    }
                    dev.orcaxr.nativeapp.mcp.McpLogBuffer.log("OrcaXRPrinter", text)
                },
                confirmSend = ::confirmSend,
                onTransportError = { op, detail ->
                    lastTransportError = "$op: $detail"
                    dev.orcaxr.nativeapp.mcp.McpLogBuffer.log("OrcaXRPrinter", "Transport IO error ($op): $detail")
                },
            )
            PrinterMonitorCoordinator.attachWorkspace(application, workspace)
            finder = AndroidPrinterDiscovery(application, workspace.discovery) { work { publish() } }
            subscription = workspace.subscribe { work { publish() } }
            publish()
        }
    }

    private fun text(units: List<Int>) = String(CharArray(units.size) { units[it].toChar() })

    private fun work(task: () -> Unit) {
        worker.execute {
            try {
                task()
            } catch (refused: DeviceRefusal) {
                main.post { message = refused.message }
            } catch (refused: PrintJobCommandException) {
                main.post { message = refused.message }
            } catch (failure: ExecutionException) {
                main.post { message = failure.cause?.message ?: failure.message }
            } catch (failure: Exception) {
                main.post { message = failure.message }
            }
        }
    }

    private fun units(text: String) = text.map { it.code }
    private val absent = ProjectIntents.Empty

    /** The secrets the transcript strikes out: the active printer's key. */
    private fun secrets(): List<List<Int>> =
        workspace.active?.let { workspace.apiKey(text(it.id)) }?.takeIf { it.isNotEmpty() }?.let { listOf(units(it)) } ?: emptyList()

    private fun appendLine(line: ProjectIntents.ConsoleLine) {
        transcript.addLast(line)
        while (transcript.size > TRANSCRIPT_LINES) transcript.removeFirst()
        val lines = transcript.toList()
        main.post { console = console.copy(lines = lines) }
    }

    /** Listens to the current connection's console responses; a new connection replaces the old. */
    private fun listen() {
        val client = workspace.session.client
        if (client === listened) return
        listening?.close()
        listened = client
        listening = client?.subscribeNotifications { notification ->
            work {
                PrinterConsole.notification(
                    ProjectIntents.ConsoleNotificationRequest(units(notification.method), secrets()),
                    notification.params,
                ).let { it as? ProjectIntents.OptionalConsoleLine.Value }?.let { appendLine(it.value) }
            }
        }
    }

    private fun exchanges(): PrinterExchanges =
        workspace.exchanges() ?: throw IllegalStateException("Connect to the printer first.")

    private fun failure(result: Any?): String? = when (result) {
        is ProjectIntents.PrinterStorageResult.Failed -> text(result.value.message)
        is ProjectIntents.PrintHistoryResult.Failed -> text(result.value.message)
        is ProjectIntents.ConsoleResult.Failed -> text(result.value.message)
        is ProjectIntents.CameraListResult.Failed -> text(result.value.message)
        else -> null
    }

    private fun key(proposal: DiscoveryProposal) = "${proposal.candidate.host}:${proposal.candidate.port}"

    /** Recomputes the projection on the worker and publishes it. */
    private fun publish() {
        listen()
        val found = workspace.discovery
        val discovery = DiscoveryView(
            searching = finder.browsing || found.probing > 0,
            searched = searched,
            proposals = found.proposals.map { proposal ->
                ProposalRow(
                    key(proposal), proposal.name, "${proposal.candidate.host} · port ${proposal.candidate.port}",
                    proposal.probe == DiscoveryProbe.NeedsKey, workspace.savedAs(proposal.candidate)?.let { text(it.name) },
                )
            },
        )
        val directory = workspace.directory
        val inDemo = demoSession != null
        val active = if (inDemo) null else workspace.active
        val activeId = if (inDemo) dev.orcaxr.core.DemoMoonrakerAdapter.DEMO_PRINTER_ID else active?.let { text(it.id) }
        val session = activeSession()
        val connection = session.state
        val snapshot = (session.view.snapshot as? ProjectIntents.OptionalPrintJobSnapshot.Value)?.value
        val capabilities = (snapshot?.capabilities as? ProjectIntents.OptionalPrinterCapabilities.Value)?.value
        val heads = (snapshot?.heads as? ProjectIntents.OptionalToolHeadStatusList.Value)?.value.orEmpty()
        val next = DeviceState(
            printers = directory.printers.map { entry ->
                val port = entry.port.toLong()
                PrinterRow(text(entry.id), text(entry.name), "${text(entry.host)} · port $port")
            },
            activeId = activeId,
            apiKey = if (inDemo) "" else (activeId?.let(workspace::apiKey) ?: ""),
            remember = workspace.credentials.remember,
            localNetworkBlocked = if (inDemo) false else workspace.localNetworkBlocked(),
            localNetworkGranted = if (inDemo) true else workspace.localNetworkGranted(),
            discovery = discovery,
            connected = connection is ProjectIntents.MoonrakerConnectionState.Connected,
            connecting = connection is ProjectIntents.MoonrakerConnectionState.Connecting ||
                connection is ProjectIntents.MoonrakerConnectionState.Reconnecting,
            connection = when (connection) {
                null -> "Not connected"
                is ProjectIntents.MoonrakerConnectionState.Disconnected -> "Disconnected"
                is ProjectIntents.MoonrakerConnectionState.Connecting -> "Connecting…"
                is ProjectIntents.MoonrakerConnectionState.Connected -> if (inDemo) "Connected (Demo U1)" else "Connected"
                is ProjectIntents.MoonrakerConnectionState.Reconnecting ->
                    "Reconnecting (attempt ${connection.value.attempt}) after ${connection.value.lastError.code.name}"
                is ProjectIntents.MoonrakerConnectionState.Error -> "Connection failed: ${connection.value.error.code.name}"
            },
            summary = if (inDemo) {
                workspace.summaryFor(session, configured = true)
            } else if (active != null) {
                workspace.summary()
            } else {
                null
            },
            estimatedFinishTime = if ((inDemo || active != null) && connection is ProjectIntents.MoonrakerConnectionState.Connected) {
                snapshot?.let { snap ->
                    PrintFinishTime.formatForDevice(
                        app,
                        PrintFinishTime.Input(
                            isPrinting = snap.state == ProjectIntents.PrintJobState.Printing,
                            progress = (snap.progress as? ProjectIntents.OptionalFinite.Value)?.value,
                            printDurationS = (snap.printDurationS as? ProjectIntents.OptionalFinite.Value)?.value,
                            estimatedRemainingS = (snap.estimatedRemainingS as? ProjectIntents.OptionalFinite.Value)?.value,
                            stale = false,
                        ),
                    )
                }
            } else {
                null
            },
            commands = session.view.availability,
            excludeObject = if (inDemo) session.excludeObject else if (active != null) workspace.excludeObjectState() else null,
            spoolman = if (inDemo) null else state.spoolman,
            spoolBindings = if (inDemo) emptyMap() else (activeId?.let(::loadSpoolBindings) ?: emptyMap()),
            keepLiveUpdateWhilePrinting = keepLiveUpdateWhilePrinting(),
            snapshot = snapshot,
            capabilities = capabilities,
            hasCavityLed = capabilities?.cavityLedObject is ProjectIntents.OptionalText.Value,
            hasPauseAtLayer = capabilities?.hasPauseAtLayer == true,
            cavityLedOn = (snapshot?.cavityLedOn as? ProjectIntents.OptionalFlag.Value)?.value,
            pauseAfterLayer = (snapshot?.pauseAfterLayer as? ProjectIntents.OptionalCounter.Value)?.value,
            speedFactor = (snapshot?.speedFactor as? ProjectIntents.OptionalFinite.Value)?.value,
            fanSpeed = (snapshot?.fanSpeed as? ProjectIntents.OptionalFinite.Value)?.value,
            activePhysicalHead = (snapshot?.activePhysicalHead as? ProjectIntents.OptionalCounter.Value)?.value,
            heads = heads,
            u1FirmwareTooOld = capabilities?.u1FirmwareTooOld == true,
            liveControlPending = state.liveControlPending,
            followingPrint = !inDemo && activeId != null && PrinterMonitorCoordinator.monitoredPrinterId == activeId && PrintMonitorService.monitoringActive,
            monitorState = if (inDemo) "idle" else PrinterMonitorCoordinator.fgsMode,
            demoMode = inDemo,
        )
        main.post { state = next }
    }

    private val monitorPrefs by lazy {
        getApplication<Application>().getSharedPreferences("orcaxr_print_monitor", Context.MODE_PRIVATE)
    }

    fun keepLiveUpdateWhilePrinting(): Boolean =
        monitorPrefs.getBoolean("keep_live_update", true)

    fun setKeepLiveUpdateWhilePrinting(enabled: Boolean) {
        monitorPrefs.edit().putBoolean("keep_live_update", enabled).apply()
        main.post { state = state.copy(keepLiveUpdateWhilePrinting = enabled) }
        if (!enabled) {
            PrintMonitorService.stopMonitor(app)
        } else {
            work {
                val active = workspace.active ?: return@work
                val connected = workspace.session.state is ProjectIntents.MoonrakerConnectionState.Connected
                if (connected) {
                    PrintMonitorService.startMonitor(
                        context = app,
                        printerId = text(active.id),
                        printerName = text(active.name),
                        printerHost = text(active.host),
                        printerPort = active.port.toInt(),
                        filename = "",
                    )
                }
            }
        }
    }

    /** Toggles Follow Print background monitoring (or in-session monitoring on Android XR). */
    fun toggleFollowPrint(useBackgroundFgs: Boolean = true) = work {
        val active = workspace.active ?: return@work
        val id = text(active.id)
        val name = text(active.name)
        val currentMonitored = PrinterMonitorCoordinator.monitoredPrinterId
        if (currentMonitored == id && PrintMonitorService.monitoringActive) {
            PrintMonitorService.stopMonitor(app)
            main.post {
                state = state.copy(followingPrint = false, monitorState = "idle")
                message = string(R.string.monitor_stopped_following, name)
            }
            return@work
        }
        if (useBackgroundFgs && !AndroidLocalNetwork.permission(app).granted()) {
            main.post { message = string(R.string.device_local_network_needed) }
            return@work
        }
        if (useBackgroundFgs && android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) {
            val notifGranted = app.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) ==
                android.content.pm.PackageManager.PERMISSION_GRANTED
            if (!notifGranted) {
                main.post { message = string(R.string.monitor_notifications_required) }
                return@work
            }
        }
        val startAction = {
            val snap = (workspace.session.view.snapshot as? ProjectIntents.OptionalPrintJobSnapshot.Value)?.value
            val fname = (snap?.filename as? ProjectIntents.OptionalText.Value)?.let { text(it.value) }.orEmpty()
            if (useBackgroundFgs) {
                PrintMonitorService.startMonitor(
                    context = app,
                    printerId = id,
                    printerName = name,
                    printerHost = text(active.host),
                    printerPort = active.port.toInt(),
                    filename = fname,
                    calibrating = false,
                )
            }
            main.post {
                state = state.copy(followingPrint = true, monitorState = if (useBackgroundFgs) "monitoring" else "in_session")
                message = string(R.string.monitor_started_following, name)
            }
        }
        if (useBackgroundFgs && currentMonitored != null && currentMonitored != id && PrintMonitorService.monitoringActive) {
            val prevName = workspace.printerById(currentMonitored)?.let { text(it.name) } ?: currentMonitored
            askFirst(
                title = string(R.string.monitor_switch_title),
                detail = string(R.string.monitor_switch_detail, prevName, name),
                confirm = string(R.string.monitor_switch_confirm),
            ) {
                startAction()
            }
        } else {
            startAction()
        }
    }

    /**
     * Deep-link entry point from Lock-Screen Live Update or Cover Widget Pause button:
     * selects [printerId] if provided, awaits verified live snapshot publication,
     * checks [expectedFilename] against the live job filename (refusing on drift),
     * and only then opens the Pause confirmation dialog.
     */
    fun requestPauseConfirmation(printerId: String?, expectedFilename: String? = null) = work {
        if (!printerId.isNullOrEmpty()) {
            val currentId = workspace.active?.let { text(it.id) }
            if (currentId != printerId) {
                workspace.activate(printerId)
            }
        }
        val active = workspace.active ?: return@work
        val id = text(active.id)
        val session = PrinterMonitorCoordinator.sessionFor(app, id)
        val isConnected = session.state is ProjectIntents.MoonrakerConnectionState.Connected
        if (!isConnected) {
            runCatching { session.connect().get(8, java.util.concurrent.TimeUnit.SECONDS) }
                .onFailure { return@work }
        } else {
            runCatching { session.refresh().get(5, java.util.concurrent.TimeUnit.SECONDS) }
        }
        if (workspace.active?.let { text(it.id) } != id) return@work
        val liveSnap = (session.view.snapshot as? ProjectIntents.OptionalPrintJobSnapshot.Value)?.value
        val liveFilename = (liveSnap?.filename as? ProjectIntents.OptionalText.Value)?.let { text(it.value) }.orEmpty()
        if (!expectedFilename.isNullOrBlank() && liveFilename.isNotBlank() && liveFilename != expectedFilename) {
            main.post {
                message = string(R.string.monitor_pause_job_changed, expectedFilename, liveFilename)
            }
            return@work
        }
        command(ProjectIntents.PrintJobCommand.Pause)
    }

    private val spoolPrefs by lazy {
        getApplication<Application>().getSharedPreferences("orcaxr_spoolman_bindings", Context.MODE_PRIVATE)
    }

    private fun loadSpoolBindings(printerId: String): Map<Int, Long> {
        val raw = spoolPrefs.getString("bindings_$printerId", null).orEmpty()
        if (raw.isBlank()) return emptyMap()
        val out = LinkedHashMap<Int, Long>()
        for (pair in raw.split(",")) {
            val parts = pair.split("=")
            if (parts.size == 2) {
                val head = parts[0].toIntOrNull()
                val spool = parts[1].toLongOrNull()
                if (head != null && spool != null) out[head] = spool
            }
        }
        return out
    }

    fun bindHeadToSpool(toolIndex: Int, spoolId: Long?) {
        val printerId = state.activeId ?: return
        val next = LinkedHashMap(loadSpoolBindings(printerId))
        if (spoolId == null) next.remove(toolIndex) else next[toolIndex] = spoolId
        val encoded = next.entries.joinToString(",") { "${it.key}=${it.value}" }
        spoolPrefs.edit().putString("bindings_$printerId", encoded).apply()
        state = state.copy(spoolBindings = next)
    }

    fun refreshSpoolman() = work {
        val inv = runCatching { workspace.querySpoolmanInventory().get() }.getOrNull()
        main.post { state = state.copy(spoolman = inv) }
    }

    /** Requests operator confirmation to exclude one object from the active Klipper print job. */
    fun requestExcludeObject(objectName: String) = work {
        val view = workspace.session.view
        val epoch = view.generation
        val snap = (view.snapshot as? ProjectIntents.OptionalPrintJobSnapshot.Value)?.value
        val filename = (snap?.filename as? ProjectIntents.OptionalText.Value)?.let { text(it.value) }.orEmpty()
        if (filename.isBlank()) {
            main.post { message = "Active print filename is unknown; cannot exclude object." }
            return@work
        }
        askFirst(
            title = string(R.string.device_exclude_confirm_title, objectName),
            detail = string(R.string.device_exclude_confirm_detail, objectName, filename),
            confirm = string(R.string.device_exclude_confirm_action),
        ) {
            work {
                try {
                    workspace.executeExcludeObject(objectName, epoch, filename).get()
                    recordLiveTwinExclusion(objectName)
                    main.post { message = string(R.string.device_exclude_sent, objectName) }
                } catch (failure: Throwable) {
                    val msg = unwrapFailure(failure)?.message ?: "Exclude object failed."
                    main.post { message = msg }
                }
            }
        }
    }

    /** Re-reads what may have changed outside the app, such as a permission granted in settings. */
    fun refresh() = work { publish() }

    fun dismissMessage() {
        message = null
    }

    fun addPrinter(name: String, address: String, port: Int?) = work {
        workspace.addPrinter(name, address, port)
        main.post { message = "Saved ${name.trim()}." }
    }

    /** Looks for printers that announce themselves on this network; nothing is saved until one is added. */
    fun findPrinters() = work {
        searched = true
        finder.start()
    }

    /** Saves a printer discovery proposed, under the name it gives itself, and makes it the active one. */
    fun addDiscovered(key: String) = work {
        val proposal = workspace.discovery.proposals.firstOrNull { key(it) == key } ?: return@work
        workspace.addDiscovered(proposal)
        val needsKey = proposal.probe == DiscoveryProbe.NeedsKey
        main.post { message = if (needsKey) string(R.string.device_model_saved_needs_key, proposal.name) else string(R.string.device_model_saved, proposal.name) }
    }

    /** Shows a notice the screen itself decided on. */
    fun notify(text: String) {
        message = text
    }

    fun activate(id: String) = work { workspace.activate(id) }

    fun removeActive() = work {
        val id = workspace.active?.let { text(it.id) } ?: return@work
        workspace.removePrinter(id)
    }

    fun setApiKey(key: String) = work {
        val id = workspace.active?.let { text(it.id) } ?: return@work
        workspace.setApiKey(id, key)
    }

    fun setRemember(remember: Boolean) = work {
        workspace.setRemember(remember)
        main.post {
            message = if (remember) {
                string(R.string.device_model_remember_keys)
            } else {
                string(R.string.device_model_forget_keys)
            }
        }
    }

    fun forgetCredentials() = work {
        workspace.forgetCredentials()
        // The browser's words: the slicer token is in the same record.
        main.post { message = string(R.string.device_model_forgot_keys) }
    }

    /** Reports how [future] failed, without holding the worker while it runs. */
    private fun report(future: CompletableFuture<*>) {
        future.whenComplete { _, failure ->
            val cause = (failure as? java.util.concurrent.CompletionException)?.cause ?: failure
            if (cause != null) main.post { message = cause.message }
        }
    }

    fun connect() = work {
        main.post { message = null }
        report(workspace.connect())
    }

    /** Optional read-only passive slot observer (wired by MainActivity -> ProjectModel). */
    @Volatile var onFilamentSlotsObserved: ((List<ProjectIntents.MoonrakerFilamentSlot>) -> Unit)? = null

    /** Optional disconnect/session-change observer (bumps printer session generation in ProjectModel). */
    @Volatile var onConnectionSessionChanged: (() -> Unit)? = null

    fun disconnect() = work {
        workspace.disconnect()
        onConnectionSessionChanged?.invoke()
    }

    /** Sends a job command; one that needs confirming asks the operator first. */
    fun command(command: ProjectIntents.PrintJobCommand) = work {
        val intent = workspace.session.captureIntent(command)
        report(
            workspace.session.execute(intent, dialog = { asked, ended ->
                val answer = CompletableFuture<Boolean>()
                // A session that ends while the dialog is open answers no.
                ended.whenComplete { _, _ -> answer.complete(false) }
                main.post { confirmation = PendingConfirmation(asked, answer) }
                answer.whenComplete { _, _ -> main.post { confirmation = null } }
            }),
        )
    }

    fun answer(confirmed: Boolean) {
        confirmation?.answer?.complete(confirmed)
    }

    fun answerAsk(confirmed: Boolean) {
        val pending = ask ?: return
        ask = null
        if (confirmed) work { pending.action() }
    }

    private fun askFirst(title: String, detail: String, confirm: String, action: () -> Unit) {
        main.post { ask = PendingAsk(title, detail, confirm, action) }
    }

    private fun printerName(): String = workspace.active?.let { text(it.name) } ?: string(R.string.device_model_the_printer)

    // --- Send --------------------------------------------------------------------------------

    @Volatile private var pendingSendToolWeights: List<ProjectIntents.ToolWeight> = emptyList()
    @Volatile private var pendingSendAlreadyLevelsBed: Boolean = false
    @Volatile private var pendingSendAlreadyUploadedPath: String? = null

    private val verifiedUploadPrefs by lazy {
        getApplication<Application>().getSharedPreferences("orcaxr_verified_uploads", Context.MODE_PRIVATE)
    }

    private fun rememberVerifiedUpload(printerId: String?, outputHash: String, remotePath: String, byteLength: Long) {
        if (printerId.isNullOrBlank() || outputHash.isBlank() || remotePath.isBlank() || byteLength <= 0L) return
        verifiedUploadPrefs.edit().putString("$printerId|$outputHash", "$remotePath|$byteLength").apply()
    }

    private fun lookupVerifiedUpload(printerId: String?, outputHash: String, byteLength: Long): String? {
        if (printerId.isNullOrBlank() || outputHash.isBlank() || byteLength <= 0L) return null
        val saved = verifiedUploadPrefs.getString("$printerId|$outputHash", null) ?: return null
        val sep = saved.lastIndexOf('|')
        if (sep <= 0) return null
        val path = saved.substring(0, sep)
        val savedBytes = saved.substring(sep + 1).toLongOrNull() ?: return null
        if (savedBytes != byteLength) return null
        return runCatching {
            val res = exchanges().storage(ProjectIntents.PrinterStorageOperation.Metadata(ProjectIntents.PrinterText(units(path))))
                .get(3, java.util.concurrent.TimeUnit.SECONDS).result
            val meta = (res as? ProjectIntents.PrinterStorageResult.Metadata)?.value ?: return@runCatching null
            val remoteSize = (meta.sizeBytes as? ProjectIntents.OptionalFinite.Value)?.value?.toLong()
            if (remoteSize == byteLength) path else null
        }.getOrNull()
    }

    private val gcodeCache: dev.orcaxr.core.GcodeFileCache by lazy {
        dev.orcaxr.core.GcodeFileCache(java.io.File(app.cacheDir, "gcode_twin"))
    }

    /** Bounded disk cache for streamed Moonraker G-code files (256 MiB LRU). */
    fun gcodeFileCache(): dev.orcaxr.core.GcodeFileCache = gcodeCache

    /** Re-evaluates Spoolman warnings against cached workflow facts during Confirming (zero network I/O). */
    fun evaluateSpoolmanForHeadMap(
        toolHeadMap: List<ProjectIntents.ToolHeadMappingEntry>,
    ): ProjectIntents.SpoolmanCheckReply? {
        if (!::workspace.isInitialized) return null
        return runCatching {
            (workspace.evaluateSpoolman(toolHeadMap) as? ProjectIntents.OptionalSpoolmanCheckReply.Value)?.value
        }.getOrNull()
    }

    /** Asks the operator; a send that stops waiting (cancelled, its session ended) withdraws the dialog, sending nothing. */
    private fun confirmSend(
        input: ProjectIntents.PrintWorkflowConfirmation,
        withdrawn: CompletableFuture<Unit>,
    ): CompletableFuture<ProjectIntents.PrintWorkflowDecision> {
        val spoolmanReply = (input.spoolmanCheck as? ProjectIntents.OptionalSpoolmanCheckReply.Value)?.value
        val answer = CompletableFuture<ProjectIntents.PrintWorkflowDecision>()
        val alreadyLevels = !input.stored && pendingSendAlreadyLevelsBed
        val alreadyUploaded = if (input.stored) null else pendingSendAlreadyUploadedPath
        val pending = PendingSend(
            SendDialogView(
                input,
                spoolmanReply,
                gcodeAlreadyLevelsBed = alreadyLevels,
                alreadyUploadedPath = alreadyUploaded,
            ),
            answer,
        )
        withdrawn.whenComplete { _, _ -> answer.complete(SendDialogView.CANCEL) }
        main.post { if (!answer.isDone) sendConfirmation = pending }
        answer.whenComplete { _, _ -> main.post { if (sendConfirmation === pending) sendConfirmation = null } }
        return answer
    }

    /** The operator's answer to the send dialog. */
    fun answerSend(decision: ProjectIntents.PrintWorkflowDecision) {
        sendConfirmation?.answer?.complete(decision)
    }

    /** Cancels a redundant upload confirmation and immediately starts the verified already-uploaded file on the printer. */
    fun useAlreadyUploaded(path: String) {
        pendingStartStoredAfterCancel = path
        answerSend(SendDialogView.CANCEL)
    }

    /** Retries the most recent failed send if the slice is still current. */
    fun retryLastSend() {
        val slice = lastSentSlice
        if (slice != null && slice.isCurrent()) {
            send(slice)
        } else {
            sendState = SendState(status = SendWords.SLICE_FIRST)
        }
    }

    /**
     * "Send to Printer" (the browser's `sendToPrinter` and its shell's
     * submission handler): [slice] — `null`, or no longer current, is refused
     * in the browser's words — is opened as an artifact (its digest and tool
     * usage read by the shared core) and sent to the active printer.
     */
    fun send(slice: SliceToSend?) {
        if (sendState.busy) {
            sendState = sendState.copy(status = SendWords.BUSY)
            return
        }
        if (slice == null || !slice.isCurrent()) {
            sendState = SendState(status = SendWords.SLICE_FIRST)
            return
        }
        val printerLabel = state.activeId?.let { id -> state.printers.firstOrNull { it.id == id }?.name } ?: "Printer"
        lastSentSlice = slice
        lastTransportError = null
        pendingStartStoredAfterCancel = null
        userCancelledSend = false
        cancelCameraFrame()
        PrintMonitorService.start(app, printerLabel, slice.filename)
        PrintMonitorService.onCancel = { cancelSend() }
        val totalFileBytes = slice.file.length().coerceAtLeast(0L)
        sendState = SendState(
            busy = true,
            status = SendWords.phase(ProjectIntents.PrintSubmissionPhase.Checking, slice.filename),
            phase = ProjectIntents.PrintSubmissionPhase.Checking,
            totalBytes = totalFileBytes,
        )
        val finish = { status: String, error: Boolean, cancelled: Boolean, storedPath: String?, startMonitorFor: Pair<ProjectIntents.PrinterEntry, String>? ->
            stopPrepareTicker()
            pendingSendAlreadyLevelsBed = false
            pendingSendAlreadyUploadedPath = null
            PrintMonitorService.onCancel = null
            if (startMonitorFor != null && keepLiveUpdateWhilePrinting()) {
                val (printer, startedFile) = startMonitorFor
                PrintMonitorService.startMonitor(
                    context = app,
                    printerId = text(printer.id),
                    printerName = text(printer.name),
                    printerHost = text(printer.host),
                    printerPort = printer.port.toInt(),
                    filename = startedFile,
                    calibrating = true,
                )
            } else {
                PrintMonitorService.stop(app)
            }
            main.post {
                val succeeded = !error && !cancelled
                sendState = SendState(
                    busy = false,
                    status = status,
                    phase = if (succeeded) ProjectIntents.PrintSubmissionPhase.Completed else if (error) sendState.phase else null,
                    progress = if (succeeded) 1f else null,
                    error = error,
                    cancelled = cancelled,
                    canRetry = error && storedPath == null && lastSentSlice?.isCurrent() == true,
                    storedPath = storedPath,
                )
            }
        }
        work {
            val activePrinterId = workspace.active?.let { text(it.id) }
            val artifact = try {
                pendingSendAlreadyLevelsBed = SendGcodeInspection.hasBuiltInBedLeveling(slice.file)
                pendingSendToolWeights = runCatching {
                    val maxScan = minOf(slice.file.length(), 16L * 1024L * 1024L).toInt()
                    val headTail = if (slice.file.length() <= maxScan) {
                        slice.file.readBytes()
                    } else {
                        java.io.RandomAccessFile(slice.file, "r").use { raf ->
                            val head = ByteArray(128 * 1024)
                            val tail = ByteArray(128 * 1024)
                            val hLen = raf.read(head).coerceAtLeast(0)
                            raf.seek((raf.length() - tail.size).coerceAtLeast(0L))
                            val tLen = raf.read(tail).coerceAtLeast(0)
                            head.copyOf(hLen) + tail.copyOf(tLen)
                        }
                    }
                    dev.orcaxr.core.PrinterTools.artifactToolWeights(headTail)
                }.getOrDefault(emptyList())
                val shortTowerVerification = dev.orcaxr.nativeapp.send.SendShortTowerVerification.readFromSidecar(slice.file)
                val opened = PrintJobArtifacts.open(
                    slice.file,
                    slice.filename,
                    slice.plateName,
                    slice.isCurrent,
                    shortTowerVerification,
                )
                try {
                    dev.orcaxr.nativeapp.send.SendShortTowerVerification.validateForSend(
                        shortTowerVerification,
                        opened.outputHash,
                    )
                } catch (blocked: Throwable) {
                    opened.close()
                    throw blocked
                }
                opened
            } catch (failure: Exception) {
                val msg = failure.message?.trim()?.ifEmpty { null } ?: failure.javaClass.simpleName
                android.util.Log.e("OrcaXRSend", "Opening artifact failed: $msg", failure)
                finish(SendWords.failed(msg), true, false, null, null)
                return@work
            }
            pendingSendAlreadyUploadedPath = lookupVerifiedUpload(activePrinterId, artifact.outputHash, artifact.byteLength)
            var lastNotifiedPercent = -1
            var lastNotifiedAtMs = 0L
            var lastLoggedPercent = -1
            var lastLoggedAtMs = 0L
            val progress = PrintSendProgress(
                onPhase = { phase ->
                    main.post {
                        if (sendState.busy) {
                            stopPrepareTicker()
                            val baseText = SendWords.phase(phase, slice.filename)
                            dev.orcaxr.nativeapp.mcp.McpLogBuffer.log("OrcaXRSend", "Phase: $phase - $baseText")
                            val isUploading = phase == ProjectIntents.PrintSubmissionPhase.Uploading
                            sendState = sendState.copy(
                                status = baseText,
                                phase = phase,
                                progress = if (isUploading) 0f else null,
                                uploadedBytes = if (isUploading) 0L else sendState.uploadedBytes,
                                totalBytes = if (isUploading) artifact.byteLength else sendState.totalBytes,
                                speedBytesPerSec = null,
                                etaSeconds = null,
                            )
                            PrintMonitorService.update(
                                app,
                                baseText,
                                progressPercent = if (isUploading) 0 else -1,
                                indeterminate = !isUploading,
                            )

                            if (phase == ProjectIntents.PrintSubmissionPhase.Preparing) {
                                val started = System.currentTimeMillis()
                                val ticker = object : Runnable {
                                    override fun run() {
                                        if (!sendState.busy) return
                                        val elapsedMs = System.currentTimeMillis() - started
                                        val seconds = elapsedMs / 1000
                                        val clock = "${seconds / 60}m ${(seconds % 60).toString().padStart(2, '0')}s"
                                        val text = "$baseText ($clock elapsed)"
                                        sendState = sendState.copy(status = text)
                                        PrintMonitorService.update(app, text, progressPercent = -1, indeterminate = true)
                                        main.postDelayed(this, 1000)
                                    }
                                }
                                prepareTicker = ticker
                                main.postDelayed(ticker, 1000)
                            }
                        }
                    }
                },
                onUploadProgress = { written, total, elapsedMs ->
                    val snapshot = SendWords.uploadProgress(slice.filename, written, total, elapsedMs)
                    val now = System.currentTimeMillis()
                    val shouldNotify = snapshot.percent != lastNotifiedPercent || now - lastNotifiedAtMs >= 1000L
                    if (shouldNotify) {
                        lastNotifiedPercent = snapshot.percent
                        lastNotifiedAtMs = now
                    }
                    val shouldLog = snapshot.percent != lastLoggedPercent || now - lastLoggedAtMs >= 10_000L
                    if (shouldLog) {
                        lastLoggedPercent = snapshot.percent
                        lastLoggedAtMs = now
                        dev.orcaxr.nativeapp.mcp.McpLogBuffer.log("OrcaXRSend", "Upload progress: ${snapshot.status}")
                    }
                    main.post {
                        if (sendState.busy && sendState.phase == ProjectIntents.PrintSubmissionPhase.Uploading) {
                            sendState = sendState.copy(
                                status = snapshot.status,
                                progress = snapshot.progress,
                                uploadedBytes = written,
                                totalBytes = total,
                                speedBytesPerSec = snapshot.speedBytesPerSec,
                                etaSeconds = snapshot.etaSeconds,
                            )
                            if (shouldNotify) {
                                PrintMonitorService.update(
                                    app,
                                    snapshot.status,
                                    progressPercent = snapshot.percent,
                                    indeterminate = false,
                                )
                            }
                        }
                    }
                },
            )
            val sent = try {
                val bindings = activePrinterId?.let(::loadSpoolBindings).orEmpty()
                    .map { (tool, spool) -> ProjectIntents.SpoolBinding(tool.toLong(), spool) }
                workspace.send(
                    artifact = artifact,
                    progress = progress,
                    spoolmanBindings = bindings,
                    enableExtendedCapabilities = true,
                )
            } catch (failure: Exception) {
                CompletableFuture.failedFuture(failure)
            }
            sent.whenComplete { result, thrown ->
                val artifactHash = artifact.outputHash
                val artifactBytes = artifact.byteLength
                artifact.close()
                val nextStored = pendingStartStoredAfterCancel
                if (nextStored != null) {
                    pendingStartStoredAfterCancel = null
                    finish(SendWords.DECLINED, false, true, null, null)
                    printFile(nextStored)
                    return@whenComplete
                }
                val cause = (thrown as? CompletionException)?.cause ?: thrown
                val baseErrorMsg = cause?.let {
                    val direct = it.message?.trim()?.ifEmpty { null }
                    val inner = it.cause?.let { c -> c.message?.trim()?.ifEmpty { null } ?: c.javaClass.simpleName }
                    when {
                        direct != null && inner != null && direct != inner -> "$direct ($inner)"
                        direct != null -> direct
                        inner != null -> "${it.javaClass.simpleName}: $inner"
                        else -> it.javaClass.simpleName
                    }
                }
                val transportDetail = lastTransportError
                val errorMsg = if (baseErrorMsg != null && transportDetail != null && baseErrorMsg.contains("(network)")) {
                    "$baseErrorMsg [$transportDetail]"
                } else {
                    baseErrorMsg
                }
                if (cause != null) {
                    android.util.Log.e("OrcaXRSend", "DeviceModel send failed: $errorMsg", cause)
                    dev.orcaxr.nativeapp.mcp.McpLogBuffer.log("OrcaXRSend", "DeviceModel send failed: $errorMsg")
                }
                val workflowCancelled =
                    (cause as? dev.orcaxr.core.PrintSubmissionException)?.code == ProjectIntents.PrintSubmissionErrorCode.Cancelled
                val declined = cause == null && result == null
                val cancelled = declined || (workflowCancelled && userCancelledSend)
                val isError = cause != null && !cancelled
                val finishStatus = when {
                    declined -> SendWords.DECLINED
                    cancelled -> errorMsg ?: "Upload cancelled."
                    workflowCancelled -> SendWords.failed(
                        if (errorMsg.isNullOrBlank() || errorMsg == "Upload cancelled.") {
                            "Connection to the printer was lost during upload."
                        } else {
                            errorMsg
                        },
                    )
                    cause != null -> SendWords.failed(errorMsg ?: "Unknown error")
                    else -> SendWords.result(result!!)
                }
                val storedPath = when {
                    cause != null -> SendWords.extractStoredPath(baseErrorMsg)
                    result != null && !result.startedPrint -> text(result.path).ifEmpty { null }
                    else -> null
                }
                val verifiedPath = when {
                    result != null -> text(result.path).ifEmpty { null }
                    else -> storedPath
                }
                if (verifiedPath != null) {
                    rememberVerifiedUpload(activePrinterId, artifactHash, verifiedPath, artifactBytes)
                }
                dev.orcaxr.nativeapp.mcp.McpLogBuffer.log("OrcaXRSend", "Send completed: $finishStatus")
                val monitorTarget = if (cause == null && result != null && result.startedPrint) {
                    workspace.active?.let { active -> active to text(result.path).ifEmpty { slice.filename } }
                } else {
                    null
                }
                finish(finishStatus, isError, cancelled, storedPath, monitorTarget)
            }
        }
    }

    /** "Cancel send": what the send started stops, and it ends in the workflow's own outcome. */
    fun cancelSend() {
        if (!sendState.busy) return
        userCancelledSend = true
        stopPrepareTicker()
        sendState = sendState.copy(status = SendWords.CANCELLING)
        work { workspace.cancelSend() }
    }

    fun dismissSend() {
        if (!sendState.busy) sendState = SendState()
    }

    // --- Files -------------------------------------------------------------------------------

    fun openFolder(path: String) = work {
        main.post { files = files.copy(loading = true) }
        val result = exchanges().storage(ProjectIntents.PrinterStorageOperation.List(ProjectIntents.PrinterText(units(path)))).get().result
        failure(result)?.let { failed -> main.post { message = failed; files = files.copy(loading = false) } }
        (result as? ProjectIntents.PrinterStorageResult.Listing)?.let { listing ->
            main.post { files = FilesView(path, listing.value) }
        }
    }

    fun selectFile(path: String) = work {
        val result = exchanges().storage(ProjectIntents.PrinterStorageOperation.Metadata(ProjectIntents.PrinterText(units(path)))).get().result
        failure(result)?.let { failed -> main.post { message = failed } }
        (result as? ProjectIntents.PrinterStorageResult.Metadata)?.let { metadata ->
            main.post { files = files.copy(selected = metadata.value, thumbnail = null) }
            val thumb = metadata.value.thumbnails.firstOrNull()
            if (thumb != null) {
                val fullPath = text(dev.orcaxr.core.PrinterStorage.thumbnailPath(metadata.value, thumb))
                if (fullPath.isNotEmpty()) {
                    val bmp = runCatching {
                        val bytes = workspace.session.client?.download("/server/files/gcodes/$fullPath")?.result?.get()
                        bytes?.let { android.graphics.BitmapFactory.decodeByteArray(it, 0, it.size) }
                    }.getOrNull()
                    if (bmp != null) {
                        main.post {
                            if (files.selected?.path == metadata.value.path) {
                                files = files.copy(thumbnail = bmp)
                            }
                        }
                    }
                }
            }
        }
    }

    /**
     * "Print this file": the stored file reprinted through the shared print
     * workflow, using Wave 2 `startStoredWithIntent` so slots, head remapping,
     * and Spoolman checks execute inside Rust.
     */
    fun printFile(
        path: String,
        scannedUsage: ProjectIntents.GcodeToolUsage? = null,
        scannedWeights: List<ProjectIntents.ToolWeight> = emptyList(),
    ) = work {
        val activePrinterId = workspace.active?.let { text(it.id) }
        val bindings = activePrinterId?.let(::loadSpoolBindings).orEmpty()
            .map { (tool, spool) -> ProjectIntents.SpoolBinding(tool.toLong(), spool) }
        val intent = ProjectIntents.PrintWorkflowStoredIntent(
            path = units(path),
            usage = scannedUsage?.let { ProjectIntents.OptionalGcodeToolUsage.Value(it) }
                ?: ProjectIntents.OptionalGcodeToolUsage.Absent(absent),
            toolWeights = if (scannedWeights.isNotEmpty()) {
                ProjectIntents.OptionalToolWeights.Value(scannedWeights)
            } else {
                ProjectIntents.OptionalToolWeights.Absent(absent)
            },
            spoolmanBindings = if (bindings.isNotEmpty()) {
                ProjectIntents.OptionalSpoolBindings.Value(bindings)
            } else {
                ProjectIntents.OptionalSpoolBindings.Absent(absent)
            },
        )
        val started = try {
            workspace.startStoredWithIntent(intent)
        } catch (failure: Exception) {
            CompletableFuture.failedFuture(failure)
        }
        started.whenComplete { file, thrown ->
            val cause = (thrown as? CompletionException)?.cause ?: thrown
            main.post {
                message = when {
                    cause != null -> cause.message ?: cause.javaClass.simpleName
                    file == null -> string(R.string.device_model_print_cancelled)
                    else -> string(R.string.device_model_printing, file)
                }
            }
        }
    }

    /**
     * Cancel-scan-restart flow for `"Fetch File to Remap"`: cancels the active
     * unscanned stored confirmation, streams the file through `GcodeFileCache` +
     * `LivePrintPlanClient` + `ToolUsageScanner`, then re-opens `printFile`
     * with populated `usage` and `toolWeights`.
     */
    fun fetchFileToRemap(path: String) {
        answerSend(SendDialogView.CANCEL)
        work {
            val activePrinterId = workspace.active?.let { text(it.id) } ?: "printer"
            val cacheKey = "$activePrinterId|$path"
            main.post { message = "Scanning $path for head assignment..." }
            val result = runCatching {
                val metaRes = exchanges().storage(ProjectIntents.PrinterStorageOperation.Metadata(ProjectIntents.PrinterText(units(path)))).get().result
                val meta = (metaRes as? ProjectIntents.PrinterStorageResult.Metadata)?.value
                val sizeBytes = (meta?.sizeBytes as? ProjectIntents.OptionalFinite.Value)?.value?.toLong() ?: 0L
                val modifiedMs = (meta?.modifiedMs as? ProjectIntents.OptionalFinite.Value)?.value?.toLong() ?: 0L
                val cachedFile = if (sizeBytes > 0L) gcodeCache.getFresh(cacheKey, sizeBytes, modifiedMs) else null
                var usage: ProjectIntents.GcodeToolUsage? = null
                var summaryJson = ""
                dev.orcaxr.core.ToolUsageScanner().use { scanner ->
                    dev.orcaxr.core.LivePrintPlanClient(sizeBytes).use { plan ->
                        if (cachedFile != null) {
                            val buf = ByteArray(65_536)
                            cachedFile.inputStream().use { input ->
                                while (true) {
                                    val n = input.read(buf)
                                    if (n < 0) break
                                    if (n == 0) continue
                                    val slice = if (n == buf.size) buf else buf.copyOf(n)
                                    scanner.append(slice)
                                    plan.push(buf, n)
                                }
                            }
                        } else {
                            gcodeCache.openStreamWriter(cacheKey, path, sizeBytes.takeIf { it > 0L }).use { writer ->
                                val encodedPath = path.split('/').joinToString("/") { java.net.URLEncoder.encode(it, "UTF-8").replace("+", "%20") }
                                workspace.downloadToSink(
                                    "/server/files/gcodes/$encodedPath",
                                    dev.orcaxr.core.MoonrakerByteSink { bytes, length ->
                                        writer.write(bytes, length)
                                        val slice = if (length == bytes.size) bytes else bytes.copyOf(length)
                                        scanner.append(slice)
                                        plan.push(bytes, length)
                                    },
                                    dev.orcaxr.core.MoonrakerRequestOptions(
                                        operation = "scan_stored_file",
                                        maxDownloadBytes = dev.orcaxr.core.MoonrakerClient.MAX_STREAMING_DOWNLOAD_BYTES,
                                    ),
                                ).result.get()
                                writer.commit(sizeBytes, modifiedMs)
                            }
                        }
                        summaryJson = plan.finishJson()
                        usage = scanner.finish()
                    }
                }
                val weights = parsePlanToolWeights(summaryJson)
                usage!! to weights
            }
            result.fold(
                onSuccess = { (usage, weights) -> printFile(path, usage, weights) },
                onFailure = { err ->
                    val cause = unwrapFailure(err) ?: err
                    main.post { message = cause.message ?: "Failed to fetch file for head remapping." }
                },
            )
        }
    }

    /** Cache-only read-only approximate stop-layer lookup for MCP `inspect_history_stop`. */
    fun inspectHistoryStopCached(filename: String, filamentUsedMm: Double): Pair<Boolean, Int?> {
        val activePrinterId = if (::workspace.isInitialized) workspace.active?.let { text(it.id) } ?: "printer" else "printer"
        val file = gcodeCache.getAny("$activePrinterId|$filename") ?: return false to null
        val layer = runCatching {
            dev.orcaxr.core.LivePrintPlanClient(file.length()).use { plan ->
                val buf = ByteArray(65_536)
                file.inputStream().use { input ->
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        if (n > 0) plan.push(buf, n)
                    }
                }
                plan.finishJson()
                plan.layerAtFilamentMm(filamentUsedMm).takeIf { it > 0 }
            }
        }.getOrNull()
        return true to layer
    }

    /** Streams a stored file (<= 64 MiB) into `GcodeFileCache` and invokes [onReady] for 3D preview. */
    fun previewStoredFile(path: String, initialLayer: Int? = null, onReady: ((java.io.File, Int?) -> Unit)? = null) = work {
        val activePrinterId = workspace.active?.let { text(it.id) } ?: "printer"
        val cacheKey = "$activePrinterId|$path"
        val metaRes = exchanges().storage(ProjectIntents.PrinterStorageOperation.Metadata(ProjectIntents.PrinterText(units(path)))).get().result
        val meta = (metaRes as? ProjectIntents.PrinterStorageResult.Metadata)?.value
        val sizeBytes = (meta?.sizeBytes as? ProjectIntents.OptionalFinite.Value)?.value?.toLong() ?: 0L
        val modifiedMs = (meta?.modifiedMs as? ProjectIntents.OptionalFinite.Value)?.value?.toLong() ?: 0L
        if (sizeBytes > dev.orcaxr.core.GcodeFileCache.STATIC_PREVIEW_CAP_BYTES) {
            main.post { message = "Static 3D preview is limited to files up to 64 MB." }
            return@work
        }
        val cached = if (sizeBytes > 0L) gcodeCache.getFresh(cacheKey, sizeBytes, modifiedMs) else null
        val file = cached ?: runCatching {
            gcodeCache.openStreamWriter(cacheKey, path, sizeBytes.takeIf { it > 0L }).use { writer ->
                val encodedPath = path.split('/').joinToString("/") { java.net.URLEncoder.encode(it, "UTF-8").replace("+", "%20") }
                workspace.downloadToSink(
                    "/server/files/gcodes/$encodedPath",
                    dev.orcaxr.core.MoonrakerByteSink { bytes, length -> writer.write(bytes, length) },
                    dev.orcaxr.core.MoonrakerRequestOptions(
                        operation = "preview_stored_file",
                        maxDownloadBytes = dev.orcaxr.core.GcodeFileCache.STATIC_PREVIEW_CAP_BYTES,
                    ),
                ).result.get()
                writer.commit(sizeBytes, modifiedMs)
            }
        }.getOrNull()
        if (file == null) {
            main.post { message = "Could not download $path for 3D preview." }
        } else {
            main.post {
                if (onReady != null) onReady(file, initialLayer)
                else message = "Ready to preview ${file.name}"
            }
        }
    }

    private fun parsePlanToolWeights(summaryJson: String): List<ProjectIntents.ToolWeight> {
        val obj = runCatching { dev.orcaxr.nativeapp.widget.SimpleJson.parse(summaryJson) as? Map<*, *> }.getOrNull()
            ?: return emptyList()
        val arr = obj["perToolFilamentG"] as? List<*> ?: return emptyList()
        val out = ArrayList<ProjectIntents.ToolWeight>()
        for (i in arr.indices) {
            val g = (arr[i] as? Number)?.toDouble() ?: continue
            if (g.isFinite() && g > 0.0) out.add(ProjectIntents.ToolWeight(i.toLong(), g))
        }
        return out
    }

    fun deleteFile(path: String) = askFirst(
        string(R.string.device_model_delete_title, path.substringAfterLast('/')),
        string(R.string.device_model_delete_detail),
        string(R.string.device_model_delete_confirm),
    ) {
        val result = exchanges().storage(ProjectIntents.PrinterStorageOperation.Delete(ProjectIntents.PrinterText(units(path)))).get().result
        failure(result)?.let { failed -> main.post { message = failed } }
        main.post { files = files.copy(selected = null) }
        openFolder(files.path)
    }

    // --- History -----------------------------------------------------------------------------

    fun loadHistory(start: Double = 0.0) = work {
        main.post { history = history.copy(loading = true) }
        val exchanges = exchanges()
        val page = exchanges.history(
            ProjectIntents.PrintHistoryOperation.Page(
                ProjectIntents.PrintHistoryPageRequest(ProjectIntents.OptionalFinite.Value(start), ProjectIntents.OptionalFinite.Value(HISTORY_PAGE)),
            ),
        ).get()
        val totals = exchanges.history(ProjectIntents.PrintHistoryOperation.Totals(absent)).get()
        val read = (page as? ProjectIntents.PrintHistoryResult.Page)?.value
        val totalsText = text(
            PrintHistory.totalsText(
                (totals as? ProjectIntents.PrintHistoryResult.Totals)?.let { ProjectIntents.OptionalPrintHistoryTotals.Value(it.value) }
                    ?: ProjectIntents.OptionalPrintHistoryTotals.Absent(absent),
            ).text,
        )
        failure(page)?.let { failed -> main.post { message = failed } }
        val next = HistoryView(
            jobs = read?.jobs.orEmpty().map { it to PrintHistory.jobView(it) },
            pager = read?.let { PrintHistory.pageView(ProjectIntents.PrintHistoryPageShape(it.jobs.size.toDouble(), it.total, it.start, it.limit)) },
            totals = totalsText,
        )
        main.post { history = next }
    }

    /**
     * The printer's part of a diagnostics bundle, as the browser's shell
     * states it: whether a printer is set up, whether it is connected, and
     * its job's state when the session has one — never its address or key.
     */
    fun diagnosticsPrinter(): Diagnostics.Printer {
        if (!::workspace.isInitialized) {
            return Diagnostics.Printer(state.activeId != null, state.connected, null)
        }
        val session = activeSession()
        val snap = (session.view.snapshot as? ProjectIntents.OptionalPrintJobSnapshot.Value)?.value
        val caps = (snap?.capabilities as? ProjectIntents.OptionalPrinterCapabilities.Value)?.value
        val tokens = buildList {
            if (caps?.hasMultiHead == true) add("heads:${caps.headCount}")
            if (caps?.hasU1ControlRpc == true) add("u1-rpc")
            if (caps?.cavityLedObject is ProjectIntents.OptionalText.Value) add("led")
            if (caps?.hasPauseAtLayer == true) add("pause@layer")
            if (caps?.hasU1CameraMonitor == true) add("u1-cam")
        }
        val cacheStats = gcodeCache.stats()
        return Diagnostics.Printer(
            configured = state.activeId != null,
            connected = state.connected,
            jobState = snap?.state?.name?.lowercase(),
            capabilitiesSummary = tokens.takeIf { it.isNotEmpty() }?.joinToString("+"),
            subscriptionProfile = PrinterMonitorCoordinator.subscriptionProfileOverride ?: "foreground",
            wsAuthMode = session.client?.wsAuthMode ?: "none",
            activeCameraMechanism = routes.getOrNull(route)?.name?.lowercase(),
            gcodeCacheBytes = cacheStats.bytes,
            gcodeCacheEntries = cacheStats.entries,
            fgsMode = PrinterMonitorCoordinator.fgsMode,
            monitorUptimeS = PrinterMonitorCoordinator.monitorUptimeSeconds(),
            liveTwinMode = liveTwin.diagnosticsMode,
            demoMode = state.demoMode,
        )
    }

    // --- Wave 5 Isolated Procedural Offline Demo U1 (`demo://u1`) -----------------------------

    /** Toggles isolated offline Demo U1 mode without touching saved printers, vault, or disk caches. */
    fun toggleDemoMode() {
        if (state.demoMode) exitDemoMode() else enterDemoMode()
    }

    fun enterDemoMode() {
        if (state.demoMode) return
        closeLiveTwin()
        work {
            if (PrintMonitorService.monitoringActive) {
                runCatching { PrintMonitorService.stop(app) }
            }
            val adapter = dev.orcaxr.core.DemoMoonrakerAdapter()
            val session = adapter.openSession()
            demoAdapter?.close()
            demoSession?.close()
            demoSubscription?.close()
            demoAdapter = adapter
            demoSession = session
            demoSubscription = session.subscribe { worker.execute { publish() } }
            publish()
            runCatching { session.connect().get(5, java.util.concurrent.TimeUnit.SECONDS) }
            publish()
        }
    }

    fun exitDemoMode() {
        if (!state.demoMode && demoSession == null) return
        closeLiveTwin()
        work {
            runCatching { demoSubscription?.close() }
            runCatching { demoSession?.close() }
            runCatching { demoAdapter?.close() }
            demoSubscription = null
            demoSession = null
            demoAdapter = null
            liveTwinBytes = null
            publish()
        }
    }

    // --- Wave 4 Live 3D Print Twin ------------------------------------------------------------

    /** Attaches or detaches the shared FilamentScene when ToolpathViewport enters/leaves LiveTwin mode. */
    fun attachLiveTwinScene(scene: dev.orcaxr.renderer.filament.FilamentScene?) {
        val prev = liveTwinScene
        if (prev === scene) return
        prev?.setLiveTwinFrameTick(null)
        liveTwinScene = scene
        if (scene != null && liveTwin.active) {
            scene.liveTwin.setBedCenter(liveTwin.bedCenterXMm, liveTwin.bedCenterYMm)
            scene.liveTwin.setLayerZMm(liveTwin.layerZMm)
            scene.setLiveTwinFrameTick { applyLiveTwinMotionFrame(scene) }
            work { uploadInitialLiveTwinPacketsLocked() }
        }
    }

    /** Opens the Live 3D Print Twin for the active print job. */
    fun openLiveTwin() {
        if (liveTwin.active) return
        val snap = state.snapshot
        val filename = (snap?.filename as? ProjectIntents.OptionalText.Value)?.let { text(it.value) }.orEmpty()
        if (!state.connected || filename.isBlank()) {
            message = string(R.string.live_twin_no_active_job)
            return
        }
        motionTimeline.reset()
        liveTwin = LiveTwinState(
            active = true,
            loading = true,
            bedCenterXMm = 135f,
            bedCenterYMm = 135f,
        )
        work {
            runCatching { activeSession().setSubscriptionProfile(ProjectIntents.SubscriptionProfile.LiveTwin) }
            val demo = demoAdapter
            if (demo != null) {
                val bytes = demo.gcodeBytes()
                if (!liveTwin.active) return@work
                liveTwinBytes = bytes
                liveTwinFile = null
                liveTwinJobKey = null // Zero local exclusion journal writes in Demo mode
                buildLiveTwinSessionFromBytesLocked(bytes)
                return@work
            }
            val activePrinterId = workspace.active?.let { text(it.id) } ?: "printer"
            val cacheKey = "$activePrinterId|$filename"
            val metaRes = runCatching {
                exchanges().storage(ProjectIntents.PrinterStorageOperation.Metadata(ProjectIntents.PrinterText(units(filename)))).get().result
            }.getOrNull()
            val meta = (metaRes as? ProjectIntents.PrinterStorageResult.Metadata)?.value
            val sizeBytes = (meta?.sizeBytes as? ProjectIntents.OptionalFinite.Value)?.value?.toLong() ?: 0L
            val modifiedMs = (meta?.modifiedMs as? ProjectIntents.OptionalFinite.Value)?.value?.toLong() ?: 0L
            val cached = if (sizeBytes > 0L) gcodeCache.getFresh(cacheKey, sizeBytes, modifiedMs) else null
            val gcodeFile = cached ?: runCatching {
                gcodeCache.openStreamWriter(cacheKey, filename, sizeBytes.takeIf { it > 0L }).use { writer ->
                    val encodedPath = filename.split('/').joinToString("/") {
                        java.net.URLEncoder.encode(it, "UTF-8").replace("+", "%20")
                    }
                    workspace.downloadToSink(
                        "/server/files/gcodes/$encodedPath",
                        dev.orcaxr.core.MoonrakerByteSink { bytes, length -> writer.write(bytes, length) },
                        dev.orcaxr.core.MoonrakerRequestOptions(
                            operation = "live_twin_gcode",
                            maxDownloadBytes = dev.orcaxr.core.GcodeFileCache.HARD_CAP_BYTES,
                        ),
                    ).result.get()
                    writer.commit(sizeBytes, modifiedMs)
                }
            }.getOrNull()

            if (!liveTwin.active) return@work
            if (gcodeFile == null || !gcodeFile.exists()) {
                main.post {
                    liveTwin = liveTwin.copy(loading = false, warning = string(R.string.live_twin_file_unavailable))
                }
                return@work
            }
            liveTwinFile = gcodeFile
            liveTwinJobKey = "$activePrinterId|$filename|${gcodeFile.length()}"
            buildLiveTwinSessionLocked(gcodeFile)
        }
    }

    /** Closes Live 3D Print Twin, tearing down TwinSession + LivePrintPlan and restoring Foreground telemetry. */
    fun closeLiveTwin() {
        stopLiveTwinTicker()
        liveTwinScene?.setLiveTwinFrameTick(null)
        liveTwinScene = null
        motionTimeline.reset()
        liveTwin = LiveTwinState(active = false)
        work {
            runCatching { liveTwinSession?.close() }
            runCatching { liveTwinPlan?.close() }
            liveTwinSession = null
            liveTwinPlan = null
            liveTwinFile = null
            liveTwinBytes = null
            liveTwinJobKey = null
            if (::workspace.isInitialized || demoSession != null) {
                runCatching { activeSession().setSubscriptionProfile(ProjectIntents.SubscriptionProfile.Foreground) }
            }
        }
    }

    fun setLiveTwinCameraMode(mode: dev.orcaxr.renderer.LiveTwinCameraMode) {
        liveTwin = liveTwin.copy(cameraMode = mode)
        if (mode == dev.orcaxr.renderer.LiveTwinCameraMode.TOP) {
            liveTwinScene?.let { scene ->
                val w = (liveTwin.bedCenterXMm * 2.0).coerceAtLeast(100.0)
                val d = (liveTwin.bedCenterYMm * 2.0).coerceAtLeast(100.0)
                scene.setCamera(dev.orcaxr.renderer.CameraViews.of(dev.orcaxr.renderer.CameraView.TOP, w, d))
            }
        }
    }

    fun scrubLiveTwinLayer(layer: Int) {
        val clamped = layer.coerceIn(1, liveTwin.totalLayers.coerceAtLeast(1))
        liveTwin = liveTwin.copy(timeMachineActive = true, targetLayer = clamped)
        work { applyTimeMachineLocked(clamped) }
    }

    fun returnLiveTwinToLive() {
        motionTimeline.reset()
        liveTwin = liveTwin.copy(
            timeMachineActive = false,
            targetLayer = liveTwin.liveLayer,
            preWindowTruncated = false,
        )
        main.post {
            liveTwinScene?.liveTwin?.applyTimeMachineState(
                cutoffChunkId = null,
                cutoffIndexCount = 0,
                preWindowOnly = false,
                ghostClipZMm = null,
                slicePlaneZMm = null,
            )
            liveTwinScene?.invalidateLiveTwin()
        }
    }

    fun pickLiveTwinAt(x: Double, y: Double) {
        val scene = liveTwinScene ?: return
        val ray = scene.liveTwinPickRayMm(x, y) ?: return
        work {
            val session = liveTwinSession ?: return@work
            val objId = runCatching { session.pickPrism(ray.first, ray.second) }.getOrDefault(-1)
            main.post {
                val piece = if (objId >= 0) liveTwin.pieces.firstOrNull { it.id == objId } else null
                liveTwin = liveTwin.copy(selectedPiece = piece)
            }
        }
    }

    fun dismissSelectedLiveTwinPiece() {
        liveTwin = liveTwin.copy(selectedPiece = null)
    }

    private fun buildLiveTwinSessionFromBytesLocked(bytes: ByteArray) {
        try {
            val plan = dev.orcaxr.core.LivePrintPlanClient(bytes.size.toLong())
            plan.push(bytes, bytes.size)
            val summaryJson = plan.finishJson()
            finalizeLiveTwinPlanLocked(plan, summaryJson)
        } catch (t: Throwable) {
            main.post {
                liveTwin = liveTwin.copy(loading = false, warning = t.message ?: "Live Twin failed to initialize.")
            }
        }
    }

    private fun buildLiveTwinSessionLocked(file: java.io.File) {
        try {
            val plan = dev.orcaxr.core.LivePrintPlanClient(file.length())
            val buf = ByteArray(128 * 1024)
            file.inputStream().use { input ->
                while (true) {
                    val read = input.read(buf)
                    if (read <= 0) break
                    plan.push(buf, read)
                }
            }
            val summaryJson = plan.finishJson()
            finalizeLiveTwinPlanLocked(plan, summaryJson)
        } catch (t: Throwable) {
            main.post {
                liveTwin = liveTwin.copy(loading = false, warning = t.message ?: "Live Twin failed to initialize.")
            }
        }
    }

    private fun finalizeLiveTwinPlanLocked(plan: dev.orcaxr.core.LivePrintPlanClient, summaryJson: String) {
        try {
            val paletteJson = buildLiveTwinPaletteJson()
            val session = dev.orcaxr.core.TwinSessionClient(plan, paletteJson)
            liveTwinPlan?.close()
            liveTwinSession?.close()
            liveTwinPlan = plan
            liveTwinSession = session

            val parsed = runCatching { dev.orcaxr.nativeapp.widget.SimpleJson.parse(summaryJson) as? Map<*, *> }.getOrNull()
            val totalLayers = ((parsed?.get("totalLayers") as? Number)?.toInt() ?: 1).coerceAtLeast(1)
            val zList = (parsed?.get("layerZMm") as? List<*>)?.mapNotNull { (it as? Number)?.toFloat() }?.toFloatArray()
                ?: FloatArray(0)
            val rawObjs = parsed?.get("objects") as? List<*> ?: emptyList<Any?>()
            val journal = liveTwinJobKey?.let { exclusionJournal.load(it) }.orEmpty()
            val excludedSet = state.excludeObject?.objects?.filter { it.excluded }?.map { text(it.name) }?.toSet().orEmpty()
            val pieces = rawObjs.mapNotNull { entry ->
                val m = entry as? Map<*, *> ?: return@mapNotNull null
                val id = (m["id"] as? Number)?.toInt() ?: return@mapNotNull null
                val name = m["name"] as? String ?: return@mapNotNull null
                val excluded = name in excludedSet
                val stopLayer = journal[name] ?: 0
                LiveTwinPieceInfo(id, name, excluded, stopLayer)
            }
            val unknownStop = pieces.any { it.excluded && it.stopLayer == 0 }

            main.post {
                liveTwin = liveTwin.copy(
                    loading = false,
                    totalLayers = totalLayers,
                    layerZMm = zList,
                    pieces = pieces,
                    hasUnknownStopLayerExclusion = unknownStop,
                    warning = null,
                )
                liveTwinScene?.let { scene ->
                    scene.liveTwin.setBedCenter(liveTwin.bedCenterXMm, liveTwin.bedCenterYMm)
                    scene.liveTwin.setLayerZMm(zList)
                    scene.liveTwin.exclusion.clear()
                    for (p in pieces) {
                        if (p.excluded) scene.liveTwin.exclusion.setExcluded(p.id, true, p.stopLayer)
                    }
                    scene.setLiveTwinFrameTick { applyLiveTwinMotionFrame(scene) }
                }
                startLiveTwinTicker()
            }
            uploadInitialLiveTwinPacketsLocked()
        } catch (t: Throwable) {
            main.post {
                liveTwin = liveTwin.copy(loading = false, warning = t.message ?: "Live Twin failed to initialize.")
            }
        }
    }

    private fun uploadInitialLiveTwinPacketsLocked() {
        val session = liveTwinSession ?: return
        val ghost = runCatching { session.copyGhostPacket(0) }.getOrNull()
        val prisms = runCatching { session.copyExcludePrismsPacket() }.getOrNull()
        main.post {
            val scene = liveTwinScene ?: return@post
            ghost?.let { scene.liveTwin.uploadGhostPacket(it) }
            prisms?.let { scene.liveTwin.uploadExcludePrismsPacket(it) }
            scene.liveTwin.applyExclusionMask()
            scene.invalidateLiveTwin()
        }
    }

    private fun buildLiveTwinPaletteJson(): String {
        val colors = if (state.heads.isNotEmpty()) {
            state.heads.map { h ->
                (h.colorRgba as? ProjectIntents.OptionalText.Value)?.let { text(it.value) } ?: "#FF6B35"
            }
        } else {
            listOf("#FF6B35", "#3B9EFF", "#22C55E", "#EC4899")
        }
        val mapEntries = (state.snapshot?.activeToolMap as? ProjectIntents.OptionalToolHeadMappingList.Value)?.value.orEmpty()
        val colorsJson = colors.joinToString(",") { "\"$it\"" }
        val mapJson = mapEntries.joinToString(",") {
            """{"logicalSlot":${it.logicalSlot},"physicalHead":${it.physicalHead}}"""
        }
        return """{"headColorsRgba":[$colorsJson],"activeToolMap":[$mapJson]}"""
    }

    private fun startLiveTwinTicker() {
        stopLiveTwinTicker()
        val runnable = object : Runnable {
            override fun run() {
                if (!liveTwin.active) return
                work { pollLiveTwinLocked() }
                main.postDelayed(this, 250L) // 4 Hz tracking cadence
            }
        }
        liveTwinTicker = runnable
        main.post(runnable)
    }

    private fun stopLiveTwinTicker() {
        liveTwinTicker?.let { main.removeCallbacks(it) }
        liveTwinTicker = null
    }

    private fun pollLiveTwinLocked() {
        val session = liveTwinSession ?: return
        val file = liveTwinFile
        val memBytes = liveTwinBytes
        if (file == null && memBytes == null) return
        if (!::workspace.isInitialized && demoSession == null) return
        val cursorJson = activeSession().liveTwinCursor() ?: return
        var pulls = 0
        var replyJson: String? = null
        while (pulls < 8) {
            val res = runCatching { session.advanceJson(cursorJson) }.getOrNull() ?: return
            val obj = runCatching { dev.orcaxr.nativeapp.widget.SimpleJson.parse(res) as? Map<*, *> }.getOrNull() ?: return
            if (obj["kind"] == "needBytes") {
                val startByte = (obj["startByte"] as? Number)?.toLong() ?: break
                val reqLen = (obj["len"] as? Number)?.toInt() ?: break
                val chunk = if (memBytes != null) {
                    val from = startByte.toInt().coerceIn(0, memBytes.size)
                    val to = (from + reqLen).coerceIn(from, memBytes.size)
                    memBytes.copyOfRange(from, to)
                } else {
                    readSlice(checkNotNull(file), startByte, reqLen)
                }
                if (chunk == null) {
                    main.post { liveTwin = liveTwin.copy(warning = string(R.string.live_twin_file_read_error)) }
                    return
                }
                session.pushWindow(startByte, chunk, chunk.size)
                pulls++
                continue
            }
            replyJson = res
            break
        }
        val readyJson = replyJson ?: return
        val ready = runCatching { dev.orcaxr.nativeapp.widget.SimpleJson.parse(readyJson) as? Map<*, *> }.getOrNull() ?: return
        if (ready["kind"] != "ready") return
        val delta = ready["delta"] as? Map<*, *> ?: return
        val eventtime = (delta["eventtime"] as? Number)?.toDouble() ?: 0.0
        val liveLayer = ((delta["liveLayer"] as? Number)?.toInt() ?: 1).coerceAtLeast(1)
        val activeHead = (delta["activePhysicalHead"] as? Number)?.toInt() ?: -1
        val trackerState = delta["state"] as? String ?: "printing"
        val rawPts = delta["arcPoints"] as? List<*> ?: emptyList<Any?>()
        val flatArc = DoubleArray(rawPts.size * 4)
        for (i in rawPts.indices) {
            val pt = rawPts[i] as? List<*> ?: continue
            if (pt.size >= 4) {
                flatArc[i * 4] = (pt[0] as? Number)?.toDouble() ?: 0.0
                flatArc[i * 4 + 1] = (pt[1] as? Number)?.toDouble() ?: 0.0
                flatArc[i * 4 + 2] = (pt[2] as? Number)?.toDouble() ?: 0.0
                flatArc[i * 4 + 3] = (pt[3] as? Number)?.toDouble() ?: 0.0
            }
        }
        val dirtyIds = (ready["dirtyChunks"] as? List<*>)?.mapNotNull { (it as? Number)?.toInt() }.orEmpty()
        val evictedIds = (ready["evictedChunks"] as? List<*>)?.mapNotNull { (it as? Number)?.toInt() }.orEmpty()
        val packets = dirtyIds.mapNotNull { id -> runCatching { session.copyRibbonChunkPacket(id) }.getOrNull() }

        main.post {
            motionTimeline.push(eventtime, trackerState, liveLayer, activeHead, flatArc)
            val scene = liveTwinScene
            if (scene != null) {
                for (evId in evictedIds) scene.liveTwin.evictRibbonChunk(evId)
                for (pkt in packets) scene.liveTwin.uploadRibbonChunk(pkt)
                scene.invalidateLiveTwin()
            }
            liveTwin = liveTwin.copy(
                liveLayer = liveLayer,
                targetLayer = if (liveTwin.timeMachineActive) liveTwin.targetLayer else liveLayer,
                activePhysicalHead = activeHead.takeIf { it >= 0 },
                trackerState = trackerState,
                lowerLayersSimplified = liveTwin.lowerLayersSimplified || evictedIds.isNotEmpty(),
            )
        }
    }

    private fun applyTimeMachineLocked(targetLayer: Int) {
        val session = liveTwinSession ?: return
        val liveLayer = liveTwin.liveLayer
        if (targetLayer > liveLayer) {
            val zMm = liveTwin.layerZMm.getOrNull((targetLayer - 1).coerceIn(0, (liveTwin.layerZMm.size - 1).coerceAtLeast(0)))
            main.post {
                liveTwin = liveTwin.copy(preWindowTruncated = false)
                liveTwinScene?.liveTwin?.applyTimeMachineState(
                    cutoffChunkId = null,
                    cutoffIndexCount = 0,
                    preWindowOnly = false,
                    ghostClipZMm = zMm,
                    slicePlaneZMm = zMm,
                )
                liveTwinScene?.invalidateLiveTwin()
            }
            return
        }
        val cutoffJson = runCatching { session.layerCutoffJson(targetLayer) }.getOrNull() ?: return
        val cutoff = runCatching { dev.orcaxr.nativeapp.widget.SimpleJson.parse(cutoffJson) as? Map<*, *> }.getOrNull() ?: return
        if (cutoff["kind"] == "preWindow") {
            val zMm = (cutoff["zMm"] as? Number)?.toFloat() ?: 0f
            main.post {
                liveTwin = liveTwin.copy(preWindowTruncated = true)
                liveTwinScene?.liveTwin?.applyTimeMachineState(
                    cutoffChunkId = null,
                    cutoffIndexCount = 0,
                    preWindowOnly = true,
                    ghostClipZMm = zMm,
                    slicePlaneZMm = zMm,
                )
                liveTwinScene?.invalidateLiveTwin()
            }
        } else {
            val chunkId = (cutoff["chunkId"] as? Number)?.toInt() ?: 0
            val indexCount = (cutoff["indexCount"] as? Number)?.toInt() ?: 0
            main.post {
                liveTwin = liveTwin.copy(preWindowTruncated = false)
                liveTwinScene?.liveTwin?.applyTimeMachineState(
                    cutoffChunkId = chunkId,
                    cutoffIndexCount = indexCount,
                    preWindowOnly = false,
                    ghostClipZMm = null,
                    slicePlaneZMm = null,
                )
                liveTwinScene?.invalidateLiveTwin()
            }
        }
    }

    private fun applyLiveTwinMotionFrame(scene: dev.orcaxr.renderer.filament.FilamentScene) {
        if (!liveTwin.active || liveTwin.timeMachineActive) return
        if (!motionTimeline.sample(liveTwinNozzleBuf)) return
        val headCount = (state.capabilities?.headCount?.toInt() ?: 1).coerceIn(1, 4)
        val activeHead = (liveTwin.activePhysicalHead ?: 0).coerceIn(0, headCount - 1)
        val headTemp = state.heads.getOrNull(activeHead)?.let {
            (it.actualC as? ProjectIntents.OptionalFinite.Value)?.value?.toFloat()
        } ?: (state.snapshot?.extruder as? ProjectIntents.OptionalPrintJobTemperature.Value)?.value?.actualC?.toFloat() ?: 0f
        scene.liveTwin.updateToolheads(
            nozzleXMm = liveTwinNozzleBuf[0],
            nozzleYMm = liveTwinNozzleBuf[1],
            nozzleZMm = liveTwinNozzleBuf[2],
            headTempC = headTemp,
            headCount = headCount,
            activeHead = activeHead,
        )
        if (liveTwin.cameraMode == dev.orcaxr.renderer.LiveTwinCameraMode.FOLLOW_NOZZLE) {
            val cur = scene.cameraState()
            val target = scene.liveTwin.transform.printerMmToPoint3(
                liveTwinNozzleBuf[0].toDouble(),
                liveTwinNozzleBuf[1].toDouble(),
                liveTwinNozzleBuf[2].toDouble(),
            )
            scene.setCamera(dev.orcaxr.renderer.OrbitCamera(cur.yaw, cur.pitch, cur.distance, target))
        }
    }

    private fun recordLiveTwinExclusion(objectName: String) {
        val stopLayer = liveTwin.liveLayer.coerceAtLeast(1)
        liveTwinJobKey?.let { key -> exclusionJournal.record(key, objectName, stopLayer) }
        main.post {
            val updated = liveTwin.pieces.map { p ->
                if (p.name == objectName) p.copy(excluded = true, stopLayer = stopLayer) else p
            }
            val matched = updated.firstOrNull { it.name == objectName }
            liveTwin = liveTwin.copy(
                pieces = updated,
                selectedPiece = if (liveTwin.selectedPiece?.name == objectName) matched else liveTwin.selectedPiece,
                hasUnknownStopLayerExclusion = updated.any { it.excluded && it.stopLayer == 0 },
            )
            if (matched != null) {
                liveTwinScene?.liveTwin?.exclusion?.setExcluded(matched.id, true, stopLayer)
                liveTwinScene?.liveTwin?.applyExclusionMask()
                liveTwinScene?.invalidateLiveTwin()
            }
        }
    }

    private fun readSlice(file: java.io.File, startByte: Long, len: Int): ByteArray? = runCatching {
        java.io.RandomAccessFile(file, "r").use { raf ->
            val fileLen = raf.length()
            if (startByte < 0 || startByte >= fileLen) return@use ByteArray(0)
            val toRead = minOf(len.toLong(), fileLen - startByte).toInt().coerceAtLeast(0)
            val out = ByteArray(toRead)
            raf.seek(startByte)
            var off = 0
            while (off < toRead) {
                val n = raf.read(out, off, toRead - off)
                if (n <= 0) break
                off += n
            }
            if (off == toRead) out else out.copyOf(off)
        }
    }.getOrNull()

    /** Sends one live machine control command (speed, fan, head/bed temp, cavity LED, pause-after-layer). */
    fun submitLiveControl(key: String, command: ProjectIntents.LiveMachineControlCommand) {
        main.post { state = state.copy(liveControlPending = state.liveControlPending + key) }
        work {
            try {
                activeSession().submitLiveControl(command).get()
            } catch (t: Throwable) {
                val cause = unwrapFailure(t) ?: t
                main.post { message = cause.message ?: "Live control command failed." }
            } finally {
                main.post { state = state.copy(liveControlPending = state.liveControlPending - key) }
            }
        }
    }

    fun toggleCavityLight() {
        val nextOn = state.cavityLedOn != true
        submitLiveControl("light", ProjectIntents.LiveMachineControlCommand.SetCavityLight(nextOn))
    }

    fun setPauseAfterLayer(layer: Long?) {
        val opt = if (layer != null && layer >= 1L) {
            ProjectIntents.OptionalCounter.Value(layer)
        } else {
            ProjectIntents.OptionalCounter.Absent(absent)
        }
        submitLiveControl("pause_layer", ProjectIntents.LiveMachineControlCommand.SetPauseAfterLayer(opt))
    }

    fun openPauseAfterLayerPrompt() {
        main.post { pauseAfterLayerPromptOpen = true }
    }

    fun dismissPauseAfterLayerPrompt() {
        main.post { pauseAfterLayerPromptOpen = false }
    }

    /** Active WebSocket authentication mode for MCP and diagnostics. */
    fun wsAuthMode(): String = if (::workspace.isInitialized) workspace.session.client?.wsAuthMode ?: "none" else "none"

    /** Current camera mechanism name for MCP and diagnostics. */
    fun activeCameraMechanism(): String? = routes.getOrNull(route)?.name?.lowercase()

    // --- Console -----------------------------------------------------------------------------

    /** Sends [script] once its assessment allows: anything that is not report-only is confirmed first. */
    fun sendScript(script: String) = work {
        val job = (workspace.session.view.snapshot as? ProjectIntents.OptionalPrintJobSnapshot.Value)?.value?.state
        val assessment = PrinterConsole.assess(
            ProjectIntents.GcodeAssessRequest(
                units(script),
                job?.let { ProjectIntents.OptionalPrintJobState.Value(it) } ?: ProjectIntents.OptionalPrintJobState.Absent(absent),
            ),
        )
        val send = {
            val result = exchanges().console(ProjectIntents.ConsoleOperation.Send(ProjectIntents.PrinterText(units(script)))).get()
            val failed = failure(result)
            val line = ProjectIntents.ConsoleLine(
                if (failed == null) ProjectIntents.ConsoleLineKind.Sent else ProjectIntents.ConsoleLineKind.Error,
                units(failed ?: script.trim()),
            )
            appendLine(PrinterConsole.line(ProjectIntents.ConsoleLineRequest(line, secrets())))
        }
        if (assessment.level == ProjectIntents.GcodeRiskLevel.Safe) {
            send()
        } else {
            val command = text(assessment.command)
            askFirst(
                if (assessment.level == ProjectIntents.GcodeRiskLevel.Dangerous) string(R.string.device_model_run_anyway, command) else string(R.string.device_model_run_title, command),
                assessment.reasons.joinToString("\n") { text(it) },
                string(R.string.device_model_run_confirm, command),
                send,
            )
        }
    }

    fun loadMacros() = work {
        val result = exchanges().console(ProjectIntents.ConsoleOperation.Macros(absent)).get()
        failure(result)?.let { failed -> main.post { message = failed } }
        (result as? ProjectIntents.ConsoleResult.Macros)?.let { macros -> main.post { console = console.copy(macros = macros.value) } }
    }

    /** Spells a macro with its values (or refuses them) and sends it as a script. */
    fun runMacro(macro: ProjectIntents.PrinterMacro, values: Map<String, String>) = work {
        when (val invocation = PrinterConsole.invocation(
            ProjectIntents.MacroInvocationRequest(macro.name, values.map { (key, value) -> ProjectIntents.MacroValue(units(key), units(value)) }),
        )) {
            is ProjectIntents.MacroInvocation.Refused -> main.post { message = text(invocation.value.message) }
            is ProjectIntents.MacroInvocation.Script -> sendScript(text(invocation.value))
        }
    }

    // --- Cameras -----------------------------------------------------------------------------

    fun loadCameras() {
        // Never compete with an active G-code upload over the printer's Wi-Fi / 2-slot HTTP budget.
        if (sendState.busy) return
        work {
            val hasU1Monitor = state.capabilities?.hasU1CameraMonitor == true
            val result = exchanges().cameras(hasU1Monitor).get()
            failure(result)?.let { failed -> main.post { message = failed } }
            val list = (result as? ProjectIntents.CameraListResult.Cameras)?.value.orEmpty()
            val selected = list.indexOfFirst { it.enabled && PrinterCamera.mechanisms(mechanismsRequest(it)).isNotEmpty() }.coerceAtLeast(0)
            chooseRoutes(list.getOrNull(selected))
            main.post { cameras = CameraView(list, selected, description = describe(list.getOrNull(selected))) }
        }
    }

    fun selectCamera(index: Int) {
        cancelCameraFrame()
        work {
            val camera = cameras.cameras.getOrNull(index)
            chooseRoutes(camera)
            main.post { cameras = cameras.copy(selected = index, frame = null, bitmap = null, failure = null, description = describe(camera)) }
        }
    }

    private fun mechanismsRequest(camera: ProjectIntents.PrinterCamera) =
        ProjectIntents.CameraMechanismsRequest(
            camera,
            ProjectIntents.OptionalText.Absent(absent),
            ProjectIntents.OptionalFlag.Value(state.apiKey.isNotEmpty()),
        )

    /** The routes worth trying, in order. An app has no page that loads an image itself, so that route is a direct fetch. */
    private fun chooseRoutes(camera: ProjectIntents.PrinterCamera?) {
        routes = camera?.let { PrinterCamera.mechanisms(mechanismsRequest(it)) }.orEmpty()
            .map { if (it == ProjectIntents.CameraMechanism.Image) ProjectIntents.CameraMechanism.Direct else it }
            .distinct()
        route = 0
        routeResetCount = 0
        lastFrameSignature = 0L
    }

    private fun stopU1CameraMonitorLocked() {
        if (!u1MonitorActive) return
        u1MonitorActive = false
        u1MonitorStartedMs = 0L
        runCatching {
            if (::workspace.isInitialized) {
                workspace.session.client?.callRpc("camera.stop_monitor", "{\"domain\":\"lan\"}")
            }
        }
    }

    private fun ensureU1CameraMonitorLocked(): Boolean {
        val now = System.currentTimeMillis()
        if (u1MonitorActive && now - u1MonitorStartedMs < U1_MONITOR_KEEPALIVE_MS) return true
        val client = if (::workspace.isInitialized) workspace.session.client else null
        if (client == null) return false
        val reply = runCatching {
            client.callRpc("camera.start_monitor", "{\"domain\":\"lan\",\"interval\":1}").result.get()
        }.getOrNull() ?: return false
        if (!reply.ok) {
            if (reply.errorCode == -32601.0) {
                workspace.session.reportCameraMonitorUnsupported()
            }
            return false
        }
        u1MonitorActive = true
        u1MonitorStartedMs = now
        return true
    }

    private fun describe(camera: ProjectIntents.PrinterCamera?): String = camera?.let {
        text(
            PrinterCamera.describe(
                ProjectIntents.CameraDescribeRequest(
                    it,
                    routes.getOrNull(route)?.let { r -> ProjectIntents.OptionalCameraMechanism.Value(r) } ?: ProjectIntents.OptionalCameraMechanism.Absent(absent),
                    ProjectIntents.OptionalText.Absent(absent),
                ),
            ).text,
        )
    }.orEmpty()

    /** The milliseconds between frames of the camera shown. */
    fun pollIntervalMs(): Long = cameras.cameras.getOrNull(cameras.selected)?.let { PrinterCamera.pollIntervalMs(it).toLong() } ?: 1000L

    private fun unwrapFailure(t: Throwable?): Throwable? =
        if ((t is ExecutionException || t is CompletionException) && t.cause != null) unwrapFailure(t.cause) else t

    private fun computeInSampleSize(width: Int, height: Int, maxDim: Int): Int {
        var sample = 1
        while ((width / sample) > maxDim || (height / sample) > maxDim) {
            sample *= 2
        }
        return sample
    }

    /** Cancels any in-flight camera snapshot request and invalidates late decode callbacks. */
    fun cancelCameraFrame() {
        cameraFetch.cancel()
        work { stopU1CameraMonitorLocked() }
    }

    /**
     * Fetches one frame along the current route without blocking [worker];
     * decodes downsampled bitmaps off the UI thread with [frameDecoder];
     * a failed route gives way to the next until every route has failed (with bounded wrap-around reset).
     */
    fun fetchFrame() {
        // Never compete with an active G-code upload over the printer's Wi-Fi / 2-slot HTTP budget.
        if (sendState.busy) return
        val gen = cameraFetch.begin() ?: return
        var handedOff = false
        work {
            try {
                if (!cameraFetch.isCurrent(gen)) return@work
                val selected = cameras.selected
                val camera = cameras.cameras.getOrNull(selected) ?: return@work
                if (routes.isNotEmpty() && route >= routes.size && routeResetCount < MAX_CAMERA_ROUTE_RESETS) {
                    route = 0
                    routeResetCount++
                }
                val mechanism = routes.getOrNull(route) ?: return@work
                if (camera.service == ProjectIntents.CameraService.SnapmakerMonitor) {
                    if (!ensureU1CameraMonitorLocked()) {
                        route++
                        return@work
                    }
                }
                val future = exchanges().snapshot(camera, mechanism)
                if (!cameraFetch.attach(gen, future)) return@work
                handedOff = true
                future.whenCompleteAsync({ outcome, error ->
                    try {
                        if (!cameraFetch.isCurrent(gen)) return@whenCompleteAsync
                        if (error != null) {
                            val cause = unwrapFailure(error)
                            work {
                                if (!cameraFetch.isCurrent(gen)) return@work
                                route++
                                val described = describe(camera)
                                main.post {
                                    if (cameraFetch.isCurrent(gen)) {
                                        cameras = cameras.copy(failure = cause?.message, description = described)
                                    }
                                }
                            }
                            return@whenCompleteAsync
                        }
                        val frame = outcome.mapCatching { bytes ->
                            if (!cameraFetch.isCurrent(gen)) throw java.util.concurrent.CancellationException("stale camera frame")
                            // Byte-hash deduplication for SnapmakerMonitor (skip redundant BitmapFactory decode on identical monitor.jpg).
                            val sig = (bytes.size.toLong() shl 32) xor (bytes.contentHashCode().toLong() and 0xffffffffL)
                            val existingBitmap = cameras.bitmap
                            if (camera.service == ProjectIntents.CameraService.SnapmakerMonitor && sig == lastFrameSignature && existingBitmap != null) {
                                return@mapCatching bytes to existingBitmap
                            }
                            // Bytes that are not an image (a web server's page in place of a frame)
                            // fail the route as a browser's image would, and the next is tried.
                            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
                            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
                                val where = if (mechanism == ProjectIntents.CameraMechanism.Transport) camera.snapshotPath else camera.snapshotUrl
                                val named = (where as? ProjectIntents.OptionalPrinterReplyText.Value)?.let { text(it.value) } ?: string(R.string.device_model_the_camera)
                                throw IllegalStateException(string(R.string.device_model_camera_frame_error, named))
                            }
                            val sample = computeInSampleSize(bounds.outWidth, bounds.outHeight, MAX_CAMERA_DIM_PX)
                            val opts = BitmapFactory.Options().apply { inSampleSize = sample }
                            val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
                                ?: throw IllegalStateException(string(R.string.device_model_camera_frame_error, text(camera.name)))
                            lastFrameSignature = sig
                            bytes to decoded
                        }
                        if (!cameraFetch.isCurrent(gen)) return@whenCompleteAsync
                        frame.onSuccess { (bytes, decoded) ->
                            main.post {
                                if (cameraFetch.isCurrent(gen) && cameras.selected == selected && cameras.cameras.getOrNull(selected)?.uid == camera.uid) {
                                    cameras = cameras.copy(frame = bytes, bitmap = decoded, failure = null)
                                }
                            }
                        }
                        frame.onFailure { failed ->
                            if (!cameraFetch.isCurrent(gen)) return@onFailure
                            val failureText = (failed as? CameraFrameException)?.message ?: failed.message
                            work {
                                if (!cameraFetch.isCurrent(gen)) return@work
                                route++
                                val described = describe(camera)
                                main.post {
                                    if (cameraFetch.isCurrent(gen)) {
                                        cameras = cameras.copy(failure = failureText, description = described)
                                    }
                                }
                            }
                        }
                    } finally {
                        cameraFetch.finish(gen, future)
                    }
                }, frameDecoder)
            } finally {
                if (!handedOff) cameraFetch.abandonBeforeAttach(gen)
            }
        }
    }

    private companion object {
        private const val MAX_CAMERA_DIM_PX = 1280
        private const val MAX_CAMERA_ROUTE_RESETS = 3
        private const val U1_MONITOR_KEEPALIVE_MS = 240_000L
    }

    /** Queries loaded filament slots from the connected printer. */
    fun queryFilamentSlots(): CompletableFuture<List<ProjectIntents.MoonrakerFilamentSlot>> {
        val future = CompletableFuture<List<ProjectIntents.MoonrakerFilamentSlot>>()
        worker.execute {
            try {
                workspace.queryFilamentSlots().whenComplete { slots, error ->
                    if (error != null) {
                        main.post { future.completeExceptionally(error) }
                    } else {
                        onFilamentSlotsObserved?.invoke(slots)
                        main.post { future.complete(slots) }
                    }
                }
            } catch (t: Throwable) {
                main.post { future.completeExceptionally(t) }
            }
        }
        return future
    }

    override fun onCleared() {
        closeLiveTwin()
        cancelCameraFrame()
        stopPrepareTicker()
        val monitoring = PrintMonitorService.monitoringActive
        if (!monitoring) {
            PrintMonitorService.stop(app)
        }
        PrintMonitorService.onCancel = null
        worker.execute {
            runCatching { demoSubscription?.close() }
            runCatching { demoSession?.close() }
            runCatching { demoAdapter?.close() }
            demoSubscription = null
            demoSession = null
            demoAdapter = null
            listening?.close()
            subscription?.close()
            if (::finder.isInitialized) finder.close()
            if (!monitoring && ::workspace.isInitialized) {
                workspace.close()
            } else {
                state.activeId?.let { id ->
                    PrinterMonitorCoordinator.releaseLease(app, id, PrinterMonitorCoordinator.LeaseKind.FOREGROUND_UI)
                }
            }
        }
        frameDecoder.shutdown()
        worker.shutdown()
    }
}
