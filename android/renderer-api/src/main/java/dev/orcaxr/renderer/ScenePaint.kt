package dev.orcaxr.renderer

import dev.orcaxr.core.PaintFacetPackets
import dev.orcaxr.core.ProjectPaintFacets
import kotlin.math.roundToInt

/**
 * One volume's paint facets as the session answered them
 * ([ProjectPaintFacets]): each state's display colour (`0xRRGGBB`), the whole
 * facets as `[first, count, state]` runs, and the leaves of subdivided facets
 * (nine volume-millimetre corners each, with its state).
 */
class PaintFacetData(
    val colors: IntArray,
    val runs: IntArray,
    val leafCorners: FloatArray,
    val leafStates: IntArray,
    val stateIds: List<String?> = List(colors.size) { null },
) {
    init {
        require(runs.size % 3 == 0 && leafCorners.size == leafStates.size * 9) { "Malformed paint facets" }
        require(stateIds.size == colors.size) { "Paint facet state IDs do not match state colours" }
        require((runs.indices step 3).all { runs[it] >= 0 && runs[it + 1] > 0 && runs[it + 2] in colors.indices }) { "Paint facet run outside its states" }
        require(leafStates.all { it in colors.indices }) { "Paint leaf outside its states" }
    }

    val empty get() = runs.isEmpty() && leafStates.isEmpty()

    companion object {
        val NONE = PaintFacetData(IntArray(0), IntArray(0), FloatArray(0), IntArray(0))

        /** `#rrggbb` (or `#rgb`) as `0xRRGGBB`. */
        fun rgb(text: String): Int {
            val hex = text.removePrefix("#")
            require(text.startsWith("#") && (hex.length == 6 || hex.length == 3) && hex.all { it.isDigit() || it.lowercaseChar() in 'a'..'f' }) { "Invalid paint colour $text" }
            return if (hex.length == 3) hex.map { "$it$it" }.joinToString("").toInt(16) else hex.toInt(16)
        }

        /** Every run and leaf of [capture], paged at the session's limit. */
        fun read(capture: ProjectPaintFacets): PaintFacetData {
            val summary = capture.summary()
            require(summary.runs in 0..(Int.MAX_VALUE / 3).toLong()) { "Paint facet runs count out of range" }
            require(summary.leaves in 0..(Int.MAX_VALUE / 9).toLong()) { "Paint facet leaves count out of range" }
            val runs = IntArray((summary.runs * 3L).toInt())
            var runStart = 0L
            while (runStart < summary.runs) {
                val count = minOf(ProjectPaintFacets.MAX_PAGE, summary.runs - runStart)
                val part = PaintFacetPackets.runs(capture.runs(runStart, count))
                part.copyInto(runs, (runStart * 3L).toInt())
                runStart += count
            }
            val leafCorners = FloatArray((summary.leaves * 9L).toInt())
            val leafStates = IntArray(summary.leaves.toInt())
            var leafStart = 0L
            while (leafStart < summary.leaves) {
                val count = minOf(ProjectPaintFacets.MAX_PAGE, summary.leaves - leafStart)
                val (corners, _, states) = PaintFacetPackets.leaves(capture.leaves(leafStart, count))
                corners.copyInto(leafCorners, (leafStart * 9L).toInt())
                states.copyInto(leafStates, leafStart.toInt())
                leafStart += count
            }
            return PaintFacetData(
                summary.colors.map(::rgb).toIntArray(),
                runs,
                leafCorners,
                leafStates,
                summary.states.map { it as? String },
            )
        }
    }
}

/** Facets of one volume whose vertex colours change, from [first]: one vertex colour per facet. */
class PaintRange(val first: Int, val colors: IntArray)

/** The leaves drawn over a volume's subdivided facets: nine corners (volume millimetres) and one vertex colour per leaf. */
class PaintLeaves(val corners: FloatArray, val colors: IntArray) {
    val count get() = colors.size
}

/**
 * A volume's paint as a renderer applies it: the facets whose vertex colours
 * changed (each range at most [ScenePaint.MAX_RANGE] facets) and, when they
 * changed, the leaves drawn over subdivided facets (null for none).
 */
