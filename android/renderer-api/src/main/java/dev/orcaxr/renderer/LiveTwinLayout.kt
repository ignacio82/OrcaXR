// Generated from contracts/live-twin-buffer.json by tools/cross-platform/generate-twin-layout.mjs.
// Do not edit by hand.
package dev.orcaxr.renderer

import java.nio.ByteBuffer
import java.nio.ByteOrder

object LiveTwinLayout {
    const val MAGIC = "OXTW"
    const val VERSION = 1
    const val HEADER_BYTES = 40
    const val ALIGNMENT = 4

    const val OFF_MAGIC = 0
    const val OFF_VERSION = 4
    const val OFF_KIND = 6
    const val OFF_CHUNK_ID = 8
    const val OFF_VERTEX_COUNT = 12
    const val OFF_INDEX_COUNT = 16
    const val OFF_SEGMENT_COUNT = 20
    const val OFF_ORIGIN_MM = 24
    const val OFF_QUANT_SCALE = 36

    const val KIND_GHOST_LINES = 1
    const val KIND_RIBBON_CHUNK = 2
    const val KIND_EXCLUDE_PRISMS = 3

    const val GHOST_VERTEX_STRIDE = 8
    const val RIBBON_VERTEX_STRIDE = 16
    const val PRISM_VERTEX_STRIDE = 12

    const val RIBBON_VERTS_PER_SEGMENT = 12
    const val RIBBON_INDICES_PER_SEGMENT = 18

    const val GHOST_LOGICAL_TOOL_MASK = 63
    const val GHOST_STRIP_BREAK_FLAG = 64
    const val GHOST_PRIME_TOWER_FLAG = 128
    const val GHOST_OBJECT_ID_SHIFT = 8
    const val GHOST_OBJECT_ID_MASK = 255

    const val MAX_GHOST_VERTICES = 120000
    const val MAX_RIBBON_CHUNK_VERTICES = 65534
    const val MAX_RIBBON_CHUNK_SEGMENTS = 5461
    const val MAX_ACTIVE_RIBBON_SEGMENTS = 120000
    const val MAX_WINDOW_RECORDS = 240000
    const val MAX_PRISM_VERTICES = 64
    const val UNASSIGNED_OBJECT_ID = 255

    fun align4(bytes: Int): Int = (bytes + 3) and 3.inv()

    data class Header(
        val version: Int,
        val kind: Int,
        val chunkId: Int,
        val vertexCount: Int,
        val indexCount: Int,
        val segmentCount: Int,
        val originXMm: Float,
        val originYMm: Float,
        val originZMm: Float,
        val quantScale: Float,
    )

    fun readHeader(buf: ByteBuffer): Header {
        require(buf.remaining() >= HEADER_BYTES) { "OXTW packet shorter than 40-byte header" }
        val dup = buf.duplicate().order(ByteOrder.LITTLE_ENDIAN)
        val b0 = dup.get(dup.position() + 0).toInt().toChar()
        val b1 = dup.get(dup.position() + 1).toInt().toChar()
        val b2 = dup.get(dup.position() + 2).toInt().toChar()
        val b3 = dup.get(dup.position() + 3).toInt().toChar()
        require(b0 == 'O' && b1 == 'X' && b2 == 'T' && b3 == 'W') { "Invalid OXTW magic" }
        val base = dup.position()
        val version = dup.getShort(base + OFF_VERSION).toInt() and 0xFFFF
        require(version == VERSION) { "Unsupported OXTW version: $version" }
        return Header(
            version = version,
            kind = dup.getShort(base + OFF_KIND).toInt() and 0xFFFF,
            chunkId = dup.getInt(base + OFF_CHUNK_ID),
            vertexCount = dup.getInt(base + OFF_VERTEX_COUNT),
            indexCount = dup.getInt(base + OFF_INDEX_COUNT),
            segmentCount = dup.getInt(base + OFF_SEGMENT_COUNT),
            originXMm = dup.getFloat(base + OFF_ORIGIN_MM),
            originYMm = dup.getFloat(base + OFF_ORIGIN_MM + 4),
            originZMm = dup.getFloat(base + OFF_ORIGIN_MM + 8),
            quantScale = dup.getFloat(base + OFF_QUANT_SCALE),
        )
    }
}
