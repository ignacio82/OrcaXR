package dev.orcaxr.nativeapp.send

import android.graphics.Color
import androidx.core.graphics.ColorUtils
import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.nativeapp.device.PrintFinishTime
import dev.orcaxr.nativeapp.widget.SimpleJson
import java.time.ZoneId
import java.util.Locale
import kotlin.math.roundToInt

/** Per-head live status carried alongside [PrinterMonitorTelemetry]. */
data class MonitorHeadTelemetry(
    val headIndex: Int,
    val actualC: Double?,
    val targetC: Double?,
    val colorHex: String?,
    val hasFilament: Boolean?,
    val active: Boolean,
)

/** One colored segment in an Android 16+ `Notification.ProgressStyle` bar. */
data class ProgressColorSegment(
    val length: Int,
    val colorArgb: Int,
)

/**
 * Unified active print telemetry shared by [PrintMonitorService],
 * [PrintMonitorWatchdogJobService], [PrintFinishTime], and the 4-head
 * home/cover-screen widget (`PrinterCameraWidgetFetcher`).
 */
data class PrinterMonitorTelemetry(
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
    val activePhysicalHead: Int? = null,
    val heads: List<MonitorHeadTelemetry> = emptyList(),
    val progressSegments: List<Int> = emptyList(),
    val activeToolMap: Map<Int, Int> = emptyMap(),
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
        return parts.takeIf { it.isNotEmpty() }?.joinToString(" | ")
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
        const val COLOR_HEATING = 0xFFF59E0B.toInt()
        const val COLOR_DEFAULT_PRINTING = 0xFF009688.toInt()
        const val COLOR_DARK_BLEND_TARGET = 0xFF808080.toInt()
        const val MAX_PROGRESS_STYLE_SEGMENTS = 8

        private fun text(units: List<Int>): String = String(CharArray(units.size) { units[it].toChar() })

        /** Projects a shared-core [ProjectIntents.PrintJobSnapshot] into [PrinterMonitorTelemetry]. */
        fun fromSnapshot(
            snapshot: ProjectIntents.PrintJobSnapshot,
            planEtaS: Long? = null,
            planProgressSegments: List<Int> = emptyList(),
            nowMs: Long = System.currentTimeMillis(),
        ): PrinterMonitorTelemetry {
            val stateStr = when (snapshot.state) {
                ProjectIntents.PrintJobState.Printing -> "printing"
                ProjectIntents.PrintJobState.Paused -> "paused"
                ProjectIntents.PrintJobState.Complete -> "complete"
                ProjectIntents.PrintJobState.Cancelled -> "cancelled"
                ProjectIntents.PrintJobState.Error -> "error"
                ProjectIntents.PrintJobState.Standby -> "standby"
                ProjectIntents.PrintJobState.Unknown -> "unknown"
            }
            val filename = (snapshot.filename as? ProjectIntents.OptionalText.Value)?.let { text(it.value) }.orEmpty()
            val progressRaw = (snapshot.progress as? ProjectIntents.OptionalFinite.Value)?.value ?: 0.0
            val progressPct = (progressRaw.coerceIn(0.0, 1.0) * 100.0).roundToInt().coerceIn(0, 100)
            val currentLayer = (snapshot.currentLayer as? ProjectIntents.OptionalFinite.Value)?.value?.roundToInt()
            val totalLayers = (snapshot.totalLayers as? ProjectIntents.OptionalFinite.Value)?.value?.roundToInt()
            val extruder = (snapshot.extruder as? ProjectIntents.OptionalPrintJobTemperature.Value)?.value
            val bed = (snapshot.bed as? ProjectIntents.OptionalPrintJobTemperature.Value)?.value
            val printDurationS = (snapshot.printDurationS as? ProjectIntents.OptionalFinite.Value)?.value
            val snapRemaining = (snapshot.estimatedRemainingS as? ProjectIntents.OptionalFinite.Value)?.value?.toLong()
            val remainingS = planEtaS?.takeIf { it > 0L } ?: snapRemaining?.takeIf { it > 0L }
            val message = (snapshot.message as? ProjectIntents.OptionalText.Value)?.let { text(it.value) }?.takeIf { it.isNotBlank() }
            val activeHead = (snapshot.activePhysicalHead as? ProjectIntents.OptionalCounter.Value)?.value?.toInt()
            val rawHeads = (snapshot.heads as? ProjectIntents.OptionalToolHeadStatusList.Value)?.value.orEmpty()
            val heads = rawHeads.map { h ->
                MonitorHeadTelemetry(
                    headIndex = h.headIndex.toInt(),
                    actualC = (h.actualC as? ProjectIntents.OptionalFinite.Value)?.value,
                    targetC = (h.targetC as? ProjectIntents.OptionalFinite.Value)?.value,
                    colorHex = (h.colorRgba as? ProjectIntents.OptionalText.Value)?.let { text(it.value) },
                    hasFilament = (h.hasFilament as? ProjectIntents.OptionalFlag.Value)?.value,
                    active = activeHead == h.headIndex.toInt(),
                )
            }
            val mapEntries = (snapshot.activeToolMap as? ProjectIntents.OptionalToolHeadMappingList.Value)?.value.orEmpty()
            val toolMap = mapEntries.associate { it.logicalSlot.toInt() to it.physicalHead.toInt() }
            return PrinterMonitorTelemetry(
                state = stateStr,
                filename = filename,
                progressPercent = progressPct,
                currentLayer = currentLayer,
                totalLayers = totalLayers,
                nozzleC = extruder?.actualC,
                nozzleTargetC = extruder?.targetC,
                bedC = bed?.actualC,
                bedTargetC = bed?.targetC,
                printDurationS = printDurationS,
                estimatedRemainingS = remainingS,
                message = message,
                fetchedAtMs = nowMs,
                activePhysicalHead = activeHead,
                heads = heads,
                progressSegments = planProgressSegments,
                activeToolMap = toolMap,
            )
        }

        /**
         * Projects up to 20 logical tool buckets (`-1` = neutral, skipped) through
         * [activeToolMap] onto physical head colors, merges adjacent identical colors,
         * and greedily merges the shortest remaining segment into its shorter neighbor
         * (ties merge left, keeping the longer neighbor's color) until `<= 8` segments
         * remain. Dark colors (`luminance < 0.05`) are brightened 60% toward `#808080`.
         */
        fun buildProgressSegments(
            buckets: List<Int>,
            heads: List<MonitorHeadTelemetry>,
            activeToolMap: Map<Int, Int>,
            activePhysicalHead: Int?,
            fallbackColor: Int = COLOR_DEFAULT_PRINTING,
        ): List<ProgressColorSegment> {
            val colorByHead = HashMap<Int, Int>()
            for (h in heads) {
                parseBrightenedColor(h.colorHex)?.let { colorByHead[h.headIndex] = it }
            }
            val defaultColor = activePhysicalHead?.let { colorByHead[it] } ?: fallbackColor
            val merged = ArrayList<ProgressColorSegment>()
            for (logical in buckets) {
                if (logical < 0) continue
                val phys = activeToolMap[logical] ?: logical
                val color = colorByHead[phys] ?: defaultColor
                val last = merged.lastOrNull()
                if (last != null && last.colorArgb == color) {
                    merged[merged.lastIndex] = last.copy(length = last.length + 5)
                } else {
                    merged.add(ProgressColorSegment(length = 5, colorArgb = color))
                }
            }
            if (merged.isEmpty()) {
                return listOf(ProgressColorSegment(length = 100, colorArgb = defaultColor))
            }
            while (merged.size > MAX_PROGRESS_STYLE_SEGMENTS) {
                var shortestIdx = 0
                for (i in 1 until merged.size) {
                    if (merged[i].length < merged[shortestIdx].length) shortestIdx = i
                }
                val seg = merged.removeAt(shortestIdx)
                val targetIdx = when {
                    shortestIdx == 0 -> 0
                    shortestIdx >= merged.size -> merged.lastIndex
                    else -> {
                        val leftLen = merged[shortestIdx - 1].length
                        val rightLen = merged[shortestIdx].length
                        if (leftLen <= rightLen) shortestIdx - 1 else shortestIdx
                    }
                }
                val neighbor = merged[targetIdx]
                merged[targetIdx] = neighbor.copy(length = neighbor.length + seg.length)
            }
            return merged
        }

        /** Parses `#RRGGBB` / `#RRGGBBAA` and brightens near-black colors (`luminance < 0.05`) 60% toward `#808080`. */
        fun parseBrightenedColor(hex: String?): Int? {
            if (hex.isNullOrBlank()) return null
            val clean = hex.trim().removePrefix("#")
            if (clean.length < 6) return null
            val rgb = clean.substring(0, 6).toIntOrNull(16) ?: return null
            val opaque = 0xFF000000.toInt() or rgb
            val luminance = runCatching { ColorUtils.calculateLuminance(opaque) }.getOrElse {
                // Pure JVM fallback when android.graphics.Color is unmocked in unit tests.
                val r = ((opaque shr 16) and 0xFF) / 255.0
                val g = ((opaque shr 8) and 0xFF) / 255.0
                val b = (opaque and 0xFF) / 255.0
                0.2126 * r + 0.7152 * g + 0.0722 * b
            }
            return if (luminance < 0.05) {
                runCatching { ColorUtils.blendARGB(opaque, COLOR_DARK_BLEND_TARGET, 0.6f) }.getOrElse {
                    blendRgb(opaque, COLOR_DARK_BLEND_TARGET, 0.6f)
                }
            } else {
                opaque
            }
        }

        private fun blendRgb(c1: Int, c2: Int, ratio: Float): Int {
            val inv = 1f - ratio
            val r = (((c1 shr 16) and 0xFF) * inv + ((c2 shr 16) and 0xFF) * ratio).roundToInt().coerceIn(0, 255)
            val g = (((c1 shr 8) and 0xFF) * inv + ((c2 shr 8) and 0xFF) * ratio).roundToInt().coerceIn(0, 255)
            val b = ((c1 and 0xFF) * inv + (c2 and 0xFF) * ratio).roundToInt().coerceIn(0, 255)
            return (0xFF shl 24) or (r shl 16) or (g shl 8) or b
        }

        /**
         * Lightweight JSON status parser for cold-start watchdog & unit tests when
         * JNI `JobStatus` is not instantiated.
         */
        fun parseStatusJson(
            body: String,
            fetchedAtMs: Long = System.currentTimeMillis(),
        ): PrinterMonitorTelemetry? {
            val root = SimpleJson.parse(body) as? Map<*, *> ?: return null
            val result = root["result"] as? Map<*, *> ?: root
            val status = result["status"] as? Map<*, *> ?: return null
            val printStats = status["print_stats"] as? Map<*, *> ?: return null
            val state = (printStats["state"] as? String)?.trim()?.lowercase(Locale.ROOT)?.takeIf { it.isNotEmpty() }
                ?: return null
            val filename = (printStats["filename"] as? String).orEmpty()
            val message = (printStats["message"] as? String)?.takeIf { it.isNotBlank() }
            val printDurationS = (printStats["print_duration"] as? Number)?.toDouble()
            val info = printStats["info"] as? Map<*, *>
            val currentLayer = (info?.get("current_layer") as? Number)?.toInt()
            val totalLayers = (info?.get("total_layer") as? Number)?.toInt()
            val vsd = status["virtual_sdcard"] as? Map<*, *>
            val display = status["display_status"] as? Map<*, *>
            val rawProgress = (vsd?.get("progress") as? Number)?.toDouble()
                ?: (display?.get("progress") as? Number)?.toDouble()
                ?: 0.0
            val progressPct = (rawProgress.coerceIn(0.0, 1.0) * 100.0).roundToInt().coerceIn(0, 100)
            val extruder = status["extruder"] as? Map<*, *>
            val bed = status["heater_bed"] as? Map<*, *>
            val nozzleC = (extruder?.get("temperature") as? Number)?.toDouble()
            val nozzleTargetC = (extruder?.get("target") as? Number)?.toDouble()
            val bedC = (bed?.get("temperature") as? Number)?.toDouble()
            val bedTargetC = (bed?.get("target") as? Number)?.toDouble()
            val remaining = if (state == "printing" && printDurationS != null && rawProgress > 0.005 && rawProgress < 1.0) {
                ((printDurationS * (1.0 - rawProgress)) / rawProgress).toLong().takeIf { it > 0L }
            } else {
                null
            }
            return PrinterMonitorTelemetry(
                state = state,
                filename = filename,
                progressPercent = progressPct,
                currentLayer = currentLayer,
                totalLayers = totalLayers,
                nozzleC = nozzleC,
                nozzleTargetC = nozzleTargetC,
                bedC = bedC,
                bedTargetC = bedTargetC,
                printDurationS = printDurationS,
                estimatedRemainingS = remaining,
                message = message,
                fetchedAtMs = fetchedAtMs,
            )
        }
    }
}
