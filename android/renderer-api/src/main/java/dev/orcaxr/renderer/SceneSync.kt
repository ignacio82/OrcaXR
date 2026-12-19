package dev.orcaxr.renderer

import dev.orcaxr.core.PaintChannel
import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.core.ProjectPainter
import dev.orcaxr.core.ProjectWorkspace
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Keeps a renderer's [ProjectScene] in step with a project session: on each
 * [request] it pages the session's render deltas from the snapshot it shows
 * to the current one, fetches and decodes the mesh packet of every asset the
 * draws newly need, drops meshes no draw uses, and reads every drawn volume's
 * paint facets of the [channel] shown into [ScenePaint], handing on only the
 * facets whose colour changed. Requests made while a sync runs collapse into
 * one more sync. A stroke's live preview ([preview]) changes paint alone.
 * Everything happens on one thread of its own; [deliver] hears each change
 * there.
 */
class SceneSync(
    private val workspace: ProjectWorkspace,
    private val onError: (Throwable) -> Unit = {},
    private val deliver: (Update) -> Unit,
) : AutoCloseable {
    /**
     * What changed: meshes to upload (new or replaced), meshes no longer
     * used, every draw now, and the volumes whose paint changed.
     */
    data class Update(
        val meshes: Map<String, TriangleMesh>,
        val removed: Set<String>,
        val draws: List<ProjectScene.Draw>,
        val paint: List<PaintUpdate> = emptyList(),
    )

    companion object {
        private const val WAIT_S = 60L
    }

    private data class ColorRemapPreview(
        val revision: Long,
        val scopeObjectIds: Set<String>?,
        val volumeFilamentIds: Map<String, String?>,
        val colorBySource: Map<String?, Int>,
    )

    private val thread = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "project-scene").also { it.isDaemon = true }
    }
    private val scene = ProjectScene()
    private val painter = ProjectPainter(workspace)
    private val paint = ScenePaint()
    private val meshes = LinkedHashMap<String, TriangleMesh>()
    private val queued = AtomicBoolean(false)
    private var colorRemapPreview: ColorRemapPreview? = null
    @Volatile private var closed = false
    @Volatile private var shown = PaintChannel.COLOR

    /** The paint channel drawn: colour, or the channel the active paint tool authors. */
    var channel: PaintChannel
        get() = shown
        set(value) {
            if (value == shown) return
            shown = value
            request()
        }

    /** Syncs to the session's current snapshot soon; a sync already queued covers this one. */
    fun request() {
        if (closed || !queued.compareAndSet(false, true)) return
        runCatching {
            thread.execute {
                queued.set(false)
                if (!closed) runCatching(::sync).onFailure { failure -> if (!closed) onError(failure) }
            }
        }
    }

    /**
     * A stroke's live preview on [volumeId] ([data] null ends it); a refined
     * one ([hideCanonical]) hides the canonical paint while it shows. Applied
     * in order with syncs, so a preview never outlives the commit that ends it.
     */
    fun preview(volumeId: String, data: PaintFacetData?, hideCanonical: Boolean = false) {
        runCatching {
            thread.execute {
                if (closed) return@execute
                val update = paint.preview(volumeId, data, hideCanonical) ?: return@execute
                deliver(Update(emptyMap(), emptySet(), effectiveDraws(scene.draws()), listOf(update)))
            }
        }
    }

    /**
     * Applies a non-destructive color-remap preview on the `"project-scene"` worker thread,
     * updating volume tints and recomputing painted facet / leaf colors without geometry re-uploads.
     * Automatically ignored if [revision] does not match the current rendered snapshot cursor.
     */
    fun setColorRemapPreview(
        revision: Long,
        scopeObjectIds: Set<String>?,
        volumeFilamentIds: Map<String, String?>,
        colorBySource: Map<String?, Int>,
    ) {
        val copiedScope = scopeObjectIds?.toSet()
        val copiedBindings = LinkedHashMap(volumeFilamentIds)
        val copiedColors = LinkedHashMap(colorBySource)
        runCatching {
            thread.execute {
                if (closed) return@execute
                val currentRevision = scene.cursor?.revision
                if (currentRevision != null && currentRevision != revision) {
                    if (colorRemapPreview != null) clearColorRemapPreviewLocked()
                    return@execute
                }
                if (copiedColors.isEmpty()) {
                    if (colorRemapPreview != null) clearColorRemapPreviewLocked()
                    return@execute
                }
                val next = ColorRemapPreview(revision, copiedScope, copiedBindings, copiedColors)
                colorRemapPreview = next
                val rawDraws = scene.draws()
                val draws = effectiveDraws(rawDraws)
                val paintUpdates = applyColorRemapPaintLocked(rawDraws, next)
                deliver(Update(emptyMap(), emptySet(), draws, paintUpdates))
            }
        }
    }

    /** Clears any active non-destructive color-remap preview and restores canonical tints/paint. */
    fun clearColorRemapPreview() {
        runCatching {
            thread.execute {
                if (closed) return@execute
                clearColorRemapPreviewLocked()
            }
        }
    }

    private fun clearColorRemapPreviewLocked() {
        if (colorRemapPreview == null) return
        colorRemapPreview = null
        val paintUpdates = paint.clearColorRemapPreview()
        deliver(Update(emptyMap(), emptySet(), scene.draws(), paintUpdates))
    }

    private fun effectiveDraws(rawDraws: List<ProjectScene.Draw>): List<ProjectScene.Draw> {
        val active = colorRemapPreview ?: return rawDraws
        if (scene.cursor?.revision != null && scene.cursor?.revision != active.revision) return rawDraws
        val scope = active.scopeObjectIds
        val remappableBandPlates: Set<String>? = if (scope == null) {
            null
        } else {
            val objectsByPlate = HashMap<String, MutableSet<String>>()
            for (draw in rawDraws) {
                objectsByPlate.getOrPut(draw.plateId) { HashSet() }.add(draw.objectId)
            }
            objectsByPlate.entries
                .filter { (_, objs) -> objs.isNotEmpty() && objs.all { it in scope } }
                .mapTo(HashSet()) { it.key }
        }
        return rawDraws.map { draw ->
            val inScope = scope == null || draw.objectId in scope
            val previewArgb = if (inScope && active.volumeFilamentIds.containsKey(draw.volumeId)) {
                val sourceId = active.volumeFilamentIds[draw.volumeId]
                active.colorBySource[sourceId]?.let { (0xff000000.toInt()) or (it and 0xffffff) }
            } else {
                null
            }
            val bandsInScope = remappableBandPlates == null || draw.plateId in remappableBandPlates
            var bandsChanged = false
            val previewBands = if (bandsInScope && draw.colorBands.isNotEmpty()) {
                draw.colorBands.map { band ->
                    val bandRgb = band.filamentId?.let { active.colorBySource[it] }
                    if (bandRgb != null) {
                        bandsChanged = true
                        band.copy(argb = (0xff000000.toInt()) or (bandRgb and 0xffffff))
                    } else {
                        band
                    }
                }
            } else {
                draw.colorBands
            }
            if (previewArgb != null || bandsChanged) {
                draw.copy(argb = previewArgb ?: draw.argb, colorBands = previewBands)
            } else {
                draw
            }
        }
    }

    private fun applyColorRemapPaintLocked(
        rawDraws: List<ProjectScene.Draw>,
        active: ColorRemapPreview,
    ): List<PaintUpdate> {
        val nonNullOverrides = LinkedHashMap<String, Int>()
        for ((src, rgb) in active.colorBySource) {
            if (src != null) nonNullOverrides[src] = rgb and 0xffffff
        }
        val scopedVolumes = HashSet<String>()
        for (draw in rawDraws) {
            if (active.scopeObjectIds == null || draw.objectId in active.scopeObjectIds) {
                scopedVolumes += draw.volumeId
            }
        }
        val updates = ArrayList<PaintUpdate>()
        for (volumeId in paint.volumeIds) {
            val overrides = if (volumeId in scopedVolumes && nonNullOverrides.isNotEmpty()) nonNullOverrides else null
            paint.setColorRemapPreview(volumeId, overrides)?.let(updates::add)
        }
        return updates
    }

    /** Hands [to] everything known now — every mesh, draw and painted volume — on the sync thread, for a renderer made afresh. */
    fun snapshot(to: (Update) -> Unit) {
        runCatching { thread.execute { if (!closed) to(Update(LinkedHashMap(meshes), emptySet(), effectiveDraws(scene.draws()), paint.everything())) } }
    }

    private fun sync() {
        var start = 0L
        var target: ProjectIntents.RenderCursor? = null
        while (!closed) {
            val page = try {
                workspace.render(scene.request(start, target)).get(WAIT_S, TimeUnit.SECONDS)
            } catch (failure: Exception) {
                // A target the session no longer holds: page toward its current snapshot instead.
                if (target == null) throw failure
                target = null
                start = 0
                continue
            }
            target = page.target
            start = scene.apply(page, start) ?: break
        }
        if (closed) return
        val activePreview = colorRemapPreview
        if (activePreview != null && scene.cursor?.revision != activePreview.revision) {
            colorRemapPreview = null
            paint.clearColorRemapPreview()
        }
        val rawDraws = scene.draws()
        val wanted = scene.assets()
        val added = LinkedHashMap<String, TriangleMesh>()
        for (asset in wanted) {
            if (closed) return
            if (asset in meshes) continue
            val packet = workspace.meshPacket(asset).get(WAIT_S, TimeUnit.SECONDS)
            packet.use { source -> source.asSource()?.let { added[asset] = PacketMeshes.mesh(asset, it) { closed } } }
        }
        meshes.putAll(added)
        val removed = meshes.keys.filter { it !in wanted }.toSet()
        removed.forEach(meshes::remove)
        val draws = effectiveDraws(rawDraws)
        val paintUpdates = paintOf(draws)
        deliver(Update(added, removed, draws, paintUpdates))
    }

    /** Every drawn volume's paint of the channel shown, as the changes it makes. */
    private fun paintOf(draws: List<ProjectScene.Draw>): List<PaintUpdate> {
        // One per volume: its instances share its paint, mesh and colour.
        val volumes = draws.filter { it.assetId in meshes }.associateBy { it.volumeId }
        paint.retain(volumes.keys)
        if (volumes.isEmpty()) return emptyList()
        val ids = volumes.keys.toList()
        val captures = painter.facets(ids, shown).get(WAIT_S, TimeUnit.SECONDS)
        val updates = ArrayList<PaintUpdate>()
        ids.zip(captures).forEach { (volumeId, capture) ->
            val data = capture.getOrNull()?.use(PaintFacetData::read)
            val draw = volumes.getValue(volumeId)
            paint.canonical(volumeId, draw.assetId, meshes.getValue(draw.assetId), draw.argb, data)?.let(updates::add)
        }
        return updates
    }

    override fun close() {
        closed = true
        thread.shutdownNow()
    }
}
