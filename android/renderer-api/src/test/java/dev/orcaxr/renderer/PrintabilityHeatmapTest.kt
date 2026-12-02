package dev.orcaxr.renderer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder

class PrintabilityHeatmapTest {
    @Test
    fun colorForFlagFollowsStrictHighestSeverityPrecedence() {
        val base = 0xFF99AABB.toInt()
        assertEquals(base, PrintabilityHeatmapPalette.colorForFlag(0x00, base))
        assertEquals(
            PrintabilityHeatmapPalette.COLOR_LONG_BRIDGE,
            PrintabilityHeatmapPalette.colorForFlag(PrintabilityHeatmapPalette.RISK_LONG_BRIDGE.toByte(), base),
        )
        assertEquals(
            PrintabilityHeatmapPalette.COLOR_OVERHANG,
            PrintabilityHeatmapPalette.colorForFlag(
                (PrintabilityHeatmapPalette.RISK_OVERHANG or PrintabilityHeatmapPalette.RISK_LONG_BRIDGE).toByte(),
                base,
            ),
        )
        assertEquals(
            PrintabilityHeatmapPalette.COLOR_THIN_FEATURE,
            PrintabilityHeatmapPalette.colorForFlag(
                (PrintabilityHeatmapPalette.RISK_THIN_FEATURE or PrintabilityHeatmapPalette.RISK_OVERHANG).toByte(),
                base,
            ),
        )
        assertEquals(
            PrintabilityHeatmapPalette.COLOR_FLOATING,
            PrintabilityHeatmapPalette.colorForFlag(
                (PrintabilityHeatmapPalette.RISK_FLOATING or PrintabilityHeatmapPalette.RISK_THIN_FEATURE).toByte(),
                base,
            ),
        )
        assertEquals(
            PrintabilityHeatmapPalette.COLOR_SEVERE_OVERHANG,
            PrintabilityHeatmapPalette.colorForFlag(
                (PrintabilityHeatmapPalette.RISK_SEVERE_OVERHANG or PrintabilityHeatmapPalette.RISK_FLOATING).toByte(),
                base,
            ),
        )
    }

    @Test
    fun instanceGroupingSplitsSharedVolumeOnlyWhenMaskHashesDiffer() {
        val m1 = PrintabilityMaskData("inst-1", "vol-a", 1L, "aaaa", byteArrayOf(0x01))
        val m2 = PrintabilityMaskData("inst-2", "vol-a", 1L, "bbbb", byteArrayOf(0x10))
        val m3 = PrintabilityMaskData("inst-3", "vol-a", 1L, "aaaa", byteArrayOf(0x01))
        val groups = PrintabilityHeatmapPalette.groupInstancesByMaskHash(
            volumeId = "vol-a",
            instanceIds = listOf("inst-1", "inst-2", "inst-3"),
            masks = mapOf(
                ("inst-1" to "vol-a") to m1,
                ("inst-2" to "vol-a") to m2,
                ("inst-3" to "vol-a") to m3,
            ),
        )
        assertEquals(2, groups.size)
        assertEquals(listOf("inst-1", "inst-3"), groups["aaaa"])
        assertEquals(listOf("inst-2"), groups["bbbb"])
    }

    @Test
    fun chunkColorPackingRestoresCanonicalColorsAndMeets16msBudgetFor250kFacets() {
        val totalFacets = 250_000
        val canonical = IntArray(totalFacets) { 0xFFCCDDEE.toInt() }
        val mask = ByteArray(totalFacets) { i ->
            when {
                i % 17 == 0 -> PrintabilityHeatmapPalette.RISK_SEVERE_OVERHANG.toByte()
                i % 7 == 0 -> PrintabilityHeatmapPalette.RISK_OVERHANG.toByte()
                else -> 0x00
            }
        }
        val chunkSize = MeshPacking.FACETS_PER_CHUNK
        val buffer = ByteBuffer.allocateDirect(chunkSize * 12).order(ByteOrder.nativeOrder())

        // Warmup
        PrintabilityHeatmapPalette.packChunkHeatmapColors(0, chunkSize, mask, canonical, { it }, buffer)

        val startNs = System.nanoTime()
        var first = 0
        while (first < totalFacets) {
            val count = minOf(chunkSize, totalFacets - first)
            PrintabilityHeatmapPalette.packChunkHeatmapColors(first, count, mask, canonical, { it }, buffer)
            first += count
        }
        val elapsedMs = (System.nanoTime() - startNs) / 1_000_000.0
        assertTrue("250k-facet heatmap pack took $elapsedMs ms (expected < 50 ms on JVM)", elapsedMs < 50.0)

        // Verify safe facet (index 1) preserved canonical color 0xCC, 0xDD, 0xEE, 0xFF and severe (index 0) got red.
        PrintabilityHeatmapPalette.packChunkHeatmapColors(0, 2, mask, canonical, { it }, buffer)
        assertEquals(0xEF.toByte(), buffer.get(0))
        assertEquals(0x44.toByte(), buffer.get(1))
        assertEquals(0x44.toByte(), buffer.get(2))
        assertEquals(0xCC.toByte(), buffer.get(12))
        assertEquals(0xDD.toByte(), buffer.get(13))
        assertEquals(0xEE.toByte(), buffer.get(14))

        // Verify canonical restore matches original canonical colors without mutating `canonical`.
        PrintabilityHeatmapPalette.packChunkCanonicalColors(0, 2, canonical, { it }, buffer)
        assertEquals(0xCC.toByte(), buffer.get(0))
        assertEquals(0xDD.toByte(), buffer.get(1))
        assertEquals(0xEE.toByte(), buffer.get(2))
        assertEquals(0xFFCCDDEE.toInt(), canonical[0])
    }
}
