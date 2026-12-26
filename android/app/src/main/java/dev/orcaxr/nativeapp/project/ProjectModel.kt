package dev.orcaxr.nativeapp.project

import android.app.ActivityManager
import android.app.Application
import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import androidx.annotation.StringRes
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.neverEqualPolicy
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import java.util.Locale
import java.util.concurrent.TimeUnit
import dev.orcaxr.nativeapp.prepare.PrintProcessSettings
import dev.orcaxr.nativeapp.prepare.ProcessSettings
import dev.orcaxr.nativeapp.prepare.WaveOverhangs
import dev.orcaxr.nativeapp.prepare.WaveSettingsState
import dev.orcaxr.nativeapp.prepare.hasActionableCandidate
import dev.orcaxr.core.ActionArrangement
import dev.orcaxr.core.ActionPresentation
import dev.orcaxr.core.AssemblyAligned
import dev.orcaxr.core.AssemblyKind
import dev.orcaxr.core.AssemblyPairing
import dev.orcaxr.core.AssemblyView
import dev.orcaxr.core.BrimEarAuto
import dev.orcaxr.core.BrimEarClear
import dev.orcaxr.core.BrimEarState
import dev.orcaxr.core.ContentProjectDocument
import dev.orcaxr.core.Diagnostics
import dev.orcaxr.core.ProjectArchiveExport
import dev.orcaxr.core.StlExport
import dev.orcaxr.core.DigestingDocument
import dev.orcaxr.core.DocumentOwners
import dev.orcaxr.core.GizmoMode
import dev.orcaxr.core.GizmoPose
import dev.orcaxr.core.HelperVolumeRole
import dev.orcaxr.core.MeasurePick
import dev.orcaxr.core.MeasurePickResult
import dev.orcaxr.core.MeasureReadout
import dev.orcaxr.core.ModelToolStatus
import dev.orcaxr.core.PaintChannel
import dev.orcaxr.core.PrimitiveShape
import dev.orcaxr.core.ProjectActionState
import dev.orcaxr.core.ProjectActorImport
import dev.orcaxr.core.ProjectArchiveFormat
import dev.orcaxr.core.ProjectAssemblies
import dev.orcaxr.core.ProjectBrimEars
import dev.orcaxr.core.ProjectCalibration
import dev.orcaxr.core.ProjectDocumentInput
import dev.orcaxr.core.ProjectDocumentOutput
import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.core.ProjectMeasures
import dev.orcaxr.core.ProjectPlateArchive
import dev.orcaxr.core.ProjectPlatePreflight
import dev.orcaxr.core.ProjectRecovery
import dev.orcaxr.core.ProjectRevision
import dev.orcaxr.core.ProjectSmartPaint
import dev.orcaxr.core.ProjectRowSelection
import dev.orcaxr.core.ProjectView
import dev.orcaxr.core.ProjectWorkspace
import dev.orcaxr.core.RecentDocuments
import dev.orcaxr.core.SimplifyConfiguration
import dev.orcaxr.core.SimplifyPreview
import dev.orcaxr.core.SimplifyPreviewResult
import dev.orcaxr.core.SlicePlan
import dev.orcaxr.core.SliceScope
import dev.orcaxr.core.SlicingSlots
import dev.orcaxr.core.SlotEdit
import dev.orcaxr.core.SplitConfirmation
import dev.orcaxr.core.TransformFieldEdit
import dev.orcaxr.core.TransformGizmo
import dev.orcaxr.core.TransformProxy
import dev.orcaxr.core.TransformReset
import dev.orcaxr.core.TransformTool
import dev.orcaxr.core.VirtualFilamentEdit
import dev.orcaxr.core.VirtualFilamentForm
import dev.orcaxr.core.VirtualFilamentLibrary
import dev.orcaxr.core.VirtualFilamentLibraryResult
import dev.orcaxr.core.VirtualFilamentOperation
import dev.orcaxr.core.VirtualFilamentRow
import dev.orcaxr.core.VirtualFilamentSearch
import dev.orcaxr.core.VirtualFilaments
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.device.PreferencesTextStore
import dev.orcaxr.nativeapp.engine.LocalEngineClient
import dev.orcaxr.nativeapp.exports.DiagnosticsLog
import dev.orcaxr.nativeapp.prepare.PlateSource
import dev.orcaxr.nativeapp.shell.AppActions
import dev.orcaxr.nativeapp.workspace.DrawnPartModel
import dev.orcaxr.nativeapp.workspace.PaintModel
import dev.orcaxr.renderer.CameraView
import dev.orcaxr.renderer.PacketMeshes
import dev.orcaxr.renderer.SceneSync
import dev.orcaxr.renderer.TriangleMesh
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionException
import java.util.concurrent.ExecutionException
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.Future
import org.json.JSONArray
import org.json.JSONObject

/** A prepared import as the dialog shows it: the objects the project will have and every change the operator must accept. */
class PendingImport(
    val filename: String,
    /** Objects in the project once imported (the preview counts the result, not the additions). */
    val objects: Int,
    val notices: List<String>,
    val blocked: Boolean,
    internal val candidate: ProjectActorImport,
    internal val acknowledgements: List<String>,
)

/** A 3MF load decision: replace the open project or contribute geometry only to the current project. */
class PendingThreeMf(val uri: Uri, val filename: String, internal val isIncoming: Boolean = false)

/** How the operator answers [PendingThreeMf]: open as project, import geometry only, or cancel. */
enum class ThreeMfChoice { Project, Geometry, Cancel }

/** Something that would discard unsaved changes, held until the operator decides. */
class PendingDiscard(val name: String, internal val action: () -> Unit)

/** How the operator answers [PendingDiscard]: save first and go on, go on without saving, or stay. */
enum class DiscardAnswer { Save, Discard, Cancel }

/** A save that would overwrite changes made to the document outside OrcaXR, held until the operator decides. */
class PendingConflict(val name: String, internal val uri: Uri, internal val then: (() -> Unit)?)

/** How the operator answers [PendingConflict]: replace the outside changes, save a copy elsewhere, or stay. */
enum class ConflictAnswer { Overwrite, SaveAs, Cancel }

/** A camera view asked of the Workspace's 3D view; [serial] tells one choice from the next of the same view. */
data class CameraRequest(val view: CameraView, val serial: Int)

/**
 * The Project area's host adapter: it owns the [ProjectWorkspace], runs
 * provider reads and writes on one worker thread, keeps recently used
 * documents with their persisted grants, and publishes the workspace's
 * [ProjectView] projection to Compose on the main thread. Prepare slices
 * through it ([PlateSource]), never through a second session.
 */
class ProjectModel(application: Application) : AndroidViewModel(application), PlateSource {
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor { runnable -> Thread(runnable, "project-model") }
    private val resolver = application.contentResolver
    private val recentStore = RecentDocuments(PreferencesTextStore(application, "orcaxr.projects", "recent"))
    /** Unsaved work kept for a session the system ends; in private storage, excluded from backups. */
    private val recovery = ProjectRecovery(File(application.filesDir, "recovery"))
    private val engine = LocalEngineClient(application)
    private val engineJobs = File(application.noBackupFilesDir, "engine_jobs")
    internal lateinit var workspace: ProjectWorkspace
    /** The workspace, once the worker made it. */
    private val started = CompletableFuture<ProjectWorkspace>()
    private var subscription: AutoCloseable? = null
    /** The document "Save" writes to: one this app saved, or an opened one in OrcaXR's own
     * canonical package (writing it back loses nothing); never a foreign 3MF it would convert. */
    private var savedUri: Uri? = null
    /** What [savedUri] held when this window last read or wrote it, to notice changes made outside. */
    private var knownDigest: String? = null
    /** The task this window lives in, so another window can bring it forward. */
    var taskId: Int = -1
    /** This window, as the holder of the document it opened or saved to. */
    val owner = DocumentOwners.Owner {
        val tasks = getApplication<Application>().getSystemService(ActivityManager::class.java).appTasks
        tasks.firstOrNull { it.taskInfo?.taskId == taskId }?.moveToFront()
    }
    private val owners = DocumentOwners.process
    private var held: String? = null
    /** The renderer's view of the session, kept in step with it; its listeners live on the main thread. */
    @Volatile private var sceneSync: SceneSync? = null
    private val sceneListeners = LinkedHashSet<(SceneSync.Update) -> Unit>()

    override var view by mutableStateOf(ProjectView())
        private set
    var busy by mutableStateOf(false)
        private set
    /** Work handed to the worker and not yet finished (main thread); [busy] while there is any. */
    private var running = 0
    /** Files dropped on the window and not yet loaded: one at a time, as the browser's intake loop. */
    private val dropped = ArrayDeque<DropIntake.Item>()
    private var messageState by mutableStateOf<String?>(null)
    var messageSeq by mutableStateOf(0)
        private set
    var message: String?
        get() = messageState
        private set(value) {
            messageState = value
            if (value != null) messageSeq += 1
        }
    fun reportMessage(text: String) {
        message = text
    }
    var recent by mutableStateOf(recentStore.entries)
        private set
    var pendingImport by mutableStateOf<PendingImport?>(null)
        private set
    var pendingThreeMf by mutableStateOf<PendingThreeMf?>(null)
        private set
    /** `Auxiliaries/` entries and aggregate byte size in the current project. */
    var auxiliaries by mutableStateOf<List<ProjectIntents.AuxiliaryEntryView>>(emptyList())
        private set
    var auxiliariesTotalBytes by mutableStateOf(0L)
        private set
    /** Unsaved work earlier sessions left, newest first, for the operator to restore or discard. */
    var recoveries by mutableStateOf<List<ProjectRecovery.Entry>>(emptyList())
        private set
    var pendingDiscard by mutableStateOf<PendingDiscard?>(null)
        private set
    var pendingConflict by mutableStateOf<PendingConflict?>(null)
        private set
    /** Set while the screen should ask where to save before going on with [afterSave]. */
    var saveAsRequested by mutableStateOf(false)
        private set
    private var afterSave: (() -> Unit)? = null
    /** The view whose changes the operator discarded: not to be kept again as the app leaves. */
    private var discarded: ProjectView? = null
    /** The system's share sheet for a copy of the project, for the screen to show once. */
    var shareRequest by mutableStateOf<Intent?>(null)
        private set
    /** The printer, process and filament profiles the project slices with. */
    var profilesView by mutableStateOf(ProfilesView())
        private set
    private val profiles = SlicingProfiles(application) { next -> main.post { profilesView = next } }
    /** The project's filament slots the pickers last followed. */
    @Volatile private var followed: SlicingSlots? = null

    /** The inspector's settings panels (a node's settings, an object's height ranges) over this project's session. */
    val inspector = InspectorModel(object : InspectorModel.Host {
        override fun workspace(): ProjectWorkspace? = started.getNow(null)
    })

    /** Shows the project's [next] view; an open inspector panel follows it. Main thread. */
    private fun show(next: ProjectView) {
        view = next
        inspector.projectChanged(next)
        onProjectViewUpdatedForChangeColors(next)
    }

    /** The Workspace's Emboss Text and SVG Part tools over this project's session. */
    val drawn = DrawnPartModel(object : DrawnPartModel.Host {
        override fun workspace(): ProjectWorkspace = workspace
        override fun work(task: () -> Unit) = this@ProjectModel.work(task)
        override fun quietly(task: () -> Unit) = this@ProjectModel.quietly(task)
        override fun read(uri: Uri, limit: Int): Pair<String, ByteArray?> = displayName(uri) to readAtMost(uri, limit)
        override fun words(id: Int): String = this@ProjectModel.words(id)
        override fun message(text: String) {
            message = text
        }
        override fun otherToolsOff() {
            layFlat(false)
            if (measuring) measure(false)
            if (brimEaring) brimEars(false)
            if (variableLayerHeighting) variableLayerHeight(false)
            if (cutting) cutTool(false)
            if (paint.state.active) paint.stop()
            if (changeModelColors.isOpen) closeChangeModelColors()
        }
    })

