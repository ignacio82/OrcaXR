package dev.orcaxr.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * JVM unit tests for [TwinSessionClient] exercising `TWIN_OWNERS` Arc preservation,
 * `OXTW` v1 packet copy, pull-loop advance, Time Machine cutoff, and prism picking.
 */
class TwinSessionClientTest {
    private fun loadNative(): Boolean = runCatching {
        NativeGcode.twinPlanClose(-1L)
        true
    }.getOrElse {
        it !is UnsatisfiedLinkError
    }

    @Test
    fun twinSessionRoundTripPreservesPlanArc() {
        assumeTrue("Host JNI library not loaded in pure JVM test runner", loadNative())
        val gcode = (
            "G90\nM83\n" +
                "EXCLUDE_OBJECT_DEFINE NAME=BOX CENTER=50,50 POLYGON=[[40,40],[60,40],[60,60],[40,60]]\n" +
                ";LAYER_CHANGE\n;Z:0.2\n;HEIGHT:0.2\n;WIDTH:0.42\n" +
                "T0\nEXCLUDE_OBJECT_START NAME=BOX\n;TYPE:Outer wall\n" +
                "G0 X40 Y40 Z0.2\nG1 X60 Y40 E1.0\nG1 X60 Y60 E1.0\n" +
                "EXCLUDE_OBJECT_END\n"
            ).toByteArray(Charsets.UTF_8)

        LivePrintPlanClient(gcode.size.toLong()).use { plan ->
            plan.push(gcode)
            val summary = plan.finishJson()
            assertTrue(summary.contains("\"totalLayers\":1"))

            TwinSessionClient(plan, """{"headColorsRgba":["#FF6B35"]}""").use { twin ->
                val ghost = twin.copyGhostPacket()
                assertTrue(ghost.remaining() >= 40)
                assertEquals('O'.code.toByte(), ghost.get(0))
                assertEquals('X'.code.toByte(), ghost.get(1))
                assertEquals('T'.code.toByte(), ghost.get(2))
                assertEquals('W'.code.toByte(), ghost.get(3))

                val prisms = twin.copyExcludePrismsPacket()
                assertTrue(prisms.remaining() >= 40)
                assertEquals(0, twin.pickPrism(floatArrayOf(50f, 50f, 10f), floatArrayOf(0f, 0f, -1f)))
                assertEquals(-1, twin.pickPrism(floatArrayOf(200f, 200f, 10f), floatArrayOf(0f, 0f, -1f)))

                val cursor =
                    """{"filePosition":${gcode.size},"liveXyzMm":[60.0,60.0,0.2],"homingOriginXyzMm":[0.0,0.0,0.0],"activePhysicalHead":0,"printState":"printing","eventtime":10.5,"speedFactor":1.0}"""
                val need = twin.advanceJson(cursor)
                assertTrue(need.contains("\"needBytes\""))
                twin.pushWindow(0L, gcode)
                val ready = twin.advanceJson(cursor)
                assertTrue(ready.contains("\"ready\""))
                val cutoff = twin.layerCutoffJson(1)
                assertTrue(cutoff.contains("\"inWindow\""))
            }

            // Closing TwinSession must preserve Arc<LivePrintPlan> on planHandle!
            val live = plan.queryLiveJson(gcode.size.toLong(), 10.0, 0.5, 1.0, "[]")
            assertTrue(live.contains("\"etaSource\""))
        }
    }
}
