package dev.orcaxr.nativeapp.preview

import android.app.Application
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import dev.orcaxr.core.GcodeArtifactStatement
import dev.orcaxr.core.GcodeArtifactSummary
import dev.orcaxr.core.GcodeArtifactText
import dev.orcaxr.core.GcodeLayout
import dev.orcaxr.core.GcodePacket
import dev.orcaxr.core.GcodePreviewModes
import dev.orcaxr.core.GcodeRequests
import dev.orcaxr.core.GcodeSession
import dev.orcaxr.core.GcodeViewLayout
import dev.orcaxr.core.GcodeViewPacket
import dev.orcaxr.core.ProjectRevision
import dev.orcaxr.core.TwinExporterClient
import dev.orcaxr.core.WaveScanReport
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.prepare.PrepareWords
import dev.orcaxr.renderer.GcodeIndexEntry
import dev.orcaxr.renderer.GcodeMoveFilter
import dev.orcaxr.renderer.GcodePreviewIndex
import dev.orcaxr.renderer.GcodePreviewPlan
import dev.orcaxr.renderer.GcodeWindow
import dev.orcaxr.renderer.ToolpathGeometry
import dev.orcaxr.renderer.VideoExportInput
import dev.orcaxr.renderer.VideoExportResult
import dev.orcaxr.renderer.filament.ToolpathVideoExporter
import java.io.File
import java.io.FileNotFoundException
import java.io.InputStream
import java.nio.ByteBuffer
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import org.json.JSONArray
import org.json.JSONObject

/**
 * One projection's toolpath for one opened file ([generation]). Compared by
 * identity: state changes never compare its buffers' contents.
 */
class PreviewToolpath(val geometry: ToolpathGeometry, val generation: Long)

/** One legend entry as the browser's panel lists it (`code · label`), with its colour. */
data class PreviewLegend(val code: String, val label: String, val accessibleLabel: String, val argb: Int)

/** One event in the G-code artifact as the viewer's ticks section lists it. */
data class PreviewTick(val id: String, val kind: String, val label: String, val layer: Int, val zMm: Double)

/** What the Preview area shows: a projection of the shared G-code preview, never a parse of its own. */
data class PreviewState(
    val loading: Boolean = false,
    /** The file shown, by its display name. */
    val source: String? = null,
    val mode: String = "FeatureType",
    /** Inclusive layer bounds of the whole print, once a file is open. */
    val layerBounds: Pair<Int, Int>? = null,
    val layerRange: Pair<Int, Int>? = null,
    val singleLayer: Boolean = false,
    /** The shared inspection's selection: its label and the Z of its bottom and top layers. */
    val layerLabel: String? = null,
    val bottomZMm: Double? = null,
    val topZMm: Double? = null,
    val moves: Set<GcodeMoveFilter> = GcodeMoveFilter.defaults,
    val legend: List<PreviewLegend> = emptyList(),
    val ticks: List<PreviewTick> = emptyList(),
    /** A numeric mode's value range, as the browser's panel writes it. */
    val range: String? = null,
    /** Why the chosen mode cannot be drawn for this file (the shared preview's missing metadata). */
    val unsupportedReason: String? = null,
    /** The source's layer count, from the shared index. */
    val layerCount: Int? = null,
    /** What the file states about itself — time, weight, layers, tool changes, and each tool's
     * use — as the browser's panel words it; none when it states nothing. */
    val summary: GcodeArtifactText? = null,
    /** Numeric totals decoded by the shared core (`estimatedSeconds`, `totalCost`); none when empty. */
    val summaryFigures: GcodeArtifactSummary? = null,
    /** Opt-in Wave Overhangs confirmation scan report from `GcodeSession.waveScan()`. */
    val waveScan: WaveScanReport? = null,
    /** The browser's notices: the bounded-window notice first, then the shared views' limitations. */
    val limitations: List<String> = emptyList(),
    /** Whether only a bounded window is loaded, and whether earlier or later windows exist. */
    val windowed: Boolean = false,
    val hasPrevious: Boolean = false,
    val hasNext: Boolean = false,
    /** The toolpath to draw (none when the mode is unavailable), and which opened file is shown (a new one reframes the view). */
    val toolpath: PreviewToolpath? = null,
    val generation: Long = 0,
    /** For a plate Prepare sliced, the state of the project it came from; none for a file the operator opened. */
    val slice: ProjectRevision? = null,
    /** The slice shown was withdrawn: the project changed after it was sliced ([PreviewCurrency]). The next source read replaces it. */
    val withdrawn: Boolean = false,
    /** True while an offscreen growth-video export is rendering in the background. */
    val videoExporting: Boolean = false,
    /** Normalized `[0, 1]` progress of the active growth-video export. */
    val videoExportProgress: Float = 0f,
    /** MediaStore content URI string of the most recently saved growth video, ready for Share Sheet. */
    val videoExportSavedUri: String? = null,
)

