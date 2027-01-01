package dev.orcaxr.nativeapp.device

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LiveTwinStateTest {
    @Test
    fun motionTimelineIsMonotonicAndSlewClampedAcrossLag() {
        val timeline = MotionTimeline()
        val out = FloatArray(3)
        assertFalse(timeline.sample(out, localNowS = 10.0))

        // Feed 2 printing samples along X: 0 -> 10 mm
        timeline.push(
            eventtime = 100.0,
            state = "printing",
            liveLayer = 1,
            activePhysicalHead = 0,
            arcPoints = doubleArrayOf(0.0, 0.0, 0.2, 0.0),
            localNowS = 10.0,
        )
        timeline.push(
            eventtime = 101.0,
            state = "printing",
            liveLayer = 1,
            activePhysicalHead = 0,
            arcPoints = doubleArrayOf(0.0, 0.0, 0.2, 0.0, 10.0, 0.0, 0.2, 10.0),
            localNowS = 11.0,
        )
        // At localNowS = 10.9, tPlay = 10.9 + 90.0 - 0.4 = 100.5 -> midpoint X = 5.0
        assertTrue(timeline.sample(out, localNowS = 10.9))
        assertEquals(5.0f, out[0], 0.2f)

        // Transient Wi-Fi jitter (5 lagged samples < 20) must never rewind X.
        var prevX = out[0]
        for (i in 1..5) {
            timeline.push(
                eventtime = 101.0 + i * 0.1,
                state = "printing",
                liveLayer = 1,
                activePhysicalHead = 0,
                arcPoints = doubleArrayOf(10.0, 0.0, 0.2, 10.0, 10.0 + i, 0.0, 0.2, 10.0 + i),
                localNowS = 15.0 + i * 0.25,
            )
            assertTrue(timeline.sample(out, localNowS = 15.0 + i * 0.25))
            assertTrue("Nozzle must not rewind during transient lag", out[0] >= prevX - 1e-4f)
            prevX = out[0]
        }

        // Paused state clamps immediately.
        timeline.push(
            eventtime = 103.0,
            state = "paused",
            liveLayer = 1,
            activePhysicalHead = 0,
            arcPoints = doubleArrayOf(15.0, 0.0, 0.2, 15.0),
            localNowS = 20.0,
        )
        assertTrue(timeline.sample(out, localNowS = 25.0))
        assertEquals(15.0f, out[0], 1e-4f)

        // Printer reboot (eventtime decreases) resets timeline cleanly.
        timeline.push(
            eventtime = 1.0,
            state = "printing",
            liveLayer = 1,
            activePhysicalHead = 0,
            arcPoints = doubleArrayOf(2.0, 3.0, 0.2, 0.0),
            localNowS = 30.0,
        )
        assertTrue(timeline.sample(out, localNowS = 30.4))
        assertEquals(2.0f, out[0], 1e-4f)
        assertEquals(3.0f, out[1], 1e-4f)
    }

    @Test
    fun liveTwinDiagnosticsModeReflectsState() {
        assertEquals("off", LiveTwinState(active = false).diagnosticsMode)
        assertEquals("live", LiveTwinState(active = true, timeMachineActive = false).diagnosticsMode)
        assertEquals("timeMachine", LiveTwinState(active = true, timeMachineActive = true).diagnosticsMode)
    }
}