class PaintUpdate(
    val volumeId: String,
    val assetId: String,
    val facetCount: Int,
    val ranges: List<PaintRange>,
    val leavesChanged: Boolean,
    val leaves: PaintLeaves?,
)

/**
 * The paint a renderer draws on each volume's own facets, as the browser's
 * workspace draws its paint overlays: a painted facet in its state's colour,
 * every other facet in the volume's filament colour, and — while a stroke is
 * in flight — the stroke's preview over them at the browser's 55% opacity
 * (`PAINT_PREVIEW_MATERIAL`), the canonical paint hidden behind a refined
 * preview as the browser hides its overlay.
 *
 * Vertex colours carry the shading the mesh baked: a painted facet's is its
 * colour under the facet's shade with alpha 0 (the draw's tint does not
 * apply), any other facet's is the shade grey with alpha 255 (the draw's
 * filament tint applies). Each change answers only the facets whose colour
 * changed, so a renderer updates colour bytes and never geometry.
 * Platform-free; one thread at a time.
 */
class ScenePaint {
    companion object {
        /** The browser's preview opacity. */
        const val PREVIEW_OPACITY = .55
        /** The most facets one range holds. */
        const val MAX_RANGE = 16_384
        /** Unchanged facets this short between changed ones ride along, to keep uploads few. */
        private const val GAP = 32

        /** A facet in its own [rgb] colour under the baked [shade]: alpha 0. */
        fun own(shade: Int, rgb: Int): Int {
            val light = (shade and 0xff) / 255.0
            fun channel(shift: Int) = (((rgb ushr shift) and 0xff) * light).roundToInt().coerceIn(0, 255)
            return (channel(16) shl 16) or (channel(8) shl 8) or channel(0)
        }

        /** [color] (unlit `0xRRGGBB`) at the preview's opacity over [under] (lit `0xRRGGBB`): alpha 0. */
        fun preview(color: Int, under: Int): Int {
            fun channel(shift: Int) = (((color ushr shift) and 0xff) * PREVIEW_OPACITY + ((under ushr shift) and 0xff) * (1 - PREVIEW_OPACITY)).roundToInt().coerceIn(0, 255)
            return (channel(16) shl 16) or (channel(8) shl 8) or channel(0)
        }

        /** What a vertex colour shows under a draw tinted [tint] (`0xAARRGGBB`): lit `0xRRGGBB`. */
        fun lit(vertex: Int, tint: Int): Int {
            if (vertex ushr 24 == 0) return vertex and 0xffffff
            val shade = (vertex and 0xff) / 255.0
            fun channel(shift: Int) = (((tint ushr shift) and 0xff) * shade).roundToInt().coerceIn(0, 255)
            return (channel(16) shl 16) or (channel(8) shl 8) or channel(0)
        }

        /** The baked shade of a leaf with corners [at] in [corners]. */
        private fun leafShade(corners: FloatArray, at: Int): Int = PacketMeshes.shadeTriangle(
            corners[at].toDouble(), corners[at + 1].toDouble(), corners[at + 2].toDouble(),
            corners[at + 3].toDouble(), corners[at + 4].toDouble(), corners[at + 5].toDouble(),
            corners[at + 6].toDouble(), corners[at + 7].toDouble(), corners[at + 8].toDouble(),
        )
    }

    private class Volume(val assetId: String, val mesh: TriangleMesh, var tint: Int) {
        /** Original canonical facet data kept for O(painted facets) non-destructive color-remap preview. */
        var canonicalData: PaintFacetData? = null
        /** Transient color-remap preview overrides keyed by source filament ID (`0xRRGGBB`). */
        var colorRemapOverrides: Map<String, Int>? = null
        /** Per facet, the canonical paint colour (`0xRRGGBB`) or -1. */
        var canonical: IntArray? = null
        var canonicalLeaves: PaintFacetData? = null
        var preview: PaintFacetData? = null
        var hideCanonical = false
        /** Per facet, the vertex colour shown (null: the mesh's own shades, nothing painted). */
        var shown: IntArray? = null
        var shownLeaves: PaintLeaves? = null
    }

    private val volumes = LinkedHashMap<String, Volume>()

