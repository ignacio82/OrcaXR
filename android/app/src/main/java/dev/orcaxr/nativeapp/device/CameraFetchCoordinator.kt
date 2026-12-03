package dev.orcaxr.nativeapp.device

import java.util.concurrent.CompletableFuture
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

/**
 * Coordinates single-flight camera snapshot acquisition and prompt cancellation.
 *
 * Every [cancel] increments the generation counter, releases the single-flight lock,
 * and cancels any attached snapshot [CompletableFuture] so late bitmap decodes or
 * error callbacks from an abandoned fetch are discarded without mutating state or
 * occupying Snapmaker U1's `maxRequestsPerHost = 2` connection budget.
 */
internal class CameraFetchCoordinator {
    private val generation = AtomicLong(0L)
    private val fetching = AtomicBoolean(false)
    private val active = AtomicReference<CompletableFuture<*>?>(null)

    /** Claims the single-flight slot and returns its generation token, or `null` if a fetch is already active. */
    fun begin(): Long? {
        if (!fetching.compareAndSet(false, true)) return null
        return generation.get()
    }

    /** Returns true while [gen] has not been invalidated by [cancel]. */
    fun isCurrent(gen: Long): Boolean = generation.get() == gen

    /**
     * Attaches an in-flight snapshot [future] to [gen].
     *
     * Returns `false` and cancels [future] immediately if [cancel] already invalidated [gen].
     */
    fun attach(gen: Long, future: CompletableFuture<*>): Boolean {
        if (!isCurrent(gen)) {
            future.cancel(true)
            return false
        }
        active.set(future)
        if (!isCurrent(gen)) {
            active.compareAndSet(future, null)
            future.cancel(true)
            return false
        }
        return true
    }

    /** Releases the slot when a claimed fetch exited before attaching a future. */
    fun abandonBeforeAttach(gen: Long) {
        if (isCurrent(gen)) {
            fetching.set(false)
        }
    }

    /** Releases the slot and clears [future] when an attached fetch finishes. */
    fun finish(gen: Long, future: CompletableFuture<*>?) {
        if (future != null) {
            active.compareAndSet(future, null)
        }
        if (isCurrent(gen)) {
            fetching.set(false)
        }
    }

    /** Invalidates the active generation, releases the single-flight slot, and cancels any in-flight future. */
    fun cancel() {
        generation.incrementAndGet()
        val inFlight = active.getAndSet(null)
        fetching.set(false)
        inFlight?.cancel(true)
    }

    /** Exposed for unit testing. */
    fun isFetching(): Boolean = fetching.get()

    /** Exposed for unit testing. */
    fun currentGeneration(): Long = generation.get()
}
