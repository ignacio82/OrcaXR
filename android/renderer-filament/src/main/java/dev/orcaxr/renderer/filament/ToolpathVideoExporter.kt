package dev.orcaxr.renderer.filament

import android.content.ContentValues
import android.content.Context
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.media.MediaFormat
import android.media.MediaMuxer
import android.net.Uri
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLContext
import android.opengl.EGLDisplay
import android.opengl.EGLExt
import android.opengl.EGLSurface
import android.opengl.GLES20
import android.opengl.GLES30
import android.os.Handler
import android.os.HandlerThread
import android.provider.MediaStore
import com.google.android.filament.Box
import com.google.android.filament.Camera
import com.google.android.filament.Engine
import com.google.android.filament.EntityManager
import com.google.android.filament.Filament
import com.google.android.filament.IndexBuffer
import com.google.android.filament.Material
import com.google.android.filament.MaterialInstance
import com.google.android.filament.RenderTarget
import com.google.android.filament.RenderableManager
import com.google.android.filament.Renderer
import com.google.android.filament.Scene
import com.google.android.filament.SwapChain
import com.google.android.filament.Texture
import com.google.android.filament.VertexBuffer
import com.google.android.filament.View
import com.google.android.filament.Viewport
import dev.orcaxr.renderer.LiveTwinLayout
import dev.orcaxr.renderer.ToolpathVideoExportApi
import dev.orcaxr.renderer.VideoExportInput
import dev.orcaxr.renderer.VideoExportResult
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Pure math and encoder-capability selection helpers for [ToolpathVideoExporter].
 */
object ToolpathVideoExportMath {
    const val PREFERRED_WIDTH = 1072
    const val PREFERRED_HEIGHT = 1344
    const val FALLBACK_WIDTH = 720
    const val FALLBACK_HEIGHT = 896
    const val EGL_RECORDABLE_ANDROID = 0x3142

    /** Selects the highest validated 16-pixel-aligned portrait size (`1072x1344` -> `720x896`). */
    fun selectPortraitSize(
        preferredWidth: Int = PREFERRED_WIDTH,
        preferredHeight: Int = PREFERRED_HEIGHT,
        fallbackWidth: Int = FALLBACK_WIDTH,
        fallbackHeight: Int = FALLBACK_HEIGHT,
        isSupported: (Int, Int) -> Boolean,
    ): Pair<Int, Int>? {
        val candidates = listOf(
            align16(preferredWidth) to align16(preferredHeight),
            align16(fallbackWidth) to align16(fallbackHeight),
        ).distinct()
        return candidates.firstOrNull { (w, h) -> w >= 64 && h >= 64 && isSupported(w, h) }
    }

    fun align16(value: Int): Int = ((value + 15) / 16) * 16

    /** Returns `[0f, 1f]` growth progress across `growthSeconds` followed by `holdSeconds` at `1f`. */
    fun growthFraction(frameIndex: Int, fps: Int, growthSeconds: Float): Float {
        val growthFrames = max(1, (fps * growthSeconds).roundToInt())
        return (frameIndex.toFloat() / growthFrames.toFloat()).coerceIn(0f, 1f)
    }

    /** Total frame count for `growthSeconds + holdSeconds` at `fps`. */
    fun totalFrames(fps: Int, growthSeconds: Float, holdSeconds: Float): Int =
        max(1, ((growthSeconds + holdSeconds) * fps).roundToInt())

    /**
     * Given per-chunk total segment counts and a `[0, 1]` cumulative fraction,
     * returns the visible triangle-index count (`segment * 18`) for each chunk.
     */
    fun visibleIndicesPerChunk(chunkSegments: IntArray, fraction: Float): IntArray {
        val total = chunkSegments.sum()
        val target = (total * fraction.coerceIn(0f, 1f)).roundToInt().coerceIn(0, total)
        var remaining = target
        return IntArray(chunkSegments.size) { i ->
            val segs = min(chunkSegments[i], remaining)
            remaining -= segs
            segs * LiveTwinLayout.RIBBON_INDICES_PER_SEGMENT
        }
    }