/**
 * The Preview area's host adapter, as the browser's "Open G-code Viewer…":
 * it reads one G-code document (bounded) — one the operator picked, or a
 * plate Prepare sliced into the app's cache — hands it to the shared core's
 * `GcodeSession`, and publishes [PreviewState] projections of the shared
 * preview — every parse, projection and colour is the core's. A sliced plate
 * keeps the state of the project it came from and is withdrawn once the
 * project changes, as the browser withdraws stale output ([PreviewCurrency]);
 * each source read replaces what the viewer said of the last one. All native
 * work runs on one worker thread; a new file closes the previous session.
 */
class PreviewModel(application: Application) : AndroidViewModel(application) {
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor { runnable -> Thread(runnable, "gcode-preview") }
    private val resolver = application.contentResolver
    /** View changes queued on the worker; only the last one is projected. */
    private val pending = AtomicInteger()

    var state by mutableStateOf(PreviewState())
        private set
    var message by mutableStateOf<String?>(null)
        private set

    // Worker-thread state: the session, its captured model and window, and the browser controller's view plan.
    private var session: GcodeSession? = null
    private var model: GcodePacket? = null
    private var loaded: GcodeWindow? = null
    private var plan: GcodePreviewPlan? = null
    private var layerCount = 0
    private var summary: GcodeArtifactText? = null
    private var summaryFigures: GcodeArtifactSummary? = null
    private var waveScan: WaveScanReport? = null
    private var name: String? = null
    private var generation = 0L
    private var lastSourceOpener: (() -> InputStream)? = null
    private val videoExportCancelled = AtomicBoolean(false)
    private val videoExportExecutor = Executors.newSingleThreadExecutor { runnable -> Thread(runnable, "gcode-video-export") }
    /** The shown slice's project state, the latest one the project reported, and whether a slice was withdrawn. */
    private val currency = PreviewCurrency()

    private fun work(task: () -> Unit) {
        worker.execute {
            try {
                task()
            } catch (failure: Throwable) {
                val reason = if (failure is Refusal) failure.message else describe(failure.message ?: failure.javaClass.simpleName)
                main.post {
                    state = state.copy(loading = pending.get() > 0)
                    message = reason
                }
            }
        }
    }

    /** A refusal already worded for the viewer. */
    private class Refusal(override val message: String) : Exception(message)

    private fun describe(reason: String): String = when (reason) {
        "too_large" -> "That G-code file is larger than the ${MAX_BYTES / (1024 * 1024)} MB a preview on this device can read."
        "source_length" -> "That G-code file is too large to preview."
        "resource_limit" -> "That G-code needs more than the preview allows."
        "document_unavailable" -> "OrcaXR could not read that document."
        SEGMENT_BUDGET -> "These layers have more moves than the preview draws at once. Show fewer layers or hide some moves."
        // The browser's wording for a G-code it could not read.
        else -> "Could not read the G-code: $reason"
    }

    fun dismissMessage() {
        message = null
    }

    /** Dismisses the notice that the slice shown was withdrawn. */
    fun dismissWithdrawn() {
        state = state.copy(withdrawn = false)
        worker.execute { currency.dismissed() }
    }

    /** The document's display name and the size its provider declares, if any. */
    private fun document(uri: Uri): Pair<String, Long?> {
        val columns = arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        val (name, size) = try {
            resolver.query(uri, columns, null, null, null)?.use { cursor ->
                if (!cursor.moveToFirst()) null
                else (if (cursor.isNull(0)) null else cursor.getString(0)) to (if (cursor.isNull(1)) null else cursor.getLong(1))
            }
        } catch (_: RuntimeException) {
            null
        } ?: (null to null)
        return (name ?: uri.lastPathSegment ?: "G-code") to size?.takeIf { it >= 0 }
    }

