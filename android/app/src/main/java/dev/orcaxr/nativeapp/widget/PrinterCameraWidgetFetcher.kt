package dev.orcaxr.nativeapp.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.view.View
import android.widget.RemoteViews
import dev.orcaxr.core.AppCredentialVault
import dev.orcaxr.core.PrinterCamera
import dev.orcaxr.core.PrinterDirectory
import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.nativeapp.MainActivity
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.device.PreferencesTextStore
import dev.orcaxr.nativeapp.send.MonitorHeadTelemetry
import dev.orcaxr.nativeapp.send.PrinterMonitorCoordinator
import dev.orcaxr.nativeapp.send.PrinterMonitorTelemetry
import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Pure decision policy for pushing live [PrinterMonitorTelemetry] from
 * [dev.orcaxr.nativeapp.send.PrintMonitorService] into 4-head cover/home-screen
 * widgets without extra Moonraker status requests or background camera wakeups.
 */
internal object WidgetTelemetrySyncPolicy {
    /** Minimum interval between automatic cover-widget thumbnail refreshes while screen is awake. */
    const val THUMBNAIL_REFRESH_INTERVAL_MS = 60_000L
    const val MIN_HEAD_PILLS_WIDTH_DP = 150

    fun fingerprint(telemetry: PrinterMonitorTelemetry): String {
        val headsPart = telemetry.heads.joinToString(",") { h ->
            "${h.headIndex}:${h.actualC?.roundToInt() ?: ""}:${h.targetC?.roundToInt() ?: ""}:${h.colorHex.orEmpty()}:${h.active}:${h.hasFilament}"
        }
        return listOf(
            telemetry.state,
            telemetry.filename,
            telemetry.progressPercent.toString(),
            telemetry.currentLayer?.toString().orEmpty(),
            telemetry.totalLayers?.toString().orEmpty(),
            telemetry.nozzleC?.roundToInt()?.toString().orEmpty(),
            telemetry.nozzleTargetC?.roundToInt()?.toString().orEmpty(),
            telemetry.bedC?.roundToInt()?.toString().orEmpty(),
            telemetry.bedTargetC?.roundToInt()?.toString().orEmpty(),
            telemetry.estimatedRemainingS?.let { (it + 30L) / 60L }?.toString().orEmpty(),
            telemetry.isHeating.toString(),
            telemetry.activePhysicalHead?.toString().orEmpty(),
            headsPart,
        ).joinToString("|")
    }

    fun shouldPush(previousFingerprint: String?, current: PrinterMonitorTelemetry): Boolean =
        previousFingerprint != fingerprint(current)

    /** Refreshes camera JPEG only when screen is awake and the previous frame is stale. */
    fun shouldRefreshThumbnail(
        lastUpdatedMs: Long,
        nowMs: Long,
        isInteractive: Boolean,
        telemetry: PrinterMonitorTelemetry,
    ): Boolean {
        if (!isInteractive || !telemetry.isActive) return false
        return lastUpdatedMs <= 0L || (nowMs - lastUpdatedMs) >= THUMBNAIL_REFRESH_INTERVAL_MS
    }

    fun shouldShowHeadPills(heads: List<MonitorHeadTelemetry>, minWidthDp: Int): Boolean =
        heads.size > 1 && minWidthDp >= MIN_HEAD_PILLS_WIDTH_DP
}

object PrinterCameraWidgetFetcher {
    private val worker = Executors.newSingleThreadExecutor()
    private val lastPushedFingerprints = ConcurrentHashMap<Int, String>()
    private val widgetMinWidthDp = ConcurrentHashMap<Int, Int>()
    private val inflightByPrinter = ConcurrentHashMap<String, CompletableFuture<Void>>()

    /** Bounded to <= 640x480 RGB_565 (600 KiB raw, safely under Android's 1 MiB Binder Parcel limit). */
    const val MAX_IMAGE_WIDTH = 640
    const val MAX_IMAGE_HEIGHT = 480
    private const val PAUSE_REQUEST_CODE_OFFSET = 100_000
    private val HEAD_PILL_IDS = intArrayOf(
        R.id.widget_head_pill_1,
        R.id.widget_head_pill_2,
        R.id.widget_head_pill_3,
        R.id.widget_head_pill_4,
    )

