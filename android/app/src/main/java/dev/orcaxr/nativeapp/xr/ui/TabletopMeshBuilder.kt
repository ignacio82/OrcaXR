package dev.orcaxr.nativeapp.xr.ui

import dev.orcaxr.core.TabletopPlateSnapshot
import dev.orcaxr.renderer.MeshChunk
import dev.orcaxr.renderer.MeshPacking
import dev.orcaxr.renderer.ModelTransform
import dev.orcaxr.renderer.Point3
import dev.orcaxr.renderer.TriangleMesh
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

/** Result of packing an active build plate and its wireframe cage into SceneCore-ready 1:1 metre chunks. */
data class TabletopBuildResult(
    val chunks: List<MeshChunk>,
    val modelTriangles: Int,
    val cageTriangles: Int,
    val totalTriangles: Int,
    val originalTriangles: Long,
    val decimated: Boolean,
    val bedWidthMm: Double,
    val bedDepthMm: Double,
    val bedHeightMm: Double,
    val flippedVolumeCount: Int,
)

/**
 * Pure-JVM builder for 1:1 physical-scale Android XR Tabletop Preview geometry.
 *
 * - Enforces a strict `<= 65_536` total triangle cap (`75%` models = `49_152`, `25%` build-volume cage = `16_384`).
 * - Bakes canonical instance + volume transforms into Z-up millimetre world coordinates centered on the bed.
 * - Detects negative-determinant mirror transforms (`det < 0`) and reverses triangle winding `(a, c, b)`
 *   so normals and backface culling stay outward-facing under uniform non-negative SceneCore `MeshEntity` scale.
 * - Generates `0.8 mm` solid wireframe ribbons around the build volume plus a subtle bed slab and 50 mm grid.
 * - Packs into `MeshPacking.FACETS_PER_CHUNK` (`16_384`) Y-up metre `MeshChunk`s via `:renderer-api`.
 */
object TabletopMeshBuilder {
    const val MAX_TOTAL_TRIANGLES = 65_536
    const val MODEL_TRIANGLE_BUDGET = 49_152 // 75% of 65_536
    const val CAGE_TRIANGLE_BUDGET = MAX_TOTAL_TRIANGLES - MODEL_TRIANGLE_BUDGET // 25% = 16_384
    const val WIREFRAME_RIBBON_THICKNESS_MM = 0.8f
    const val DEFAULT_BED_HEIGHT_MM = 250.0
    private const val GRID_STEP_MM = 50.0
    private const val GRID_RIBBON_THICKNESS_MM = 0.5f
    private const val PLATE_SLAB_THICKNESS_MM = 1.6f

    private val LIGHT = Point3(0.4, -0.55, 0.75).normalized()
    private const val AMBIENT = 0.38
    private const val DIFFUSE = 0.62

    private const val DEFAULT_MODEL_COLOR = 0xFF9AC5E8.toInt()
    private const val CAGE_EDGE_COLOR = 0xFF56E0C6.toInt()
    private const val BED_GRID_COLOR = 0xFF3E5A68.toInt()
    private const val BED_SLAB_COLOR = 0xFF1F2B34.toInt()