    /** Paint is shown on these volumes. */
    val volumeIds: Set<String> get() = volumes.keys

    private fun effectiveColor(data: PaintFacetData, stateIndex: Int, overrides: Map<String, Int>?): Int {
        if (overrides != null && stateIndex in data.stateIds.indices) {
            val filamentId = data.stateIds[stateIndex]
            if (filamentId != null) {
                overrides[filamentId]?.let { return it }
            }
        }
        return data.colors[stateIndex]
    }

    private fun facetColors(data: PaintFacetData, count: Int, overrides: Map<String, Int>? = null): IntArray? {
        if (data.runs.isEmpty()) return null
        val colors = IntArray(count) { -1 }
        for (at in data.runs.indices step 3) {
            val first = data.runs[at]
            val end = first + data.runs[at + 1]
            require(end <= count) { "Paint facet run outside the mesh" }
            colors.fill(effectiveColor(data, data.runs[at + 2], overrides), first, end)
        }
        return colors
    }

    /**
     * [volumeId]'s canonical paint, drawn on [mesh] (its asset [assetId]) in a
     * draw tinted [tint]; [data] null or empty clears it. Answers what to
     * update, or null when nothing shown changed.
     */
    fun canonical(volumeId: String, assetId: String, mesh: TriangleMesh, tint: Int, data: PaintFacetData?): PaintUpdate? {
        val existing = volumes[volumeId]
        val volume = if (existing != null && existing.assetId == assetId && existing.mesh === mesh) existing.also { it.tint = tint }
        else Volume(assetId, mesh, tint).also { volumes[volumeId] = it }
        val fresh = volume !== existing
        val painted = data?.takeUnless { it.empty }
        volume.canonicalData = painted
        volume.canonical = painted?.let { facetColors(it, mesh.facetCount, volume.colorRemapOverrides) }
        volume.canonicalLeaves = painted?.takeIf { it.leafStates.isNotEmpty() }
        return show(volumeId, volume, fresh)
    }

    /**
     * Applies or clears a non-destructive color-remap preview (`sourceFilamentId -> 0xRRGGBB`)
     * on [volumeId] without mutating canonical paint data or re-uploading geometry.
     */
    fun setColorRemapPreview(volumeId: String, colorBySource: Map<String, Int>?): PaintUpdate? {
        val volume = volumes[volumeId] ?: return null
        val normalized = colorBySource?.takeIf { it.isNotEmpty() }
        if (volume.colorRemapOverrides == normalized) return null
        volume.colorRemapOverrides = normalized
        val painted = volume.canonicalData
        volume.canonical = painted?.let { facetColors(it, volume.mesh.facetCount, normalized) }
        return show(volumeId, volume, false)
    }

    /** Clears all transient color-remap preview overrides across all tracked volumes. */
    fun clearColorRemapPreview(): List<PaintUpdate> {
        val updates = ArrayList<PaintUpdate>()
        for ((volumeId, volume) in volumes) {
            if (volume.colorRemapOverrides == null) continue
            volume.colorRemapOverrides = null
            val painted = volume.canonicalData
            volume.canonical = painted?.let { facetColors(it, volume.mesh.facetCount, null) }
            show(volumeId, volume, false)?.let(updates::add)
        }
        return updates
    }

    /**
     * A stroke's live preview on [volumeId] ([data] null ends it); a refined
     * preview ([hideCanonical]) hides the canonical paint, as the browser
     * hides its overlay. Null when the volume shows no paint state yet or
     * nothing shown changed.
     */
    fun preview(volumeId: String, data: PaintFacetData?, hideCanonical: Boolean = false): PaintUpdate? {
        val volume = volumes[volumeId] ?: return null
        volume.preview = data?.takeUnless { it.empty }
        volume.hideCanonical = volume.preview != null && hideCanonical
        return show(volumeId, volume, false)
    }

    /** Forgets every volume but [kept]. */
    fun retain(kept: Set<String>) {
        volumes.keys.retainAll(kept)
    }

