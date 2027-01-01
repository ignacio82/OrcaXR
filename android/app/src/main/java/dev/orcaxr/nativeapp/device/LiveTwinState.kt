package dev.orcaxr.nativeapp.device

import android.content.Context
import android.os.SystemClock
import dev.orcaxr.renderer.LiveTwinCameraMode
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * Host UI-thread motion interpolator (`<= 40` samples, zero JNI round trips, zero per-frame allocations).
 *
 * Tracks monotonic printer `eventtime` (seconds) against `elapsedRealtimeNanos / 1e9`, slewing
 * downward only after `>= 20` consecutive samples (`~5 s`) exceed `2.0 s` lag so transient Wi-Fi
 * jitter never rewinds the nozzle.
 */
class MotionTimeline(
    private val maxSamples: Int = 40,
    private val playoutBufferS: Double = 0.4,
) {
    class Sample(
        val eventtime: Double,
        val state: String,
        val liveLayer: Int,
        val activePhysicalHead: Int,
        // Flat packed [x0, y0, z0, d0, x1, y1, z1, d1, ...]
        val arcPoints: DoubleArray,
    )

    private val ring = ArrayDeque<Sample>(maxSamples)
    private var clockOffsetInitialized = false
    private var clockOffsetS = 0.0
    private var highLagStreak = 0
    private var lastSampleEventtime = Double.NEGATIVE_INFINITY
    private var lastSampleLocalS = 0.0
    private var prevTPlayS = Double.NEGATIVE_INFINITY
    private var lastState = "printing"
    private var lastXyz = floatArrayOf(0f, 0f, 0f)

    fun reset() {
        ring.clear()
        clockOffsetInitialized = false
        clockOffsetS = 0.0
        highLagStreak = 0
        lastSampleEventtime = Double.NEGATIVE_INFINITY
        lastSampleLocalS = 0.0
        prevTPlayS = Double.NEGATIVE_INFINITY
        lastState = "printing"
    }

    fun push(
        eventtime: Double,
        state: String,
        liveLayer: Int,
        activePhysicalHead: Int,
        arcPoints: DoubleArray,
        localNowS: Double = SystemClock.elapsedRealtimeNanos() / 1e9,
    ) {
        if (!eventtime.isFinite()) return
        // Printer reboot detection: eventtime went backwards.
        if (eventtime + 0.01 < lastSampleEventtime) {
            reset()
        }
        val observedOffset = eventtime - localNowS
        if (!clockOffsetInitialized) {
            clockOffsetS = observedOffset
            clockOffsetInitialized = true
            highLagStreak = 0
        } else if (observedOffset > clockOffsetS) {
            clockOffsetS = observedOffset
            highLagStreak = 0
        } else {
            val lagS = clockOffsetS - observedOffset
            if (lagS > 2.0) {
                highLagStreak++
                if (highLagStreak >= 20) {
                    val dt = max(localNowS - lastSampleLocalS, 0.0).coerceAtMost(1.0)
                    val maxDrop = 0.05 * dt
                    clockOffsetS = max(observedOffset, clockOffsetS - maxDrop)
                }
            } else {
                highLagStreak = 0
            }
        }
        lastSampleEventtime = eventtime
        lastSampleLocalS = localNowS
        lastState = state

        if (ring.size >= maxSamples) ring.removeFirst()
        ring.addLast(Sample(eventtime, state, liveLayer, activePhysicalHead, arcPoints))
        if (arcPoints.size >= 4) {
            val base = arcPoints.size - 4
            lastXyz[0] = arcPoints[base].toFloat()
            lastXyz[1] = arcPoints[base + 1].toFloat()
            lastXyz[2] = arcPoints[base + 2].toFloat()
        }
    }

    /**
     * Evaluates the interpolated nozzle position into [outXyz] (`FloatArray(3)`) with zero allocations.
     * Clamps immediately when `paused`, `error`, or `complete`.
     */
    fun sample(outXyz: FloatArray, localNowS: Double = SystemClock.elapsedRealtimeNanos() / 1e9): Boolean {
        if (ring.isEmpty()) return false
        val latest = ring.last()
        if (latest.state == "paused" || latest.state == "error" || latest.state == "complete") {
            outXyz[0] = lastXyz[0]; outXyz[1] = lastXyz[1]; outXyz[2] = lastXyz[2]
            return true
        }
        val rawPlay = localNowS + clockOffsetS - playoutBufferS
        val tPlay = if (prevTPlayS.isFinite()) max(prevTPlayS, rawPlay) else rawPlay
        prevTPlayS = tPlay

        // Find sample bracket containing tPlay.
        var prev: Sample? = null
        var next: Sample? = null
        for (s in ring) {
            if (s.eventtime <= tPlay) {
                prev = s
            } else {
                next = s
                break
            }
        }

        val target = next ?: prev ?: latest
        if (prev == null || next == null || next.eventtime <= prev.eventtime) {
            writeEndOfSample(target, outXyz)
            return true
        }

        val frac = ((tPlay - prev.eventtime) / (next.eventtime - prev.eventtime)).coerceIn(0.0, 1.0)
        interpolateArc(next.arcPoints, frac, outXyz)
        return true
    }

    private fun writeEndOfSample(sample: Sample, outXyz: FloatArray) {
        val pts = sample.arcPoints
        if (pts.size >= 4) {
            val base = pts.size - 4
            outXyz[0] = pts[base].toFloat()
            outXyz[1] = pts[base + 1].toFloat()
            outXyz[2] = pts[base + 2].toFloat()
        } else {
            outXyz[0] = lastXyz[0]; outXyz[1] = lastXyz[1]; outXyz[2] = lastXyz[2]
        }
    }

    private fun interpolateArc(pts: DoubleArray, frac: Double, outXyz: FloatArray) {
        val count = pts.size / 4
        if (count <= 0) {
            outXyz[0] = lastXyz[0]; outXyz[1] = lastXyz[1]; outXyz[2] = lastXyz[2]
            return
        }
        if (count == 1) {
            outXyz[0] = pts[0].toFloat(); outXyz[1] = pts[1].toFloat(); outXyz[2] = pts[2].toFloat()
            return
        }
        val d0 = pts[3]
        val dEnd = pts[(count - 1) * 4 + 3]
        val span = dEnd - d0
        if (abs(span) <= 1e-6) {
            val idx = min((frac * (count - 1)).toInt(), count - 1) * 4
            outXyz[0] = pts[idx].toFloat(); outXyz[1] = pts[idx + 1].toFloat(); outXyz[2] = pts[idx + 2].toFloat()
            return
        }
        val targetD = d0 + frac * span
        for (i in 1 until count) {
            val p1 = i * 4
            val d1 = pts[p1 + 3]
            if (d1 >= targetD || i == count - 1) {
                val p0 = (i - 1) * 4
                val segStartD = pts[p0 + 3]
                val segSpan = d1 - segStartD
                val u = if (segSpan > 1e-6) ((targetD - segStartD) / segSpan).coerceIn(0.0, 1.0) else 1.0
                outXyz[0] = (pts[p0] + u * (pts[p1] - pts[p0])).toFloat()
                outXyz[1] = (pts[p0 + 1] + u * (pts[p1 + 1] - pts[p0 + 1])).toFloat()
                outXyz[2] = (pts[p0 + 2] + u * (pts[p1 + 2] - pts[p0 + 2])).toFloat()
                return
            }
        }
    }
}