    /**
     * Streams the document in UTF-8 chunks bounded by [MAX_BYTES] without
     * retaining the full file in JVM heap. Each chunk ends on a UTF-8 sequence
     * boundary (carrying at most 3 incomplete trailing bytes into the next
     * chunk) and preserves mid-file U+FEFF while stripping only a leading BOM.
     */
    private fun forEachDecodedChunk(
        open: () -> InputStream,
        declared: Long?,
        onChunk: (CharArray) -> Unit,
    ) {
        if (declared != null && declared > MAX_BYTES) error("too_large")
        val buffer = ByteArray(READ_CHUNK)
        var carried = 0
        var totalBytes = 0L
        var firstChunk = true
        open().use { stream ->
            while (true) {
                val readCount = stream.read(buffer, carried, buffer.size - carried)
                if (readCount < 0) {
                    if (carried > 0) {
                        val slice = buffer.copyOf(carried)
                        emitDecoded(slice, firstChunk, onChunk)
                    }
                    break
                }
                if (readCount == 0) continue
                totalBytes += readCount
                if (totalBytes > MAX_BYTES) error("too_large")
                val available = carried + readCount
                val split = utf8ChunkBoundary(buffer, available)
                if (split > 0) {
                    val slice = buffer.copyOf(split)
                    emitDecoded(slice, firstChunk, onChunk)
                    firstChunk = false
                }
                carried = available - split
                if (carried > 0) {
                    System.arraycopy(buffer, split, buffer, 0, carried)
                }
            }
        }
    }

    private fun emitDecoded(slice: ByteArray, firstChunk: Boolean, onChunk: (CharArray) -> Unit) {
        // `GcodeSession.decodeUtf8` strips a leading UTF-8 BOM (EF BB BF). Preserve
        // any U+FEFF sequence(s) that happen to land at the start of a subsequent chunk.
        if (!firstChunk) {
            var offset = 0
            while (offset + 3 <= slice.size &&
                slice[offset] == 0xEF.toByte() &&
                slice[offset + 1] == 0xBB.toByte() &&
                slice[offset + 2] == 0xBF.toByte()
            ) {
                onChunk(charArrayOf('\uFEFF'))
                offset += 3
            }
            if (offset > 0) {
                if (offset < slice.size) {
                    val tail = GcodeSession.decodeUtf8(slice.copyOfRange(offset, slice.size))
                    if (tail.isNotEmpty()) onChunk(tail)
                }
                return
            }
        }
        val decoded = GcodeSession.decodeUtf8(slice)
        if (decoded.isNotEmpty()) onChunk(decoded)
    }

    /** A session holding the document's text, decoded as the browser decodes it; the text itself is not kept. */
    private fun feed(open: () -> InputStream, name: String, declared: Long?): GcodeSession {
        var totalUnits = 0L
        var hasNonWhitespace = false
        forEachDecodedChunk(open, declared) { chunk ->
            totalUnits += chunk.size
            if (totalUnits > GcodeSession.MAX_DECODE_BYTES) error("source_length")
            if (!hasNonWhitespace && chunk.any { !it.isWhitespace() }) hasNonWhitespace = true
        }
        if (!hasNonWhitespace || totalUnits == 0L) throw Refusal("$name is empty.")
        val opened = GcodeSession(totalUnits.toInt())
        try {
            var at = 0
            forEachDecodedChunk(open, declared) { chunk ->
                var offset = 0
                while (offset < chunk.size) {
                    val count = minOf(GcodeLayout.MAX_CHUNK_UNITS, chunk.size - offset)
                    val part = if (offset == 0 && count == chunk.size) chunk else chunk.copyOfRange(offset, offset + count)
                    check(at + count <= totalUnits) { "document_unavailable" }
                    opened.append(at, part)
                    at += count
                    offset += count
                }
            }
            check(at.toLong() == totalUnits) { "document_unavailable" }
        } catch (failure: Throwable) {
            opened.close()
            throw failure
        }
        return opened
    }

    private fun text(units: Any?): String = (units as? JSONArray)?.let(GcodePacket::text) ?: ""

    /** Opens a G-code document in the viewer, replacing the one shown ("Open G-code file…"). */
    fun open(uri: Uri) = load(null) {
        val (shown, declared) = document(uri)
        Source(shown, declared) { resolver.openInputStream(uri) ?: throw FileNotFoundException("document_unavailable") }
    }

