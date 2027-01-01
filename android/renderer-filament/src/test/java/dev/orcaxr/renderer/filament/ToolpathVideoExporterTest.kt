package dev.orcaxr.renderer.filament

import dev.orcaxr.renderer.LiveTwinLayout
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ToolpathVideoExporterTest {
    @Test
    fun portraitSizeSelectionPrefers1072x1344AndFallsBackTo720x896() {
        assertEquals(
            1072 to 1344,
            ToolpathVideoExportMath.selectPortraitSize { _, _ -> true },
        )
        assertEquals(
            720 to 896,
            ToolpathVideoExportMath.selectPortraitSize { w, h -> w <= 720 && h <= 896 },
        )
        assertNull(
            ToolpathVideoExportMath.selectPortraitSize { _, _ -> false },
        )
    }

    @Test
    fun growthFractionHoldsAtOneAfterGrowthWindow() {
        assertEquals(300, ToolpathVideoExportMath.totalFrames(30, 8f, 2f))
        assertEquals(0f, ToolpathVideoExportMath.growthFraction(0, 30, 8f), 1e-5f)
        assertEquals(0.5f, ToolpathVideoExportMath.growthFraction(120, 30, 8f), 1e-5f)
        assertEquals(1f, ToolpathVideoExportMath.growthFraction(240, 30, 8f), 1e-5f)
        assertEquals(1f, ToolpathVideoExportMath.growthFraction(299, 30, 8f), 1e-5f)
    }

    @Test
    fun visibleIndicesScaleMonotonicallyAcrossChunks() {
        val segs = intArrayOf(10, 20, 10)
        assertArrayEquals(
            intArrayOf(0, 0, 0),
            ToolpathVideoExportMath.visibleIndicesPerChunk(segs, 0f),
        )
        assertArrayEquals(
            intArrayOf(
                10 * LiveTwinLayout.RIBBON_INDICES_PER_SEGMENT,
                10 * LiveTwinLayout.RIBBON_INDICES_PER_SEGMENT,
                0,
            ),
            ToolpathVideoExportMath.visibleIndicesPerChunk(segs, 0.5f),
        )
        assertArrayEquals(
            intArrayOf(
                10 * LiveTwinLayout.RIBBON_INDICES_PER_SEGMENT,
                20 * LiveTwinLayout.RIBBON_INDICES_PER_SEGMENT,
                10 * LiveTwinLayout.RIBBON_INDICES_PER_SEGMENT,
            ),
            ToolpathVideoExportMath.visibleIndicesPerChunk(segs, 1f),
        )
    }
}