    private fun units(value: String): List<Int> = value.map { it.code }
    private fun text(units: List<Int>): String = String(CharArray(units.size) { units[it].toChar() })

    fun updateWidgetWidth(context: Context, appWidgetId: Int, minWidthDp: Int) {
        widgetMinWidthDp[appWidgetId] = minWidthDp
        val latest = PrinterMonitorCoordinator.latestTelemetry.value ?: return
        val manager = AppWidgetManager.getInstance(context) ?: return
        val views = RemoteViews(context.packageName, R.layout.widget_printer_camera)
        bindHeadPills(views, latest, minWidthDp)
        manager.partiallyUpdateAppWidget(appWidgetId, views)
    }

    /**
     * Pushes already-fetched [telemetry] from [dev.orcaxr.nativeapp.send.PrintMonitorService]
     * directly into every matching cover/home-screen widget with zero extra status HTTP calls.
     */
    fun pushTelemetry(
        context: Context,
        printerId: String,
        telemetry: PrinterMonitorTelemetry,
        isInteractive: Boolean,
    ) {
        if (printerId.isBlank()) return
        val app = context.applicationContext
        val manager = AppWidgetManager.getInstance(app) ?: return
        val ids = manager.getAppWidgetIds(ComponentName(app, PrinterCameraWidgetProvider::class.java))
        if (ids.isEmpty()) return
        val now = System.currentTimeMillis()
        val fp = WidgetTelemetrySyncPolicy.fingerprint(telemetry)
        for (appWidgetId in ids) {
            val config = PrinterCameraWidgetPrefs.loadConfig(app, appWidgetId) ?: continue
            if (config.printerId != printerId) continue
            val minWidthDp = widgetMinWidthDp[appWidgetId]
                ?: manager.getAppWidgetOptions(appWidgetId).getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 180)
            if (WidgetTelemetrySyncPolicy.shouldPush(lastPushedFingerprints[appWidgetId], telemetry)) {
                lastPushedFingerprints[appWidgetId] = fp
                val views = RemoteViews(app.packageName, R.layout.widget_printer_camera)
                bindTelemetry(app, views, telemetry, minWidthDp)
                setupIntents(app, appWidgetId, config.printerId, telemetry.filename, views, showPause = telemetry.state == "printing")
                manager.partiallyUpdateAppWidget(appWidgetId, views)
            }
            val lastThumbMs = PrinterCameraWidgetPrefs.getLastUpdated(app, appWidgetId)
            if (WidgetTelemetrySyncPolicy.shouldRefreshThumbnail(lastThumbMs, now, isInteractive, telemetry)) {
                fetchAndUpdateAsync(app, appWidgetId)
            }
        }
    }

    fun forgetWidget(appWidgetId: Int) {
        lastPushedFingerprints.remove(appWidgetId)
        widgetMinWidthDp.remove(appWidgetId)
    }

    fun fetchAndUpdateAsync(context: Context, appWidgetId: Int) {
        val app = context.applicationContext
        worker.execute {
            runCatching { fetchAndUpdate(app, appWidgetId) }
                .onFailure { t ->
                    android.util.Log.e("OrcaXRWidget", "Failed widget update for $appWidgetId", t)
                    showError(app, appWidgetId, t.message ?: "Update failed")
                }
        }
    }

    /** Executes widget updates within a bounded timeout (`<= 8 s`), coalescing per `printerId`. */
    fun fetchBatchBlocking(context: Context, appWidgetIds: IntArray, timeoutMs: Long) {
        val app = context.applicationContext
        val deadlineNs = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
        for (id in appWidgetIds) {
            val remainingMs = TimeUnit.NANOSECONDS.toMillis(deadlineNs - System.nanoTime())
            if (remainingMs <= 200L) break
            val cfg = PrinterCameraWidgetPrefs.loadConfig(app, id)
            val key = cfg?.printerId ?: "widget-$id"
            val future = inflightByPrinter.computeIfAbsent(key) {
                CompletableFuture.runAsync(
                    {
                        try {
                            fetchAndUpdate(app, id)
                        } catch (t: Throwable) {
                            android.util.Log.e("OrcaXRWidget", "Widget batch update failed for $id", t)
                            showError(app, id, t.message ?: "Update failed")
                        } finally {
                            inflightByPrinter.remove(key)
                        }
                    },
                    worker,
                )
            }
            runCatching { future.get(remainingMs, TimeUnit.MILLISECONDS) }
        }
    }

    fun showRefreshing(context: Context, appWidgetId: Int) {
        val manager = AppWidgetManager.getInstance(context)
        val views = RemoteViews(context.packageName, R.layout.widget_printer_camera)
        views.setViewVisibility(R.id.widget_progress, View.VISIBLE)
        views.setTextViewText(R.id.widget_subtitle, context.getString(R.string.widget_camera_loading))
        manager.partiallyUpdateAppWidget(appWidgetId, views)
    }

    /**
     * Discovers cameras through shared Rust `orcaxr-printer::camera` (`PrinterCamera.listPlan` + `listRead`),
     * enforcing credential isolation so non-Moonraker direct URLs never receive `X-Api-Key`.
     */
    fun queryCamerasViaCore(
        http: OkHttpClient,
        host: String,
        port: Int,
        apiKey: String?,
        hasU1CameraMonitor: Boolean = false,
    ): List<ProjectIntents.PrinterCamera> {
        val baseUrl = baseUrl(host, port)
        val plan = PrinterCamera.listPlan()
        val path = text(plan.path)
        val reqBuilder = Request.Builder().url("$baseUrl$path").get()
        if (!apiKey.isNullOrBlank()) {
            reqBuilder.header("X-Api-Key", apiKey.trim())
        }
        val body = http.newCall(reqBuilder.build()).execute().use { resp ->
            if (!resp.isSuccessful) return emptyList()
            resp.body?.string() ?: return emptyList()
        }
        val resultJson = extractResultJson(body) ?: body
        val parsed = PrinterCamera.listRead(
            ProjectIntents.CameraListRequest(
                endpoint = ProjectIntents.OptionalText.Value(units(baseUrl)),
                hasU1CameraMonitor = ProjectIntents.OptionalFlag.Value(hasU1CameraMonitor),
            ),
            resultJson,
        )
        return when (parsed) {
            is ProjectIntents.CameraListResult.Cameras -> parsed.value
            else -> emptyList()
        }
    }

    /**
     * Fetches a snapshot frame using `orcaxr-printer::camera`'s `snapshotPlan`,
     * sending `X-Api-Key` ONLY for Moonraker `transport` routes and NEVER for `direct` webcam URLs.
     */
    fun fetchCameraSnapshotBytes(
        http: OkHttpClient,
        baseUrl: String,
        camera: ProjectIntents.PrinterCamera,
        apiKey: String?,
    ): ByteArray? {
        val mechanisms = PrinterCamera.mechanisms(
            ProjectIntents.CameraMechanismsRequest(
                camera = camera,
                pageProtocol = ProjectIntents.OptionalText.Absent(ProjectIntents.Empty),
                authenticated = ProjectIntents.OptionalFlag.Value(!apiKey.isNullOrBlank()),
            ),
        )
        for (mech in mechanisms) {
            if (mech == ProjectIntents.CameraMechanism.Image) continue
            val plan = PrinterCamera.snapshotPlan(
                ProjectIntents.CameraSnapshotRequest(
                    camera = camera,
                    mechanism = ProjectIntents.OptionalCameraMechanism.Value(mech),
                ),
            )
            when (plan) {
                is ProjectIntents.CameraSnapshotPlan.Transport -> {
                    val path = text(plan.value.path)
                    val builder = Request.Builder().url("$baseUrl$path").get()
                    if (!apiKey.isNullOrBlank()) builder.header("X-Api-Key", apiKey.trim())
                    val bytes = executeImageCall(http, builder.build())
                    if (bytes != null) return bytes
                }
                is ProjectIntents.CameraSnapshotPlan.Direct -> {
                    // Zero credential leakage: direct non-Moonraker URLs NEVER attach X-Api-Key.
                    val url = text(plan.value.url)
                    val req = Request.Builder().url(url).get().build()
                    val bytes = executeImageCall(http, req)
                    if (bytes != null) return bytes
                }
                is ProjectIntents.CameraSnapshotPlan.Refused -> Unit
            }
        }
        return null
    }

    private fun executeImageCall(http: OkHttpClient, request: Request): ByteArray? = runCatching {
        http.newCall(request).execute().use { resp ->
            if (!resp.isSuccessful) return@use null
            resp.body?.bytes()?.takeIf { it.isNotEmpty() }
        }
    }.getOrNull()

    private fun fetchAndUpdate(context: Context, appWidgetId: Int) {
        var config = PrinterCameraWidgetPrefs.loadConfig(context, appWidgetId)
        val manager = AppWidgetManager.getInstance(context)
        val http = PrinterMonitorCoordinator.lanHttpClient(context)

        if (config == null) {
            val store = PreferencesTextStore(context, "orcaxr.printers", "directory")
            val directory = PrinterDirectory.load(store.read())
            val printer = directory.printers.firstOrNull {
                text(directory.defaultId).isNotEmpty() && text(directory.defaultId) == text(it.id)
            } ?: directory.printers.firstOrNull()

            if (printer == null) {
                showEmpty(context, appWidgetId)
                return
            }

            val pId = text(printer.id)
            val pName = text(printer.name)
            val pHost = text(printer.host)
            val pPort = printer.port.toInt()
            val apiKey = lookupApiKey(context, pId)
            val cameras = runCatching { queryCamerasViaCore(http, pHost, pPort, apiKey) }.getOrDefault(emptyList())
            val cam = cameras.firstOrNull { it.enabled } ?: cameras.firstOrNull()

            config = CameraWidgetConfig(
                printerId = pId,
                printerName = pName,
                printerHost = pHost,
                printerPort = pPort,
                cameraUid = cam?.let { text(it.uid) } ?: "default",
                cameraName = cam?.let { text(it.name) }.orEmpty(),
                cameraSnapshotUrl = null,
            )
            PrinterCameraWidgetPrefs.saveConfig(context, appWidgetId, config)
        }

        val apiKey = lookupApiKey(context, config.printerId)
        val baseUrl = baseUrl(config.printerHost, config.printerPort)

        // Reuse pooled telemetry if coordinator already holds fresh state for this printer; else query Moonraker.
        val telemetry = if (PrinterMonitorCoordinator.monitoredPrinterId == config.printerId &&
            PrinterMonitorCoordinator.latestTelemetry.value != null
        ) {
            PrinterMonitorCoordinator.latestTelemetry.value
        } else {
            queryTelemetryHttp(http, baseUrl, apiKey)
        }

        val cameras = runCatching {
            queryCamerasViaCore(http, config.printerHost, config.printerPort, apiKey, hasU1CameraMonitor = true)
        }.getOrDefault(emptyList())
        val selectedCam = cameras.firstOrNull { text(it.uid) == config.cameraUid }
            ?: cameras.firstOrNull { it.enabled }
            ?: cameras.firstOrNull()

        var rotDegrees = 0
        var flipH = false
        var flipV = false
        val imageBytes = if (selectedCam != null) {
            rotDegrees = selectedCam.rotationDegrees.toInt()
            flipH = selectedCam.flipHorizontal
            flipV = selectedCam.flipVertical
            fetchCameraSnapshotBytes(http, baseUrl, selectedCam, apiKey)
        } else {
            null
        }

        val bitmap = imageBytes?.let { decodeAndBoundBitmap(it, MAX_IMAGE_WIDTH, MAX_IMAGE_HEIGHT, rotDegrees, flipH, flipV) }
        if (bitmap == null && telemetry == null) {
            val reason = if (cameras.isEmpty()) {
                context.getString(R.string.widget_camera_no_cameras)
            } else {
                context.getString(R.string.widget_camera_error)
            }
            showError(context, appWidgetId, reason)
            return
        }

        val minWidthDp = widgetMinWidthDp[appWidgetId]
            ?: manager.getAppWidgetOptions(appWidgetId).getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 180)
        val views = RemoteViews(context.packageName, R.layout.widget_printer_camera)
        views.setViewVisibility(R.id.widget_progress, View.GONE)
        if (bitmap != null) {
            views.setViewVisibility(R.id.widget_placeholder, View.GONE)
            views.setViewVisibility(R.id.widget_camera_image, View.VISIBLE)
            views.setImageViewBitmap(R.id.widget_camera_image, bitmap)
        } else {
            views.setViewVisibility(R.id.widget_camera_image, View.GONE)
            views.setViewVisibility(R.id.widget_placeholder, View.VISIBLE)
            views.setTextViewText(R.id.widget_placeholder_text, context.getString(R.string.widget_camera_no_cameras))
        }

        val title = if (config.cameraName.isNotEmpty()) {
            "${config.printerName} - ${config.cameraName}"
        } else {
            config.printerName
        }
        views.setTextViewText(R.id.widget_title, title)
        bindTelemetry(context, views, telemetry, minWidthDp)
        if (telemetry != null) {
            lastPushedFingerprints[appWidgetId] = WidgetTelemetrySyncPolicy.fingerprint(telemetry)
        }
        setupIntents(context, appWidgetId, config.printerId, telemetry?.filename.orEmpty(), views, showPause = telemetry?.state == "printing")
        PrinterCameraWidgetPrefs.saveLastUpdated(context, appWidgetId, System.currentTimeMillis())
        manager.updateAppWidget(appWidgetId, views)
    }

    private fun queryTelemetryHttp(http: OkHttpClient, baseUrl: String, apiKey: String?): PrinterMonitorTelemetry? {
        val url = "$baseUrl/printer/objects/query?print_stats&virtual_sdcard&display_status&extruder&heater_bed"
        val builder = Request.Builder().url(url).get()
        if (!apiKey.isNullOrBlank()) builder.header("X-Api-Key", apiKey.trim())
        return runCatching {
            http.newCall(builder.build()).execute().use { resp ->
                if (!resp.isSuccessful) return@use null
                val body = resp.body?.string() ?: return@use null
                PrinterMonitorTelemetry.parseStatusJson(body)
            }
        }.getOrNull()
    }

    private fun bindTelemetry(
        context: Context,
        views: RemoteViews,
        telemetry: PrinterMonitorTelemetry?,
        minWidthDp: Int,
    ) {
        if (telemetry == null) {
            views.setTextViewText(R.id.widget_subtitle, context.getString(R.string.widget_camera_updated_just_now))
            views.setViewVisibility(R.id.widget_telemetry_bar, View.GONE)
            return
        }

        val subtitle = when {
            telemetry.filename.isNotEmpty() -> telemetry.filename
            telemetry.isHeating -> context.getString(R.string.send_live_heating)
            telemetry.state == "paused" -> context.getString(R.string.send_live_paused)
            telemetry.state == "complete" -> context.getString(R.string.send_live_complete)
            telemetry.state == "cancelled" -> context.getString(R.string.send_live_cancelled)
            telemetry.state == "error" -> context.getString(R.string.send_live_error)
            else -> context.getString(R.string.widget_camera_updated_just_now)
        }
        views.setTextViewText(R.id.widget_subtitle, subtitle)

        val primaryParts = buildList {
            if (telemetry.isHeating) {
                add(context.getString(R.string.send_live_heating))
            } else if (telemetry.isActive || telemetry.state == "complete") {
                add("${telemetry.progressPercent}%")
            } else {
                add(telemetry.state.replaceFirstChar { it.uppercase() })
            }
            telemetry.formatLayer()?.let { add(context.getString(R.string.send_live_layer_short, it)) }
            telemetry.formatEta()?.let { add(it) }
        }
        val temps = telemetry.formatTemps().orEmpty()
        views.setViewVisibility(R.id.widget_telemetry_bar, View.VISIBLE)
        views.setProgressBar(R.id.widget_print_progress_bar, 100, telemetry.progressPercent, telemetry.isHeating)
        views.setTextViewText(R.id.widget_telemetry_primary, primaryParts.joinToString(" | "))
        views.setTextViewText(R.id.widget_telemetry_temps, temps)
        bindHeadPills(views, telemetry, minWidthDp)
    }

    private fun bindHeadPills(views: RemoteViews, telemetry: PrinterMonitorTelemetry, minWidthDp: Int) {
        val showPills = WidgetTelemetrySyncPolicy.shouldShowHeadPills(telemetry.heads, minWidthDp)
        views.setViewVisibility(R.id.widget_heads_row, if (showPills) View.VISIBLE else View.GONE)
        if (!showPills) {
            for (pillId in HEAD_PILL_IDS) views.setViewVisibility(pillId, View.GONE)
            return
        }
        for (i in HEAD_PILL_IDS.indices) {
            val head = telemetry.heads.getOrNull(i)
            val pillId = HEAD_PILL_IDS[i]
            if (head == null) {
                views.setViewVisibility(pillId, View.GONE)
            } else {
                views.setViewVisibility(pillId, View.VISIBLE)
                val tempStr = head.actualC?.roundToInt()?.let { "${it}°" } ?: "--"
                val prefix = if (head.active) "*T${head.headIndex + 1}" else "T${head.headIndex + 1}"
                views.setTextViewText(pillId, "$prefix $tempStr")
                PrinterMonitorTelemetry.parseBrightenedColor(head.colorHex)?.let { color ->
                    views.setTextColor(pillId, color)
                }
            }
        }
    }

    private fun setupIntents(
        context: Context,
        appWidgetId: Int,
        printerId: String,
        filename: String,
        views: RemoteViews,
        showPause: Boolean,
    ) {
        val refreshIntent = Intent(context, PrinterCameraWidgetProvider::class.java).apply {
            action = PrinterCameraWidgetProvider.ACTION_REFRESH
            putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
        }
        val refreshPending = PendingIntent.getBroadcast(
            context,
            appWidgetId,
            refreshIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        views.setOnClickPendingIntent(R.id.widget_btn_refresh, refreshPending)

        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(MainActivity.EXTRA_NAV_AREA, "device")
            if (printerId.isNotBlank()) putExtra(MainActivity.EXTRA_PRINTER_ID, printerId)
        }
        val openPending = PendingIntent.getActivity(
            context,
            appWidgetId,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        views.setOnClickPendingIntent(R.id.widget_header, openPending)
        views.setOnClickPendingIntent(R.id.widget_content_container, openPending)

        if (showPause) {
            val pauseIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
                putExtra(MainActivity.EXTRA_NAV_AREA, "device")
                if (printerId.isNotBlank()) putExtra(MainActivity.EXTRA_PRINTER_ID, printerId)
                putExtra(MainActivity.EXTRA_PAUSE_CONFIRM, true)
                if (filename.isNotBlank()) putExtra(MainActivity.EXTRA_EXPECTED_FILENAME, filename)
            }
            val pausePending = PendingIntent.getActivity(
                context,
                PAUSE_REQUEST_CODE_OFFSET + appWidgetId,
                pauseIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            views.setViewVisibility(R.id.widget_btn_pause, View.VISIBLE)
            views.setOnClickPendingIntent(R.id.widget_btn_pause, pausePending)
        } else {
            views.setViewVisibility(R.id.widget_btn_pause, View.GONE)
        }
    }

    private fun showEmpty(context: Context, appWidgetId: Int) {
        val manager = AppWidgetManager.getInstance(context)
        val views = RemoteViews(context.packageName, R.layout.widget_printer_camera)
        views.setViewVisibility(R.id.widget_progress, View.GONE)
        views.setViewVisibility(R.id.widget_camera_image, View.GONE)
        views.setViewVisibility(R.id.widget_telemetry_bar, View.GONE)
        views.setViewVisibility(R.id.widget_placeholder, View.VISIBLE)
        views.setTextViewText(R.id.widget_placeholder_text, context.getString(R.string.widget_camera_no_printers))
        setupIntents(context, appWidgetId, "", "", views, showPause = false)
        manager.updateAppWidget(appWidgetId, views)
    }

    private fun showError(context: Context, appWidgetId: Int, message: String) {
        val manager = AppWidgetManager.getInstance(context)
        val views = RemoteViews(context.packageName, R.layout.widget_printer_camera)
        views.setViewVisibility(R.id.widget_progress, View.GONE)
        views.setTextViewText(R.id.widget_subtitle, message)
        setupIntents(context, appWidgetId, "", "", views, showPause = false)
        manager.partiallyUpdateAppWidget(appWidgetId, views)
    }

    private fun lookupApiKey(context: Context, printerId: String): String? = runCatching {
        AppCredentialVault.shared(context).current.printerApiKeys
            .firstOrNull { text(it.key) == printerId }
            ?.let { text(it.secret) }
    }.getOrNull()

    fun baseUrl(host: String, port: Int): String {
        val trimmed = host.trim().trimEnd('/')
        return when {
            trimmed.startsWith("http://", ignoreCase = true) ||
                trimmed.startsWith("https://", ignoreCase = true) -> trimmed
            trimmed.contains(":") && !trimmed.startsWith("[") -> "http://[$trimmed]:$port"
            else -> "http://$trimmed:$port"
        }
    }

    /** Extracts the JSON value of top-level `"result"` if present, otherwise returns `null`. */
    private fun extractResultJson(body: String): String? {
        val idx = body.indexOf("\"result\"")
        if (idx < 0) return null
        val colon = body.indexOf(':', idx + 8)
        if (colon < 0) return null
        var start = colon + 1
        while (start < body.length && body[start].isWhitespace()) start++
        if (start >= body.length) return null
        val trimmed = body.substring(start).trimEnd()
        return if (trimmed.endsWith("}")) trimmed.dropLast(1).trimEnd() else trimmed
    }

    /**
     * Decodes a JPEG/PNG into `RGB_565` and enforces an exact post-decode bound
     * `width <= maxWidth && height <= maxHeight` (`<= 640x480`, `<= 600 KiB`) via
     * `Bitmap.createScaledBitmap` so 1080p frames never exceed Android's 1 MiB Binder Parcel limit.
     */
    internal fun decodeAndBoundBitmap(
        data: ByteArray,
        maxWidth: Int,
        maxHeight: Int,
        rotationDeg: Int,
        flipH: Boolean,
        flipV: Boolean,
    ): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(data, 0, data.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

        var sampleSize = 1
        while ((bounds.outWidth / (sampleSize * 2)) >= maxWidth && (bounds.outHeight / (sampleSize * 2)) >= maxHeight) {
            sampleSize *= 2
        }
        val opts = BitmapFactory.Options().apply {
            inSampleSize = sampleSize
            inPreferredConfig = Bitmap.Config.RGB_565
        }
        var bitmap = BitmapFactory.decodeByteArray(data, 0, data.size, opts) ?: return null

        if (bitmap.width > maxWidth || bitmap.height > maxHeight) {
            val scale = min(maxWidth.toFloat() / bitmap.width.toFloat(), maxHeight.toFloat() / bitmap.height.toFloat())
            val dstW = (bitmap.width * scale).roundToInt().coerceIn(1, maxWidth)
            val dstH = (bitmap.height * scale).roundToInt().coerceIn(1, maxHeight)
            val scaled = Bitmap.createScaledBitmap(bitmap, dstW, dstH, true)
            if (scaled !== bitmap) bitmap.recycle()
            bitmap = scaled
        }

        if (rotationDeg != 0 || flipH || flipV) {
            val m = Matrix().apply {
                if (flipH || flipV) postScale(if (flipH) -1f else 1f, if (flipV) -1f else 1f)
                if (rotationDeg != 0) postRotate(rotationDeg.toFloat())
            }
            val transformed = Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, m, true)
            if (transformed !== bitmap) bitmap.recycle()
            bitmap = transformed
        }
        return bitmap
    }
}