    /**
     * Opens the G-code Prepare sliced from the project at [revision] into
     * [file] (the app's cache), shown as [name]. Refused when the project
     * has changed since: stale output is never shown.
     */
    fun openSlice(file: File, name: String, revision: ProjectRevision) = load(revision) {
        if (!currency.admits(revision)) throw Refusal(PrepareWords.OUT_OF_DATE)
        Source(name, file.length()) { file.inputStream() }
    }

    /**
     * The project is now at [revision]: a slice of any other state is
     * withdrawn, and the viewer says so ([PreviewState.withdrawn]) until it
     * reads another source — in order with everything else it publishes, so
     * a fresh slice is never shown under the notice of the one it replaced.
     */
    fun projectChanged(revision: ProjectRevision?) = worker.execute {
        if (!currency.projectChanged(revision)) return@execute
        session?.close()
        session = null; model = null; loaded = null; plan = null
        main.post { state = PreviewState(loading = pending.get() > 0, withdrawn = true) }
    }

    /** A document to read: its display name, the size it declares, and how to open it. */
    private class Source(val name: String, val declared: Long?, val open: () -> InputStream)

    /** Replaces the source shown with the one [source] names and opens, from the project at [slice] if a slice. */
    private fun load(slice: ProjectRevision?, source: () -> Source) {
        state = state.copy(loading = true)
        pending.incrementAndGet()
        work {
            try {
                // One source at a time: the previous one is released before the next is read.
                session?.close()
                session = null; model = null; loaded = null; plan = null
                currency.released()
                val document = source()
                val shown = document.name
                val opened = feed(document.open, shown, document.declared)
                try {
                    index(opened)
                } catch (failure: Throwable) {
                    opened.close()
                    throw failure
                }
                session = opened
                name = shown
                lastSourceOpener = document.open
                currency.shown(slice)
                generation++
            } catch (failure: Throwable) {
                pending.decrementAndGet()
                // Nothing of the previous file is left to show, and the new one never opened.
                main.post { state = PreviewState() }
                throw failure
            }
            pending.decrementAndGet()
            try {
                project(fresh = true)
            } catch (failure: Throwable) {
                main.post { state = PreviewState() }
                throw failure
            }
        }
    }

    /** The shared core's statement of the sealed file (worded text plus numeric totals);
     * none when it states nothing or when the statement is past the metadata bound (refused, the session kept). */
    private fun statement(opened: GcodeSession): GcodeArtifactStatement? = try {
        opened.summary().takeUnless { it.summary.empty }
    } catch (refused: IllegalStateException) {
        if (refused.message != "resource_limit") throw refused
        null
    }

    /** Seals [opened], reads its index, and captures the first model when it is the whole print. */
    private fun index(opened: GcodeSession) {
        val sealed = opened.seal()
        val count = sealed.getInt("entryCount")
        if (count > MAX_INDEX_ENTRIES) error("resource_limit")
        val entries = ArrayList<GcodeIndexEntry>(count)
        while (entries.size < count) {
            val page = opened.page(entries.size, minOf(GcodeLayout.MAX_INDEX_PAGE_ENTRIES, count - entries.size))
            check(page.length() > 0) { "invalid_state" }
            for (n in 0 until page.length()) page.getJSONObject(n).let {
                entries += GcodeIndexEntry(it.getInt("layer"), it.getLong("recordsBefore"), it.getLong("pathPointsBefore"))
            }
        }
        val limits = sealed.getJSONObject("limits")
        val index = GcodePreviewIndex(
            entries, sealed.getLong("recordCount"), sealed.getLong("pathPointCount"), sealed.getBoolean("complete"),
            sealed.optString("terminationReason").ifEmpty { null }, limits.getLong("records"), limits.getLong("pathPoints"),
        )
        layerCount = sealed.getInt("layerCount")
        val decoded = statement(opened)
        summary = decoded?.text
        summaryFigures = decoded?.summary
        waveScan = try {
            opened.waveScan().takeIf { it.active }
        } catch (_: Throwable) {
            null
        }
        if (index.whole) {
            // A whole print's slider spans its model's layers, as the browser reads them.
            val whole = opened.whole()
            val layers = whole.column("columns", "layer").asIntBuffer()
            var low = Int.MAX_VALUE
            var high = Int.MIN_VALUE
            for (n in 0 until whole.recordCount) {
                low = minOf(low, layers[n])
                high = maxOf(high, layers[n])
            }
            plan = GcodePreviewPlan(index, if (whole.recordCount > 0) low to high else 0 to 0)
            model = whole
        } else {
            plan = GcodePreviewPlan(index)
        }
    }

