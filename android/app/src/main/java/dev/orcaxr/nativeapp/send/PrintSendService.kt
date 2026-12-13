package dev.orcaxr.nativeapp.send

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.content.ContextCompat
import dev.orcaxr.core.AppCredentialVault
import dev.orcaxr.nativeapp.MainActivity
import dev.orcaxr.nativeapp.R
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/**
 * Foreground service for:
 * 1. Streaming large G-code files to Moonraker and executing pre-print preparation
 *    ([ACTION_START]), holding `PARTIAL_WAKE_LOCK` + `WifiLock` during active transfer.
 * 2. Optional post-upload active print Live Update tracking ([ACTION_START_MONITOR]),
 *    immediately releasing wake/Wi-Fi locks and polling [ActivePrintMonitorRepo] at an
 *    adaptive cadence (`<= 5 s` interactive foreground, `>= 30 s` screen off/backgrounded)
 *    with Android 16 (`SDK_INT >= 36`) `Notification.ProgressStyle` Live Updates and a
 *    direct Pause confirmation deep link.
 *
 * Uses existing `connectedDevice|dataSync` FGS types in `AndroidManifest.xml`; no
 * `FOREGROUND_SERVICE_SPECIAL_USE` permission is declared.
 */
class PrintSendService : Service() {
    companion object {
        const val CHANNEL = "orcaxr_print_send"
        const val CHANNEL_LIVE_UPDATE = "orcaxr_print_live_update"
        const val NOTIFICATION_ID = 2002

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

        private const val REQUEST_CODE_CANCEL = 0
        private const val REQUEST_CODE_LAUNCH = 1
        private const val REQUEST_CODE_PAUSE = 2
        private const val REQUEST_CODE_STOP_MONITOR = 3

        private const val COLOR_HEATING = 0xFFF59E0B.toInt()
        private const val COLOR_PRINTING = 0xFF009688.toInt()
        private const val HEATING_SEGMENT_LEN = 15
        private const val PRINTING_SEGMENT_LEN = 85
        private const val WAKELOCK_TIMEOUT_MS = 45L * 60L * 1000L
        private const val WAKELOCK_REFRESH_INTERVAL_MS = 15L * 60L * 1000L

        /** Invoked if the operator taps "Cancel send" from the upload notification. */
        @Volatile
        var onCancel: (() -> Unit)? = null

        /** Whether the app UI is currently visible in the foreground (used for adaptive cadence). */
        @Volatile
        private var uiForeground: Boolean = false

        /** Whether this service is currently tracking an active print in monitor mode. */
        @Volatile
        var monitoringActive: Boolean = false
            private set

        /** Live in-process service instance so upload progress updates never trigger background startService restrictions. */
        @Volatile
        private var activeInstance: PrintSendService? = null

        fun setUiForeground(foreground: Boolean) {
            uiForeground = foreground
        }

        fun start(context: Context, printerName: String, filename: String) {
            val intent = Intent(context, PrintSendService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_PRINTER, printerName)
                putExtra(EXTRA_FILENAME, filename)
            }
            runCatching { ContextCompat.startForegroundService(context, intent) }
                .onFailure {
                    dev.orcaxr.nativeapp.mcp.McpLogBuffer.log(
                        "OrcaXRSend",
                        "PrintSendService.start failed: ${it.javaClass.simpleName}: ${it.message}",
                    )
                }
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
            val intent = Intent(context, PrintSendService::class.java).apply {
                action = ACTION_UPDATE
                putExtra(EXTRA_STATUS, status)
                putExtra(EXTRA_PROGRESS_PERCENT, progressPercent)
                putExtra(EXTRA_PROGRESS_INDETERMINATE, indeterminate)
            }
            runCatching { context.startService(intent) }
        }

        fun stop(context: Context) {
            val live = activeInstance
            if (live != null && live.mode == Mode.Upload) {
                live.stopUploadDirect()
                return
            }
            val intent = Intent(context, PrintSendService::class.java).apply {
                action = ACTION_STOP
            }
            runCatching { context.startService(intent) }
        }