    /** A picked document's bytes, or none when it holds more than [limit]. Worker thread. */
    private fun readAtMost(uri: Uri, limit: Int): ByteArray? =
        (resolver.openInputStream(uri) ?: throw java.io.IOException("That file could not be opened")).use { input ->
            val out = java.io.ByteArrayOutputStream()
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                out.write(buffer, 0, read)
                if (out.size() > limit) return@use null
            }
            out.toByteArray()
        }

    /** The Workspace's paint tool over this project's session and scene. */
    val paint = PaintModel(object : PaintModel.Host {
        override fun workspace(): ProjectWorkspace? = started.getNow(null)
        override fun scene(): SceneSync? = sceneSync
        override fun view(): ProjectView = view
    })

    init {
        dev.orcaxr.nativeapp.mcp.tools.ModelingTools.attachOverrideUiListener { pending ->
            main.post { pendingParametricOverride = pending }
        }
        work {
            workspace = ProjectWorkspace(recovery = recovery)
            val sync = SceneSync(
                workspace,
                onError = { failure -> DiagnosticsLog.recordError("scene", failure) },
            ) { update -> main.post { sceneListeners.toList().forEach { it(update) } } }
            sceneSync = sync
            subscription = workspace.subscribe {
                val currentView = workspace.view
                main.post { show(currentView) }
                sync.request()
                refreshToolbar()
                // The Prepare pickers follow the project's filaments through edits, undo and redo.
                val slots = currentView.filamentSlots
                val slotsChanged = slots != followed
                if (slotsChanged) {
                    followed = slots
                    worker.execute { profiles.follow(slots) }
                }
                val rev = currentView.revision
                if (rev != lastRefreshedRevision || slotsChanged) {
                    lastRefreshedRevision = rev
                    refreshProjectSettingsAndAuxiliaries()
                }
            }
            sync.request()
            started.complete(workspace)
            workspace.ready().get()
            publishRecoveries()
            main.post { show(workspace.view) }
            // The browser's new document starts from the remembered or default catalog profile.
            profiles.start(workspace)
            lastRefreshedRevision = workspace.view.revision
            refreshProjectSettingsAndAuxiliaries()
        }
    }

    @Volatile
    private var lastRefreshedRevision: dev.orcaxr.core.ProjectRevision? = null
    private val settingsRefreshQueued = java.util.concurrent.atomic.AtomicBoolean(false)

    /** Coalesced refresh of print settings, wave-overhang state, and auxiliaries using a single settings snapshot. */
    private fun refreshProjectSettingsAndAuxiliaries() {
        refreshAuxiliaries()
        if (!settingsRefreshQueued.compareAndSet(false, true)) return
        quietly {
            settingsRefreshQueued.set(false)
            val snapshot = workspace.projectSettingsOverrideSnapshot().await()
            val processState = ProcessSettings.resolve(snapshot)
            val activeTools = resolveActivePlateToolheads(snapshot)
            val preliminary = WaveOverhangs.resolve(snapshot, activeToolheads = activeTools, hasScopedWaveOverrides = false)
            val hasScoped = if (!preliminary.enabled) {
                runCatching { workspace.usesWaveOverhangs().await() }.getOrDefault(false)
            } else {
                false
            }
            val waveState = if (hasScoped) {
                WaveOverhangs.resolve(snapshot, activeToolheads = activeTools, hasScopedWaveOverrides = true)
            } else {
                preliminary
            }
            main.post {
                printSettings = processState
                waveSettings = waveState
            }
        }
    }

    private fun refreshAuxiliaries() {
        val current = started.getNow(null) ?: return
        current.listAuxiliaries().whenComplete { reply, _ ->
            if (reply != null) main.post {
                auxiliaries = reply.entries
                auxiliariesTotalBytes = reply.totalBytes
            }
        }
    }

    private fun cause(failure: Throwable): Throwable =
        if ((failure is ExecutionException || failure is CompletionException) && failure.cause != null) cause(failure.cause!!) else failure

    /** Runs [task] on the worker, showing the area as busy and any failure as a message. Main thread. */
    private fun work(task: () -> Unit) {
        running++
        busy = true
        lastWorkFailed = false
        worker.execute {
            try {
                task()
            } catch (failure: Throwable) {
                lastWorkFailed = true
                val reason = cause(failure)
                DiagnosticsLog.recordError("project", reason)
                main.post { message = reason.message ?: reason.javaClass.simpleName }
            } finally {
                // After what the task posted: a dialog it raised is up before the next dropped file is considered.
                main.post {
                    running--
                    busy = running > 0
                    advance()
                }
            }
        }
    }

    @Volatile
    private var lastWorkFailed = false

    /**
     * FIFO barrier on [worker] ensuring any blur-triggered settings mutation completes
     * before [block] runs on the main thread; aborts if the queued mutation failed.
     */
    fun afterPendingWork(block: () -> Unit) {
        worker.execute {
            if (!lastWorkFailed) {
                main.post(block)
            }
        }
    }

    /**
     * Loads files dropped on the window, after any dropped before: each model
     * through the import preview, each project through Open (asking first
     * about unsaved changes, as any Open does). One that another window holds
     * brings that window forward instead.
     */
    fun intake(files: List<DropIntake.Item>) {
        dropped.addAll(files)
        advance()
    }

    /** Starts the next dropped file once nothing runs and nothing waits for the operator; one that starts nothing gives way to the next. */
    private fun advance() {
        while (running == 0 && pendingImport == null && pendingThreeMf == null && pendingDiscard == null && pendingConflict == null && !saveAsRequested) {
            val next = dropped.removeFirstOrNull() ?: return
            val uri = Uri.parse(next.uri)
            when (next.kind) {
                DropIntake.Kind.Model -> importModel(uri)
                DropIntake.Kind.Project -> {
                    val holder = owners.holder(next.uri)
                    if (holder != null && holder !== owner) {
                        holder.focus()
                    } else if (view.hasObjects) {
                        pendingThreeMf = PendingThreeMf(uri, displayName(uri), isIncoming = true)
                        return
                    } else {
                        openIncoming(uri)
                    }
                }
                // Preview opens G-code; the shell never queues it here.
                DropIntake.Kind.Gcode -> Unit
            }
        }
    }

    private fun <T> CompletableFuture<T>.await(): T = get()

    private fun displayName(uri: Uri): String = try {
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst() && !cursor.isNull(0)) cursor.getString(0) else null
        }
    } catch (_: RuntimeException) {
        null
    } ?: uri.lastPathSegment ?: "document"

    /** Keeps access to [uri] across restarts, as far as its provider allows, and lists it first. */
    private fun remember(uri: Uri, name: String) {
        for (flags in listOf(
            Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
            Intent.FLAG_GRANT_READ_URI_PERMISSION,
        )) {
            if (runCatching { resolver.takePersistableUriPermission(uri, flags) }.isSuccess) break
        }
        for (dropped in recentStore.used(uri.toString(), name)) {
            runCatching {
                resolver.releasePersistableUriPermission(
                    Uri.parse(dropped.uri), Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
                )
            }
        }
        val entries = recentStore.entries
        main.post { recent = entries }
    }

    /** Runs [action] now, or once the operator agrees to discard unsaved changes. */
    private fun unlessDirty(action: () -> Unit) {
        if (view.dirty) pendingDiscard = PendingDiscard(view.name, action) else action()
    }

    /** Leaving the app (Back) with unsaved changes asks first, as New and Open do. */
    fun leave(finish: () -> Unit) = unlessDirty(finish)

    private fun publishRecoveries() {
        val earlier = recovery.list().filter { it.session != workspace.session }
        main.post { recoveries = earlier }
    }

    /** Restores unsaved work an earlier session left; the copy stays until it is discarded. */
    fun restore(entry: ProjectRecovery.Entry) = unlessDirty {
        work {
            workspace.restore(entry).await()
            main.post { projectReplaced() }
            profiles.opened(workspace)
            savedUri = null
            hold(null)
            main.post { message = "Restored ${entry.projectName}. Save it to keep it." }
        }
    }

    fun discardRecovered(entry: ProjectRecovery.Entry) = work {
        recovery.discard(entry.session)
        publishRecoveries()
    }

    /**
     * Keeps the unsaved work now, as the app leaves the screen: the system may end it there.
     * Answers the capture, settled once it is written or has failed, for the leaving activity
     * to wait on; null when there is nothing to keep.
     */
    fun captureNow(): Future<Unit>? {
        // Not the very state the operator chose to discard: that is gone on purpose. Any
        // other way of leaving — a closed window, the app swiped away — keeps the work.
        if (!view.dirty || view == discarded || !::workspace.isInitialized) return null
        val captured = CompletableFuture<Unit>()
        work {
            try {
                workspace.captureRecovery().await()
            } finally {
                captured.complete(Unit)
            }
        }
        return captured
    }

    fun answerDiscard(answer: DiscardAnswer) {
        val pending = pendingDiscard ?: return
        pendingDiscard = null
        when (answer) {
            DiscardAnswer.Cancel -> advance()
            DiscardAnswer.Discard -> {
                // The changes are dropped, and their recovery copy with them.
                discarded = view
                work { workspace.discardRecovery() }
                pending.action()
            }
            DiscardAnswer.Save -> {
                val target = savedUri
                if (target != null) {
                    // Goes on only once the save is confirmed; a failed save leaves the project as it was.
                    saveChecked(target, pending.action)
                } else {
                    afterSave = pending.action
                    saveAsRequested = true
                }
            }
        }
    }

    /** Where the operator chose to save before going on; none (the picker dismissed) keeps everything as it was. */
    fun saveAsAnswered(uri: Uri?) {
        saveAsRequested = false
        val next = afterSave
        afterSave = null
        if (uri == null || next == null) return advance()
        work {
            saveDocument(uri)
            main.post { next() }
        }
    }

    fun dismissMessage() {
        message = null
    }

    fun newProject() = unlessDirty {
        work {
            workspace.newProject().await()
            main.post { projectReplaced() }
            savedUri = null
            hold(null)
        }
    }

    /** Opens a document the operator picked; it joins the recent documents. */
    fun open(uri: Uri) = unlessDirty {
        work {
            val name = displayName(uri)
            claimed(uri) {
                val document = DigestingDocument(ContentProjectDocument(resolver, uri), null)
                val format = workspace.open(document, name).await()
                main.post { projectReplaced() }
                profiles.opened(workspace)
                adopt(uri, format, document.digest)
            }
            remember(uri, name)
        }
    }

    /** Opens a recent document; one whose access is gone is forgotten. */
    fun openRecent(entry: RecentDocuments.Entry) = unlessDirty {
        work {
            val uri = Uri.parse(entry.uri)
            val document = DigestingDocument(ContentProjectDocument(resolver, uri), null)
            val format = try {
                claimed(uri) { workspace.open(document, entry.name).await() }
            } catch (failure: Throwable) {
                val reason = cause(failure).message.orEmpty()
                if ("document_permission" in reason || "document_unavailable" in reason) {
                    recentStore.forget(entry.uri)
                    val entries = recentStore.entries
                    main.post { recent = entries }
                    throw IllegalStateException("${entry.name} is no longer available to OrcaXR; it was removed from recent documents.")
                }
                throw failure
            }
            main.post { projectReplaced() }
            profiles.opened(workspace)
            adopt(uri, format, document.digest)
            remember(uri, entry.name)
        }
    }

    /**
     * Opens a document another app handed over (view or share). It is
     * untrusted input: only a content URI is accepted, read through the same
     * bounded Open as any document, and its one-time grant is not kept.
     */
    fun openIncoming(uri: Uri, forceOpen: Boolean = false) {
        if (uri.scheme != "content") {
            message = DropIntake.NOT_SHARED
            return
        }
        val name = displayName(uri)
        if (!forceOpen && DropIntake.extension(name) == "3mf" && view.hasObjects) {
            pendingThreeMf = PendingThreeMf(uri, name, isIncoming = true)
            return
        }
        unlessDirty {
            work {
                workspace.open(ContentProjectDocument(resolver, uri), name).await()
                main.post { projectReplaced() }
                profiles.opened(workspace)
                // A one-time grant: this window does not write it back, so it holds nothing.
                savedUri = null
                hold(null)
            }
        }
    }

    /** Answers [pendingThreeMf]: open as project, import geometry only, or cancel. */
    fun answerThreeMf(choice: ThreeMfChoice) {
        val pending = pendingThreeMf ?: return
        pendingThreeMf = null
        when (choice) {
            ThreeMfChoice.Project -> if (pending.isIncoming) openIncoming(pending.uri, forceOpen = true) else open(pending.uri)
            ThreeMfChoice.Geometry -> importGeometry(pending.uri)
            ThreeMfChoice.Cancel -> advance()
        }
    }

    /** Handles a document picked from an Open or Import file picker. */
    fun intakePick(uri: Uri, preferImport: Boolean = false) {
        val name = displayName(uri)
        val ext = DropIntake.extension(name)
        val is3mf = ext == "3mf"
        if (is3mf && view.hasObjects) {
            pendingThreeMf = PendingThreeMf(uri, name, isIncoming = false)
        } else if (ext == "step" || ext == "stp") {
            importModel(uri)
        } else if (is3mf || !preferImport) {
            open(uri)
        } else {
            importModel(uri)
        }
    }

    /** Saves to the document "Save as" created; returns false when there is none yet. */
    fun save(): Boolean {
        val target = savedUri ?: return false
        saveChecked(target, null)
        return true
    }

    /** "Save as" to a document the operator picked; refused when another window holds it. */
    fun saveTo(uri: Uri) = work { claimed(uri) { saveDocument(uri) } }

    /**
     * Saves to [uri] — the document this window holds — unless it changed
     * outside OrcaXR since it was last read or written here: then the
     * operator decides first. [then] runs once the save is confirmed.
     */
    private fun saveChecked(uri: Uri, then: (() -> Unit)?) = work {
        val known = knownDigest
        val current = known?.let { DigestingDocument.current(ContentProjectDocument(resolver, uri)) }
        if (known != null && current != known) {
            val name = displayName(uri)
            main.post { pendingConflict = PendingConflict(name, uri, then) }
            return@work
        }
        saveDocument(uri)
        then?.let { main.post(it) }
    }

    fun answerConflict(answer: ConflictAnswer) {
        val pending = pendingConflict ?: return
        pendingConflict = null
        when (answer) {
            ConflictAnswer.Cancel -> advance()
            ConflictAnswer.Overwrite -> work {
                saveDocument(pending.uri)
                pending.then?.let { main.post(it) }
            }
            ConflictAnswer.SaveAs -> {
                afterSave = pending.then ?: {}
                saveAsRequested = true
            }
        }
    }

    /** Saves to [uri] on the worker; it becomes the document "Save" writes to, held by this window. */
    private fun saveDocument(uri: Uri) {
        val name = displayName(uri)
        val document = DigestingDocument(null, ContentProjectDocument(resolver, uri))
        workspace.save(document, name).await()
        savedUri = uri
        knownDigest = document.digest
        hold(uri)
        remember(uri, name)
        main.post { message = "Saved $name." }
    }

    /**
     * Runs [work] holding [uri] for this window. When another window holds
     * it, that window is brought forward and nothing is done here: a document
     * never gets a second writer. A claim the work did not keep is released.
     */
    private fun <T> claimed(uri: Uri, work: () -> T): T {
        val document = uri.toString()
        val previous = held
        owners.claim(document, owner)?.let { other ->
            main.post { other.focus() }
            throw IllegalStateException("That document is open in another OrcaXR window, which was brought forward.")
        }
        return try {
            work()
        } catch (failure: Throwable) {
            if (previous != document) owners.release(document, owner)
            throw failure
        }
    }

    /** The document an Open adopted: held by this window, saved back only in OrcaXR's own format. */
    private fun adopt(uri: Uri, format: ProjectArchiveFormat, digest: String?) {
        savedUri = uri.takeIf { format == ProjectArchiveFormat.CANONICAL }
        hold(uri)
        knownDigest = digest
    }

    /** Holds [uri] (or nothing) as this window's document, releasing the one held before. */
    private fun hold(uri: Uri?) {
        val document = uri?.toString()
        held?.takeIf { it != document }?.let { owners.release(it, owner) }
        held = document
        if (document == null) knownDigest = null
    }

    /**
     * Shares a copy of the project as a 3MF: written to the app's shared cache
     * (replacing the copy shared before) and offered through the system's
     * share sheet with a one-time read grant. The project's saved state is
     * untouched.
     */
    fun share() = work {
        val context = getApplication<Application>()
        val folder = SharedProjects.folder(context).apply { mkdirs() }
        folder.listFiles()?.forEach { it.delete() }
        val name = workspace.view.name.ifBlank { "Untitled project" }.replace(UNSAFE_NAME, "_").take(100) + ".3mf"
        val file = File(folder, name)
        workspace.export(object : ProjectDocumentOutput {
            override fun openOutput() = file.outputStream()
        }).await()
        val uri = SharedProjects.uri(context, file)
        val send = Intent(Intent.ACTION_SEND).setType(SharedProjects.MIME_3MF).putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        // The grant travels with the clip, so the chosen app may read the copy once.
        send.clipData = ClipData.newRawUri(name, uri)
        main.post { shareRequest = Intent.createChooser(send, null) }
    }

    fun shareShown() {
        shareRequest = null
    }

    /** Most recent /api/dropbox upload receipt, kept briefly so the operator can copy its transfer code. */
    var lastDropboxTransfer by mutableStateOf<DropboxUploadResult?>(null)
        private set

    private val dropboxClient by lazy {
        DropboxClient(localNetwork = dev.orcaxr.core.AndroidLocalNetwork.permission(getApplication()))
    }

    fun clearDropboxTransfer() {
        lastDropboxTransfer = null
    }

    /** Exports a read-only .3mf snapshot and uploads it to the paired OrcaXR server's /api/dropbox route. */
    fun sendToDropbox(endpoint: String, serverToken: String) = work {
        val context = getApplication<Application>()
        val name = workspace.view.name.ifBlank { "Untitled project" }.replace(UNSAFE_NAME, "_").take(100) + ".3mf"
        val dir = File(context.cacheDir, "dropbox").apply { mkdirs() }
        val tmp = File(dir, "upload_${System.currentTimeMillis()}.3mf")
        try {
            workspace.export(object : ProjectDocumentOutput {
                override fun openOutput() = tmp.outputStream()
            }).await()
            val receipt = dropboxClient.upload(endpoint, serverToken, tmp, name)
            val ttlSec = ((receipt.expiresAtMs - System.currentTimeMillis()) / 1000L).coerceAtLeast(1L)
            main.post {
                lastDropboxTransfer = receipt
                message = context.getString(R.string.project_dropbox_sent, receipt.filename, ttlSec.toString())
            }
        } finally {
            tmp.delete()
        }
    }

    /** 1-tap pickup of the newest pending project from the paired OrcaXR server's /api/dropbox/latest route. */
    fun receiveLatestFromDropbox(endpoint: String, serverToken: String) = unlessDirty {
        work {
            val pending = dropboxClient.latest(endpoint, serverToken)
            if (pending == null) {
                main.post { message = "No pending project transfer on the server right now." }
                return@work
            }
            openDropboxTransfer(
                endpoint = endpoint,
                id = pending.id,
                serverToken = serverToken,
                claimToken = "",
                fallbackFilename = pending.filename,
            )
        }
    }

    /** Claims a single-use transfer from a pasted transfer code (`orcaxr-dropbox:v1|...` or `id:token`). */
    fun receiveDropboxWithCode(rawCode: String, fallbackEndpoint: String, serverToken: String) = unlessDirty {
        work {
            val parsed = DropboxClient.parseTransferCode(rawCode, fallbackEndpoint)
            openDropboxTransfer(
                endpoint = parsed.endpoint,
                id = parsed.id,
                serverToken = serverToken,
                claimToken = parsed.token,
                fallbackFilename = "project.3mf",
            )
        }
    }

    private fun openDropboxTransfer(
        endpoint: String,
        id: String,
        serverToken: String,
        claimToken: String,
        fallbackFilename: String,
    ) {
        val context = getApplication<Application>()
        val dir = File(context.cacheDir, "dropbox").apply { mkdirs() }
        val tmp = File(dir, "download_${System.currentTimeMillis()}.3mf")
        try {
            val downloaded = dropboxClient.download(
                endpoint = endpoint,
                id = id,
                targetFile = tmp,
                serverToken = serverToken,
                claimToken = claimToken,
                fallbackFilename = fallbackFilename,
            )
            workspace.open(
                object : ProjectDocumentInput {
                    override val reportedLength: Long? get() = downloaded.file.length()
                    override fun openInput() = downloaded.file.inputStream()
                },
                downloaded.filename,
            ).await()
            main.post { projectReplaced() }
            profiles.opened(workspace)
            savedUri = null
            hold(null)
            main.post { message = context.getString(R.string.project_dropbox_received, downloaded.filename) }
        } finally {
            tmp.delete()
        }
    }

    private fun showImportPreview(filename: String, candidate: ProjectActorImport) {
        val preview = JSONObject(candidate.preview)
        val notices = buildList {
            for (field in listOf("repairs", "conflicts", "droppedFields", "diagnostics")) {
                val list = preview.optJSONArray(field) ?: continue
                for (index in 0 until list.length()) {
                    val notice = list.optJSONObject(index) ?: continue
                    notice.optString("message").takeIf { it.isNotEmpty() }?.let(::add)
                }
            }
        }
        val required = preview.optJSONArray("requiredAcknowledgementIds")
        val acknowledgements = List(required?.length() ?: 0) { required!!.getString(it) }
        val objects = preview.optJSONObject("counts")?.optInt("objects") ?: 0
        main.post { pendingImport = PendingImport(filename, objects, notices, candidate.blocked, candidate, acknowledgements) }
    }

    /** Prepares a model import and shows its preview; nothing changes until it is accepted. */
    fun importModel(uri: Uri) = work {
        val filename = displayName(uri)
        val ext = DropIntake.extension(filename)
        val candidate = if (ext == "step" || ext == "stp") {
            val jobId = java.util.UUID.randomUUID().toString().replace("-", "")
            val job = dev.orcaxr.core.LocalSlicing.stageStepImport(engineJobs, jobId) { out ->
                ContentProjectDocument(resolver, uri).openInput().use { it.copyTo(out) }
            }
            try {
                val end = engine.runStepImport(job, { _, _ -> }, { false })
                val reported = (end as? dev.orcaxr.core.LocalEngineEnd.Reported)?.result
                val completed = reported as? dev.orcaxr.core.LocalEngineResult.MeshCompleted
                    ?: throw IllegalStateException((reported as? dev.orcaxr.core.LocalEngineResult.Failed)?.message ?: "STEP import failed.")
                val part = File(engineJobs, "$jobId.stl")
                val (stlBytes, _) = dev.orcaxr.core.LocalSlicing.claimMesh(job.output, completed, part)
                val stlName = filename.substringBeforeLast('.', filename) + ".stl"
                workspace.prepareImport(object : ProjectDocumentInput {
                    override val reportedLength: Long? = stlBytes.size.toLong()
                    override fun openInput() = java.io.ByteArrayInputStream(stlBytes)
                }, stlName).await()
            } finally {
                dev.orcaxr.core.LocalSlicing.discard(job.directory)
            }
        } else {
            workspace.prepareImport(ContentProjectDocument(resolver, uri), filename).await()
        }
        showImportPreview(filename, candidate)
    }

    /** Prepares a 3MF geometry-only import and shows its preview; nothing changes until it is accepted. */
    fun importGeometry(uri: Uri) = work {
        val filename = displayName(uri)
        val candidate = workspace.prepareGeometryImport(ContentProjectDocument(resolver, uri), filename).await()
        showImportPreview(filename, candidate)
    }

    /** Accepts the previewed import with every change it listed, or drops it. */
    fun answerImport(accept: Boolean) {
        val pending = pendingImport ?: return
        pendingImport = null
        work {
            pending.candidate.use { candidate ->
                if (accept) workspace.commitImport(candidate, pending.acknowledgements).await()
            }
        }
    }

    /**
     * Stages, validates, and commits an external model import for MCP `model_import`
     * (`upload_handle` file or user-granted `content://` URI), routing STEP/STP through
     * [LocalEngineClient.runStepImport] and 3MF through geometry-only merge, then returning
     * the committed object IDs, bed bounds, and inline printability summary.
     */
    fun importExternalModelForMcp(
        filename: String,
        input: ProjectDocumentInput,
        targetPlateId: String? = null,
    ): CompletableFuture<McpImportedModelReport> = started.thenApply { ws ->
        val ext = DropIntake.extension(filename)
        val beforeIds = view.rows
            .mapNotNull { row ->
                val obj = ((row.entity as? ProjectIntents.OptionalObjectTreeEntity.Value)?.value
                    as? ProjectIntents.ObjectTreeEntity.Object)?.value ?: return@mapNotNull null
                String(CharArray(obj.size) { i -> obj[i].toChar() })
            }
            .toSet()

        val candidate = when (ext) {
            "step", "stp" -> {
                val jobId = java.util.UUID.randomUUID().toString().replace("-", "")
                val job = dev.orcaxr.core.LocalSlicing.stageStepImport(engineJobs, jobId) { out ->
                    input.openInput().use { it.copyTo(out) }
                }
                try {
                    val end = engine.runStepImport(job, { _, _ -> }, { false })
                    val reported = (end as? dev.orcaxr.core.LocalEngineEnd.Reported)?.result
                    val completed = reported as? dev.orcaxr.core.LocalEngineResult.MeshCompleted
                        ?: throw IllegalStateException(
                            (reported as? dev.orcaxr.core.LocalEngineResult.Failed)?.message ?: "STEP import failed.",
                        )
                    val part = File(engineJobs, "$jobId.stl")
                    val (stlBytes, _) = dev.orcaxr.core.LocalSlicing.claimMesh(job.output, completed, part)
                    val stlName = filename.substringBeforeLast('.', filename) + ".stl"
                    ws.prepareImport(
                        object : ProjectDocumentInput {
                            override val reportedLength: Long = stlBytes.size.toLong()
                            override fun openInput() = java.io.ByteArrayInputStream(stlBytes)
                        },
                        stlName,
                    ).get()
                } finally {
                    dev.orcaxr.core.LocalSlicing.discard(job.directory)
                }
            }
            "3mf" -> ws.prepareGeometryImport(input, filename).get()
            else -> ws.prepareImport(input, filename).get()
        }

        val acknowledgements = mutableListOf<String>()
        var previewObjectCount = 0
        candidate.use { staged ->
            if (staged.blocked) {
                throw IllegalStateException("Import blocked by validation rules for $filename")
            }
            val preview = JSONObject(staged.preview)
            val req = preview.optJSONArray("requiredAcknowledgementIds")
            if (req != null) {
                for (i in 0 until req.length()) {
                    acknowledgements.add(req.getString(i))
                }
            }
            previewObjectCount = preview.optJSONObject("counts")?.optInt("objects") ?: 0
            ws.commitImport(staged, acknowledgements).get()
        }

        val newObjectIds = view.rows
            .mapNotNull { row ->
                val obj = ((row.entity as? ProjectIntents.OptionalObjectTreeEntity.Value)?.value
                    as? ProjectIntents.ObjectTreeEntity.Object)?.value ?: return@mapNotNull null
                String(CharArray(obj.size) { i -> obj[i].toChar() })
            }
            .filter { it !in beforeIds }
        val audit = ws.auditPrintability(targetPlateId).get()
        val summary = (audit as? ProjectIntents.PrintabilityReport.Summary)?.value
        McpImportedModelReport(
            filename = filename,
            extension = ext,
            objectIds = newObjectIds,
            importedCount = if (newObjectIds.isNotEmpty()) newObjectIds.size else previewObjectCount,
            bed = view.bed,
            printability = summary,
        )
    }

    /** Commits a pre-baked parametric object onto the active plate as one undoable step. */
    fun upsertParametricObjectForMcp(
        objectJson: String,
        payloads: List<dev.orcaxr.core.StagedPayload>,
        replaceObjectId: String? = null,
        allowOverride: Boolean = false,
        targetPlateId: String? = null,
    ): CompletableFuture<Long?> = started.thenCompose { ws ->
        val plateId = targetPlateId
            ?: view.activePlate?.id
            ?: throw IllegalStateException("No build plate is active.")
        ws.upsertParametricObject(plateId, objectJson, payloads, replaceObjectId, allowOverride)
    }

    /** Strips parametric binding from [objectId] in one undoable step. */
    fun detachParametricObjectForMcp(objectId: String): CompletableFuture<Long?> =
        started.thenCompose { ws -> ws.detachParametricObject(objectId) }

    /** Creates a [ProjectDocumentInput] for a user-granted `content://` URI. */
    fun openContentDocumentForMcp(uri: Uri): Pair<String, ProjectDocumentInput> {
        val name = displayName(uri)
        return name to ContentProjectDocument(resolver, uri)
    }

    data class McpImportedModelReport(
        val filename: String,
        val extension: String,
        val objectIds: List<String>,
        val importedCount: Int,
        val bed: dev.orcaxr.core.WorkspaceBed,
        val printability: ProjectIntents.PrintabilitySummary?,
    )

    /** The plate's slice preflight as the project stands ([ProjectWorkspace.preflight]), against
     * the chosen profile — or the project's own configuration while an opened project owns it. */
    override fun preflight(plateId: String): CompletableFuture<ProjectPlatePreflight> =
        started.thenCompose { it.preflight(plateId, profiles::target) }

    /** Chooses a printer; its processes and filaments are reconciled as the browser's pickers do. */
    fun chooseMachine(id: String) = work { profiles.select(workspace, machine = id) }
    fun chooseProcess(id: String) = work { profiles.select(workspace, process = id) }
    /** Chooses head [index]'s filament (the first is the profile's own). */
    fun chooseFilament(index: Int, id: String) = work { profiles.selectHead(workspace, index, id) }

    // ---- The project's filaments: the Filaments list and the selection filament bar ----

    /** Pending confirmation when removing a physical filament that is still used in the project. */
    data class PendingFilamentRemoval(
        val slotLabel: String,
        val filamentId: String,
        val name: String,
        val colorHex: String,
        val usageSummary: String,
        val requiresPhysicalReplacement: Boolean,
        val choices: List<dev.orcaxr.core.FilamentOption>,
        val defaultReplacementId: String,
    )

    var pendingFilamentRemoval by mutableStateOf<PendingFilamentRemoval?>(null)
        private set

    fun cancelRemoveFilament() {
        pendingFilamentRemoval = null
    }

    fun confirmRemoveFilament(replacementId: String) {
        val pending = pendingFilamentRemoval ?: return
        pendingFilamentRemoval = null
        work {
            workspace.removePhysicalFilament(pending.filamentId, replacementId).get()
            profiles.follow(workspace.view.filamentSlots)
            val repName = view.filaments.options.firstOrNull { it.id == replacementId }?.name
            main.post {
                message = if (repName != null) {
                    "Reassigned uses to $repName and removed ${pending.slotLabel}."
                } else {
                    "Removed ${pending.slotLabel}."
                }
            }
        }
    }

    /** Adds a filament slot (the browser's "+"), one undoable step; past sixteen it is refused in the browser's words. */
    fun addFilament() = work { profiles.editSlot(workspace, SlotEdit.Add) }
    /**
     * Removes extra filament slot [index] (the browser's Del), working in both authored
     * and catalog-profile modes. Unused slots are removed immediately in one undoable step;
     * in-use slots open a reassignment confirmation dialog pre-selecting the closest available head.
     */
    fun removeFilament(index: Int) {
        val physical = view.filaments.options.filter { !it.mixed }
        if (physical.size <= 1) {
            message = "At least one filament is required."
            return
        }
        val target = physical.getOrNull(index) ?: return
        val slotLabel = "A-${index + 1}"
        val extruders = profilesView.extruders.coerceAtLeast(1)
        work {
            val usage = workspace.modelColorUsage(ProjectIntents.ModelColorScope.Project(ProjectIntents.Empty)).get()
            val entry = usage.entries.firstOrNull {
                (it.filamentId as? ProjectIntents.OptionalId.Value)?.let { v -> textFromUnits(v.value) } == target.id
            }
            val usedByMixed = view.filaments.options.any { opt ->
                opt.mixed && opt.recipe.any { it.filamentId == target.id }
            }
            val hasUsage = usedByMixed || (entry != null && (
                entry.objectCount > 0L ||
                    entry.volumeCount > 0L ||
                    entry.layerRangeCount > 0L ||
                    entry.layerEventCount > 0L ||
                    entry.paintedFacetCount > 0L ||
                    entry.referencedByWipeTower ||
                    entry.referencedByLayerEventCount > 0L
                ))
            if (!hasUsage) {
                workspace.removePhysicalFilament(target.id, null).get()
                profiles.follow(workspace.view.filamentSlots)
                main.post { message = "Removed $slotLabel (${target.name})." }
                return@work
            }
            val remainingEnabled = view.filaments.options.filter { opt ->
                opt.enabled && opt.id != target.id && (!usedByMixed || !opt.mixed)
            }
            if (remainingEnabled.isEmpty()) {
                main.post { message = "Cannot remove $slotLabel: no other enabled filament is available to reassign its uses." }
                return@work
            }
            // Prefer available printer heads (toolId < extruders), breaking ties by ΔE2000 color similarity.
            val sortedChoices = remainingEnabled.sortedWith(
                compareBy<dev.orcaxr.core.FilamentOption>(
                    { opt -> if (!opt.mixed && (opt.toolId ?: Int.MAX_VALUE) < extruders) 0 else if (!opt.mixed) 1 else 2 },
                    { opt -> ColorMath.deltaE2000(target.color, opt.color) },
                    { opt -> opt.toolId ?: Int.MAX_VALUE },
                ),
            )
            val summaryParts = buildList {
                if (entry != null) {
                    if (entry.objectCount > 0L) add(if (entry.objectCount == 1L) "1 object" else "${entry.objectCount} objects")
                    if (entry.volumeCount > 0L) add(if (entry.volumeCount == 1L) "1 part" else "${entry.volumeCount} parts")
                    if (entry.layerRangeCount > 0L) add(if (entry.layerRangeCount == 1L) "1 height range" else "${entry.layerRangeCount} height ranges")
                    if (entry.layerEventCount > 0L) add(if (entry.layerEventCount == 1L) "1 layer swap" else "${entry.layerEventCount} layer swaps")
                    if (entry.paintedFacetCount > 0L) add("${entry.paintedFacetCount} painted facets")
                    if (entry.referencedByWipeTower) add("wipe tower")
                }
                if (usedByMixed) add("virtual mixed recipe")
            }
            val summary = summaryParts.joinToString(", ").ifEmpty { "active project assignments" }
            main.post {
                pendingFilamentRemoval = PendingFilamentRemoval(
                    slotLabel = slotLabel,
                    filamentId = target.id,
                    name = target.name,
                    colorHex = target.color,
                    usageSummary = summary,
                    requiresPhysicalReplacement = usedByMixed,
                    choices = sortedChoices,
                    defaultReplacementId = sortedChoices.first().id,
                )
            }
        }
    }
    /** Slot [index]'s colour, `#rrggbb`. */
    fun recolorFilament(index: Int, color: String) = work { profiles.editSlot(workspace, SlotEdit.Color(index, color)) }
    /** Head [index]'s nozzle. */
    fun setFilamentNozzle(index: Int, nozzle: String) = work { profiles.editSlot(workspace, SlotEdit.Nozzle(index, nozzle)) }

    /** What the selection filament bar's last press did, as the bar says it. */
    var filamentStatus by mutableStateOf<Filaments.Status?>(null)
        private set

    /**
     * The selection filament bar's press: [filamentId] (null: the object
     * default) for every scope the selection can assign, as one undoable step;
     * the bar says what happened, a refusal in the browser's words.
     */
    fun assignFilament(filamentId: String?, name: String) {
        filamentStatus = Filaments.Status.Assigning
        work {
            val failure = runCatching { workspace.assignFilament(filamentId).await() }.exceptionOrNull()?.let(::cause)
            main.post { filamentStatus = Filaments.finished(filamentId, name, failure) }
        }
    }

    /**
     * Remaps filament assignments according to [mapping] across the selection (or active plate),
     * committed atomically in a single undoable step.
     */
    fun remapFilaments(mapping: Map<String, String>): java.util.concurrent.CompletableFuture<Int?> =
        workspace.remapFilaments(mapping)

    // ---- Sync filaments from printer & Recreate model colors ----

    var recreateColorsPlan by mutableStateOf<RecreateModelColorsPlan?>(null)
        private set
    var recreateColorsBusy by mutableStateOf(false)
        private set

    private var pendingRecreateSlots: List<ProjectIntents.MoonrakerFilamentSlot> = emptyList()

    /** Adopts loaded filaments from the printer into the project as one undoable command. */
    fun syncFilamentsFromPrinter(slots: List<ProjectIntents.MoonrakerFilamentSlot>) {
        if (slots.isEmpty()) {
            message = getApplication<Application>().getString(R.string.the_printer_reported_no_loaded)
            return
        }
        work {
            val printerSlots = slots.map { s ->
                ProjectIntents.PrinterSlot(
                    toolId = s.slotIndex,
                    color = s.colorHex,
                    material = s.material,
                    subType = s.subType,
                    vendor = if (s.vendor.isEmpty()) ProjectIntents.OptionalText.Absent(ProjectIntents.Empty) else ProjectIntents.OptionalText.Value(s.vendor),
                    presetId = ProjectIntents.OptionalText.Absent(ProjectIntents.Empty),
                    presetHash = ProjectIntents.OptionalText.Absent(ProjectIntents.Empty),
                    nozzleDiameterMm = ProjectIntents.OptionalFinite.Absent(ProjectIntents.Empty),
                    config = ProjectIntents.OptionalJsonText.Absent(ProjectIntents.Empty),
                )
            }
            val newIds = List(32) { java.util.UUID.randomUUID().toString() }
            val failure = runCatching { workspace.syncPhysicalFilaments(printerSlots, newIds).get() }.exceptionOrNull()?.let(::cause)
            if (failure != null) {
                main.post { message = failure.message ?: failure.javaClass.simpleName }
                return@work
            }
            val rebound = profiles.adoptPrinterFilaments(workspace, slots)
            main.post {
                val parts = mutableListOf<String>()
                if (rebound.rebound.isNotEmpty()) {
                    parts += "rebound ${rebound.rebound.size} preset(s)"
                }
                if (rebound.unmatched.isNotEmpty()) {
                    parts += "unmatched: ${rebound.unmatched.joinToString { "${it.second} on tool ${it.first + 1}" }}"
                }
                message = if (parts.isEmpty()) {
                    "Synced filaments from printer: ${slots.size} slot(s)."
                } else {
                    "Synced filaments from printer: ${slots.size} slot(s) (${parts.joinToString("; ")})."
                }
            }
        }
    }

    /** Opens the Recreate Model Colors confirmation dialog using canonical Rust `modelColorUsage` (no 8 MiB exportJson). */
    fun openRecreateColors(printerSlots: List<ProjectIntents.MoonrakerFilamentSlot> = emptyList()) {
        if (recreateColorsBusy) return
        recreateColorsBusy = true
        pendingRecreateSlots = printerSlots
        work {
            val usage = runCatching {
                workspace.modelColorUsage(ProjectIntents.ModelColorScope.Project(ProjectIntents.Empty)).get()
            }.getOrNull()
            if (usage == null) {
                main.post {
                    recreateColorsBusy = false
                    message = "Could not read project state for color matching."
                }
                return@work
            }
            val convertedSlots = printerSlots.map { s ->
                ProjectIntents.PrinterSlot(
                    toolId = s.slotIndex,
                    color = s.colorHex,
                    material = s.material,
                    subType = s.subType,
                    vendor = if (s.vendor.isEmpty()) ProjectIntents.OptionalText.Absent(ProjectIntents.Empty) else ProjectIntents.OptionalText.Value(s.vendor),
                    presetId = ProjectIntents.OptionalText.Absent(ProjectIntents.Empty),
                    presetHash = ProjectIntents.OptionalText.Absent(ProjectIntents.Empty),
                    nozzleDiameterMm = ProjectIntents.OptionalFinite.Absent(ProjectIntents.Empty),
                    config = ProjectIntents.OptionalJsonText.Absent(ProjectIntents.Empty),
                )
            }
            val plan = RecreateModelColorsEngine.planRecreateModelColorsFromUsage(view, usage, convertedSlots)
            main.post {
                recreateColorsBusy = false
                if (plan.matches.isEmpty()) {
                    message = getApplication<Application>().getString(R.string.recreate_colors_no_colors)
                } else {
                    recreateColorsPlan = plan
                }
            }
        }
    }

    // ---- Change Model Colors (`model_remap_colors`) ----

    var changeModelColors by mutableStateOf(ChangeModelColorsDraftState())
        private set

    /** True immediately after an atomic remap succeeds so the shell can offer an Undo snackbar action. */
    var changeModelColorsUndoToken by mutableStateOf(0)
        private set

    @Volatile private var changeColorsGuard: ProjectIntents.SessionGuard? = null
    @Volatile private var changeColorsVolumeBindings: Map<String, String?> = emptyMap()
    private val changeColorsQuerySeq = java.util.concurrent.atomic.AtomicLong(0L)

    /** Wired by `WorkspaceScreen` to push live preview tints/paint to `SceneSync` on `"project-scene"`. */
    var onColorRemapPreviewChanged: ((
        revision: Long,
        scopeObjectIds: Set<String>?,
        volumeFilamentIds: Map<String, String?>,
        colorBySource: Map<String?, Int>,
    ) -> Unit)? = null

    /** Wired by `WorkspaceScreen` to clear transient preview tints/paint on `SceneSync`. */
    var onColorRemapPreviewCleared: (() -> Unit)? = null

    /** Public accessor for selected parent object IDs (used by MCP/Voice scope resolution). */
    fun selectedObjectIds(): List<String> = selectedObjectIdsOf(view)

    private fun unwrapEntity(opt: ProjectIntents.OptionalObjectTreeEntity): ProjectIntents.ObjectTreeEntity? =
        (opt as? ProjectIntents.OptionalObjectTreeEntity.Value)?.value

    private fun selectedObjectIdsOf(currentView: ProjectView): List<String> {
        val ids = LinkedHashSet<String>()
        val ownerByEntity = HashMap<String, String>()
        for (row in currentView.rows) {
            val entity = unwrapEntity(row.entity)
            val owner = unwrapEntity(row.owner) as? ProjectIntents.ObjectTreeEntity.Object
            if (owner != null) {
                val ownerId = textFromUnits(owner.value)
                when (entity) {
                    is ProjectIntents.ObjectTreeEntity.Instance -> ownerByEntity[textFromUnits(entity.value)] = ownerId
                    is ProjectIntents.ObjectTreeEntity.Volume -> ownerByEntity[textFromUnits(entity.value)] = ownerId
                    is ProjectIntents.ObjectTreeEntity.LayerRange -> ownerByEntity[textFromUnits(entity.value)] = ownerId
                    else -> {}
                }
            }
        }
        for (ref in currentView.selection.refs) {
            when (ref) {
                is ProjectIntents.SelectionEntity.Object -> ids.add(textFromUnits(ref.value))
                is ProjectIntents.SelectionEntity.Instance -> ownerByEntity[textFromUnits(ref.value)]?.let(ids::add)
                is ProjectIntents.SelectionEntity.Volume -> ownerByEntity[textFromUnits(ref.value)]?.let(ids::add)
                is ProjectIntents.SelectionEntity.LayerRange -> ownerByEntity[textFromUnits(ref.value)]?.let(ids::add)
                else -> {}
            }
        }
        if (ids.isEmpty() && currentView.selection.refs.isNotEmpty()) {
            for (row in currentView.rows) {
                if (row.selected) {
                    (unwrapEntity(row.entity) as? ProjectIntents.ObjectTreeEntity.Object)?.value?.let { ids.add(textFromUnits(it)) }
                }
            }
        }
        return ids.toList()
    }

    private fun textFromUnits(units: List<Int>): String = String(CharArray(units.size) { units[it].toChar() })

    private fun onProjectViewUpdatedForChangeColors(next: ProjectView) {
        val current = changeModelColors
        if (!current.isOpen || current.applying) return
        val liveRev = next.revision?.revision
        val liveHash = next.revision?.semanticHash
        val becameStale = current.revision > 0L && liveRev != null &&
            (liveRev != current.revision || (liveHash != null && liveHash != current.semanticHash))
        val liveSelected = selectedObjectIdsOf(next)
        val drifted = current.scopeMode == ChangeModelColorsScopeMode.SELECTED &&
            liveSelected.isNotEmpty() &&
            liveSelected.toSet() != current.pinnedObjectIds.toSet()
        if (becameStale) {
            sceneSync?.clearColorRemapPreview()
            onColorRemapPreviewCleared?.invoke()
            changeModelColors = current.copy(stale = true, selectionDrifted = drifted, options = next.filaments.options)
        } else if (drifted != current.selectionDrifted || next.filaments.options != current.options) {
            changeModelColors = current.copy(selectionDrifted = drifted, options = next.filaments.options)
        }
    }

    /**
     * Opens the non-blocking Change Model Colors sheet (from toolbar, selection bar, inspector,
     * Android XR, or Voice ambiguity/stale handoff).
     */
    fun openChangeModelColors(
        initialScope: ChangeModelColorsScopeMode? = null,
        explicitObjectIds: List<String>? = null,
        prefillDestinations: Map<String?, String>? = null,
        handoffNote: String? = null,
        capturedGuard: ProjectIntents.SessionGuard? = null,
    ) {
        val currentView = view
        val selected = explicitObjectIds?.takeIf { it.isNotEmpty() } ?: selectedObjectIdsOf(currentView)
        val activePlateId = currentView.activePlate?.id ?: currentView.plateList.firstOrNull()?.id
        val mode = initialScope ?: when {
            selected.isNotEmpty() -> ChangeModelColorsScopeMode.SELECTED
            activePlateId != null -> ChangeModelColorsScopeMode.ACTIVE_PLATE
            else -> ChangeModelColorsScopeMode.PROJECT
        }
        changeColorsGuard = capturedGuard
        changeModelColors = ChangeModelColorsDraftState(
            isOpen = true,
            scopeMode = mode,
            pinnedObjectIds = selected,
            activePlateId = activePlateId,
            loading = true,
            handoffNote = handoffNote,
            options = currentView.filaments.options,
        )
        loadChangeModelColorsUsage(preserveDraft = false, prefillDestinations = prefillDestinations)
    }

    fun closeChangeModelColors() {
        changeColorsQuerySeq.incrementAndGet()
        changeColorsGuard = null
        changeColorsVolumeBindings = emptyMap()
        sceneSync?.clearColorRemapPreview()
        onColorRemapPreviewCleared?.invoke()
        if (changeModelColors.isOpen) {
            changeModelColors = ChangeModelColorsDraftState()
        }
    }

    fun selectChangeColorsScope(mode: ChangeModelColorsScopeMode) {
        val current = changeModelColors
        if (!current.isOpen || current.applying) return
        val pinned = if (mode == ChangeModelColorsScopeMode.SELECTED && current.pinnedObjectIds.isEmpty()) {
            selectedObjectIdsOf(view)
        } else {
            current.pinnedObjectIds
        }
        if (mode == ChangeModelColorsScopeMode.SELECTED && pinned.isEmpty()) return
        changeModelColors = current.copy(scopeMode = mode, pinnedObjectIds = pinned, loading = true, errorMessage = null)
        loadChangeModelColorsUsage(preserveDraft = true, prefillDestinations = null)
    }

    fun updateChangeColorsSelection() {
        val current = changeModelColors
        if (!current.isOpen || current.applying) return
        val selected = selectedObjectIdsOf(view)
        if (selected.isEmpty()) return
        changeModelColors = current.copy(
            scopeMode = ChangeModelColorsScopeMode.SELECTED,
            pinnedObjectIds = selected,
            selectionDrifted = false,
            loading = true,
            errorMessage = null,
        )
        loadChangeModelColorsUsage(preserveDraft = true, prefillDestinations = null)
    }

    fun reloadChangeColorsAfterStale() {
        val current = changeModelColors
        if (!current.isOpen || current.applying) return
        changeColorsGuard = null
        changeModelColors = current.copy(stale = false, unknownOutcome = false, loading = true, errorMessage = null)
        loadChangeModelColorsUsage(preserveDraft = true, prefillDestinations = null)
    }

    fun setChangeColorsDestination(sourceFilamentId: String?, destinationFilamentId: String) {
        val current = changeModelColors
        if (!current.isOpen || current.applying) return
        val next = ChangeModelColorsDraftLogic.withDestination(current, sourceFilamentId, destinationFilamentId)
        changeModelColors = next
        syncChangeColorsLivePreview(next)
    }

    fun swapChangeColorsFirstTwo() {
        val current = changeModelColors
        if (!current.isOpen || current.applying) return
        val next = ChangeModelColorsDraftLogic.swapFirstTwo(current)
        changeModelColors = next
        syncChangeColorsLivePreview(next)
    }

    fun autoMatchChangeColors() {
        val current = changeModelColors
        if (!current.isOpen || current.applying) return
        val next = ChangeModelColorsDraftLogic.autoMatchCurrentColors(current)
        changeModelColors = next
        syncChangeColorsLivePreview(next)
    }

    fun resetChangeColorsDraft() {
        val current = changeModelColors
        if (!current.isOpen || current.applying) return
        val next = ChangeModelColorsDraftLogic.resetDraft(current)
        changeModelColors = next
        sceneSync?.clearColorRemapPreview()
        onColorRemapPreviewCleared?.invoke()
    }

    fun applyChangeModelColors() {
        val current = changeModelColors
        if (!current.isOpen || current.applying || current.stale) return
        val scope = ChangeModelColorsDraftLogic.wireScope(current) ?: return
        val mappings = ChangeModelColorsDraftLogic.buildMappings(current)
        if (mappings.isEmpty()) return
        val guard = changeColorsGuard
        changeModelColors = current.copy(applying = true, errorMessage = null, unknownOutcome = false)
        sceneSync?.clearColorRemapPreview()
        onColorRemapPreviewCleared?.invoke()
        work {
            val result = runCatching {
                workspace.remapModelColors(scope = scope, mappings = mappings, guard = guard).get()
            }
            main.post {
                val receipt = result.getOrNull()
                if (receipt != null) {
                    if (receipt.receiptUnavailable) {
                        changeModelColors = changeModelColors.copy(
                            applying = false,
                            unknownOutcome = true,
                            errorMessage = getApplication<Application>().getString(R.string.change_colors_unknown_outcome),
                        )
                    } else if (receipt.emptyEffectiveDelta) {
                        closeChangeModelColors()
                        message = getApplication<Application>().getString(R.string.change_colors_no_changes_toast)
                    } else {
                        closeChangeModelColors()
                        message = getApplication<Application>().getString(
                            R.string.change_colors_applied_toast,
                            mappings.size.toString(),
                        )
                        changeModelColorsUndoToken += 1
                    }
                } else {
                    val err = result.exceptionOrNull()?.let(::cause)
                    val msg = err?.message ?: err?.javaClass?.simpleName ?: "Remap failed"
                    val isStale = msg.contains("stale", ignoreCase = true) || msg.contains("changed", ignoreCase = true)
                    changeModelColors = changeModelColors.copy(
                        applying = false,
                        stale = isStale,
                        errorMessage = if (isStale) {
                            getApplication<Application>().getString(R.string.change_colors_warning_stale)
                        } else {
                            msg
                        },
                    )
                }
            }
        }
    }

    private fun loadChangeModelColorsUsage(
        preserveDraft: Boolean,
        prefillDestinations: Map<String?, String>?,
    ) {
        val snapshotState = changeModelColors
        val scope = ChangeModelColorsDraftLogic.wireScope(snapshotState)
        if (scope == null) {
            changeModelColors = snapshotState.copy(loading = false, rows = emptyList())
            onColorRemapPreviewCleared?.invoke()
            return
        }
        val token = changeColorsQuerySeq.incrementAndGet()
        val unassignedLabel = getApplication<Application>().getString(R.string.change_colors_default_unassigned)
        work {
            val outcome = runCatching {
                val guard = changeColorsGuard ?: workspace.captureSessionGuard().get()
                val usage = workspace.modelColorUsage(scope).get()
                val bindings = workspace.volumeFilamentBindings(scope).get()
                Triple(guard, usage, bindings)
            }
            main.post {
                if (changeColorsQuerySeq.get() != token || !changeModelColors.isOpen) return@post
                val triple = outcome.getOrNull()
                if (triple == null) {
                    val err = outcome.exceptionOrNull()?.let(::cause)
                    if (err is java.util.concurrent.CancellationException) return@post
                    changeModelColors = changeModelColors.copy(
                        loading = false,
                        errorMessage = err?.message ?: "Could not inspect model colors",
                    )
                    onColorRemapPreviewCleared?.invoke()
                    return@post
                }
                val (guard, usage, bindings) = triple
                changeColorsGuard = guard
                changeColorsVolumeBindings = bindings
                val next = ChangeModelColorsDraftLogic.applyUsageReply(
                    current = changeModelColors,
                    reply = usage,
                    options = view.filaments.options,
                    defaultUnassignedLabel = unassignedLabel,
                    preserveDraft = preserveDraft,
                    prefillDestinations = prefillDestinations,
                )
                changeModelColors = next
                syncChangeColorsLivePreview(next)
            }
        }
    }

    private fun syncChangeColorsLivePreview(state: ChangeModelColorsDraftState) {
        val colorMap = ChangeModelColorsDraftLogic.buildPreviewColorMap(state)
        if (colorMap.isEmpty()) {
            sceneSync?.clearColorRemapPreview()
            onColorRemapPreviewCleared?.invoke()
            return
        }
        val scopeObjects: Set<String>? = when (state.scopeMode) {
            ChangeModelColorsScopeMode.SELECTED -> state.pinnedObjectIds.toSet()
            ChangeModelColorsScopeMode.ACTIVE_PLATE -> {
                val activePlate = state.activePlateId
                if (activePlate == null) null
                else view.rows.mapNotNull { row ->
                    (unwrapEntity(row.entity) as? ProjectIntents.ObjectTreeEntity.Object)?.value?.let(::textFromUnits)
                }.toSet().takeIf { it.isNotEmpty() }
            }
            ChangeModelColorsScopeMode.PROJECT -> null
        }
        sceneSync?.setColorRemapPreview(state.revision, scopeObjects, changeColorsVolumeBindings, colorMap)
        onColorRemapPreviewChanged?.invoke(state.revision, scopeObjects, changeColorsVolumeBindings, colorMap)
    }

    /** Closes the Recreate Model Colors dialog without applying. */
    fun closeRecreateColors() {
        recreateColorsPlan = null
        pendingRecreateSlots = emptyList()
    }

    /** Applies the Recreate Model Colors plan with optional user overrides. */
    fun applyRecreateColors(overrides: Map<String, String>) {
        val plan = recreateColorsPlan ?: return
        val adoptSlots = pendingRecreateSlots
        recreateColorsPlan = null
        pendingRecreateSlots = emptyList()
        recreateColorsBusy = true
        work {
            val command = RecreateModelColorsEngine.buildRecreateCommand(plan, overrides)
            val failure = runCatching { workspace.recreateModelColors(command).get() }.exceptionOrNull()?.let(::cause)
            if (failure == null && adoptSlots.isNotEmpty()) {
                profiles.adoptPrinterFilaments(workspace, adoptSlots)
            }
            main.post {
                recreateColorsBusy = false
                if (failure == null) {
                    message = getApplication<Application>().getString(R.string.recreate_colors_applied)
                } else {
                    message = failure.message ?: failure.javaClass.simpleName
                }
            }
        }
    }

    // ---- The virtual filament library ----


    /** The shared core's dialog exchanges. */
    private val dialogs = object : VirtualFilamentDialogs.Exchange {
        override fun opening(library: VirtualFilamentLibrary, operation: VirtualFilamentOperation, filamentId: String?) =
            VirtualFilaments.opening(library, operation, filamentId)
        override fun validate(library: VirtualFilamentLibrary, form: VirtualFilamentForm, search: VirtualFilamentSearch?) =
            VirtualFilaments.validate(library, form, search)
    }
    /** The pinned Match search's thread (the browser's search worker). */
    private val searches = Executors.newSingleThreadExecutor { runnable -> Thread(runnable, "virtual-filament-search") }
    private var searchToken = 0L

    /** The open author dialog, if any (main thread). */
    var virtualAuthor by mutableStateOf<VirtualFilamentDialogs.Author?>(null)
        private set
    /** The open delete dialog, if any. */
    var virtualDelete by mutableStateOf<VirtualFilamentDialogs.Delete?>(null)
        private set
    /** What the library's last operation reported, instead of its own status. */
    var virtualStatus by mutableStateOf<VirtualFilamentDialogs.Status?>(null)
        private set
    /** Why the library's last enable or disable changed nothing. */
    var virtualFailure by mutableStateOf<VirtualFilamentDialogs.Failure?>(null)
        private set
    /** An enable or disable in flight. */
    var virtualBusy by mutableStateOf(false)
        private set

    private fun shownLibrary(): VirtualFilamentLibrary? = (view.virtualFilaments as? VirtualFilamentLibraryResult.Shown)?.library

    /** Opens the author dialog for [operation] on [row] (none when adding), its fields as the browser opens them. */
    fun openVirtualFilament(operation: VirtualFilamentOperation, row: VirtualFilamentRow?) {
        if (virtualAuthor != null || virtualDelete != null) return
        val library = shownLibrary() ?: return
        virtualAuthor = runCatching { VirtualFilamentDialogs.open(dialogs, library, view.revision, operation, row) }
            .onFailure { message = it.message }.getOrNull()
        startSearch()
    }

    /** The author dialog's fields as typed: validated by the core again, its Match search kept, cancelled or started. */
    fun typeVirtualFilament(form: VirtualFilamentForm) {
        val dialog = virtualAuthor ?: return
        if (dialog.busy) return
        virtualAuthor = VirtualFilamentDialogs.typed(dialogs, dialog, form)
        startSearch()
    }

    /** The triangle picker touched at view-box point ([x], [y]): its proportions written into the fields. */
    fun pickTriangle(x: Double, y: Double) {
        val dialog = virtualAuthor ?: return
        val weights = VirtualFilaments.triangleWeights(x, y) ?: return
        typeVirtualFilament(dialog.form.copy(ratioTriangle = weights))
    }

    /** Closes the author dialog; its search, if running, is dropped. */
    fun closeVirtualFilament() {
        if (virtualAuthor?.busy == true) return
        virtualAuthor = null
        searchToken++
    }

    /** Starts the search the dialog's fields ask for, after the browser's debounce; the newest wins. */
    private fun startSearch() {
        val dialog = virtualAuthor ?: return
        val request = VirtualFilamentDialogs.searchToStart(dialog) ?: return
        if (VirtualFilamentDialogs.stale(dialog.revision, view.revision)) return
        val token = ++searchToken
        virtualAuthor = VirtualFilamentDialogs.searching(dialogs, dialog, request, token)
        val library = dialog.library
        main.postDelayed({
            if (virtualAuthor?.search?.token != token) return@postDelayed
            searches.execute {
                val outcome = runCatching { VirtualFilaments.search(library, request) }
                main.post { virtualAuthor = virtualAuthor?.let { VirtualFilamentDialogs.searched(dialogs, it, token, outcome) } }
            }
        }, VirtualFilamentDialogs.SEARCH_DEBOUNCE_MS)
    }

    /** Submits the author dialog's draft as one undoable step; a refusal stays in the dialog, in the browser's words. */
    fun submitVirtualFilament() {
        val dialog = virtualAuthor ?: return
        if (!VirtualFilamentDialogs.canSubmit(dialog, view.revision)) return
        val edit = VirtualFilamentDialogs.edit(dialog) ?: return
        val name = VirtualFilamentDialogs.draftName(dialog)
        virtualAuthor = dialog.copy(busy = true, error = null)
        work {
            val failure = runCatching { workspace.changeVirtualFilament(edit).await() }.exceptionOrNull()?.let(::cause)
            main.post {
                if (failure == null) {
                    virtualAuthor = null
                    virtualFailure = null
                    virtualStatus = VirtualFilamentDialogs.Status.Accepted(dialog.operation, name)
                } else {
                    virtualAuthor = virtualAuthor?.copy(busy = false, error = failure.message ?: failure.javaClass.simpleName)
                }
            }
        }
    }

    /** Enables or disables [row] as one undoable step, the library saying so (or why not). */
    fun toggleVirtualFilament(row: VirtualFilamentRow) {
        if (virtualBusy) return
        val enabling = !row.enabled
        virtualFailure = null
        virtualBusy = true
        virtualStatus = VirtualFilamentDialogs.Status.Toggling(enabling, row.name)
        work {
            val failure = runCatching { workspace.changeVirtualFilament(VirtualFilamentEdit.SetEnabled(row.id, enabling)).await() }
                .exceptionOrNull()?.let(::cause)
            main.post {
                virtualBusy = false
                if (failure == null) {
                    virtualStatus = VirtualFilamentDialogs.Status.Toggled(enabling, row.name)
                } else {
                    virtualStatus = null
                    virtualFailure = VirtualFilamentDialogs.Failure.Toggle(row.name, failure.message ?: failure.javaClass.simpleName)
                }
            }
        }
    }

    /** Opens the delete dialog for [row]. */
    fun askDeleteVirtualFilament(row: VirtualFilamentRow) {
        if (virtualAuthor != null || virtualDelete != null) return
        virtualDelete = VirtualFilamentDialogs.Delete(row, view.revision)
    }

    /** Closes the delete dialog. */
    fun closeDeleteVirtualFilament() {
        if (virtualDelete?.busy == true) return
        virtualDelete = null
    }

    /** Deletes the dialog's row as one undoable step: removed when unreferenced, else a tombstone keeping its references. */
    fun deleteVirtualFilament() {
        val dialog = virtualDelete ?: return
        if (dialog.busy || VirtualFilamentDialogs.stale(dialog.revision, view.revision)) return
        virtualDelete = dialog.copy(busy = true, error = null)
        work {
            val failure = runCatching { workspace.changeVirtualFilament(VirtualFilamentEdit.Delete(dialog.row.id)).await() }
                .exceptionOrNull()?.let(::cause)
            main.post {
                if (failure == null) {
                    virtualDelete = null
                    virtualFailure = null
                    virtualStatus = VirtualFilamentDialogs.Status.Deleted(dialog.row.name)
                } else {
                    virtualDelete = virtualDelete?.copy(busy = false, error = failure.message ?: failure.javaClass.simpleName)
                }
            }
        }
    }

    /** The plate's one-plate slice archive ([ProjectWorkspace.projectPlate]); the project's saved state is untouched. */
    override fun projectPlate(plateId: String, output: ProjectDocumentOutput): CompletableFuture<ProjectPlateArchive> =
        started.thenCompose { it.projectPlate(plateId, output) }

    /** The plates a slice of [scope] slices as the project stands ([ProjectWorkspace.slicePlan]). */
    override fun slicePlan(scope: SliceScope): CompletableFuture<Pair<ProjectRevision, SlicePlan>> =
        started.thenCompose { it.slicePlan(scope) }

    /** The slice and output actions as the core enables them ([ProjectWorkspace.sliceActions]). */
    override fun sliceActions(slicing: Boolean, block: Boolean, gcodeReady: Boolean): CompletableFuture<Map<String, ProjectActionState>> =
        started.thenCompose { it.sliceActions(slicing, block, gcodeReady) }

    override fun auditPrintability(plateId: String?): CompletableFuture<ProjectIntents.PrintabilityReport> =
        started.thenCompose { it.auditPrintability(plateId) }

    override fun suggestBestOrientations(
        instanceId: String,
        plateId: String?,
    ): CompletableFuture<ProjectIntents.BestOrientationReply> =
        started.thenCompose { it.suggestBestOrientations(instanceId, plateId) }

    override fun applyOrientationCandidate(
        instanceId: String,
        candidate: ProjectIntents.OrientationCandidate,
    ): CompletableFuture<Unit> =
        started.thenCompose { workspace ->
            workspace.setInstancePose(
                instanceId = instanceId,
                rotation = candidate.rotation,
                translationMm = candidate.translationMm,
            )
        }

    override val printabilityHeatmapEnabled: Boolean
        get() = overhangOn

    override fun setPrintabilityHeatmap(enabled: Boolean) {
        if (overhangOn == enabled) {
            if (enabled) refreshPrintabilityHeatmap()
            return
        }
        overhangOn = enabled
        if (enabled) {
            refreshPrintabilityHeatmap()
        } else {
            printabilityHeatmapMasks = emptyMap()
        }
    }

    fun refreshPrintabilityHeatmap() {
        if (!overhangOn) {
            printabilityHeatmapMasks = emptyMap()
            return
        }
        val plateId = view.activePlate?.id
        started.thenCompose { it.auditPrintabilityOverlay(plateId) }.whenComplete { result, error ->
            if (error != null || result == null) return@whenComplete
            val masks = when (val reply = result.reply) {
                is ProjectIntents.PrintabilityRiskOverlayReply.Ready -> {
                    val map = LinkedHashMap<Pair<String, String>, dev.orcaxr.renderer.PrintabilityMaskData>()
                    for (entry in reply.value.entries) {
                        val instId = String(CharArray(entry.instanceId.size) { entry.instanceId[it].toChar() })
                        val volId = String(CharArray(entry.volumeId.size) { entry.volumeId[it].toChar() })
                        val hash = String(CharArray(entry.maskHash.size) { entry.maskHash[it].toChar() })
                        val start = entry.maskOffset.toInt().coerceIn(0, result.bytes.size)
                        val end = (entry.maskOffset + entry.maskLength).toInt().coerceIn(start, result.bytes.size)
                        val flags = result.bytes.copyOfRange(start, end)
                        map[instId to volId] = dev.orcaxr.renderer.PrintabilityMaskData(
                            instanceId = instId,
                            volumeId = volId,
                            revision = entry.revision,
                            maskHash = hash,
                            flags = flags,
                        )
                    }
                    map
                }
                is ProjectIntents.PrintabilityRiskOverlayReply.Refused -> emptyMap()
            }
            main.post {
                if (overhangOn) {
                    printabilityHeatmapMasks = masks
                }
            }
        }
    }

    override fun applyPrintabilityRemediation(remediation: ProjectIntents.PrintabilityRemediation): CompletableFuture<Boolean> =
        started.thenCompose { workspace ->
            fun decode(units: List<Int>): String = String(CharArray(units.size) { units[it].toChar() })
            if (remediation.kind == ProjectIntents.PrintabilityRemediationKind.ConfigureSupportInterface) {
                val targetObjectId = (remediation.targetObjectId as? ProjectIntents.OptionalId.Value)
                    ?.let { decode(it.value) }
                    ?.ifEmpty { null }
                val candidateSlot = (remediation.extruderSlot as? ProjectIntents.OptionalCounter.Value)?.value?.toInt()
                return@thenCompose applySupportInterfaceAsync(
                    candidateSlot = candidateSlot,
                    targetObjectId = targetObjectId,
                ).thenApply { ok ->
                    if (ok && overhangOn) refreshPrintabilityHeatmap()
                    ok
                }
            }
            val overridesList = if (remediation.overrides.isNotEmpty()) {
                remediation.overrides.map { decode(it.settingKey) to decode(it.value) }
            } else {
                listOf(decode(remediation.settingKey) to decode(remediation.recommendedValue))
            }
            val targetObjectId = (remediation.targetObjectId as? ProjectIntents.OptionalId.Value)
                ?.let { decode(it.value) }
                ?.ifEmpty { null }

            val settingsFuture: CompletableFuture<Unit> = if (targetObjectId != null) {
                workspace.objectSettingsOverrideSnapshot(targetObjectId).thenCompose { snapshot ->
                    var nextOverrides = snapshot.overridesJson
                    for ((k, v) in overridesList) {
                        nextOverrides = ProcessSettings.withValue(nextOverrides, k, v)
                    }
                    workspace.applyObjectScopedOverrides(
                        objectId = targetObjectId,
                        overridesJson = nextOverrides,
                        sourceRevision = snapshot.sourceRevision,
                        sourceHash = snapshot.sourceHash,
                    )
                }
            } else {
                workspace.projectSettingsOverrideSnapshot().thenCompose { snapshot ->
                    var nextOverrides = snapshot.overridesJson
                    for ((k, v) in overridesList) {
                        nextOverrides = ProcessSettings.withValue(nextOverrides, k, v)
                    }
                    if (remediation.kind == ProjectIntents.PrintabilityRemediationKind.EnableSupports) {
                        nextOverrides = ProcessSettings.withValue(
                            nextOverrides,
                            ProcessSettings.KEY_SUPPORT_TYPE,
                            ProcessSettings.SUPPORT_TYPE_TREE_AUTO,
                        )
                    }
                    workspace.applyProjectSettingsOverrides(
                        inheritedConfigJson = snapshot.inheritedConfigJson,
                        overridesJson = nextOverrides,
                        sourceRevision = snapshot.sourceRevision,
                        sourceHash = snapshot.sourceHash,
                    )
                }
            }

            val finalFuture = if (remediation.requiresWipeTower) {
                settingsFuture.thenCompose {
                    workspace.autoPlaceWipeTower(fromProfile = false).handle { _, _ -> Unit }
                }
            } else {
                settingsFuture
            }
            finalFuture.thenApply {
                refreshPrintSettings()
                if (overhangOn) refreshPrintabilityHeatmap()
                true
            }
        }

    /**
     * File → Export as one STL… or Export all objects as STLs… of the project
     * as it stands once every queued edit has settled ([ProjectWorkspace.exportStl]),
     * written to [output]; the project's saved state is untouched.
     */
    fun exportStl(archive: Boolean, output: ProjectDocumentOutput): CompletableFuture<StlExport> =
        started.thenCompose { it.exportStl(archive, output) }

    /** File → Export as 3MF…: the browser's Save of the project as it stands ([ProjectWorkspace.export3mf]); the saved state is untouched. */
    fun export3mf(output: ProjectDocumentOutput): CompletableFuture<ProjectArchiveExport> =
        started.thenCompose { it.export3mf(output) }

    /**
     * File → Export Config…: the chosen profile's `orcaxr_config.json`
     * ([SlicingProfiles.configExport]) once every choice asked before it has
     * applied, or null when none is chosen (the project slices with its own).
     */
    fun exportConfig(): CompletableFuture<String?> = CompletableFuture.supplyAsync({ profiles.configExport() }, worker)

    /** Export Diagnostics…'s shape of the project as it stands once every queued edit has settled ([ProjectWorkspace.diagnosticsSummary]). */
    fun diagnosticsSummary(): CompletableFuture<Diagnostics.ProjectShape> = started.thenCompose { it.diagnosticsSummary() }

    fun undo() = work { workspace.undo().await() }
    fun redo() = work { workspace.redo().await() }

    /**
     * Runs a selection change on the worker after everything asked before it
     * (an edit of "the selected model" must act on the selection the operator
     * saw), without showing the area as busy: selecting is instant.
     */
    private fun quietly(task: () -> Unit) {
        worker.execute {
            try {
                task()
            } catch (failure: Throwable) {
                val reason = cause(failure)
                DiagnosticsLog.recordError("project", reason)
                main.post { message = reason.message ?: reason.javaClass.simpleName }
            }
        }
    }

    /** A tap on a model in the Workspace ([extend] with Shift/Ctrl/Meta held); a tap on nothing deselects all, as the browser's click does. */
    fun selectInstance(instanceId: String?, extend: Boolean) = quietly {
        if (instanceId == null) workspace.deselectAll().await() else workspace.selectInstance(instanceId, extend).await()
    }

    /** A tree row activated: [mode] from the keyboard's modifiers. */
    fun selectRow(key: String, mode: ProjectRowSelection) = quietly { workspace.selectRow(key, mode).await() }

    /** Opens or closes a tree row. */
    fun toggleRow(key: String) = quietly { workspace.toggleRow(key) }

    /** Performs catalogue action [id] (the Edit menu, a row's menu, a shortcut) on the selection or the active plate. */
    fun perform(id: String) {
        if (create(id)) return
        when (id) {
            "edit_select_all" -> quietly { workspace.selectAll().await() }
            "edit_deselect_all" -> quietly { workspace.deselectAll().await() }
            "edit_duplicate", "add_instance" -> work { workspace.cloneSelected().await() }
            "edit_delete_selected" -> work { workspace.deleteSelected().await() }
            "edit_delete_all" -> work { workspace.deleteAll().await() }
            "toggle_printable" -> work { workspace.togglePrintable().await() }
            "instance_to_object" -> work { workspace.instanceToObject().await() }
            "add_plate" -> work { workspace.addPlate().await() }
            "duplicate_plate" -> view.activePlate?.let { plate -> duplicatePlate(plate.id) }
            "delete_plate" -> view.activePlate?.let { plate -> deletePlate(plate.id) }
            "tool_lay_on_face" -> layFlat(!layingFlat)
            "tool_move" -> gizmoTool(GizmoMode.TRANSLATE)
            "tool_rotate" -> gizmoTool(GizmoMode.ROTATE)
            "tool_scale" -> gizmoTool(GizmoMode.SCALE)
            "mirror_x" -> work { workspace.mirrorSelected(ProjectIntents.PlacementAxis.X).await() }
            "mirror_y" -> work { workspace.mirrorSelected(ProjectIntents.PlacementAxis.Y).await() }
            "mirror_z" -> work { workspace.mirrorSelected(ProjectIntents.PlacementAxis.Z).await() }
            "reset_rotation" -> work { workspace.resetSelected(TransformReset.ROTATION).await() }
            "reset_scale" -> work { workspace.resetSelected(TransformReset.SCALE).await() }
            "center_on_plate" -> work { workspace.centerSelectedOnPlate().await() }
            "scale_to_fit_volume" -> work { status(ProjectEditing.scaledStatus(workspace.scaleSelectedToFit().await())) }
            "drop_to_bed" -> work { status(ProjectEditing.droppedStatus(workspace.dropSelectedToBed().await())) }
            "tool_face_detector" -> autoOrientNow()
            "tool_cut" -> cutTool(!cutting)
            "arrange_all" -> work { status(ProjectEditing.arrangedStatus(workspace.arrangeActivePlate().await())) }
            "split_to_objects" -> splitToObjects()
            "set_negative_part" -> setNegativePart()
            "split_to_parts" -> splitToParts()
            "simplify_model" -> simplifyNow()
            "repair_model" -> repairNow()
            "mesh_boolean_union" -> booleanNow("UNION")
            "mesh_boolean_subtract" -> booleanNow("A_NOT_B")
            "mesh_boolean_intersection" -> booleanNow("INTERSECTION")
            "recreate_model_colors_fullspectrum" -> openRecreateColors()
            "tool_measure" -> if (measuring && !assembling) measure(false) else measure(true)
            "tool_assembly" -> if (measuring && assembling) measure(false) else assembly()
            // The palette's Align and Explode: the Assembly tool's panel holds their faces and factor.
            "assembly_align", "assembly_explode" -> if (!(measuring && assembling)) assembly()
            "tool_brim_ears" -> brimEars(!brimEaring)
            "brim_ears_auto" -> autoPlaceBrimEars()
            "brim_ears_clear" -> clearBrimEars()
            "add_emboss" -> drawn.emboss(!drawn.embossing)
            "emboss_load_font" -> drawn.requestFont()
            "emboss_apply" -> drawn.applyEmboss()
            "tool_svg" -> drawn.svg(!drawn.svgCutting)
            "svg_load_drawing" -> drawn.requestDrawing()
            "svg_apply" -> drawn.applySvg()
            "auto_place_wipe" -> autoPlaceWipeTower()
            "support_interface_apply" -> applySupportInterface()
            "support_interface_clear" -> clearSupportInterface(keepStandardSupports = true)
            "short_prime_tower_apply" -> applyShortPrimeTower()
            "short_prime_tower_disable" -> disableShortPrimeTower()
            "variable_layer_height" -> variableLayerHeight(!variableLayerHeighting)
            "add_magnet" -> addMagnetHole()
            "view_show_wireframe" -> wireframeOn = !wireframeOn
            "view_show_printable_box" -> printableBoxOn = !printableBoxOn
            "view_show_labels" -> labelsOn = !labelsOn
            "view_show_overhang" -> setPrintabilityHeatmap(!overhangOn)
            "view_show_navigator" -> navigatorOn = !navigatorOn
            "view_show_outline" -> outlineOn = !outlineOn
            "view_perspective_toggle" -> perspectiveOn = !perspectiveOn
            "view_auto_perspective" -> {
                autoPerspectiveOn = !autoPerspectiveOn
                if (autoPerspectiveOn) {
                    perspectiveOn = ProjectEditing.projectionForPreset(lastCameraPreset, autoPerspectiveOn, perspectiveOn)
                }
            }
            "help_shortcuts" -> showShortcutsDialog = true
            "help_about" -> showAboutDialog = true
            "help_language" -> showLanguageDialog = true
            "help_tutorial" -> showTutorialDialog = true
            "help_tip_of_day" -> showTipOfTheDayDialog = true
            "help_check_updates" -> showCheckUpdatesDialog = true
            "help_setup_wizard" -> showSetupWizardDialog = true
            "mcp_settings", "help_mcp_settings" -> showMcpSettingsDialog = true
            "ai_assistant", "help_ai_assistant" -> showAiAssistantDialog = true
            "help_docs" -> urlRequest = "https://orcaxr.martinez.fyi"
            "help_report_bug" -> urlRequest = "https://github.com/ignacio82/OrcaXR/issues/new"
            in AppActions.PRESETS -> showPresetLibraryDialog = true
            in AppActions.CALIBRATION_WORKFLOWS -> {
                val workflowId = when (id) {
                    "calib_temperature" -> "temperature-tower"
                    "calib_flow_pass1" -> "flow-pass-1"
                    "calib_flow_pass2" -> "flow-pass-2"
                    "calib_flow_yolo" -> "flow-yolo"
                    "calib_flow_yolo_perfectionist" -> "flow-yolo-perfectionist"
                    "calib_pressure_advance" -> "pressure-advance-tower"
                    "calib_retraction" -> "retraction-tower"
                    "calib_max_flow" -> "max-flowrate"
                    "calib_vfa" -> "vfa"
                    "calib_tolerance" -> "tolerance"
                    "calib_junction_deviation" -> "junction-deviation"
                    "calib_input_shaping_frequency" -> "input-shaping-frequency"
                    "calib_input_shaping_damping" -> "input-shaping-damping"
                    else -> "flow-pass-1"
                }
                openCalibrationWorkflow(workflowId)
            }
            "calib_session_discard" -> discardCalibrationSession()
            "calib_session_keep" -> keepCalibrationSession()
            "calib_view_history" -> showCalibrationHistoryDialog = true
            "calib_record_result" -> showCalibrationRecordDialog = true
            "calib_compare_results" -> showCalibrationCompareDialog = true
            "calib_export_history" -> exportCalibrationHistory()
            "calib_place_geometry" -> activeCalibrationWorkflow?.let { openCalibrationWorkflow(it) }
            "calib_sweep_export" -> activeCalibrationWorkflow?.let { exportCalibrationLineProgram(it, emptyMap()) }
            "calib_reset_parameters" -> activeCalibrationWorkflow?.let { openCalibrationWorkflow(it) }
            "tool_smart_paint" -> startSmartPaint(includeImage = false)
            "tool_smart_paint_image" -> startSmartPaint(includeImage = true)
            "paint_smart_cancel" -> cancelSmartPaint()
            "paint_smart_apply" -> smartPaintSession?.let { applySmartPaint(emptyMap()) }
            "paint_smart_request" -> smartPaintSession?.let { requestSmartPaintProposal(it.prompt, it.referenceImageUri) }
            "paint_smart_configure" -> startSmartPaint(includeImage = false)
            // The toolbar's, the command palette's and the menus' other actions: one call for all of them.
            "delete_models" -> work { workspace.deleteSelected().await() }
            "edit_undo" -> if (view.undo != null) undo()
            "edit_redo" -> if (view.redo != null) redo()
            in AppActions.AUXILIARIES -> auxiliaryRequest = id
            in AppActions.DOCUMENT -> documentRequest = id
            else -> {
                CameraView.entries.firstOrNull { "view_camera_${it.id}" == id }?.let { preset ->
                    onCameraPresetSelected(preset)
                    cameraRequest = CameraRequest(preset, ++cameraSerial)
                }
                PaintChannel.entries.firstOrNull { it.toolAction == id }?.let(::paintTool)
            }
        }
    }

    /**
     * A paint channel's toolbar tool (`tool_paint`, `tool_support_paint`, …):
     * chosen, it starts painting that channel — Lay flat and Measure go off,
     * one tool at a time as the browser's `setTool` — or switches the painter
     * to it; chosen again while it paints, it ends, as the Lay flat and
     * Measure tools do.
     */
    private fun paintTool(channel: PaintChannel) {
        val state = paint.state
        when {
            state.active && state.channel == channel -> paint.stop()
            state.active -> paint.chooseChannel(channel)
            paint.enabled(channel.toolAction) -> {
                layFlat(false)
                if (measuring) measure(false)
                if (brimEaring) brimEars(false)
                if (variableLayerHeighting) variableLayerHeight(false)
                if (cutting) cutTool(false)
                drawnToolsOff()
                paint.start(channel)
            }
        }
    }

    /** The Emboss Text and SVG Part tools off, as another tool takes the Workspace. */
    private fun drawnToolsOff() {
        if (drawn.embossing) drawn.emboss(false)
        if (drawn.svgCutting) drawn.svg(false)
    }

    /**
     * Whether toolbar tool [id] is the Workspace's tool now: Lay flat, Measure,
     * Brim Ears, Emboss Text, SVG Part, Variable Layer Height, Cut, the paint channel being painted, or —
     * while none of those is — the gizmo's Move, Rotate or Scale.
     */
    fun toolActive(id: String): Boolean = when (id) {
        "tool_lay_on_face" -> layingFlat
        "tool_measure" -> measuring && !assembling
        "tool_assembly" -> measuring && assembling
        "tool_brim_ears" -> brimEaring
        "variable_layer_height" -> variableLayerHeighting
        "tool_cut" -> cutting
        "add_emboss" -> drawn.embossing
        "tool_svg" -> drawn.svgCutting
        "tool_smart_paint", "tool_smart_paint_image" -> smartPaintSession != null
        "tool_move", "tool_rotate", "tool_scale" -> gizmoShown && ProjectEditing.gizmoAction(gizmoMode) == id
        else -> paint.state.active && PaintChannel.entries.any { it.toolAction == id && it == paint.state.channel }
    }

    /**
     * Whether the gizmo's handles stand over the selection: only while Move,
     * Rotate or Scale is the Workspace's tool, as the browser's `setTool` shows
     * them (Orca's one gizmo at a time). Under Lay flat, Measure, Brim Ears,
     * Variable Layer Height, Cut, the drawn parts or painting no handle covers the model or takes a press.
     */
    val gizmoShown: Boolean
        get() = !layingFlat && !measuring && !brimEaring && !variableLayerHeighting && !cutting && !drawn.embossing && !drawn.svgCutting && !paint.state.active && smartPaintSession == null

    /** A document action (New, Open, Save, Save As, Import) for the Project area's pickers and dialogs to carry out. */
    var documentRequest by mutableStateOf<String?>(null)
        private set

    /** The Project area took [documentRequest] in hand. */
    fun documentShown() {
        documentRequest = null
    }

    /** An auxiliary attachment action (`auxiliaries_*`) requested from the palette or menu. */
    var auxiliaryRequest by mutableStateOf<String?>(null)
        private set

    /** The Project area took [auxiliaryRequest] in hand. */
    fun auxiliaryShown() {
        auxiliaryRequest = null
    }

    /** A camera view (the View menu's, from the palette) for the Workspace's 3D view to take. */
    var cameraRequest by mutableStateOf<CameraRequest?>(null)
        private set
    private var cameraSerial = 0

    /** The Workspace's view took [request]. */
    fun cameraShown(request: CameraRequest) {
        if (cameraRequest == request) cameraRequest = null
    }

    // ---- View toggles and Help dialogs ----

    var wireframeOn by mutableStateOf(false)
        private set
    var printableBoxOn by mutableStateOf(false)
        private set
    var labelsOn by mutableStateOf(true)
        private set
    var overhangOn by mutableStateOf(false)
        private set
    var printabilityHeatmapMasks by mutableStateOf<Map<Pair<String, String>, dev.orcaxr.renderer.PrintabilityMaskData>>(emptyMap())
        private set
    var navigatorOn by mutableStateOf(true)
        private set
    var outlineOn by mutableStateOf(true)
        private set
    var perspectiveOn by mutableStateOf(true)
        private set
    var autoPerspectiveOn by mutableStateOf(false)
        private set
    private var lastCameraPreset: CameraView = CameraView.DEFAULT

    fun onCameraPresetSelected(preset: CameraView) {
        lastCameraPreset = preset
        if (autoPerspectiveOn) {
            perspectiveOn = ProjectEditing.projectionForPreset(preset, autoPerspectiveOn = true, currentPerspective = perspectiveOn)
        }
    }

    fun onViewportOrbitGesture() {
        lastCameraPreset = CameraView.DEFAULT
        if (autoPerspectiveOn && !perspectiveOn) perspectiveOn = true
    }

    fun viewToggleActive(id: String): Boolean = when (id) {
        "view_show_wireframe" -> wireframeOn
        "view_show_printable_box" -> printableBoxOn
        "view_show_labels" -> labelsOn
        "view_show_overhang" -> overhangOn
        "view_show_navigator" -> navigatorOn
        "view_show_outline" -> outlineOn
        "view_perspective_toggle" -> perspectiveOn
        "view_auto_perspective" -> autoPerspectiveOn
        else -> false
    }

    var showShortcutsDialog by mutableStateOf(false)
        private set
    var showAboutDialog by mutableStateOf(false)
        private set
    var showLanguageDialog by mutableStateOf(false)
        private set
    var showTutorialDialog by mutableStateOf(false)
        private set
    var showTipOfTheDayDialog by mutableStateOf(false)
        private set
    var showCheckUpdatesDialog by mutableStateOf(false)
        private set
    var showSetupWizardDialog by mutableStateOf(false)
        private set
    var showPresetLibraryDialog by mutableStateOf(false)
        private set
    var showMcpSettingsDialog by mutableStateOf(false)
        private set
    var showAiAssistantDialog by mutableStateOf(false)
        private set
    var pendingParametricOverride by mutableStateOf<dev.orcaxr.nativeapp.mcp.tools.ModelingTools.PendingOverrideConfirmation?>(null)
        private set
    var urlRequest by mutableStateOf<String?>(null)
        private set

    fun dismissShortcutsDialog() { showShortcutsDialog = false }
    fun dismissAboutDialog() { showAboutDialog = false }
    fun dismissLanguageDialog() { showLanguageDialog = false }
    fun dismissTutorialDialog() { showTutorialDialog = false }
    fun dismissTipOfTheDayDialog() { showTipOfTheDayDialog = false }
    fun dismissCheckUpdatesDialog() { showCheckUpdatesDialog = false }
    fun dismissSetupWizardDialog() { showSetupWizardDialog = false }
    fun dismissMcpSettingsDialog() { showMcpSettingsDialog = false }
    fun openMcpSettingsDialog() { showMcpSettingsDialog = true }
    fun dismissAiAssistantDialog() { showAiAssistantDialog = false }
    fun openAiAssistantDialog() { showAiAssistantDialog = true }
    fun dismissPresetLibraryDialog() { showPresetLibraryDialog = false }
    fun resolveParametricOverride(decision: dev.orcaxr.nativeapp.mcp.tools.ModelingTools.OverrideDecision) {
        work {
            dev.orcaxr.nativeapp.mcp.tools.ModelingTools.resolvePendingParametricOverride(decision)
        }
    }
    fun urlHandled() { urlRequest = null }

    val calibrationStore by lazy { PreferencesTextStore(application, "orcaxr.calibration", "history") }
    var calibrationSession by mutableStateOf<CalibrationSessionState?>(null)
    private var heldProjectSnapshot: ByteArray? = null

    var activeCalibrationWorkflow by mutableStateOf<String?>(null)
    var showCalibrationParametersDialog by mutableStateOf(false)
    var showCalibrationInstructionsDialog by mutableStateOf(false)
    var showCalibrationHistoryDialog by mutableStateOf(false)
    var showCalibrationRecordDialog by mutableStateOf(false)
    var showCalibrationCompareDialog by mutableStateOf(false)
    var calibrationCompareLeft by mutableStateOf<String?>(null)
    var calibrationCompareRight by mutableStateOf<String?>(null)
    var calibrationInstructionsPlanJson by mutableStateOf<String?>(null)

    fun dismissCalibrationParametersDialog() { showCalibrationParametersDialog = false }
    fun dismissCalibrationInstructionsDialog() { showCalibrationInstructionsDialog = false }
    fun dismissCalibrationHistoryDialog() { showCalibrationHistoryDialog = false }
    fun dismissCalibrationRecordDialog() { showCalibrationRecordDialog = false }
    fun dismissCalibrationCompareDialog() { showCalibrationCompareDialog = false }

    fun openCalibrationWorkflow(workflowId: String) {
        activeCalibrationWorkflow = workflowId
        showCalibrationParametersDialog = true
    }

    fun beginCalibrationSession(workflowId: String, parameters: Map<String, String>) {
        work {
            try {
                val memory = MemoryProjectDocument()
                workspace.export(memory).await()
                heldProjectSnapshot = memory.bytes
                val heldName = view.document ?: "Untitled"
                workspace.newProject().await()
                main.post {
                    calibrationSession = CalibrationSessionState(
                        open = true,
                        workflowId = workflowId,
                        workflowLabel = workflowId,
                        heldProjectName = heldName,
                        sliced = false,
                    )
                    showCalibrationParametersDialog = false
                    message = "Calibration session started."
                }
            } catch (e: Exception) {
                main.post { message = "Failed to start calibration session: ${e.message}" }
            }
        }
    }

    fun discardCalibrationSession() {
        work {
            try {
                val bytes = heldProjectSnapshot
                if (bytes != null && bytes.isNotEmpty()) {
                    val memory = MemoryProjectDocument(bytes)
                    workspace.open(memory, calibrationSession?.heldProjectName ?: "Untitled").await()
                }
                heldProjectSnapshot = null
                main.post {
                    calibrationSession = null
                    message = "Calibration discarded; project restored."
                }
            } catch (e: Exception) {
                main.post { message = "Failed to restore project: ${e.message}" }
            }
        }
    }

    fun keepCalibrationSession() {
        heldProjectSnapshot = null
        calibrationSession = null
        message = "Calibration adopted as project."
    }

    fun sliceCalibration() {
        perform("slice_active_plate")
        calibrationSession = calibrationSession?.copy(sliced = true)
    }

    fun exportCalibrationGcode() {
        perform("save_gcode_to_downloads")
    }

    fun sendCalibration() {
        perform("send_to_printer")
    }

    fun exportCalibrationLineProgram(workflowId: String, parameters: Map<String, String>) {
        work {
            try {
                val req = JSONObject()
                req.put("workflowId", workflowId)
                val paramObj = JSONObject()
                for ((k, v) in parameters) paramObj.put(k, v)
                req.put("parameters", paramObj)
                val planJson = ProjectCalibration.compile(req.toString(), "calib-line-job")
                val gcodeReply = ProjectCalibration.lineProgram(planJson, "{}")
                val replyObj = JSONObject(gcodeReply)
                val gcode = replyObj.optString("gcode", "")
                main.post {
                    showCalibrationParametersDialog = false
                    message = "Generated ${gcode.length} bytes of pressure-advance sweep G-code."
                }
            } catch (e: Exception) {
                main.post { message = "Line program generation failed: ${e.message}" }
            }
        }
    }

    fun recordCalibrationResult(methodId: String, operator: String, values: Map<String, String>) {
        work {
            try {
                val methodObj = JSONObject().put("id", methodId).put("label", methodId)
                val condObj = JSONObject(currentCalibrationConditionsJson())
                val entryObj = JSONObject()
                entryObj.put("operator", operator)
                val measurements = JSONArray()
                for ((k, v) in values) {
                    measurements.put(JSONObject().put("key", k).put("value", v))
                }
                entryObj.put("measurements", measurements)
                val recordJson = ProjectCalibration.historyRecord(methodObj.toString(), condObj.toString(), entryObj.toString())
                val existing = calibrationStore.read() ?: "[]"
                val verified = ProjectCalibration.historyImport(existing)
                val arr = JSONObject(verified).optJSONArray("records") ?: JSONArray()
                arr.put(JSONObject(recordJson))
                calibrationStore.write(arr.toString())
                main.post {
                    showCalibrationRecordDialog = false
                    message = "Calibration result recorded."
                }
            } catch (e: Exception) {
                main.post { message = "Failed to record result: ${e.message}" }
            }
        }
    }

    fun applyCalibrationRecord(recordJson: String) {
        work {
            try {
                val appReply = ProjectCalibration.application(recordJson, currentCalibrationConditionsJson())
                val obj = JSONObject(appReply)
                val summary = obj.optString("summary", "Applied to preset.")
                main.post {
                    message = summary
                }
            } catch (e: Exception) {
                main.post { message = "Failed to apply calibration: ${e.message}" }
            }
        }
    }

    fun rerunCalibrationRecord(recordJson: String) {
        work {
            try {
                val rerunReply = ProjectCalibration.historyRerun(recordJson, currentCalibrationConditionsJson())
                val obj = JSONObject(rerunReply)
                val workflowId = obj.optString("workflow_id", "flow-pass-1")
                main.post {
                    showCalibrationHistoryDialog = false
                    openCalibrationWorkflow(workflowId)
                }
            } catch (e: Exception) {
                main.post { message = "Failed to re-run: ${e.message}" }
            }
        }
    }

    fun openCalibrationCompare(leftJson: String, rightJson: String) {
        calibrationCompareLeft = leftJson
        calibrationCompareRight = rightJson
        showCalibrationCompareDialog = true
    }

    fun exportCalibrationHistory() {
        work {
            try {
                val existing = calibrationStore.read() ?: "[]"
                val reply = ProjectCalibration.historyExport(existing, "2026-10-14T00:00:00Z")
                val text = JSONObject(reply).optString("text", "")
                main.post {
                    message = "Exported ${text.length} bytes of calibration history."
                }
            } catch (e: Exception) {
                main.post { message = "History export failed: ${e.message}" }
            }
        }
    }

    fun currentCalibrationConditionsJson(): String {
        val obj = JSONObject()
        obj.put("printerModel", "Snapmaker U1")
        obj.put("firmwareFlavor", "klipper")
        obj.put("firmwareVersion", "v0.12.0")
        obj.put("nozzleDiameterMm", 0.4)
        obj.put("filamentMaterial", "PLA")
        obj.put("filamentPresetHash", "pla-default-hash")
        obj.put("processPresetHash", "process-default-hash")
        return obj.toString()
    }

    var smartPaintSession by mutableStateOf<SmartPaintSessionState?>(null)

    fun startSmartPaint(includeImage: Boolean) {
        work {
            val volumeId = workspace.selectedVolumeId().await()
            if (volumeId == null) {
                main.post { message = words(R.string.paint_status_erase_needs_model) }
                return@work
            }
            main.post {
                smartPaintSession = SmartPaintSessionState(
                    volumeId = volumeId,
                    channel = paint.state.channel,
                    includeImage = includeImage,
                    consentGeometry = true,
                    consentImage = true,
                )
            }
        }
    }

    fun cancelSmartPaint() {
        smartPaintSession = null
        message = words(R.string.smart_paint_discarded)
    }

    fun requestSmartPaintProposal(prompt: String, imageUri: Uri?) {
        val current = smartPaintSession ?: return
        smartPaintSession = current.copy(prompt = prompt, referenceImageUri = imageUri, requesting = true, error = null)
        work {
            try {
                val proposalJson = SmartPaintHelper.generateProposal(
                    context = getApplication(),
                    volumeId = current.volumeId,
                    prompt = prompt,
                    imageUri = imageUri,
                    workspace = workspace,
                )
                val validationJson = ProjectSmartPaint.validateProposal(proposalJson)
                val validation = JSONObject(validationJson)
                if (!validation.optBoolean("valid", false)) {
                    throw IllegalStateException(validation.optString("message", "Validation failed"))
                }

                val projectionJson = workspace.smartPaintProject(current.volumeId, proposalJson).await()
                val projection = parseSmartPaintProjection(projectionJson)

                main.post {
                    smartPaintSession = current.copy(
                        prompt = prompt,
                        referenceImageUri = imageUri,
                        requesting = false,
                        proposalJson = proposalJson,
                        projection = projection,
                        error = null,
                    )
                }
            } catch (failure: Throwable) {
                val err = cause(failure).message ?: "Smart Paint request failed"
                main.post {
                    smartPaintSession = current.copy(requesting = false, error = err)
                }
            }
        }
    }

    fun applySmartPaint(assignments: Map<String, String>) {
        val current = smartPaintSession ?: return
        val proposalJson = current.proposalJson ?: return
        work {
            try {
                val filaments = view.filaments.options.filter { !it.mixed }
                val assignmentsArr = JSONArray()
                for ((regionId, value) in assignments) {
                    val resolvedValue = if (current.channel == PaintChannel.COLOR) {
                        dev.orcaxr.nativeapp.ai.ColorNames.findFilamentIdByColorOrNumber(value, filaments) ?: value
                    } else {
                        value
                    }
                    assignmentsArr.put(JSONObject().apply {
                        put("regionId", regionId)
                        put("value", resolvedValue)
                        put("excludedTriangles", JSONArray())
                    })
                }
                val batchIntentJson = workspace.smartPaintBuildBatch(
                    current.volumeId,
                    current.channel.name.lowercase(),
                    proposalJson,
                    assignmentsArr.toString(),
                ).await()
                workspace.applySmartPaintBatch(batchIntentJson).await()
                main.post {
                    smartPaintSession = null
                    message = "Smart Paint applied"
                }
            } catch (failure: Throwable) {
                val err = cause(failure).message ?: "Failed to apply Smart Paint"
                main.post {
                    smartPaintSession = current.copy(error = err)
                }
            }
        }
    }

    /** The actions [surface] offers now, in catalogue order, as the core enables them (the command palette's and the toolbar's lists). */
    fun surfaceActions(surface: ProjectIntents.ActionSurface): CompletableFuture<List<ProjectActionState>> =
        started.thenCompose { it.surfaceActions(surface) }

    /**
     * The Workspace's model toolbar: the `dom-toolbar` actions the app
     * performs, in the browser's runs (a separator wherever the catalogue
     * group changes), as the core enables them; read again after every change
     * of the project, its selection or its actions.
     */
    var toolbar by mutableStateOf<List<List<ProjectActionState>>>(emptyList())
        private set
    /** The menu strip's quick actions, as the browser's: Save, Undo and Redo (`dom-menu`), as the core enables them. */
    var quickActions by mutableStateOf<List<ProjectActionState>>(emptyList())
        private set
    private val toolbarQueued = java.util.concurrent.atomic.AtomicBoolean(false)

    private fun refreshToolbar() {
        if (!toolbarQueued.compareAndSet(false, true)) return
        started.thenCompose { workspace ->
            toolbarQueued.set(false)
            workspace.surfaceActions(ProjectIntents.ActionSurface.DomToolbar).thenCombine(
                workspace.surfaceActions(ProjectIntents.ActionSurface.DomMenu),
            ) { tools, menu -> tools to menu }
        }.thenApply { (tools, menu) ->
            val runs = ActionPresentation.arrange(AppActions.performed(tools), ActionArrangement.TOOLBAR) { it.id }.map { it.second }
            runs to AppActions.QUICK.mapNotNull { id -> menu.firstOrNull { it.id == id } }
        }.whenComplete { read, failure ->
            if (failure != null) toolbarQueued.set(false) else main.post {
                toolbar = read.first
                quickActions = read.second
            }
        }
    }

    /** Shows [text], the browser's status for an outcome the project alone does not show; none shows nothing. */
    private fun status(text: String?) {
        if (text != null) main.post { message = text }
    }

    // ---- The transform inspector and the Lay flat tool ----

    /** Inspector edits finished (main thread): a field shows the selection's value again after each, even a refused one. */
    var inspectorEdits by mutableIntStateOf(0)
        private set

    /**
     * An edit of the inspector's [tool] fields, [texts] as typed (the
     * browser's Tool Settings change): one undoable step, or refused with the
     * browser's status.
     */
    fun editTransform(tool: TransformTool, texts: List<String>) = work {
        try {
            workspace.editTransform(tool, texts).await()
        } catch (failure: Throwable) {
            throw IllegalStateException(words(R.string.project_transform_failed, cause(failure).message.orEmpty()))
        } finally {
            main.post { inspectorEdits++ }
        }
    }

    // ---- The Workspace's transform gizmo ----

    /**
     * What the Workspace's gizmo does to the selection (the browser's
     * `TransformControls` mode): Move until Rotate or Scale is chosen — from
     * the toolbar, the palette, or G, R and S.
     */
    var gizmoMode by mutableStateOf(GizmoMode.TRANSLATE)
        private set

    /**
     * Where the gizmo stands for the selection and what a drag carries, as
     * last read ([refreshGizmo]): every read is news, an unchanged one too,
     * since a drag that changed nothing still has to put the gizmo back.
     */
    var gizmoProxy by mutableStateOf<TransformProxy>(TransformProxy.None, neverEqualPolicy())
        private set

    /**
     * Move, Rotate or Scale (`tool_move`, `tool_rotate`, `tool_scale`): the
     * Workspace's one tool, as the browser's `setTool` — Lay flat, Measure and
     * painting end — and the gizmo's handles for it.
     */
    private fun gizmoTool(mode: GizmoMode) {
        layFlat(false)
        if (measuring) measure(false)
        if (brimEaring) brimEars(false)
        if (variableLayerHeighting) variableLayerHeight(false)
        if (cutting) cutTool(false)
        drawnToolsOff()
        if (paint.state.active) paint.stop()
        gizmoMode = mode
    }

    /** Reads where the gizmo stands for the selection again, as the browser's `syncTransformProxy` after every change. */
    fun refreshGizmo() = quietly {
        val proxy = workspace.transformProxy().await()
        main.post {
            gizmoProxy = proxy
            if (proxy is TransformProxy.Refused) message = proxy.message
        }
    }

    /** A drag of the gizmo's handles: its gesture, the proxy as the drag began, the origins it carries and its tool. */
    class GizmoDrag internal constructor(
        internal val gesture: ProjectWorkspace.TransformGesture,
        internal val initial: GizmoPose,
        internal val origins: List<ProjectIntents.InstanceTransform>,
        internal val tool: TransformTool,
    )

    /** A press took a handle of the gizmo standing at [proxy]: the drag starts from [initial], the proxy's pose then. */
    fun beginGizmoDrag(proxy: TransformProxy.Placed, initial: GizmoPose): GizmoDrag =
        GizmoDrag(workspace.transformGesture(), initial, proxy.origins, ProjectEditing.transformTool(gizmoMode))

    /**
     * The proxy of [drag] moved to [pose]: what that changes (the one
     * instance, or the selection carried around the proxy) goes to the
     * drag's gesture. A change the workspace refuses stops the drag, as the
     * browser's "Transform stopped"; answers whether the drag goes on.
     */
    fun dragGizmo(drag: GizmoDrag, pose: GizmoPose): Boolean =
        when (val edit = TransformGizmo.changes(drag.initial, pose, drag.tool, drag.origins)) {
            is TransformFieldEdit.Refused -> {
                drag.gesture.cancel()
                message = words(R.string.workspace_transform_stopped, edit.message)
                false
            }
            is TransformFieldEdit.Changes -> {
                drag.gesture.update(edit.changes)
                true
            }
        }

    /** The drag ended: its last pose lands, then the gizmo is placed again where the selection now is. */
    fun endGizmoDrag(drag: GizmoDrag) {
        drag.gesture.finish().whenComplete { _, failure ->
            failure?.let { main.post { message = words(R.string.workspace_transform_stopped, cause(it).message.orEmpty()) } }
            refreshGizmo()
        }
    }

    /** Whether G, R or S may choose gizmo tool [id] now (`tool_move`'s, `tool_rotate`'s and `tool_scale`'s shortcuts), as the core enables it. */
    fun gizmoShortcut(id: String): Boolean = !busy && ProjectEditing.enabled(view, id)

    /** The Lay flat tool (`tool_lay_on_face`): while on, a tap in the Workspace lays the tapped facet on the bed instead of selecting. */
    var layingFlat by mutableStateOf(false)
        private set
    /** What the Lay flat card says, as the browser's status does: the tool's hint, or why the last tap laid nothing flat. */
    @get:StringRes
    var layFlatNote by mutableIntStateOf(R.string.workspace_lay_flat_hint)
        private set

    fun layFlat(on: Boolean) {
        // One Workspace tool at a time, as the browser's `setTool`.
        if (on && measuring) measure(false)
        if (on && brimEaring) brimEars(false)
        if (on && variableLayerHeighting) variableLayerHeight(false)
        if (on && cutting) cutTool(false)
        if (on) drawnToolsOff()
        if (on && paint.state.active) paint.stop()
        layingFlat = on
        layFlatNote = R.string.workspace_lay_flat_hint
    }

    /**
     * A tap in the Workspace while laying flat: facet [facet] of volume
     * [volumeId]'s mesh, as instance [instanceId] places it, is laid on the
     * bed as one undoable step; a tap that met no facet ([instanceId] null)
     * is told to pick one. As the browser's registry gate, nothing happens
     * while the core does not enable the tool.
     */
    fun layFlatAt(instanceId: String?, volumeId: String?, facet: Int) {
        if (instanceId == null || volumeId.isNullOrEmpty()) {
            layFlatNote = R.string.workspace_lay_flat_missed
            return
        }
        layFlatNote = R.string.workspace_lay_flat_hint
        if (!ProjectEditing.enabled(view, "tool_lay_on_face")) return
        work {
            try {
                workspace.layOnFacet(instanceId, volumeId, facet.toLong()).await()
            } catch (failure: Throwable) {
                throw IllegalStateException(ProjectEditing.layFlatFailed(cause(failure).message))
            }
        }
    }

    // ---- Model tools: split, simplify and measure, as the browser's workspace runs them ----

    private fun words(id: Int): String = getApplication<Application>().getString(id)
    private fun words(id: Int, first: Any, vararg rest: Any): String = getApplication<Application>().getString(id, first, *rest)

    /** A Split to Objects waiting for the operator's answer: what it will replace (the browser's confirmation). */
    var pendingSplit by mutableStateOf<SplitConfirmation?>(null)
        private set

    /**
     * Split to Objects (`split_to_objects`): what it would replace is read and
     * offered for confirmation, as the browser's flow asks before it splits;
     * a selection or object it cannot split says why in the browser's words.
     */
    fun splitToObjects() = work {
        val confirmation = try {
            workspace.splitToObjectsConfirmation().await()
        } catch (failure: Throwable) {
            val reason = cause(failure).message
            main.post { message = ModelToolStatus.splitUnavailable(reason) }
            return@work
        }
        main.post { pendingSplit = confirmation }
    }

    /** The operator's answer to [pendingSplit]: split as confirmed, or leave the project as it is. */
    fun answerSplit(accept: Boolean) {
        val confirmation = pendingSplit ?: return
        pendingSplit = null
        if (!accept) {
            message = ModelToolStatus.SPLIT_CANCELLED
            return
        }
        work {
            val status = try {
                val split = workspace.splitSelectedToObjects(confirmation).await()
                ModelToolStatus.splitDone(confirmation.objectName, split.objectIds.size, confirmation.affectedInstanceIds.size)
            } catch (failure: Throwable) {
                ModelToolStatus.splitFailed(cause(failure).message)
            }
            main.post { message = status }
        }
    }

    /** Split to Parts (`split_to_parts`): the selected object's connected bodies as its parts, one undoable step. */
    fun splitToParts() = work {
        val status = try {
            workspace.splitSelectedToParts().await()
            words(R.string.project_split_parts_done)
        } catch (failure: Throwable) {
            "${words(R.string.project_split_parts_failed)}: ${cause(failure).message.orEmpty()}"
        }
        main.post { message = status }
    }

    /** The configuration the Simplify panel last previewed with, which its fields show again after Apply or Cancel (the browser's `requested`). */
    var simplifyRequested by mutableStateOf(SimplifyConfiguration.DEFAULT)
        private set
    /** The preview shown, until Apply or Cancel. */
    var simplifyPreview by mutableStateOf<SimplifyPreview?>(null)
        private set
    /** The preview's meshes, by volume, for the Workspace to draw in place of the volumes' own. */
    var simplifyMeshes by mutableStateOf<Map<String, TriangleMesh>>(emptyMap())
        private set

    private fun showPreview(preview: SimplifyPreview?, meshes: Map<String, TriangleMesh>) {
        simplifyPreview = preview
        simplifyMeshes = meshes
    }

    /**
     * The Simplify panel's Preview (`simplify_preview`): every part the
     * selection simplifies decimated with [configuration] and drawn in the
     * Workspace, nothing installed until Apply.
     */
    fun previewSimplify(configuration: SimplifyConfiguration) {
        simplifyRequested = configuration
        showPreview(null, emptyMap())
        work {
            val result = try {
                workspace.previewSimplify(configuration).await()
            } catch (failure: Throwable) {
                val reason = cause(failure).message
                main.post { message = ModelToolStatus.simplifyFailed(reason) }
                return@work
            }
            when (result) {
                SimplifyPreviewResult.NothingSelected -> main.post { message = words(R.string.simplify_select_model) }
                is SimplifyPreviewResult.NothingToSimplify -> main.post {
                    message = if (result.byCount) words(R.string.simplify_nothing_at_ratio) else ModelToolStatus.NOTHING_WITHIN_ERROR
                }
                is SimplifyPreviewResult.Previewing -> {
                    val preview = result.preview
                    val meshes = preview.parts.mapNotNull { part ->
                        part.mesh()?.let { bytes -> part.volumeId to PacketMeshes.indexed("simplify:${part.volumeId}", bytes, part.vertexCount, part.afterTriangles) }
                    }.toMap()
                    main.post {
                        showPreview(preview, meshes)
                        message = ModelToolStatus.simplifyPreview(preview.beforeTriangles, preview.afterTriangles)
                    }
                }
            }
        }
    }

    /** The panel's Apply (`simplify_apply`): exactly the previewed meshes installed, each part one undoable step. */
    fun applySimplify() = work {
        val status = try {
            val applied = workspace.applySimplifyPreview().await()
            if (applied == null) words(R.string.simplify_no_preview) else ModelToolStatus.simplified(applied.parts, applied.beforeTriangles, applied.afterTriangles)
        } catch (failure: Throwable) {
            ModelToolStatus.simplifyFailed(cause(failure).message)
        }
        main.post {
            showPreview(null, emptyMap())
            message = status
        }
    }

    /** The panel's Cancel (`simplify_cancel`): the model shown as it is; the project never changed. */
    fun cancelSimplify() {
        showPreview(null, emptyMap())
        quietly { workspace.cancelSimplifyPreview() }
    }

    /** The menu's Simplify (`simplify_model`): the selection decimated by half at once, each part one undoable step. */
    fun simplifyNow() = work {
        val status = try {
            val applied = workspace.simplifySelected().await()
            when {
                applied == null -> words(R.string.simplify_select_model)
                applied.parts == 0 -> words(R.string.simplify_nothing_at_ratio)
                else -> ModelToolStatus.simplified(applied.parts, applied.beforeTriangles, applied.afterTriangles)
            }
        } catch (failure: Throwable) {
            ModelToolStatus.simplifyFailed(cause(failure).message)
        }
        main.post { message = status }
    }

    /** The menu's Repair mesh (`repair_model`): repairs the selected model part via the engine. */
    fun repairNow() = work {
        val status = try {
            val applied = workspace.repairSelected({ job ->
                engine.runRepair(job, { _, _ -> }, { false })
            }, engineJobs).await()
            when {
                applied == null -> words(R.string.repair_select_model)
                else -> words(R.string.repair_completed)
            }
        } catch (failure: Throwable) {
            words(R.string.repair_failed) + " " + ModelToolStatus.reason(cause(failure).message)
        }
        main.post { message = status }
    }

    /** The menu's Boolean operation (`mesh_boolean_union`, `mesh_boolean_subtract`, `mesh_boolean_intersection`). */
    fun booleanNow(op: String) = work {
        val status = try {
            val applied = workspace.booleanSelected(op, { job ->
                engine.runBoolean(job, { _, _ -> }, { false })
            }, engineJobs).await()
            when {
                applied == null -> words(R.string.boolean_select_models)
                else -> words(R.string.boolean_completed)
            }
        } catch (failure: Throwable) {
            words(R.string.boolean_failed) + " " + ModelToolStatus.reason(cause(failure).message)
        }
        main.post { message = status }
    }

    /** The Measure tool (`tool_measure`): while on, a tap in the Workspace picks a feature instead of selecting. */
    var measuring by mutableStateOf(false)
        private set
    /** The Measure panel's readout of the picks (at most two), while the tool is on. */
    var measureReadout by mutableStateOf<MeasureReadout?>(null)
        private set
    /** The workspace's last Measure status (a pick, a miss, a failure, a cleared measurement). */
    var measureStatus by mutableStateOf<String?>(null)
        private set
    private var measurePicks: List<MeasurePick> = emptyList()

    /**
     * A Workspace tool's tap or stroke met a part a simplify preview draws in
     * its place, whose facets are not the project's: refused in the browser's
     * words (`refusePreviewedPick`) as the active tool's own status, nothing
     * painted, measured or laid flat.
     */
    fun refusePreviewedPick() {
        when {
            paint.state.active -> paint.refusePreviewed()
            measuring -> measureStatus = words(R.string.simplify_preview_pick)
            layingFlat -> layFlatNote = R.string.simplify_preview_pick
            brimEaring -> brimEarStatus = words(R.string.simplify_preview_pick)
        }
    }

    /**
     * Turns the Measure tool on — with a fresh pair of picks, as the browser's
     * `measureTool` — or off; Lay flat and painting go off. Off, the view is
     * assembled again: the explosion is the Assembly tool's view.
     */
    fun measure(on: Boolean) {
        if (on) layFlat(false)
        if (on && brimEaring) brimEars(false)
        if (on && variableLayerHeighting) variableLayerHeight(false)
        if (on && cutting) cutTool(false)
        if (on) drawnToolsOff()
        if (on && paint.state.active) paint.stop()
        measuring = on
        assembling = false
        measurePicks = emptyList()
        measureStatus = if (on) words(R.string.measure_start) else null
        explosionFactor = 1.0
        measured()
    }

    /**
     * The toolbar's Assembly (`tool_assembly`, the browser's `assemblyView`):
     * the Measure tool with a fresh pair of picks and the assembly status;
     * two faces picked on different models offer the alignments.
     */
    fun assembly() {
        measure(true)
        assembling = true
        measureStatus = words(R.string.assembly_start)
    }

    /**
     * Whether the Measure tool is on as the Assembly tool: its panel then
     * also explodes the view. (Both are the browser's Measure tool; the
     * explosion is the assembly's view, as upstream's assemble view's.)
     */
    var assembling by mutableStateOf(false)
        private set

    /** The Align section's view of the picks (the browser's `getAssemblySnapshot`), while two are picked. */
    var assemblyView by mutableStateOf<AssemblyView?>(null)
        private set

    /**
     * One alignment of the Align section (`assembly_align`,
     * `applyAssemblyAlignment`): the second pick's model moved so its face
     * meets the first's, as one undoable step — after which the picks, which
     * describe where the faces were, are dropped — or the workspace's words
     * for why nothing moved.
     */
    fun align(kind: AssemblyKind, parameter: Double? = null) {
        val picks = measurePicks
        work {
            val aligned = try {
                workspace.alignAssembly(picks, kind, parameter).await()
            } catch (failure: Throwable) {
                AssemblyAligned.Failed(cause(failure).message.orEmpty())
            }
            main.post {
                if (measurePicks !== picks) return@post
                measureStatus = when (aligned) {
                    is AssemblyAligned.Moved -> {
                        measurePicks = emptyList()
                        ProjectAssemblies.applied(kind)
                    }
                    AssemblyAligned.Aligned -> words(R.string.assembly_already_aligned)
                    is AssemblyAligned.Failed -> ProjectAssemblies.failed(aligned.message)
                    is AssemblyAligned.Refused -> words(
                        when (aligned.reason) {
                            AssemblyPairing.TWO_PICKS -> R.string.assembly_pick_two
                            AssemblyPairing.DIFFERENT_MODELS -> R.string.assembly_different_models
                            AssemblyPairing.GONE -> R.string.assembly_model_gone
                        },
                    )
                }
                measured()
            }
        }
    }

    /**
     * How far apart the Workspace draws the active plate's models (the
     * browser's `explosionFactor`, `assembly_explode`): 1 is assembled. The
     * view alone moves; the project never does.
     */
    var explosionFactor by mutableDoubleStateOf(1.0)
        private set

    /** Explodes the view to [factor] (`setExplosionFactor`): one below 1, or not a number, is refused in the browser's words. */
    fun explode(factor: Double) {
        if (ProjectAssemblies.explosionAllowed(factor)) explosionFactor = factor
        else measureStatus = words(R.string.assembly_explosion_refused)
    }

    /** A new, opened or restored project replaced the last: its picks named the old project's parts, and the view is assembled again. */
    private fun projectReplaced() {
        dev.orcaxr.nativeapp.mcp.tools.ModelingTools.clearParametricState()
        pendingParametricOverride = null
        explosionFactor = 1.0
        if (measurePicks.isNotEmpty()) {
            measurePicks = emptyList()
            measured()
        }
    }

    /** The panel's Clear (`measure_clear`): both picks dropped for a new measurement. */
    fun clearMeasure() {
        measurePicks = emptyList()
        measureStatus = words(R.string.measure_cleared)
        measured()
    }

    /** The readout of the picks now, and the Align section's view of them (main thread). */
    private fun measured() {
        val picks = measurePicks
        val result = if (picks.size >= 2 && ::workspace.isInitialized) workspace.measure(picks[0], picks[1]) else null
        measureReadout = if (measuring) ProjectMeasures.readout(true, picks, result) else null
        assemblyView = if (measuring && picks.size >= 2) ProjectAssemblies.view(picks) else null
    }

    /**
     * A tap in the Workspace while measuring (`pickMeasureFeature`): facet
     * [facet] of volume [volumeId] as instance [instanceId] places it, at the
     * volume-local [point] the tap met, picks the feature there — a third
     * pick starts a new measurement —; a tap on nothing is told to pick a
     * surface. As the browser's registry gate, nothing happens while the core
     * does not enable the tool.
     */
    fun measureAt(instanceId: String?, volumeId: String?, facet: Int, point: List<Double>?) {
        if (!ProjectEditing.enabled(view, "tool_measure")) return
        if (instanceId == null || volumeId.isNullOrEmpty() || point == null) {
            measureStatus = words(R.string.measure_missed)
            return
        }
        quietly {
            val result = try {
                workspace.measurePick(instanceId, volumeId, facet.toLong(), point).await()
            } catch (failure: Throwable) {
                val reason = cause(failure).message
                main.post { measureStatus = ModelToolStatus.measureFailed(reason) }
                return@quietly
            }
            main.post {
                if (!measuring) return@post
                when (result) {
                    is MeasurePickResult.Uneven -> measureStatus = result.message
                    is MeasurePickResult.Picked -> {
                        measurePicks = (if (measurePicks.size >= 2) emptyList() else measurePicks) + result.pick
                        measureStatus = ModelToolStatus.measurePicked(result.pick.summary)
                        measured()
                    }
                }
            }
        }
    }

    // ---- The Brim Ears tool, as the browser's workspace runs it ----

    /** The Brim Ears tool (`tool_brim_ears`): while on, a tap in the Workspace places an ear where it meets the object ears go on. */
    var brimEaring by mutableStateOf(false)
        private set
    /** The front radius the next ear takes (`brimEarRadiusMm`, the panel's Ear radius). */
    var brimEarRadiusMm by mutableDoubleStateOf(ProjectBrimEars.DEFAULT_RADIUS_MM)
        private set
    /** Radius edits finished (main thread): the field shows the radius again after each, even a refused one. */
    var brimEarRadiusEdits by mutableIntStateOf(0)
        private set
    /** What the tool shows (the object ears go on, its ears, the stranded ones), as last read ([refreshBrimEars]). */
    var brimEarState by mutableStateOf(BrimEarState())
        private set
    /** The tool's last status (what the browser's status bar says while it is on). */
    var brimEarStatus by mutableStateOf<String?>(null)
        private set

    /**
     * Turns the Brim Ears tool on — Lay flat, Measure and painting go off,
     * one tool at a time as the browser's `setTool` — with its status, or off.
     */
    fun brimEars(on: Boolean) {
        if (on) {
            layFlat(false)
            if (measuring) measure(false)
            if (variableLayerHeighting) variableLayerHeight(false)
            if (cutting) cutTool(false)
            drawnToolsOff()
            if (paint.state.active) paint.stop()
        }
        brimEaring = on
        brimEarStatus = if (on) words(R.string.brim_ears_start) else null
        if (on) refreshBrimEars()
    }

    /** Reads what the tool shows again (`getBrimEarSnapshot`), as the browser's panel does after every change of the project or the selection. */
    fun refreshBrimEars() = quietly {
        val state = workspace.brimEars().await()
        main.post { brimEarState = state }
    }

    /** A status of the tool: its own line while it is on, the area's message otherwise (the browser's one status bar). */
    private fun brimStatus(text: String) {
        main.post { if (brimEaring) brimEarStatus = text else message = text }
    }

    /** The panel's Ear radius (`brim_ears_configure`, `setBrimEarRadius`): one outside 0.1–20 mm is refused with the browser's status. */
    fun setBrimEarRadius(radiusMm: Double) {
        if (ProjectBrimEars.radiusAllowed(radiusMm)) brimEarRadiusMm = radiusMm else brimStatus(ProjectBrimEars.RADIUS_BOUNDS)
        brimEarRadiusEdits++
    }

    /**
     * A tap while placing ears met nothing to place on (`placeBrimEar`): no
     * single object is in scope ([inScope] false), or the tap missed it.
     */
    fun brimEarMissed(inScope: Boolean) = brimStatus(words(if (inScope) R.string.brim_ears_missed else R.string.brim_ears_select_tap))

    /**
     * A tap met part [volumeId] of object [objectId] at [point] (the part's
     * own millimetres): one ear there, at the object's base, with the
     * current radius, as one undoable step (`placeBrimEar`).
     */
    fun placeBrimEarAt(objectId: String, volumeId: String, point: List<Double>) {
        val radius = brimEarRadiusMm
        work {
            brimStatus(
                try {
                    workspace.placeBrimEarOnPart(objectId, volumeId, point, radius).await()
                    ProjectBrimEars.placed(radius)
                } catch (failure: Throwable) {
                    ProjectBrimEars.failed(cause(failure).message)
                },
            )
        }
    }

    /**
     * "Place on corners" (`brim_ears_auto`, `autoPlaceBrimEars`): an ear on
     * every first-layer corner of the object that would lift, with the
     * current radius, as one undoable step; then the tool opens, so the discs
     * are on the model, as the browser's does.
     */
    fun autoPlaceBrimEars() {
        val radius = brimEarRadiusMm
        work {
            val status = try {
                when (val outcome = workspace.autoPlaceBrimEars(radius).await()) {
                    BrimEarAuto.NoTarget -> words(R.string.brim_ears_select_auto)
                    BrimEarAuto.NoGeometry -> words(R.string.brim_ears_no_geometry)
                    is BrimEarAuto.NoEars -> ProjectBrimEars.noEars(outcome.reason)
                    is BrimEarAuto.Placed -> {
                        main.post { if (!brimEaring) brimEars(true) }
                        ProjectBrimEars.autoPlaced(outcome.count)
                    }
                }
            } catch (failure: Throwable) {
                words(R.string.brim_ears_failed, cause(failure).message.orEmpty())
            }
            brimStatus(status)
        }
    }

    /** "Clear all" (`brim_ears_clear`): every ear of the object as one undoable step. */
    fun clearBrimEars() = work {
        brimStatus(
            try {
                when (workspace.clearBrimEars().await()) {
                    BrimEarClear.NO_TARGET -> words(R.string.brim_ears_select_clear)
                    BrimEarClear.NO_EARS -> words(R.string.brim_ears_none)
                    BrimEarClear.CLEARED -> words(R.string.brim_ears_cleared)
                }
            } catch (failure: Throwable) {
                words(R.string.brim_ears_failed, cause(failure).message.orEmpty())
            },
        )
    }

    /** A placed ear's Remove (`brim_ears_remove`): ear [index] as one undoable step; undo puts it back at its index. */
    fun removeBrimEar(index: Int) = work {
        val status = try {
            if (workspace.removeBrimEar(index.toLong()).await()) words(R.string.brim_ears_removed) else null
        } catch (failure: Throwable) {
            ProjectBrimEars.failed(cause(failure).message)
        }
        status?.let(::brimStatus)
    }

    // ---- The Variable Layer Height tool ----

    /** The Variable Layer Height tool (`variable_layer_height`): calculate and edit layer heights per-Z on the selected model. */
    var variableLayerHeighting by mutableStateOf(false)
        private set
    /** The adaptive quality/speed factor (0.0–1.0, default 0.5). */
    var vlhQuality by mutableFloatStateOf(0.5f)
    /** The smooth radius in mm (1.0–10.0, default 1.0). */
    var vlhRadius by mutableFloatStateOf(1.0f)
    /** The tool's last status. */
    var vlhStatus by mutableStateOf<String?>(null)

    /** Turns the Variable Layer Height tool on or off. */
    fun variableLayerHeight(on: Boolean) {
        if (on) {
            layFlat(false)
            if (measuring) measure(false)
            if (brimEaring) brimEars(false)
            if (cutting) cutTool(false)
            drawnToolsOff()
            if (paint.state.active) paint.stop()
        }
        variableLayerHeighting = on
        vlhStatus = null
    }

    // ---- The Planar Cut tool (`tool_cut`) and Auto Face Orientation (`tool_face_detector`) ----

    /** Whether the Planar Cut tool (`tool_cut`) is active. */
    var cutting by mutableStateOf(false)
        private set

    /** Current planar cut configuration (`PlanarCutConfiguration`). */
    var cutConfiguration by mutableStateOf(dev.orcaxr.core.PlanarCutConfiguration())

    /** Status message for the Planar Cut tool. */
    var cutStatus by mutableStateOf<String?>(null)

    /** Turns the Planar Cut tool on or off. */
    fun cutTool(on: Boolean) {
        if (on) {
            layFlat(false)
            if (measuring) measure(false)
            if (brimEaring) brimEars(false)
            if (variableLayerHeighting) variableLayerHeight(false)
            drawnToolsOff()
            if (paint.state.active) paint.stop()
        }
        cutting = on
        cutStatus = null
    }

    /** Executes the planar cut with [cutConfiguration] on the selected model. */
    fun applyCut() {
        val cfg = cutConfiguration
        work {
            try {
                val res = workspace.cutSelected(cfg, cfg.toObjects).await()
                main.post {
                    val statusText = ModelToolStatus.cutDone(res.objectName, res.partCount, res.toObjects)
                    cutStatus = statusText
                    message = statusText
                }
            } catch (failure: Throwable) {
                val reason = cause(failure)
                main.post {
                    val statusText = ModelToolStatus.cutFailed(reason.message ?: reason.javaClass.simpleName)
                    cutStatus = statusText
                    message = statusText
                }
            }
        }
    }

    /** Automatically orients the selected instances (`tool_face_detector`) to maximize flat bed contact and minimize overhang area. */
    fun autoOrientNow() = work {
        try {
            val count = workspace.autoOrientSelected().await()
            main.post {
                message = if (count == null || count == 0) {
                    words(R.string.action_hint_tool_face_detector)
                } else {
                    "${words(R.string.action_tool_face_detector)}: $count"
                }
            }
        } catch (failure: Throwable) {
            val reason = cause(failure)
            main.post {
                message = "${words(R.string.action_tool_face_detector)}: ${reason.message ?: reason.javaClass.simpleName}"
            }
        }
    }

    /** Calculate and apply adaptive variable layer heights to the selected model. */
    fun applyAdaptiveLayerHeight() {
        work {
            try {
                workspace.adaptiveLayerHeight(vlhQuality.toDouble()).get()
                main.post {
                    vlhStatus = words(R.string.workspace_applied_adaptive_layer_height)
                }
            } catch (failure: Throwable) {
                val reason = cause(failure)
                main.post {
                    vlhStatus = "${words(R.string.workspace_variable_layer_height_failed)}: ${reason.message ?: reason.javaClass.simpleName}"
                }
            }
        }
    }

    /** Smooth variable layer heights on the selected model. */
    fun applySmoothLayerHeight() {
        work {
            try {
                workspace.smoothLayerHeight(vlhRadius.toDouble()).get()
                main.post {
                    vlhStatus = "Smoothed variable layer heights."
                }
            } catch (failure: Throwable) {
                val reason = cause(failure)
                main.post {
                    vlhStatus = "${words(R.string.workspace_variable_layer_height_failed)}: ${reason.message ?: reason.javaClass.simpleName}"
                }
            }
        }
    }

    /** Reset variable layer heights on the selected model. */
    fun applyResetLayerHeight() {
        work {
            try {
                workspace.resetLayerHeight().get()
                main.post {
                    vlhStatus = words(R.string.vlh_reset_applied)
                }
            } catch (failure: Throwable) {
                val reason = cause(failure)
                main.post {
                    vlhStatus = "${words(R.string.workspace_variable_layer_height_failed)}: ${reason.message ?: reason.javaClass.simpleName}"
                }
            }
        }
    }

    /** Add Magnet Hole cavity to the selected model (`add_magnet`). */
    fun addMagnetHole() {
        work {
            try {
                workspace.addMagnetHole().get()
                main.post {
                    message = words(R.string.workspace_added_magnet_hole)
                }
            } catch (failure: Throwable) {
                val reason = cause(failure)
                main.post {
                    message = "${words(R.string.workspace_add_magnet_hole_failed)}: ${reason.message ?: reason.javaClass.simpleName}"
                }
            }
        }
    }

    /** Add a layer event (pause, custom G-code) at [topZMm]. */
    fun addLayerEvent(eventType: dev.orcaxr.core.ProjectIntents.LayerEventType, topZMm: Double, code: String? = null) {
        val plateId = view.activePlate?.id ?: "plate:1"
        work {
            try {
                workspace.addLayerEvent(plateId, eventType, topZMm, code = code).get()
                main.post {
                    message = "Added layer event at ${String.format(Locale.US, "%.2f", topZMm)} mm"
                }
            } catch (failure: Throwable) {
                val reason = cause(failure)
                main.post {
                    message = "Add layer event failed: ${reason.message ?: reason.javaClass.simpleName}"
                }
            }
        }
    }

    // ---- The wipe tower ----

    /** The Process section's "Auto-position wipe tower" (the browser's `wipeTowerAuto`): off until switched on. */
    var wipeTowerAuto by mutableStateOf(false)
        private set
    /** The last wipe-tower status, shown under that switch as well as in the Project area. */
    var wipeTowerStatus by mutableStateOf<String?>(null)
        private set

    private fun towerStatus(text: String) {
        main.post {
            wipeTowerStatus = text
            message = text
        }
    }

    /**
     * Places the active plate's tower (the workspace's `autoPlaceWipeTower`)
     * on the worker; [fromProfile]: whether a chosen catalog profile states
     * the printable rectangle, which the browser hands over from its profile.
     * Answers the browser's status.
     */
    private fun placeTower(fromProfile: Boolean): String = try {
        if (workspace.autoPlaceWipeTower(fromProfile).await() != null) words(R.string.wipe_tower_placed) else words(R.string.wipe_tower_failed)
    } catch (_: Throwable) {
        words(R.string.wipe_tower_failed)
    }

    /**
     * "Auto-place Wipe Tower" (`auto_place_wipe`): the active plate's tower
     * moved where it has the most room around its printed footprint, as one
     * undoable step, with the browser's status.
     */
    fun autoPlaceWipeTower() {
        val fromProfile = !profilesView.authored
        work { towerStatus(placeTower(fromProfile)) }
    }

    /**
     * The Process section's switch (`auto_place_wipe` with `enabled`, the
     * workspace's `setWipeTowerAuto`): switched on, it places the tower at
     * once; either way it says so in the browser's words.
     */
    fun switchWipeTowerAuto(on: Boolean) {
        val fromProfile = !profilesView.authored
        wipeTowerAuto = on
        work {
            if (on) placeTower(fromProfile) else workspace.disableWipeTower().await()
            towerStatus(words(if (on) R.string.wipe_tower_auto_on else R.string.wipe_tower_auto_off))
        }
    }

    /** Disables or removes the prime/wipe tower from the active plate. */
    fun disableWipeTower() = work {
        workspace.disableWipeTower().await()
        towerStatus("Wipe tower disabled")
    }

    /** The active plate's wipe tower as the Workspace draws it (the browser's ghost); none without an enabled tower. */
    var wipeTowerGhost by mutableStateOf<ProjectIntents.WipeTowerGhost?>(null)
        private set

    /** Reads the ghost again ([ProjectWorkspace.wipeTowerGhost]), as the browser rebuilds it after every change of the project. */
    fun refreshWipeTowerGhost() = quietly {
        val rawGhost = workspace.wipeTowerGhost().await()
        val rev = workspace.view.revision?.revision
        val failure = shortPrimeTowerLastFailure?.takeIf { rev != null && it.revision == rev }
        val ghost = if (rawGhost != null && failure?.witness != null) {
            val env = (rawGhost.shortTowerEnvelope as? ProjectIntents.OptionalShortTowerEnvelope.Value)?.value
            if (env != null) {
                rawGhost.copy(
                    shortTowerEnvelope = ProjectIntents.OptionalShortTowerEnvelope.Value(
                        env.copy(witness = ProjectIntents.OptionalShortTowerWitness.Value(failure.witness)),
                    ),
                )
            } else {
                rawGhost
            }
        } else {
            rawGhost
        }
        main.post { wipeTowerGhost = ghost }
    }

    /** The project's wave-overhang settings as the shared table resolves them. */
    var waveSettings by mutableStateOf<WaveSettingsState?>(null)
        private set

    /** Resolves 0-based active toolheads on the active plate for wave hardware safety checks. */
    internal fun resolveActivePlateToolheads(snapshot: dev.orcaxr.core.ProjectSettingsOverrideSnapshot): List<Int> {
        val activePlateId = workspace.view.activePlate?.id
        val optionsById = workspace.view.filaments.options.associateBy { it.id }
        val tools = linkedSetOf<Int>()
        fun addFilament(id: String?) {
            val opt = id?.let(optionsById::get) ?: return
            if (!opt.mixed) {
                opt.toolId?.takeIf { it >= 0 }?.let(tools::add)
            } else {
                for (comp in opt.recipe) {
                    optionsById[comp.filamentId]?.toolId?.takeIf { it >= 0 }?.let(tools::add)
                }
            }
        }
        if (activePlateId != null) {
            val scope = ProjectIntents.ModelColorScope.Plate(
                ProjectIntents.PlateScope(activePlateId.map { it.code }),
            )
            val usage = runCatching { workspace.modelColorUsage(scope).await() }.getOrNull()
            if (usage != null) {
                for (entry in usage.entries) {
                    when (val opt = entry.filamentId) {
                        is ProjectIntents.OptionalId.Value -> {
                            val fid = String(CharArray(opt.value.size) { opt.value[it].toChar() })
                            addFilament(fid)
                        }
                        is ProjectIntents.OptionalId.Absent -> tools.add(0)
                    }
                }
            }
        }
        val effectiveMap = dev.orcaxr.nativeapp.prepare.MiniJson.parseMap(snapshot.effectiveConfigJson)
        val wallSlot = when (val raw = effectiveMap["wall_filament"]) {
            is Number -> raw.toInt()
            is String -> raw.trim().toIntOrNull()
            else -> null
        }
        if (wallSlot != null && wallSlot >= 1) {
            tools.add(wallSlot - 1)
        }
        return if (tools.isEmpty()) listOf(0) else tools.sorted()
    }

    /** Re-resolves wave-overhang settings against current project overrides, active plate toolheads, and profile config. */
    fun refreshWaveSettings() = quietly {
        val snapshot = workspace.projectSettingsOverrideSnapshot().await()
        val activeTools = resolveActivePlateToolheads(snapshot)
        val preliminary = WaveOverhangs.resolve(snapshot, activeToolheads = activeTools, hasScopedWaveOverrides = false)
        val hasScoped = if (!preliminary.enabled) {
            runCatching { workspace.usesWaveOverhangs().await() }.getOrDefault(false)
        } else {
            false
        }
        val state = if (hasScoped) {
            WaveOverhangs.resolve(snapshot, activeToolheads = activeTools, hasScopedWaveOverrides = true)
        } else {
            preliminary
        }
        main.post { waveSettings = state }
    }

    /** Whether any region in the project slices with `wave_overhangs` enabled. */
    override fun usesWaveOverhangs(): CompletableFuture<Boolean> =
        started.thenCompose { it.usesWaveOverhangs() }

    /** Sets one wave-overhang setting as a canonical project settings override. */
    fun setWaveSetting(key: String, value: Any) = work {
        val option = WaveOverhangs.OPTIONS_BY_KEY[key] ?: return@work
        val problem = WaveOverhangs.valueProblem(option, value)
        if (problem != null) {
            val text = if (problem.formatArgs.isNotEmpty()) {
                getApplication<Application>().getString(problem.messageRes, *problem.formatArgs.toTypedArray())
            } else {
                getApplication<Application>().getString(problem.messageRes)
            }
            main.post { message = text }
            return@work
        }
        val snapshot = workspace.projectSettingsOverrideSnapshot().await()
        val nextOverrides = WaveOverhangs.withValue(snapshot.overridesJson, key, value)
        workspace.applyProjectSettingsOverrides(
            inheritedConfigJson = snapshot.inheritedConfigJson,
            overridesJson = nextOverrides,
            sourceRevision = snapshot.sourceRevision,
            sourceHash = snapshot.sourceHash,
        ).await()
        refreshWaveSettings()
    }

    /** Steps a numeric wave-overhang option safely using active filament/nozzle context. */
    fun stepWaveSetting(key: String, direction: Int) = work {
        val snapshot = workspace.projectSettingsOverrideSnapshot().await()
        val activeTools = resolveActivePlateToolheads(snapshot)
        val resolved = WaveOverhangs.resolve(snapshot, activeToolheads = activeTools)
        val entry = resolved.options.firstOrNull { it.option.key == key } ?: return@work
        val effectiveMap = dev.orcaxr.nativeapp.prepare.MiniJson.parseMap(snapshot.effectiveConfigJson)
        val stepped = WaveOverhangs.steppedValue(entry, direction, effectiveMap, activeTools)
        if (stepped == entry.value) return@work
        val nextOverrides = WaveOverhangs.withValue(snapshot.overridesJson, key, stepped)
        workspace.applyProjectSettingsOverrides(
            inheritedConfigJson = snapshot.inheritedConfigJson,
            overridesJson = nextOverrides,
            sourceRevision = snapshot.sourceRevision,
            sourceHash = snapshot.sourceHash,
        ).await()
        refreshWaveSettings()
    }

    /** Switches a passthrough wave option to its `Auto / Normal` sentinel (clearing override if inherited matches). */
    fun setWaveAuto(key: String) = work {
        val snapshot = workspace.projectSettingsOverrideSnapshot().await()
        val nextOverrides = WaveOverhangs.withAuto(snapshot.overridesJson, snapshot.inheritedConfigJson, key)
        workspace.applyProjectSettingsOverrides(
            inheritedConfigJson = snapshot.inheritedConfigJson,
            overridesJson = nextOverrides,
            sourceRevision = snapshot.sourceRevision,
            sourceHash = snapshot.sourceHash,
        ).await()
        refreshWaveSettings()
    }

    /** Switches a passthrough wave option to `Custom` using its safe starting value (never 5 °C for nozzle temp). */
    fun setWaveCustom(key: String) = work {
        val snapshot = workspace.projectSettingsOverrideSnapshot().await()
        val activeTools = resolveActivePlateToolheads(snapshot)
        val nextOverrides = WaveOverhangs.withCustom(snapshot.overridesJson, snapshot.effectiveConfigJson, key, activeTools)
        workspace.applyProjectSettingsOverrides(
            inheritedConfigJson = snapshot.inheritedConfigJson,
            overridesJson = nextOverrides,
            sourceRevision = snapshot.sourceRevision,
            sourceHash = snapshot.sourceHash,
        ).await()
        refreshWaveSettings()
    }

    /** Initializes corner-taper starter values (`corner_spacing = 0.5 * line_spacing`, `taper_distance = 3`). */
    fun initWaveCornerTaper() = work {
        val snapshot = workspace.projectSettingsOverrideSnapshot().await()
        val activeTools = resolveActivePlateToolheads(snapshot)
        val resolved = WaveOverhangs.resolve(snapshot, activeToolheads = activeTools)
        val nextOverrides = WaveOverhangs.withCornerTaperInit(snapshot.overridesJson, resolved)
        workspace.applyProjectSettingsOverrides(
            inheritedConfigJson = snapshot.inheritedConfigJson,
            overridesJson = nextOverrides,
            sourceRevision = snapshot.sourceRevision,
            sourceHash = snapshot.sourceHash,
        ).await()
        refreshWaveSettings()
    }

    /** Clears one wave-overhang override, returning to inherited or default. */
    fun clearWaveSetting(key: String) = work {
        val snapshot = workspace.projectSettingsOverrideSnapshot().await()
        val nextOverrides = WaveOverhangs.withoutValue(snapshot.overridesJson, key)
        workspace.applyProjectSettingsOverrides(
            inheritedConfigJson = snapshot.inheritedConfigJson,
            overridesJson = nextOverrides,
            sourceRevision = snapshot.sourceRevision,
            sourceHash = snapshot.sourceHash,
        ).await()
        refreshWaveSettings()
    }

    /** Resets all wave-overhang overrides for the project. */
    fun resetWaveSettings() = work {
        val snapshot = workspace.projectSettingsOverrideSnapshot().await()
        val nextOverrides = WaveOverhangs.withoutOverrides(snapshot.overridesJson)
        workspace.applyProjectSettingsOverrides(
            inheritedConfigJson = snapshot.inheritedConfigJson,
            overridesJson = nextOverrides,
            sourceRevision = snapshot.sourceRevision,
            sourceHash = snapshot.sourceHash,
        ).await()
        refreshWaveSettings()
        main.post { message = words(R.string.wave_reset_applied) }
    }

    /** Applies a quick fix suggested by a wave-overhang notice or row note. */
    fun fixWaveNotice(fixId: String, fixValue: Any? = null) = work {
        val snapshot = workspace.projectSettingsOverrideSnapshot().await()
        val nextOverrides = WaveOverhangs.withNoticeFix(
            overridesJson = snapshot.overridesJson,
            fixId = fixId,
            inheritedJson = snapshot.inheritedConfigJson,
            fixValue = fixValue,
        )
        workspace.applyProjectSettingsOverrides(
            inheritedConfigJson = snapshot.inheritedConfigJson,
            overridesJson = nextOverrides,
            sourceRevision = snapshot.sourceRevision,
            sourceHash = snapshot.sourceHash,
        ).await()
        refreshWaveSettings()
        refreshPrintSettings()
    }

    /** The project's essential print and process settings (Brim, Supports, Infill, Walls). */
    var printSettings by mutableStateOf(PrintProcessSettings())
        private set

    /** Latest passive Easy-Release Support Interface evaluation report from Rust `orcaxr-project`. */
    var supportInterfaceReport by mutableStateOf<ProjectIntents.SupportInterfacePlanReport?>(null)
        private set

    /** Last refusal code from applying/clearing Easy-Release Support Interface, surfaced inline. */
    var supportInterfaceError by mutableStateOf<String?>(null)
        private set

    @Volatile private var passivePrinterSlots: List<ProjectIntents.MoonrakerFilamentSlot> = emptyList()
    @Volatile private var printerSessionGeneration: Long = 0L
    @Volatile private var inFlightSlotVerify: CompletableFuture<List<ProjectIntents.MoonrakerFilamentSlot>?>? = null

    /** Optional live printer slot verification hook installed by [MainActivity]. */
    @Volatile var fetchPrinterFilamentSlots: (() -> CompletableFuture<List<ProjectIntents.MoonrakerFilamentSlot>>)? = null

    /** Updates read-only passive Moonraker slot snapshots without mutating [ProjectState]. */
    fun updatePassivePrinterSlots(slots: List<ProjectIntents.MoonrakerFilamentSlot>) {
        passivePrinterSlots = slots.toList()
        refreshSupportInterface()
    }

    /** Bumps printer connection generation on disconnect/host switch so stale click-time verifies abort cleanly. */
    fun bumpPrinterSessionGeneration() {
        printerSessionGeneration += 1L
        passivePrinterSlots = emptyList()
        refreshSupportInterface()
    }

    private fun utf16Units(value: String): List<Int> = List(value.length) { value[it].code }
    private fun decodeUtf16(units: List<Int>): String = String(CharArray(units.size) { units[it].toChar() })

    private fun verifyPrinterSlotsCoalesced(timeoutMs: Long = 2500L): List<ProjectIntents.MoonrakerFilamentSlot> {
        val fetcher = fetchPrinterFilamentSlots ?: return passivePrinterSlots
        val existing = inFlightSlotVerify
        val task = existing ?: CompletableFuture.supplyAsync {
            runCatching { fetcher().get(timeoutMs, TimeUnit.MILLISECONDS) }.getOrNull()
        }.also { created ->
            inFlightSlotVerify = created
            created.whenComplete { _, _ ->
                if (inFlightSlotVerify === created) inFlightSlotVerify = null
            }
        }
        val fresh = runCatching { task.get(timeoutMs, TimeUnit.MILLISECONDS) }.getOrNull()
        if (!fresh.isNullOrEmpty()) {
            passivePrinterSlots = fresh.toList()
        }
        return passivePrinterSlots
    }

    /** Re-evaluates read-only Easy-Release Support Interface status against current project + passive printer slots. */
    fun refreshSupportInterface() = quietly {
        val req = ProjectIntents.SupportInterfaceRequest.Evaluate(
            ProjectIntents.SupportInterfaceEvaluateRequest(
                plateId = ProjectIntents.OptionalId.Absent(ProjectIntents.Empty),
                externalSlots = passivePrinterSlots,
            ),
        )
        val reply = workspace.supportInterface(req, profiles.loadedCatalog).await()
        val report = when (reply) {
            is ProjectIntents.SupportInterfaceReply.Evaluated -> reply.value.report
            is ProjectIntents.SupportInterfaceReply.Planned -> reply.value.report
            is ProjectIntents.SupportInterfaceReply.Refused -> reply.value.report
        }
        main.post { supportInterfaceReport = report }
        refreshShortPrimeTower()
    }

    // ---- Short Prime Tower (No Sparse Layers) -------------------------------

    data class ShortTowerVerificationFailure(
        val plateId: String,
        val revision: Long,
        val status: String,
        val witness: ProjectIntents.ShortTowerWitness?,
    )

    data class ShortPrimeTowerToolOutcome(
        val ok: Boolean,
        val evaluation: ProjectIntents.ShortPrimeTowerEvaluation?,
        val reasonCode: String? = null,
        val message: String,
    )

    var shortPrimeTowerEvaluation by mutableStateOf<ProjectIntents.ShortPrimeTowerEvaluation?>(null)
        private set

    var shortPrimeTowerLastFailure by mutableStateOf<ShortTowerVerificationFailure?>(null)
        private set

    private val shortPrimeTowerExcludedCorners = mutableListOf<ProjectIntents.WipeTowerBiasName>()

    fun refreshShortPrimeTower() = quietly {
        val plateId = workspace.view.activePlate?.id ?: return@quietly
        val req = ProjectIntents.ShortPrimeTowerRequest.Evaluate(
            ProjectIntents.ShortPrimeTowerEvaluateRequest(
                plateId = utf16Units(plateId),
                excludedCorners = emptyList(),
            ),
        )
        val reply = workspace.shortPrimeTower(req).await()
        val evaluation = when (reply) {
            is ProjectIntents.ShortPrimeTowerReply.Evaluation -> reply.value
            is ProjectIntents.ShortPrimeTowerReply.Plan -> reply.value.evaluation
            is ProjectIntents.ShortPrimeTowerReply.Refused -> reply.value.evaluation
        }
        main.post {
            shortPrimeTowerEvaluation = evaluation
            if (shortPrimeTowerLastFailure != null && shortPrimeTowerLastFailure?.revision != workspace.view.revision?.revision) {
                shortPrimeTowerLastFailure = null
            }
        }
        refreshWipeTowerGhost()
    }

    override fun evaluateShortPrimeTower(plateId: String): ProjectIntents.ShortPrimeTowerEvaluation? = runCatching {
        val req = ProjectIntents.ShortPrimeTowerRequest.Evaluate(
            ProjectIntents.ShortPrimeTowerEvaluateRequest(
                plateId = utf16Units(plateId),
                excludedCorners = emptyList(),
            ),
        )
        when (val reply = workspace.shortPrimeTower(req).get()) {
            is ProjectIntents.ShortPrimeTowerReply.Evaluation -> reply.value
            is ProjectIntents.ShortPrimeTowerReply.Plan -> reply.value.evaluation
            is ProjectIntents.ShortPrimeTowerReply.Refused -> reply.value.evaluation
        }
    }.getOrNull()

    override fun recordShortTowerVerificationFailure(
        plateId: String,
        revision: Long,
        status: String,
        witness: ProjectIntents.ShortTowerWitness?,
    ) {
        main.post {
            shortPrimeTowerLastFailure = ShortTowerVerificationFailure(plateId, revision, status, witness)
        }
        refreshWipeTowerGhost()
    }

    override fun clearShortTowerVerificationFailure() {
        main.post {
            shortPrimeTowerLastFailure = null
        }
        shortPrimeTowerExcludedCorners.clear()
        refreshWipeTowerGhost()
    }

    fun applyShortPrimeTower(
        excludedCorners: List<ProjectIntents.WipeTowerBiasName> = emptyList(),
    ) = work {
        val plateId = workspace.view.activePlate?.id ?: return@work
        val snap = workspace.projectSettingsOverrideSnapshot().await()
        val req = ProjectIntents.ShortPrimeTowerRequest.PlanEnable(
            ProjectIntents.ShortPrimeTowerPlanEnableRequest(
                plateId = utf16Units(plateId),
                excludedCorners = excludedCorners.take(4),
                guard = ProjectIntents.SettingsGuard(snap.sourceRevision, utf16Units(snap.sourceHash)),
            ),
        )
        when (val reply = workspace.shortPrimeTower(req).await()) {
            is ProjectIntents.ShortPrimeTowerReply.Refused -> {
                main.post { shortPrimeTowerEvaluation = reply.value.evaluation }
                towerStatus("Short Prime Tower unavailable (${decodeUtf16(reply.value.code)})")
            }
            is ProjectIntents.ShortPrimeTowerReply.Plan -> {
                val cmds = reply.value.commands
                if (cmds.isNotEmpty()) {
                    workspace.executeCommandBatch(decodeUtf16(reply.value.undoLabel), cmds).await()
                }
                main.post {
                    shortPrimeTowerEvaluation = reply.value.evaluation
                    shortPrimeTowerLastFailure = null
                }
                refreshPrintSettings()
                refreshWipeTowerGhost()
                refreshShortPrimeTower()
                towerStatus("Short Prime Tower enabled")
            }
            is ProjectIntents.ShortPrimeTowerReply.Evaluation -> {
                main.post { shortPrimeTowerEvaluation = reply.value }
            }
        }
    }

    fun disableShortPrimeTower() = work {
        val plateId = workspace.view.activePlate?.id ?: return@work
        val snap = workspace.projectSettingsOverrideSnapshot().await()
        val req = ProjectIntents.ShortPrimeTowerRequest.PlanDisable(
            ProjectIntents.ShortPrimeTowerPlanDisableRequest(
                plateId = utf16Units(plateId),
                guard = ProjectIntents.SettingsGuard(snap.sourceRevision, utf16Units(snap.sourceHash)),
            ),
        )
        when (val reply = workspace.shortPrimeTower(req).await()) {
            is ProjectIntents.ShortPrimeTowerReply.Refused -> {
                main.post { shortPrimeTowerEvaluation = reply.value.evaluation }
            }
            is ProjectIntents.ShortPrimeTowerReply.Plan -> {
                val cmds = reply.value.commands
                if (cmds.isNotEmpty()) {
                    workspace.executeCommandBatch(decodeUtf16(reply.value.undoLabel), cmds).await()
                }
                shortPrimeTowerExcludedCorners.clear()
                main.post {
                    shortPrimeTowerEvaluation = reply.value.evaluation
                    shortPrimeTowerLastFailure = null
                }
                refreshPrintSettings()
                refreshWipeTowerGhost()
                refreshShortPrimeTower()
                towerStatus("Full-height prime tower restored")
            }
            is ProjectIntents.ShortPrimeTowerReply.Evaluation -> {
                main.post { shortPrimeTowerEvaluation = reply.value }
            }
        }
    }

    fun retryShortPrimeTowerAnotherCorner(onReadyToSlice: () -> Unit) = work {
        val eval = shortPrimeTowerEvaluation
        val env = (eval?.envelope as? ProjectIntents.OptionalClearanceEnvelope.Value)?.value
        val ghost = wipeTowerGhost
        if (env != null && ghost != null && ghost.positionMm.size >= 2) {
            val midX = (env.bedRectMm.xMin + env.bedRectMm.xMax) * 0.5
            val midY = (env.bedRectMm.yMin + env.bedRectMm.yMax) * 0.5
            val corner = if (ghost.positionMm[0] < midX) {
                if (ghost.positionMm[1] >= midY) ProjectIntents.WipeTowerBiasName.BackLeft else ProjectIntents.WipeTowerBiasName.FrontLeft
            } else {
                if (ghost.positionMm[1] >= midY) ProjectIntents.WipeTowerBiasName.BackRight else ProjectIntents.WipeTowerBiasName.FrontRight
            }
            if (corner !in shortPrimeTowerExcludedCorners && shortPrimeTowerExcludedCorners.size < 4) {
                shortPrimeTowerExcludedCorners.add(corner)
            }
        }
        val plateId = workspace.view.activePlate?.id ?: return@work
        val snap = workspace.projectSettingsOverrideSnapshot().await()
        val req = ProjectIntents.ShortPrimeTowerRequest.PlanEnable(
            ProjectIntents.ShortPrimeTowerPlanEnableRequest(
                plateId = utf16Units(plateId),
                excludedCorners = shortPrimeTowerExcludedCorners.take(4),
                guard = ProjectIntents.SettingsGuard(snap.sourceRevision, utf16Units(snap.sourceHash)),
            ),
        )
        when (val reply = workspace.shortPrimeTower(req).await()) {
            is ProjectIntents.ShortPrimeTowerReply.Plan -> {
                if (reply.value.commands.isNotEmpty()) {
                    workspace.executeCommandBatch(decodeUtf16(reply.value.undoLabel), reply.value.commands).await()
                }
                main.post {
                    shortPrimeTowerEvaluation = reply.value.evaluation
                    shortPrimeTowerLastFailure = null
                }
                refreshPrintSettings()
                refreshWipeTowerGhost()
                refreshShortPrimeTower()
                main.post { onReadyToSlice() }
            }
            is ProjectIntents.ShortPrimeTowerReply.Refused -> {
                main.post { shortPrimeTowerEvaluation = reply.value.evaluation }
                towerStatus("No other clear corner found (${decodeUtf16(reply.value.code)})")
            }
            is ProjectIntents.ShortPrimeTowerReply.Evaluation -> {
                main.post { shortPrimeTowerEvaluation = reply.value }
            }
        }
    }

    fun applyShortPrimeTowerForTool(
        enabled: Boolean,
        excludedCorners: List<ProjectIntents.WipeTowerBiasName> = emptyList(),
    ): ShortPrimeTowerToolOutcome {
        val plateId = workspace.view.activePlate?.id
            ?: return ShortPrimeTowerToolOutcome(false, null, "noActivePlate", "No active plate.")
        val snap = workspace.projectSettingsOverrideSnapshot().get()
        val guard = ProjectIntents.SettingsGuard(snap.sourceRevision, utf16Units(snap.sourceHash))
        val req = if (enabled) {
            ProjectIntents.ShortPrimeTowerRequest.PlanEnable(
                ProjectIntents.ShortPrimeTowerPlanEnableRequest(utf16Units(plateId), excludedCorners.take(4), guard),
            )
        } else {
            ProjectIntents.ShortPrimeTowerRequest.PlanDisable(
                ProjectIntents.ShortPrimeTowerPlanDisableRequest(utf16Units(plateId), guard),
            )
        }
        return when (val reply = workspace.shortPrimeTower(req).get()) {
            is ProjectIntents.ShortPrimeTowerReply.Refused -> {
                val code = decodeUtf16(reply.value.code)
                main.post { shortPrimeTowerEvaluation = reply.value.evaluation }
                ShortPrimeTowerToolOutcome(false, reply.value.evaluation, code, "Short Prime Tower refused ($code).")
            }
            is ProjectIntents.ShortPrimeTowerReply.Plan -> {
                if (reply.value.commands.isNotEmpty()) {
                    workspace.executeCommandBatch(decodeUtf16(reply.value.undoLabel), reply.value.commands).get()
                }
                main.post {
                    shortPrimeTowerEvaluation = reply.value.evaluation
                    shortPrimeTowerLastFailure = null
                }
                refreshPrintSettings()
                refreshWipeTowerGhost()
                refreshShortPrimeTower()
                ShortPrimeTowerToolOutcome(
                    true,
                    reply.value.evaluation,
                    null,
                    if (enabled) "Short Prime Tower enabled." else "Full-height prime tower restored.",
                )
            }
            is ProjectIntents.ShortPrimeTowerReply.Evaluation -> {
                main.post { shortPrimeTowerEvaluation = reply.value }
                ShortPrimeTowerToolOutcome(true, reply.value, null, "Short Prime Tower state unchanged.")
            }
        }
    }

    /** Blocking read-only evaluation helper for MCP tools (`get_print_settings`, `audit_printability`). */
    fun evaluateSupportInterfaceNow(plateId: String? = null): ProjectIntents.SupportInterfacePlanReport? = runCatching {
        val req = ProjectIntents.SupportInterfaceRequest.Evaluate(
            ProjectIntents.SupportInterfaceEvaluateRequest(
                plateId = if (!plateId.isNullOrBlank()) {
                    ProjectIntents.OptionalId.Value(utf16Units(plateId))
                } else {
                    ProjectIntents.OptionalId.Absent(ProjectIntents.Empty)
                },
                externalSlots = passivePrinterSlots,
            ),
        )
        when (val reply = workspace.supportInterface(req, profiles.loadedCatalog).get()) {
            is ProjectIntents.SupportInterfaceReply.Evaluated -> reply.value.report
            is ProjectIntents.SupportInterfaceReply.Planned -> reply.value.report
            is ProjectIntents.SupportInterfaceReply.Refused -> reply.value.report
        }
    }.getOrNull()

    data class SupportInterfacePlanOutcome(
        val applied: Boolean,
        val confirmationRequired: Boolean = false,
        val confirmSlot: Int? = null,
        val confirmPresetName: String? = null,
        val message: String,
        val report: ProjectIntents.SupportInterfacePlanReport? = null,
    )

    /**
     * Synchronous MCP / Voice entry point for Easy-Release Support Interface.
     * When [allowUnsyncedAdoption] is false and adopting a printer spool is needed,
     * returns `confirmationRequired = true` WITHOUT mutating canonical state.
     */
    fun applySupportInterfaceForTool(
        mode: String,
        candidateSlot: Int? = null,
        allowUnsyncedAdoption: Boolean = false,
    ): SupportInterfacePlanOutcome {
        if (mode == "off" || mode == "standard") {
            val keepStandard = mode == "standard"
            val req = ProjectIntents.SupportInterfaceRequest.PlanClear(
                ProjectIntents.SupportInterfacePlanClearRequest(
                    plateId = ProjectIntents.OptionalId.Absent(ProjectIntents.Empty),
                    keepStandardSupports = keepStandard,
                ),
            )
            return when (val reply = workspace.supportInterface(req, profiles.loadedCatalog).get()) {
                is ProjectIntents.SupportInterfaceReply.Refused -> SupportInterfacePlanOutcome(
                    applied = false,
                    message = "Could not clear support interface (${decodeUtf16(reply.value.reasonCode)}).",
                    report = reply.value.report,
                )
                is ProjectIntents.SupportInterfaceReply.Planned -> {
                    val cmds = reply.value.commands
                    if (cmds.isNotEmpty()) {
                        workspace.executeCommandBatch(decodeUtf16(reply.value.undoLabel), cmds).get()
                        profiles.follow(workspace.view.filamentSlots)
                    } else {
                        val snap = workspace.projectSettingsOverrideSnapshot().get()
                        val next = ProcessSettings.withValue(
                            snap.overridesJson,
                            ProcessSettings.KEY_ENABLE_SUPPORT,
                            if (keepStandard) "1" else "0",
                        )
                        workspace.applyProjectSettingsOverrides(
                            snap.inheritedConfigJson,
                            next,
                            snap.sourceRevision,
                            snap.sourceHash,
                        ).get()
                    }
                    DiagnosticsLog.record(
                        Diagnostics.Level.INFO,
                        "support_interface.clear",
                        "Cleared easy-release support interface (keepStandardSupports=$keepStandard).",
                    )
                    refreshPrintSettings()
                    refreshSupportInterface()
                    SupportInterfacePlanOutcome(
                        applied = true,
                        message = if (keepStandard) "Switched to standard supports." else "Supports turned off.",
                        report = reply.value.report,
                    )
                }
                is ProjectIntents.SupportInterfaceReply.Evaluated -> SupportInterfacePlanOutcome(
                    applied = false,
                    message = "No support changes required.",
                    report = reply.value.report,
                )
            }
        }

        val sessionGen = printerSessionGeneration
        val slots = verifyPrinterSlotsCoalesced(2500L)
        if (printerSessionGeneration != sessionGen) {
            DiagnosticsLog.record(
                Diagnostics.Level.WARNING,
                "support_interface.drift_detected",
                "Printer connection changed during support interface verification (selectedHead=${candidateSlot ?: 0}).",
            )
            return SupportInterfacePlanOutcome(
                applied = false,
                message = "Printer connection changed while verifying loaded spools. Please try again.",
            )
        }
        val req = ProjectIntents.SupportInterfaceRequest.PlanApply(
            ProjectIntents.SupportInterfacePlanApplyRequest(
                plateId = ProjectIntents.OptionalId.Absent(ProjectIntents.Empty),
                externalSlots = slots,
                candidateSlot = if (candidateSlot != null) {
                    ProjectIntents.OptionalCounter.Value(candidateSlot.toLong())
                } else {
                    ProjectIntents.OptionalCounter.Absent(ProjectIntents.Empty)
                },
                polymerFamily = ProjectIntents.OptionalText.Absent(ProjectIntents.Empty),
                targetObjectId = ProjectIntents.OptionalId.Absent(ProjectIntents.Empty),
            ),
        )
        return when (val reply = workspace.supportInterface(req, profiles.loadedCatalog).get()) {
            is ProjectIntents.SupportInterfaceReply.Refused -> {
                val code = decodeUtf16(reply.value.reasonCode)
                if (code == "PresetUnmatched") {
                    DiagnosticsLog.record(
                        Diagnostics.Level.WARNING,
                        "support_interface.slot_adopt_failed",
                        "Failed to adopt printer spool (selectedHead=${candidateSlot ?: 0}, reason=$code).",
                    )
                }
                SupportInterfacePlanOutcome(
                    applied = false,
                    message = "Easy-release support interface refused ($code).",
                    report = reply.value.report,
                )
            }
            is ProjectIntents.SupportInterfaceReply.Planned -> {
                val head = (reply.value.confirmSlot as? ProjectIntents.OptionalCounter.Value)?.value?.toInt()
                    ?: candidateSlot
                val presetName = (reply.value.confirmPresetName as? ProjectIntents.OptionalText.Value)
                    ?.let { decodeUtf16(it.value) }
                if (reply.value.requiresPrinterConfirm && !allowUnsyncedAdoption) {
                    DiagnosticsLog.record(
                        Diagnostics.Level.INFO,
                        "support_interface.plan",
                        "Planned unsynced spool adoption awaiting confirmation (selectedHead=${head ?: 0}).",
                    )
                    return SupportInterfacePlanOutcome(
                        applied = false,
                        confirmationRequired = true,
                        confirmSlot = head,
                        confirmPresetName = presetName,
                        message = "Confirmation required to add Head ${head ?: 1} (${presetName ?: "support spool"}) from the printer to the project.",
                        report = reply.value.report,
                    )
                }
                if (reply.value.commands.isNotEmpty()) {
                    workspace.executeCommandBatch(decodeUtf16(reply.value.undoLabel), reply.value.commands).get()
                    profiles.follow(workspace.view.filamentSlots)
                }
                DiagnosticsLog.record(
                    Diagnostics.Level.INFO,
                    "support_interface.apply",
                    "Applied easy-release support interface (selectedHead=${head ?: 0}, commands=${reply.value.commands.size}).",
                )
                refreshPrintSettings()
                refreshSupportInterface()
                SupportInterfacePlanOutcome(
                    applied = true,
                    confirmSlot = head,
                    confirmPresetName = presetName,
                    message = "Easy-release support interface enabled.",
                    report = reply.value.report,
                )
            }
            is ProjectIntents.SupportInterfaceReply.Evaluated -> SupportInterfacePlanOutcome(
                applied = false,
                message = "No support changes planned.",
                report = reply.value.report,
            )
        }
    }

    fun applySupportInterfaceAsync(
        candidateSlot: Int? = null,
        polymerFamily: String? = null,
        targetObjectId: String? = null,
    ): CompletableFuture<Boolean> = started.thenApplyAsync { ws ->
        val sessionGen = printerSessionGeneration
        val slots = verifyPrinterSlotsCoalesced(2500L)
        if (printerSessionGeneration != sessionGen) {
            DiagnosticsLog.record(
                Diagnostics.Level.WARNING,
                "support_interface.drift_detected",
                "Printer connection changed during support interface verification (selectedHead=${candidateSlot ?: 0}).",
            )
            main.post { reportMessage("Printer connection changed while checking loaded spools. Please try again.") }
            return@thenApplyAsync false
        }
        val req = ProjectIntents.SupportInterfaceRequest.PlanApply(
            ProjectIntents.SupportInterfacePlanApplyRequest(
                plateId = ProjectIntents.OptionalId.Absent(ProjectIntents.Empty),
                externalSlots = slots,
                candidateSlot = if (candidateSlot != null) {
                    ProjectIntents.OptionalCounter.Value(candidateSlot.toLong())
                } else {
                    ProjectIntents.OptionalCounter.Absent(ProjectIntents.Empty)
                },
                polymerFamily = if (!polymerFamily.isNullOrBlank()) {
                    ProjectIntents.OptionalText.Value(utf16Units(polymerFamily))
                } else {
                    ProjectIntents.OptionalText.Absent(ProjectIntents.Empty)
                },
                targetObjectId = if (!targetObjectId.isNullOrBlank()) {
                    ProjectIntents.OptionalId.Value(utf16Units(targetObjectId))
                } else {
                    ProjectIntents.OptionalId.Absent(ProjectIntents.Empty)
                },
            ),
        )
        val reply = ws.supportInterface(req, profiles.loadedCatalog).get()
        when (reply) {
            is ProjectIntents.SupportInterfaceReply.Refused -> {
                val code = decodeUtf16(reply.value.reasonCode)
                main.post {
                    supportInterfaceReport = reply.value.report
                    supportInterfaceError = code
                    reportMessage("Could not enable easy-release support interface ($code).")
                }
                false
            }
            is ProjectIntents.SupportInterfaceReply.Planned -> {
                val head = (reply.value.confirmSlot as? ProjectIntents.OptionalCounter.Value)?.value?.toInt()
                    ?: candidateSlot
                DiagnosticsLog.record(
                    Diagnostics.Level.INFO,
                    "support_interface.apply",
                    "Applied easy-release support interface (selectedHead=${head ?: 0}, commands=${reply.value.commands.size}).",
                )
                if (reply.value.commands.isNotEmpty()) {
                    ws.executeCommandBatch(decodeUtf16(reply.value.undoLabel), reply.value.commands).get()
                    profiles.follow(ws.view.filamentSlots)
                }
                main.post { supportInterfaceError = null }
                refreshPrintSettings()
                refreshSupportInterface()
                refreshShortPrimeTower()
                true
            }
            is ProjectIntents.SupportInterfaceReply.Evaluated -> {
                main.post { supportInterfaceReport = reply.value.report }
                false
            }
        }
    }

    fun applySupportInterface(
        candidateSlot: Int? = null,
        polymerFamily: String? = null,
        targetObjectId: String? = null,
    ) = work {
        applySupportInterfaceAsync(candidateSlot, polymerFamily, targetObjectId).await()
    }

    fun clearSupportInterface(keepStandardSupports: Boolean) = work {
        val req = ProjectIntents.SupportInterfaceRequest.PlanClear(
            ProjectIntents.SupportInterfacePlanClearRequest(
                plateId = ProjectIntents.OptionalId.Absent(ProjectIntents.Empty),
                keepStandardSupports = keepStandardSupports,
            ),
        )
        when (val reply = workspace.supportInterface(req, profiles.loadedCatalog).await()) {
            is ProjectIntents.SupportInterfaceReply.Planned -> {
                if (reply.value.commands.isNotEmpty()) {
                    workspace.executeCommandBatch(decodeUtf16(reply.value.undoLabel), reply.value.commands).await()
                    profiles.follow(workspace.view.filamentSlots)
                } else {
                    val snapshot = workspace.projectSettingsOverrideSnapshot().await()
                    val nextOverrides = ProcessSettings.withValue(
                        snapshot.overridesJson,
                        ProcessSettings.KEY_ENABLE_SUPPORT,
                        if (keepStandardSupports) "1" else "0",
                    )
                    workspace.applyProjectSettingsOverrides(
                        inheritedConfigJson = snapshot.inheritedConfigJson,
                        overridesJson = nextOverrides,
                        sourceRevision = snapshot.sourceRevision,
                        sourceHash = snapshot.sourceHash,
                    ).await()
                }
                DiagnosticsLog.record(
                    Diagnostics.Level.INFO,
                    "support_interface.clear",
                    "Cleared easy-release support interface (keepStandardSupports=$keepStandardSupports).",
                )
                main.post { supportInterfaceError = null }
                refreshPrintSettings()
                refreshSupportInterface()
                refreshShortPrimeTower()
            }
            is ProjectIntents.SupportInterfaceReply.Refused -> {
                val code = decodeUtf16(reply.value.reasonCode)
                main.post {
                    supportInterfaceReport = reply.value.report
                    supportInterfaceError = code
                    reportMessage("Could not clear support interface ($code).")
                }
            }
            is ProjectIntents.SupportInterfaceReply.Evaluated -> {
                main.post { supportInterfaceReport = reply.value.report }
            }
        }
    }

    fun fixSupportInterfaceConflict(code: String) {
        when (code) {
            "RaftWeldConflict" -> setPrintSetting("raft_layers", "0")
            "WaveOverhangsConflict" -> setPrintSetting("wave_overhangs", "0")
            "MissingWipeTower" -> applySupportInterface()
            "UnsupportedHardwareConflict" -> clearSupportInterface(keepStandardSupports = true)
            else -> {
                val report = supportInterfaceReport
                if (hasActionableCandidate(report)) {
                    applySupportInterface()
                } else {
                    clearSupportInterface(keepStandardSupports = true)
                }
            }
        }
    }

    /** Re-resolves print settings against current project overrides and profile config. */
    fun refreshPrintSettings() = quietly {
        val snapshot = workspace.projectSettingsOverrideSnapshot().await()
        val resolved = ProcessSettings.resolve(snapshot)
        main.post { printSettings = resolved }
        refreshSupportInterface()
        refreshShortPrimeTower()
    }

    /** Sets one print setting as a canonical project settings override. */
    fun setPrintSetting(key: String, value: Any) = work {
        val snapshot = workspace.projectSettingsOverrideSnapshot().await()
        val nextOverrides = ProcessSettings.withValue(snapshot.overridesJson, key, value)
        workspace.applyProjectSettingsOverrides(
            inheritedConfigJson = snapshot.inheritedConfigJson,
            overridesJson = nextOverrides,
            sourceRevision = snapshot.sourceRevision,
            sourceHash = snapshot.sourceHash,
        ).await()
        refreshPrintSettings()
        refreshWaveSettings()
    }

    /** Clears one print setting override, returning to inherited profile default. */
    fun clearPrintSetting(key: String) = work {
        val snapshot = workspace.projectSettingsOverrideSnapshot().await()
        val nextOverrides = ProcessSettings.withoutValue(snapshot.overridesJson, key)
        workspace.applyProjectSettingsOverrides(
            inheritedConfigJson = snapshot.inheritedConfigJson,
            overridesJson = nextOverrides,
            sourceRevision = snapshot.sourceRevision,
            sourceHash = snapshot.sourceHash,
        ).await()
        refreshPrintSettings()
        refreshWaveSettings()
    }

    /** Resets all process setting overrides for the project. */
    fun resetPrintSettings() = work {
        val snapshot = workspace.projectSettingsOverrideSnapshot().await()
        val nextOverrides = ProcessSettings.withoutOverrides(snapshot.overridesJson)
        workspace.applyProjectSettingsOverrides(
            inheritedConfigJson = snapshot.inheritedConfigJson,
            overridesJson = nextOverrides,
            sourceRevision = snapshot.sourceRevision,
            sourceHash = snapshot.sourceHash,
        ).await()
        refreshPrintSettings()
        refreshWaveSettings()
    }

    /** Renames an object or part (the Objects panel's Rename). */
    fun rename(entity: ProjectIntents.ObjectTreeEntity, name: String) = work {
        val id = when (entity) {
            is ProjectIntents.ObjectTreeEntity.Object -> entity.value
            is ProjectIntents.ObjectTreeEntity.Volume -> entity.value
            else -> return@work
        }.let { units -> String(CharArray(units.size) { units[it].toChar() }) }
        if (entity is ProjectIntents.ObjectTreeEntity.Object) workspace.renameObject(id, name).await() else workspace.renameVolume(id, name).await()
    }

    // The plate bar: each plate named by its ID, as the browser's plate manager targets them.
    fun activatePlate(plateId: String) = work { workspace.activatePlate(plateId).await() }
    fun renamePlate(plateId: String, name: String) = work { workspace.renamePlate(plateId, name).await() }
    fun movePlate(plateId: String, by: Int) = work { workspace.movePlate(plateId, by).await() }
    fun duplicatePlate(plateId: String) = work { workspace.duplicatePlate(plateId).await() }
    fun deletePlate(plateId: String) = work { workspace.deletePlate(plateId).await() }
    fun setPlatePrintable(plateId: String, printable: Boolean) = work { workspace.setPlatePrintable(plateId, printable).await() }

    /** Imports [uri] into `Auxiliaries/` (or under [targetPrefix]) as one undoable staged edit (<= 64 MiB). */
    fun importAuxiliary(uri: Uri, targetPrefix: String = "Auxiliaries/") = work {
        val filename = displayName(uri)
        val maxBytes = 64 * 1024 * 1024
        val bytes = readAtMost(uri, maxBytes)
            ?: throw IllegalStateException("${words(R.string.project_aux_import_too_large)} ($filename)")
        val root = "Auxiliaries/"
        val clean = targetPrefix.trim().trimEnd('/')
        val normalizedPrefix = when {
            clean.isEmpty() -> root
            "$clean/".startsWith(root) -> "$clean/"
            else -> "$root$clean/"
        }
        val targetPath = "$normalizedPrefix$filename"
        workspace.importAuxiliary(targetPath, bytes, mediaType = resolver.getType(uri), label = "Import $filename").await()
        refreshAuxiliaries()
    }

    /** Writes the auxiliary file at [path] to the destination [uri]. */
    fun exportAuxiliary(path: String, uri: Uri) = work {
        val output = object : ProjectDocumentOutput {
            override fun openOutput() = resolver.openOutputStream(uri)
                ?: throw java.io.IOException("That destination could not be opened")
        }
        workspace.exportAuxiliary(path, output).await()
    }

    /** Creates an empty folder inside `Auxiliaries/` as one undoable edit. */
    fun createAuxiliaryFolder(path: String) = work {
        workspace.createAuxiliaryFolder(path).await()
        refreshAuxiliaries()
    }

    /** Renames or moves an auxiliary file or folder tree inside `Auxiliaries/`. */
    fun renameAuxiliary(path: String, newPath: String) = work {
        workspace.renameAuxiliary(path, newPath).await()
        refreshAuxiliaries()
    }

    /** Deletes an auxiliary file or folder tree from `Auxiliaries/`. */
    fun deleteAuxiliary(path: String) = work {
        workspace.deleteAuxiliary(path).await()
        refreshAuxiliaries()
    }

    /**
     * Performs a creation action — Cut, Copy, Paste, Fill Bed with Instances,
     * a primitive or a helper volume — through the workspace's staged edits;
     * false for any other action.
     */
    private fun create(id: String): Boolean {
        val shape = PrimitiveShape.forAction(id)
        val role = HelperVolumeRole.forAction(id)
        when {
            shape != null -> work { workspace.addPrimitive(shape).await() }
            role != null -> work { workspace.addHelperVolume(role).await() }
            id == "edit_cut" -> work { workspace.cutSelected().await() }
            id == "edit_copy" -> work { workspace.copySelected().await() }
            id == "edit_paste" -> work { workspace.paste().await() }
            id == "fill_bed_with_instances" -> work { workspace.fillBed().await() }
            id == "add_calibration_cube" -> work { workspace.addPrimitive(PrimitiveShape.CUBE).await() }
            id == "add_calibration_tower" -> work { workspace.addPrimitive(PrimitiveShape.CYLINDER).await() }
            id == "add_wave_calibration_coupon" -> addWaveCalibrationCoupon()
            id == "add_handy_model" -> documentRequest = "file_import_model"
            else -> return false
        }
        return true
    }

    /** Adds a parametric Wave Overhangs calibration coupon (`SCREENING` default or `CANTILEVER`) to the active plate. */
    fun addWaveCalibrationCoupon(
        preset: dev.orcaxr.nativeapp.prepare.generated.WaveCouponPreset = dev.orcaxr.nativeapp.prepare.generated.WaveCouponPreset.SCREENING,
    ) = work {
        val recipe = dev.orcaxr.nativeapp.prepare.generated.WaveCoupons.recipeJson(preset)
        dev.orcaxr.nativeapp.mcp.tools.ModelingTools.commitRecipeToProject(this, recipe)
    }

    /**
     * Set as Negative Part (`set_negative_part`): the selected part becomes a
     * negative volume, or one is added to the selected object; refused with
     * the browser's status ("Set as Negative Part failed: …").
     */
    private fun setNegativePart() = work {
        try {
            workspace.setNegativePart().await()
        } catch (failure: Throwable) {
            throw IllegalStateException("${words(R.string.project_set_negative_part_failed)}: ${cause(failure).message.orEmpty()}")
        }
    }

    /** Ctrl/Meta+C, +X and +V (Copy, Cut, Paste) from the keyboard, when the core enables them; answers whether one applied. */
    fun clipboardShortcut(id: String): Boolean = (!busy && ProjectEditing.enabled(view, id)).also { if (it) perform(id) }

    /** Delete from the keyboard (`edit_delete_selected`'s shortcut); answers whether it applied. */
    fun deleteShortcut(): Boolean = (!busy && ProjectEditing.enabled(view, "edit_delete_selected")).also { if (it) perform("edit_delete_selected") }

    /** Escape (`edit_deselect_all`'s shortcut) with something selected; answers whether it applied. */
    fun escapeShortcut(): Boolean = (view.selection.total > 0).also { if (it) perform("edit_deselect_all") }

    /** Undo from the keyboard; answers whether there was a step to undo. */
    fun undoShortcut(): Boolean = (view.undo != null && !busy).also { if (it) undo() }

    /** Redo from the keyboard; answers whether there was a step to redo. */
    fun redoShortcut(): Boolean = (view.redo != null && !busy).also { if (it) redo() }

    /**
     * Listens to the renderer's view of the project on the main thread: first
     * everything known (once the session started), then each change.
     */
    fun listenScene(listener: (SceneSync.Update) -> Unit): AutoCloseable {
        sceneListeners += listener
        sceneSync?.snapshot { everything -> main.post { if (listener in sceneListeners) listener(everything) } }
        return AutoCloseable { sceneListeners -= listener }
    }

    /** Everything the scene shows now — every mesh, draw and painted volume — handed to [to] on the main thread. */
    fun sceneSnapshot(to: (SceneSync.Update) -> Unit) {
        sceneSync?.snapshot { everything -> main.post { to(everything) } }
    }

    override fun onCleared() {
        paint.close()
        inspector.close()
        sceneSync?.close()
        worker.execute {
            drawn.close()
            owners.releaseAll(owner)
            subscription?.close()
            pendingImport?.candidate?.close()
            if (::workspace.isInitialized) workspace.close()
            profiles.close()
            engine.close()
        }
        worker.shutdown()
        searches.shutdownNow()
    }
}

/** Characters a file name on a receiving device may not hold. */
private val UNSAFE_NAME = Regex("[\\\\/:*?\"<>|\\u0000-\\u001f]")

/** In-memory document adapter for holding/restoring project state during calibration. */
private class MemoryProjectDocument(var bytes: ByteArray = ByteArray(0)) : dev.orcaxr.core.ProjectDocumentInput, dev.orcaxr.core.ProjectDocumentOutput {
    override val reportedLength: Long? get() = bytes.size.toLong()
    override fun openInput(): java.io.InputStream = java.io.ByteArrayInputStream(bytes)
    override fun openOutput(): java.io.OutputStream = object : java.io.ByteArrayOutputStream() {
        override fun close() {
            super.close()
            bytes = toByteArray()
        }
    }
}