    /** Computes orbit eye position around `(centerX, centerY, centerZ)` at yaw `angleRad`. */
    fun orbitEye(
        centerX: Double,
        centerY: Double,
        centerZ: Double,
        radius: Double,
        elevationRad: Double,
        yawRad: Double,
    ): DoubleArray {
        val horiz = radius * cos(elevationRad)
        return doubleArrayOf(
            centerX + horiz * sin(yawRad),
            centerY + radius * sin(elevationRad),
            centerZ + horiz * cos(yawRad),
        )
    }

    /** Computes the bounding box of parsed `OXTW` `ribbon_chunk` packets in world meters. */
    fun computeWorldBounds(chunks: List<ByteBuffer>, transform: LiveTwinBedTransform): FloatArray {
        var minX = Float.POSITIVE_INFINITY
        var minY = Float.POSITIVE_INFINITY
        var minZ = Float.POSITIVE_INFINITY
        var maxX = Float.NEGATIVE_INFINITY
        var maxY = Float.NEGATIVE_INFINITY
        var maxZ = Float.NEGATIVE_INFINITY
        val tmp = FloatArray(3)
        for (pkt in chunks) {
            if (pkt.limit() < LiveTwinLayout.HEADER_BYTES) continue
            val dup = pkt.duplicate().order(ByteOrder.LITTLE_ENDIAN)
            if (dup.getShort(LiveTwinLayout.OFF_KIND).toInt() != LiveTwinLayout.KIND_RIBBON_CHUNK) continue
            val vCount = dup.getInt(LiveTwinLayout.OFF_VERTEX_COUNT)
            var off = LiveTwinLayout.HEADER_BYTES
            for (v in 0 until vCount) {
                if (off + LiveTwinLayout.RIBBON_VERTEX_STRIDE > dup.limit()) break
                val x = dup.getFloat(off)
                val y = dup.getFloat(off + 4)
                val z = dup.getFloat(off + 8)
                transform.printerMmToWorldMeters(x, y, z, tmp)
                if (tmp[0] < minX) minX = tmp[0]
                if (tmp[1] < minY) minY = tmp[1]
                if (tmp[2] < minZ) minZ = tmp[2]
                if (tmp[0] > maxX) maxX = tmp[0]
                if (tmp[1] > maxY) maxY = tmp[1]
                if (tmp[2] > maxZ) maxZ = tmp[2]
                off += LiveTwinLayout.RIBBON_VERTEX_STRIDE
            }
        }
        if (!minX.isFinite()) {
            return floatArrayOf(-0.05f, 0f, -0.05f, 0.05f, 0.05f, 0.05f)
        }
        return floatArrayOf(minX, minY, minZ, maxX, maxY, maxZ)
    }
}

/**
 * Android 12+ (`minSdk = 31`) offscreen growth-video exporter built on an
 * isolated `EGL14` shared context (`EGL_RECORDABLE_ANDROID = 1`), transient
 * Filament `Engine` (`sharedContext(blitEglContext)` + `createSwapChain(1, 1)`
 * + imported `GL_RGBA8` color texture + `DEPTH24` `RenderTarget`), GLES3
 * fullscreen-quad blit to `MediaCodec.createInputSurface()`, and atomic
 * `MediaStore.Video.Media` (`Movies/OrcaXR`, `IS_PENDING = 1 -> 0`) output.
 *
 * Filament never binds `MediaCodec`'s surface to `createSwapChain()`, and
 * teardown strictly destroys Filament resources before GL/EGL resources inside
 * `finally`.
 */
class ToolpathVideoExporter(private val context: Context) : ToolpathVideoExportApi {
    private class UploadedChunk(
        val entity: Int,
        val vertexBuffer: VertexBuffer,
        val indexBuffer: IndexBuffer,
        val segmentCount: Int,
    )

    override fun export(
        input: VideoExportInput,
        onProgress: (Float) -> Unit,
        isCancelled: () -> Boolean,
        onStage: (String) -> Unit,
    ): VideoExportResult {
        if (input.chunks.isEmpty()) {
            return VideoExportResult.Failed("No toolpath geometry available to export.")
        }
        val thread = HandlerThread("orcaxr-video-export")
        thread.start()
        val resultRef = AtomicReference<VideoExportResult>(VideoExportResult.Failed("Export did not complete."))
        val latch = CountDownLatch(1)
        try {
            Handler(thread.looper).post {
                try {
                    resultRef.set(runExportOnThread(input, onProgress, isCancelled, onStage))
                } catch (t: Throwable) {
                    resultRef.set(VideoExportResult.Failed(t.message ?: t.javaClass.simpleName))
                } finally {
                    latch.countDown()
                }
            }
            latch.await()
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            return VideoExportResult.Cancelled
        } finally {
            thread.quitSafely()
        }
        return resultRef.get()
    }

