package dev.orcaxr.core

import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Pure streaming offline ribbon exporter client backed by `orcaxr-gcode`'s
 * `TwinExporter` (`TWIN_OWNERS`, max 1 concurrent export handle).
 *
 * Streams raw G-code bytes into native memory and yields `OXTW` v1 `kind = 2`
 * (`ribbon_chunk`) packets suitable for offscreen growth-video rendering.
 */
class TwinExporterClient(
    paletteJson: String = "{}",
    maxSegments: Int = DEFAULT_MAX_SEGMENTS,
) : AutoCloseable {
    private var handle: Long = NativeGcode.twinExportOpen(paletteJson, maxSegments)
    private var closed = false

    fun push(chunk: ByteArray, length: Int = chunk.size) {
        check(!closed) { "closed" }
        NativeGcode.twinExportPush(handle, chunk, length)
    }

    /** Finalizes streaming and returns the total number of `OXTW` ribbon chunks. */
    fun finish(): Int {
        check(!closed) { "closed" }
        return NativeGcode.twinExportFinish(handle)
    }

    /**
     * Stages and copies `chunkIndex` into a little-endian direct [ByteBuffer],
     * or returns `null` at EOF (`chunkIndex >= chunkCount`).
     */
    fun takeChunk(chunkIndex: Int): ByteBuffer? {
        check(!closed) { "closed" }
        val byteLen = NativeGcode.twinExportPrepareChunk(handle, chunkIndex)
        if (byteLen <= 0) return null
        val buf = ByteBuffer.allocateDirect(byteLen).order(ByteOrder.LITTLE_ENDIAN)
        val copied = NativeGcode.twinCopyPacket(handle, buf)
        buf.limit(copied)
        buf.position(0)
        return buf
    }

    override fun close() {
        if (!closed) {
            closed = true
            NativeGcode.twinExportClose(handle)
            handle = 0L
        }
    }

    companion object {
        const val DEFAULT_MAX_SEGMENTS: Int = 120_000
    }
}
