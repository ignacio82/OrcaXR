package dev.orcaxr.nativeapp.send

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.text.format.DateFormat
import androidx.core.content.ContextCompat
import dev.orcaxr.core.LivePrintPlanClient
import dev.orcaxr.core.PrinterSessionClient
import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.nativeapp.MainActivity
import dev.orcaxr.nativeapp.R
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt

/**
 * Unified `connectedDevice`-only foreground service for:
 * 1. Uploading G-code to a LAN Moonraker printer & pre-print calibration
 *    (`Uploading -> Calibrating`), holding `PARTIAL_WAKE_LOCK` + `WifiLock`
 *    only until calibration completes or monitoring begins.
 * 2. Low-power background print monitoring (`Monitoring`) with zero wake/Wi-Fi
 *    locks, discrete-event-only `backgroundAlert` WebSocket + `60 s` heartbeat,
 *    three per-transport `NetworkCallback`s (`WIFI || ETHERNET || VPN` OR logic),
 *    automatic `30 s` HTTP fallback after 3 on-network WS drops, 4 explicit
 *    notification channels, API 36+ multi-color `ProgressStyle`, and
 *    [PrintMonitorWatchdogJobService] (`JOB_ID = 2004`) scheduling.
 */
class PrintMonitorService : Service() {
    companion object {
        const val CHANNEL = "orcaxr_print_send"
        const val CHANNEL_LIVE_UPDATE = "orcaxr_print_live_update"
        const val CHANNEL_ALERTS_CRITICAL = "orcaxr_print_alerts_critical"
        const val CHANNEL_ALERTS_STATUS = "orcaxr_print_alerts_status"

        const val NOTIFICATION_ID = 2002
        const val ALERT_NOTIFICATION_ID = 2003
        const val WATCHDOG_JOB_ID = 2004

        const val ACTION_START = "dev.orcaxr.nativeapp.send.START"
        const val ACTION_UPDATE = "dev.orcaxr.nativeapp.send.UPDATE"
        const val ACTION_STOP = "dev.orcaxr.nativeapp.send.STOP"
        const val ACTION_CANCEL = "dev.orcaxr.nativeapp.send.CANCEL"
        const val ACTION_START_MONITOR = "dev.orcaxr.nativeapp.send.START_MONITOR"
        const val ACTION_STOP_MONITOR = "dev.orcaxr.nativeapp.send.STOP_MONITOR"

        const val EXTRA_FILENAME = "filename"
        const val EXTRA_PRINTER = "printer"
        const val EXTRA_STATUS = "status"
        const val EXTRA_PROGRESS_PERCENT = "progress_percent"
        const val EXTRA_PROGRESS_INDETERMINATE = "progress_indeterminate"
        const val EXTRA_PRINTER_ID = "printer_id"
        const val EXTRA_PRINTER_HOST = "printer_host"
        const val EXTRA_PRINTER_PORT = "printer_port"
        const val EXTRA_CALIBRATING = "calibrating"

        private const val REQUEST_CODE_CANCEL = 0
        private const val REQUEST_CODE_LAUNCH = 1
        private const val REQUEST_CODE_PAUSE = 2
        private const val REQUEST_CODE_STOP_MONITOR = 3
        private const val REQUEST_CODE_ALERT_LAUNCH = 4

        private const val WAKELOCK_TIMEOUT_MS = 45L * 60L * 1000L
        private const val WAKELOCK_REFRESH_INTERVAL_MS = 15L * 60L * 1000L
        private const val CALIBRATING_FAILSAFE_MS = 15L * 60L * 1000L
        private const val TERMINAL_SHUTDOWN_GRACE_MS = 5L * 60L * 1000L
        private const val UNREACHABLE_SHUTDOWN_GRACE_MS = 30L * 60L * 1000L
        private const val BACKGROUND_HEARTBEAT_MS = 60_000.0
        private const val FOREGROUND_HEARTBEAT_MS = 15_000.0
        private const val HTTP_FALLBACK_POLL_MS = 30_000L
        private const val WS_DROPS_BEFORE_HTTP_FALLBACK = 3
        private const val HTTP_HEALTHY_BEFORE_WS_PROMOTE = 3

        @Volatile
        var onCancel: (() -> Unit)? = null

        @Volatile
        private var uiForeground: Boolean = false

        @Volatile
        var monitoringActive: Boolean = false
            private set

        @Volatile
        private var activeInstance: PrintMonitorService? = null

        fun setUiForeground(foreground: Boolean) {
            uiForeground = foreground
            activeInstance?.onUiForegroundChanged(foreground)
        }

        fun start(context: Context, printerName: String, filename: String) {
            val intent = Intent(context, PrintMonitorService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_PRINTER, printerName)
                putExtra(EXTRA_FILENAME, filename)
            }
            runCatching { ContextCompat.startForegroundService(context, intent) }
        }

        fun update(
            context: Context,
            status: String,
            progressPercent: Int = -1,
            indeterminate: Boolean = true,
        ) {
            val live = activeInstance
            if (live != null) {
                live.updateUploadNotificationDirect(status, progressPercent, indeterminate)
                return
            }
            val intent = Intent(context, PrintMonitorService::class.java).apply {
                action = ACTION_UPDATE
                putExtra(EXTRA_STATUS, status)
                putExtra(EXTRA_PROGRESS_PERCENT, progressPercent)
                putExtra(EXTRA_PROGRESS_INDETERMINATE, indeterminate)
            }
            runCatching { context.startService(intent) }
        }

