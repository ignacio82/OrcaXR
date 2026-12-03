package dev.orcaxr.nativeapp.send

import dev.orcaxr.core.LanTransportPolicy
import dev.orcaxr.nativeapp.device.PrintFinishTime
import dev.orcaxr.nativeapp.widget.SimpleJson
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import okhttp3.OkHttpClient
import okhttp3.Request
import java.time.ZoneId
import java.util.Locale
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt

/**
 * Snapshot of active Klipper/Moonraker print telemetry fetched from
 * `/printer/objects/query?print_stats&virtual_sdcard&display_status&extruder&heater_bed`.
 * Absent fields are handled defensively to match `orcaxr-printer::status`.
 */
data class ActivePrintTelemetry(
    val state: String,
    val filename: String,
    val progressPercent: Int,
    val currentLayer: Int?,
    val totalLayers: Int?,
    val nozzleC: Double?,
    val nozzleTargetC: Double?,
    val bedC: Double?,
    val bedTargetC: Double?,
    val printDurationS: Double?,
    val estimatedRemainingS: Long?,
    val message: String?,
    val fetchedAtMs: Long,
) {
    /** True while printing and either extruder or heated bed is still ramping toward target temperature. */
    val isHeating: Boolean
        get() {
            if (state != "printing") return false
            val nozzleHeating = nozzleTargetC != null && nozzleTargetC > 1.0 &&
                (nozzleC == null || nozzleTargetC - nozzleC > HEATING_TOLERANCE_C)
            val bedHeating = bedTargetC != null && bedTargetC > 1.0 &&
                (bedC == null || bedTargetC - bedC > HEATING_TOLERANCE_C)
            return nozzleHeating || bedHeating
        }

    /** True when the print has reached a terminal state or returned to standby. */
    val isTerminal: Boolean
        get() = state == "complete" || state == "cancelled" || state == "error" || state == "standby"

    /** True when an active print is currently executing or paused. */
    val isActive: Boolean
        get() = state == "printing" || state == "paused"

    fun formatLayer(): String? = when {
        currentLayer != null && totalLayers != null && totalLayers > 0 -> "$currentLayer/$totalLayers"
        currentLayer != null -> "L$currentLayer"
        else -> null
    }

    fun formatTemps(): String? {
        val parts = mutableListOf<String>()
        nozzleC?.let { n ->
            val target = nozzleTargetC?.takeIf { it > 0.5 }
            parts += if (target != null) {
                "N ${n.roundToInt()}°/${target.roundToInt()}°C"
            } else {
                "N ${n.roundToInt()}°C"
            }
        }
        bedC?.let { b ->
            val target = bedTargetC?.takeIf { it > 0.5 }
            parts += if (target != null) {
                "B ${b.roundToInt()}°/${target.roundToInt()}°C"
            } else {
                "B ${b.roundToInt()}°C"
            }
        }
        return parts.takeIf { it.isNotEmpty() }?.joinToString(" · ")
    }

    fun formatEta(): String? {
        val remaining = estimatedRemainingS?.takeIf { it > 0L } ?: return null
        val totalMinutes = (remaining + 30L) / 60L
        val hours = totalMinutes / 60L
        val minutes = totalMinutes % 60L
        return when {
            hours > 0L -> String.format(Locale.ROOT, "%dh %02dm left", hours, minutes)
            totalMinutes > 0L -> String.format(Locale.ROOT, "%dm left", totalMinutes)
            else -> "<1m left"
        }
    }

    fun formatFinishTime(
        is24Hour: Boolean,
        tomorrowLabel: String,
        nowMs: Long = fetchedAtMs,
        zoneId: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault(),
    ): String? = PrintFinishTime.format(
        input = PrintFinishTime.Input(
            isPrinting = state == "printing",
            progress = progressPercent / 100.0,
            printDurationS = printDurationS,
            estimatedRemainingS = estimatedRemainingS?.toDouble(),
            stale = false,
            nowMs = nowMs,
        ),
        is24Hour = is24Hour,
        tomorrowLabel = tomorrowLabel,
        zoneId = zoneId,
        locale = locale,
    )

    companion object {
        private const val HEATING_TOLERANCE_C = 4.0
    }
}

/**
 * Application/service-scoped Moonraker status repository shared by
 * [PrintSendService] (background Live Updates) and [dev.orcaxr.nativeapp.widget.PrinterCameraWidgetFetcher]
 * (cover-screen widget). Every HTTP request runs through [LanTransportPolicy.cleartextGuard]
 * so cleartext printer traffic never leaves the LAN.
 */
object ActivePrintMonitorRepo {
    const val STATUS_QUERY_PATH =
        "/printer/objects/query?print_stats&virtual_sdcard&display_status&extruder&heater_bed"

    /** Fast foreground polling cadence while screen is interactive and OrcaXR UI is visible. */
    const val FOREGROUND_POLL_MS = 5_000L

    /** Power-saving polling cadence when screen is off or OrcaXR is backgrounded (<= 2 req/min). */
    const val BACKGROUND_POLL_MS = 30_000L

    /** Automatic shutdown grace period after terminal print state (`complete`, `cancelled`, `error`). */
    const val TERMINAL_SHUTDOWN_GRACE_MS = 5 * 60 * 1000L

    /** Maximum continuous background monitor ceiling (12 hours). */
    const val MAX_MONITOR_DURATION_MS = 12 * 60 * 60 * 1000L

    /** Consecutive query failures before releasing background monitoring. */
    const val MAX_CONSECUTIVE_ERRORS = 6

