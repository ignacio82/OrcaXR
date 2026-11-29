package dev.orcaxr.nativeapp.xr

import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.core.ProjectRevision
import dev.orcaxr.core.TabletopPlateSnapshot
import dev.orcaxr.core.TabletopVolumeMesh
import dev.orcaxr.core.WorkspaceBed
import dev.orcaxr.nativeapp.xr.ui.TabletopMeshBuilder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteOrder

class TabletopMeshBuilderTest {
    private val identity = ProjectIntents.Transform(
        translationMm = listOf(0.0, 0.0, 0.0),
        rotation = listOf(0.0, 0.0, 0.0, 1.0),
        scale = listOf(1.0, 1.0, 1.0),
    )

    private val revision = ProjectRevision(1L, "hash", "assets")

    private fun unitCubeMm(sizeMm: Float = 100f): Pair<FloatArray, IntArray> {
        val h = sizeMm * 0.5f
        val xyz = floatArrayOf(
            -h, -h, 0f,
            h, -h, 0f,
            h, h, 0f,
            -h, h, 0f,
            -h, -h, sizeMm,
            h, -h, sizeMm,
            h, h, sizeMm,
            -h, h, sizeMm,
        )
        val idx = intArrayOf(
            0, 2, 1, 0, 3, 2,
            4, 5, 6, 4, 6, 7,
            0, 1, 5, 0, 5, 4,
            3, 7, 6, 3, 6, 2,
            0, 4, 7, 0, 7, 3,
            1, 2, 6, 1, 6, 5,
        )
        return xyz to idx
    }

    @Test
    fun buildsOneToOneMetricChunksAndWireframeCage() {
        val (xyz, idx) = unitCubeMm(100f)
        val snapshot = TabletopPlateSnapshot(
            plateId = "plate-1",
            revision = revision,
            bed = WorkspaceBed(widthMm = 200.0, depthMm = 200.0, printableHeightMm = 250.0),
            volumes = listOf(
                TabletopVolumeMesh(
                    volumeId = "vol-1",
                    assetId = "asset-1",
                    xyzMm = xyz,
                    indices = idx,
                    colorHex = "#2DD4BF",
                    instanceTransform = ProjectIntents.Transform(
                        translationMm = listOf(100.0, 100.0, 0.0),
                        rotation = listOf(0.0, 0.0, 0.0, 1.0),
                        scale = listOf(1.0, 1.0, 1.0),
                    ),
                    volumeTransform = identity,
                    role = ProjectIntents.VolumeRoleName.Model,
                ),
            ),
            originalTriangles = 12L,
            decimated = false,
        )

        val built = TabletopMeshBuilder.build(snapshot)
        assertEquals(12, built.modelTriangles)
        assertTrue("Expected wireframe cage + bed slab + grid triangles", built.cageTriangles >= 156)
        assertEquals(built.modelTriangles + built.cageTriangles, built.totalTriangles)
        assertTrue(built.totalTriangles <= TabletopMeshBuilder.MAX_TOTAL_TRIANGLES)
        assertEquals(0, built.flippedVolumeCount)
        assertFalse(built.decimated)
        assertEquals(1, built.chunks.size)

        // Chunk bounds must reflect 1:1 physical metres (0.200 m width/depth + 0.8 mm ribbon, 0.250 m height)
        val chunk = built.chunks.single()
        assertEquals(built.totalTriangles, chunk.facetCount)
        assertEquals(0.2008f, chunk.halfExtent[0] * 2f, 0.002f)
        assertEquals(0.2008f, chunk.halfExtent[2] * 2f, 0.002f)
        assertEquals(0.252f, chunk.halfExtent[1] * 2f, 0.003f)
    }

