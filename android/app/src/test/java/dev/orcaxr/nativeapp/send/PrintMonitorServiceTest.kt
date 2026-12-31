package dev.orcaxr.nativeapp.send

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PrintMonitorServiceTest {
    @Test
    fun progressSegmentsMergeToAtMostEightAndMapThroughActiveToolMap() {
        val heads = listOf(
            MonitorHeadTelemetry(0, 210.0, 210.0, "#FF0000", true, true),
            MonitorHeadTelemetry(1, 210.0, 210.0, "#00FF00", true, false),
            MonitorHeadTelemetry(2, 210.0, 210.0, "#0000FF", true, false),
            MonitorHeadTelemetry(3, 210.0, 210.0, "#FFFF00", true, false),
        )
        // 20 alternating buckets -> 20 distinct adjacent segments -> must merge greedily to <= 8
        val buckets = List(20) { it % 4 }
        val map = mapOf(0 to 3, 1 to 2, 2 to 1, 3 to 0)
        val segments = PrinterMonitorTelemetry.buildProgressSegments(
            buckets = buckets,
            heads = heads,
            activeToolMap = map,
            activePhysicalHead = 3,
        )
        assertTrue("Expected <= 8 merged segments, got ${segments.size}", segments.size <= 8)
        assertEquals(100, segments.sumOf { it.length })
    }

    @Test
    fun neutralBucketsAreSkippedAndBlackFilamentsAreBrightened() {
        val blackHead = listOf(MonitorHeadTelemetry(0, 210.0, 210.0, "#000000", true, true))
        val brightened = PrinterMonitorTelemetry.parseBrightenedColor("#000000")!!
        assertNotEquals(0xFF000000.toInt(), brightened)

        val segments = PrinterMonitorTelemetry.buildProgressSegments(
            buckets = listOf(-1, -1, 0, 0, -1),
            heads = blackHead,
            activeToolMap = emptyMap(),
            activePhysicalHead = 0,
        )
        assertEquals(1, segments.size)
        assertEquals(brightened, segments[0].colorArgb)
        assertEquals(10, segments[0].length)
    }

    @Test
    fun parseStatusJsonHandlesValidAndMalformedReplies() {
        val json = """
            {"result":{"status":{
                "print_stats":{"state":"printing","filename":"u1.gcode","print_duration":120.0,"info":{"current_layer":4,"total_layer":40}},
                "virtual_sdcard":{"progress":0.2},
                "extruder":{"temperature":210.0,"target":210.0},
                "heater_bed":{"temperature":60.0,"target":60.0}
            }}}
        """.trimIndent()
        val parsed = PrinterMonitorTelemetry.parseStatusJson(json, fetchedAtMs = 5000L)!!
        assertEquals("printing", parsed.state)
        assertEquals("u1.gcode", parsed.filename)
        assertEquals(20, parsed.progressPercent)
        assertEquals(4, parsed.currentLayer)
        assertEquals(40, parsed.totalLayers)
        assertEquals(480L, parsed.estimatedRemainingS)

        assertNull(PrinterMonitorTelemetry.parseStatusJson("{}"))
        assertNull(PrinterMonitorTelemetry.parseStatusJson("not-json"))
    }
}
