package dev.orcaxr.nativeapp.send

import android.content.Context
import dev.orcaxr.core.AndroidLocalNetwork
import dev.orcaxr.core.AppCredentialVault
import dev.orcaxr.core.DeviceWorkspace
import dev.orcaxr.core.LanTransportPolicy
import dev.orcaxr.core.LivePrintPlanClient
import dev.orcaxr.core.LocalNetworkAccess
import dev.orcaxr.core.PrinterAlerts
import dev.orcaxr.core.PrinterExchanges
import dev.orcaxr.core.PrinterSessionClient
import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.nativeapp.device.PreferencesTextStore
import dev.orcaxr.nativeapp.widget.SimpleJson
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit

/** Persisted record of the single active background-monitored printer across OS process death. */
data class ActiveMonitorRecord(
    val monitoringActive: Boolean,
    val printerId: String,
    val printerName: String,
    val printerHost: String,
    val printerPort: Int,
    val filename: String,
    val usedSlots: List<Int> = emptyList(),
    val hasU1Config: Boolean = false,
    val filamentSensors: List<String> = emptyList(),
)

/**
 * Lazy process-scoped coordinator wrapping `:core-bridge`'s multi-printer
 * [DeviceWorkspace], managing ref-counted leases (`foregroundUi`, `backgroundMonitor`,
 * `widgetOneShot`) with at most one background-monitored printer (`monitoredPrinterId`)
 * at a time.
 *
 * Also persists [ActiveMonitorRecord] and [ProjectIntents.MonitorAlertCheckpoint]
 * in `SharedPreferences` so [PrintMonitorService] and [PrintMonitorWatchdogJobService]
 * survive Wi-Fi drops, Doze deferral, and OS process death without alert storms.
 */
object PrinterMonitorCoordinator {
    enum class LeaseKind { FOREGROUND_UI, BACKGROUND_MONITOR, WIDGET_ONE_SHOT }

    private const val PREFS_NAME = "orcaxr.monitor"
    private const val KEY_ACTIVE_RECORD = "active_monitor_record"
    private const val KEY_ALERT_CHECKPOINT = "alert_checkpoint"

    private val lock = Any()
    private var appContext: Context? = null
    private var workspaceRef: DeviceWorkspace? = null

    private val leases = HashMap<String, MutableSet<LeaseKind>>()
    @Volatile var monitoredPrinterId: String? = null
        private set
    @Volatile var fgsMode: String = "idle"
        internal set
    @Volatile var monitorStartedAtMs: Long = 0L
        internal set
    @Volatile var subscriptionProfileOverride: String? = null
        internal set
    @Volatile var planClient: LivePrintPlanClient? = null
        private set
    @Volatile var planProgressSegments: List<Int> = emptyList()
        private set

    private val _latestTelemetry = MutableStateFlow<PrinterMonitorTelemetry?>(null)
    val latestTelemetry: StateFlow<PrinterMonitorTelemetry?> = _latestTelemetry.asStateFlow()

    private val _latestAlert = MutableStateFlow<ProjectIntents.PrintAlertEvent?>(null)
    val latestAlert: StateFlow<ProjectIntents.PrintAlertEvent?> = _latestAlert.asStateFlow()

    /** Shared LAN-guarded OkHttpClient used by watchdog & widget camera fetches. */
    fun lanHttpClient(context: Context): OkHttpClient {
        val app = context.applicationContext
        return OkHttpClient.Builder()
            .connectTimeout(5, TimeUnit.SECONDS)
            .readTimeout(8, TimeUnit.SECONDS)
            .addInterceptor(LocalNetworkAccess.gate(AndroidLocalNetwork.permission(app), okhttp3.Dns.SYSTEM))
            .addNetworkInterceptor(LanTransportPolicy.cleartextGuard)
            .connectionPool(LanTransportPolicy.idleConnections())
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .build()
    }

    /** Attaches the UI's existing [DeviceWorkspace] so background monitoring shares its sockets. */
    fun attachWorkspace(context: Context, workspace: DeviceWorkspace) {
        synchronized(lock) {
            appContext = context.applicationContext
            workspaceRef = workspace
        }
    }

    /** Returns the attached [DeviceWorkspace] or lazily creates a process-scoped one. */
    fun workspace(context: Context): DeviceWorkspace {
        val app = context.applicationContext
        synchronized(lock) {
            appContext = app
            workspaceRef?.let { return it }
            val created = DeviceWorkspace(
                directoryStore = PreferencesTextStore(app, "orcaxr.printers", "directory"),
                shared = AppCredentialVault.shared(app),
                localNetwork = AndroidLocalNetwork.permission(app),
                http = lanHttpClient(app),
            )
            workspaceRef = created
            return created
        }
    }