    private fun runExportOnThread(
        input: VideoExportInput,
        onProgress: (Float) -> Unit,
        isCancelled: () -> Boolean,
        onStage: (String) -> Unit,
    ): VideoExportResult {
        onStage("select_encoder_size")
        val mime = MediaFormat.MIMETYPE_VIDEO_AVC
        val selected = selectEncoderSize(mime, input)
            ?: return VideoExportResult.Failed("No supported H.264 portrait encoder size available.")
        val (width, height) = selected
        val fps = input.fps.coerceIn(15, 60)
        val totalFrames = ToolpathVideoExportMath.totalFrames(fps, input.growthSeconds, input.holdSeconds)

        var eglDisplay: EGLDisplay = EGL14.EGL_NO_DISPLAY
        var blitEglContext: EGLContext = EGL14.EGL_NO_CONTEXT
        var pbufferSurface: EGLSurface = EGL14.EGL_NO_SURFACE
        var codecEglSurface: EGLSurface = EGL14.EGL_NO_SURFACE
        var glTexId = 0
        var blitProgram = 0

        var engine: Engine? = null
        var swapChain: SwapChain? = null
        var renderer: Renderer? = null
        var scene: Scene? = null
        var view: View? = null
        var camera: Camera? = null
        var cameraEntity = 0
        var colorTexture: Texture? = null
        var depthTexture: Texture? = null
        var renderTarget: RenderTarget? = null
        var opaqueMaterial: Material? = null
        var ribbonMaterialInstance: MaterialInstance? = null
        val uploadedChunks = ArrayList<UploadedChunk>()

        var codec: MediaCodec? = null
        var inputSurface: android.view.Surface? = null
        var muxer: MediaMuxer? = null
        var muxerStarted = false
        var trackIndex = -1
        var outputUri: Uri? = null
        var pfd: android.os.ParcelFileDescriptor? = null
        var completed = false

        try {
            if (isCancelled()) return VideoExportResult.Cancelled

            // 1. Isolated EGL14 context with EGL_RECORDABLE_ANDROID = 1.
            onStage("init_egl")
            eglDisplay = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
            check(eglDisplay != EGL14.EGL_NO_DISPLAY) { "eglGetDisplay failed" }
            val version = IntArray(2)
            check(EGL14.eglInitialize(eglDisplay, version, 0, version, 1)) { "eglInitialize failed" }

            val configAttribs = intArrayOf(
                EGL14.EGL_RED_SIZE, 8,
                EGL14.EGL_GREEN_SIZE, 8,
                EGL14.EGL_BLUE_SIZE, 8,
                EGL14.EGL_ALPHA_SIZE, 8,
                EGL14.EGL_RENDERABLE_TYPE, 0x0040, // EGL_OPENGL_ES3_BIT_KHR
                ToolpathVideoExportMath.EGL_RECORDABLE_ANDROID, 1,
                EGL14.EGL_NONE,
            )
            val configs = arrayOfNulls<EGLConfig>(1)
            val numConfigs = IntArray(1)
            check(EGL14.eglChooseConfig(eglDisplay, configAttribs, 0, configs, 0, 1, numConfigs, 0) && numConfigs[0] > 0) {
                "eglChooseConfig failed"
            }
            val eglConfig = checkNotNull(configs[0])
            val ctxAttribs = intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 3, EGL14.EGL_NONE)
            blitEglContext = EGL14.eglCreateContext(eglDisplay, eglConfig, EGL14.EGL_NO_CONTEXT, ctxAttribs, 0)
            check(blitEglContext != EGL14.EGL_NO_CONTEXT) { "eglCreateContext failed" }

            val pbufferAttribs = intArrayOf(EGL14.EGL_WIDTH, 1, EGL14.EGL_HEIGHT, 1, EGL14.EGL_NONE)
            pbufferSurface = EGL14.eglCreatePbufferSurface(eglDisplay, eglConfig, pbufferAttribs, 0)
            check(pbufferSurface != EGL14.EGL_NO_SURFACE) { "eglCreatePbufferSurface failed" }
            check(EGL14.eglMakeCurrent(eglDisplay, pbufferSurface, pbufferSurface, blitEglContext)) {
                "eglMakeCurrent(pbuffer) failed"
            }

            // 2. Allocate immutable GLES3 RGBA8 color texture + glFinish().
            onStage("alloc_texture")
            val texIds = IntArray(1)
            GLES30.glGenTextures(1, texIds, 0)
            glTexId = texIds[0]
            check(glTexId != 0) { "glGenTextures failed" }
            GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, glTexId)
            GLES30.glTexStorage2D(GLES30.GL_TEXTURE_2D, 1, GLES30.GL_RGBA8, width, height)
            GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MIN_FILTER, GLES30.GL_LINEAR)
            GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MAG_FILTER, GLES30.GL_LINEAR)
            GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_WRAP_S, GLES30.GL_CLAMP_TO_EDGE)
            GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_WRAP_T, GLES30.GL_CLAMP_TO_EDGE)
            GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, 0)
            blitProgram = compileBlitProgram()
            GLES30.glFinish()

            // 3. Configure MediaCodec + MediaMuxer + atomic MediaStore pending entry.
            onStage("init_codec")
            val bitrate = if (width >= 1000) 8_000_000 else 4_500_000
            val format = MediaFormat.createVideoFormat(mime, width, height).apply {
                setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
                setInteger(MediaFormat.KEY_BIT_RATE, bitrate)
                setInteger(MediaFormat.KEY_FRAME_RATE, fps)
                setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
            }
            codec = MediaCodec.createEncoderByType(mime)
            codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            inputSurface = codec.createInputSurface()
            codec.start()

            val surfaceAttribs = intArrayOf(EGL14.EGL_NONE)
            codecEglSurface = EGL14.eglCreateWindowSurface(eglDisplay, eglConfig, inputSurface, surfaceAttribs, 0)
            check(codecEglSurface != EGL14.EGL_NO_SURFACE) { "eglCreateWindowSurface(MediaCodec) failed" }

            val safeBase = input.displayName.replace(Regex("[^A-Za-z0-9._-]"), "_").removeSuffix(".gcode")
            val fileName = "OrcaXR_${safeBase}_${System.currentTimeMillis()}.mp4"
            val values = ContentValues().apply {
                put(MediaStore.Video.Media.DISPLAY_NAME, fileName)
                put(MediaStore.Video.Media.MIME_TYPE, "video/mp4")
                put(MediaStore.Video.Media.RELATIVE_PATH, "Movies/OrcaXR")
                put(MediaStore.Video.Media.IS_PENDING, 1)
            }
            outputUri = context.contentResolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values)
                ?: return VideoExportResult.Failed("Unable to create MediaStore output file.")
            pfd = context.contentResolver.openFileDescriptor(outputUri, "rw")
                ?: return VideoExportResult.Failed("Unable to open MediaStore file descriptor.")
            muxer = MediaMuxer(pfd.fileDescriptor, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)

            // 4. Transient Filament Engine sharing blitEglContext + headless 1x1 swapChain + RenderTarget (RGBA8 + DEPTH24).
            onStage("init_filament")
            Filament.init()
            val eng = Engine.Builder().sharedContext(blitEglContext).build()
            engine = eng
            swapChain = eng.createSwapChain(1, 1)
            renderer = eng.createRenderer().apply {
                clearOptions = Renderer.ClearOptions().apply {
                    clearColor = doubleArrayOf(0.055, 0.068, 0.088, 1.0)
                    clear = true
                }
            }
            scene = eng.createScene()
            cameraEntity = EntityManager.get().create()
            camera = eng.createCamera(cameraEntity)
            view = eng.createView().apply {
                this.scene = scene
                this.camera = camera
                viewport = Viewport(0, 0, width, height)
                isPostProcessingEnabled = false
            }

            colorTexture = Texture.Builder()
                .width(width)
                .height(height)
                .levels(1)
                .format(Texture.InternalFormat.RGBA8)
                .usage(Texture.Usage.COLOR_ATTACHMENT or Texture.Usage.SAMPLEABLE)
                .importTexture(glTexId.toLong())
                .build(eng)
            depthTexture = Texture.Builder()
                .width(width)
                .height(height)
                .levels(1)
                .format(Texture.InternalFormat.DEPTH24)
                .usage(Texture.Usage.DEPTH_ATTACHMENT)
                .build(eng)
            renderTarget = RenderTarget.Builder()
                .texture(RenderTarget.AttachmentPoint.COLOR, colorTexture)
                .texture(RenderTarget.AttachmentPoint.DEPTH, depthTexture)
                .build(eng)
            view.renderTarget = renderTarget

            val matBytes = context.assets.open("materials/opaque.filamat").use { it.readBytes() }
            opaqueMaterial = Material.Builder().payload(ByteBuffer.wrap(matBytes), matBytes.size).build(eng)
            ribbonMaterialInstance = opaqueMaterial.createInstance()

            // 5. Upload OXTW ribbon chunks.
            onStage("upload_chunks")
            val transform = LiveTwinBedTransform(input.bedCenterXMm, input.bedCenterYMm)
            val bounds = ToolpathVideoExportMath.computeWorldBounds(input.chunks, transform)
            val centerX = (bounds[0] + bounds[3]) * 0.5
            val centerY = (bounds[1] + bounds[4]) * 0.5
            val centerZ = (bounds[2] + bounds[5]) * 0.5
            val dx = (bounds[3] - bounds[0]).toDouble()
            val dy = (bounds[4] - bounds[1]).toDouble()
            val dz = (bounds[5] - bounds[2]).toDouble()
            val diag = sqrt(dx * dx + dy * dy + dz * dz).coerceAtLeast(0.06)
            val radius = diag * 1.45

            camera.setProjection(38.0, width.toDouble() / height.toDouble(), 0.005, max(5.0, diag * 20.0), Camera.Fov.VERTICAL)

            for (pkt in input.chunks) {
                val uploaded = uploadRibbonChunk(eng, scene, ribbonMaterialInstance, pkt, transform) ?: continue
                uploadedChunks.add(uploaded)
            }
            if (uploadedChunks.isEmpty()) {
                return VideoExportResult.Failed("Toolpath contained no renderable extrusion segments.")
            }

            // 6. Render loop: 8s growth + 2s hold at 30 fps with constant 0.16 rad/s yaw orbit.
            onStage("render_frames")
            val chunkSegCounts = IntArray(uploadedChunks.size) { uploadedChunks[it].segmentCount }
            val rm = eng.renderableManager
            val bufferInfo = MediaCodec.BufferInfo()
            val frameDurationNs = 1_000_000_000L / fps.toLong()

            for (frame in 0 until totalFrames) {
                if (isCancelled()) return VideoExportResult.Cancelled

                val fraction = ToolpathVideoExportMath.growthFraction(frame, fps, input.growthSeconds)
                val visibleCounts = ToolpathVideoExportMath.visibleIndicesPerChunk(chunkSegCounts, fraction)
                for (i in uploadedChunks.indices) {
                    val inst = rm.getInstance(uploadedChunks[i].entity)
                    if (inst != 0) {
                        rm.setGeometryAt(
                            inst,
                            0,
                            RenderableManager.PrimitiveType.TRIANGLES,
                            uploadedChunks[i].vertexBuffer,
                            uploadedChunks[i].indexBuffer,
                            0,
                            visibleCounts[i],
                        )
                    }
                }

                val tSec = frame.toDouble() / fps.toDouble()
                val yaw = 0.65 + tSec * input.yawRadPerSec.toDouble()
                val eye = ToolpathVideoExportMath.orbitEye(centerX, centerY, centerZ, radius, PI * 0.22, yaw)
                camera.lookAt(eye[0], eye[1], eye[2], centerX, centerY, centerZ, 0.0, 1.0, 0.0)

                val ptsNs = frame.toLong() * frameDurationNs
                if (renderer.beginFrame(checkNotNull(swapChain), ptsNs)) {
                    renderer.render(view)
                    renderer.endFrame()
                }
                // Wait for Filament GPU submission to complete before sampling glTexId on blitEglContext.
                eng.flushAndWait()

                check(EGL14.eglMakeCurrent(eglDisplay, codecEglSurface, codecEglSurface, blitEglContext)) {
                    "eglMakeCurrent(codec) failed"
                }
                GLES30.glViewport(0, 0, width, height)
                drawFullscreenBlit(blitProgram, glTexId)
                EGLExt.eglPresentationTimeANDROID(eglDisplay, codecEglSurface, ptsNs)
                EGL14.eglSwapBuffers(eglDisplay, codecEglSurface)

                val drain = drainCodec(codec, bufferInfo, muxer, trackIndex, muxerStarted, endOfStream = false)
                trackIndex = drain.first
                muxerStarted = drain.second
                onProgress((frame + 1).toFloat() / totalFrames.toFloat())
            }

            // 7. Signal EOS and drain remaining packets.
            onStage("finalize_muxer")
            codec.signalEndOfInputStream()
            val finalDrain = drainCodec(codec, bufferInfo, muxer, trackIndex, muxerStarted, endOfStream = true)
            trackIndex = finalDrain.first
            muxerStarted = finalDrain.second

            if (muxerStarted) {
                muxer.stop()
                muxerStarted = false
            }
            muxer.release()
            muxer = null
            val bytesWritten = runCatching { pfd.statSize.coerceAtLeast(0L) }.getOrDefault(0L)
            pfd.close()
            pfd = null

            // Mark MediaStore entry complete (IS_PENDING = 0).
            val publishValues = ContentValues().apply { put(MediaStore.Video.Media.IS_PENDING, 0) }
            context.contentResolver.update(outputUri, publishValues, null, null)
            completed = true
            onStage("complete")
            return VideoExportResult.Saved(
                uriString = outputUri.toString(),
                width = width,
                height = height,
                frameCount = totalFrames,
                bytes = bytesWritten,
            )
        } finally {
            // Strict Filament-before-EGL teardown ordering.
            runCatching {
                engine?.let { eng ->
                    eng.flushAndWait()
                    uploadedChunks.forEach { chunk ->
                        scene?.removeEntity(chunk.entity)
                        eng.destroyEntity(chunk.entity)
                        EntityManager.get().destroy(chunk.entity)
                        eng.destroyVertexBuffer(chunk.vertexBuffer)
                        eng.destroyIndexBuffer(chunk.indexBuffer)
                    }
                    uploadedChunks.clear()
                    renderTarget?.let { eng.destroyRenderTarget(it) }
                    colorTexture?.let { eng.destroyTexture(it) }
                    depthTexture?.let { eng.destroyTexture(it) }
                    ribbonMaterialInstance?.let { eng.destroyMaterialInstance(it) }
                    opaqueMaterial?.let { eng.destroyMaterial(it) }
                    view?.let { eng.destroyView(it) }
                    scene?.let { eng.destroyScene(it) }
                    if (cameraEntity != 0) {
                        eng.destroyCameraComponent(cameraEntity)
                        EntityManager.get().destroy(cameraEntity)
                    }
                    renderer?.let { eng.destroyRenderer(it) }
                    swapChain?.let { eng.destroySwapChain(it) }
                    eng.destroy()
                }
            }
            runCatching {
                if (eglDisplay != EGL14.EGL_NO_DISPLAY && blitEglContext != EGL14.EGL_NO_CONTEXT && pbufferSurface != EGL14.EGL_NO_SURFACE) {
                    EGL14.eglMakeCurrent(eglDisplay, pbufferSurface, pbufferSurface, blitEglContext)
                    if (blitProgram != 0) GLES20.glDeleteProgram(blitProgram)
                    if (glTexId != 0) GLES30.glDeleteTextures(1, intArrayOf(glTexId), 0)
                    EGL14.eglMakeCurrent(eglDisplay, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
                }
            }
            runCatching {
                if (eglDisplay != EGL14.EGL_NO_DISPLAY) {
                    if (codecEglSurface != EGL14.EGL_NO_SURFACE) EGL14.eglDestroySurface(eglDisplay, codecEglSurface)
                    if (pbufferSurface != EGL14.EGL_NO_SURFACE) EGL14.eglDestroySurface(eglDisplay, pbufferSurface)
                    if (blitEglContext != EGL14.EGL_NO_CONTEXT) EGL14.eglDestroyContext(eglDisplay, blitEglContext)
                    EGL14.eglTerminate(eglDisplay)
                }
            }
            runCatching { inputSurface?.release() }
            runCatching { codec?.stop() }
            runCatching { codec?.release() }
            runCatching { if (muxerStarted) muxer?.stop() }
            runCatching { muxer?.release() }
            runCatching { pfd?.close() }
            if (!completed && outputUri != null) {
                runCatching { context.contentResolver.delete(outputUri, null, null) }
            }
        }
    }

    private fun selectEncoderSize(mime: String, input: VideoExportInput): Pair<Int, Int>? {
        val list = MediaCodecList(MediaCodecList.REGULAR_CODECS)
        val caps = list.codecInfos.firstNotNullOfOrNull { info ->
            if (!info.isEncoder) return@firstNotNullOfOrNull null
            if (!info.supportedTypes.any { it.equals(mime, ignoreCase = true) }) return@firstNotNullOfOrNull null
            runCatching { info.getCapabilitiesForType(mime).videoCapabilities }.getOrNull()
        }
        return ToolpathVideoExportMath.selectPortraitSize(
            preferredWidth = input.preferredWidth,
            preferredHeight = input.preferredHeight,
            fallbackWidth = input.fallbackWidth,
            fallbackHeight = input.fallbackHeight,
        ) { w, h -> caps?.isSizeSupported(w, h) ?: true }
    }

    private fun uploadRibbonChunk(
        engine: Engine,
        scene: Scene,
        materialInstance: MaterialInstance,
        packet: ByteBuffer,
        transform: LiveTwinBedTransform,
    ): UploadedChunk? {
        if (packet.limit() < LiveTwinLayout.HEADER_BYTES) return null
        val dup = packet.duplicate().order(ByteOrder.LITTLE_ENDIAN)
        if (dup.getShort(LiveTwinLayout.OFF_KIND).toInt() != LiveTwinLayout.KIND_RIBBON_CHUNK) return null
        val vCount = dup.getInt(LiveTwinLayout.OFF_VERTEX_COUNT)
        val iCount = dup.getInt(LiveTwinLayout.OFF_INDEX_COUNT)
        val sCount = dup.getInt(LiveTwinLayout.OFF_SEGMENT_COUNT)
        if (vCount <= 0 || iCount <= 0 || sCount <= 0) return null

        val vertBytes = vCount * LiveTwinLayout.RIBBON_VERTEX_STRIDE
        val vBuf = ByteBuffer.allocateDirect(vertBytes).order(ByteOrder.LITTLE_ENDIAN)
        val tmp = FloatArray(3)
        var minX = Float.POSITIVE_INFINITY
        var minY = Float.POSITIVE_INFINITY
        var minZ = Float.POSITIVE_INFINITY
        var maxX = Float.NEGATIVE_INFINITY
        var maxY = Float.NEGATIVE_INFINITY
        var maxZ = Float.NEGATIVE_INFINITY
        var srcOff = LiveTwinLayout.HEADER_BYTES
        for (v in 0 until vCount) {
            val x = dup.getFloat(srcOff)
            val y = dup.getFloat(srcOff + 4)
            val z = dup.getFloat(srcOff + 8)
            val rgba = dup.getInt(srcOff + 12)
            transform.printerMmToWorldMeters(x, y, z, tmp)
            vBuf.putFloat(tmp[0]).putFloat(tmp[1]).putFloat(tmp[2]).putInt(rgba)
            if (tmp[0] < minX) minX = tmp[0]
            if (tmp[1] < minY) minY = tmp[1]
            if (tmp[2] < minZ) minZ = tmp[2]
            if (tmp[0] > maxX) maxX = tmp[0]
            if (tmp[1] > maxY) maxY = tmp[1]
            if (tmp[2] > maxZ) maxZ = tmp[2]
            srcOff += LiveTwinLayout.RIBBON_VERTEX_STRIDE
        }
        vBuf.flip()

        val idxBytes = iCount * 2
        val iBuf = ByteBuffer.allocateDirect(idxBytes).order(ByteOrder.LITTLE_ENDIAN)
        val idxStart = LiveTwinLayout.HEADER_BYTES + vertBytes
        for (i in 0 until iCount) {
            iBuf.putShort(dup.getShort(idxStart + i * 2))
        }
        iBuf.flip()

        val vb = VertexBuffer.Builder()
            .bufferCount(1)
            .vertexCount(vCount)
            .attribute(VertexBuffer.VertexAttribute.POSITION, 0, VertexBuffer.AttributeType.FLOAT3, 0, LiveTwinLayout.RIBBON_VERTEX_STRIDE)
            .attribute(VertexBuffer.VertexAttribute.COLOR, 0, VertexBuffer.AttributeType.UBYTE4, 12, LiveTwinLayout.RIBBON_VERTEX_STRIDE)
            .normalized(VertexBuffer.VertexAttribute.COLOR)
            .build(engine)
        vb.setBufferAt(engine, 0, vBuf)

        val ib = IndexBuffer.Builder()
            .indexCount(iCount)
            .bufferType(IndexBuffer.Builder.IndexType.USHORT)
            .build(engine)
        ib.setBuffer(engine, iBuf)

        val entity = EntityManager.get().create()
        val halfX = max(0.001f, (maxX - minX) * 0.5f)
        val halfY = max(0.001f, (maxY - minY) * 0.5f)
        val halfZ = max(0.001f, (maxZ - minZ) * 0.5f)
        RenderableManager.Builder(1)
            .boundingBox(Box((minX + maxX) * 0.5f, (minY + maxY) * 0.5f, (minZ + maxZ) * 0.5f, halfX, halfY, halfZ))
            .geometry(0, RenderableManager.PrimitiveType.TRIANGLES, vb, ib, 0, 0)
            .material(0, materialInstance)
            .culling(false)
            .castShadows(false)
            .receiveShadows(false)
            .build(engine, entity)
        scene.addEntity(entity)
        return UploadedChunk(entity, vb, ib, sCount)
    }

    private fun drainCodec(
        codec: MediaCodec,
        info: MediaCodec.BufferInfo,
        muxer: MediaMuxer,
        initialTrack: Int,
        initialStarted: Boolean,
        endOfStream: Boolean,
    ): Pair<Int, Boolean> {
        var trackIndex = initialTrack
        var started = initialStarted
        while (true) {
            val idx = codec.dequeueOutputBuffer(info, if (endOfStream) 10_000L else 0L)
            if (idx == MediaCodec.INFO_TRY_AGAIN_LATER) {
                if (!endOfStream) break
            } else if (idx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                check(!started) { "MediaCodec output format changed twice" }
                trackIndex = muxer.addTrack(codec.outputFormat)
                muxer.start()
                started = true
            } else if (idx >= 0) {
                val encoded = codec.getOutputBuffer(idx)
                if (encoded != null && (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0 && info.size > 0 && started) {
                    encoded.position(info.offset)
                    encoded.limit(info.offset + info.size)
                    muxer.writeSampleData(trackIndex, encoded, info)
                }
                codec.releaseOutputBuffer(idx, false)
                if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break
            }
        }
        return trackIndex to started
    }

    private fun compileBlitProgram(): Int {
        val vsSrc = """
            #version 300 es
            out vec2 vUv;
            void main() {
                vec2 p = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
                vUv = p * 0.5 + 0.5;
                gl_Position = vec4(p, 0.0, 1.0);
            }
        """.trimIndent()
        val fsSrc = """
            #version 300 es
            precision mediump float;
            uniform sampler2D uTex;
            in vec2 vUv;
            out vec4 fragColor;
            void main() {
                fragColor = texture(uTex, vUv);
            }
        """.trimIndent()
        val vs = GLES30.glCreateShader(GLES30.GL_VERTEX_SHADER).also {
            GLES30.glShaderSource(it, vsSrc)
            GLES30.glCompileShader(it)
        }
        val fs = GLES30.glCreateShader(GLES30.GL_FRAGMENT_SHADER).also {
            GLES30.glShaderSource(it, fsSrc)
            GLES30.glCompileShader(it)
        }
        val prog = GLES30.glCreateProgram()
        GLES30.glAttachShader(prog, vs)
        GLES30.glAttachShader(prog, fs)
        GLES30.glLinkProgram(prog)
        GLES30.glDeleteShader(vs)
        GLES30.glDeleteShader(fs)
        return prog
    }

    private fun drawFullscreenBlit(program: Int, textureId: Int) {
        GLES30.glDisable(GLES30.GL_DEPTH_TEST)
        GLES30.glDisable(GLES30.GL_CULL_FACE)
        GLES30.glUseProgram(program)
        GLES30.glActiveTexture(GLES30.GL_TEXTURE0)
        GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, textureId)
        val loc = GLES30.glGetUniformLocation(program, "uTex")
        if (loc >= 0) GLES30.glUniform1i(loc, 0)
        GLES30.glDrawArrays(GLES30.GL_TRIANGLES, 0, 3)
        GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, 0)
    }
}