    fun build(snapshot: TabletopPlateSnapshot): TabletopBuildResult {
        val bedW = snapshot.bed.widthMm.coerceAtLeast(10.0)
        val bedD = snapshot.bed.depthMm.coerceAtLeast(10.0)
        val bedH = (snapshot.bed.printableHeightMm ?: DEFAULT_BED_HEIGHT_MM).coerceAtLeast(10.0)
        val centerX = snapshot.bed.areaMm.xMin + bedW * 0.5
        val centerY = snapshot.bed.areaMm.yMin + bedD * 0.5

        val rawModelTriangles = snapshot.volumes.sumOf { it.indices.size / 3 }
        val mustStride = rawModelTriangles > MODEL_TRIANGLE_BUDGET
        val strideRatio = if (mustStride && rawModelTriangles > 0) {
            MODEL_TRIANGLE_BUDGET.toDouble() / rawModelTriangles.toDouble()
        } else {
            1.0
        }

        val xyzList = FloatArrayBuilder()
        val idxList = IntArrayBuilder()
        val colList = IntArrayBuilder()

        var modelTriangles = 0
        var flippedVolumes = 0

        for (vol in snapshot.volumes) {
            val triCount = vol.indices.size / 3
            val vertCount = vol.xyzMm.size / 3
            if (triCount <= 0 || vertCount < 3) continue
            val remainingBudget = MODEL_TRIANGLE_BUDGET - modelTriangles
            if (remainingBudget <= 0) break

            val world = ModelTransform.fromCanonical(vol.instanceTransform) * ModelTransform.fromCanonical(vol.volumeTransform)
            val det = determinant3x3(world)
            val flipped = det < 0.0
            if (flipped) flippedVolumes += 1

            val baseColor = parseHexColor(vol.colorHex) ?: DEFAULT_MODEL_COLOR

            // Bake transformed vertices in Z-up mm centered on the bed.
            val baseVertex = xyzList.size / 3
            val transformed = FloatArray(vertCount * 3)
            for (v in 0 until vertCount) {
                val p = world.point(
                    Point3(
                        vol.xyzMm[v * 3].toDouble(),
                        vol.xyzMm[v * 3 + 1].toDouble(),
                        vol.xyzMm[v * 3 + 2].toDouble(),
                    ),
                )
                transformed[v * 3] = (p.x - centerX).toFloat()
                transformed[v * 3 + 1] = (p.y - centerY).toFloat()
                transformed[v * 3 + 2] = p.z.toFloat()
            }
            xyzList.addAll(transformed)

            val targetCount = if (mustStride) {
                min(remainingBudget, max(1, floor(triCount * strideRatio).toInt()))
            } else {
                min(remainingBudget, triCount)
            }
            val step = if (targetCount < triCount) triCount.toDouble() / targetCount.toDouble() else 1.0

            var emitted = 0
            while (emitted < targetCount) {
                val srcTri = min(triCount - 1, floor(emitted * step).toInt())
                val a = vol.indices[srcTri * 3]
                val b0 = vol.indices[srcTri * 3 + 1]
                val c0 = vol.indices[srcTri * 3 + 2]
                if (a in 0 until vertCount && b0 in 0 until vertCount && c0 in 0 until vertCount) {
                    val b = if (flipped) c0 else b0
                    val c = if (flipped) b0 else c0
                    idxList.add(baseVertex + a)
                    idxList.add(baseVertex + b)
                    idxList.add(baseVertex + c)
                    colList.add(shadeColor(baseColor, transformed, a, b, c))
                    modelTriangles += 1
                }
                emitted += 1
            }
        }

        val cageBefore = idxList.size / 3
        appendBuildPlateAndCage(
            xyz = xyzList,
            idx = idxList,
            col = colList,
            widthMm = bedW.toFloat(),
            depthMm = bedD.toFloat(),
            heightMm = bedH.toFloat(),
            maxTriangles = min(CAGE_TRIANGLE_BUDGET, MAX_TOTAL_TRIANGLES - modelTriangles),
        )
        val cageTriangles = (idxList.size / 3) - cageBefore
        val totalTriangles = idxList.size / 3

        val chunks = if (totalTriangles > 0) {
            val mesh = TriangleMesh.copyOf(
                id = "tabletop:${snapshot.plateId ?: "empty"}:${snapshot.revision.revision}",
                xyz = xyzList.toFloatArray(),
                indices = idxList.toIntArray(),
                colors = colList.toIntArray(),
            )
            val list = ArrayList<MeshChunk>(ceil(mesh.facetCount / MeshPacking.FACETS_PER_CHUNK.toDouble()).toInt())
            var first = 0
            while (first < mesh.facetCount) {
                val chunk = MeshPacking.chunk(mesh, first)
                list += chunk
                first += chunk.facetCount
            }
            list
        } else {
            emptyList()
        }

        return TabletopBuildResult(
            chunks = chunks,
            modelTriangles = modelTriangles,
            cageTriangles = cageTriangles,
            totalTriangles = totalTriangles,
            originalTriangles = snapshot.originalTriangles,
            decimated = snapshot.decimated || mustStride,
            bedWidthMm = bedW,
            bedDepthMm = bedD,
            bedHeightMm = bedH,
            flippedVolumeCount = flippedVolumes,
        )
    }

