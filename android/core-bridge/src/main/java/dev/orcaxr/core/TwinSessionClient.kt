package dev.orcaxr.core

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicBoolean

/**
 * JVM/Android client for the shared Rust `TwinSession` (`orcaxr-gcode::twin`)
 * managed inside `NativeGcode`'s unified `TWIN_OWNERS` pool.
 *
 * Clones the `Arc<LivePrintPlan>` from [plan] without closing [plan].
 */
class TwinSessionClient(
    plan: LivePrintPlanClient,
    paletteJson: String = "{}",
) : AutoCloseable {
    val handle: Long = NativeGcode.twinSessionOpen(plan.handle, paletteJson)
    private val closed = AtomicBoolean(false)

    fun setPalette(paletteJson: String) {
        check(!closed.get()) { "closed" }
        NativeGcode.twinSessionSetPalette(handle, paletteJson)
    }

    fun advanceJson(cursorJson: String): String {
        check(!closed.get()) { "closed" }
        return NativeGcode.twinSessionAdvance(handle, cursorJson)
    }

    fun pushWindow(startByte: Long, bytes: ByteArray, length: Int = bytes.size) {
        check(!closed.get()) { "closed" }
        NativeGcode.twinSessionPushWindow(handle, startByte.coerceAtLeast(0L), bytes, length)
    }

    fun layerCutoffJson(targetLayer: Int): String {
        check(!closed.get()) { "closed" }
        return NativeGcode.twinSessionLayerCutoff(handle, targetLayer.coerceAtLeast(1))
    }

    fun copyGhostPacket(maxVerts: Int = 0): ByteBuffer {
        check(!closed.get()) { "closed" }
        val len = NativeGcode.twinPrepareGhost(handle, maxVerts.coerceAtLeast(0))
        return copyStaged(len)
    }

    fun copyExcludePrismsPacket(): ByteBuffer {
        check(!closed.get()) { "closed" }
        val len = NativeGcode.twinPrepareExcludePrisms(handle)
        return copyStaged(len)
    }

    fun copyRibbonChunkPacket(chunkId: Int): ByteBuffer {
        check(!closed.get()) { "closed" }
        val len = NativeGcode.twinPrepareRibbonChunk(handle, chunkId)
        return copyStaged(len)
    }

    /** Double-sided ray-prism intersection in printer-mm space; returns `0..=127` or `-1`. */
    fun pickPrism(rayOriginMm: FloatArray, rayDir: FloatArray): Int {
        check(!closed.get()) { "closed" }
        require(rayOriginMm.size == 3 && rayDir.size == 3) { "ray arrays must have length 3" }
        return NativeGcode.twinPickPrism(handle, rayOriginMm, rayDir)
    }

    private fun copyStaged(length: Int): ByteBuffer {
        val buf = ByteBuffer.allocateDirect(length.coerceAtLeast(1)).order(ByteOrder.LITTLE_ENDIAN)
        val copied = NativeGcode.twinCopyPacket(handle, buf)
        buf.limit(copied)
        buf.position(0)
        return buf
    }

    override fun close() {
        if (closed.compareAndSet(false, true)) {
            NativeGcode.twinSessionClose(handle)
        }
    }
}