    private fun windowOf(window: GcodeWindow?): GcodeRequests.Window =
        window?.let { GcodeRequests.Window.Entries(it.first.toLong(), it.last.toLong()) } ?: GcodeRequests.Window.Whole

    /**
     * Asks the shared preview and inspection for the plan's view and
     * publishes them with the toolpath. A [fresh] source replaces what the
     * viewer said of the last one, as the browser's status line is replaced
     * by each new preview's: its notices and failures belong to that source.
     */
    private fun project(fresh: Boolean = false) {
        val current = session ?: return
        val shown = plan ?: return
        if (model == null || shown.window != loaded) {
            val window = shown.window
            model = null
            model = if (window == null) current.whole() else current.window(window.first, window.last)
            loaded = window
        }
        val captured = checkNotNull(model)
        val view = shown.view
        val range = listOf(view.layerRange.first.toDouble(), view.layerRange.second.toDouble())
        val window = windowOf(loaded)
        val preview = current.view(captured, GcodeRequests.Preview(window, GcodeRequests.PreviewRequest(
            mode = view.mode, eventVisibility = GcodeMoveFilter.eventMask(view.moves), layerRange = range,
        )))
        val inspection = current.view(captured, GcodeRequests.Inspection(window, GcodeRequests.InspectionRequest(
            clampLayerRange = true, layerRange = range, singleLayer = view.singleLayer,
        )))
        val metadata = preview.metadata
        val ready = metadata.getString("status") == "ready"
        // A view with more moves than the renderer draws keeps its controls, so the viewer can narrow it.
        var undrawn: String? = null
        val toolpath = if (!ready) null else try {
            PreviewToolpath(ToolpathGeometry.from(captured, preview), generation)
        } catch (failure: IllegalArgumentException) {
            if (failure.message != SEGMENT_BUDGET) throw failure
            undrawn = describe(SEGMENT_BUDGET)
            null
        }
        val unsupportedReason = if (ready) null else metadata.getJSONArray("missingMetadata").let { missing ->
            (0 until missing.length()).joinToString(" ") { text(missing.getJSONObject(it).get("message")) }
        }
        val legend = if (!ready) emptyList() else metadata.getJSONArray("legend").let { entries ->
            (0 until minOf(entries.length(), MAX_LEGEND_SHOWN)).map { legendEntry(entries.getJSONObject(it)) }
        }
        val numeric = if (!ready) null else metadata.optJSONObject("range")?.let { value ->
            "${format(value.getDouble("min"))}–${format(value.getDouble("max"))} ${value.getString("unit")} (${value.getString("scale")})"
        }
        val selection = inspection.metadata.optJSONObject("layerSelection")
        val limitations = listOfNotNull(shown.windowNotice()) + messages(preview) + messages(inspection)
        val ticks = if (inspection.tickCount <= 0) emptyList() else {
            val labels = inspection.metadata.optJSONArray("tickLabels") ?: JSONArray()
            val kindBuf = inspection.column("tickKind")
            val layerBuf = inspection.column("tickLayer").asIntBuffer()
            val zMmBuf = inspection.column("tickZMm").asFloatBuffer()
            val labelIdxBuf = inspection.column("tickLabel").asIntBuffer()
            val recordBuf = inspection.column("tickRecord").asIntBuffer()
            val count = minOf(inspection.tickCount, MAX_TICKS_SHOWN)
            (0 until count).map { i ->
                val kindNum = kindBuf.get(i).toInt() and 0xFF
                val kindStr = GcodeViewLayout.tickKinds[kindNum] ?: "event"
                val record = recordBuf.get(i)
                val labelIdx = labelIdxBuf.get(i)
                val label = if (labelIdx in 0 until labels.length()) labels.getString(labelIdx) else kindStr
                val layer = layerBuf.get(i)
                val z = zMmBuf.get(i).toDouble()
                PreviewTick(id = "$kindStr:$record", kind = kindStr, label = label, layer = layer, zMm = z)
            }
        }
        val next = PreviewState(
            source = name, mode = view.mode, layerBounds = shown.layerBounds, layerRange = view.layerRange,
            singleLayer = view.singleLayer, layerLabel = selection?.getString("accessibleLabel"),
            bottomZMm = selection?.getDouble("firstZMm"), topZMm = selection?.getDouble("lastZMm"), moves = view.moves,
            legend = legend, ticks = ticks, range = numeric, unsupportedReason = unsupportedReason, layerCount = layerCount, summary = summary, summaryFigures = summaryFigures, waveScan = waveScan,
            limitations = limitations, windowed = shown.window != null, hasPrevious = shown.hasPrevious,
            hasNext = shown.hasNext, toolpath = toolpath, generation = generation, slice = currency.origin,
            withdrawn = currency.withdrawn,
        )
        main.post {
            state = next.copy(loading = pending.get() > 0)
            if (fresh) message = undrawn else undrawn?.let { message = it }
        }
    }

