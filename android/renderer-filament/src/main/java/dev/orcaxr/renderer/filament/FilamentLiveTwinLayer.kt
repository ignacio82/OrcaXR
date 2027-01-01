package dev.orcaxr.renderer.filament

import android.os.Handler
import com.google.android.filament.Box
import com.google.android.filament.Engine
import com.google.android.filament.IndexBuffer
import com.google.android.filament.Material
import com.google.android.filament.MaterialInstance
import com.google.android.filament.RenderableManager
import com.google.android.filament.Scene
import com.google.android.filament.VertexBuffer
import dev.orcaxr.renderer.LiveTwinLayout
import dev.orcaxr.renderer.PickRay
import dev.orcaxr.renderer.Point3
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Collections
import java.util.IdentityHashMap
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Bed-centered Live Twin coordinate transform:
 * `M = Rx(-90°) * S(0.001) * T(-bedCenterXMm, -bedCenterYMm, 0)`
 * mapping G-code Z-up mm `(x, y, z)` to Filament Y-up meters
 * `(0.001 * (x - bedCenterXMm), 0.001 * z, -0.001 * (y - bedCenterYMm))`.
 */
data class LiveTwinBedTransform(
    val bedCenterXMm: Float = 135f,
    val bedCenterYMm: Float = 135f,
) {
    fun printerMmToWorldMeters(xMm: Float, yMm: Float, zMm: Float, out: FloatArray, offset: Int = 0) {
        out[offset] = (xMm - bedCenterXMm) * 0.001f
        out[offset + 1] = zMm * 0.001f
        out[offset + 2] = -(yMm - bedCenterYMm) * 0.001f
    }

    /** Transforms a Filament world-space ray (meters, Y-up) into G-code printer-mm (Z-up) with unit direction. */
    fun worldRayToPrinterMm(ray: PickRay): Pair<FloatArray, FloatArray> {
        val ox = (ray.origin.x * 1000.0 + bedCenterXMm).toFloat()
        val oy = (-ray.origin.z * 1000.0 + bedCenterYMm).toFloat()
        val oz = (ray.origin.y * 1000.0).toFloat()
        val dx = ray.direction.x.toFloat()
        val dy = (-ray.direction.z).toFloat()
        val dz = ray.direction.y.toFloat()
        val len = sqrt(dx * dx + dy * dy + dz * dz).coerceAtLeast(1e-6f)
        return floatArrayOf(ox, oy, oz) to floatArrayOf(dx / len, dy / len, dz / len)
    }

    fun printerMmToPoint3(xMm: Double, yMm: Double, zMm: Double): Point3 =
        Point3((xMm - bedCenterXMm) * 0.001, zMm * 0.001, -(yMm - bedCenterYMm) * 0.001)
}

/**
 * 128-bit excluded-object mask paired with per-object local stop layers
 * (`0` = unknown stop layer on mid-print attach).
 */
class LiveTwinExclusionState {
    var maskLo: Long = 0L
        private set
    var maskHi: Long = 0L
        private set
    private val stopLayers = IntArray(128)

    fun clear() {
        maskLo = 0L
        maskHi = 0L
        stopLayers.fill(0)
    }

    fun setExcluded(objectId: Int, excluded: Boolean, stopLayer: Int = 0) {
        if (objectId !in 0..127) return
        if (objectId < 64) {
            val bit = 1L shl objectId
            maskLo = if (excluded) maskLo or bit else maskLo and bit.inv()
        } else {
            val bit = 1L shl (objectId - 64)
            maskHi = if (excluded) maskHi or bit else maskHi and bit.inv()
        }
        stopLayers[objectId] = if (excluded) stopLayer.coerceAtLeast(0) else 0
    }

    fun isExcluded(objectId: Int): Boolean {
        if (objectId !in 0..127) return false
        return if (objectId < 64) {
            (maskLo and (1L shl objectId)) != 0L
        } else {
            (maskHi and (1L shl (objectId - 64))) != 0L
        }
    }

    fun stopLayer(objectId: Int): Int = if (objectId in 0..127) stopLayers[objectId] else 0

    fun hasAnyUnknownStopLayer(): Boolean {
        for (id in 0..127) {
            if (isExcluded(id) && stopLayers[id] == 0) return true
        }
        return false
    }
}

/** Pure-JVM helpers for OXTW dequantization, masking, heat-halo opacity, and frame pacing. */
object LiveTwinMath {
    const val GHOST_OPACITY = 0.18f
    const val SLICE_PLANE_OPACITY = 0.25f
    const val HATCHED_CAGE_OPACITY = 0.55f
    const val IDLE_2D_FRAME_INTERVAL_NS = 33_333_333L // ~30 fps

    fun heatHaloOpacity(tempC: Float): Float {
        if (!tempC.isFinite()) return 0f
        return ((tempC - 60f) / 170f).coerceIn(0f, 0.75f)
    }

    fun dequantizeMm(originMm: Float, q: Short, quantScale: Float): Float {
        val safeScale = if (quantScale.isFinite() && quantScale > 0f) quantScale else 100f
        return originMm + q.toFloat() / safeScale
    }

