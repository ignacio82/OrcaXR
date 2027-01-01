package dev.orcaxr.renderer.filament

import dev.orcaxr.renderer.LiveTwinLayout
import dev.orcaxr.renderer.PickRay
import dev.orcaxr.renderer.Point3
import dev.orcaxr.renderer.liveTwinSheetProjectionOffset
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FilamentLiveTwinLayerTest {
    @Test
    fun bedTransformAndInverseRayRoundTrip() {
        val tx = LiveTwinBedTransform(bedCenterXMm = 135f, bedCenterYMm = 135f)
        val world = FloatArray(3)
        // Printer (185, 115, 20) -> world (+0.050, +0.020, +0.020)
        tx.printerMmToWorldMeters(185f, 115f, 20f, world)
        assertEquals(0.050f, world[0], 1e-5f)
        assertEquals(0.020f, world[1], 1e-5f)
        assertEquals(0.020f, world[2], 1e-5f)

        // World ray straight down from (0.050, 0.100, 0.020) with dir (0, -1, 0)
        val (originMm, dirMm) = tx.worldRayToPrinterMm(
            PickRay(Point3(0.050, 0.100, 0.020), Point3(0.0, -1.0, 0.0)),
        )
        assertEquals(185f, originMm[0], 1e-3f)
        assertEquals(115f, originMm[1], 1e-3f)
        assertEquals(100f, originMm[2], 1e-3f)
        assertEquals(0f, dirMm[0], 1e-5f)
        assertEquals(0f, dirMm[1], 1e-5f)
        assertEquals(-1f, dirMm[2], 1e-5f)
    }

    @Test
    fun ribbonAndGhostExclusionMaskingPreservesAlreadyPrintedPlastic() {
        val exclusion = LiveTwinExclusionState()
        // Object 1 excluded at stop layer 2; Object 2 excluded with unknown stop layer (0).
        exclusion.setExcluded(1, true, stopLayer = 2)
        exclusion.setExcluded(2, true, stopLayer = 0)
        assertTrue(exclusion.isExcluded(1))
        assertTrue(exclusion.isExcluded(2))
        assertFalse(exclusion.isExcluded(0))
        assertTrue(exclusion.hasAnyUnknownStopLayer())

        // 3 ribbon segments (18 indices each):
        // seg 0: obj 1, layer 2 (<= stopLayer -> kept visible)
        // seg 1: obj 1, layer 3 (> stopLayer -> masked to 0)
        // seg 2: obj 2, layer 4 (stopLayer == 0 -> kept visible in ribbon; hatched cage drawn over prism)
        val stride = LiveTwinLayout.RIBBON_INDICES_PER_SEGMENT
        val origRibbon = ShortArray(3 * stride) { (it + 1).toShort() }
        val outRibbon = ShortArray(origRibbon.size)
        LiveTwinMath.maskRibbonIndices(
            originalIndices = origRibbon,
            segmentObjectIds = byteArrayOf(1, 1, 2),
            segmentLayers = intArrayOf(2, 3, 4),
            exclusion = exclusion,
            outIndices = outRibbon,
        )
        assertEquals(1.toShort(), outRibbon[0])
        for (i in stride until 2 * stride) {
            assertEquals("seg 1 above stopLayer must become degenerate (0,0,0)", 0.toShort(), outRibbon[i])
        }
        assertEquals((2 * stride + 1).toShort(), outRibbon[2 * stride])

        // Ghost line index pairs:
        // pair 0 (0,1): obj 1, z = 0.4 mm <= layer 2 (0.4 mm) -> kept
        // pair 1 (2,3): obj 1, z = 0.6 mm > layer 2 (0.4 mm) -> masked to (0, 0)
        // pair 2 (4,5): obj 2, stopLayer == 0 -> masked to (0, 0)
        val origGhost = intArrayOf(0, 1, 2, 3, 4, 5)
        val outGhost = IntArray(6)
        LiveTwinMath.maskGhostLineIndices(
            originalIndices = origGhost,
            vertexObjectIds = byteArrayOf(1, 1, 1, 1, 2, 2),
            vertexZMm = floatArrayOf(0.4f, 0.4f, 0.6f, 0.6f, 0.2f, 0.2f),
            layerZMm = floatArrayOf(0.2f, 0.4f, 0.6f),
            exclusion = exclusion,
            outIndices = outGhost,
        )
        assertEquals(0, outGhost[0]); assertEquals(1, outGhost[1])
        assertEquals(0, outGhost[2]); assertEquals(0, outGhost[3])
        assertEquals(0, outGhost[4]); assertEquals(0, outGhost[5])
    }

    @Test
    fun heatHaloOpacityFramePacingAndSheetOffset() {
        assertEquals(0f, LiveTwinMath.heatHaloOpacity(40f), 1e-5f)
        assertEquals(0.75f, LiveTwinMath.heatHaloOpacity(250f), 1e-5f)
        assertTrue(LiveTwinMath.heatHaloOpacity(145f) in 0.45f..0.55f)

        assertTrue(LiveTwinMath.shouldThrottleFrame(false, 1_000_000_000L, 1_016_000_000L))
        assertFalse(LiveTwinMath.shouldThrottleFrame(false, 1_000_000_000L, 1_034_000_000L))
        assertFalse(LiveTwinMath.shouldThrottleFrame(true, 1_000_000_000L, 1_005_000_000L))

        assertEquals(0.0, liveTwinSheetProjectionOffset(0.0), 1e-6)
        assertEquals(0.25, liveTwinSheetProjectionOffset(0.5), 1e-6)
        assertEquals(0.35, liveTwinSheetProjectionOffset(0.9), 1e-6)
    }
}
