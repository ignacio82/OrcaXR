package dev.orcaxr.renderer

import java.nio.ByteBuffer

/**
 * Render overlay mode for the 3D scene viewport.
 *
 * Switching to [PrintabilityHeatmap] replaces only per-facet vertex colors
 * (UBYTE4 buffer slot 1) without mutating canonical paint colors or re-uploading
 * geometry positions/indices.
 */
enum class RenderOverlayMode {
    None,
    PrintabilityHeatmap,
}

/**
 * Per-instance, per-volume exact `1:1` facet risk bitmask produced by
 * `orcaxr-project::printability::audit_risk_overlay_wire`.
 */
data class PrintabilityMaskData(
    val instanceId: String,
    val volumeId: String,
    val revision: Long,
    val maskHash: String,
    val flags: ByteArray,
) {
    override fun equals(other: Any?): Boolean =
        this === other || (
            other is PrintabilityMaskData &&
                instanceId == other.instanceId &&
                volumeId == other.volumeId &&
                revision == other.revision &&
                maskHash == other.maskHash &&
                flags.contentEquals(other.flags)
            )

    override fun hashCode(): Int {
        var result = instanceId.hashCode()
        result = 31 * result + volumeId.hashCode()
        result = 31 * result + revision.hashCode()
        result = 31 * result + maskHash.hashCode()
        result = 31 * result + flags.contentHashCode()
        return result
    }
}

/**
 * Highest-severity printability risk bitmask palette and chunk color packing
 * shared across Android Filament and tests.
 *
 * Bitmask layout (exact match to `core/crates/orcaxr-project/src/printability.rs`):
 * - `0x01`: Overhang
 * - `0x02`: SevereOverhang
 * - `0x04`: LongBridge
 * - `0x08`: ThinFeature
 * - `0x10`: Floating
 *
 * Precedence: SevereOverhang (0x02) > Floating (0x10) > ThinFeature (0x08) > Overhang (0x01) > LongBridge (0x04).
 */
object PrintabilityHeatmapPalette {
    const val RISK_NONE: Int = 0x00
    const val RISK_OVERHANG: Int = 0x01
    const val RISK_SEVERE_OVERHANG: Int = 0x02
    const val RISK_LONG_BRIDGE: Int = 0x04
    const val RISK_THIN_FEATURE: Int = 0x08
    const val RISK_FLOATING: Int = 0x10

    const val COLOR_SEVERE_OVERHANG: Int = 0xFFEF4444.toInt()
    const val COLOR_FLOATING: Int = 0xFFA855F7.toInt()
    const val COLOR_THIN_FEATURE: Int = 0xFF06B6D4.toInt()
    const val COLOR_OVERHANG: Int = 0xFFF59E0B.toInt()
    const val COLOR_LONG_BRIDGE: Int = 0xFF3B82F6.toInt()

    /** Maps a facet risk bitmask to an ARGB color, returning [baseColor] when safe (`0x00`). */
    fun colorForFlag(flagByte: Byte, baseColor: Int): Int {
        val f = flagByte.toInt() and 0xFF
        if (f == RISK_NONE) return baseColor
        return when {
            (f and RISK_SEVERE_OVERHANG) != 0 -> COLOR_SEVERE_OVERHANG
            (f and RISK_FLOATING) != 0 -> COLOR_FLOATING
            (f and RISK_THIN_FEATURE) != 0 -> COLOR_THIN_FEATURE
            (f and RISK_OVERHANG) != 0 -> COLOR_OVERHANG
            (f and RISK_LONG_BRIDGE) != 0 -> COLOR_LONG_BRIDGE
            else -> baseColor
        }
    }

    /**
     * Packs `UBYTE4` RGBA vertex colors (3 vertices = 12 bytes per facet) for one
     * mesh chunk (`firstFacet until firstFacet + facetCount`), preserving
     * canonical paint/shaded colors on safe facets.
     */
    fun packChunkHeatmapColors(
        firstFacet: Int,
        facetCount: Int,
        mask: ByteArray?,
        canonicalColors: IntArray?,
        fallbackColor: (Int) -> Int,
        out: ByteBuffer,
    ) {
        out.clear()
        val end = firstFacet + facetCount
        for (facet in firstFacet until end) {
            val base = canonicalColors?.get(facet) ?: fallbackColor(facet)
            val argb = if (mask != null && facet < mask.size) colorForFlag(mask[facet], base) else base
            repeat(3) { MeshPacking.rgba(out, argb) }
        }
        out.flip()
    }

    /**
     * Packs canonical (non-heatmap) `UBYTE4` RGBA vertex colors for one chunk,
     * restoring paint or mesh-shaded colors cleanly when heat-map mode turns off.
     */
    fun packChunkCanonicalColors(
        firstFacet: Int,
        facetCount: Int,
        canonicalColors: IntArray?,
        fallbackColor: (Int) -> Int,
        out: ByteBuffer,
    ) {
        out.clear()
        val end = firstFacet + facetCount
        for (facet in firstFacet until end) {
            val argb = canonicalColors?.get(facet) ?: fallbackColor(facet)
            repeat(3) { MeshPacking.rgba(out, argb) }
        }
        out.flip()
    }

    /**
     * Groups `(instanceId, volumeId)` draws sharing a `volumeId` by their
     * `maskHash` (empty string when no mask applies), so instances with the same
     * mask share one GPU geometry while instances with different risk masks split
     * lazily without touching canonical geometry.
     */
    fun groupInstancesByMaskHash(
        volumeId: String,
        instanceIds: List<String>,
        masks: Map<Pair<String, String>, PrintabilityMaskData>,
    ): LinkedHashMap<String, MutableList<String>> {
        val groups = LinkedHashMap<String, MutableList<String>>()
        for (instId in instanceIds) {
            val hash = masks[instId to volumeId]?.maskHash.orEmpty()
            groups.getOrPut(hash) { mutableListOf() }.add(instId)
        }
        return groups
    }
}