    /**
     * Masks ribbon `UINT16` triangle triples in-place on [outIndices] from [originalIndices]:
     * segments belonging to an excluded object with `stopLayer > 0` and `segmentLayer > stopLayer`
     * become degenerate triples `(0, 0, 0)` while keeping exact `indexCount` offsets intact.
     */
    fun maskRibbonIndices(
        originalIndices: ShortArray,
        segmentObjectIds: ByteArray,
        segmentLayers: IntArray,
        exclusion: LiveTwinExclusionState,
        outIndices: ShortArray,
    ) {
        val segCount = min(segmentObjectIds.size, segmentLayers.size)
        val stride = LiveTwinLayout.RIBBON_INDICES_PER_SEGMENT
        System.arraycopy(originalIndices, 0, outIndices, 0, originalIndices.size)
        for (s in 0 until segCount) {
            val objId = segmentObjectIds[s].toInt() and 0xFF
            if (objId >= 128 || !exclusion.isExcluded(objId)) continue
            val stopLayer = exclusion.stopLayer(objId)
            if (stopLayer > 0 && segmentLayers[s] > stopLayer) {
                val base = s * stride
                val end = min(base + stride, outIndices.size)
                for (i in base until end) outIndices[i] = 0
            }
        }
    }

    /**
     * Masks ghost `UINT32` line-segment index pairs in-place on [outIndices] from [originalIndices]:
     * pairs whose vertices belong to an excluded object with `stopLayer == 0` OR dequantized
     * `zMm > layerZMm[min(stopLayer, layerZMm.size) - 1]` become degenerate pairs `(0, 0)`.
     */
    fun maskGhostLineIndices(
        originalIndices: IntArray,
        vertexObjectIds: ByteArray,
        vertexZMm: FloatArray,
        layerZMm: FloatArray,
        exclusion: LiveTwinExclusionState,
        outIndices: IntArray,
    ) {
        System.arraycopy(originalIndices, 0, outIndices, 0, originalIndices.size)
        var i = 0
        while (i + 1 < outIndices.size) {
            val v0 = originalIndices[i]
            val v1 = originalIndices[i + 1]
            val objId = if (v1 in vertexObjectIds.indices) {
                vertexObjectIds[v1].toInt() and 0xFF
            } else if (v0 in vertexObjectIds.indices) {
                vertexObjectIds[v0].toInt() and 0xFF
            } else {
                LiveTwinLayout.UNASSIGNED_OBJECT_ID
            }
            if (objId < 128 && exclusion.isExcluded(objId)) {
                val stopLayer = exclusion.stopLayer(objId)
                val hide = if (stopLayer == 0) {
                    true
                } else {
                    val stopZ = if (layerZMm.isNotEmpty()) {
                        layerZMm[min(stopLayer, layerZMm.size) - 1]
                    } else {
                        0f
                    }
                    val vz = if (v1 in vertexZMm.indices) vertexZMm[v1] else 0f
                    vz > stopZ + 0.01f
                }
                if (hide) {
                    outIndices[i] = 0
                    outIndices[i + 1] = 0
                }
            }
            i += 2
        }
    }

    fun shouldThrottleFrame(isOrbitingOrXr: Boolean, lastRenderNs: Long, nowNs: Long): Boolean {
        if (isOrbitingOrXr || lastRenderNs <= 0L) return false
        return (nowNs - lastRenderNs) < IDLE_2D_FRAME_INTERVAL_NS
    }
}

/**
 * Filament GPU layer for the Live 3D Print Twin, owned by [FilamentScene].
 *
 * Uses only unmodified `opaque.mat` and `transparent.mat` (zero new shaders):
 * - Ribbons (`OXTW` `kind = 2`): `UBYTE4` sRGB with `a = 0` on `opaque.mat`.
 * - Ghost outline (`OXTW` `kind = 1`): `transparent.mat` (`opacity = 0.18`, `color.a = 0`).
 * - Target-layer slice plane: `transparent.mat` (`opacity = 0.25`, `color.a = 0`).
 * - Hatched unknown-stop-layer exclusion cages (`OXTW` `kind = 3`): `transparent.mat` (`opacity = 0.55`, `color.a = 0`).
 * - Nozzle heat halo disc: `transparent.mat` (`opacity = heatHaloOpacity(tempC)`, `color.a = 0`).
 * - Procedural 4-head toolhead proxies (docked vs active carriage; 1 carriage for single-head).
 */