    val httpClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(5, TimeUnit.SECONDS)
            .readTimeout(8, TimeUnit.SECONDS)
            .addNetworkInterceptor(LanTransportPolicy.cleartextGuard)
            .connectionPool(LanTransportPolicy.idleConnections())
            .build()
    }

    private val _latestTelemetry = MutableStateFlow<ActivePrintTelemetry?>(null)
    val latestTelemetry: StateFlow<ActivePrintTelemetry?> = _latestTelemetry.asStateFlow()

    /** Adaptive cadence: `<= 5 s` in interactive foreground, `>= 30 s` when screen off or backgrounded. */
    fun resolvePollIntervalMs(isInteractive: Boolean, uiForeground: Boolean): Long =
        if (isInteractive && uiForeground) FOREGROUND_POLL_MS else BACKGROUND_POLL_MS

    /** Normalizes a stored printer host + port into a Moonraker HTTP(S) base URL. */
    fun baseUrl(host: String, port: Int): String {
        val trimmed = host.trim().trimEnd('/')
        return when {
            trimmed.startsWith("http://", ignoreCase = true) ||
                trimmed.startsWith("https://", ignoreCase = true) -> trimmed
            trimmed.contains(":") && !trimmed.startsWith("[") -> "http://[$trimmed]:$port"
            else -> "http://$trimmed:$port"
        }
    }

    /** Queries Moonraker job status via the LAN-guarded [httpClient]. Returns `null` on failure. */
    fun queryStatus(
        host: String,
        port: Int,
        apiKey: String?,
        client: OkHttpClient = httpClient,
    ): ActivePrintTelemetry? {
        if (host.isBlank()) return null
        val url = "${baseUrl(host, port)}$STATUS_QUERY_PATH"
        val builder = Request.Builder().url(url).get()
        if (!apiKey.isNullOrBlank()) {
            builder.header("X-Api-Key", apiKey.trim())
        }
        return client.newCall(builder.build()).execute().use { response ->
            if (!response.isSuccessful) return null
            val body = response.body?.string() ?: return null
            parseStatusJson(body)?.also { _latestTelemetry.value = it }
        }
    }

    /**
     * Parses a Moonraker `/printer/objects/query` JSON reply into [ActivePrintTelemetry].
     * Absent or malformed sub-objects degrade cleanly to `null` fields without throwing.
     */
    fun parseStatusJson(
        body: String,
        fetchedAtMs: Long = System.currentTimeMillis(),
    ): ActivePrintTelemetry? {
        val root = SimpleJson.parse(body) as? Map<*, *> ?: return null
        val result = root["result"] as? Map<*, *> ?: root
        val status = result["status"] as? Map<*, *> ?: result

        val printStats = status["print_stats"] as? Map<*, *>
        val info = printStats?.get("info") as? Map<*, *>
        val virtualSd = status["virtual_sdcard"] as? Map<*, *>
        val displayStatus = status["display_status"] as? Map<*, *>
        val extruder = status["extruder"] as? Map<*, *>
        val heaterBed = status["heater_bed"] as? Map<*, *>

        if (printStats == null && virtualSd == null && displayStatus == null && extruder == null && heaterBed == null) {
            return null
        }

        val state = (printStats?.get("state") as? String)?.trim()?.lowercase(Locale.ROOT)?.ifEmpty { null }
            ?: "standby"
        val filename = (printStats?.get("filename") as? String)?.trim().orEmpty()
        val message = (printStats?.get("message") as? String)?.trim()?.ifEmpty { null }
            ?: (displayStatus?.get("message") as? String)?.trim()?.ifEmpty { null }

        val displayProg = asDouble(displayStatus?.get("progress"))?.takeIf { it in 0.0..1.0 }
        val sdProg = asDouble(virtualSd?.get("progress"))?.takeIf { it in 0.0..1.0 }
        val progressFraction = displayProg ?: sdProg ?: if (state == "complete") 1.0 else 0.0
        val progressPercent = (progressFraction * 100.0).roundToInt().coerceIn(0, 100)

        val currentLayer = asInt(info?.get("current_layer"))?.takeIf { it >= 0 }
        val totalLayers = asInt(info?.get("total_layer"))?.takeIf { it > 0 }

        val nozzleC = asDouble(extruder?.get("temperature"))
        val nozzleTargetC = asDouble(extruder?.get("target"))
        val bedC = asDouble(heaterBed?.get("temperature"))
        val bedTargetC = asDouble(heaterBed?.get("target"))

        val printDurationS = asDouble(printStats?.get("print_duration"))?.takeIf { it >= 0.0 }
        val estimatedRemainingS = if (
            state == "printing" &&
            printDurationS != null &&
            printDurationS > 0.0 &&
            progressFraction > 0.01 &&
            progressFraction < 1.0
        ) {
            ((printDurationS / progressFraction) - printDurationS).toLong().coerceAtLeast(0L)
        } else {
            null
        }

        return ActivePrintTelemetry(
            state = state,
            filename = filename,
            progressPercent = progressPercent,
            currentLayer = currentLayer,
            totalLayers = totalLayers,
            nozzleC = nozzleC,
            nozzleTargetC = nozzleTargetC,
            bedC = bedC,
            bedTargetC = bedTargetC,
            printDurationS = printDurationS,
            estimatedRemainingS = estimatedRemainingS,
            message = message,
            fetchedAtMs = fetchedAtMs,
        )
    }

    private fun asDouble(value: Any?): Double? = when (value) {
        is Number -> value.toDouble().takeIf { it.isFinite() }
        is String -> value.toDoubleOrNull()?.takeIf { it.isFinite() }
        else -> null
    }

    private fun asInt(value: Any?): Int? = when (value) {
        is Number -> value.toInt()
        is String -> value.toIntOrNull()
        else -> null
    }
}