        fun stop(context: Context) {
            val live = activeInstance
            if (live != null && live.mode == Mode.Uploading) {
                live.stopUploadDirect()
                return
            }
            val intent = Intent(context, PrintMonitorService::class.java).apply {
                action = ACTION_STOP
            }
            runCatching { context.startService(intent) }
        }

        fun startMonitor(
            context: Context,
            printerId: String,
            printerName: String,
            printerHost: String,
            printerPort: Int,
            filename: String,
            calibrating: Boolean = false,
        ) {
            val intent = Intent(context, PrintMonitorService::class.java).apply {
                action = ACTION_START_MONITOR
                putExtra(EXTRA_PRINTER_ID, printerId)
                putExtra(EXTRA_PRINTER, printerName)
                putExtra(EXTRA_PRINTER_HOST, printerHost)
                putExtra(EXTRA_PRINTER_PORT, printerPort)
                putExtra(EXTRA_FILENAME, filename)
                putExtra(EXTRA_CALIBRATING, calibrating)
            }
            ContextCompat.startForegroundService(context, intent)
        }

        fun stopMonitor(context: Context) {
            PrinterMonitorCoordinator.clearActiveRecord(context)
            cancelWatchdog(context)
            val intent = Intent(context, PrintMonitorService::class.java).apply {
                action = ACTION_STOP_MONITOR
            }
            runCatching { context.startService(intent) }
        }

        fun scheduleWatchdog(context: Context) {
            val scheduler = context.getSystemService(JobScheduler::class.java) ?: return
            val info = JobInfo.Builder(
                WATCHDOG_JOB_ID,
                ComponentName(context, PrintMonitorWatchdogJobService::class.java),
            )
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPeriodic(15L * 60L * 1000L)
                .setPersisted(false)
                .build()
            runCatching { scheduler.schedule(info) }
        }

        fun cancelWatchdog(context: Context) {
            val scheduler = context.getSystemService(JobScheduler::class.java) ?: return
            runCatching { scheduler.cancel(WATCHDOG_JOB_ID) }
        }