    /** Everything shown, for a renderer made afresh: every painted facet and every leaf. */
    fun everything(): List<PaintUpdate> = volumes.mapNotNull { (id, volume) ->
        val shown = volume.shown
        val ranges = if (shown == null) emptyList() else ranges(volume.mesh, shown) { facet -> shown[facet] != volume.mesh.colors[facet] }
        if (ranges.isEmpty() && volume.shownLeaves == null) null
        else PaintUpdate(id, volume.assetId, volume.mesh.facetCount, ranges, volume.shownLeaves != null, volume.shownLeaves)
    }

    private fun show(volumeId: String, volume: Volume, fresh: Boolean): PaintUpdate? {
        val mesh = volume.mesh
        val count = mesh.facetCount
        val canonical = volume.canonical.takeUnless { volume.hideCanonical }
        val preview = volume.preview?.let { facetColors(it, count) }
        // Nothing painted, before or now: nothing to compare.
        if (canonical == null && preview == null && volume.shown == null && volume.canonicalLeaves == null &&
            volume.preview == null && volume.shownLeaves == null) return null
        val next: IntArray? = if (canonical == null && preview == null) null else IntArray(count) { facet ->
            val base = canonical?.get(facet)?.takeIf { it >= 0 }?.let { own(mesh.colors[facet], it) } ?: mesh.colors[facet]
            val over = preview?.get(facet) ?: -1
            if (over < 0) base else preview(over, lit(base, volume.tint))
        }
        val before = volume.shown
        volume.shown = next
        fun at(colors: IntArray?, facet: Int) = colors?.get(facet) ?: mesh.colors[facet]
        val ranges = ranges(mesh, next ?: mesh.colors) { facet -> at(next, facet) != at(before, facet) || (fresh && at(next, facet) != mesh.colors[facet]) }
        val leaves = leaves(volume)
        val leavesChanged = !sameLeaves(leaves, volume.shownLeaves) || (fresh && leaves != null)
        volume.shownLeaves = leaves
        return if (ranges.isEmpty() && !leavesChanged) null else PaintUpdate(volumeId, volume.assetId, count, ranges, leavesChanged, leaves)
    }

    private fun leaves(volume: Volume): PaintLeaves? {
        val canonical = if (!volume.hideCanonical) volume.canonicalLeaves else null
        val preview = volume.preview?.takeIf { it.leafStates.isNotEmpty() }
        val total = (canonical?.leafStates?.size ?: 0) + (preview?.leafStates?.size ?: 0)
        if (total == 0) return null
        val corners = FloatArray(total * 9)
        val colors = IntArray(total)
        var offset = 0
        fun add(data: PaintFacetData, overrides: Map<String, Int>?, color: (Int, Int) -> Int) {
            val count = data.leafStates.size
            data.leafCorners.copyInto(corners, offset * 9)
            for (leaf in 0 until count) {
                val shade = leafShade(data.leafCorners, leaf * 9)
                colors[offset + leaf] = color(shade, effectiveColor(data, data.leafStates[leaf], overrides))
            }
            offset += count
        }
        canonical?.let { add(it, volume.colorRemapOverrides) { shade, rgb -> own(shade, rgb) } }
        preview?.let { add(it, null) { shade, rgb -> preview(rgb, lit(shade, volume.tint)) } }
        return PaintLeaves(corners, colors)
    }

    private fun sameLeaves(a: PaintLeaves?, b: PaintLeaves?) =
        a === b || (a != null && b != null && a.colors.contentEquals(b.colors) && a.corners.contentEquals(b.corners))

    /** The changed facets as ranges of at most [MAX_RANGE], short unchanged gaps included. */
    private fun ranges(mesh: TriangleMesh, colors: IntArray, changed: (Int) -> Boolean): List<PaintRange> {
        val out = ArrayList<PaintRange>()
        var facet = 0
        val count = mesh.facetCount
        while (facet < count) {
            if (!changed(facet)) { facet++; continue }
            val first = facet
            var last = facet
            var probe = facet + 1
            while (probe < count && probe - first < MAX_RANGE) {
                if (changed(probe)) { last = probe; probe++; continue }
                if (probe - last > GAP) break
                probe++
            }
            out += PaintRange(first, colors.copyOfRange(first, last + 1))
            facet = last + 1
        }
        return out
    }
}