    @Test
    fun flipsWindingForNegativeDeterminantMirrorTransform() {
        // Single upward-facing (+Z) triangle in Z-up mm
        val xyz = floatArrayOf(
            0f, 0f, 10f,
            10f, 0f, 10f,
            0f, 10f, 10f,
        )
        val idx = intArrayOf(0, 1, 2)
        val mirrored = ProjectIntents.Transform(
            translationMm = listOf(100.0, 100.0, 0.0),
            rotation = listOf(0.0, 0.0, 0.0, 1.0),
            scale = listOf(-1.0, 1.0, 1.0),
        )
        val snapshot = TabletopPlateSnapshot(
            plateId = "plate-mirror",
            revision = revision,
            bed = WorkspaceBed(widthMm = 200.0, depthMm = 200.0, printableHeightMm = 200.0),
            volumes = listOf(
                TabletopVolumeMesh(
                    volumeId = "vol-mirrored",
                    assetId = "asset-mirror",
                    xyzMm = xyz,
                    indices = idx,
                    colorHex = null,
                    instanceTransform = mirrored,
                    volumeTransform = identity,
                    role = ProjectIntents.VolumeRoleName.Model,
                ),
            ),
            originalTriangles = 1L,
            decimated = false,
        )

        val built = TabletopMeshBuilder.build(snapshot)
        assertEquals(1, built.flippedVolumeCount)
        assertEquals(1, built.modelTriangles)

        // Check first triangle in chunk 0 (Y-up metres: (x*0.001, z*0.001, -y*0.001)).
        // Because winding was flipped (a, c, b), its Y-up normal must remain +Y (upward).
        val pos = built.chunks.first().positions.duplicate().order(ByteOrder.LITTLE_ENDIAN)
        val ax = pos.getFloat(0); val ay = pos.getFloat(4); val az = pos.getFloat(8)
        val bx = pos.getFloat(12); val by = pos.getFloat(16); val bz = pos.getFloat(20)
        val cx = pos.getFloat(24); val cy = pos.getFloat(28); val cz = pos.getFloat(32)
        val abx = bx - ax; val aby = by - ay; val abz = bz - az
        val acx = cx - ax; val acy = cy - ay; val acz = cz - az
        val ny = abz * acx - abx * acz
        assertTrue("Expected flipped triangle normal to point +Y (upward), got ny=$ny", ny > 0f)
    }

    @Test
    fun enforcesHardTriangleBudgetCap() {
        val triCount = 70_000
        val xyz = FloatArray(triCount * 3 * 3) { (it % 10).toFloat() }
        val idx = IntArray(triCount * 3) { it }
        val snapshot = TabletopPlateSnapshot(
            plateId = "plate-dense",
            revision = revision,
            bed = WorkspaceBed(widthMm = 250.0, depthMm = 250.0, printableHeightMm = 250.0),
            volumes = listOf(
                TabletopVolumeMesh(
                    volumeId = "vol-dense",
                    assetId = "asset-dense",
                    xyzMm = xyz,
                    indices = idx,
                    colorHex = "#FF8800",
                    instanceTransform = identity,
                    volumeTransform = identity,
                    role = ProjectIntents.VolumeRoleName.Model,
                ),
            ),
            originalTriangles = triCount.toLong(),
            decimated = false,
        )

        val built = TabletopMeshBuilder.build(snapshot)
        assertTrue("Model triangles exceeded 75% budget: ${built.modelTriangles}", built.modelTriangles <= TabletopMeshBuilder.MODEL_TRIANGLE_BUDGET)
        assertTrue("Cage triangles exceeded 25% budget: ${built.cageTriangles}", built.cageTriangles <= TabletopMeshBuilder.CAGE_TRIANGLE_BUDGET)
        assertTrue("Total triangles exceeded 65_536 cap: ${built.totalTriangles}", built.totalTriangles <= TabletopMeshBuilder.MAX_TOTAL_TRIANGLES)
        assertTrue(built.decimated)
        assertEquals(built.totalTriangles, built.chunks.sumOf { it.facetCount })
    }
}