    private fun messages(view: GcodeViewPacket): List<String> {
        val limitations = view.metadata.optJSONArray("limitations") ?: return emptyList()
        return (0 until limitations.length()).map { text(limitations.getJSONObject(it).get("message")) }
    }

    private fun legendEntry(value: JSONObject): PreviewLegend {
        val color = value.getJSONArray("color")
        fun channel(n: Int) = (color.getDouble(n).coerceIn(0.0, 1.0) * 255 + 0.5).toInt()
        val argb = (channel(3) shl 24) or (channel(0) shl 16) or (channel(1) shl 8) or channel(2)
        return PreviewLegend(value.getString("code"), value.getString("label"), value.getString("accessibleLabel"), argb)
    }

    /**
     * Applies a view change on the worker. Every change reaches the plan in
     * order (a window it needs is chosen there), but only the last queued one
     * loads a window and asks the core for a projection.
     */
    private fun change(update: (GcodePreviewPlan) -> Unit) {
        if (state.layerBounds == null) return
        state = state.copy(loading = true)
        pending.incrementAndGet()
        work {
            val queued = try {
                plan?.let(update)
                pending.decrementAndGet()
            } catch (failure: Throwable) {
                pending.decrementAndGet()
                throw failure
            }
            if (queued == 0) project()
        }
    }

    /** The colour mode ("View"), by its official id. */
    fun setMode(mode: String) {
        require(mode in GcodePreviewModes.ids)
        change { it.update(mode = mode) }
    }

    /** The top visible layer; the bottom one follows it down, as the browser's slider does. */
    fun setTopLayer(layer: Int) = change { plan ->
        val low = plan.view.layerRange.first
        plan.update(layerRange = minOf(low, layer) to layer)
    }

    /** The bottom visible layer; the top one follows it up. */
    fun setBottomLayer(layer: Int) = change { plan ->
        val high = plan.view.layerRange.second
        plan.update(layerRange = layer to maxOf(high, layer))
    }

    fun setSingleLayer(single: Boolean) = change { it.update(singleLayer = single) }

    /** Jumps the view to show only [layer], as clicking a tick in the browser does. */
    fun jumpToLayer(layer: Int) = change { plan ->
        plan.update(layerRange = layer to layer, singleLayer = true)
    }

    fun setMoveVisible(filter: GcodeMoveFilter, visible: Boolean) = change { plan ->
        plan.update(moves = if (visible) plan.view.moves + filter else plan.view.moves - filter)
    }

    /** "Previous moves" (-1) or "Next moves" (1): the adjacent bounded window of a print too large to load at once. */
    fun step(direction: Int) = change { it.step(direction) }