/**
 * Bounded local LRU journal (`<= 16` jobs, `~1 KiB/job`) storing per-object
 * exclusion stop layers keyed by `(printerId, filename, fileSize)` in SharedPreferences.
 */
class ExclusionStopLayerJournal(context: Context) {
    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun load(jobKey: String): Map<String, Int> {
        val raw = prefs.getString("job:$jobKey", null) ?: return emptyMap()
        val out = LinkedHashMap<String, Int>()
        for (entry in raw.split('\n')) {
            val sep = entry.indexOf('=')
            if (sep <= 0) continue
            val name = entry.substring(0, sep)
            val layer = entry.substring(sep + 1).toIntOrNull() ?: continue
            if (layer > 0) out[name] = layer
        }
        return out
    }

    fun record(jobKey: String, objectName: String, stopLayer: Int) {
        if (jobKey.isBlank() || objectName.isBlank() || stopLayer <= 0) return
        val map = load(jobKey).toMutableMap()
        map[objectName] = stopLayer
        val serialized = map.entries.joinToString("\n") { "${it.key}=${it.value}" }
        val order = prefs.getString(KEY_ORDER, "")
            .orEmpty()
            .split('\n')
            .filter { it.isNotBlank() && it != jobKey }
            .toMutableList()
        order.add(jobKey)
        val editor = prefs.edit()
        while (order.size > MAX_JOBS) {
            val evicted = order.removeAt(0)
            editor.remove("job:$evicted")
        }
        editor.putString("job:$jobKey", serialized)
        editor.putString(KEY_ORDER, order.joinToString("\n"))
        editor.apply()
    }

    companion object {
        private const val PREFS_NAME = "orcaxr_live_twin_exclusions"
        private const val KEY_ORDER = "lru_order"
        private const val MAX_JOBS = 16
    }
}

data class LiveTwinPieceInfo(
    val id: Int,
    val name: String,
    val excluded: Boolean,
    val stopLayer: Int,
)

/** Observable UI state for the Live 3D Print Twin across 2D, Foldable, and Android XR. */
data class LiveTwinState(
    val active: Boolean = false,
    val loading: Boolean = false,
    val timeMachineActive: Boolean = false,
    val liveLayer: Int = 1,
    val totalLayers: Int = 1,
    val targetLayer: Int = 1,
    val activePhysicalHead: Int? = null,
    val trackerState: String = "printing",
    val preWindowTruncated: Boolean = false,
    val lowerLayersSimplified: Boolean = false,
    val warning: String? = null,
    val cameraMode: LiveTwinCameraMode = LiveTwinCameraMode.FREE,
    val selectedPiece: LiveTwinPieceInfo? = null,
    val pieces: List<LiveTwinPieceInfo> = emptyList(),
    val hasUnknownStopLayerExclusion: Boolean = false,
    val bedCenterXMm: Float = 135f,
    val bedCenterYMm: Float = 135f,
    val layerZMm: FloatArray = FloatArray(0),
) {
    /** Diagnostics / MCP mode string: `"off" | "live" | "timeMachine"`. */
    val diagnosticsMode: String
        get() = when {
            !active -> "off"
            timeMachineActive -> "timeMachine"
            else -> "live"
        }

    val excludedObjectNames: List<String>
        get() = pieces.filter { it.excluded }.map { it.name }
}
