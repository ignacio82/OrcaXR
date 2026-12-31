package dev.orcaxr.core

import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LivePrintPlanClientTest {
    @Test
    fun gcodeFileCachePinsAndDropsOversizedTempFilesMidStream() {
        val dir = Files.createTempDirectory("orca-gcode-cache-test").toFile()
        try {
            val cache = GcodeFileCache(dir, hardCapBytes = 1024L, freeSpaceFloorBytes = 0L)
            val w1 = cache.openStreamWriter("k1", "a.gcode", 400L)
            assertTrue(w1.persisted)
            w1.write(ByteArray(400) { 1 }, 400)
            val f1 = w1.commit(400L, 100L)
            assertNotNull(f1)
            cache.pin("k1")

            // Add k2 and k3 to exceed 1024 bytes; k1 is pinned so it must survive eviction.
            val w2 = cache.openStreamWriter("k2", "b.gcode", 400L)
            w2.write(ByteArray(400) { 2 }, 400)
            assertNotNull(w2.commit(400L, 200L))

            val w3 = cache.openStreamWriter("k3", "c.gcode", 400L)
            w3.write(ByteArray(400) { 3 }, 400)
            assertNotNull(w3.commit(400L, 300L))

            assertNotNull(cache.getFresh("k1", 400L, 100L))
            assertNull(cache.getFresh("k2", 400L, 200L))
            assertNotNull(cache.getFresh("k3", 400L, 300L))
            cache.unpin("k1")

            // Unknown-length stream crossing 1024 bytes mid-stream drops temp file immediately.
            val oversized = cache.openStreamWriter("k4", "huge.gcode", null)
            assertTrue(oversized.persisted)
            oversized.write(ByteArray(600) { 4 }, 600)
            assertTrue(oversized.persisted)
            oversized.write(ByteArray(600) { 5 }, 600)
            assertFalse(oversized.persisted)
            assertNull(oversized.commit(1200L, 400L))
            assertEquals(2, cache.stats().entries)
            assertEquals(800L, cache.stats().bytes)
        } finally {
            dir.deleteRecursively()
        }
    }
}
