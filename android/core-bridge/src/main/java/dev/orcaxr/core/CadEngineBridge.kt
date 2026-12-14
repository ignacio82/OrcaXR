package dev.orcaxr.core

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.LinkedHashMap
import java.util.concurrent.Callable
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Sole Android in-process single-flight CAD worker separate from `ProjectActor`.
 *
 * Resource & isolation invariants:
 * - Single-flight native evaluation executor (never blocks UI/XR or `ProjectActor`).
 * - Admission semaphore bulkhead: max 1 running + 1 queued remote MCP evaluation
 *   (local on-device assistant gets priority admission).
 * - Global LRU draft cache: max 4 drafts, max 32 MiB total baked mesh bytes.
 * - `10 s` hard cooperative deadline triggering `nativeCancel(cancelHandle)`.
 * - Purged on project open/reset via [clearDrafts].
 */
class CadEngineBridge(
    private val evaluator: NativeCadEvaluator = JniCadEvaluator,
    private val deadlineMs: Long = DEFAULT_DEADLINE_MS,
) : AutoCloseable {

    interface NativeCadEvaluator {
        fun createCancelHandle(): Long
        fun cancel(handle: Long)
        fun destroyCancelHandle(handle: Long)
        fun evaluate(recipeJson: String, paramsJson: String, sectionZMm: Double, cancelHandle: Long): ByteArray
    }

    data class BakedBodyBuffer(
        val positions: FloatArray,
        val indices: IntArray,
        val faceNodeIds: IntArray,
    ) {
        val byteSize: Int get() = (positions.size + indices.size + faceNodeIds.size) * 4
    }

    data class DraftEvaluation(
        val draftId: String,
        val recipeJson: String,
        val paramsJson: String,
        val metadataJson: String,
        val bodies: List<BakedBodyBuffer>,
        val totalBytes: Int,
    )

    data class CacheStats(
        val draftCount: Int,
        val maxDrafts: Int,
        val cacheBytes: Long,
        val maxCacheBytes: Long,
    )

    class CadBridgeException(val code: String, message: String) : Exception(message)

    private val worker = Executors.newSingleThreadExecutor { task ->
        Thread(task, "OrcaXR-CadWorker").apply { isDaemon = true }
    }
    private val watchdog: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { task ->
        Thread(task, "OrcaXR-CadWatchdog").apply { isDaemon = true }
    }

    // Bulkhead: 1 running + 1 queued for remote MCP; local AI gets one extra reserved slot.
    private val remoteAdmission = Semaphore(2, true)
    private val localAdmission = Semaphore(1, true)

    private val cacheLock = Any()
    private val drafts = LinkedHashMap<String, DraftEvaluation>(MAX_DRAFTS, 0.75f, true)
    private val cachedBytes = AtomicLong(0L)
    private val closed = AtomicBoolean(false)

    fun cacheStats(): CacheStats = synchronized(cacheLock) {
        CacheStats(
            draftCount = drafts.size,
            maxDrafts = MAX_DRAFTS,
            cacheBytes = cachedBytes.get(),
            maxCacheBytes = MAX_CACHE_BYTES,
        )
    }

    fun getDraft(draftId: String): DraftEvaluation? = synchronized(cacheLock) {
        drafts[draftId]
    }

    fun clearDrafts() {
        synchronized(cacheLock) {
            drafts.clear()
            cachedBytes.set(0L)
        }
    }

    /**
     * Evaluates a parametric recipe in the isolated single-flight CAD worker.
     *
     * @param localPriority true for on-device Gemini Nano / LiteRT Gemma so LAN MCP
     *   traffic cannot starve interactive user parameter adjustments.
     */
    fun evaluateDraft(
        draftId: String,
        recipeJson: String,
        paramsJson: String = "{}",
        sectionZMm: Double = Double.NaN,
        localPriority: Boolean = false,
    ): CompletableFuture<DraftEvaluation> {
        if (closed.get()) {
            return failedFuture(CadBridgeException("cancelled", "CAD bridge is closed."))
        }
        if (recipeJson.toByteArray(Charsets.UTF_8).size > MAX_RECIPE_BYTES) {
            return failedFuture(CadBridgeException("budget_exceeded", "Recipe exceeds $MAX_RECIPE_BYTES bytes."))
        }

        val gate = if (localPriority) localAdmission else remoteAdmission
        if (!gate.tryAcquire()) {
            return failedFuture(
                CadBridgeException("budget_exceeded", "CAD worker admission bulkhead busy (max 1 running + 1 queued)."),
            )
        }

        val future = CompletableFuture<DraftEvaluation>()
        try {
            worker.submit(Callable {
                val cancelHandle = evaluator.createCancelHandle()
                val timedOut = AtomicBoolean(false)
                val timer = watchdog.schedule(
                    {
                        timedOut.set(true)
                        evaluator.cancel(cancelHandle)
                    },
                    deadlineMs,
                    TimeUnit.MILLISECONDS,
                )
                try {
                    val raw = evaluator.evaluate(recipeJson, paramsJson, sectionZMm, cancelHandle)
                    val (metaJson, bodies) = unpackEvaluationFrame(raw)
                    val totalBytes = bodies.sumOf { it.byteSize }
                    if (totalBytes.toLong() > MAX_CACHE_BYTES) {
                        throw CadBridgeException("budget_exceeded", "Baked draft exceeds $MAX_CACHE_BYTES byte cache cap.")
                    }
                    val evaluation = DraftEvaluation(
                        draftId = draftId,
                        recipeJson = recipeJson,
                        paramsJson = paramsJson,
                        metadataJson = metaJson,
                        bodies = bodies,
                        totalBytes = totalBytes,
                    )
                    storeDraft(evaluation)
                    future.complete(evaluation)
                } catch (e: Throwable) {
                    if (timedOut.get()) {
                        future.completeExceptionally(
                            CadBridgeException("budget_exceeded", "CAD evaluation exceeded ${deadlineMs}ms deadline."),
                        )
                    } else if (e is CadBridgeException) {
                        future.completeExceptionally(e)
                    } else {
                        future.completeExceptionally(
                            CadBridgeException("invalid_recipe", e.message ?: "CAD evaluation failed."),
                        )
                    }
                } finally {
                    timer.cancel(false)
                    evaluator.destroyCancelHandle(cancelHandle)
                    gate.release()
                }
            })
        } catch (e: Throwable) {
            gate.release()
            future.completeExceptionally(CadBridgeException("cancelled", e.message ?: "CAD worker rejected task."))
        }
        return future
    }

    private fun storeDraft(evaluation: DraftEvaluation) {
        synchronized(cacheLock) {
            val existing = drafts.remove(evaluation.draftId)
            if (existing != null) {
                cachedBytes.addAndGet(-existing.totalBytes.toLong())
            }
            while (drafts.size >= MAX_DRAFTS || cachedBytes.get() + evaluation.totalBytes > MAX_CACHE_BYTES) {
                val iter = drafts.entries.iterator()
                if (!iter.hasNext()) break
                val oldest = iter.next().value
                iter.remove()
                cachedBytes.addAndGet(-oldest.totalBytes.toLong())
            }
            drafts[evaluation.draftId] = evaluation
            cachedBytes.addAndGet(evaluation.totalBytes.toLong())
        }
    }

    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        clearDrafts()
        watchdog.shutdownNow()
        worker.shutdownNow()
    }

    companion object {
        const val MAX_DRAFTS = 4
        const val MAX_RECIPE_BYTES = 64 * 1024
        const val MAX_CACHE_BYTES = 32L * 1024L * 1024L
        const val DEFAULT_DEADLINE_MS = 10_000L

        @Volatile
        private var nativeLoaded = false

        private fun ensureNativeLoaded() {
            if (!nativeLoaded) {
                synchronized(this) {
                    if (!nativeLoaded) {
                        System.loadLibrary("orcaxr_android")
                        nativeLoaded = true
                    }
                }
            }
        }

        @JvmStatic
        private external fun nativeCreateCancelHandle(): Long

        @JvmStatic
        private external fun nativeCancel(handle: Long)

        @JvmStatic
        private external fun nativeDestroyCancelHandle(handle: Long)

        @JvmStatic
        private external fun nativeEvaluate(
            recipeJson: String,
            paramsJson: String,
            sectionZMm: Double,
            cancelHandle: Long,
        ): ByteArray

        private object JniCadEvaluator : NativeCadEvaluator {
            override fun createCancelHandle(): Long {
                ensureNativeLoaded()
                return nativeCreateCancelHandle()
            }

            override fun cancel(handle: Long) {
                ensureNativeLoaded()
                nativeCancel(handle)
            }

            override fun destroyCancelHandle(handle: Long) {
                ensureNativeLoaded()
                nativeDestroyCancelHandle(handle)
            }

            override fun evaluate(
                recipeJson: String,
                paramsJson: String,
                sectionZMm: Double,
                cancelHandle: Long,
            ): ByteArray {
                ensureNativeLoaded()
                return nativeEvaluate(recipeJson, paramsJson, sectionZMm, cancelHandle)
            }
        }

        internal fun unpackEvaluationFrame(frame: ByteArray): Pair<String, List<BakedBodyBuffer>> {
            val buf = ByteBuffer.wrap(frame).order(ByteOrder.LITTLE_ENDIAN)
            if (buf.remaining() < 4) throw CadBridgeException("invalid_recipe", "Truncated CAD evaluation frame")
            val metaLen = buf.int
            if (metaLen < 0 || metaLen > buf.remaining()) {
                throw CadBridgeException("invalid_recipe", "Corrupt CAD metadata length")
            }
            val metaBytes = ByteArray(metaLen)
            buf.get(metaBytes)
            val metaJson = String(metaBytes, Charsets.UTF_8)
            val bodies = mutableListOf<BakedBodyBuffer>()
            while (buf.hasRemaining()) {
                val posCount = buf.int
                val positions = FloatArray(posCount)
                for (i in 0 until posCount) positions[i] = buf.float
                val idxCount = buf.int
                val indices = IntArray(idxCount)
                for (i in 0 until idxCount) indices[i] = buf.int
                val nodeCount = buf.int
                val nodeIds = IntArray(nodeCount)
                for (i in 0 until nodeCount) nodeIds[i] = buf.int
                bodies.add(BakedBodyBuffer(positions, indices, nodeIds))
            }
            return metaJson to bodies
        }

        private fun <T> failedFuture(error: Throwable): CompletableFuture<T> =
            CompletableFuture<T>().apply { completeExceptionally(error) }
    }
}