    internal fun determinant3x3(transform: ModelTransform): Double {
        val ex = transform.vector(Point3(1.0, 0.0, 0.0))
        val ey = transform.vector(Point3(0.0, 1.0, 0.0))
        val ez = transform.vector(Point3(0.0, 0.0, 1.0))
        return ex.cross(ey).dot(ez)
    }

    private fun appendBuildPlateAndCage(
        xyz: FloatArrayBuilder,
        idx: IntArrayBuilder,
        col: IntArrayBuilder,
        widthMm: Float,
        depthMm: Float,
        heightMm: Float,
        maxTriangles: Int,
    ) {
        if (maxTriangles < 12) return
        val halfW = widthMm * 0.5f
        val halfD = depthMm * 0.5f
        val r = WIREFRAME_RIBBON_THICKNESS_MM * 0.5f
        var budget = maxTriangles

        fun addBox(x0: Float, y0: Float, z0: Float, x1: Float, y1: Float, z1: Float, color: Int) {
            if (budget < 12) return
            val base = xyz.size / 3
            val corners = floatArrayOf(
                x0, y0, z0, // 0
                x1, y0, z0, // 1
                x1, y1, z0, // 2
                x0, y1, z0, // 3
                x0, y0, z1, // 4
                x1, y0, z1, // 5
                x1, y1, z1, // 6
                x0, y1, z1, // 7
            )
            xyz.addAll(corners)
            val faces = intArrayOf(
                // Bottom (-Z)
                0, 2, 1, 0, 3, 2,
                // Top (+Z)
                4, 5, 6, 4, 6, 7,
                // Front (-Y)
                0, 1, 5, 0, 5, 4,
                // Back (+Y)
                3, 7, 6, 3, 6, 2,
                // Left (-X)
                0, 4, 7, 0, 7, 3,
                // Right (+X)
                1, 2, 6, 1, 6, 5,
            )
            for (t in 0 until 12) {
                val a = faces[t * 3]
                val b = faces[t * 3 + 1]
                val c = faces[t * 3 + 2]
                idx.add(base + a)
                idx.add(base + b)
                idx.add(base + c)
                col.add(shadeColor(color, corners, a, b, c))
            }
            budget -= 12
        }

        // Thin dark bed slab under z = 0 mm
        addBox(-halfW, -halfD, -PLATE_SLAB_THICKNESS_MM, halfW, halfD, 0f, BED_SLAB_COLOR)

        // 12 wireframe cage ribbons (0.8 mm cross-section) around the full build volume
        // Bottom rectangle (z = 0)
        addBox(-halfW - r, -halfD - r, -r, halfW + r, -halfD + r, r, CAGE_EDGE_COLOR)
        addBox(-halfW - r, halfD - r, -r, halfW + r, halfD + r, r, CAGE_EDGE_COLOR)
        addBox(-halfW - r, -halfD - r, -r, -halfW + r, halfD + r, r, CAGE_EDGE_COLOR)
        addBox(halfW - r, -halfD - r, -r, halfW + r, halfD + r, r, CAGE_EDGE_COLOR)

        // Top rectangle (z = heightMm)
        addBox(-halfW - r, -halfD - r, heightMm - r, halfW + r, -halfD + r, heightMm + r, CAGE_EDGE_COLOR)
        addBox(-halfW - r, halfD - r, heightMm - r, halfW + r, halfD + r, heightMm + r, CAGE_EDGE_COLOR)
        addBox(-halfW - r, -halfD - r, heightMm - r, -halfW + r, halfD + r, heightMm + r, CAGE_EDGE_COLOR)
        addBox(halfW - r, -halfD - r, heightMm - r, halfW + r, halfD + r, heightMm + r, CAGE_EDGE_COLOR)

        // 4 vertical corner posts
        addBox(-halfW - r, -halfD - r, 0f, -halfW + r, -halfD + r, heightMm, CAGE_EDGE_COLOR)
        addBox(halfW - r, -halfD - r, 0f, halfW + r, -halfD + r, heightMm, CAGE_EDGE_COLOR)
        addBox(-halfW - r, halfD - r, 0f, -halfW + r, halfD + r, heightMm, CAGE_EDGE_COLOR)
        addBox(halfW - r, halfD - r, 0f, halfW + r, halfD + r, heightMm, CAGE_EDGE_COLOR)

        // Subtle 50 mm bed grid ribbons at z = 0..0.35 mm
        val gr = GRID_RIBBON_THICKNESS_MM * 0.5f
        val xLines = (widthMm / GRID_STEP_MM).toInt()
        for (i in 1 until xLines) {
            val x = -halfW + (i * GRID_STEP_MM).toFloat()
            if (x >= halfW - r) break
            addBox(x - gr, -halfD, 0f, x + gr, halfD, 0.35f, BED_GRID_COLOR)
        }
        val yLines = (depthMm / GRID_STEP_MM).toInt()
        for (i in 1 until yLines) {
            val y = -halfD + (i * GRID_STEP_MM).toFloat()
            if (y >= halfD - r) break
            addBox(-halfW, y - gr, 0f, halfW, y + gr, 0.35f, BED_GRID_COLOR)
        }
    }

