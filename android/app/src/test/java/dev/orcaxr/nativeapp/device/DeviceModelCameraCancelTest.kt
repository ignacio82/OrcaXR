package dev.orcaxr.nativeapp.device

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CompletableFuture

class DeviceModelCameraCancelTest {
    @Test
    fun cancelAbortsInFlightFutureReleasesLockAndInvalidatesGeneration() {
        val coordinator = CameraFetchCoordinator()
        val gen = coordinator.begin()
        assertNotNull(gen)
        assertTrue(coordinator.isFetching())
        assertNull("second concurrent begin must be refused", coordinator.begin())

        val inFlight = CompletableFuture<ByteArray>()
        assertTrue(coordinator.attach(gen!!, inFlight))
        assertFalse(inFlight.isCancelled)

        coordinator.cancel()

        assertTrue("in-flight snapshot future must be cancelled immediately", inFlight.isCancelled)
        assertFalse("single-flight lock must be released on cancel", coordinator.isFetching())
        assertFalse("previous generation must be invalidated so late decodes are discarded", coordinator.isCurrent(gen))
        assertEquals(gen + 1L, coordinator.currentGeneration())

        // A new fetch after cancel can proceed without waiting for the stale completion.
        val nextGen = coordinator.begin()
        assertEquals(gen + 1L, nextGen)
        assertTrue(coordinator.isFetching())

        // Finishing the stale future must NOT release the newer generation's lock.
        coordinator.finish(gen, inFlight)
        assertTrue("stale finish must not clear newer generation lock", coordinator.isFetching())

        coordinator.finish(nextGen!!, null)
        assertFalse(coordinator.isFetching())
    }

    @Test
    fun attachAfterCancelImmediatelyCancelsFuture() {
        val coordinator = CameraFetchCoordinator()
        val gen = coordinator.begin()!!
        coordinator.cancel()

        val lateFuture = CompletableFuture<ByteArray>()
        assertFalse(coordinator.attach(gen, lateFuture))
        assertTrue("future attached after cancel must be cancelled immediately", lateFuture.isCancelled)
        assertFalse(coordinator.isFetching())
    }

    @Test
    fun abandonBeforeAttachReleasesLockOnlyForCurrentGeneration() {
        val coordinator = CameraFetchCoordinator()
        val gen = coordinator.begin()!!
        coordinator.abandonBeforeAttach(gen)
        assertFalse(coordinator.isFetching())

        val gen2 = coordinator.begin()!!
        coordinator.cancel()
        val gen3 = coordinator.begin()!!
        coordinator.abandonBeforeAttach(gen2)
        assertTrue("stale abandon must not release newer generation lock", coordinator.isFetching())
        coordinator.abandonBeforeAttach(gen3)
        assertFalse(coordinator.isFetching())
    }
}