    /**
     * Streams the currently opened preview G-code directly into `TwinExporterClient`
     * and renders an offscreen 30 fps portrait MP4 via [ToolpathVideoExporter]
     * without touching SAF or duplicating the G-code file in JVM heap.
     */
    fun exportGrowthVideo(
        paletteJson: String = "{}",
        onStage: (String) -> Unit = {},
    ) {
        if (state.videoExporting) return
        val opener = lastSourceOpener
        val displayName = name ?: state.source
        if (opener == null || displayName.isNullOrBlank()) {
            message = getApplication<Application>().getString(R.string.video_export_no_source)
            return
        }
        videoExportCancelled.set(false)
        main.post {
            state = state.copy(videoExporting = true, videoExportProgress = 0f, videoExportSavedUri = null)
        }
        videoExportExecutor.execute {
            val chunks = ArrayList<ByteBuffer>()
            try {
                onStage("stream_gcode")
                TwinExporterClient(paletteJson = paletteJson).use { exporter ->
                    val buf = ByteArray(READ_CHUNK)
                    opener().use { input ->
                        while (!videoExportCancelled.get()) {
                            val read = input.read(buf)
                            if (read < 0) break
                            if (read > 0) exporter.push(buf, read)
                        }
                    }
                    if (videoExportCancelled.get()) {
                        main.post { state = state.copy(videoExporting = false, videoExportProgress = 0f) }
                        return@execute
                    }
                    val count = exporter.finish()
                    for (i in 0 until count) {
                        if (videoExportCancelled.get()) break
                        val pkt = exporter.takeChunk(i) ?: break
                        chunks.add(pkt)
                    }
                }
                if (videoExportCancelled.get()) {
                    main.post { state = state.copy(videoExporting = false, videoExportProgress = 0f) }
                    return@execute
                }
                val exporterApi = ToolpathVideoExporter(getApplication())
                val outcome = exporterApi.export(
                    input = VideoExportInput(displayName = displayName, chunks = chunks),
                    onProgress = { frac ->
                        main.post { state = state.copy(videoExportProgress = frac.coerceIn(0f, 1f)) }
                    },
                    isCancelled = { videoExportCancelled.get() },
                    onStage = onStage,
                )
                main.post {
                    when (outcome) {
                        is VideoExportResult.Saved -> {
                            state = state.copy(
                                videoExporting = false,
                                videoExportProgress = 1f,
                                videoExportSavedUri = outcome.uriString,
                            )
                            message = getApplication<Application>().getString(R.string.video_export_saved)
                        }
                        VideoExportResult.Cancelled -> {
                            state = state.copy(videoExporting = false, videoExportProgress = 0f)
                        }
                        is VideoExportResult.Failed -> {
                            state = state.copy(videoExporting = false, videoExportProgress = 0f)
                            message = getApplication<Application>().getString(R.string.video_export_failed, outcome.reason)
                        }
                    }
                }
            } catch (t: Throwable) {
                main.post {
                    state = state.copy(videoExporting = false, videoExportProgress = 0f)
                    message = getApplication<Application>().getString(
                        R.string.video_export_failed,
                        t.message ?: t.javaClass.simpleName,
                    )
                }
            }
        }
    }

    fun cancelGrowthVideoExport() {
        videoExportCancelled.set(true)
    }

    fun clearSavedGrowthVideo() {
        state = state.copy(videoExportSavedUri = null)
    }

    override fun onCleared() {
        videoExportCancelled.set(true)
        videoExportExecutor.shutdownNow()
        worker.execute {
            session?.close()
            session = null
            model = null
            lastSourceOpener = null
        }
        worker.shutdown()
    }

    companion object {
        /**
         * The largest G-code file this device previews, matching the shared
         * core's 256 MiB decode ceiling (streamed in 64 KiB chunks so the full
         * text is never retained in JVM heap).
         */
        const val MAX_BYTES = GcodeSession.MAX_DECODE_BYTES.toLong()
        private const val READ_CHUNK = 64 * 1024

        /**
         * Returns the largest prefix length `<= available` that does not split
         * an incomplete 2-, 3-, or 4-byte UTF-8 sequence at the end of [buffer].
         */
        internal fun utf8ChunkBoundary(buffer: ByteArray, available: Int): Int {
            if (available <= 0) return 0
            var pos = available - 1
            val minPos = maxOf(0, available - 3)
            while (pos > minPos && (buffer[pos].toInt() and 0xC0) == 0x80) {
                pos--
            }
            val lead = buffer[pos].toInt() and 0xFF
            val expectedLen = when {
                (lead and 0x80) == 0 -> 1
                (lead and 0xE0) == 0xC0 -> 2
                (lead and 0xF0) == 0xE0 -> 3
                (lead and 0xF8) == 0xF0 -> 4
                else -> return available
            }
            return if (available - pos >= expectedLen) available else pos
        }
        private const val MAX_INDEX_ENTRIES = 1_000_000
        private const val MAX_LEGEND_SHOWN = 64
        private const val MAX_TICKS_SHOWN = 500
        /** `ToolpathGeometry.from`'s refusal of a view past its segment budget. */
        private const val SEGMENT_BUDGET = "Toolpath exceeds the renderer segment budget"

        /** A range bound as the browser's panel formats it (`GcodePreviewPanel.format`). */
        fun format(value: Double): String = when {
            !value.isFinite() -> "—"
            Math.abs(value) >= 100 -> String.format(Locale.ROOT, "%.0f", value)
            else -> String.format(Locale.ROOT, "%.2f", value)
        }
    }
}