    /** Acquires a ref-counted lease on [printerId] and returns its pooled [PrinterSessionClient]. */
    fun acquireLease(context: Context, printerId: String, kind: LeaseKind): PrinterSessionClient {
        require(!dev.orcaxr.core.DemoMoonrakerAdapter.isDemoIdentity(printerId)) {
            "demo_mode: Demo U1 cannot acquire background or pooled LAN leases."
        }
        val ws = workspace(context)
        synchronized(lock) {
            leases.getOrPut(printerId) { LinkedHashSet() }.add(kind)
            if (kind == LeaseKind.BACKGROUND_MONITOR) {
                monitoredPrinterId = printerId
            }
        }
        return ws.sessionFor(printerId)
    }

    /** Releases a ref-counted lease; closes non-active pooled sessions once zero leases remain. */
    fun releaseLease(context: Context, printerId: String, kind: LeaseKind) {
        val shouldRelease: Boolean
        synchronized(lock) {
            val set = leases[printerId]
            set?.remove(kind)
            if (kind == LeaseKind.BACKGROUND_MONITOR && monitoredPrinterId == printerId) {
                monitoredPrinterId = null
                fgsMode = "idle"
                monitorStartedAtMs = 0L
                subscriptionProfileOverride = null
                closePlanHandleLocked()
            }
            shouldRelease = set == null || set.isEmpty()
            if (shouldRelease) leases.remove(printerId)
        }
        if (shouldRelease) {
            runCatching { workspace(context).releaseSession(printerId) }
        }
    }

    fun sessionFor(context: Context, printerId: String): PrinterSessionClient =
        workspace(context).sessionFor(printerId)

    fun exchangesFor(context: Context, printerId: String): PrinterExchanges? =
        workspace(context).exchangesFor(printerId)

    fun publishTelemetry(telemetry: PrinterMonitorTelemetry) {
        _latestTelemetry.value = telemetry
    }

    fun monitorUptimeSeconds(nowMs: Long = System.currentTimeMillis()): Long? {
        val started = monitorStartedAtMs
        if (started <= 0L || fgsMode == "idle") return null
        return ((nowMs - started) / 1000L).coerceAtLeast(0L)
    }

    fun setPlanClient(client: LivePrintPlanClient?, progressSegments: List<Int>) {
        synchronized(lock) {
            val prev = planClient
            if (prev != null && prev !== client) {
                runCatching { prev.close() }
            }
            planClient = client
            planProgressSegments = progressSegments
        }
    }

    private fun closePlanHandleLocked() {
        val prev = planClient
        planClient = null
        planProgressSegments = emptyList()
        if (prev != null) {
            runCatching { prev.close() }
        }
    }

    /**
     * One-time attach capture of `usedSlots` when starting Follow Print without a parsed plan:
     * captures the active physical head plus all initially loaded heads mapped via [activeToolMap].
     */
    fun captureInitialUsedSlots(
        snapshot: ProjectIntents.PrintJobSnapshot?,
        fallbackWeights: List<Double> = emptyList(),
    ): List<Int> {
        val fromWeights = fallbackWeights.mapIndexedNotNull { idx, w -> if (w.isFinite() && w > 0.0) idx else null }
        if (fromWeights.isNotEmpty()) return fromWeights
        if (snapshot == null) return listOf(0)
        val heads = (snapshot.heads as? ProjectIntents.OptionalToolHeadStatusList.Value)?.value.orEmpty()
        val activeHead = (snapshot.activePhysicalHead as? ProjectIntents.OptionalCounter.Value)?.value?.toInt()
        val mapEntries = (snapshot.activeToolMap as? ProjectIntents.OptionalToolHeadMappingList.Value)?.value.orEmpty()
        val physToLogical = mapEntries.associate { it.physicalHead.toInt() to it.logicalSlot.toInt() }
        val slots = LinkedHashSet<Int>()
        activeHead?.let { slots.add(physToLogical[it] ?: it) }
        for (h in heads) {
            val loaded = (h.hasFilament as? ProjectIntents.OptionalFlag.Value)?.value
            if (loaded == true) {
                val p = h.headIndex.toInt()
                slots.add(physToLogical[p] ?: p)
            }
        }
        if (slots.isEmpty()) slots.add(0)
        return slots.sorted()
    }

    // --- Persistence (`ActiveMonitorRecord` & `MonitorAlertCheckpoint`) ---

