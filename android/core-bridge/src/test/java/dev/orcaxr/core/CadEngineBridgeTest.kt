package dev.orcaxr.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

class CadEngineBridgeTest {

    private fun packFrame(meta: String, triCount: Int): ByteArray {
        val metaBytes = meta.toByteArray(Charsets.UTF_8)
        val posCount = triCount * 9
        val idxCount = triCount * 3
        val nodeCount = triCount
        val total = 4 + metaBytes.size + 12 + (posCount + idxCount + nodeCount) * 4
        val buf = ByteBuffer.allocate(total).order(ByteOrder.LITTLE_ENDIAN)
        buf.putInt(metaBytes.size)
        buf.put(metaBytes)
        buf.putInt(posCount)
        repeat(posCount) { buf.putFloat(it.toFloat()) }
        buf.putInt(idxCount)
        repeat(idxCount) { buf.putInt(it) }
        buf.putInt(nodeCount)
        repeat(nodeCount) { buf.putInt(1) }
        return buf.array()
    }

    @Test
    fun enforcesFourDraftLruEvictionAndClearDrafts() {
        val fake = object : CadEngineBridge.NativeCadEvaluator {
            private val seq = AtomicLong(1)
            override fun createCancelHandle(): Long = seq.getAndIncrement()
            override fun cancel(handle: Long) {}
            override fun destroyCancelHandle(handle: Long) {}
            override fun evaluate(recipeJson: String, paramsJson: String, sectionZMm: Double, cancelHandle: Long): ByteArray =
                packFrame("""{"recipeHash":"abc"}""", 2)
        }
        CadEngineBridge(fake).use { bridge ->
            for (i in 1..5) {
                val res = bridge.evaluateDraft("d$i", "{}").get(3, TimeUnit.SECONDS)
                assertEquals("d$i", res.draftId)
                assertEquals(1, res.bodies.size)
            }
            assertEquals(4, bridge.cacheStats().draftCount)
            assertNull("Oldest 1st draft must be evicted on 5th insert", bridge.getDraft("d1"))
            assertNotNull(bridge.getDraft("d5"))
            bridge.clearDrafts()
            assertEquals(0, bridge.cacheStats().draftCount)
            assertEquals(0L, bridge.cacheStats().cacheBytes)
        }
    }

    @Test
    fun deadlineCancelsRunawayEvaluationAndRecoversCleanly() {
        val cancelled = AtomicBoolean(false)
        val release = CountDownLatch(1)
        val fake = object : CadEngineBridge.NativeCadEvaluator {
            override fun createCancelHandle(): Long = 42L
            override fun cancel(handle: Long) {
                cancelled.set(true)
                release.countDown()
            }
            override fun destroyCancelHandle(handle: Long) {}
            override fun evaluate(recipeJson: String, paramsJson: String, sectionZMm: Double, cancelHandle: Long): ByteArray {
                if (recipeJson.contains("slow")) {
                    release.await(5, TimeUnit.SECONDS)
                    throw IllegalArgumentException("cancelled")
                }
                return packFrame("""{"recipeHash":"ok"}""", 1)
            }
        }
        CadEngineBridge(fake, deadlineMs = 80L).use { bridge ->
            var caught: Throwable? = null
            try {
                bridge.evaluateDraft("slow-1", """{"slow":true}""").get(3, TimeUnit.SECONDS)
            } catch (e: ExecutionException) {
                caught = e.cause
            }
            assertTrue("Cancel handle must fire on deadline", cancelled.get())
            assertTrue(caught is CadEngineBridge.CadBridgeException)
            assertEquals("budget_exceeded", (caught as CadEngineBridge.CadBridgeException).code)

            // Subsequent run must succeed cleanly without poisoning worker
            val healthy = bridge.evaluateDraft("fast-1", """{"fast":true}""").get(3, TimeUnit.SECONDS)
            assertEquals("fast-1", healthy.draftId)
        }
    }
}