class FilamentLiveTwinLayer(
    private val engine: Engine,
    private val scene: Scene,
    private val handler: Handler,
    private val opaque: Material,
    private val transparent: Material,
) {
    private class GhostMesh(
        val vertices: VertexBuffer,
        val indices: IndexBuffer,
        val entity: Int,
        val originalIndices: IntArray,
        val maskedIndices: IntArray,
        val vertexObjectIds: ByteArray,
        val vertexZMm: FloatArray,
        val indexCount: Int,
        val bytes: Long,
    )

    private class RibbonChunkGpu(
        val chunkId: Int,
        val vertices: VertexBuffer,
        val indices: IndexBuffer,
        val entity: Int,
        val originalIndices: ShortArray,
        val maskedIndices: ShortArray,
        val segmentObjectIds: ByteArray,
        val segmentLayers: IntArray,
        val indexCount: Int,
        val bytes: Long,
    )

    private class DynamicMesh(
        val vertices: VertexBuffer,
        val indices: IndexBuffer,
        val entity: Int,
        val indexCount: Int,
        val bytes: Long,
    )

    private data class PrismRecord(
        val vertices: FloatArray, // [x,y,z,...] in printer mm
        val indices: ShortArray,
        val triangleObjectIds: ByteArray,
    )

    private val pendingBuffers = Collections.newSetFromMap(IdentityHashMap<ByteBuffer, Boolean>())
    private val ribbonMaterial: MaterialInstance = opaque.createInstance().apply {
        setParameter("clipHeight", Float.MAX_VALUE)
        setParameter("opacity", 1f)
        setParameter("tint", 1f, 1f, 1f, 1f)
        setParameter("highlight", 0f, 0f, 0f, 0f)
        setParameter("colorBandCount", 0)
    }
    private val ghostMaterial: MaterialInstance = createTransparentInstance(LiveTwinMath.GHOST_OPACITY)
    private val slicePlaneMaterial: MaterialInstance = createTransparentInstance(LiveTwinMath.SLICE_PLANE_OPACITY)
    private val cageMaterial: MaterialInstance = createTransparentInstance(LiveTwinMath.HATCHED_CAGE_OPACITY)
    private val heatHaloMaterial: MaterialInstance = createTransparentInstance(0f)
    private val proxyMaterial: MaterialInstance = opaque.createInstance().apply {
        setParameter("clipHeight", Float.MAX_VALUE)
        setParameter("opacity", 1f)
        setParameter("tint", 1f, 1f, 1f, 1f)
        setParameter("highlight", 0f, 0f, 0f, 0f)
        setParameter("colorBandCount", 0)
    }

    var transform: LiveTwinBedTransform = LiveTwinBedTransform()
        private set
    val exclusion = LiveTwinExclusionState()
    private var layerZMm: FloatArray = FloatArray(0)
    private var ghost: GhostMesh? = null
    private val chunks = LinkedHashMap<Int, RibbonChunkGpu>()
    private var prismData: PrismRecord? = null
    private var hatchedCage: DynamicMesh? = null
    private var slicePlane: DynamicMesh? = null
    private var heatHalo: DynamicMesh? = null
    private val headProxies = ArrayList<DynamicMesh>()
    private var activeHeadCount = 1
    private var activeHeadIndex = 0
    private var visible = false

    val gpuBytes: Long
        get() = (ghost?.bytes ?: 0L) +
            chunks.values.sumOf { it.bytes } +
            (hatchedCage?.bytes ?: 0L) +
            (slicePlane?.bytes ?: 0L) +
            (heatHalo?.bytes ?: 0L) +
            headProxies.sumOf { it.bytes }

    val activeChunkCount: Int get() = chunks.size

    private fun createTransparentInstance(opacity: Float): MaterialInstance =
        transparent.createInstance().apply {
            setParameter("clipHeight", Float.MAX_VALUE)
            setParameter("opacity", opacity)
            setParameter("tint", 1f, 1f, 1f, 1f)
            setParameter("highlight", 0f, 0f, 0f, 0f)
            setParameter("colorBandCount", 0)
        }

    fun setBedCenter(centerXMm: Float, centerYMm: Float) {
        transform = LiveTwinBedTransform(centerXMm, centerYMm)
    }

    fun setLayerZMm(zMm: FloatArray) {
        layerZMm = zMm.copyOf()
    }

    fun setVisible(show: Boolean) {
        if (visible == show) return
        visible = show
        ghost?.let { toggleEntity(it.entity, show) }
        chunks.values.forEach { toggleEntity(it.entity, show) }
        hatchedCage?.let { toggleEntity(it.entity, show) }
        slicePlane?.let { toggleEntity(it.entity, show) }
        heatHalo?.let { toggleEntity(it.entity, show) }
        headProxies.forEach { toggleEntity(it.entity, show) }
    }

    private fun toggleEntity(entity: Int, attach: Boolean) {
        if (attach) scene.addEntity(entity) else scene.removeEntity(entity)
    }

    fun uploadGhostPacket(packet: ByteBuffer) {
        destroyGhost()
        val header = LiveTwinLayout.readHeader(packet)
        require(header.kind == LiveTwinLayout.KIND_GHOST_LINES) { "Expected ghost_lines OXTW packet" }
        if (header.vertexCount == 0 || header.indexCount == 0) return

        val dup = packet.duplicate().order(ByteOrder.LITTLE_ENDIAN)
        val base = dup.position() + LiveTwinLayout.HEADER_BYTES
        val vCount = header.vertexCount
        val iCount = header.indexCount
        val positions = direct(vCount * 12)
        val colors = direct(vCount * 4)
        val objIds = ByteArray(vCount)
        val zMmArr = FloatArray(vCount)
        val worldPt = FloatArray(3)
        var minX = Float.POSITIVE_INFINITY; var minY = Float.POSITIVE_INFINITY; var minZ = Float.POSITIVE_INFINITY
        var maxX = Float.NEGATIVE_INFINITY; var maxY = Float.NEGATIVE_INFINITY; var maxZ = Float.NEGATIVE_INFINITY

        for (v in 0 until vCount) {
            val off = base + v * LiveTwinLayout.GHOST_VERTEX_STRIDE
            val qx = dup.getShort(off)
            val qy = dup.getShort(off + 2)
            val qz = dup.getShort(off + 4)
            val flags = dup.getShort(off + 6).toInt() and 0xFFFF
            val xMm = LiveTwinMath.dequantizeMm(header.originXMm, qx, header.quantScale)
            val yMm = LiveTwinMath.dequantizeMm(header.originYMm, qy, header.quantScale)
            val zMm = LiveTwinMath.dequantizeMm(header.originZMm, qz, header.quantScale)
            zMmArr[v] = zMm
            objIds[v] = ((flags ushr LiveTwinLayout.GHOST_OBJECT_ID_SHIFT) and LiveTwinLayout.GHOST_OBJECT_ID_MASK).toByte()
            transform.printerMmToWorldMeters(xMm, yMm, zMm, worldPt)
            positions.putFloat(worldPt[0]).putFloat(worldPt[1]).putFloat(worldPt[2])
            if (worldPt[0] < minX) minX = worldPt[0]; if (worldPt[0] > maxX) maxX = worldPt[0]
            if (worldPt[1] < minY) minY = worldPt[1]; if (worldPt[1] > maxY) maxY = worldPt[1]
            if (worldPt[2] < minZ) minZ = worldPt[2]; if (worldPt[2] > maxZ) maxZ = worldPt[2]
            // Straight neutral cool-gray ghost color with a = 0 for unmodified transparent.mat.
            colors.put(200.toByte()).put(212.toByte()).put(224.toByte()).put(0.toByte())
        }
        positions.flip(); colors.flip()

        val idxBase = base + vCount * LiveTwinLayout.GHOST_VERTEX_STRIDE
        val origIdx = IntArray(iCount) { dup.getInt(idxBase + it * 4) }
        val maskedIdx = IntArray(iCount)
        LiveTwinMath.maskGhostLineIndices(origIdx, objIds, zMmArr, layerZMm, exclusion, maskedIdx)
        val idxBuf = direct(iCount * 4)
        for (idx in maskedIdx) idxBuf.putInt(idx)
        idxBuf.flip()

        val vb = VertexBuffer.Builder().bufferCount(2).vertexCount(vCount)
            .attribute(VertexBuffer.VertexAttribute.POSITION, 0, VertexBuffer.AttributeType.FLOAT3, 0, 12)
            .attribute(VertexBuffer.VertexAttribute.COLOR, 1, VertexBuffer.AttributeType.UBYTE4, 0, 4)
            .normalized(VertexBuffer.VertexAttribute.COLOR)
            .build(engine)
        val ib = IndexBuffer.Builder().indexCount(iCount).bufferType(IndexBuffer.Builder.IndexType.UINT).build(engine)
        val entity = engine.entityManager.create()
        val cx = (minX + maxX) * 0.5f; val cy = (minY + maxY) * 0.5f; val cz = (minZ + maxZ) * 0.5f
        val ex = max((maxX - minX) * 0.5f, 1e-4f); val ey = max((maxY - minY) * 0.5f, 1e-4f); val ez = max((maxZ - minZ) * 0.5f, 1e-4f)
        RenderableManager.Builder(1)
            .boundingBox(Box(cx, cy, cz, ex, ey, ez))
            .geometry(0, RenderableManager.PrimitiveType.LINES, vb, ib, 0, iCount)
            .material(0, ghostMaterial)
            .culling(false).castShadows(false).receiveShadows(false)
            .build(engine, entity)
        if (visible) scene.addEntity(entity)
        uploadVertex(vb, 0, positions)
        uploadVertex(vb, 1, colors)
        uploadIndex(ib, idxBuf)
        engine.flush()
        ghost = GhostMesh(
            vb, ib, entity, origIdx, maskedIdx, objIds, zMmArr, iCount,
            positions.limit().toLong() + colors.limit() + idxBuf.limit(),
        )
    }

    fun uploadRibbonChunk(packet: ByteBuffer) {
        val header = LiveTwinLayout.readHeader(packet)
        require(header.kind == LiveTwinLayout.KIND_RIBBON_CHUNK) { "Expected ribbon_chunk OXTW packet" }
        evictRibbonChunk(header.chunkId)
        if (header.vertexCount == 0 || header.indexCount == 0) return

        val dup = packet.duplicate().order(ByteOrder.LITTLE_ENDIAN)
        val base = dup.position() + LiveTwinLayout.HEADER_BYTES
        val vCount = header.vertexCount
        val iCount = header.indexCount
        val segCount = header.segmentCount

        val positions = direct(vCount * 12)
        val colors = direct(vCount * 4)
        val worldPt = FloatArray(3)
        var minX = Float.POSITIVE_INFINITY; var minY = Float.POSITIVE_INFINITY; var minZ = Float.POSITIVE_INFINITY
        var maxX = Float.NEGATIVE_INFINITY; var maxY = Float.NEGATIVE_INFINITY; var maxZ = Float.NEGATIVE_INFINITY

        for (v in 0 until vCount) {
            val off = base + v * LiveTwinLayout.RIBBON_VERTEX_STRIDE
            val xMm = dup.getFloat(off)
            val yMm = dup.getFloat(off + 4)
            val zMm = dup.getFloat(off + 8)
            transform.printerMmToWorldMeters(xMm, yMm, zMm, worldPt)
            positions.putFloat(worldPt[0]).putFloat(worldPt[1]).putFloat(worldPt[2])
            if (worldPt[0] < minX) minX = worldPt[0]; if (worldPt[0] > maxX) maxX = worldPt[0]
            if (worldPt[1] < minY) minY = worldPt[1]; if (worldPt[1] > maxY) maxY = worldPt[1]
            if (worldPt[2] < minZ) minZ = worldPt[2]; if (worldPt[2] > maxZ) maxZ = worldPt[2]
            // sRGB UBYTE4 with a = 0 directly for unmodified Filament opaque.mat.
            colors.put(dup.get(off + 12)).put(dup.get(off + 13)).put(dup.get(off + 14)).put(dup.get(off + 15))
        }
        positions.flip(); colors.flip()

        val idxBase = base + vCount * LiveTwinLayout.RIBBON_VERTEX_STRIDE
        val origIdx = ShortArray(iCount) { dup.getShort(idxBase + it * 2) }
        val objBase = idxBase + LiveTwinLayout.align4(iCount * 2)
        val segObjIds = ByteArray(segCount) { dup.get(objBase + it) }
        val layerBase = objBase + LiveTwinLayout.align4(segCount)
        val segLayers = IntArray(segCount) { dup.getInt(layerBase + it * 4) }

        val maskedIdx = ShortArray(iCount)
        LiveTwinMath.maskRibbonIndices(origIdx, segObjIds, segLayers, exclusion, maskedIdx)
        val idxBuf = direct(iCount * 2)
        for (idx in maskedIdx) idxBuf.putShort(idx)
        idxBuf.flip()

        val vb = VertexBuffer.Builder().bufferCount(2).vertexCount(vCount)
            .attribute(VertexBuffer.VertexAttribute.POSITION, 0, VertexBuffer.AttributeType.FLOAT3, 0, 12)
            .attribute(VertexBuffer.VertexAttribute.COLOR, 1, VertexBuffer.AttributeType.UBYTE4, 0, 4)
            .normalized(VertexBuffer.VertexAttribute.COLOR)
            .build(engine)
        val ib = IndexBuffer.Builder().indexCount(iCount).bufferType(IndexBuffer.Builder.IndexType.USHORT).build(engine)
        val entity = engine.entityManager.create()
        val cx = (minX + maxX) * 0.5f; val cy = (minY + maxY) * 0.5f; val cz = (minZ + maxZ) * 0.5f
        val ex = max((maxX - minX) * 0.5f, 1e-4f); val ey = max((maxY - minY) * 0.5f, 1e-4f); val ez = max((maxZ - minZ) * 0.5f, 1e-4f)
        RenderableManager.Builder(1)
            .boundingBox(Box(cx, cy, cz, ex, ey, ez))
            .geometry(0, RenderableManager.PrimitiveType.TRIANGLES, vb, ib, 0, iCount)
            .material(0, ribbonMaterial)
            .culling(false).castShadows(false).receiveShadows(false)
            .build(engine, entity)
        if (visible) scene.addEntity(entity)
        uploadVertex(vb, 0, positions)
        uploadVertex(vb, 1, colors)
        uploadIndex(ib, idxBuf)
        engine.flush()
        chunks[header.chunkId] = RibbonChunkGpu(
            header.chunkId, vb, ib, entity, origIdx, maskedIdx, segObjIds, segLayers, iCount,
            positions.limit().toLong() + colors.limit() + idxBuf.limit(),
        )
    }

    fun evictRibbonChunk(chunkId: Int) {
        val removed = chunks.remove(chunkId) ?: return
        destroyEntity(removed.entity)
        engine.destroyVertexBuffer(removed.vertices)
        engine.destroyIndexBuffer(removed.indices)
    }

    fun uploadExcludePrismsPacket(packet: ByteBuffer) {
        val header = LiveTwinLayout.readHeader(packet)
        require(header.kind == LiveTwinLayout.KIND_EXCLUDE_PRISMS) { "Expected exclude_prisms OXTW packet" }
        val dup = packet.duplicate().order(ByteOrder.LITTLE_ENDIAN)
        val base = dup.position() + LiveTwinLayout.HEADER_BYTES
        val verts = FloatArray(header.vertexCount * 3) { dup.getFloat(base + it * 4) }
        val idxBase = base + header.vertexCount * LiveTwinLayout.PRISM_VERTEX_STRIDE
        val indices = ShortArray(header.indexCount) { dup.getShort(idxBase + it * 2) }
        val objBase = idxBase + LiveTwinLayout.align4(header.indexCount * 2)
        val triObjIds = ByteArray(header.segmentCount) { dup.get(objBase + it) }
        prismData = PrismRecord(verts, indices, triObjIds)
        rebuildHatchedExclusionCages()
    }

    /** Re-applies the 128-bit exclusion mask to all GPU ribbon chunks, ghost lines, and hatched cages. */
    fun applyExclusionMask() {
        for (chunk in chunks.values) {
            LiveTwinMath.maskRibbonIndices(
                chunk.originalIndices, chunk.segmentObjectIds, chunk.segmentLayers, exclusion, chunk.maskedIndices,
            )
            val idxBuf = direct(chunk.indexCount * 2)
            for (idx in chunk.maskedIndices) idxBuf.putShort(idx)
            idxBuf.flip()
            uploadIndex(chunk.indices, idxBuf)
        }
        ghost?.let { g ->
            LiveTwinMath.maskGhostLineIndices(
                g.originalIndices, g.vertexObjectIds, g.vertexZMm, layerZMm, exclusion, g.maskedIndices,
            )
            val idxBuf = direct(g.indexCount * 4)
            for (idx in g.maskedIndices) idxBuf.putInt(idx)
            idxBuf.flip()
            uploadIndex(g.indices, idxBuf)
        }
        rebuildHatchedExclusionCages()
        engine.flush()
    }

    /**
     * Time Machine draw-range update (zero vertex re-uploads):
     * - Live / full: `cutoffChunkId == null` restores full index counts and hides slice plane.
     * - Past in-window: sets `RenderableManager.setGeometryAt` per chunk (`<= cutoffChunkId`).
     * - Pre-window / future: clips `ghost_polylines` via `transparent.mat`'s `clipHeight` and
     *   shows the translucent horizontal slice plane at `slicePlaneZMm`.
     */
    fun applyTimeMachineState(
        cutoffChunkId: Int?,
        cutoffIndexCount: Int,
        preWindowOnly: Boolean,
        ghostClipZMm: Float?,
        slicePlaneZMm: Float?,
    ) {
        val rm = engine.renderableManager
        for (chunk in chunks.values) {
            val inst = rm.getInstance(chunk.entity)
            if (inst == 0) continue
            val drawCount = when {
                preWindowOnly -> 0
                cutoffChunkId == null -> chunk.indexCount
                chunk.chunkId < cutoffChunkId -> chunk.indexCount
                chunk.chunkId == cutoffChunkId -> cutoffIndexCount.coerceIn(0, chunk.indexCount)
                else -> 0
            }
            rm.setGeometryAt(inst, 0, RenderableManager.PrimitiveType.TRIANGLES, chunk.vertices, chunk.indices, 0, drawCount)
        }
        ghostMaterial.setParameter(
            "clipHeight",
            ghostClipZMm?.let { it * 0.001f + 0.0005f } ?: Float.MAX_VALUE,
        )
        updateSlicePlane(slicePlaneZMm)
    }

    /** Updates the active nozzle position, nozzle-tip heat halo, and 1..4 procedural head proxies. */
    fun updateToolheads(
        nozzleXMm: Float,
        nozzleYMm: Float,
        nozzleZMm: Float,
        headTempC: Float,
        headCount: Int,
        activeHead: Int,
    ) {
        val count = headCount.coerceIn(1, 4)
        activeHeadCount = count
        activeHeadIndex = activeHead.coerceIn(0, count - 1)
        ensureToolheadPrimitives(count)

        val worldPt = FloatArray(3)
        transform.printerMmToWorldMeters(nozzleXMm, nozzleYMm, nozzleZMm, worldPt)
        val tm = engine.transformManager

        // Position active carriage proxy & rear docked proxies (for multi-head printers).
        for (i in 0 until headProxies.size) {
            val inst = tm.getInstance(headProxies[i].entity)
            if (inst == 0) continue
            val m = FloatArray(16)
            m[0] = 1f; m[5] = 1f; m[10] = 1f; m[15] = 1f
            if (i == activeHeadIndex || count == 1) {
                m[12] = worldPt[0]
                m[13] = worldPt[1]
                m[14] = worldPt[2]
            } else {
                // Docked along rear rail behind the bed (Y = bedCenterY * 2 + 25 mm).
                val dockX = 45f + i * 60f
                val dockY = transform.bedCenterYMm * 2f + 25f
                val dockPt = FloatArray(3)
                transform.printerMmToWorldMeters(dockX, dockY, 15f, dockPt)
                m[12] = dockPt[0]
                m[13] = dockPt[1]
                m[14] = dockPt[2]
            }
            tm.setTransform(inst, m)
        }

        // Heat halo disc centered at the active nozzle tip.
        val opacity = LiveTwinMath.heatHaloOpacity(headTempC)
        heatHaloMaterial.setParameter("opacity", opacity)
        heatHalo?.let { halo ->
            val inst = tm.getInstance(halo.entity)
            if (inst != 0) {
                val m = FloatArray(16)
                m[0] = 1f; m[5] = 1f; m[10] = 1f; m[15] = 1f
                m[12] = worldPt[0]
                m[13] = worldPt[1] + 0.0005f
                m[14] = worldPt[2]
                tm.setTransform(inst, m)
            }
        }
    }

    private fun ensureToolheadPrimitives(count: Int) {
        if (headProxies.size != count) {
            headProxies.forEach(::destroyDynamicMesh)
            headProxies.clear()
            for (i in 0 until count) {
                headProxies += createToolheadProxyMesh(i)
            }
        }
        if (heatHalo == null) {
            heatHalo = createHeatHaloDisc()
        }
    }

    private fun createToolheadProxyMesh(headIndex: Int): DynamicMesh {
        // Simple procedural cone/nozzle body (apex at local origin, body rising +0.028 m in Y).
        val segs = 10
        val r = 0.007f
        val h = 0.028f
        val vCount = segs + 2
        val iCount = segs * 6
        val pos = direct(vCount * 12)
        val col = direct(vCount * 4)
        val idx = direct(iCount * 2)
        val palette = arrayOf(
            byteArrayOf(245.toByte(), 130.toByte(), 48.toByte(), 0),
            byteArrayOf(60.toByte(), 160.toByte(), 245.toByte(), 0),
            byteArrayOf(46.toByte(), 204.toByte(), 113.toByte(), 0),
            byteArrayOf(232.toByte(), 82.toByte(), 160.toByte(), 0),
        )
        val c = palette[headIndex % palette.size]
        // 0 = nozzle tip, 1 = top center, 2..segs+1 = top ring
        pos.putFloat(0f).putFloat(0f).putFloat(0f); col.put(c)
        pos.putFloat(0f).putFloat(h).putFloat(0f); col.put(c)
        for (i in 0 until segs) {
            val a = (2.0 * Math.PI * i / segs).toFloat()
            pos.putFloat(cos(a) * r).putFloat(h).putFloat(sin(a) * r)
            col.put(c)
        }
        for (i in 0 until segs) {
            val a = (2 + i).toShort()
            val b = (2 + (i + 1) % segs).toShort()
            idx.putShort(0).putShort(a).putShort(b)
            idx.putShort(1).putShort(b).putShort(a)
        }
        pos.flip(); col.flip(); idx.flip()
        return buildDynamicMesh(pos, col, idx, vCount, iCount, RenderableManager.PrimitiveType.TRIANGLES, proxyMaterial, Box(0f, h * 0.5f, 0f, r, h * 0.5f, r), ushort = true)
    }

    private fun createHeatHaloDisc(): DynamicMesh {
        val segs = 16
        val r = 0.012f
        val vCount = segs + 1
        val iCount = segs * 3
        val pos = direct(vCount * 12)
        val col = direct(vCount * 4)
        val idx = direct(iCount * 2)
        // Orange-red glow, a = 0 so unmodified transparent.mat drives opacity exclusively.
        val haloColor = byteArrayOf(255.toByte(), 92.toByte(), 24.toByte(), 0)
        pos.putFloat(0f).putFloat(0f).putFloat(0f); col.put(haloColor)
        for (i in 0 until segs) {
            val a = (2.0 * Math.PI * i / segs).toFloat()
            pos.putFloat(cos(a) * r).putFloat(0f).putFloat(sin(a) * r)
            col.put(haloColor)
        }
        for (i in 0 until segs) {
            idx.putShort(0).putShort((1 + i).toShort()).putShort((1 + (i + 1) % segs).toShort())
        }
        pos.flip(); col.flip(); idx.flip()
        return buildDynamicMesh(pos, col, idx, vCount, iCount, RenderableManager.PrimitiveType.TRIANGLES, heatHaloMaterial, Box(0f, 0f, 0f, r, 0.002f, r), ushort = true)
    }

    private fun updateSlicePlane(zMm: Float?) {
        slicePlane?.let(::destroyDynamicMesh)
        slicePlane = null
        if (zMm == null || !zMm.isFinite()) return
        val half = max(transform.bedCenterXMm, transform.bedCenterYMm).coerceAtLeast(100f) * 0.001f
        val y = zMm * 0.001f
        val pos = direct(4 * 12)
        val col = direct(4 * 4)
        val idx = direct(6 * 2)
        val color = byteArrayOf(79.toByte(), 195.toByte(), 247.toByte(), 0)
        val corners = arrayOf(-half to -half, half to -half, half to half, -half to half)
        for ((cx, cz) in corners) {
            pos.putFloat(cx).putFloat(y).putFloat(cz)
            col.put(color)
        }
        for (v in shortArrayOf(0, 1, 2, 0, 2, 3)) idx.putShort(v)
        pos.flip(); col.flip(); idx.flip()
        slicePlane = buildDynamicMesh(pos, col, idx, 4, 6, RenderableManager.PrimitiveType.TRIANGLES, slicePlaneMaterial, Box(0f, y, 0f, half, 0.002f, half), ushort = true)
    }

    private fun rebuildHatchedExclusionCages() {
        hatchedCage?.let(::destroyDynamicMesh)
        hatchedCage = null
        val prisms = prismData ?: return
        if (!exclusion.hasAnyUnknownStopLayer()) return

        // Emit diagonal geometric LINES over every excluded prism face with stopLayer == 0.
        val segPoints = ArrayList<Float>()
        val worldPt = FloatArray(3)
        val triCount = prisms.triangleObjectIds.size
        for (t in 0 until triCount) {
            val objId = prisms.triangleObjectIds[t].toInt() and 0xFF
            if (!exclusion.isExcluded(objId) || exclusion.stopLayer(objId) != 0) continue
            val i0 = (prisms.indices[t * 3].toInt() and 0xFFFF) * 3
            val i1 = (prisms.indices[t * 3 + 1].toInt() and 0xFFFF) * 3
            val i2 = (prisms.indices[t * 3 + 2].toInt() and 0xFFFF) * 3
            // Emit triangle outline edges + diagonal hatch chord.
            val pairs = arrayOf(i0 to i1, i1 to i2, i2 to i0)
            for ((a, b) in pairs) {
                transform.printerMmToWorldMeters(prisms.vertices[a], prisms.vertices[a + 1], prisms.vertices[a + 2], worldPt)
                segPoints.add(worldPt[0]); segPoints.add(worldPt[1]); segPoints.add(worldPt[2])
                transform.printerMmToWorldMeters(prisms.vertices[b], prisms.vertices[b + 1], prisms.vertices[b + 2], worldPt)
                segPoints.add(worldPt[0]); segPoints.add(worldPt[1]); segPoints.add(worldPt[2])
            }
        }
        if (segPoints.isEmpty()) return
        val vCount = segPoints.size / 3
        val pos = direct(vCount * 12)
        val col = direct(vCount * 4)
        val idx = direct(vCount * 4)
        val amber = byteArrayOf(245.toByte(), 158.toByte(), 11.toByte(), 0)
        for (i in 0 until vCount) {
            pos.putFloat(segPoints[i * 3]).putFloat(segPoints[i * 3 + 1]).putFloat(segPoints[i * 3 + 2])
            col.put(amber)
            idx.putInt(i)
        }
        pos.flip(); col.flip(); idx.flip()
        hatchedCage = buildDynamicMesh(pos, col, idx, vCount, vCount, RenderableManager.PrimitiveType.LINES, cageMaterial, Box(0f, 0.15f, 0f, 0.5f, 0.5f, 0.5f), ushort = false)
    }

    private fun buildDynamicMesh(
        pos: ByteBuffer,
        col: ByteBuffer,
        idx: ByteBuffer,
        vCount: Int,
        iCount: Int,
        prim: RenderableManager.PrimitiveType,
        material: MaterialInstance,
        bounds: Box,
        ushort: Boolean,
    ): DynamicMesh {
        val vb = VertexBuffer.Builder().bufferCount(2).vertexCount(vCount)
            .attribute(VertexBuffer.VertexAttribute.POSITION, 0, VertexBuffer.AttributeType.FLOAT3, 0, 12)
            .attribute(VertexBuffer.VertexAttribute.COLOR, 1, VertexBuffer.AttributeType.UBYTE4, 0, 4)
            .normalized(VertexBuffer.VertexAttribute.COLOR)
            .build(engine)
        val ib = IndexBuffer.Builder().indexCount(iCount)
            .bufferType(if (ushort) IndexBuffer.Builder.IndexType.USHORT else IndexBuffer.Builder.IndexType.UINT)
            .build(engine)
        val entity = engine.entityManager.create()
        RenderableManager.Builder(1)
            .boundingBox(bounds)
            .geometry(0, prim, vb, ib, 0, iCount)
            .material(0, material)
            .culling(false).castShadows(false).receiveShadows(false)
            .build(engine, entity)
        if (visible) scene.addEntity(entity)
        uploadVertex(vb, 0, pos)
        uploadVertex(vb, 1, col)
        uploadIndex(ib, idx)
        engine.flush()
        return DynamicMesh(vb, ib, entity, iCount, pos.limit().toLong() + col.limit() + idx.limit())
    }

    /** Detaches and destroys all Live Twin chunk/ghost/proxy GPU resources (calling `engine.flushAndWait()` first). */
    fun clearGeometry() {
        setVisible(false)
        engine.flushAndWait()
        destroyGhost()
        for (chunk in chunks.values) {
            destroyEntity(chunk.entity)
            engine.destroyVertexBuffer(chunk.vertices)
            engine.destroyIndexBuffer(chunk.indices)
        }
        chunks.clear()
        hatchedCage?.let(::destroyDynamicMesh); hatchedCage = null
        slicePlane?.let(::destroyDynamicMesh); slicePlane = null
        heatHalo?.let(::destroyDynamicMesh); heatHalo = null
        headProxies.forEach(::destroyDynamicMesh); headProxies.clear()
        prismData = null
        exclusion.clear()
        pendingBuffers.clear()
    }

    fun destroy() {
        clearGeometry()
        engine.destroyMaterialInstance(ribbonMaterial)
        engine.destroyMaterialInstance(ghostMaterial)
        engine.destroyMaterialInstance(slicePlaneMaterial)
        engine.destroyMaterialInstance(cageMaterial)
        engine.destroyMaterialInstance(heatHaloMaterial)
        engine.destroyMaterialInstance(proxyMaterial)
    }

    private fun destroyGhost() {
        val g = ghost ?: return
        ghost = null
        destroyEntity(g.entity)
        engine.destroyVertexBuffer(g.vertices)
        engine.destroyIndexBuffer(g.indices)
    }

    private fun destroyDynamicMesh(m: DynamicMesh) {
        destroyEntity(m.entity)
        engine.destroyVertexBuffer(m.vertices)
        engine.destroyIndexBuffer(m.indices)
    }

    private fun destroyEntity(entity: Int) {
        scene.removeEntity(entity)
        engine.destroyEntity(entity)
        engine.entityManager.destroy(entity)
    }

    private fun uploadVertex(vb: VertexBuffer, slot: Int, buf: ByteBuffer) {
        pendingBuffers.add(buf)
        vb.setBufferAt(engine, slot, buf, 0, buf.remaining(), handler) { pendingBuffers.remove(buf) }
    }

    private fun uploadIndex(ib: IndexBuffer, buf: ByteBuffer) {
        pendingBuffers.add(buf)
        ib.setBuffer(engine, buf, 0, buf.remaining(), handler) { pendingBuffers.remove(buf) }
    }

    private fun direct(bytes: Int): ByteBuffer =
        ByteBuffer.allocateDirect(bytes.coerceAtLeast(4)).order(ByteOrder.LITTLE_ENDIAN)
}
