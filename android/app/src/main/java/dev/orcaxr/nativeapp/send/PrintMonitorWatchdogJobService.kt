package dev.orcaxr.nativeapp.send

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobParameters
import android.app.job.JobService
import android.content.Intent
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import dev.orcaxr.core.AndroidLocalNetwork
import dev.orcaxr.core.AppCredentialVault
import dev.orcaxr.core.PrintJobStatus
import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.nativeapp.MainActivity
import dev.orcaxr.nativeapp.R
import okhttp3.Request
import java.util.concurrent.Executors

/**
 * Cold-start-safe periodic `JobScheduler` watchdog (`JOB_ID = 2004`) scheduled
 * while background print monitoring is active.
 *
 * Uses `NETWORK_TYPE_ANY` (supporting Tailscale VPN over metered cellular) and
 * checks `NetworkCapabilities.hasTransport(WIFI || ETHERNET || VPN)` plus
 * `AndroidLocalNetwork` at `onStartJob` entry before issuing network I/O.
 * Never parses disk `LivePrintPlan` files and never calls `startForegroundService()`
 * from the background.
 */
class PrintMonitorWatchdogJobService : JobService() {
    private val worker = Executors.newSingleThreadExecutor()

    override fun onStartJob(params: JobParameters): Boolean {
        val record = PrinterMonitorCoordinator.loadActiveRecord(applicationContext)
        if (record == null || !record.monitoringActive) {
            PrintMonitorService.cancelWatchdog(applicationContext)
            return false
        }

        if (!hasLocalOrVpnTransport()) {
            return false
        }

        if (!AndroidLocalNetwork.permission(applicationContext).granted()) {
            postPermissionRevokedNotice(record.printerName)
            PrinterMonitorCoordinator.clearActiveRecord(applicationContext)
            PrintMonitorService.cancelWatchdog(applicationContext)
            return false
        }

        worker.execute {
            try {
                runWatchdogCheck(record)
            } catch (t: Throwable) {
                android.util.Log.w("OrcaXRWatchdog", "Watchdog check skipped: ${t.message}")
            } finally {
                jobFinished(params, false)
            }
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean = true

    private fun hasLocalOrVpnTransport(): Boolean {
        val cm = getSystemService(ConnectivityManager::class.java) ?: return false
        val active = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(active) ?: return false
        return caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) ||
            caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
    }

    private fun runWatchdogCheck(record: ActiveMonitorRecord) {
        val baseUrl = buildBaseUrl(record.printerHost, record.printerPort)
        val objects = buildList {
            add("webhooks")
            add("print_stats")
            add("virtual_sdcard")
            add("display_status")
            add("extruder")
            add("heater_bed")
            if (record.hasU1Config) {
                add("print_task_config")
                add("filament_detect")
                add("extruder1")
                add("extruder2")
                add("extruder3")
            }
            for (sensor in record.filamentSensors) {
                if (sensor.isNotBlank()) add(sensor)
            }
        }
        val queryUrl = "$baseUrl/printer/objects/query?${objects.joinToString("&")}"
        val apiKey = AppCredentialVault.shared(applicationContext).current.printerApiKeys
            .firstOrNull { u -> String(CharArray(u.key.size) { u.key[it].toChar() }) == record.printerId }
            ?.let { u -> String(CharArray(u.secret.size) { u.secret[it].toChar() }) }

        val reqBuilder = Request.Builder().url(queryUrl).get()
        if (!apiKey.isNullOrBlank()) {
            reqBuilder.header("X-Api-Key", apiKey.trim())
        }

        val http = PrinterMonitorCoordinator.lanHttpClient(applicationContext)
        val body = http.newCall(reqBuilder.build()).execute().use { resp ->
            if (!resp.isSuccessful) return
            resp.body?.string() ?: return
        }

        val nowMs = System.currentTimeMillis()
        val snapshot = PrintJobStatus().use { statusModel ->
            statusModel.applyQuery(body, nowMs.toDouble())
        }
        val usedSlots = record.usedSlots.ifEmpty { listOf(0) }
        val toolMap = (snapshot.activeToolMap as? ProjectIntents.OptionalToolHeadMappingList.Value)?.value.orEmpty()
        val reply = PrinterMonitorCoordinator.evaluateAlert(
            context = applicationContext,
            printerId = record.printerId,
            snapshot = snapshot,
            usedSlots = usedSlots,
            activeToolMap = toolMap,
        )
        when (val emitted = reply.emitAlert) {
            is ProjectIntents.OptionalPrintAlertEvent.Value -> {
                PrintMonitorService.postAlertNotification(
                    context = applicationContext,
                    printerId = record.printerId,
                    printerName = record.printerName,
                    filename = record.filename,
                    event = emitted.value,
                )
            }
            is ProjectIntents.OptionalPrintAlertEvent.Absent -> {
                if (reply.clearAlert) PrintMonitorService.cancelAlertNotification(applicationContext)
            }
        }

        val isTerminal = snapshot.state == ProjectIntents.PrintJobState.Complete ||
            snapshot.state == ProjectIntents.PrintJobState.Cancelled ||
            snapshot.state == ProjectIntents.PrintJobState.Error ||
            snapshot.state == ProjectIntents.PrintJobState.Standby
        if (isTerminal) {
            PrinterMonitorCoordinator.clearActiveRecord(applicationContext)
            PrintMonitorService.cancelWatchdog(applicationContext)
        }
    }

    private fun postPermissionRevokedNotice(printerName: String) {
        PrintMonitorService.ensureChannels(applicationContext)
        val manager = getSystemService(NotificationManager::class.java) ?: return
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(MainActivity.EXTRA_NAV_AREA, "device")
        }
        val pending = PendingIntent.getActivity(
            this,
            5,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = Notification.Builder(this, PrintMonitorService.CHANNEL_ALERTS_STATUS)
            .setSmallIcon(android.R.drawable.stat_sys_warning)
            .setContentTitle(getString(R.string.monitor_permission_revoked_title, printerName.ifBlank { getString(R.string.app_name) }))
            .setContentText(getString(R.string.monitor_permission_revoked_detail))
            .setAutoCancel(true)
            .setContentIntent(pending)
            .build()
        manager.notify(PrintMonitorService.ALERT_NOTIFICATION_ID, notification)
    }

    private fun buildBaseUrl(host: String, port: Int): String {
        val trimmed = host.trim().trimEnd('/')
        return when {
            trimmed.startsWith("http://", ignoreCase = true) ||
                trimmed.startsWith("https://", ignoreCase = true) -> trimmed
            trimmed.contains(":") && !trimmed.startsWith("[") -> "http://[$trimmed]:$port"
            else -> "http://$trimmed:$port"
        }
    }

    override fun onDestroy() {
        worker.shutdownNow()
        super.onDestroy()
    }
}