    fun saveActiveRecord(context: Context, record: ActiveMonitorRecord) {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val json = buildString {
            append("{")
            append("\"monitoringActive\":").append(record.monitoringActive)
            append(",\"printerId\":").append(quote(record.printerId))
            append(",\"printerName\":").append(quote(record.printerName))
            append(",\"printerHost\":").append(quote(record.printerHost))
            append(",\"printerPort\":").append(record.printerPort)
            append(",\"filename\":").append(quote(record.filename))
            append(",\"hasU1Config\":").append(record.hasU1Config)
            append(",\"usedSlots\":[").append(record.usedSlots.joinToString(",")).append("]")
            append(",\"filamentSensors\":[").append(record.filamentSensors.joinToString(",") { quote(it) }).append("]")
            append("}")
        }
        prefs.edit().putString(KEY_ACTIVE_RECORD, json).apply()
    }

    fun loadActiveRecord(context: Context): ActiveMonitorRecord? {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_ACTIVE_RECORD, null) ?: return null
        val map = runCatching { SimpleJson.parse(raw) as? Map<*, *> }.getOrNull() ?: return null
        val active = map["monitoringActive"] as? Boolean ?: return null
        val id = map["printerId"] as? String ?: return null
        val name = map["printerName"] as? String ?: ""
        val host = map["printerHost"] as? String ?: return null
        val port = (map["printerPort"] as? Number)?.toInt() ?: 7125
        val file = map["filename"] as? String ?: ""
        val hasU1 = map["hasU1Config"] as? Boolean ?: false
        val slots = (map["usedSlots"] as? List<*>)?.mapNotNull { (it as? Number)?.toInt() } ?: emptyList()
        val sensors = (map["filamentSensors"] as? List<*>)?.mapNotNull { it as? String } ?: emptyList()
        return ActiveMonitorRecord(
            monitoringActive = active,
            printerId = id,
            printerName = name,
            printerHost = host,
            printerPort = port,
            filename = file,
            usedSlots = slots,
            hasU1Config = hasU1,
            filamentSensors = sensors,
        )
    }

    fun clearActiveRecord(context: Context) {
        val existing = loadActiveRecord(context)
        if (existing != null) {
            saveActiveRecord(context, existing.copy(monitoringActive = false))
        }
    }

    fun loadCheckpoint(context: Context, printerId: String, filename: String): ProjectIntents.MonitorAlertCheckpoint {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_ALERT_CHECKPOINT, null)
        if (raw != null) {
            val decoded = runCatching { ProjectIntents.decodeMonitorAlertCheckpoint(raw) }.getOrNull()
            if (decoded != null && String(CharArray(decoded.printerId.size) { decoded.printerId[it].toChar() }) == printerId) {
                return decoded
            }
        }
        return ProjectIntents.MonitorAlertCheckpoint(
            printerId = units(printerId),
            jobIdOrFilename = units(filename),
            lastKnownState = ProjectIntents.PrintJobState.Unknown,
            transitionEpoch = 0L,
            firedAlertKeys = emptyList(),
        )
    }

    fun saveCheckpoint(context: Context, checkpoint: ProjectIntents.MonitorAlertCheckpoint) {
        val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val json = ProjectIntents.encodeMonitorAlertCheckpoint(checkpoint)
        prefs.edit().putString(KEY_ALERT_CHECKPOINT, json).apply()
    }

    fun evaluateAlert(
        context: Context,
        printerId: String,
        snapshot: ProjectIntents.PrintJobSnapshot,
        usedSlots: List<Int>,
        activeToolMap: List<ProjectIntents.ToolHeadMappingEntry>,
    ): ProjectIntents.PrintAlertEvaluateReply {
        val filename = (snapshot.filename as? ProjectIntents.OptionalText.Value)
            ?.let { u -> String(CharArray(u.value.size) { u.value[it].toChar() }) }.orEmpty()
        val checkpoint = loadCheckpoint(context, printerId, filename)
        val reply = PrinterAlerts.evaluate(
            ProjectIntents.PrintAlertEvaluateRequest(
                checkpoint = checkpoint,
                current = snapshot,
                usedSlots = usedSlots.map { it.toLong() },
                activeToolMap = activeToolMap,
            ),
        )
        saveCheckpoint(context, reply.nextCheckpoint)
        when (val emitted = reply.emitAlert) {
            is ProjectIntents.OptionalPrintAlertEvent.Value -> _latestAlert.value = emitted.value
            is ProjectIntents.OptionalPrintAlertEvent.Absent -> if (reply.clearAlert) _latestAlert.value = null
        }
        return reply
    }

    private fun units(text: String): List<Int> = text.map { it.code }

    private fun quote(value: String): String = buildString {
        append('"')
        for (c in value) {
            when (c) {
                '\\' -> append("\\\\")
                '"' -> append("\\\"")
                '\n' -> append("\\n")
                '\r' -> append("\\r")
                '\t' -> append("\\t")
                else -> append(c)
            }
        }
        append('"')
    }
}
