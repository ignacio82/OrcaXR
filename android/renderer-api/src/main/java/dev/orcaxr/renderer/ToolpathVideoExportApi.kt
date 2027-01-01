package dev.orcaxr.renderer

import java.nio.ByteBuffer

/**
 * Inputs for offscreen 30 fps growth-video export from pre-chunked `OXTW` v1
 * `kind = 2` (`ribbon_chunk`) packets.
 */
data class VideoExportInput(
    val displayName: String,
    val chunks: List<ByteBuffer>,
    val bedCenterXMm: Float = 135f,
    val bedCenterYMm: Float = 135f,
    val preferredWidth: Int = 1072,
    val preferredHeight: Int = 1344,
    val fallbackWidth: Int = 720,
    val fallbackHeight: Int = 896,
    val fps: Int = 30,
    val growthSeconds: Float = 8f,
    val holdSeconds: Float = 2f,
    val yawRadPerSec: Float = 0.16f,
)

/** Outcome of an offscreen growth-video export run. */
sealed interface VideoExportResult {
    data class Saved(
        val uriString: String,
        val width: Int,
        val height: Int,
        val frameCount: Int,
        val bytes: Long,
    ) : VideoExportResult

    data object Cancelled : VideoExportResult

    data class Failed(val reason: String) : VideoExportResult
}

/**
 * Renderer-agnostic contract for offscreen growth-video export implemented in
 * `:renderer-filament` (Android 12+ EGL14 shared-context Filament + MediaCodec).
 */
interface ToolpathVideoExportApi {
    fun export(
        input: VideoExportInput,
        onProgress: (Float) -> Unit,
        isCancelled: () -> Boolean,
        onStage: (String) -> Unit = {},
    ): VideoExportResult
}
