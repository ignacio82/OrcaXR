package dev.orcaxr.core

import java.io.Closeable
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Streaming UTF-8 causal 2.5D heightmap & 3-bucket macro verifier
 * (`orcaxr_gcode::short_tower_verify::ShortTowerVerifier`) over JNI.
 *
 * Always close in a `use {}` / `finally` block so native verifier handles are
 * released even when slicing or streaming is cancelled.
 */
class ShortTowerVerifier(envelopeJson: String) : Closeable {
    private var handle: Long = NativeGcode.shortTowerVerifyOpen(envelopeJson)
    private val closed = AtomicBoolean(false)

    fun pushUtf8(bytes: ByteArray, length: Int = bytes.size) {
        if (closed.get() || handle == 0L) throw IllegalStateException("closed")
        if (length <= 0) return
        NativeGcode.shortTowerVerifyPush(handle, bytes, length)
    }

    fun finishJson(): String {
        if (!closed.compareAndSet(false, true)) throw IllegalStateException("closed")
        val h = handle
        handle = 0L
        return NativeGcode.shortTowerVerifyFinish(h)
    }

    fun cancel() {
        val h = handle
        if (h != 0L && !closed.get()) {
            NativeGcode.shortTowerVerifyCancel(h)
        }
    }

    override fun close() {
        if (closed.compareAndSet(false, true)) {
            val h = handle
            handle = 0L
            if (h != 0L) {
                NativeGcode.shortTowerVerifyClose(h)
            }
        }
    }

    companion object {
        /** Serialize a wire [ProjectIntents.ClearanceEnvelope] into the standalone JSON DTO. */
        fun envelopeJson(env: ProjectIntents.ClearanceEnvelope): String = buildString {
            fun rect(r: ProjectIntents.WipeTowerRect): String =
                "{\"xMin\":${r.xMin},\"yMin\":${r.yMin},\"xMax\":${r.xMax},\"yMax\":${r.yMax}}"
            append("{\"bedRectMm\":").append(rect(env.bedRectMm))
            append(",\"maxSafeZMm\":").append(env.maxSafeZMm)
            append(",\"shroudExtentsMm\":{\"negX\":").append(env.shroudExtentsMm.negX)
                .append(",\"posX\":").append(env.shroudExtentsMm.posX)
                .append(",\"negY\":").append(env.shroudExtentsMm.negY)
                .append(",\"posY\":").append(env.shroudExtentsMm.posY).append('}')
            append(",\"gantryRodClearanceMm\":").append(env.gantryRodClearanceMm)
            append(",\"gantryYBandMm\":{\"negY\":").append(env.gantryYBandMm.negY)
                .append(",\"posY\":").append(env.gantryYBandMm.posY).append('}')
            append(",\"dockMacroSafeZMarginMm\":").append(env.dockMacroSafeZMarginMm)
            append(",\"startPurgeKeepoutsMm\":[").append(env.startPurgeKeepoutsMm.joinToString(",") { rect(it) }).append(']')
            append(",\"bedExcludeRectsMm\":[").append(env.bedExcludeRectsMm.joinToString(",") { rect(it) }).append(']')
            when (val expected = env.expectedTowerRectMm) {
                is ProjectIntents.OptionalWipeTowerRect.Value -> append(",\"expectedTowerRectMm\":").append(rect(expected.value))
                is ProjectIntents.OptionalWipeTowerRect.Absent -> {}
            }
            append('}')
        }
    }
}