        /** Transitions (or starts) [PrintSendService] in low-power Live Update monitoring mode. */
        fun startMonitor(
            context: Context,
            printerId: String,
            printerName: String,
            printerHost: String,
            printerPort: Int,
            filename: String,
        ) {
            val intent = Intent(context, PrintSendService::class.java).apply {
                action = ACTION_START_MONITOR
                putExtra(EXTRA_PRINTER_ID, printerId)
                putExtra(EXTRA_PRINTER, printerName)
                putExtra(EXTRA_PRINTER_HOST, printerHost)
                putExtra(EXTRA_PRINTER_PORT, printerPort)
                putExtra(EXTRA_FILENAME, filename)
            }
            ContextCompat.startForegroundService(context, intent)
        }

        fun stopMonitor(context: Context) {
            val intent = Intent(context, PrintSendService::class.java).apply {
                action = ACTION_STOP_MONITOR
            }
            runCatching { context.startService(intent) }
        }
    }

    private enum class Mode { Idle, Upload, Monitor }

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
    private val mainHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private var monitorTask: ScheduledFuture<*>? = null
    private var monitorStartedAtMs: Long = 0L
    private var terminalSeenAtMs: Long? = null
    private var consecutiveErrors: Int = 0

    override fun onCreate() {
        super.onCreate()
        activeInstance = this
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun updateUploadNotificationDirect(status: String, progressPercent: Int, indeterminate: Boolean) {
        if (mode != Mode.Upload || !foreground) return
        currentStatus = status
        refreshWakeLockIfNeeded()
        runCatching {
            getSystemService(NotificationManager::class.java)
                ?.notify(NOTIFICATION_ID, uploadNotification(status, progressPercent, indeterminate))
        }
    }

    private fun stopUploadDirect() {
        mainHandler.post {
            if (mode != Mode.Monitor) demote()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                stopMonitorLoop()
                mode = Mode.Upload
                monitoringActive = false
                printerName = intent.getStringExtra(EXTRA_PRINTER).orEmpty()
                filename = intent.getStringExtra(EXTRA_FILENAME).orEmpty()
                currentStatus = getString(R.string.send_live_preparing)
                promote(uploadNotification(currentStatus, progressPercent = -1, indeterminate = true), holdLocks = true)
            }
            ACTION_UPDATE -> {
                if (mode == Mode.Upload) {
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
                demote()
            }
            ACTION_STOP -> {
                // Only stop if not actively monitoring (upload finished without monitor handoff)
                if (mode != Mode.Monitor) {
                    demote()
                }
            }
            ACTION_START_MONITOR -> {
                val id = intent.getStringExtra(EXTRA_PRINTER_ID).orEmpty()
                val host = intent.getStringExtra(EXTRA_PRINTER_HOST).orEmpty()
                val port = intent.getIntExtra(EXTRA_PRINTER_PORT, 7125)
                if (host.isBlank()) {
                    demote()
                    return START_NOT_STICKY
                }
                printerId = id
                printerName = intent.getStringExtra(EXTRA_PRINTER).orEmpty()
                printerHost = host
                printerPort = port
                filename = intent.getStringExtra(EXTRA_FILENAME).orEmpty()
                mode = Mode.Monitor
                monitoringActive = true
                monitorStartedAtMs = System.currentTimeMillis()
                terminalSeenAtMs = null
                consecutiveErrors = 0
                // Release PARTIAL_WAKE_LOCK & WifiLock immediately once upload has finished.
                releaseLocks()
                val initial = monitorNotification(telemetry = null)
                promote(initial, holdLocks = false)
                startMonitorLoop()
            }
            ACTION_STOP_MONITOR -> {
                demote()
            }
        }
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        android.util.Log.w(
            "OrcaXRSend",
            "PrintSendService onTimeout for startId $startId, fgsType $fgsType; stopping foreground cleanly",
        )
        if (mode == Mode.Monitor) {
            demote()
        } else if (foreground) {
            foreground = false
            stopForeground(STOP_FOREGROUND_DETACH)
        }
    }

    private fun startMonitorLoop() {
        stopMonitorLoop()
        scheduleNextPoll(delayMs = 0L)
    }

    private fun stopMonitorLoop() {
        monitorTask?.cancel(false)
        monitorTask = null
    }

    private fun scheduleNextPoll(delayMs: Long) {
        if (mode != Mode.Monitor || scheduler.isShutdown) return
        monitorTask = scheduler.schedule({ pollOnce() }, delayMs, TimeUnit.MILLISECONDS)
    }

    private fun pollOnce() {
        if (mode != Mode.Monitor) return
        val now = System.currentTimeMillis()
        if (now - monitorStartedAtMs >= ActivePrintMonitorRepo.MAX_MONITOR_DURATION_MS) {
            demote()
            return
        }

        val apiKey = runCatching {
            AppCredentialVault.shared(applicationContext).current.printerApiKeys
                .firstOrNull { String(CharArray(it.key.size) { i -> it.key[i].toChar() }) == printerId }
                ?.let { String(CharArray(it.secret.size) { i -> it.secret[i].toChar() }) }
        }.getOrNull()

        val telemetry = runCatching {
            ActivePrintMonitorRepo.queryStatus(printerHost, printerPort, apiKey)
        }.getOrNull()

        val isInteractive = runCatching {
            getSystemService(PowerManager::class.java)?.isInteractive ?: false
        }.getOrDefault(false)

        if (telemetry == null) {
            consecutiveErrors++
            if (consecutiveErrors >= ActivePrintMonitorRepo.MAX_CONSECUTIVE_ERRORS) {
                demote()
                return
            }
        } else {
            consecutiveErrors = 0
            if (telemetry.filename.isNotEmpty()) {
                filename = telemetry.filename
            }
            if (foreground) {
                getSystemService(NotificationManager::class.java)
                    ?.notify(NOTIFICATION_ID, monitorNotification(telemetry))
            }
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
                if (now - firstSeen >= ActivePrintMonitorRepo.TERMINAL_SHUTDOWN_GRACE_MS) {
                    demote()
                    return
                }
            } else {
                terminalSeenAtMs = null
            }
        }

        val nextDelay = ActivePrintMonitorRepo.resolvePollIntervalMs(
            isInteractive = isInteractive,
            uiForeground = uiForeground,
        )
        scheduleNextPoll(nextDelay)
    }

    private fun promote(notification: Notification, holdLocks: Boolean) {
        if (holdLocks) {
            acquireLocks()
        } else {
            releaseLocks()
        }
        val manager = getSystemService(NotificationManager::class.java)
        manager?.createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.send_channel), NotificationManager.IMPORTANCE_LOW),
        )
        manager?.createNotificationChannel(
            NotificationChannel(
                CHANNEL_LIVE_UPDATE,
                getString(R.string.send_live_channel),
                NotificationManager.IMPORTANCE_DEFAULT,
            ).apply {
                setSound(null, null)
                enableVibration(false)
            },
        )
        if (!foreground) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE or ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
                )
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
            foreground = true
        } else {
            manager?.notify(NOTIFICATION_ID, notification)
        }
    }

    private fun demote() {
        stopMonitorLoop()
        mode = Mode.Idle
        monitoringActive = false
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
            wakeLock = power?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "OrcaXR:PrintSend")?.apply {
                setReferenceCounted(false)
                acquire(WAKELOCK_TIMEOUT_MS)
            }
            lastWakeLockRefreshMs = System.currentTimeMillis()
        }.onFailure {
            dev.orcaxr.nativeapp.mcp.McpLogBuffer.log("OrcaXRSend", "WakeLock acquire failed: ${it.javaClass.simpleName}: ${it.message}")
        }
        runCatching {
            val wifi = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                WifiManager.WIFI_MODE_FULL_LOW_LATENCY
            } else {
                @Suppress("DEPRECATION")
                WifiManager.WIFI_MODE_FULL_HIGH_PERF
            }
            wifiLock = wifi?.createWifiLock(mode, "OrcaXR:PrintSend")?.apply {
                setReferenceCounted(false)
                acquire()
            }
        }.onFailure {
            dev.orcaxr.nativeapp.mcp.McpLogBuffer.log("OrcaXRSend", "WifiLock acquire failed: ${it.javaClass.simpleName}: ${it.message}")
        }
    }

    /** Extends the bounded wake-lock lease during legitimate slow uploads that exceed 45 minutes. */
    private fun refreshWakeLockIfNeeded() {
        val lock = wakeLock ?: return
        val now = System.currentTimeMillis()
        if (now - lastWakeLockRefreshMs < WAKELOCK_REFRESH_INTERVAL_MS) return
        lastWakeLockRefreshMs = now
        runCatching { lock.acquire(WAKELOCK_TIMEOUT_MS) }
            .onFailure {
                dev.orcaxr.nativeapp.mcp.McpLogBuffer.log("OrcaXRSend", "WakeLock refresh failed: ${it.javaClass.simpleName}: ${it.message}")
            }
    }

    private fun releaseLocks() {
        lastWakeLockRefreshMs = 0L
        runCatching {
            wakeLock?.let { if (it.isHeld) it.release() }
            wakeLock = null
        }
        runCatching {
            wifiLock?.let { if (it.isHeld) it.release() }
            wifiLock = null
        }
    }

    private fun uploadNotification(
        status: String,
        progressPercent: Int = -1,
        indeterminate: Boolean = true,
    ): Notification {
        val cancelIntent = PendingIntent.getService(
            this,
            REQUEST_CODE_CANCEL,
            Intent(this, PrintSendService::class.java).setAction(ACTION_CANCEL),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.let {
            PendingIntent.getActivity(
                this,
                REQUEST_CODE_LAUNCH,
                it,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
        }
        val title = if (filename.isNotEmpty()) filename else if (printerName.isNotEmpty()) printerName else getString(R.string.send_channel)
        val builder = Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle(title)
            .setContentText(status)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(launchIntent)
            .addAction(Notification.Action.Builder(null, getString(R.string.send_cancel), cancelIntent).build())
        when {
            progressPercent in 0..100 -> builder.setProgress(100, progressPercent, false)
            indeterminate -> builder.setProgress(0, 0, true)
            else -> builder.setProgress(0, 0, false)
        }
        return builder.build()
    }

    private fun monitorNotification(telemetry: ActivePrintTelemetry?): Notification {
        val openDeviceIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(MainActivity.EXTRA_NAV_AREA, "device")
            if (printerId.isNotEmpty()) putExtra(MainActivity.EXTRA_PRINTER_ID, printerId)
        }
        val contentIntent = PendingIntent.getActivity(
            this,
            REQUEST_CODE_LAUNCH,
            openDeviceIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

        val pauseIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(MainActivity.EXTRA_NAV_AREA, "device")
            if (printerId.isNotEmpty()) putExtra(MainActivity.EXTRA_PRINTER_ID, printerId)
            putExtra(MainActivity.EXTRA_PAUSE_CONFIRM, true)
        }
        val pausePending = PendingIntent.getActivity(
            this,
            REQUEST_CODE_PAUSE,
            pauseIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

        val stopIntent = PendingIntent.getService(
            this,
            REQUEST_CODE_STOP_MONITOR,
            Intent(this, PrintSendService::class.java).setAction(ACTION_STOP_MONITOR),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

        val displayTitle = when {
            filename.isNotEmpty() && printerName.isNotEmpty() -> "$printerName · $filename"
            filename.isNotEmpty() -> filename
            printerName.isNotEmpty() -> printerName
            else -> getString(R.string.send_live_channel)
        }

        val stateLabel = when {
            telemetry == null -> getString(R.string.send_live_connecting)
            telemetry.isHeating -> getString(R.string.send_live_heating)
            telemetry.state == "paused" -> getString(R.string.send_live_paused)
            telemetry.state == "complete" -> getString(R.string.send_live_complete)
            telemetry.state == "cancelled" -> getString(R.string.send_live_cancelled)
            telemetry.state == "error" -> getString(R.string.send_live_error)
            else -> "${telemetry.progressPercent}%"
        }

        val detailParts = buildList {
            add(stateLabel)
            telemetry?.formatLayer()?.let { add(getString(R.string.send_live_layer_short, it)) }
            telemetry?.formatTemps()?.let { add(it) }
            telemetry?.formatEta()?.let { add(it) }
            telemetry?.formatFinishTime(
                is24Hour = android.text.format.DateFormat.is24HourFormat(this@PrintSendService),
                tomorrowLabel = getString(R.string.print_finish_tomorrow),
            )?.let { add(getString(R.string.send_live_finish_short, it)) }
        }
        val contentText = detailParts.joinToString(" · ")

        val builder = Notification.Builder(this, CHANNEL_LIVE_UPDATE)
            .setSmallIcon(android.R.drawable.stat_sys_upload_done)
            .setContentTitle(displayTitle)
            .setContentText(contentText)
            .setOngoing(telemetry == null || !telemetry.isTerminal)
            .setOnlyAlertOnce(true)
            .setContentIntent(contentIntent)
            .setColor(if (telemetry?.isHeating == true) COLOR_HEATING else COLOR_PRINTING)

        if (telemetry != null && telemetry.state == "printing") {
            builder.addAction(
                Notification.Action.Builder(null, getString(R.string.send_live_pause_action), pausePending).build(),
            )
        }
        builder.addAction(
            Notification.Action.Builder(null, getString(R.string.send_live_stop_tracking), stopIntent).build(),
        )

        val rawPercent = telemetry?.progressPercent?.coerceIn(0, 100) ?: 0
        if (Build.VERSION.SDK_INT >= 36) {
            val scaledProgress = when {
                telemetry == null -> 0
                telemetry.isHeating -> {
                    val nozzleFrac = if (telemetry.nozzleC != null && telemetry.nozzleTargetC != null && telemetry.nozzleTargetC > 1.0) {
                        (telemetry.nozzleC / telemetry.nozzleTargetC).coerceIn(0.0, 1.0)
                    } else 0.5
                    (nozzleFrac * HEATING_SEGMENT_LEN).toInt().coerceIn(1, HEATING_SEGMENT_LEN)
                }
                telemetry.state == "complete" -> HEATING_SEGMENT_LEN + PRINTING_SEGMENT_LEN
                else -> HEATING_SEGMENT_LEN + ((rawPercent * PRINTING_SEGMENT_LEN) / 100)
            }
            val style = Notification.ProgressStyle()
                .addProgressSegment(Notification.ProgressStyle.Segment(HEATING_SEGMENT_LEN).setColor(COLOR_HEATING))
                .addProgressSegment(Notification.ProgressStyle.Segment(PRINTING_SEGMENT_LEN).setColor(COLOR_PRINTING))
                .setStyledByProgress(true)
                .setProgress(scaledProgress)
            builder.setStyle(style)
            if (Build.VERSION.SDK_INT_FULL >= Build.VERSION_CODES_FULL.BAKLAVA_1) {
                builder.setRequestPromotedOngoing(true)
            }
            val shortChip = when {
                telemetry == null -> "…"
                telemetry.isHeating -> getString(R.string.send_live_heating)
                telemetry.state == "complete" -> getString(R.string.send_live_complete)
                telemetry.state == "paused" -> getString(R.string.send_live_paused)
                else -> "${rawPercent}%"
            }
            builder.setShortCriticalText(shortChip)
        } else {
            builder.setProgress(100, rawPercent, telemetry == null)
        }

        return builder.build()
    }

    override fun onDestroy() {
        if (activeInstance === this) activeInstance = null
        demote()
        scheduler.shutdownNow()
        super.onDestroy()
    }
}