        fun ensureChannels(context: Context) {
            val manager = context.getSystemService(NotificationManager::class.java) ?: return
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL, context.getString(R.string.send_channel), NotificationManager.IMPORTANCE_LOW),
            )
            manager.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_LIVE_UPDATE,
                    context.getString(R.string.send_live_channel),
                    NotificationManager.IMPORTANCE_LOW,
                ).apply {
                    setSound(null, null)
                    enableVibration(false)
                },
            )
            manager.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_ALERTS_CRITICAL,
                    context.getString(R.string.monitor_channel_alerts_critical),
                    NotificationManager.IMPORTANCE_HIGH,
                ),
            )
            manager.createNotificationChannel(
                NotificationChannel(
                    CHANNEL_ALERTS_STATUS,
                    context.getString(R.string.monitor_channel_alerts_status),
                    NotificationManager.IMPORTANCE_DEFAULT,
                ),
            )
        }

        fun postAlertNotification(
            context: Context,
            printerId: String,
            printerName: String,
            filename: String,
            event: ProjectIntents.PrintAlertEvent,
        ) {
            ensureChannels(context)
            val manager = context.getSystemService(NotificationManager::class.java) ?: return
            val critical = event.kind == ProjectIntents.PrintAlertKind.Error ||
                event.kind == ProjectIntents.PrintAlertKind.OutOfFilament
            val channel = if (critical) CHANNEL_ALERTS_CRITICAL else CHANNEL_ALERTS_STATUS
            val headNum = (event.physicalHead as? ProjectIntents.OptionalCounter.Value)?.value?.toInt()?.plus(1)
            val msgText = (event.message as? ProjectIntents.OptionalText.Value)
                ?.let { u -> String(CharArray(u.value.size) { u.value[it].toChar() }) }
                ?.takeIf { it.isNotBlank() }

            val title = when (event.kind) {
                ProjectIntents.PrintAlertKind.Error -> context.getString(R.string.monitor_alert_error_title, printerName.ifBlank { context.getString(R.string.app_name) })
                ProjectIntents.PrintAlertKind.OutOfFilament -> {
                    val filePart = filename.ifBlank { printerName }
                    if (headNum != null) {
                        context.getString(R.string.monitor_alert_runout_head_title, filePart, headNum.toString())
                    } else {
                        context.getString(R.string.monitor_alert_runout_title, filePart)
                    }
                }
                ProjectIntents.PrintAlertKind.Finished -> context.getString(R.string.monitor_alert_finished_title, filename.ifBlank { printerName })
                ProjectIntents.PrintAlertKind.Paused -> context.getString(R.string.monitor_alert_paused_title, filename.ifBlank { printerName })
            }
            val body = msgText ?: when (event.kind) {
                ProjectIntents.PrintAlertKind.Error -> context.getString(R.string.send_live_error)
                ProjectIntents.PrintAlertKind.OutOfFilament -> context.getString(R.string.monitor_alert_runout_detail)
                ProjectIntents.PrintAlertKind.Finished -> context.getString(R.string.send_live_complete)
                ProjectIntents.PrintAlertKind.Paused -> context.getString(R.string.send_live_paused)
            }

            val openIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
                putExtra(MainActivity.EXTRA_NAV_AREA, "device")
                if (printerId.isNotBlank()) putExtra(MainActivity.EXTRA_PRINTER_ID, printerId)
                if (headNum != null) putExtra(MainActivity.EXTRA_INSPECT_HEAD, headNum - 1)
            }
            val openPending = PendingIntent.getActivity(
                context,
                REQUEST_CODE_ALERT_LAUNCH,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )

            // Intentionally no background Resume action on alerts (safety constraint).
            val notification = Notification.Builder(context, channel)
                .setSmallIcon(android.R.drawable.stat_sys_warning)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(Notification.BigTextStyle().bigText(body))
                .setAutoCancel(true)
                .setContentIntent(openPending)
                .build()
            manager.notify(ALERT_NOTIFICATION_ID, notification)
        }

        fun cancelAlertNotification(context: Context) {
            context.getSystemService(NotificationManager::class.java)?.cancel(ALERT_NOTIFICATION_ID)
        }
    }

    private enum class Mode { Idle, Uploading, Calibrating, Monitoring }

    private var mode: Mode = Mode.Idle
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var lastWakeLockRefreshMs: Long = 0L
    private var filename: String = ""
    private var printerName: String = ""
    private var printerId: String = ""
    private var printerHost: String = ""
    private var printerPort: Int = 7125
    private var currentStatus: String = ""
    private var foreground = false

    private val scheduler = Executors.newSingleThreadScheduledExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())
    private var monitorTask: ScheduledFuture<*>? = null
    private var sessionSub: AutoCloseable? = null
    private var activeSession: PrinterSessionClient? = null
    private var calibratingStartedAtMs: Long = 0L
    private var terminalSeenAtMs: Long? = null
    private var unreachableSinceMs: Long? = null
    private var consecutiveWsDrops: Int = 0
    private var consecutiveHealthyHttp: Int = 0
    private var httpDegraded: Boolean = false
    private var lastStateWasConnected: Boolean = false
    private var offNetwork: Boolean = false

    // Three separate per-transport callbacks ORed together (multi-transport NetworkRequest is ANDed on Android).
    private val wifiNetworks = ConcurrentHashMap.newKeySet<Network>()
    private val ethernetNetworks = ConcurrentHashMap.newKeySet<Network>()
    private val vpnNetworks = ConcurrentHashMap.newKeySet<Network>()
    private var wifiCallback: ConnectivityManager.NetworkCallback? = null
    private var ethernetCallback: ConnectivityManager.NetworkCallback? = null
    private var vpnCallback: ConnectivityManager.NetworkCallback? = null

    override fun onCreate() {
        super.onCreate()
        activeInstance = this
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun updateUploadNotificationDirect(status: String, progressPercent: Int, indeterminate: Boolean) {
        if (mode != Mode.Uploading || !foreground) return
        currentStatus = status
        refreshWakeLockIfNeeded()
        runCatching {
            getSystemService(NotificationManager::class.java)
                ?.notify(NOTIFICATION_ID, uploadNotification(status, progressPercent, indeterminate))
        }
    }

    private fun stopUploadDirect() {
        mainHandler.post {
            if (mode == Mode.Uploading) demote(clearRecord = false)
        }
    }

    private fun onUiForegroundChanged(isForeground: Boolean) {
        if (mode != Mode.Monitoring && mode != Mode.Calibrating) return
        scheduler.execute {
            val session = activeSession ?: return@execute
            if (offNetwork) return@execute
            if (isForeground) {
                if (httpDegraded) {
                    httpDegraded = false
                    consecutiveWsDrops = 0
                    consecutiveHealthyHttp = 0
                    PrinterMonitorCoordinator.subscriptionProfileOverride = null
                    runCatching { session.connect() }
                }
                runCatching {
                    session.setSubscriptionProfile(ProjectIntents.SubscriptionProfile.Foreground)
                    session.client?.setSessionPolicy(FOREGROUND_HEARTBEAT_MS, unboundedReconnect = true)
                }
            } else if (!httpDegraded) {
                runCatching {
                    session.setSubscriptionProfile(ProjectIntents.SubscriptionProfile.BackgroundAlert)
                    session.client?.setSessionPolicy(BACKGROUND_HEARTBEAT_MS, unboundedReconnect = true)
                }
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                detachMonitoring(clearRecord = false)
                mode = Mode.Uploading
                monitoringActive = false
                PrinterMonitorCoordinator.fgsMode = "uploading"
                printerName = intent.getStringExtra(EXTRA_PRINTER).orEmpty()
                filename = intent.getStringExtra(EXTRA_FILENAME).orEmpty()
                currentStatus = getString(R.string.send_live_preparing)
                promote(uploadNotification(currentStatus, progressPercent = -1, indeterminate = true), holdLocks = true)
            }
            ACTION_UPDATE -> {
                if (mode == Mode.Uploading) {
                    refreshWakeLockIfNeeded()
                    intent.getStringExtra(EXTRA_STATUS)?.let { status ->
                        currentStatus = status
                        val percent = intent.getIntExtra(EXTRA_PROGRESS_PERCENT, -1)
                        val indeterminate = intent.getBooleanExtra(EXTRA_PROGRESS_INDETERMINATE, true)
                        if (foreground) {
                            getSystemService(NotificationManager::class.java)
                                ?.notify(NOTIFICATION_ID, uploadNotification(status, percent, indeterminate))
                        }
                    }
                }
            }
            ACTION_CANCEL -> {
                onCancel?.invoke()
                demote(clearRecord = true)
            }
            ACTION_STOP -> {
                if (mode == Mode.Uploading) {
                    demote(clearRecord = false)
                }
            }
            ACTION_START_MONITOR -> {
                val id = intent.getStringExtra(EXTRA_PRINTER_ID).orEmpty()
                val host = intent.getStringExtra(EXTRA_PRINTER_HOST).orEmpty()
                val port = intent.getIntExtra(EXTRA_PRINTER_PORT, 7125)
                if (id.isBlank() || host.isBlank()) {
                    demote(clearRecord = true)
                    return START_NOT_STICKY
                }
                val startCalibrating = intent.getBooleanExtra(EXTRA_CALIBRATING, false)
                startMonitoring(
                    id = id,
                    name = intent.getStringExtra(EXTRA_PRINTER).orEmpty(),
                    host = host,
                    port = port,
                    file = intent.getStringExtra(EXTRA_FILENAME).orEmpty(),
                    calibrating = startCalibrating,
                )
            }
            ACTION_STOP_MONITOR -> {
                demote(clearRecord = true)
            }
        }
        return START_NOT_STICKY
    }

    private fun startMonitoring(
        id: String,
        name: String,
        host: String,
        port: Int,
        file: String,
        calibrating: Boolean,
    ) {
        detachMonitoring(clearRecord = false)
        printerId = id
        printerName = name
        printerHost = host
        printerPort = port
        filename = file
        mode = if (calibrating) Mode.Calibrating else Mode.Monitoring
        monitoringActive = true
        val now = System.currentTimeMillis()
        calibratingStartedAtMs = if (calibrating) now else 0L
        terminalSeenAtMs = null
        unreachableSinceMs = null
        consecutiveWsDrops = 0
        consecutiveHealthyHttp = 0
        httpDegraded = false
        lastStateWasConnected = false
        PrinterMonitorCoordinator.monitorStartedAtMs = now
        PrinterMonitorCoordinator.fgsMode = if (calibrating) "calibrating" else "monitoring"
        PrinterMonitorCoordinator.subscriptionProfileOverride = null

        val session = PrinterMonitorCoordinator.acquireLease(
            applicationContext,
            id,
            PrinterMonitorCoordinator.LeaseKind.BACKGROUND_MONITOR,
        )
        activeSession = session
        val snap = session.view.snapshot as? ProjectIntents.OptionalPrintJobSnapshot.Value
        val usedSlots = PrinterMonitorCoordinator.captureInitialUsedSlots(snap?.value)
        val caps = snap?.value?.capabilities as? ProjectIntents.OptionalPrinterCapabilities.Value
        PrinterMonitorCoordinator.saveActiveRecord(
            applicationContext,
            ActiveMonitorRecord(
                monitoringActive = true,
                printerId = id,
                printerName = name,
                printerHost = host,
                printerPort = port,
                filename = file,
                usedSlots = usedSlots,
                hasU1Config = caps?.value?.hasMultiHead == true,
            ),
        )
        scheduleWatchdog(applicationContext)

        // Locks are held ONLY during Calibrating; released immediately upon entering Monitoring.
        promote(monitorNotification(telemetry = null), holdLocks = calibrating)
        registerNetworkCallbacks()

        sessionSub = session.subscribe {
            scheduler.execute { onSessionUpdate(session) }
        }
        scheduler.execute {
            if (!offNetwork) {
                if (session.state !is ProjectIntents.MoonrakerConnectionState.Connected &&
                    session.state !is ProjectIntents.MoonrakerConnectionState.Connecting
                ) {
                    runCatching { session.connect() }
                }
                val profile = if (uiForeground) {
                    ProjectIntents.SubscriptionProfile.Foreground
                } else {
                    ProjectIntents.SubscriptionProfile.BackgroundAlert
                }
                val hb = if (uiForeground) FOREGROUND_HEARTBEAT_MS else BACKGROUND_HEARTBEAT_MS
                runCatching {
                    session.setSubscriptionProfile(profile)
                    session.client?.setSessionPolicy(hb, unboundedReconnect = true)
                }
            }
            onSessionUpdate(session)
        }
        startHealthTicker()
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        android.util.Log.w(
            "OrcaXRMonitor",
            "PrintMonitorService onTimeout startId=$startId fgsType=$fgsType; keeping watchdog active",
        )
        // Per Section 4.1: release locks and stopSelf() while preserving ActiveMonitorRecord.monitoringActive = true
        // and JOB_ID = 2004 so periodic watchdog monitoring continues seamlessly.
        releaseLocks()
        detachMonitoring(clearRecord = false)
        if (foreground) {
            foreground = false
            stopForeground(STOP_FOREGROUND_DETACH)
        }
        stopSelf()
    }

    private fun registerNetworkCallbacks() {
        unregisterNetworkCallbacks()
        val cm = getSystemService(ConnectivityManager::class.java) ?: return

        fun makeCallback(bucket: MutableSet<Network>): ConnectivityManager.NetworkCallback =
            object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    bucket.add(network)
                    evaluateNetworkPresence()
                }
                override fun onLost(network: Network) {
                    bucket.remove(network)
                    evaluateNetworkPresence()
                }
                override fun onUnavailable() {
                    evaluateNetworkPresence()
                }
            }

        val wifiCb = makeCallback(wifiNetworks)
        val ethCb = makeCallback(ethernetNetworks)
        val vpnCb = makeCallback(vpnNetworks)
        wifiCallback = wifiCb
        ethernetCallback = ethCb
        vpnCallback = vpnCb

        runCatching {
            cm.registerNetworkCallback(
                NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build(),
                wifiCb,
            )
            cm.registerNetworkCallback(
                NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET).build(),
                ethCb,
            )
            cm.registerNetworkCallback(
                NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_VPN).build(),
                vpnCb,
            )
        }
        evaluateNetworkPresence()
    }

    private fun unregisterNetworkCallbacks() {
        val cm = getSystemService(ConnectivityManager::class.java)
        wifiCallback?.let { runCatching { cm?.unregisterNetworkCallback(it) } }
        ethernetCallback?.let { runCatching { cm?.unregisterNetworkCallback(it) } }
        vpnCallback?.let { runCatching { cm?.unregisterNetworkCallback(it) } }
        wifiCallback = null
        ethernetCallback = null
        vpnCallback = null
        wifiNetworks.clear()
        ethernetNetworks.clear()
        vpnNetworks.clear()
    }

    private fun hasLocalTransportNow(): Boolean {
        if (wifiNetworks.isNotEmpty() || ethernetNetworks.isNotEmpty() || vpnNetworks.isNotEmpty()) return true
        val cm = getSystemService(ConnectivityManager::class.java) ?: return true
        val active = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(active) ?: return false
        return caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) ||
            caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
    }

    private fun evaluateNetworkPresence() {
        val onLan = hasLocalTransportNow()
        val wasOff = offNetwork
        offNetwork = !onLan
        if (offNetwork) {
            PrinterMonitorCoordinator.fgsMode = "offNetwork"
            unreachableSinceMs = null
            scheduler.execute {
                val session = activeSession ?: return@execute
                runCatching {
                    session.client?.setSessionPolicy(null, unboundedReconnect = false)
                    session.client?.disconnect()
                }
            }
            if (foreground) {
                getSystemService(NotificationManager::class.java)
                    ?.notify(NOTIFICATION_ID, offNetworkNotification())
            }
        } else if (wasOff && (mode == Mode.Monitoring || mode == Mode.Calibrating)) {
            PrinterMonitorCoordinator.fgsMode = if (mode == Mode.Calibrating) "calibrating" else "monitoring"
            consecutiveWsDrops = 0
            httpDegraded = false
            PrinterMonitorCoordinator.subscriptionProfileOverride = null
            scheduler.execute {
                val session = activeSession ?: return@execute
                runCatching {
                    session.connect()
                    session.client?.setSessionPolicy(
                        if (uiForeground) FOREGROUND_HEARTBEAT_MS else BACKGROUND_HEARTBEAT_MS,
                        unboundedReconnect = true,
                    )
                }
            }
        }
    }

    private fun startHealthTicker() {
        monitorTask?.cancel(false)
        monitorTask = scheduler.scheduleWithFixedDelay(
            { healthTick() },
            HTTP_FALLBACK_POLL_MS,
            HTTP_FALLBACK_POLL_MS,
            TimeUnit.MILLISECONDS,
        )
    }

    private fun healthTick() {
        if (mode != Mode.Monitoring && mode != Mode.Calibrating) return
        val now = System.currentTimeMillis()
        if (mode == Mode.Calibrating && calibratingStartedAtMs > 0L && now - calibratingStartedAtMs >= CALIBRATING_FAILSAFE_MS) {
            transitionToMonitoring()
        }
        if (offNetwork) return

        val session = activeSession ?: return
        if (httpDegraded) {
            val ok = runCatching { session.refresh().get(10, TimeUnit.SECONDS); true }.getOrDefault(false)
            if (ok) {
                unreachableSinceMs = null
                consecutiveHealthyHttp++
                if (consecutiveHealthyHttp >= HTTP_HEALTHY_BEFORE_WS_PROMOTE) {
                    httpDegraded = false
                    consecutiveWsDrops = 0
                    consecutiveHealthyHttp = 0
                    PrinterMonitorCoordinator.subscriptionProfileOverride = null
                    runCatching {
                        session.connect()
                        session.client?.setSessionPolicy(
                            if (uiForeground) FOREGROUND_HEARTBEAT_MS else BACKGROUND_HEARTBEAT_MS,
                            unboundedReconnect = true,
                        )
                    }
                }
            } else {
                consecutiveHealthyHttp = 0
                val since = unreachableSinceMs ?: now.also { unreachableSinceMs = it }
                if (now - since >= UNREACHABLE_SHUTDOWN_GRACE_MS) {
                    mainHandler.post { demote(clearRecord = true) }
                }
            }
        } else {
            val state = session.state
            if (state !is ProjectIntents.MoonrakerConnectionState.Connected) {
                val since = unreachableSinceMs ?: now.also { unreachableSinceMs = it }
                if (now - since >= UNREACHABLE_SHUTDOWN_GRACE_MS) {
                    mainHandler.post { demote(clearRecord = true) }
                }
            } else {
                unreachableSinceMs = null
            }
        }

        terminalSeenAtMs?.let { first ->
            if (now - first >= TERMINAL_SHUTDOWN_GRACE_MS) {
                mainHandler.post { demote(clearRecord = true) }
            }
        }
    }

    private fun onSessionUpdate(session: PrinterSessionClient) {
        if (mode != Mode.Monitoring && mode != Mode.Calibrating) return
        val now = System.currentTimeMillis()
        val connState = session.state
        val isConnected = connState is ProjectIntents.MoonrakerConnectionState.Connected
        if (!offNetwork && !httpDegraded) {
            if (lastStateWasConnected && !isConnected) {
                consecutiveWsDrops++
                if (consecutiveWsDrops >= WS_DROPS_BEFORE_HTTP_FALLBACK) {
                    httpDegraded = true
                    consecutiveHealthyHttp = 0
                    PrinterMonitorCoordinator.subscriptionProfileOverride = "httpPoll"
                    runCatching {
                        session.client?.setSessionPolicy(null, unboundedReconnect = false)
                        session.client?.disconnect()
                    }
                }
            } else if (isConnected) {
                consecutiveWsDrops = 0
                unreachableSinceMs = null
            }
        }
        lastStateWasConnected = isConnected

        val snap = (session.view.snapshot as? ProjectIntents.OptionalPrintJobSnapshot.Value)?.value ?: return

        // Transition Calibrating -> Monitoring once actually printing (layer >= 1 or printDurationS > 0).
        if (mode == Mode.Calibrating) {
            val layer = (snap.currentLayer as? ProjectIntents.OptionalFinite.Value)?.value ?: 0.0
            val dur = (snap.printDurationS as? ProjectIntents.OptionalFinite.Value)?.value ?: 0.0
            if (snap.state == ProjectIntents.PrintJobState.Printing && (layer >= 1.0 || dur > 0.0)) {
                transitionToMonitoring()
            }
        }

        val planEta = queryPlanEtaSeconds(snap)
        val telemetry = PrinterMonitorTelemetry.fromSnapshot(
            snapshot = snap,
            planEtaS = planEta,
            planProgressSegments = PrinterMonitorCoordinator.planProgressSegments,
            nowMs = now,
        )
        if (telemetry.filename.isNotEmpty()) filename = telemetry.filename
        PrinterMonitorCoordinator.publishTelemetry(telemetry)

        // Evaluate persisted alert state machine via shared Rust `orcaxr_printer::alerts`.
        val record = PrinterMonitorCoordinator.loadActiveRecord(applicationContext)
        val usedSlots = record?.usedSlots?.takeIf { it.isNotEmpty() } ?: listOf(0)
        val toolMap = (snap.activeToolMap as? ProjectIntents.OptionalToolHeadMappingList.Value)?.value.orEmpty()
        runCatching {
            val reply = PrinterMonitorCoordinator.evaluateAlert(
                context = applicationContext,
                printerId = printerId,
                snapshot = snap,
                usedSlots = usedSlots,
                activeToolMap = toolMap,
            )
            when (val emitted = reply.emitAlert) {
                is ProjectIntents.OptionalPrintAlertEvent.Value -> {
                    postAlertNotification(applicationContext, printerId, printerName, filename, emitted.value)
                }
                is ProjectIntents.OptionalPrintAlertEvent.Absent -> {
                    if (reply.clearAlert) cancelAlertNotification(applicationContext)
                }
            }
        }

        if (foreground && !offNetwork) {
            getSystemService(NotificationManager::class.java)
                ?.notify(NOTIFICATION_ID, monitorNotification(telemetry))
        }

        val isInteractive = runCatching {
            getSystemService(PowerManager::class.java)?.isInteractive ?: false
        }.getOrDefault(false)
        runCatching {
            dev.orcaxr.nativeapp.widget.PrinterCameraWidgetFetcher.pushTelemetry(
                context = applicationContext,
                printerId = printerId,
                telemetry = telemetry,
                isInteractive = isInteractive,
            )
        }

        if (telemetry.isTerminal) {
            val firstSeen = terminalSeenAtMs ?: now.also { terminalSeenAtMs = it }
            if (now - firstSeen >= TERMINAL_SHUTDOWN_GRACE_MS) {
                mainHandler.post { demote(clearRecord = true) }
            }
        } else {
            terminalSeenAtMs = null
        }
    }

    private fun queryPlanEtaSeconds(snap: ProjectIntents.PrintJobSnapshot): Long? {
        val client = PrinterMonitorCoordinator.planClient ?: return null
        val filePos = (snap.filePosition as? ProjectIntents.OptionalCounter.Value)?.value ?: 0L
        val dur = (snap.printDurationS as? ProjectIntents.OptionalFinite.Value)?.value ?: 0.0
        val prog = (snap.progress as? ProjectIntents.OptionalFinite.Value)?.value ?: 0.0
        val speed = (snap.speedFactor as? ProjectIntents.OptionalFinite.Value)?.value ?: 1.0
        val mapEntries = (snap.activeToolMap as? ProjectIntents.OptionalToolHeadMappingList.Value)?.value.orEmpty()
        val mapJson = mapEntries.joinToString(",", "[", "]") {
            "{\"logicalSlot\":${it.logicalSlot},\"physicalHead\":${it.physicalHead}}"
        }
        return runCatching {
            val json = client.queryLiveJson(filePos, dur, prog, speed, mapJson)
            val parsed = dev.orcaxr.nativeapp.widget.SimpleJson.parse(json) as? Map<*, *>
            (parsed?.get("etaS") as? Number)?.toLong()?.takeIf { it > 0L }
        }.getOrNull()
    }

    private fun transitionToMonitoring() {
        if (mode != Mode.Calibrating) return
        mode = Mode.Monitoring
        PrinterMonitorCoordinator.fgsMode = if (offNetwork) "offNetwork" else "monitoring"
        releaseLocks()
    }

    private fun promote(notification: Notification, holdLocks: Boolean) {
        if (holdLocks) acquireLocks() else releaseLocks()
        ensureChannels(this)
        if (!foreground) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE,
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
            foreground = true
        } else {
            getSystemService(NotificationManager::class.java)?.notify(NOTIFICATION_ID, notification)
        }
    }

    private fun detachMonitoring(clearRecord: Boolean) {
        monitorTask?.cancel(false)
        monitorTask = null
        sessionSub?.close()
        sessionSub = null
        unregisterNetworkCallbacks()
        if (printerId.isNotBlank() && activeSession != null) {
            PrinterMonitorCoordinator.releaseLease(
                applicationContext,
                printerId,
                PrinterMonitorCoordinator.LeaseKind.BACKGROUND_MONITOR,
            )
        }
        activeSession = null
        if (clearRecord) {
            PrinterMonitorCoordinator.clearActiveRecord(applicationContext)
            cancelWatchdog(applicationContext)
        }
    }

    private fun demote(clearRecord: Boolean) {
        detachMonitoring(clearRecord)
        mode = Mode.Idle
        monitoringActive = false
        PrinterMonitorCoordinator.fgsMode = "idle"
        releaseLocks()
        if (foreground) {
            foreground = false
            stopForeground(STOP_FOREGROUND_REMOVE)
        }
        stopSelf()
    }

    private fun acquireLocks() {
        runCatching {
            val power = getSystemService(PowerManager::class.java)
            if (wakeLock == null && power != null) {
                wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "OrcaXR:PrintUpload").apply {
                    setReferenceCounted(false)
                    acquire(WAKELOCK_TIMEOUT_MS)
                }
                lastWakeLockRefreshMs = System.currentTimeMillis()
            }
        }
        runCatching {
            val wifi = applicationContext.getSystemService(WifiManager::class.java)
            if (wifiLock == null && wifi != null) {
                wifiLock = wifi.createWifiLock(WifiManager.WIFI_MODE_FULL_LOW_LATENCY, "OrcaXR:PrintUploadWifi").apply {
                    setReferenceCounted(false)
                    acquire()
                }
            }
        }
    }

    private fun refreshWakeLockIfNeeded() {
        val now = System.currentTimeMillis()
        if (now - lastWakeLockRefreshMs < WAKELOCK_REFRESH_INTERVAL_MS) return
        lastWakeLockRefreshMs = now
        runCatching {
            wakeLock?.let { lock ->
                if (lock.isHeld) lock.acquire(WAKELOCK_TIMEOUT_MS)
            }
        }
    }

    private fun releaseLocks() {
        runCatching {
            wakeLock?.let { if (it.isHeld) it.release() }
            wakeLock = null
        }
        runCatching {
            wifiLock?.let { if (it.isHeld) it.release() }
            wifiLock = null
        }
    }

    private fun launchDevicePendingIntent(pauseConfirm: Boolean): PendingIntent {
        val launchIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(MainActivity.EXTRA_NAV_AREA, "device")
            if (printerId.isNotBlank()) putExtra(MainActivity.EXTRA_PRINTER_ID, printerId)
            if (pauseConfirm) {
                putExtra(MainActivity.EXTRA_PAUSE_CONFIRM, true)
                if (filename.isNotBlank()) putExtra(MainActivity.EXTRA_EXPECTED_FILENAME, filename)
            }
        }
        return PendingIntent.getActivity(
            this,
            if (pauseConfirm) REQUEST_CODE_PAUSE else REQUEST_CODE_LAUNCH,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun uploadNotification(status: String, progressPercent: Int, indeterminate: Boolean): Notification {
        val cancelIntent = PendingIntent.getService(
            this,
            REQUEST_CODE_CANCEL,
            Intent(this, PrintMonitorService::class.java).setAction(ACTION_CANCEL),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val title = if (printerName.isNotEmpty() && filename.isNotEmpty()) {
            "$printerName - $filename"
        } else if (filename.isNotEmpty()) {
            filename
        } else {
            getString(R.string.send_channel)
        }
        val builder = Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle(title)
            .setContentText(status)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(launchDevicePendingIntent(pauseConfirm = false))
            .addAction(
                Notification.Action.Builder(null, getString(R.string.send_cancel), cancelIntent).build(),
            )
        if (!indeterminate && progressPercent in 0..100) {
            builder.setProgress(100, progressPercent, false)
        } else {
            builder.setProgress(0, 0, true)
        }
        return builder.build()
    }

    private fun offNetworkNotification(): Notification {
        val stopPending = PendingIntent.getService(
            this,
            REQUEST_CODE_STOP_MONITOR,
            Intent(this, PrintMonitorService::class.java).setAction(ACTION_STOP_MONITOR),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, CHANNEL_LIVE_UPDATE)
            .setSmallIcon(android.R.drawable.stat_notify_sync_noanim)
            .setContentTitle(printerName.ifBlank { getString(R.string.send_live_channel) })
            .setContentText(getString(R.string.monitor_paused_off_network))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(launchDevicePendingIntent(pauseConfirm = false))
            .addAction(Notification.Action.Builder(null, getString(R.string.send_live_stop_tracking), stopPending).build())
            .build()
    }

    private fun monitorNotification(telemetry: PrinterMonitorTelemetry?): Notification {
        val stopPending = PendingIntent.getService(
            this,
            REQUEST_CODE_STOP_MONITOR,
            Intent(this, PrintMonitorService::class.java).setAction(ACTION_STOP_MONITOR),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val displayFile = telemetry?.filename?.takeIf { it.isNotEmpty() } ?: filename
        val title = when {
            printerName.isNotEmpty() && displayFile.isNotEmpty() -> "$printerName - $displayFile"
            displayFile.isNotEmpty() -> displayFile
            printerName.isNotEmpty() -> printerName
            else -> getString(R.string.send_live_channel)
        }
        val statusText = when {
            telemetry == null -> getString(R.string.send_live_connecting)
            telemetry.isHeating -> buildList {
                add(getString(R.string.send_live_heating))
                telemetry.formatTemps()?.let { add(it) }
            }.joinToString(" | ")
            telemetry.state == "printing" -> buildList {
                add("${telemetry.progressPercent}%")
                telemetry.formatLayer()?.let { add(getString(R.string.send_live_layer_short, it)) }
                telemetry.formatFinishTime(
                    is24Hour = DateFormat.is24HourFormat(this@PrintMonitorService),
                    tomorrowLabel = getString(R.string.print_finish_tomorrow),
                )?.let { add(getString(R.string.send_live_finish_short, it)) }
                    ?: telemetry.formatEta()?.let { add(it) }
                telemetry.formatTemps()?.let { add(it) }
            }.joinToString(" | ")
            telemetry.state == "paused" -> buildList {
                add(getString(R.string.send_live_paused))
                add("${telemetry.progressPercent}%")
                telemetry.formatTemps()?.let { add(it) }
            }.joinToString(" | ")
            telemetry.state == "complete" -> getString(R.string.send_live_complete)
            telemetry.state == "cancelled" -> getString(R.string.send_live_cancelled)
            telemetry.state == "error" -> telemetry.message ?: getString(R.string.send_live_error)
            else -> telemetry.state.replaceFirstChar { it.uppercase() }
        }

        val builder = Notification.Builder(this, CHANNEL_LIVE_UPDATE)
            .setSmallIcon(android.R.drawable.stat_sys_upload_done)
            .setContentTitle(title)
            .setContentText(statusText)
            .setOngoing(telemetry == null || !telemetry.isTerminal)
            .setOnlyAlertOnce(true)
            .setContentIntent(launchDevicePendingIntent(pauseConfirm = false))

        if (telemetry != null && telemetry.state == "printing") {
            val pauseAction = Notification.Action.Builder(
                null,
                getString(R.string.send_live_pause_action),
                launchDevicePendingIntent(pauseConfirm = true),
            )
                .setAuthenticationRequired(true)
                .build()
            builder.addAction(pauseAction)
        }
        builder.addAction(
            Notification.Action.Builder(null, getString(R.string.send_live_stop_tracking), stopPending).build(),
        )

        val percent = telemetry?.progressPercent ?: 0
        if (Build.VERSION.SDK_INT >= 36 && telemetry != null) {
            applyProgressStyleApi36(builder, telemetry, percent)
        } else if (telemetry == null || telemetry.isHeating) {
            builder.setProgress(0, 0, true)
        } else {
            builder.setProgress(100, percent, false)
        }
        return builder.build()
    }

    private fun applyProgressStyleApi36(
        builder: Notification.Builder,
        telemetry: PrinterMonitorTelemetry,
        percent: Int,
    ) {
        if (Build.VERSION.SDK_INT < 36) return
        val style = Notification.ProgressStyle()
        if (telemetry.isHeating) {
            style.addProgressSegment(
                Notification.ProgressStyle.Segment(100).setColor(PrinterMonitorTelemetry.COLOR_HEATING),
            )
            style.setProgress(15)
        } else {
            val segments = PrinterMonitorTelemetry.buildProgressSegments(
                buckets = telemetry.progressSegments,
                heads = telemetry.heads,
                activeToolMap = telemetry.activeToolMap,
                activePhysicalHead = telemetry.activePhysicalHead,
            )
            val totalLen = segments.sumOf { it.length }.coerceAtLeast(1)
            for (seg in segments) {
                style.addProgressSegment(
                    Notification.ProgressStyle.Segment(seg.length).setColor(seg.colorArgb),
                )
            }
            val scaled = ((percent / 100.0) * totalLen).roundToInt().coerceIn(0, totalLen)
            style.setProgress(scaled)
        }
        builder.setStyle(style)
    }

    override fun onDestroy() {
        if (activeInstance === this) activeInstance = null
        detachMonitoring(clearRecord = false)
        monitoringActive = false
        releaseLocks()
        scheduler.shutdownNow()
        super.onDestroy()
    }
}
