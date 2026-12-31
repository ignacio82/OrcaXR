package dev.orcaxr.core

import java.util.concurrent.atomic.AtomicBoolean

/**
 * JVM/Android client for the shared Rust `LivePrintPlan` (`orcaxr-gcode::plan`)
 * managed inside `NativeGcode`'s unified `TWIN_OWNERS` pool.
 */
class LivePrintPlanClient(fileSize: Long = 0L) : AutoCloseable {
    val handle: Long = NativeGcode.twinPlanOpen(fileSize.coerceAtLeast(0L))
    private val closed = AtomicBoolean(false)

    fun push(bytes: ByteArray, length: Int = bytes.size) {
        check(!closed.get()) { "closed" }
        if (length > 0) NativeGcode.twinPlanPush(handle, bytes, length)
    }

    /** Finalizes the plan (releasing `SliceTally`'s 384 KiB trailer buffer) and returns the summary JSON. */
    fun finishJson(): String {
        check(!closed.get()) { "closed" }
        return NativeGcode.twinPlanFinish(handle)
    }

    /** Evaluates live remaining ETA (`M73` -> filament -> progress -> none) and next-8 upcoming tool changes. */
    fun queryLiveJson(
        filePosition: Long,
        printDurationS: Double,
        progress: Double,
        speedFactor: Double,
        activeToolMapJson: String = "[]",
    ): String {
        check(!closed.get()) { "closed" }
        return NativeGcode.twinPlanQueryLive(
            handle,
            filePosition.coerceAtLeast(0L),
            printDurationS,
            progress,
            speedFactor,
            activeToolMapJson,
        )
    }

    /** Approximate 1-based layer number for [filamentUsedMm], or `-1` when unknown. */
    fun layerAtFilamentMm(filamentUsedMm: Double): Int {
        check(!closed.get()) { "closed" }
        return NativeGcode.twinPlanLayerAtFilament(handle, filamentUsedMm)
    }

    override fun close() {
        if (closed.compareAndSet(false, true)) {
            NativeGcode.twinPlanClose(handle)
        }
    }
}