    private fun shadeColor(argb: Int, xyz: FloatArray, a: Int, b: Int, c: Int): Int {
        val ax = xyz[a * 3].toDouble()
        val ay = xyz[a * 3 + 1].toDouble()
        val az = xyz[a * 3 + 2].toDouble()
        val abx = xyz[b * 3].toDouble() - ax
        val aby = xyz[b * 3 + 1].toDouble() - ay
        val abz = xyz[b * 3 + 2].toDouble() - az
        val acx = xyz[c * 3].toDouble() - ax
        val acy = xyz[c * 3 + 1].toDouble() - ay
        val acz = xyz[c * 3 + 2].toDouble() - az
        val nx = aby * acz - abz * acy
        val ny = abz * acx - abx * acz
        val nz = abx * acy - aby * acx
        val len = sqrt(nx * nx + ny * ny + nz * nz)
        val dot = if (len > 1e-12 && len.isFinite()) {
            max(0.0, (nx * LIGHT.x + ny * LIGHT.y + nz * LIGHT.z) / len)
        } else {
            0.0
        }
        val factor = AMBIENT + DIFFUSE * dot
        val alpha = (argb ushr 24) and 0xFF
        val r = (((argb ushr 16) and 0xFF) * factor).roundToInt().coerceIn(0, 255)
        val g = (((argb ushr 8) and 0xFF) * factor).roundToInt().coerceIn(0, 255)
        val bl = ((argb and 0xFF) * factor).roundToInt().coerceIn(0, 255)
        return (alpha shl 24) or (r shl 16) or (g shl 8) or bl
    }

    private fun parseHexColor(raw: String?): Int? {
        val hex = raw?.trim()?.removePrefix("#") ?: return null
        return when (hex.length) {
            6 -> hex.toLongOrNull(16)?.let { (0xFF000000L or it).toInt() }
            8 -> hex.toLongOrNull(16)?.toInt()
            else -> null
        }
    }

    private class FloatArrayBuilder(initialCapacity: Int = 1024) {
        private var data = FloatArray(initialCapacity)
        var size: Int = 0
            private set

        fun addAll(values: FloatArray) {
            ensure(size + values.size)
            values.copyInto(data, size)
            size += values.size
        }

        private fun ensure(needed: Int) {
            if (needed <= data.size) return
            var next = data.size * 2
            while (next < needed) next *= 2
            data = data.copyOf(next)
        }

        fun toFloatArray(): FloatArray = data.copyOf(size)
    }

    private class IntArrayBuilder(initialCapacity: Int = 1024) {
        private var data = IntArray(initialCapacity)
        var size: Int = 0
            private set

        fun add(value: Int) {
            ensure(size + 1)
            data[size++] = value
        }

        private fun ensure(needed: Int) {
            if (needed <= data.size) return
            var next = data.size * 2
            while (next < needed) next *= 2
            data = data.copyOf(next)
        }

        fun toIntArray(): IntArray = data.copyOf(size)
    }
}
