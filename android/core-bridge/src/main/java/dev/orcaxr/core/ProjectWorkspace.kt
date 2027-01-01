package dev.orcaxr.core

import java.io.File
import java.time.ZoneId
import java.util.UUID
import java.util.concurrent.CompletableFuture

/**
 * Which state of the project something was made from — the browser's slice
 * guard (`sourceRevision`, `sourceHash`, `sourceAssetHash`): equal only while
 * nothing in the project changed. The revision only grows, so even an undo
 * back to the same content is a different state.
 */
data class ProjectRevision(val revision: Long, val semanticHash: String, val assetFingerprint: String)

/**
 * One plate as the project names it: [name] is its own, or "Plate n" as the
 * browser lists one without a name; [active] for the plate slicing works on
 * (the browser's `activePlateId`).
 */
data class ProjectPlateState(
    val id: String,
    val name: String,
    val printable: Boolean,
    val objects: Int,
    val active: Boolean = false,
)

/**
 * The session's selection (the browser's `SelectionStore` snapshot): its refs
 * in order — at most [ProjectWorkspace.MAX_VIEW_SELECTION] of them, of
 * [total] — and the primary one, which edits of "the selected model" act on.
 */
data class ProjectSelectionView(
    val refs: List<ProjectIntents.SelectionEntity> = emptyList(),
    val primary: ProjectIntents.SelectionEntity? = null,
    val total: Long = 0,
) {
    /** The selected instances, as the renderer highlights them (the browser's `selectedInstanceIds`). */
    val instances: Set<String>
        get() = refs.mapNotNullTo(LinkedHashSet()) { (it as? ProjectIntents.SelectionEntity.Instance)?.value?.let(::unitsText) }

    /** The selected objects, as checked or clicked in the Objects tree. */
    val objects: Set<String>
        get() = refs.mapNotNullTo(LinkedHashSet()) { (it as? ProjectIntents.SelectionEntity.Object)?.value?.let(::unitsText) }

    /** Whether at least one deletable model (object or instance) is selected: the browser's `hasModelSelection`. */
    val hasModel: Boolean
        get() = refs.any { it is ProjectIntents.SelectionEntity.Object || it is ProjectIntents.SelectionEntity.Instance }

    /** Whether the primary selection is an instance: the browser's `hasInstanceSelection`. */
    val hasInstance: Boolean get() = primary is ProjectIntents.SelectionEntity.Instance

    private companion object {
        fun unitsText(units: List<Int>) = String(CharArray(units.size) { units[it].toChar() })
    }
}

/**
 * One action as the core's capability catalogue offers it now
 * (`ProjectSession.capabilities`): its catalogue [label] and whether the
 * workspace enables it, with the catalogue's [reason] when it does not.
 */
data class ProjectActionState(val id: String, val label: String, val enabled: Boolean, val reason: String? = null)

/** How a tree row's activation changes the selection (the browser's Objects panel): a plain click, Ctrl/Meta, Shift. */
typealias ProjectRowSelection = ProjectIntents.ObjectTreeSelectionMode

/** One plate's slice preflight and the state of the project it describes. At most
 * [ProjectWorkspace.MAX_PREFLIGHT_ISSUES] issues are read; the summary counts them all. */
class ProjectPlatePreflight(
    val revision: ProjectRevision,
    val summary: ProjectIntents.PreflightSummary,
    val issues: List<ProjectIntents.PreflightIssue>,
)

/** What the Project area shows: a projection of the session, never a second copy of the project. */
data class ProjectView(
    val ready: Boolean = false,
    val name: String = "",
    val plates: Int = 0,
    val dirty: Boolean = false,
    /** The next undo's and redo's labels, when there is one. */
    val undo: String? = null,
    val redo: String? = null,
    /** The object tree's first page, as the browser's tree labels it. */
    val rows: List<ProjectIntents.ObjectTreeRow> = emptyList(),
    val totalRows: Long = 0,
    /** The document the project was opened from or last saved to, by its display name. */
    val document: String? = null,
    /** The state the session last acknowledged, once it has answered. */
    val revision: ProjectRevision? = null,
    /** The bed the workspace places on, from the project's own configuration and its active plate's tower. */
    val bed: WorkspaceBed = WorkspaceBed.DEFAULT,
    /** The active plate, once the session has one. */
    val activePlate: ProjectPlateState? = null,
    /** Every plate, in the project's plate order (the browser's plate bar). */
    val plateList: List<ProjectPlateState> = emptyList(),
    /** The session's selection; tree [rows] report theirs as `selected`. */
    val selection: ProjectSelectionView = ProjectSelectionView(),
    /** The selection's names, in its order, for what the 3D view says ([ProjectSceneSummary]). */
    val selectionNames: List<String> = emptyList(),
    /** The actions the Project area offers, by catalogue ID, as the core enables them for the selection. */
    val actions: Map<String, ProjectActionState> = emptyMap(),
    /** The catalogue's context menus of an object and of a plate, in catalogue order. */
    val objectMenu: List<ProjectActionState> = emptyList(),
    val plateMenu: List<ProjectActionState> = emptyList(),
    /** The transform inspector of the selection's primary instance; none without one. */
    val inspector: ProjectInspector? = null,
    /** What the selection can be assigned and every filament the project offers (the browser's assignment snapshot). */
    val filaments: FilamentAssignment = FilamentAssignment(),
    /** The filament slots the project's own physical filaments describe: each one's preset, nozzle, colour and type. */
    val filamentSlots: SlicingSlots = SlicingSlots(emptyList(), emptyList(), emptyList()),
    /** The virtual filament library the project shows (the browser's library), or why it shows none. */
    val virtualFilaments: VirtualFilamentLibraryResult = VirtualFilamentLibraryResult.Shown(VirtualFilamentLibrary.EMPTY),
) {
    /** Whether any build plate in the project holds models. */
    val hasObjects: Boolean get() = plateList.sumOf { it.objects } > 0
    val objectCount: Int get() = plateList.sumOf { it.objects }
}

/** An operation the session refused or could not confirm, in an operator's words. */
class ProjectFailure(message: String) : Exception(message)

/**
 * The Project area's session, as the browser's workspace runs its project:
 * one [ProjectActor] owning the native session, started with the browser's
 * empty project, and every operation through it — "New project" (keeping the
 * printer, base profile and physical tools), Open and Save through document
 * providers, model import (prepared, previewed, then committed as one undoable
 * entry with every required acknowledgement), undo and redo. The [view] is
 * rebuilt from the session's own effects and history; nothing here holds a
 * second copy of the project. Listeners hear every change.
 */
class ProjectWorkspace(
    private val clock: () -> Long = System::currentTimeMillis,
    private val words: () -> DoubleArray = { NewProjects.words() },
    private val resolver: LocalTimestampResolver = ProjectTimeZone(ZoneId.systemDefault()),
    /** Where unsaved work is kept for a session the system ends; none keeps nothing. */
    private val recovery: ProjectRecovery? = null,
    /** Runs a task after a delay in milliseconds; closing the handle cancels it. */
    private val schedule: (Long, () -> Unit) -> AutoCloseable = ::delayed,
    /** Where new entity IDs come from: the browser's UUID rule over secure words. */
    internal val ids: ProjectIds = ProjectIds(),
) : AutoCloseable {
    companion object {
        /** The browser's archive budgets: its safe-ZIP defaults and multi-million facets. */
        val ARCHIVE = ProjectArchiveOptions(1L shl 30, 4096, 512L shl 20, 2L shl 30, 16_000_000, 16_000_000,
            2_000_000, 64L shl 20, 256_000_000, 4096, 512L shl 20, 2L shl 30, 1_000_000)
        val EXPORT = ProjectExportLimits(512L shl 20, 4096, 2L shl 30)
        /** The tree's largest page (the browser renders it in windows of this size). */
        /** Vertices per mesh-packet chunk: small enough for 16-bit indices. */
        const val MESH_CHUNK_VERTICES = 65_535L
        /** Where a drawn part lands in its object: the object's origin (the controller's `identityTransform`). */
        internal val IDENTITY = ProjectIntents.Transform(listOf(0.0, 0.0, 0.0), listOf(0.0, 0.0, 0.0, 1.0), listOf(1.0, 1.0, 1.0))
        /** The bounds a project document the workspace makes (the starting, new or reset
         * project) is read under: 1 M nodes, 8 M text units, 4096 assets of at most 512 MiB
         * and 2 GiB in all, and 100 history entries in 64 MiB. */
        fun hostOptions(documentBytes: Long) =
            ProjectHostOptions(documentBytes, 1_000_000, 8_000_000, 1024, 128, 4096, 512L shl 20, 2L shl 30, 100, 64L shl 20)

        /** The browser workspace's staged-edit pool (`INSTANCE_STAGING_LIMITS`): four staged
         * resources, 4096 commands, a whole project's 256 Mi units and its archive's 2 GiB of assets. */
        val STAGING = ProjectStagingPoolOptions(4, 4096, 256L shl 20, 2048L shl 20)
        /** The browser's clipboard bounds (`CLIPBOARD_ASSET_LIMITS`): 4096 assets in 512 MiB. */
        val CLIPBOARD = ProjectStagingClipboardOptions(4096, 512L shl 20)
        /** A project's own printer and filaments, as an opened project carries them. */
        val AUTHORED: ProjectIntents.PreflightTarget = ProjectIntents.PreflightTarget.Authored(ProjectIntents.Empty)
        /** A preflight's bounds: the archive's assets and facets, and the engine's 64 filaments. */
        val PREFLIGHT = ProjectIntents.PreflightBudget(512L shl 20, 48_000_000, 48_000_000, 4096, 48_000_000, 64)
        /** The most preflight issues read for display. */
        const val MAX_PREFLIGHT_ISSUES = 256L
        private const val TREE_PAGE = 64L
        private const val MAX_NAME_UNITS = 256L
        /** The most selection refs the view keeps (and the tree is paged with). */
        const val MAX_VIEW_SELECTION = 4096L
        /** The browser's plate limit (`MAX_PROJECT_PLATES`) and name bounds (`MAX_UI_NAME_LENGTH`, plate names). */
        const val MAX_PROJECT_PLATES = 36
        const val MAX_NAME_LENGTH = 160
        const val MAX_PLATE_NAME_LENGTH = 120
        /** The catalogue actions the Project area offers from its menu (`dom-menu`) and its plate bar (`dom-inspector`). */
        val MENU_ACTIONS = listOf(
            "edit_select_all", "edit_deselect_all", "edit_duplicate", "add_instance", "edit_delete_selected", "edit_delete_all",
            "toggle_printable", "instance_to_object", "add_plate", "duplicate_plate", "delete_plate", "model_remap_colors",
        )
        val INSPECTOR_ACTIONS = listOf(
            "activate_plate",
            "rename_plate",
            "reorder_plates",
            "set_plate_printable",
            "objects_rename",
            "model_remap_colors",
            "support_interface_apply",
            "support_interface_clear",
            "short_prime_tower_apply",
            "short_prime_tower_disable",
        )
        /**
         * The placement actions, read where the browser offers each: its menu
         * (mirror, the resets, centre, scale to fit, arrange), its toolbar
         * (lay flat, drop to bed) and, for the inspector's fields, the
         * transform tools its Tool Settings panel invokes on `dom-inspector`.
         */
        val PLACEMENT_MENU_ACTIONS = listOf(
            "mirror_x", "mirror_y", "mirror_z", "reset_rotation", "reset_scale", "center_on_plate", "scale_to_fit_volume", "arrange_all",
        )
        val PLACEMENT_TOOLBAR_ACTIONS = listOf("tool_lay_on_face", "drop_to_bed")
        val TRANSFORM_ACTIONS = listOf("tool_move", "tool_rotate", "tool_scale")
        /** The slicing actions ([sliceActions]): Slice and Cancel Slice on the browser's toolbar, Slice All Plates in its menu. */
        val SLICE_TOOLBAR_ACTIONS = listOf("slice_active_plate", "slice_cancel")
        val SLICE_MENU_ACTIONS = listOf("slice_all_plates")
        /** The output actions ([sliceActions]): Download on the browser's toolbar, the File menu's exports and Download All Plates in its menu. */
        val OUTPUT_TOOLBAR_ACTIONS = listOf("save_gcode_to_downloads")
        val OUTPUT_MENU_ACTIONS = listOf(
            "file_export_gcode", "file_export_all_plates", "file_export_stl", "file_export_all_stls", "file_export_3mf",
            "file_export_config", "file_export_obj", "file_export_logs", "save_all_plate_gcode",
        )
        /** The catalogue actions the Project area's Edit and Add menus offer for creation (`dom-menu`):
         * the clipboard, the bed fill, the primitives, the helper volumes and Set as Negative Part. */
        val CREATE_ACTIONS = listOf(
            "edit_cut", "edit_copy", "edit_paste", "fill_bed_with_instances",
            "add_primitive_cube", "add_primitive_cylinder", "add_primitive_sphere", "add_primitive_cone", "add_primitive_disc", "add_primitive_torus",
            "add_modifier", "add_support_enforcer", "add_support_blocker", "set_negative_part", "add_magnet",
        )
        /** The browser's words for Set as Negative Part with nothing selected (`CanonicalWorkspaceController.setNegativePart`). */
        const val NEGATIVE_PART_UNSELECTED = "Set as Negative Part requires a selected object, instance, or volume"
        /**
         * The painting actions, read where the browser offers each: the paint
         * tools on its toolbar (`dom-toolbar`, as the paint panel's Start
         * painting invokes them) and the panel's Erase all and its `1`–`9`
         * palette rows (`dom-inspector`).
         */
        val PAINT_TOOLBAR_ACTIONS = PaintChannel.entries.map { it.toolAction }
        val PAINT_INSPECTOR_ACTIONS = listOf("paint_erase_all") + (1..9).map { "paint_select_filament_$it" }
        /**
         * The model tools the Project area offers where the browser does: its
         * menu's split, simplify and wipe-tower placement (`dom-menu`; split
         * and simplify are also an object's context actions), its toolbar's
         * Measure, Assembly, Brim Ears, Emboss Text and SVG Part
         * (`dom-toolbar`) and the Simplify, Measure (with its alignments and
         * the exploded view) and Brim ears panels' controls (`dom-inspector`).
         */
        val MODEL_TOOL_MENU_ACTIONS = listOf(
            "split_to_objects", "split_to_parts", "simplify_model", "variable_layer_height", "auto_place_wipe",
            "repair_model", "mesh_boolean_union", "mesh_boolean_subtract", "mesh_boolean_intersection",
        )
        val MODEL_TOOL_TOOLBAR_ACTIONS = listOf("tool_measure", "tool_assembly", "tool_brim_ears", "add_emboss", "tool_svg", "variable_layer_height", "model_remap_colors")
        val MODEL_TOOL_INSPECTOR_ACTIONS = listOf(
            "simplify_preview", "simplify_apply", "simplify_cancel", "measure_clear", "assembly_align", "assembly_explode",
            "brim_ears_configure", "brim_ears_remove", "brim_ears_auto", "brim_ears_clear",
        )
        /** The browser's words for a Split to Objects whose confirmation no longer describes the project (`StaleCanonicalSplitToObjectsError`). */
        const val STALE_SPLIT = "Split to Objects confirmation is stale; reselect the model and review the affected instances again"
        /** The quadric error a one-shot Simplify allows (`SIMPLIFY_DEFAULT_MAX_ERROR`). */
        const val SIMPLIFY_DEFAULT_MAX_ERROR = 1.0
        /** Measure captures kept, by mesh asset; an asset ID names immutable bytes, so none goes stale. */
        private const val MEASURE_CAPTURES = 8
        /** The capability host facts of the Android shell: the flat (non-XR) workspace, preparing, without a printer job; [clipboard] while a copy is held, [previewing] while a simplify preview is shown. */
        private fun host(clipboard: Boolean, previewing: Boolean) = ProjectIntents.CapabilityHostState(
            ProjectIntents.OptionalStartupSnapshot.Absent(ProjectIntents.Empty), ProjectIntents.WorkspaceMode.Prepare,
            simplifyPreviewing = previewing, calibrationSessionOpen = false, projectionHealthy = true, hasClipboard = clipboard,
            isSlicing = false, gcodeReady = false, preflightBlocked = false, printerJobState = ProjectIntents.PrinterJobUiState.Disconnected,
            hasCavityLed = false, hasPauseAtLayer = false, liveTwinActive = false, demoMode = false,
        )
        private const val MAX_PLATES = 4096L
        /** The browser's capture timing: 5 s after the latest edit, at most 30 s after the first unsaved one. */
        const val CAPTURE_DELAY_MS = 5_000L
        const val CAPTURE_LIMIT_MS = 30_000L
        private val timers = java.util.concurrent.Executors.newSingleThreadScheduledExecutor { runnable ->
            Thread(runnable, "project-recovery").also { it.isDaemon = true }
        }

        private fun delayed(delayMs: Long, task: () -> Unit): AutoCloseable {
            val pending = timers.schedule(task, delayMs, java.util.concurrent.TimeUnit.MILLISECONDS)
            return AutoCloseable { pending.cancel(false) }
        }
    }

    /** This editing session, which its recovery copy is kept under. */
    val session: String = java.util.UUID.randomUUID().toString()
    private var observed: String? = null
    private var firstEditAt: Long? = null
    private var timer: AutoCloseable? = null

    private val lock = Any()
    private val colorUsageExecutor = java.util.concurrent.Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "project-color-usage").also { it.isDaemon = true }
    }
    private val colorUsageGeneration = java.util.concurrent.atomic.AtomicLong(0L)
    private val listeners = LinkedHashSet<() -> Unit>()
    @Volatile var view = ProjectView()
        private set

    private fun units(text: String) = text.map { it.code }
    private fun text(units: List<Int>) = String(CharArray(units.size) { units[it].toChar() })

    private fun update(change: (ProjectView) -> ProjectView) {
        synchronized(lock) { view = change(view) }
        for (listener in synchronized(lock) { listeners.toList() }) listener()
    }

    fun subscribe(listener: () -> Unit): AutoCloseable {
        synchronized(lock) { listeners += listener }
        return AutoCloseable { synchronized(lock) { listeners -= listener } }
    }

    /** [bytes] into [upload] in the host's chunks: a project carrying a catalog configuration outgrows one. */
    private fun append(upload: ProjectUpload, bytes: ByteArray) {
        for (start in bytes.indices step ProjectHost.MAX_CHUNK_BYTES)
            upload.appendDocument(start.toLong(), bytes.copyOfRange(start, minOf(start + ProjectHost.MAX_CHUNK_BYTES, bytes.size)))
    }

    /** A canonical document as an upload's prepared document. */
    private fun document(scope: ProjectPreparation, bytes: ByteArray): ProjectDocument {
        val options = hostOptions(bytes.size.toLong())
        val upload = scope.own(ProjectUpload(bytes.size.toLong(), options, resolver, ProjectIntegerProfile.CHROMIUM))
        append(upload, bytes)
        upload.sealDocument()
        return upload.prepare()
    }

    /** Guards what the view is read from: the snapshot shown, the selection, the tree's expansion and range anchor. */
    private val showing = Any()
    /** The project snapshot the view shows (owned; replaced by each project effect). */
    private var shown: ProjectSnapshot? = null
    private var shownProject: String? = null
    /** The virtual filament library of the snapshot shown: read once per snapshot, not per selection. */
    private var shownLibrary: Pair<ProjectSnapshot, VirtualFilamentLibraryResult>? = null
    private var chosen = ProjectSelectionView()
    /** Rows the operator (or a reveal) opened, besides plates; plates the operator closed. */
    private val opened = LinkedHashSet<String>()
    private val closedPlates = HashSet<String>()
    /** The row a Shift activation extends from (the browser's Objects panel anchor). */
    private var anchor: String? = null
    @Volatile private var started = false
    private var disposed = false
    private val actionsQueued = java.util.concurrent.atomic.AtomicBoolean(false)

    /** Adopts a newer snapshot and/or selection and reads the view from them. */
    private fun adopt(snapshot: ProjectSnapshot?, selection: ProjectSelectionView?) {
        val next = synchronized(showing) {
            if (disposed) {
                // A late effect after close: nothing shows it any more.
                snapshot?.close()
                return
            }
            if (snapshot != null) {
                shown?.close()
                shown = snapshot
            }
            if (selection != null) chosen = selection
            readView()
        } ?: return
        update(next)
    }

    /** Reads the view again from what it shows (an expansion changed, say). */
    private fun reread() {
        val next = synchronized(showing) { readView() } ?: return
        update(next)
    }

    /** The expansion the tree is paged with: plates open unless closed, objects and groups only once opened. Holds [showing]. */
    private fun expansion(snapshot: ProjectSnapshot): ProjectIntents.ObjectTreeExpansion {
        val plates = treePage(snapshot, ProjectIntents.ObjectTreeExpansion.Keys(emptyList()), emptyList(), null)?.rows.orEmpty()
            .filter { it.kind == ProjectIntents.ObjectTreeRowKind.Plate }.map { text(it.key) }
        return ProjectIntents.ObjectTreeExpansion.Keys((plates.filter { it !in closedPlates } + opened).distinct().map(::units))
    }

    private fun treeRequest(
        expansion: ProjectIntents.ObjectTreeExpansion,
        selection: List<ProjectIntents.SelectionEntity>,
        primary: ProjectIntents.SelectionEntity?,
        operation: ProjectIntents.ObjectTreeOperation,
    ) = ProjectIntents.ObjectTreeRequest(
        expansion, emptyList(), selection,
        primary?.let { ProjectIntents.OptionalSelectionEntity.Value(it) } ?: ProjectIntents.OptionalSelectionEntity.Absent(ProjectIntents.Empty),
        ProjectIntents.OptionalText.Absent(ProjectIntents.Empty), operation,
    )

    private fun treePage(
        snapshot: ProjectSnapshot,
        expansion: ProjectIntents.ObjectTreeExpansion,
        selection: List<ProjectIntents.SelectionEntity>,
        primary: ProjectIntents.SelectionEntity?,
    ) = (snapshot.objectTree(
        treeRequest(expansion, selection, primary, ProjectIntents.ObjectTreeOperation.Page(ProjectIntents.ObjectTreePageRequest(0, TREE_PAGE))),
    ) as? ProjectIntents.ObjectTreeReply.Page)?.value

    /** The project's name, plates and object tree (with the selection) from the snapshot shown. Holds [showing]. */
    private fun readView(): ((ProjectView) -> ProjectView)? {
        val snapshot = shown ?: return null
        val project = String(CharArray(snapshot.idLength().toInt()).also { units ->
            var start = 0
            while (start < units.size) {
                val chunk = snapshot.id(start.toLong(), minOf(ProjectHost.MAX_TEXT_CHUNK_UNITS, units.size - start).toLong())
                check(chunk.isNotEmpty()) { "invalid_projection" }
                chunk.copyInto(units, start)
                start += chunk.size
            }
        })
        if (project != shownProject) {
            // Another project: its rows have nothing to do with the last one's.
            shownProject = project
            opened.clear()
            closedPlates.clear()
            anchor = null
        }
        val (name, count, plates) = snapshot.query().use { root ->
            val length = minOf(root.textLength(QueryText.NAME) ?: 0, MAX_NAME_UNITS)
            Triple(
                String(root.text(QueryText.NAME, 0, length)),
                (root.metadata().values[QueryNumber.PLATE_COUNT] ?: 0.0).toInt(),
                ProjectFacts.plates(root).mapIndexed { index, plate ->
                    ProjectPlateState(plate.id, plate.name.ifEmpty { "Plate ${index + 1}" }, plate.printable, plate.objects, plate.active)
                },
            )
        }
        val selection = chosen
        val page = treePage(snapshot, expansion(snapshot), selection.refs, selection.primary)
        val active = plates.firstOrNull { it.active }
        // The bed the project's own configuration states, with the active plate's wipe-tower keep-out.
        val bed = snapshot.workspaceBed(active?.id)
        val inspector = snapshot.query().use { root -> ProjectInspection.inspector(root, selection) }
        val (filaments, filamentSlots) = filamentsOf(snapshot, selection)
        val names = if (selection.refs.isEmpty()) emptyList() else snapshot.query().use { root -> ProjectSceneSummary.names(root, selection.refs) }
        val library = shownLibrary?.takeIf { it.first === snapshot }?.second
            ?: snapshot.virtualFilamentLibrary().also { shownLibrary = snapshot to it }
        return { view: ProjectView ->
            view.copy(
                name = name, plates = count, rows = page?.rows.orEmpty(), totalRows = page?.totalRows ?: 0,
                activePlate = active, plateList = plates, selection = selection, selectionNames = names, bed = bed, inspector = inspector,
                filaments = filaments, filamentSlots = filamentSlots, virtualFilaments = library,
            )
        }
    }

    /** A selection's refs and primary, at most [limit] refs of it. */
    private fun selectionView(selection: ProjectSelection, limit: Long = MAX_VIEW_SELECTION): ProjectSelectionView {
        fun entity(position: Long): ProjectIntents.SelectionEntity {
            val length = selection.idLength(position)
            val units = ArrayList<Int>(length.toInt())
            var start = 0L
            while (start < length) {
                val chunk = selection.id(position, start, minOf(ProjectHost.MAX_TEXT_CHUNK_UNITS.toLong(), length - start))
                check(chunk.isNotEmpty()) { "invalid_selection" }
                chunk.forEach { units += it.code }
                start += chunk.size
            }
            return when (selection.kind(position)) {
                ProjectHost.SELECT_PROJECT -> ProjectIntents.SelectionEntity.Project(ProjectIntents.Empty)
                ProjectHost.SELECT_PLATE -> ProjectIntents.SelectionEntity.Plate(units)
                ProjectHost.SELECT_OBJECT -> ProjectIntents.SelectionEntity.Object(units)
                ProjectHost.SELECT_VOLUME -> ProjectIntents.SelectionEntity.Volume(units)
                ProjectHost.SELECT_INSTANCE -> ProjectIntents.SelectionEntity.Instance(units)
                ProjectHost.SELECT_LAYER_RANGE -> ProjectIntents.SelectionEntity.LayerRange(units)
                ProjectHost.SELECT_FILAMENT -> ProjectIntents.SelectionEntity.Filament(units)
                else -> error("invalid_selection")
            }
        }
        val total = selection.count()
        val refs = List(minOf(total, limit).toInt()) { entity(it.toLong()) }
        val primary = selection.primaryIndex().takeIf { it in 0 until total }?.let { if (it < refs.size) refs[it.toInt()] else entity(it) }
        return ProjectSelectionView(refs, primary, total)
    }

    /** The newest project and selection the effects carry, then the actions they enable. */
    private fun effects(effects: ProjectEffects) {
        var project = -1L
        var selection = -1L
        for (position in 0 until effects.count()) when (effects.kind(position)) {
            ProjectHost.EFFECT_PROJECT -> project = position
            ProjectHost.EFFECT_SELECTION -> selection = position
        }
        val chosen = if (selection >= 0) effects.selection(selection, false).use { selectionView(it) } else null
        val snapshot = if (project >= 0) effects.project(project, false) else null
        try {
            if (snapshot != null || chosen != null) adopt(snapshot, chosen)
        } catch (failure: Throwable) {
            if (synchronized(showing) { shown !== snapshot }) snapshot?.close()
            throw failure
        }
        refreshActions()
    }

    /**
     * Reads which actions the core enables now (`ProjectSession.capabilities`,
     * the browser's registry gate) on the authority, after the operations
     * queued before it; reads requested while one is queued are that one.
     */
    private fun refreshActions() {
        if (!started || !actionsQueued.compareAndSet(false, true)) return
        val request = actor.inspect { session ->
            actionsQueued.set(false)
            fun page(surface: ProjectIntents.ActionSurface, query: ProjectIntents.CapabilityQuery) =
                session.capabilities(ProjectIntents.CapabilityRequest(surface, host(clipboard != null, simplifyPreview != null), query)).actions.map { action ->
                    val availability = action.availability
                    val reason = (availability as? ProjectIntents.ActionAvailability.Disabled)?.value?.text
                        ?: (availability as? ProjectIntents.ActionAvailability.Hidden)?.value?.text
                    ProjectActionState(text(action.id), text(action.label), availability is ProjectIntents.ActionAvailability.Enabled, reason?.let(::text))
                }
            fun actions(surface: ProjectIntents.ActionSurface, ids: List<String>) =
                page(surface, ProjectIntents.CapabilityQuery.Actions(ProjectIntents.CapabilityActions(ids.map(::units))))
            fun context(target: ProjectIntents.ActionContextTarget) =
                page(ProjectIntents.ActionSurface.DomContext, ProjectIntents.CapabilityQuery.Context(ProjectIntents.CapabilityContextPage(target, 0, TREE_PAGE)))
            val all = actions(ProjectIntents.ActionSurface.DomMenu, MENU_ACTIONS) + actions(ProjectIntents.ActionSurface.DomInspector, INSPECTOR_ACTIONS) +
                actions(ProjectIntents.ActionSurface.DomMenu, CREATE_ACTIONS)
            val placement = actions(ProjectIntents.ActionSurface.DomMenu, PLACEMENT_MENU_ACTIONS) +
                actions(ProjectIntents.ActionSurface.DomToolbar, PLACEMENT_TOOLBAR_ACTIONS) +
                actions(ProjectIntents.ActionSurface.DomInspector, TRANSFORM_ACTIONS)
            val painting = actions(ProjectIntents.ActionSurface.DomToolbar, PAINT_TOOLBAR_ACTIONS) +
                actions(ProjectIntents.ActionSurface.DomInspector, PAINT_INSPECTOR_ACTIONS)
            val tools = actions(ProjectIntents.ActionSurface.DomMenu, MODEL_TOOL_MENU_ACTIONS) +
                actions(ProjectIntents.ActionSurface.DomToolbar, MODEL_TOOL_TOOLBAR_ACTIONS) +
                actions(ProjectIntents.ActionSurface.DomInspector, MODEL_TOOL_INSPECTOR_ACTIONS)
            Triple((all + placement + painting + tools).associateBy { it.id }, context(ProjectIntents.ActionContextTarget.Object), context(ProjectIntents.ActionContextTarget.Plate))
        }
        request.completion.whenComplete { outcome, _ ->
            @Suppress("UNCHECKED_CAST")
            val read = (outcome as? ProjectOutcome.Inspected)?.result?.getOrNull() as? Triple<Map<String, ProjectActionState>, List<ProjectActionState>, List<ProjectActionState>>
            if (read == null) {
                // Refused or failed before it ran: a later change asks again.
                actionsQueued.set(false)
                return@whenComplete
            }
            update { it.copy(actions = read.first, objectMenu = read.second, plateMenu = read.third) }
        }
    }

    /**
     * Every action [surface] offers now, in catalogue order, as the core
     * enables it for the Android shell (`ProjectSession.capabilities`, paged
     * on the authority with the shell's host facts): what the command palette
     * lists (`command-palette`) and the model toolbar draws (`dom-toolbar`).
     * Hidden actions are left out, as the browser's palette and toolbar leave
     * them out.
     */
    fun surfaceActions(surface: ProjectIntents.ActionSurface): CompletableFuture<List<ProjectActionState>> = inspect { session ->
        val listed = ArrayList<ProjectActionState>()
        var start = 0L
        do {
            val page = session.capabilities(
                ProjectIntents.CapabilityRequest(
                    surface, host(clipboard != null, simplifyPreview != null),
                    ProjectIntents.CapabilityQuery.Page(ProjectIntents.SettingsTargetPageRequest(start, TREE_PAGE)),
                ),
            )
            for (action in page.actions) {
                val availability = action.availability
                if (availability is ProjectIntents.ActionAvailability.Hidden) continue
                val reason = (availability as? ProjectIntents.ActionAvailability.Disabled)?.value?.text
                listed += ProjectActionState(text(action.id), text(action.label), availability is ProjectIntents.ActionAvailability.Enabled, reason?.let(::text))
            }
            start += page.actions.size
        } while (page.actions.isNotEmpty() && start < page.total)
        listed
    }

    val actor: ProjectActor = ProjectActor.open({ scope, nonce ->
        val bytes = NewProjects.empty(words(), NewProjects.timestamp(clock()))
        val options = hostOptions(bytes.size.toLong())
        val upload = scope.own(ProjectUpload(bytes.size.toLong(), options, resolver, ProjectIntegerProfile.CHROMIUM))
        append(upload, bytes)
        upload.sealDocument()
        val session = upload.open(nonce)
        // The first view, before any effect.
        adopt(session.snapshot(), ProjectSelectionView())
        session
    }, ::effects, staging = STAGING)

    internal fun outcome(request: ProjectRequest): CompletableFuture<ProjectOutcome> = request.completion.toCompletableFuture()

    /** The session's guards and history now, refreshing the view's history. */
    private fun query(): CompletableFuture<Pair<ProjectIntents.SessionAcknowledgement, ProjectActorGuard>> =
        outcome(actor.submit(ProjectIntents.SessionOperation.Query(ProjectIntents.Empty))).thenApply { result ->
            val completed = result as? ProjectOutcome.Completed ?: throw failure(result, null)
            val state = (completed.reply.result as? ProjectIntents.SessionResult.Acknowledged)?.value ?: throw ProjectFailure("The project did not answer.")
            val history = state.history
            fun label(present: Boolean, value: ProjectIntents.DisplayLabel) = if (present && value.present) text(value.text) else if (present) "" else null
            update {
                it.copy(
                    ready = true, dirty = history.dirtyCategories.isNotEmpty(),
                    undo = label(history.undoCount > 0, history.undoLabel), redo = label(history.redoCount > 0, history.redoLabel),
                    revision = revision(state.guard),
                )
            }
            observe(state)
            state to (completed.authority ?: throw ProjectFailure("The project did not answer."))
        }

    /**
     * Schedules a recovery capture when the project has unsaved changes it has
     * not captured yet, as the browser does: 5 s after the latest change, and
     * never later than 30 s after the first unsaved one. A clean project
     * cancels it.
     */
    private fun observe(state: ProjectIntents.SessionAcknowledgement) {
        if (recovery == null) return
        synchronized(lock) {
            if (state.history.dirtyCategories.isEmpty()) {
                timer?.close()
                timer = null
                firstEditAt = null
                observed = null
                return
            }
            val identity = "${text(state.guard.projectId)}|${state.guard.revision}|${text(state.guard.semanticHash)}"
            if (identity == observed) return
            observed = identity
            val now = clock()
            val first = firstEditAt ?: now.also { firstEditAt = it }
            timer?.close()
            timer = schedule(maxOf(0, minOf(CAPTURE_DELAY_MS, first + CAPTURE_LIMIT_MS - now))) { captureRecovery() }
        }
    }

    /**
     * Captures this session's recovery copy now, with the identities the
     * restore will be checked against; answers whether a copy was written. A
     * clean project writes none.
     */
    fun captureRecovery(): CompletableFuture<Boolean> {
        val store = recovery ?: return CompletableFuture.completedFuture(false)
        synchronized(lock) {
            timer = null
            firstEditAt = null
        }
        return query().thenCompose { (state, guard) ->
            if (state.history.dirtyCategories.isEmpty()) return@thenCompose CompletableFuture.completedFuture(false)
            val identity = ProjectIdentity(text(state.guard.projectId), text(state.guard.semanticHash), text(state.guard.assetFingerprint))
            val current = view
            outcome(actor.exportDocument(guard, EXPORT) { _, source ->
                store.capture(session, current.name, current.document, clock(), identity) { stream ->
                    ProjectDocuments.save(source, object : ProjectDocumentOutput {
                        override fun openOutput() = stream
                    }, ARCHIVE)
                }
            }).thenApply { it is ProjectOutcome.Exported }
        }
    }

    /** Forgets this session's recovery copy: its changes were discarded or saved. */
    fun discardRecovery() {
        synchronized(lock) {
            timer?.close()
            timer = null
            firstEditAt = null
            observed = null
        }
        recovery?.discard(session)
    }

    /**
     * Restores a recovery copy in place of the current project, refused before
     * adoption unless the copy is the project its record names (id, semantic
     * hash, asset fingerprint), as the browser's recovery proof requires. The
     * copy stays until the operator discards it.
     */
    fun restore(entry: ProjectRecovery.Entry): CompletableFuture<Unit> {
        val store = recovery ?: return CompletableFuture.failedFuture(ProjectFailure("Nothing to restore."))
        if (entry.damaged) return CompletableFuture.failedFuture(ProjectFailure("That copy is damaged and cannot be restored."))
        return run({ _, record ->
            actor.openDocument { scope ->
                capturing(record) {
                    val document = ProjectDocuments.prepare(scope, store.document(entry.session), ARCHIVE, resolver, ProjectIntegerProfile.CHROMIUM).document()
                    if (document.identity() != entry.identity) {
                        document.close()
                        error("recovery_mismatch")
                    }
                    document
                }
            }
        }) { result ->
            if (result is ProjectOutcome.Opened || result is ProjectOutcome.OpenedWithoutSummary) update { it.copy(document = null) } else null
        }
    }

    /** Reads the session on the actor's authority, between operations; the read's failure is its answer. */
    @Suppress("UNCHECKED_CAST")
    internal fun <T> inspect(read: (ProjectSession) -> T): CompletableFuture<T> =
        outcome(actor.inspect(read)).thenApply { result ->
            (result as? ProjectOutcome.Inspected)?.result?.getOrThrow() as T? ?: throw failure(result, null)
        }

    /**
     * One page of the renderer's deltas (`ProjectSession.render`): the
     * changes from the snapshot a renderer shows to the session's current
     * one (or the request's target), at most 64 at a time.
     */
    fun render(request: ProjectIntents.RenderRequest): CompletableFuture<ProjectIntents.RenderPage> = inspect { it.render(request) }

    /** One mesh asset's renderer packet, read off the authority by the caller, who closes it. */
    fun meshPacket(assetId: String, maxChunkVertices: Long = MESH_CHUNK_VERTICES): CompletableFuture<ProjectMeshPacket> =
        inspect { it.meshPacket(ProjectIntents.MeshPacketRequest(units(assetId), maxChunkVertices)) }

    /**
     * Captures the active build plate's geometry for 1:1 physical-scale XR tabletop inspection.
     * Decimates volumes via [ProjectSession.volumeSimplify] when total active-plate triangles exceed
     * [maxModelTriangles], falling back cleanly to raw [ProjectSession.meshPacket] chunks so all
     * native JNI handles are closed before returning.
     */
    fun activePlateTabletopSnapshot(maxModelTriangles: Int = 49_152): CompletableFuture<TabletopPlateSnapshot> =
        inspect { session ->
            val plates = LinkedHashMap<String, ProjectIntents.RenderPlate>()
            val instances = LinkedHashMap<String, ProjectIntents.RenderInstance>()
            val volumes = LinkedHashMap<String, ProjectIntents.RenderVolume>()
            var start = 0L
            while (true) {
                val page = session.render(
                    ProjectIntents.RenderRequest(
                        ProjectIntents.OptionalRenderCursor.Absent(ProjectIntents.Empty),
                        ProjectIntents.OptionalRenderCursor.Absent(ProjectIntents.Empty),
                        start,
                        256L,
                    ),
                )
                for (change in page.changes) when (change) {
                    is ProjectIntents.RenderChange.Plate -> plates[text(change.value.plateId)] = change.value
                    is ProjectIntents.RenderChange.Instance -> instances[text(change.value.instanceId)] = change.value
                    is ProjectIntents.RenderChange.Volume -> volumes[text(change.value.volumeId)] = change.value
                    is ProjectIntents.RenderChange.RemovePlate -> plates.remove(text(change.value))
                    is ProjectIntents.RenderChange.RemoveInstance -> instances.remove(text(change.value))
                    is ProjectIntents.RenderChange.RemoveVolume -> volumes.remove(text(change.value))
                }
                val next = start + page.changes.size
                if (next >= page.total || page.changes.isEmpty()) break
                start = next
            }
            val activePlate = plates.values.filter { it.active }.minByOrNull { it.order }
            val activePlateId = activePlate?.let { text(it.plateId) }
            val (rev, bed) = session.snapshot().use { snap ->
                ProjectRevision(snap.revision(), snap.hash(), session.assetFingerprint()) to
                    (activePlateId?.let { snap.workspaceBed(it) } ?: WorkspaceBed.DEFAULT)
            }
            if (activePlateId == null) {
                return@inspect TabletopPlateSnapshot(null, rev, bed, emptyList(), 0L, false)
            }
            val byObject = volumes.values.groupBy { text(it.objectId) }
            val plateInstances = instances.values.filter { text(it.plateId) == activePlateId }
            val allDraws = plateInstances.flatMap { inst ->
                byObject[text(inst.objectId)].orEmpty().map { vol -> inst to vol }
            }
            val printableDraws = allDraws.filter { (_, vol) ->
                vol.role != ProjectIntents.VolumeRoleName.NegativeVolume &&
                    vol.role != ProjectIntents.VolumeRoleName.ParameterModifier &&
                    vol.role != ProjectIntents.VolumeRoleName.SupportBlocker
            }.ifEmpty { allDraws }
            val totalTriangles = printableDraws.sumOf { (_, vol) -> vol.triangleCount }
            val needDecimation = totalTriangles > maxModelTriangles.toLong() && totalTriangles > 0L
            val targetRatio = if (needDecimation) {
                (maxModelTriangles.toDouble() / totalTriangles.toDouble()).coerceIn(0.01, 1.0)
            } else {
                1.0
            }
            val decodedByAsset = HashMap<String, Pair<FloatArray, IntArray>>()
            val decodedByVolume = HashMap<String, Pair<FloatArray, IntArray>>()
            var decimatedAny = false

            fun readPacketGeometry(assetId: String): Pair<FloatArray, IntArray>? = decodedByAsset[assetId] ?: run {
                session.meshPacket(ProjectIntents.MeshPacketRequest(units(assetId), MESH_CHUNK_VERTICES)).use { packet ->
                    val prepared = (packet.reply() as? ProjectIntents.MeshPacketReply.Prepared)?.value ?: return@run null
                    if (prepared.triangleCount <= 0L) return@run null
                    val chunks = packet.chunks(prepared.chunkCount)
                    var totalVerts = 0L
                    var totalTris = 0L
                    for (chunk in chunks) {
                        totalVerts += chunk.vertexCount
                        totalTris += chunk.triangleCount
                    }
                    if (totalVerts <= 0L || totalTris <= 0L) return@run null
                    val xyz = FloatArray((totalVerts * 3L).toInt())
                    val idx = IntArray((totalTris * 3L).toInt())
                    fun readPaged(offset: Long, count: Long): java.nio.ByteBuffer {
                        val bytes = ByteArray(count.toInt())
                        var done = 0L
                        while (done < count) {
                            val pageSize = minOf(ProjectMeshPacket.MAX_PAGE, count - done)
                            val part = packet.bytes(offset + done, pageSize)
                            part.copyInto(bytes, done.toInt())
                            done += pageSize
                        }
                        return java.nio.ByteBuffer.wrap(bytes).order(java.nio.ByteOrder.LITTLE_ENDIAN)
                    }
                    var firstVertex = 0
                    for (chunk in chunks) {
                        val vCount = chunk.vertexCount.toInt()
                        val posBuf = readPaged(chunk.byteOffset, chunk.vertexCount * 12L)
                        for (n in 0 until vCount * 3) xyz[firstVertex * 3 + n] = posBuf.getFloat(n * 4)
                        val idxBuf = readPaged(chunk.byteOffset + chunk.vertexCount * 24L, chunk.triangleCount * 3L * prepared.indexBytes)
                        val firstIdx = chunk.firstTriangle.toInt() * 3
                        for (n in 0 until chunk.triangleCount.toInt() * 3) {
                            val local = if (prepared.indexBytes == 2L) idxBuf.getShort(n * 2).toInt() and 0xffff else idxBuf.getInt(n * 4)
                            idx[firstIdx + n] = firstVertex + local
                        }
                        firstVertex += vCount
                    }
                    (xyz to idx).also { decodedByAsset[assetId] = it }
                }
            }

            fun readDecimatedVolume(volume: ProjectIntents.RenderVolume, guard: ProjectGuard): Pair<FloatArray, IntArray>? {
                val volumeId = text(volume.volumeId)
                decodedByVolume[volumeId]?.let { return it }
                if (!needDecimation || volume.triangleCount <= 64L) return null
                return runCatching {
                    session.volumeSimplify(
                        guard,
                        ProjectIntents.VolumeSimplifyRequest(volume.volumeId, false, targetRatio, 0.0),
                    ).use { run ->
                        val prepared = (run.reply() as? ProjectIntents.VolumeSimplifyReply.Prepared)?.value ?: return@use null
                        if (prepared.vertexCount < 3L || prepared.afterTriangles < 1L) return@use null
                        val totalBytes = prepared.byteLength
                        if (totalBytes != prepared.vertexCount * 12L + prepared.afterTriangles * 12L) return@use null
                        val raw = ByteArray(totalBytes.toInt())
                        var done = 0L
                        while (done < totalBytes) {
                            val pageSize = minOf(ProjectMeshPacket.MAX_PAGE, totalBytes - done)
                            val part = run.mesh(done, pageSize)
                            part.copyInto(raw, done.toInt())
                            done += pageSize
                        }
                        val buf = java.nio.ByteBuffer.wrap(raw).order(java.nio.ByteOrder.LITTLE_ENDIAN)
                        val xyz = FloatArray((prepared.vertexCount * 3L).toInt()) { buf.getFloat(it * 4) }
                        val base = xyz.size * 4
                        val idx = IntArray((prepared.afterTriangles * 3L).toInt()) { buf.getInt(base + it * 4) }
                        decimatedAny = true
                        (xyz to idx).also { decodedByVolume[volumeId] = it }
                    }
                }.getOrNull()
            }

            val out = ArrayList<TabletopVolumeMesh>(printableDraws.size)
            session.captureGuard().use { guard ->
                for ((inst, vol) in printableDraws) {
                    val assetId = text(vol.assetId)
                    val mesh = readDecimatedVolume(vol, guard) ?: readPacketGeometry(assetId) ?: continue
                    val colorHex = (vol.color as? ProjectIntents.OptionalText.Value)?.let { text(it.value) }
                    out += TabletopVolumeMesh(
                        volumeId = text(vol.volumeId),
                        assetId = assetId,
                        xyzMm = mesh.first,
                        indices = mesh.second,
                        colorHex = colorHex,
                        instanceTransform = inst.transform,
                        volumeTransform = vol.transform,
                        role = vol.role,
                    )
                }
            }
            TabletopPlateSnapshot(activePlateId, rev, bed, out, totalTriangles, decimatedAny)
        }

    /** Waits for the session to start and reads its first view, then which actions it enables. */
    fun ready(): CompletableFuture<ProjectView> = outcome(actor.ready).thenCompose {
        started = true
        refreshActions()
        query()
    }.thenApply { view }

    internal fun failure(outcome: ProjectOutcome, cause: Throwable?): ProjectFailure = ProjectFailure(
        when (outcome) {
            is ProjectOutcome.NotStarted -> when (outcome.reason) {
                ProjectRefusal.BUSY -> "The project is busy; try again when the current operation finishes."
                ProjectRefusal.STALE -> "The project changed meanwhile; try again."
                ProjectRefusal.UNCONFIRMED -> "Confirm every listed change before importing."
                ProjectRefusal.RESOURCE_LIMIT -> "The project is too large for this device."
                ProjectRefusal.CANCELLED -> "Cancelled."
                ProjectRefusal.PREPARATION_FAILED, ProjectRefusal.INVALID_REQUEST ->
                    cause?.message?.let { "OrcaXR could not read it ($it)." } ?: "OrcaXR could not read it."
                ProjectRefusal.NOT_READY, ProjectRefusal.CLOSED -> "The project is not open."
            }
            ProjectOutcome.Uncertain -> cause?.message?.let { "It may not have completed ($it)." } ?: "It may not have completed."
            else -> "Unexpected answer from the project."
        },
    )

    /** Runs [start] with the current guard, refreshing the history once it ends; [cause] holds a producer's failure. */
    private fun <T> run(
        start: (ProjectActorGuard, (Throwable) -> Unit) -> ProjectRequest,
        accept: (ProjectOutcome) -> T?,
    ): CompletableFuture<T> = guarded({ _, guard, record -> start(guard, record) }, accept)

    /** [run], with the state the guard was taken from: a guarded operation works on exactly that state. */
    private fun <T> guarded(
        start: (ProjectIntents.SessionAcknowledgement, ProjectActorGuard, (Throwable) -> Unit) -> ProjectRequest,
        accept: (ProjectOutcome) -> T?,
    ): CompletableFuture<T> {
        var cause: Throwable? = null
        return query().thenCompose { (state, guard) -> outcome(start(state, guard) { cause = it }) }
            .thenCompose { result -> query().handle { _, _ -> result } }
            .thenApply { result -> accept(result) ?: throw failure(result, cause) }
    }

    private fun revision(guard: ProjectIntents.SessionGuard) =
        ProjectRevision(guard.revision, text(guard.semanticHash), text(guard.assetFingerprint))

    private fun <T> capturing(record: (Throwable) -> Unit, work: () -> T): T = try {
        work()
    } catch (failure: Throwable) {
        record(failure)
        throw failure
    }

    /** "New project": a clean project keeping the printer, base profile and physical tools. */
    fun newProject(): CompletableFuture<Unit> = run({ guard, record ->
        actor.resetFromSnapshot(guard) { scope, snapshot ->
            capturing(record) { document(scope, snapshot.fresh(words(), NewProjects.timestamp(clock()))) }
        }
    }) { result ->
        if (result is ProjectOutcome.Reset || result is ProjectOutcome.ResetWithoutSummary) update { it.copy(document = null) } else null
    }

    /** Opens a project document (3MF, canonical or foreign) in place of the current project; answers its format. */
    fun open(input: ProjectDocumentInput, name: String): CompletableFuture<ProjectArchiveFormat> {
        var format: ProjectArchiveFormat? = null
        return run({ _, record ->
            actor.openDocument { scope ->
                capturing(record) {
                    ProjectDocuments.prepare(scope, input, ARCHIVE, resolver, ProjectIntegerProfile.CHROMIUM).let { prepared ->
                        format = prepared.format()
                        prepared.document()
                    }
                }
            }
        }) { result ->
            if (result is ProjectOutcome.Opened || result is ProjectOutcome.OpenedWithoutSummary) {
                update { it.copy(document = name) }
                format
            } else {
                null
            }
        }
    }

    /** Saves the project as a 3MF document; the checkpoint is acknowledged once the provider accepted it. */
    fun save(output: ProjectDocumentOutput, name: String): CompletableFuture<Unit> = run({ guard, record ->
        actor.saveDocument(guard, EXPORT) { _, source -> capturing(record) { ProjectDocuments.save(source, output, ARCHIVE) } }
    }) { result ->
        if (result is ProjectOutcome.Exported) {
            update { it.copy(document = name) }
            // The work is in a document now; its recovery copy is no longer needed.
            if (result.checkpoint == ProjectCheckpoint.SAVED) recovery?.discard(session)
        } else {
            null
        }
    }

    /** Writes a copy of the project as a 3MF document (to share it); the project's saved state is untouched. */
    fun export(output: ProjectDocumentOutput): CompletableFuture<Unit> = run({ guard, record ->
        actor.exportDocument(guard, EXPORT) { _, source -> capturing(record) { ProjectDocuments.save(source, output, ARCHIVE) } }
    }) { result -> if (result is ProjectOutcome.Exported) Unit else null }

    /** Exports the project's canonical state as JSON. */
    fun exportJson(maxBytes: Long = 8_388_608L): CompletableFuture<String> = inspect { session ->
        session.snapshot().use { snapshot ->
            snapshot.exportJson(maxBytes).use { pb ->
                val total = pb.length()
                val chunk = 65536
                val out = java.io.ByteArrayOutputStream(total.toInt().coerceAtLeast(1024))
                var offset = 0L
                while (offset < total) {
                    val toRead = minOf(chunk.toLong(), total - offset)
                    val part = pb.read(offset, toRead)
                    out.write(part)
                    offset += toRead
                }
                String(out.toByteArray(), Charsets.UTF_8)
            }
        }
    }

    /**
     * File → Export as 3MF…: the project as it stands once every queued edit
     * has settled, written to [output] as the browser's Save writes it (its
     * serializer's package, byte for byte), or the browser's refusal, which
     * never opens [output]. Unlike Save it binds no document and leaves the
     * project's saved state untouched: on Android a project's document is its
     * own, and an export is a copy.
     */
    fun export3mf(output: ProjectDocumentOutput): CompletableFuture<ProjectArchiveExport> {
        var answer: ProjectArchiveExport? = null
        return run({ guard, record ->
            actor.exportDocument(guard, EXPORT) { _, source -> capturing(record) { answer = ProjectDocuments.writeProjectArchive(source, ARCHIVE, output) } }
        }) { result -> if (result is ProjectOutcome.Exported) answer else null }
    }

    /**
     * Export Diagnostics…'s shape of the project as it stands once every
     * queued edit has settled (`diagnosticsProjectSummaryOf`): counts and
     * object names, never geometry. The project's saved state is untouched.
     */
    fun diagnosticsSummary(): CompletableFuture<Diagnostics.ProjectShape> {
        var answer: Diagnostics.ProjectShape? = null
        return run({ guard, record ->
            actor.exportDocument(guard, EXPORT) { _, source -> capturing(record) { answer = source.diagnosticsSummary() } }
        }) { result -> if (result is ProjectOutcome.Exported) answer else null }
    }

    /**
     * File → Export as one STL… ([archive] false: the selected instances on the
     * active plate, else every one on it, merged) or Export all objects as
     * STLs… ([archive] true: one STL per instance in a ZIP) of the project as
     * it stands once every queued edit has settled, written to [output] — the
     * browser's bytes ([ModelExports]) — or the browser's refusal, which never
     * opens [output]. The project's saved state is untouched.
     */
    fun exportStl(archive: Boolean, output: ProjectDocumentOutput): CompletableFuture<StlExport> =
        inspect { session -> whole(session).instances.toList() }.thenCompose { selected ->
            var answer: StlExport? = null
            run({ guard, record ->
                actor.exportDocument(guard, EXPORT) { _, source ->
                    capturing(record) { answer = ProjectDocuments.writeStl(source, ModelExports.stlRequest(archive, selected), output) }
                }
            }) { result -> if (result is ProjectOutcome.Exported) answer else null }
        }

    /**
     * The slice preflight of plate [plateId] as the project stands now (the
     * browser's `CanonicalSlicePreflightValidator`, in the shared core),
     * against the [target] made for the project's tool count: its own
     * printer and filaments (authored) or the catalog profile chosen for it
     * ([ProfileCatalogs.preflightTarget]), with the state it describes.
     */
    fun preflight(
        plateId: String,
        target: (toolCount: Int) -> ProjectIntents.PreflightTarget = { AUTHORED },
    ): CompletableFuture<ProjectPlatePreflight> = inspect { session ->
        val (revision, tools) = session.snapshot().use { snapshot ->
            val tools = snapshot.query().use { it.metadata().values[QueryNumber.TOOL_COUNT] ?: 0.0 }
            ProjectRevision(snapshot.revision(), snapshot.hash(), session.assetFingerprint()) to tools.toInt()
        }
        val request = ProjectIntents.PreflightRequest(1, units(plateId), target(tools), PREFLIGHT)
        session.captureGuard().use { guard ->
            session.captureExport(guard).use { capture ->
                capture.preflight(request).use { report ->
                    val summary = report.summary()
                    ProjectPlatePreflight(revision, summary, List(minOf(summary.issueCount, MAX_PREFLIGHT_ISSUES).toInt()) { report.issue(it.toLong()) })
                }
            }
        }
    }

    /**
     * The plates a slice of [scope] slices as the project stands now, in
     * slicing order, or the browser's words for why it slices none
     * ([SlicePlans]), with the state it describes.
     */
    fun slicePlan(scope: SliceScope): CompletableFuture<Pair<ProjectRevision, SlicePlan>> = inspect { session ->
        session.snapshot().use { snapshot ->
            ProjectRevision(snapshot.revision(), snapshot.hash(), session.assetFingerprint()) to snapshot.slicePlan(scope)
        }
    }

    /**
     * The slice and output actions as the core enables them now (the
     * browser's registry gate: `slice_active_plate`, `slice_all_plates`,
     * `slice_cancel`, and the File menu's exports and the Download actions),
     * while a slice is or is not [slicing], the active plate's preflight does
     * or does not [block] it and a published slice is or is not [gcodeReady]
     * — the host facts only the slicing area knows.
     */
    fun sliceActions(slicing: Boolean, block: Boolean, gcodeReady: Boolean = false): CompletableFuture<Map<String, ProjectActionState>> = inspect { session ->
        val host = ProjectIntents.CapabilityHostState(
            ProjectIntents.OptionalStartupSnapshot.Absent(ProjectIntents.Empty), ProjectIntents.WorkspaceMode.Prepare,
            simplifyPreviewing = simplifyPreview != null, calibrationSessionOpen = false, projectionHealthy = true, hasClipboard = clipboard != null,
            isSlicing = slicing, gcodeReady = gcodeReady, preflightBlocked = block, printerJobState = ProjectIntents.PrinterJobUiState.Disconnected,
            hasCavityLed = false, hasPauseAtLayer = false, liveTwinActive = false, demoMode = false,
        )
        // Where the browser offers each: Slice, Cancel Slice and Download on its toolbar, Slice All Plates and the exports in its menu.
        listOf(
            ProjectIntents.ActionSurface.DomPrimary to SLICE_TOOLBAR_ACTIONS + OUTPUT_TOOLBAR_ACTIONS,
            ProjectIntents.ActionSurface.DomMenu to SLICE_MENU_ACTIONS + OUTPUT_MENU_ACTIONS,
        )
            .flatMap { (surface, ids) ->
                val query = ProjectIntents.CapabilityQuery.Actions(ProjectIntents.CapabilityActions(ids.map(::units)))
                session.capabilities(ProjectIntents.CapabilityRequest(surface, host, query)).actions
            }
            .associate { action ->
                val availability = action.availability
                val reason = (availability as? ProjectIntents.ActionAvailability.Disabled)?.value?.text
                    ?: (availability as? ProjectIntents.ActionAvailability.Hidden)?.value?.text
                text(action.id) to ProjectActionState(text(action.id), text(action.label), availability is ProjectIntents.ActionAvailability.Enabled, reason?.let(::text))
            }
    }

    /**
     * Writes plate [plateId] as the one-plate archive an external slicer
     * loads (the browser's slice projection) to [output], and answers its
     * fingerprint, the print overrides to submit with it and the state of
     * the project it was written from. A plate that cannot be projected fails
     * with the browser's message before [output] opens. The project's saved
     * state is untouched.
     */
    fun projectPlate(plateId: String, output: ProjectDocumentOutput): CompletableFuture<ProjectPlateArchive> {
        var archive: ProjectPlateArchive? = null
        var refusal: ProjectFailure? = null
        var from: ProjectRevision? = null
        return guarded({ state, guard, record ->
            from = revision(state.guard)
            actor.exportDocument(guard, EXPORT) { _, source ->
                capturing(record) {
                    archive = try {
                        ProjectDocuments.savePlate(source, plateId, output, ARCHIVE, resolver, ProjectIntegerProfile.CHROMIUM)
                    } catch (failure: IllegalStateException) {
                        refusal = when (failure.message) {
                            "plate_projection_unknown_plate" -> ProjectFailure("Unknown plate $plateId")
                            "plate_projection_not_printable" -> ProjectFailure("Plate $plateId is not printable")
                            else -> null
                        }
                        throw failure
                    }
                }
            }
        }) { result ->
            // The export was guarded by the state just read, so the archive is that state's.
            if (result is ProjectOutcome.Exported) archive?.let { ProjectPlateArchive(it.sourceHash, it.overrides, it.warnings, from, it.thumbnails, it.profiles) } else null
        }
            // The export reads a failed callback as uncertain; a refused projection wrote nothing.
            .handle { value, error -> if (error == null) value else throw (refusal ?: error) }
    }

    /** Prepares a model import (STL/OBJ/AMF/ZIP) against the current project; nothing changes until it is committed. */
    fun prepareImport(input: ProjectDocumentInput, filename: String): CompletableFuture<ProjectActorImport> = run({ guard, record ->
        // Centred on the project's own printable area and dropped onto the bed, as the browser places an import.
        val placement = ProjectModelPlacement(view.bed.areaMm, dropToBed = true)
        actor.prepareImport(guard) { scope, base ->
            capturing(record) {
                val upload = ProjectDocuments.stageModel(scope, input, ProjectModelImportOptions(), resolver, ProjectIntegerProfile.CHROMIUM)
                base.prepareModel(upload, filename, NewProjects.timestamp(clock()), placement)
            }
        }
    }) { result -> (result as? ProjectOutcome.ImportPrepared)?.candidate }

    /** Prepares a 3MF geometry-only import against the current project; nothing changes until it is committed. */
    fun prepareGeometryImport(input: ProjectDocumentInput, filename: String): CompletableFuture<ProjectActorImport> = run({ guard, record ->
        // Centred on the project's own printable area and dropped onto the bed, as the browser places an import.
        val placement = ProjectModelPlacement(view.bed.areaMm, dropToBed = true)
        actor.prepareImport(guard) { scope, base ->
            capturing(record) {
                val upload = ProjectDocuments.stageModel(scope, input, ProjectModelImportOptions(), resolver, ProjectIntegerProfile.CHROMIUM)
                base.prepareGeometry(upload, filename, NewProjects.timestamp(clock()), placement)
            }
        }
    }) { result -> (result as? ProjectOutcome.ImportPrepared)?.candidate }

    /** Commits a prepared import as one undoable entry, with the acknowledgements its preview requires. */
    fun commitImport(candidate: ProjectActorImport, acknowledged: List<String>): CompletableFuture<Unit> =
        outcome(actor.commitImport(candidate, acknowledged))
            .thenCompose { result -> query().handle { _, _ -> result } }
            .thenApply { result -> if (result is ProjectOutcome.Imported) Unit else throw failure(result, null) }

    /**
     * The browser's `commitLiveSlicingConfiguration`: the catalog choice [live]
     * becomes the project's own slicing configuration (printer, settings and
     * one physical filament per palette slot) as one undoable "Update slicing
     * configuration". Completes true when it changed the project, false when
     * the project already had it; a refusal (a mixed filament that would lose
     * a component) fails with the browser's message.
     */
    fun applySlicingChoice(
        catalog: ProfileCatalog,
        live: LiveSlicingChoice,
        policy: AutoPairPolicy = AutoPairPolicy(enabled = false),
    ): CompletableFuture<Boolean> {
        val words = SlicingConfigurations.words(live.palette.size)
        return outcome(actor.configureSlicing { session -> session.stageSlicingConfiguration(catalog, live, policy, words) })
            .thenCompose { result -> query().handle { _, _ -> result } }
            .thenApply { result ->
                when (result) {
                    is ProjectOutcome.Completed -> true
                    ProjectOutcome.SlicingUnchanged -> false
                    is ProjectOutcome.SlicingRefused -> throw ProjectFailure(result.message)
                    else -> throw failure(result, null)
                }
            }
    }

    // --- Filaments ---------------------------------------------------------------------------
    // The browser's filament list (its Filament tab's slots, committed as the live slicing
    // configuration) and filament assignment (its selection filament bar and assignment
    // selector), in the shared core: `slicing::choices` edits the slots,
    // `filaments::assignment` resolves the selection's scopes and the assignments a choice makes.

    /** The assignment snapshot of [selection] and the project's own filament slots, from [snapshot]. Holds [showing]. */
    private fun filamentsOf(snapshot: ProjectSnapshot, selection: ProjectSelectionView): Pair<FilamentAssignment, SlicingSlots> {
        val assignment = when (val resolved = snapshot.filamentAssignment(selection.refs.mapNotNull(FilamentRef::of))) {
            is FilamentAssignmentResult.Resolved -> resolved.assignment
            // The session prunes what the project lacks from its selection; were a ref left, the filaments still show.
            is FilamentAssignmentResult.Refused -> (snapshot.filamentAssignment(emptyList()) as FilamentAssignmentResult.Resolved).assignment
        }
        return assignment to snapshot.filamentSlots(emptyList())
    }

    /**
     * The selection filament bar's press (`objects_assign_filament`, the
     * browser's `SelectionFilamentBar` and assignment selector): [filamentId]
     * — null removes the local assignments, so each scope follows its object —
     * given to every scope the session's selection can assign (an instance
     * stands for its object), as one undoable step the core labels "Assign
     * filament" or "Assign n scopes". Planned on the authority from the
     * selection and state it reads there and executed under that state's
     * guard. A selection with nothing assignable, or holding anything that
     * cannot take a filament (a plate), assigns nothing and answers null, as
     * the bar does not show; a destination the project lacks or has disabled
     * is refused in the browser's words. Answers how many scopes it assigned.
     */
    fun assignFilament(filamentId: String?): CompletableFuture<Int?> = edit { session, snapshot ->
        val assignment = when (val resolved = snapshot.filamentAssignment(whole(session).refs.mapNotNull(FilamentRef::of))) {
            is FilamentAssignmentResult.Refused -> throw ProjectFailure(resolved.message)
            is FilamentAssignmentResult.Resolved -> resolved.assignment
        }
        if (!assignment.assignable) return@edit null
        when (val changes = snapshot.filamentAssignmentChanges(assignment.scopes.map { it.entity }, filamentId)) {
            is FilamentAssignmentChanges.Refused -> throw ProjectFailure(changes.message)
            is FilamentAssignmentChanges.Changes -> Edit(
                listOf(ProjectIntents.Command.SetFilamentAssignments(ProjectIntents.SetFilamentAssignments(changes.assignments))),
                changes.assignments.size,
            )
        }
    }

    /**
     * Queries distinct filament color usage over [scope] off the authority thread using an
     * immutable [ProjectSnapshot] with explicit `use {}` cleanup and latest-wins cancellation.
     */
    fun modelColorUsage(scope: ProjectIntents.ModelColorScope): CompletableFuture<ProjectIntents.ModelColorUsageReply> {
        val token = colorUsageGeneration.incrementAndGet()
        return outcome(actor.inspect { session -> session.snapshot() }).thenCompose { result ->
            val snapshot = ((result as? ProjectOutcome.Inspected) ?: throw failure(result, null)).result.getOrThrow() as ProjectSnapshot
            if (colorUsageGeneration.get() != token) {
                snapshot.close()
                return@thenCompose CompletableFuture.failedFuture(java.util.concurrent.CancellationException("Superseded by newer color usage query"))
            }
            CompletableFuture.supplyAsync({
                snapshot.use { snap ->
                    if (colorUsageGeneration.get() != token) {
                        throw java.util.concurrent.CancellationException("Superseded by newer color usage query")
                    }
                    snap.modelColorUsage(scope)
                }
            }, colorUsageExecutor)
        }
    }

    /**
     * Queries lightweight per-volume effective filament bindings (`volumeId -> filamentId?`)
     * off the authority thread for live 3D color-remap preview.
     */
    fun volumeFilamentBindings(scope: ProjectIntents.ModelColorScope): CompletableFuture<Map<String, String?>> =
        outcome(actor.inspect { session -> session.snapshot() }).thenCompose { result ->
            val snapshot = ((result as? ProjectOutcome.Inspected) ?: throw failure(result, null)).result.getOrThrow() as ProjectSnapshot
            CompletableFuture.supplyAsync({
                snapshot.use { snap -> snap.volumeFilamentBindings(scope) }
            }, colorUsageExecutor)
        }

    /** Captures the session's current optimistic concurrency guard for guarded edits. */
    fun captureSessionGuard(): CompletableFuture<ProjectIntents.SessionGuard> =
        query().thenApply { (state, _) -> state.guard }

    /**
     * Atomically executes simultaneous model color mappings (arbitrary swaps, cycles, chains,
     * unassigned assignment, physical/virtual targets, and optional inline virtual mixes)
     * over an explicit [scope], leaving mixed recipe ingredients, wipe towers, layer events,
     * and forbidden volume roles intact.
     */
    fun remapModelColors(
        scope: ProjectIntents.ModelColorScope,
        mappings: List<ProjectIntents.ModelColorMapping>,
        newMixedFilaments: List<ProjectIntents.MixedFilamentInput> = emptyList(),
        guard: ProjectIntents.SessionGuard? = null,
    ): CompletableFuture<RemapModelColorsReceipt> {
        val command = ProjectIntents.Command.RemapModelColors(
            ProjectIntents.RemapModelColors(scope, mappings, newMixedFilaments),
        )
        val guardFuture = if (guard != null) CompletableFuture.completedFuture(guard) else captureSessionGuard()
        return refreshed(
            guardFuture.thenCompose { activeGuard ->
                submitted(
                    ProjectIntents.SessionOperation.Execute(
                        ProjectIntents.GuardedIntent(activeGuard, ProjectIntents.Intent(ProjectIntents.VERSION, command)),
                    ),
                )
            }.thenApply { ack ->
                if (ack == null) {
                    RemapModelColorsReceipt(changed = true, emptyEffectiveDelta = false, revision = 0L, receiptUnavailable = true)
                } else {
                    RemapModelColorsReceipt(
                        changed = ack.changed,
                        emptyEffectiveDelta = !ack.changed,
                        revision = ack.guard.revision,
                        receiptUnavailable = false,
                    )
                }
            },
        )
    }

    /**
     * Removes physical filament [filamentId] atomically in a single undoable step, preserving
     * surviving physical filament IDs and re-indexing their `toolId`s. When [filamentId] is
     * referenced in the project, [replacementFilamentId] must be provided to reassign all uses.
     */
    fun removePhysicalFilament(
        filamentId: String,
        replacementFilamentId: String? = null,
        clearSupportReferences: Boolean = false,
    ): CompletableFuture<Boolean> {
        val command = ProjectIntents.Command.RemovePhysicalFilament(
            ProjectIntents.RemovePhysicalFilament(
                filamentId = units(filamentId),
                replacementFilamentId = replacementFilamentId?.let { ProjectIntents.OptionalId.Value(units(it)) }
                    ?: ProjectIntents.OptionalId.Absent(ProjectIntents.Empty),
                clearSupportReferences = clearSupportReferences,
            ),
        )
        return refreshed(
            captureSessionGuard().thenCompose { guard ->
                submitted(
                    ProjectIntents.SessionOperation.Execute(
                        ProjectIntents.GuardedIntent(guard, ProjectIntents.Intent(ProjectIntents.VERSION, command)),
                    ),
                )
            }.thenApply { ack -> ack?.changed ?: true },
        )
    }

    /**
     * Remaps filament assignments according to [mapping] (source filamentId to target filamentId)
     * across the project atomically via [remapModelColors], eliminating sequential cycle workarounds.
     * Answers how many active mapping pairs were submitted (or 0 when effective delta is empty, null when input is empty).
     */
    fun remapFilaments(mapping: Map<String, String>): CompletableFuture<Int?> {
        val activeMappings = mapping.filter { (src, dst) -> src != dst && src.isNotBlank() && dst.isNotBlank() }
        if (activeMappings.isEmpty()) return CompletableFuture.completedFuture(null)
        val wireMappings = activeMappings.entries.map { (src, dst) ->
            ProjectIntents.ModelColorMapping(
                sourceFilamentId = ProjectIntents.OptionalId.Value(units(src)),
                destinationFilamentId = units(dst),
            )
        }
        return remapModelColors(
            scope = ProjectIntents.ModelColorScope.Project(ProjectIntents.Empty),
            mappings = wireMappings,
        ).thenApply { receipt ->
            if (receipt.emptyEffectiveDelta) 0 else activeMappings.size
        }
    }

    /**
     * One edit of the virtual filament library (`filament_virtual_mutate`,
     * the browser's `VirtualFilamentLibrary` through its canonical adapter):
     * add, edit or duplicate a recipe from a validated draft, enable or
     * disable one, or delete one — removed when nothing references it, else
     * a tombstone that keeps its references. Planned on the authority from
     * the state it reads there (a new recipe's ID drawn as the browser's
     * controller draws it) and executed under that state's guard as one
     * undoable step with the browser's label: "Add <name>", "Edit mixed
     * filament", "Enable/Disable mixed filament", "Remove mixed filament" or
     * "Delete mixed filament". The core's refusal (an incompatible pair, a
     * disabled head, a recipe no longer there) fails in the browser's words.
     * Automatic pairs are not reconciled: the browser generates them only
     * when its preference is on, and its default is off.
     */
    fun changeVirtualFilament(change: VirtualFilamentEdit): CompletableFuture<VirtualFilamentStep?> = edit { _, snapshot ->
        when (val plan = snapshot.virtualFilamentPlan(change) { ids.next() }) {
            is VirtualFilamentPlan.Refused -> throw ProjectFailure(plan.message)
            is VirtualFilamentPlan.Planned -> Edit(plan.step.batch.commands, plan.step, plan.step.label, transaction = !plan.step.intent)
        }
    }

    /** The filament slots the project's own physical filaments describe, read on the authority; [palette] when it has none. */
    fun filamentSlots(palette: List<SlicingSlot>): CompletableFuture<SlicingSlots> =
        inspect { session -> session.snapshot().use { it.filamentSlots(palette) } }

    /**
     * One of the browser's Filament-tab edits ([SlotEdit]: a filament slot
     * added, a palette slot past the printer's heads removed, a slot's colour
     * or a head's nozzle changed) on the project's own filament slots —
     * adopted on the authority as the browser adopts an opened project's, so
     * a slot an undo removed is never brought back — then committed as the
     * browser's `commitLiveSlicingConfiguration`: one undoable "Update slicing
     * configuration" under [live]'s profile. Answers the edit: the live choice
     * it made (the project unchanged when it already had it), nothing to do,
     * or the browser's refusal of a slot past the palette's limit. A
     * configuration the core refuses (a mixed filament that would lose a
     * component) fails with the browser's message.
     */
    fun editFilamentSlots(
        catalog: ProfileCatalog,
        live: LiveSlicingChoice,
        edit: SlotEdit,
        policy: AutoPairPolicy = AutoPairPolicy(enabled = false),
    ): CompletableFuture<SlotEditResult> {
        val edited = java.util.concurrent.atomic.AtomicReference<SlotEditResult>()
        return outcome(
            actor.configureSlicing { session ->
                val adopted = session.snapshot().use { live.with(it.filamentSlots(live.palette)) }
                when (val result = catalog.editSlots(adopted, edit).also(edited::set)) {
                    is SlotEditResult.Edited ->
                        session.stageSlicingConfiguration(catalog, result.live, policy, SlicingConfigurations.words(result.live.palette.size))
                    SlotEditResult.Unchanged -> SlicingStage.Unchanged
                    is SlotEditResult.Refused -> SlicingStage.Refused(result.code, result.message)
                }
            },
        )
            .thenCompose { result -> query().handle { _, _ -> result } }
            .thenApply { result ->
                when (result) {
                    is ProjectOutcome.Completed, ProjectOutcome.SlicingUnchanged -> checkNotNull(edited.get())
                    is ProjectOutcome.SlicingRefused -> edited.get() as? SlotEditResult.Refused ?: throw ProjectFailure(result.message)
                    else -> throw failure(result, null)
                }
            }
    }

    // --- Placement edits ---------------------------------------------------------------------
    // The browser workspace's placement actions (CanonicalWorkspaceController's mirror, resets,
    // centre, scale to fit, lay flat, drop to bed and arrange): planned by the shared core on
    // the actor's authority from exactly the state the guard names, on the project's own bed,
    // and applied as one guarded, undoable `setInstanceTransforms` under the browser's gesture.

    /** The transform sequence `batch:<n>` gestures draw from (the browser's `transformSequence`). */
    private val transformSequence = java.util.concurrent.atomic.AtomicLong()

    /** What a placement planned: the changes to submit under [gesture] and what it reports. */
    private class Planned<T>(val changes: List<ProjectIntents.InstanceTransform>, val gesture: String, val report: T)

    /**
     * Plans on the actor's authority against the state the current guard
     * names (refused as changed when another edit landed first), then submits
     * the changes as one `setInstanceTransforms` under that guard. No changes
     * submit nothing; an edit that changes nothing leaves history alone.
     */
    private fun <T> place(plan: (ProjectSession, WorkspaceBed) -> Planned<T>): CompletableFuture<T> =
        query().thenCompose { (state, _) ->
            inspect { session ->
                session.snapshot().use { snapshot ->
                    if (snapshot.revision() != state.guard.revision) throw ProjectFailure("The project changed meanwhile; try again.")
                    plan(session, snapshot.workspaceBed(view.activePlate?.id))
                }
            }.thenCompose { planned ->
                if (planned.changes.isEmpty()) return@thenCompose CompletableFuture.completedFuture(planned.report)
                val command = ProjectIntents.Command.SetInstanceTransforms(ProjectIntents.SetInstanceTransforms(planned.changes, units(planned.gesture)))
                outcome(actor.submit(ProjectIntents.SessionOperation.Execute(ProjectIntents.GuardedIntent(state.guard, ProjectIntents.Intent(1, command)))))
                    .thenCompose { result -> query().handle { _, _ -> result } }
                    .thenApply { result ->
                        val completed = result as? ProjectOutcome.Completed ?: throw failure(result, null)
                        when (val reply = completed.reply.result) {
                            is ProjectIntents.SessionResult.Acknowledged, is ProjectIntents.SessionResult.ReceiptUnavailable -> planned.report
                            is ProjectIntents.SessionResult.Error -> throw ProjectFailure(
                                when (reply.value) {
                                    ProjectIntents.SessionError.Stale -> "The project changed meanwhile; try again."
                                    ProjectIntents.SessionError.Busy -> "The project is busy; try again when the current operation finishes."
                                    ProjectIntents.SessionError.ResourceLimit -> "The project is too large for this device."
                                    else -> "The project refused the change."
                                },
                            )
                            else -> throw ProjectFailure("Unexpected answer from the project.")
                        }
                    }
            }
        }

    /** The core's plan for [request], or its refusal in the browser's words. */
    private fun planned(session: ProjectSession, request: ProjectIntents.PlacementRequest): ProjectIntents.PlacementPlan =
        when (val reply = session.planPlacement(request)) {
            is ProjectIntents.PlacementReply.Plan -> reply.value
            is ProjectIntents.PlacementReply.Refused -> throw ProjectFailure(text(reply.value.message))
        }

    private fun ids(instanceIds: List<String>) = instanceIds.map(::units)

    private fun <T> placement(gesture: () -> String, request: (WorkspaceBed) -> ProjectIntents.PlacementRequest, report: (ProjectIntents.PlacementPlan) -> T) =
        place { session, bed -> planned(session, request(bed)).let { Planned(it.changes, gesture(), report(it)) } }

    /**
     * "Drop to bed": each instance moved down (or up) until its lowest model
     * point rests on the bed, as one entry; answers each instance's lowest point
     * before and its move.
     */
    fun dropToBed(instanceIds: List<String>): CompletableFuture<List<ProjectIntents.PlacementDrop>> =
        placement({ PlacementGestures.batch(transformSequence.incrementAndGet()) }, {
            ProjectIntents.PlacementRequest.DropToBed(ProjectIntents.PlacementSelection(ids(instanceIds)))
        }) { it.drops }

    /** "Mirror" on one axis: each instance across its own centre, its scale on that axis negated (the browser's `mirrorInstances`). */
    fun mirror(instanceIds: List<String>, axis: ProjectIntents.PlacementAxis): CompletableFuture<Unit> =
        placement({ PlacementGestures.mirror(axis) }, {
            ProjectIntents.PlacementRequest.Mirror(ProjectIntents.PlacementMirror(ids(instanceIds), axis))
        }) { }

    /** "Reset rotation", "Reset scale" or both. */
    fun resetTransforms(instanceIds: List<String>, target: TransformReset): CompletableFuture<Unit> =
        placement({ target.gesture }, {
            val selection = ProjectIntents.PlacementSelection(ids(instanceIds))
            when (target) {
                TransformReset.ROTATION -> ProjectIntents.PlacementRequest.ResetRotation(selection)
                TransformReset.SCALE -> ProjectIntents.PlacementRequest.ResetScale(selection)
                TransformReset.BOTH -> ProjectIntents.PlacementRequest.ResetTransform(selection)
            }
        }) { }

    /** "Center on plate": the selection's bounds centred on the project's printable area ([WorkspaceBed.areaMm]). */
    fun centerOnPlate(instanceIds: List<String>): CompletableFuture<Unit> =
        placement({ PlacementGestures.CENTER }, { bed ->
            ProjectIntents.PlacementRequest.CenterOnPlate(ProjectIntents.PlacementCenter(ids(instanceIds), bed.areaMm.wire()))
        }) { }

    /**
     * "Scale to fit the build volume" ([WorkspaceBed.volumeMm]: the printable
     * box the slice preflight checks), centred on it and resting on the bed;
     * answers how many instances changed (0 when the selection already fills
     * it, committing nothing). A project that states no printable height is
     * refused in the browser's words.
     */
    fun scaleToFit(instanceIds: List<String>): CompletableFuture<Int> =
        placement({ PlacementGestures.SCALE_TO_FIT }, { bed ->
            val volume = bed.volumeMm ?: throw ProjectFailure(PlacementGestures.NO_PRINTABLE_HEIGHT)
            ProjectIntents.PlacementRequest.ScaleToFit(ProjectIntents.PlacementScaleToFit(ids(instanceIds), volume.wire()))
        }) { it.changes.size }

    /** "Lay on face": the instance turned so the face with [localNormal] (in its own frame) rests on the bed. */
    fun layOnFace(instanceId: String, localNormal: List<Double>): CompletableFuture<Unit> =
        placement({ PlacementGestures.LAY_ON_FACE }, {
            ProjectIntents.PlacementRequest.LayOnFace(ProjectIntents.PlacementLayOnFace(units(instanceId), localNormal))
        }) { }

    /** "Lay on face" by a picked facet: facet [triangle] of volume [volumeId]'s mesh rests on the bed. */
    fun layOnFacet(instanceId: String, volumeId: String, triangle: Long): CompletableFuture<Unit> =
        placement({ PlacementGestures.LAY_ON_FACE }, {
            ProjectIntents.PlacementRequest.LayOnFacet(ProjectIntents.PlacementLayOnFacet(units(instanceId), units(volumeId), triangle))
        }) { }

    /** "Auto-orient": each instance rotated to minimize 45-degree overhangs and maximize flat bed contact area, resting on the bed. */
    fun autoOrient(instanceIds: List<String>): CompletableFuture<Unit> =
        placement({ PlacementGestures.AUTO_ORIENT }, {
            ProjectIntents.PlacementRequest.AutoOrient(ProjectIntents.PlacementSelection(ids(instanceIds)))
        }) { }

    /**
     * "Arrange" plate [plateId] in the project's printable area ([WorkspaceBed.areaMm]), keeping its wipe tower
     * clear, as one entry; answers the arrangement (what moved, what did not
     * fit, what stayed). An arrangement that moves nothing commits nothing.
     */
    fun arrangePlate(plateId: String): CompletableFuture<ProjectIntents.Arrangement> = place { session, _ -> arrangement(session, plateId) }

    /** The arrangement of plate [plateId] on its own bed, its tower kept clear, as one planned edit. */
    private fun arrangement(session: ProjectSession, plateId: String): Planned<ProjectIntents.Arrangement> {
        val bed = session.snapshot().use { it.workspaceBed(plateId) }
        // An edge JSON cannot carry (an infinite tower width) is not a rectangle: the core
        // refuses an inverted one with the browser's own words, as it refuses that edge.
        val exclusions = listOfNotNull(bed.keepOut).map { keep ->
            if (listOf(keep.minX, keep.minY, keep.maxX, keep.maxY).all(Double::isFinite)) ProjectIntents.ArrangeRegion(keep.minX, keep.minY, keep.maxX, keep.maxY)
            else ProjectIntents.ArrangeRegion(1.0, 1.0, 0.0, 0.0)
        }
        val absent = ProjectIntents.OptionalFinite.Absent(ProjectIntents.Empty)
        val request = ProjectIntents.ArrangeRequest(
            units(plateId),
            ProjectIntents.ArrangeConstraintsInput(
                bed.areaMm.wire(), absent, absent, exclusions, emptyList(),
                ProjectIntents.OptionalVolumeRoleNames.Absent(ProjectIntents.Empty),
            ),
        )
        return when (val reply = session.planArrangement(request)) {
            is ProjectIntents.ArrangeReply.Arrangement -> Planned(
                reply.value.placements.map { ProjectIntents.InstanceTransform(it.instanceId, it.transform) },
                PlacementGestures.arrange(plateId),
                reply.value,
            )
            is ProjectIntents.ArrangeReply.Refused -> throw ProjectFailure(text(reply.value.message))
        }
    }

    // ---- The Edit menu's placement actions: the browser's, on the selection the authority holds ----
    // OrcaWorkspace reads its targets as an action runs: the selected instances
    // (`selectedInstanceIdsForTransform`) — for centre and scale to fit the active plate's when
    // none is selected —, the primary and the selection on its plate for drop to bed
    // (`captureSelectedInstanceOrigins`), the active plate for arrange. These read them on the
    // actor's authority with the state the plan is made from; nothing to act on submits nothing
    // and answers null.

    /** Nothing to plan: no changes, nothing submitted, null answered. */
    private fun <T> nothing() = Planned<T?>(emptyList(), "", null)

    /** The selected instances, in selection order (the browser's `selectedInstanceIdsForTransform`). */
    private fun selectedInstances(session: ProjectSession): List<String> =
        whole(session).refs.mapNotNull { (it as? ProjectIntents.SelectionEntity.Instance)?.value?.let(::text) }.distinct()

    /** [selectedInstances], or the active plate's instances in project order when none is selected. */
    private fun selectedOrPlate(session: ProjectSession): List<String> = selectedInstances(session).ifEmpty {
        session.snapshot().use { snapshot ->
            snapshot.query().use { root ->
                ProjectFacts.plates(root).firstOrNull { it.active }?.let { plate -> ProjectFacts.instances(root, plate.id).map { it.id } }.orEmpty()
            }
        }
    }

    /** Mirror on X, Y or Z (`mirror_x`…) of the selected instances; answers how many, null with none selected. */
    fun mirrorSelected(axis: ProjectIntents.PlacementAxis): CompletableFuture<Int?> = place { session, _ ->
        val ids = selectedInstances(session)
        if (ids.isEmpty()) return@place nothing()
        val plan = planned(session, ProjectIntents.PlacementRequest.Mirror(ProjectIntents.PlacementMirror(ids(ids), axis)))
        Planned(plan.changes, PlacementGestures.mirror(axis), ids.size)
    }

    /** Reset Rotation or Reset Scale (`reset_rotation`, `reset_scale`) of the selected instances; answers how many. */
    fun resetSelected(target: TransformReset): CompletableFuture<Int?> = place { session, _ ->
        val ids = selectedInstances(session)
        if (ids.isEmpty()) return@place nothing()
        val selection = ProjectIntents.PlacementSelection(ids(ids))
        val request = when (target) {
            TransformReset.ROTATION -> ProjectIntents.PlacementRequest.ResetRotation(selection)
            TransformReset.SCALE -> ProjectIntents.PlacementRequest.ResetScale(selection)
            TransformReset.BOTH -> ProjectIntents.PlacementRequest.ResetTransform(selection)
        }
        Planned(planned(session, request).changes, target.gesture, ids.size)
    }

    /** Centre on Plate (`center_on_plate`): the selection, or the active plate's models; answers how many. */
    fun centerSelectedOnPlate(): CompletableFuture<Int?> = place { session, bed ->
        val ids = selectedOrPlate(session)
        if (ids.isEmpty()) return@place nothing()
        val plan = planned(session, ProjectIntents.PlacementRequest.CenterOnPlate(ProjectIntents.PlacementCenter(ids(ids), bed.areaMm.wire())))
        Planned(plan.changes, PlacementGestures.CENTER, ids.size)
    }

    /**
     * Scale to build volume (`scale_to_fit_volume`): the selection, or the
     * active plate's models; answers how many changed (0 when they already
     * fill it). A project stating no printable height is refused in the
     * browser's words.
     */
    fun scaleSelectedToFit(): CompletableFuture<Int?> = place { session, bed ->
        val ids = selectedOrPlate(session)
        if (ids.isEmpty()) return@place nothing()
        val volume = bed.volumeMm ?: throw ProjectFailure(PlacementGestures.NO_PRINTABLE_HEIGHT)
        val plan = planned(session, ProjectIntents.PlacementRequest.ScaleToFit(ProjectIntents.PlacementScaleToFit(ids(ids), volume.wire())))
        Planned(plan.changes, PlacementGestures.SCALE_TO_FIT, plan.changes.size)
    }

    /**
     * Drop to bed (`drop_to_bed`): the primary instance and the selection on
     * its plate; answers each one's lowest point and move, null without a
     * selected instance.
     */
    fun dropSelectedToBed(): CompletableFuture<List<ProjectIntents.PlacementDrop>?> = place { session, _ ->
        val selection = whole(session)
        val origins = session.snapshot().use { snapshot -> snapshot.query().use { ProjectInspection.origins(it, selection.refs, selection.primary) } }
            ?: return@place nothing()
        val plan = planned(session, ProjectIntents.PlacementRequest.DropToBed(ProjectIntents.PlacementSelection(origins.origins.map { it.instanceId })))
        Planned(plan.changes, PlacementGestures.batch(transformSequence.incrementAndGet()), plan.drops)
    }

    /**
     * Auto-orient (`tool_face_detector`): rotates the selected instances to
     * minimize 45-degree overhangs and maximize flat bed contact area, resting
     * on the bed; answers how many, null without a selected instance.
     */
    fun autoOrientSelected(): CompletableFuture<Int?> = place { session, _ ->
        val ids = selectedInstances(session)
        if (ids.isEmpty()) return@place nothing()
        val plan = planned(session, ProjectIntents.PlacementRequest.AutoOrient(ProjectIntents.PlacementSelection(ids(ids))))
        Planned(plan.changes, PlacementGestures.AUTO_ORIENT, ids.size)
    }

    /** Auto-arrange Plate (`arrange_all`): the active plate on its bed; null when the project has none. */
    fun arrangeActivePlate(): CompletableFuture<ProjectIntents.Arrangement?> = place { session, _ ->
        val plate = session.snapshot().use { snapshot -> snapshot.query().use { root -> ProjectFacts.plates(root).firstOrNull { it.active } } }
            ?: return@place nothing()
        arrangement(session, plate.id).let { Planned(it.changes, it.gesture, it.report) }
    }

    // ---- The transform inspector ----

    /**
     * An edit of the inspector's [tool] fields — the X, Y and Z [texts] as
     * typed — as the browser's Tool Settings panel applies one (`main.ts`
     * `onTransformChange` → `OrcaWorkspace.setSelectedModelPosition`,
     * `Rotation` or `Scale`): [TransformFields.edit] over the primary instance
     * and the selection on its plate, read on the authority, then one
     * `setInstanceTransform` (one instance) or `setInstanceTransforms` under
     * that state's guard — "Transform instance" or "Transform n instances".
     * The browser gives a field edit no gesture of its own: it draws
     * `single:<n>` or `batch:<n>` from the workspace's transform sequence, so
     * every edit is its own undo entry and repeated edits never coalesce; an
     * edit that changes nothing records nothing. A refused edit (a zero
     * scale, a non-finite value, a zero rotation) fails in the browser's
     * words. Answers how many instances it changed, or null without a
     * selected instance.
     */
    fun editTransform(tool: TransformTool, texts: List<String>): CompletableFuture<Int?> = later {
        require(texts.size == 3) { "A transform tool has three fields" }
        edit { session, snapshot ->
            val selection = whole(session)
            val origins = snapshot.query().use { ProjectInspection.origins(it, selection.refs, selection.primary) } ?: return@edit null
            when (val fields = TransformFields.edit(tool, texts, origins.origins, origins.primary)) {
                is TransformFieldEdit.Refused -> throw ProjectFailure(fields.message)
                is TransformFieldEdit.Changes -> {
                    val sequence = transformSequence.incrementAndGet()
                    val command = fields.changes.singleOrNull()?.let { change ->
                        ProjectIntents.Command.SetInstanceTransform(
                            ProjectIntents.SetInstanceTransform(change.instanceId, change.transform, units(PlacementGestures.single(sequence))),
                        )
                    } ?: ProjectIntents.Command.SetInstanceTransforms(
                        ProjectIntents.SetInstanceTransforms(fields.changes, units(PlacementGestures.batch(sequence))),
                    )
                    Edit(listOf(command), fields.changes.size)
                }
            }
        }
    }

    // ---- The Workspace's transform gizmo ----

    /**
     * Where the transform gizmo stands for the selection now (the browser's
     * `syncTransformProxy`), read on the authority: the primary instance's own
     * pose, or the centre of the selection's bounds, with the origins a drag
     * carries — [TransformProxy.None] without a primary instance.
     */
    fun transformProxy(): CompletableFuture<TransformProxy> = outcome(
        actor.inspect { session ->
            val selection = whole(session)
            val primary = (selection.primary as? ProjectIntents.SelectionEntity.Instance)?.value?.let(::text)
            TransformGizmo.proxy(session, primary, selection.instances.toList())
        },
    ).thenApply { result ->
        ((result as? ProjectOutcome.Inspected) ?: throw failure(result, null)).result.getOrThrow() as TransformProxy
    }

    /**
     * A new drag of the gizmo's handles: its edits share the gesture
     * `transform-controls:<n>`, drawn from the workspace's transform sequence
     * as the browser draws it when a drag begins, so the history keeps the
     * whole drag as one step.
     */
    fun transformGesture(): TransformGesture = TransformGesture("transform-controls:${transformSequence.incrementAndGet()}")

    /**
     * One drag's transform edits (the browser's `AsyncTransformGesture`): at
     * most one edit in flight and the latest pose waiting behind it, each
     * `setInstanceTransform` (one instance) or `setInstanceTransforms` under
     * [id], so consecutive steps coalesce into one "Transform instance" (or
     * "Transform n instances") step. A failed edit stops the gesture and is
     * not retried; [cancel] drops the waiting pose without undoing the steps
     * already made. Each step is planned against the state it applies to,
     * where the browser carries one guard from step to step: the app's
     * project has no other editor while a finger drags.
     */
    inner class TransformGesture internal constructor(val id: String) {
        private val lock = Any()
        private var latest: List<ProjectIntents.InstanceTransform>? = null
        private var running = false
        private var accepting = true
        private var failure: Throwable? = null
        private val settled = CompletableFuture<Unit>()

        /** Submits [changes] now, or after the edit in flight in place of any pose still waiting. */
        fun update(changes: List<ProjectIntents.InstanceTransform>) {
            synchronized(lock) {
                if (!accepting) return
                latest = changes
                if (!running) drain()
            }
        }

        /** No more poses: completes once the last one is applied, or fails with the edit that failed. */
        fun finish(): CompletableFuture<Unit> {
            synchronized(lock) {
                accepting = false
                if (!running) settle()
            }
            return settled
        }

        /** Stops the gesture: the waiting pose is dropped; the steps already made stay. */
        fun cancel() {
            synchronized(lock) {
                accepting = false
                latest = null
                if (!running) settle()
            }
        }

        private fun drain() {
            val next = latest
            if (next == null) {
                running = false
                if (!accepting) settle()
                return
            }
            latest = null
            running = true
            submit(next).whenComplete { _, error ->
                synchronized(lock) {
                    if (error != null) {
                        failure = error
                        accepting = false
                        latest = null
                    }
                    drain()
                }
            }
        }

        private fun settle() {
            failure?.let(settled::completeExceptionally) ?: settled.complete(Unit)
        }

        private fun submit(changes: List<ProjectIntents.InstanceTransform>): CompletableFuture<Int?> = edit { _, _ ->
            val command = changes.singleOrNull()?.let { change ->
                ProjectIntents.Command.SetInstanceTransform(ProjectIntents.SetInstanceTransform(change.instanceId, change.transform, units(id)))
            } ?: ProjectIntents.Command.SetInstanceTransforms(ProjectIntents.SetInstanceTransforms(changes, units(id)))
            Edit(listOf(command), changes.size)
        }
    }

    private fun step(undo: Boolean): CompletableFuture<Unit> = query().thenCompose { (state, _) ->
        val operation = if (undo) ProjectIntents.SessionOperation.Undo(state.guard) else ProjectIntents.SessionOperation.Redo(state.guard)
        outcome(actor.submit(operation))
    }.thenCompose { result -> query().handle { _, _ -> result } }.thenApply { result ->
        if (result is ProjectOutcome.Completed) Unit else throw failure(result, null)
    }

    fun undo(): CompletableFuture<Unit> = step(true)
    fun redo(): CompletableFuture<Unit> = step(false)

    // ---- Selection: the browser's SelectionStore, set on the authority ----

    private fun entityText(entity: ProjectIntents.SelectionEntity): String? = when (entity) {
        is ProjectIntents.SelectionEntity.Project -> null
        is ProjectIntents.SelectionEntity.Plate -> text(entity.value)
        is ProjectIntents.SelectionEntity.Object -> text(entity.value)
        is ProjectIntents.SelectionEntity.Volume -> text(entity.value)
        is ProjectIntents.SelectionEntity.Instance -> text(entity.value)
        is ProjectIntents.SelectionEntity.LayerRange -> text(entity.value)
        is ProjectIntents.SelectionEntity.Filament -> text(entity.value)
    }

    private fun selectionEntity(entity: ProjectIntents.ObjectTreeEntity): ProjectIntents.SelectionEntity = when (entity) {
        is ProjectIntents.ObjectTreeEntity.Plate -> ProjectIntents.SelectionEntity.Plate(entity.value)
        is ProjectIntents.ObjectTreeEntity.Object -> ProjectIntents.SelectionEntity.Object(entity.value)
        is ProjectIntents.ObjectTreeEntity.Volume -> ProjectIntents.SelectionEntity.Volume(entity.value)
        is ProjectIntents.ObjectTreeEntity.Instance -> ProjectIntents.SelectionEntity.Instance(entity.value)
        is ProjectIntents.ObjectTreeEntity.LayerRange -> ProjectIntents.SelectionEntity.LayerRange(entity.value)
    }

    /** The session's whole selection now (on the authority). */
    internal fun whole(session: ProjectSession): ProjectSelectionView = session.selection().use { selectionView(it, Long.MAX_VALUE) }

    private fun selected(request: ProjectRequest): CompletableFuture<Boolean> = outcome(request).thenApply { result ->
        when (result) {
            is ProjectOutcome.Selected -> result.changed
            ProjectOutcome.NothingToDo -> false
            else -> throw failure(result, null)
        }
    }

    /** Opens the tree down to an object's instances, so a selected instance's row shows. */
    private fun reveal(objectId: String) = synchronized(showing) {
        opened += "object:$objectId"
        opened += "instance-group:$objectId"
    }

    /**
     * A click on a model in the Workspace (the browser's `selectModel`):
     * selects instance [instanceId] alone, or — [extend], Shift/Ctrl/Meta —
     * toggles it among the selected instances (other kinds of ref dropped),
     * the last one primary. The tree opens down to a newly selected instance.
     * An instance the project no longer has selects nothing. Completes true
     * when the selection changed.
     */
    fun selectInstance(instanceId: String, extend: Boolean = false): CompletableFuture<Boolean> = selected(actor.select { session ->
        val facts = session.snapshot().use { snapshot -> snapshot.query().use { ProjectFacts.instance(it, instanceId) } } ?: return@select null
        val target = ProjectIntents.SelectionEntity.Instance(units(instanceId))
        val choice = if (!extend) ProjectSelectionChoice(listOf(target)) else {
            val instances = whole(session).refs.filterIsInstance<ProjectIntents.SelectionEntity.Instance>()
            val next = if (target in instances) instances - target else instances + target
            ProjectSelectionChoice(next, next.lastOrNull())
        }
        if (target in choice.refs) reveal(facts.objectId)
        choice
    }).thenApply { changed -> reread(); changed }

    /**
     * Activates a tree row as the browser's Objects panel does
     * (`objectTreeSelectionRequest`, resolved by the core): [mode] Replace
     * selects the row's entity, Toggle adds or removes it, Range selects the
     * visible rows from the last activated one. A row that selects nothing
     * (a group) changes nothing.
     */
    fun selectRow(key: String, mode: ProjectRowSelection = ProjectRowSelection.Replace): CompletableFuture<Boolean> =
        selected(actor.select { session ->
            val current = whole(session)
            session.snapshot().use { snapshot ->
                val (expansion, from) = synchronized(showing) { expansion(snapshot) to anchor }
                // Replace and Range never read the selection; Toggle is applied below to the whole of it.
                val request = treeRequest(
                    expansion, emptyList(), null,
                    ProjectIntents.ObjectTreeOperation.Select(
                        ProjectIntents.ObjectTreeSelect(
                            units(key),
                            if (mode == ProjectRowSelection.Range) mode else ProjectRowSelection.Replace,
                            from?.let { ProjectIntents.OptionalText.Value(units(it)) } ?: ProjectIntents.OptionalText.Absent(ProjectIntents.Empty),
                        ),
                    ),
                )
                val reply = (snapshot.objectTree(request) as? ProjectIntents.ObjectTreeReply.Selected)?.value ?: return@select null
                val primary = (reply.primary as? ProjectIntents.OptionalObjectTreeEntity.Value)?.value?.let(::selectionEntity)
                val refs = reply.refs.map(::selectionEntity)
                synchronized(showing) {
                    anchor = when (mode) {
                        ProjectRowSelection.Range -> (reply.anchorKey as? ProjectIntents.OptionalText.Value)?.value?.let(::text)
                        else -> key
                    }
                }
                if (mode != ProjectRowSelection.Toggle || primary == null) return@select ProjectSelectionChoice(refs, primary)
                // `resolveObjectTreeSelection`'s toggle: the primary stays unless it is the one removed.
                if (primary in current.refs) {
                    val next = current.refs - primary
                    ProjectSelectionChoice(next, current.primary?.takeIf { it in next } ?: next.lastOrNull())
                } else {
                    ProjectSelectionChoice(current.refs + primary, primary)
                }
            }
        })

    /** Opens or closes a tree row (plates start open, everything else closed). */
    fun toggleRow(key: String) {
        synchronized(showing) {
            if (key.startsWith("plate:")) {
                if (!closedPlates.remove(key)) closedPlates += key
            } else if (!opened.remove(key)) {
                opened += key
            }
        }
        reread()
    }

    /** Select All (`edit_select_all`): every instance on the active plate, the last primary; none clears. */
    fun selectAll(): CompletableFuture<Boolean> = selected(actor.select { session ->
        session.snapshot().use { snapshot ->
            snapshot.query().use { root ->
                val plate = ProjectFacts.plates(root).firstOrNull { it.active }
                val refs = plate?.let { ProjectFacts.instances(root, it.id) }.orEmpty().map { ProjectIntents.SelectionEntity.Instance(units(it.id)) }
                ProjectSelectionChoice(refs)
            }
        }
    })

    /** Deselect All (`edit_deselect_all`, Escape). */
    fun deselectAll(): CompletableFuture<Boolean> = selected(actor.select { ProjectSelectionChoice(emptyList(), null) })

    // ---- Edits: one guarded intent per undoable step, with the core's history label ----

    /** What an edit's plan chose: its commands (one step, a labelled batch, or each its own step) and what it answers. */
    private class Edit<T>(
        val commands: List<ProjectIntents.Command>,
        val result: T,
        val label: String? = null,
        val separate: Boolean = false,
        /** One command as a labelled transaction, as the browser submits some single edits. */
        val transaction: Boolean = false,
    )

    /** The guard of [snapshot] in [session]: what a query would answer for that state. */
    internal fun guardOf(session: ProjectSession, snapshot: ProjectSnapshot): ProjectIntents.SessionGuard {
        val id = ArrayList<Int>(snapshot.idLength().toInt())
        while (id.size < snapshot.idLength()) {
            val chunk = snapshot.id(id.size.toLong(), minOf(ProjectHost.MAX_TEXT_CHUNK_UNITS.toLong(), snapshot.idLength() - id.size))
            check(chunk.isNotEmpty()) { "invalid_projection" }
            chunk.forEach { id += it.code }
        }
        return ProjectIntents.SessionGuard(id, snapshot.revision(), units(snapshot.hash()), units(session.assetFingerprint()), session.historyRevision())
    }

    internal fun refusedBy(error: ProjectIntents.SessionError) = ProjectFailure(
        when (error) {
            ProjectIntents.SessionError.Stale -> "The project changed meanwhile; try again."
            ProjectIntents.SessionError.Busy -> "The project is busy; try again when the current operation finishes."
            ProjectIntents.SessionError.ResourceLimit -> "The project is too large for this device."
            ProjectIntents.SessionError.CommandFailed -> "The project refused that change."
            ProjectIntents.SessionError.Disposed, ProjectIntents.SessionError.NotReady -> "The project is not open."
            else -> "Unexpected answer from the project."
        },
    )

    /** One operation's acknowledgement, or why it changed nothing; a committed step without a receipt answers null. */
    internal fun submitted(operation: ProjectIntents.SessionOperation): CompletableFuture<ProjectIntents.SessionAcknowledgement?> =
        outcome(actor.submit(operation)).thenApply { result ->
            val completed = result as? ProjectOutcome.Completed ?: throw failure(result, null)
            when (val reply = completed.reply.result) {
                is ProjectIntents.SessionResult.Acknowledged -> reply.value
                is ProjectIntents.SessionResult.ReceiptUnavailable -> null
                is ProjectIntents.SessionResult.Error -> throw refusedBy(reply.value)
                else -> throw failure(result, null)
            }
        }

    /** [future], once the view's history caught up with it either way. */
    internal fun <T> refreshed(future: CompletableFuture<T>): CompletableFuture<T> =
        future.handle { value, error -> value to error }.thenCompose { (value, error) ->
            query().handle { _, _ -> if (error != null) throw (error as? java.util.concurrent.CompletionException)?.cause ?: error else value }
        }

    /** Runs [edit]'s commands under [guard]: one step, a labelled batch (chunked at 64 commands if needed), or each its own step chained on the last one's receipt. */
    private fun <T> commit(guard: ProjectIntents.SessionGuard, edit: Edit<T>): CompletableFuture<T> {
        fun intent(command: ProjectIntents.Command) = ProjectIntents.Intent(ProjectIntents.VERSION, command)
        if (!edit.separate) {
            if (edit.commands.size == 1 && !edit.transaction) {
                val operation = ProjectIntents.SessionOperation.Execute(ProjectIntents.GuardedIntent(guard, intent(edit.commands.single())))
                return submitted(operation).thenApply { edit.result }
            }
            val label = units(checkNotNull(edit.label))
            val chunks = edit.commands.chunked(64)
            fun nextChunk(index: Int, at: ProjectIntents.SessionGuard): CompletableFuture<T> {
                val operation = ProjectIntents.SessionOperation.Transaction(
                    ProjectIntents.GuardedBatch(at, ProjectIntents.Batch(ProjectIntents.VERSION, label, chunks[index])),
                )
                return submitted(operation).thenCompose { receipt ->
                    if (index + 1 >= chunks.size) CompletableFuture.completedFuture(edit.result)
                    else {
                        val nextGuard = receipt?.guard ?: throw ProjectFailure("The remaining edits could not complete.")
                        nextChunk(index + 1, nextGuard)
                    }
                }
            }
            return nextChunk(0, guard)
        }
        // The browser's per-instance printability: each its own entry, the next under the last one's receipt.
        fun from(index: Int, at: ProjectIntents.SessionGuard): CompletableFuture<T> {
            if (index == edit.commands.size) return CompletableFuture.completedFuture(edit.result)
            return submitted(ProjectIntents.SessionOperation.Execute(ProjectIntents.GuardedIntent(at, intent(edit.commands[index]))))
                .handle { receipt, error -> receipt to error }
                .thenCompose { (receipt, error) ->
                    val cause = (error as? java.util.concurrent.CompletionException)?.cause ?: error
                    when {
                        cause == null && receipt != null -> from(index + 1, receipt.guard)
                        index == 0 && cause != null -> throw cause
                        else -> {
                            // Committed steps stay; the receipt-less one committed too.
                            val done = index + if (cause == null) 1 else 0
                            if (done == edit.commands.size) CompletableFuture.completedFuture(edit.result)
                            else throw ProjectFailure("Printability changed on $done model(s) before interruption. ${cause?.message ?: "The remaining edits could not complete."}")
                        }
                    }
                }
        }
        return from(0, guard)
    }

    /**
     * An edit planned on the authority from the state and selection it reads
     * there — as the browser's controller reads its state, captures the
     * guard and builds the intent in one turn — and executed under that very
     * state's guard: a change in between refuses it as stale. A plan that
     * finds nothing to do answers null; a plan's own [ProjectFailure] (the
     * browser's refusal, such as deleting the last plate) is the answer.
     */
    private fun <T> edit(plan: (ProjectSession, ProjectSnapshot) -> Edit<T>?): CompletableFuture<T?> = refreshed(
        outcome(actor.inspect { session -> session.snapshot().use { snapshot -> plan(session, snapshot)?.let { it to guardOf(session, snapshot) } } })
            .thenCompose { result ->
                @Suppress("UNCHECKED_CAST")
                val planned = ((result as? ProjectOutcome.Inspected) ?: throw failure(result, null)).result.getOrThrow() as Pair<Edit<T>, ProjectIntents.SessionGuard>?
                if (planned == null) CompletableFuture.completedFuture(null) else commit(planned.second, planned.first)
            },
    )

    /** One intent under the session's current guard, as one undoable step with the core's history label. */
    fun execute(command: ProjectIntents.Command): CompletableFuture<Unit> = refreshed(
        query().thenCompose { (state, _) ->
            submitted(ProjectIntents.SessionOperation.Execute(ProjectIntents.GuardedIntent(state.guard, ProjectIntents.Intent(ProjectIntents.VERSION, command))))
        }.thenApply { },
    )

    /** Several intents under the session's current guard, applied atomically as one undoable step labelled [label]. */
    fun transaction(label: String, commands: List<ProjectIntents.Command>): CompletableFuture<Unit> = refreshed(
        query().thenCompose { (state, _) ->
            submitted(
                ProjectIntents.SessionOperation.Transaction(
                    ProjectIntents.GuardedBatch(state.guard, ProjectIntents.Batch(ProjectIntents.VERSION, units(label), commands)),
                ),
            )
        }.thenApply { },
    )

    /** Adopts reported printer slots as loaded physical filaments (`sync-physical-filaments-from-printer`). */
    fun syncPhysicalFilaments(
        slots: List<ProjectIntents.PrinterSlot>,
        newFilamentIds: List<String> = List(slots.size) { UUID.randomUUID().toString() },
    ): CompletableFuture<Unit> = execute(
        ProjectIntents.Command.SyncPhysicalFilaments(
            ProjectIntents.SyncPhysicalFilaments(
                slots,
                ProjectIntents.OptionalIds.Value(newFilamentIds.map(::units)),
            ),
        ),
    )

    /** Recreates model colors using physical filaments and/or synthesized Full-Spectrum recipes (`recreate-model-colors`). */
    fun recreateModelColors(command: ProjectIntents.RecreateModelColors): CompletableFuture<Unit> = execute(
        ProjectIntents.Command.RecreateModelColors(command),
    )

    private fun instanceOf(snapshot: ProjectSnapshot, id: String): InstanceFacts =
        snapshot.query().use { ProjectFacts.instance(it, id) } ?: throw ProjectFailure("Unknown instance $id")

    private fun platesOf(snapshot: ProjectSnapshot): List<PlateFacts> = snapshot.query().use(ProjectFacts::plates)

    private fun plateOf(snapshot: ProjectSnapshot, id: String): PlateFacts =
        platesOf(snapshot).firstOrNull { it.id == id } ?: throw ProjectFailure("Unknown plate $id")

    /**
     * Delete Selected (`edit_delete_selected`, `delete_models`, the Delete key):
     * removes every selected object and every selected instance (upgrading to
     * `DeleteObject` whenever all instances of an object are selected so no
     * object is left without placements). Single deletions run as one command
     * ("Delete object" / "Delete instance"); multi-selections run as one atomic
     * undoable transaction ("Delete selected models"). Answers what was deleted,
     * or null when no object or instance is selected.
     */
    fun deleteSelected(): CompletableFuture<ProjectDeletion?> = edit { session, snapshot ->
        val selection = whole(session)
        val selectedObjects = LinkedHashSet<String>()
        val selectedInstances = LinkedHashSet<String>()
        for (ref in selection.refs) {
            when (ref) {
                is ProjectIntents.SelectionEntity.Object -> selectedObjects += text(ref.value)
                is ProjectIntents.SelectionEntity.Instance -> selectedInstances += text(ref.value)
                else -> {}
            }
        }
        if (selectedObjects.isEmpty() && selectedInstances.isEmpty()) return@edit null

        val allInstances = snapshot.query().use { root -> ProjectFacts.instances(root) }
        val instancesById = allInstances.associateBy { it.id }
        val existingObjects = snapshot.query().use { root -> ProjectFacts.objects(root).mapTo(HashSet()) { it.id } }

        val commands = ArrayList<ProjectIntents.Command>()
        val deletedObjects = LinkedHashSet<String>()

        for (objectId in selectedObjects) {
            if (objectId in existingObjects && deletedObjects.add(objectId)) {
                commands += ProjectIntents.Command.DeleteObject(ProjectIntents.DeleteObject(units(objectId)))
            }
        }

        val instancesByObject = LinkedHashMap<String, MutableList<String>>()
        for (instanceId in selectedInstances) {
            val facts = instancesById[instanceId] ?: continue
            if (facts.objectId in deletedObjects) continue
            instancesByObject.getOrPut(facts.objectId) { ArrayList() }.add(instanceId)
        }

        for ((objectId, instanceIds) in instancesByObject) {
            val totalForObject = instancesById[instanceIds.first()]?.objectInstances ?: 0
            if (instanceIds.size >= totalForObject) {
                if (deletedObjects.add(objectId)) {
                    commands += ProjectIntents.Command.DeleteObject(ProjectIntents.DeleteObject(units(objectId)))
                }
            } else {
                for (instanceId in instanceIds) {
                    commands += ProjectIntents.Command.DeleteInstance(ProjectIntents.DeleteInstance(units(instanceId)))
                }
            }
        }

        if (commands.isEmpty()) return@edit null
        val kind = if (deletedObjects.isNotEmpty()) ProjectDeletion.OBJECT else ProjectDeletion.INSTANCE
        Edit(
            commands = commands,
            result = kind,
            label = if (commands.size > 1) "Delete selected models" else null,
        )
    }

    /** Deletes only the primary selected instance (used by Cut, matching `cutSelectedObject`). */
    private fun deletePrimaryInstance(): CompletableFuture<ProjectDeletion?> = edit { session, snapshot ->
        val primary = whole(session).primary as? ProjectIntents.SelectionEntity.Instance ?: return@edit null
        val facts = instanceOf(snapshot, text(primary.value))
        if (facts.objectInstances == 1) {
            Edit(listOf(ProjectIntents.Command.DeleteObject(ProjectIntents.DeleteObject(units(facts.objectId)))), ProjectDeletion.OBJECT)
        } else {
            Edit(listOf(ProjectIntents.Command.DeleteInstance(ProjectIntents.DeleteInstance(primary.value))), ProjectDeletion.INSTANCE)
        }
    }

    /** Delete All (`edit_delete_all`): every model on the active plate as one step; answers how many objects, or null when none. */
    fun deleteAll(): CompletableFuture<Int?> = edit { _, snapshot ->
        val plate = platesOf(snapshot).firstOrNull { it.active } ?: return@edit null
        if (plate.objects == 0) null else Edit(listOf(ProjectIntents.Command.DeletePlateObjects(ProjectIntents.DeletePlateObjects(units(plate.id)))), plate.objects)
    }

    /**
     * Printable (`toggle_printable`): the selected instances become printable
     * unless all of them are, then not; each changed instance is its own
     * undoable step (the browser's `setInstancePrintable`). Answers the new
     * state and how many changed, or null without a selected instance.
     */
    fun togglePrintable(): CompletableFuture<ProjectPrintableChange?> = edit { session, snapshot ->
        val selected = whole(session).refs.filterIsInstance<ProjectIntents.SelectionEntity.Instance>().map { text(it.value) }.distinct()
        if (selected.isEmpty()) return@edit null
        val wanted = selected.toHashSet()
        val facts = snapshot.query().use { root -> ProjectFacts.instances(root).filter { it.id in wanted } }.associateBy { it.id }
        selected.firstOrNull { it !in facts }?.let { throw ProjectFailure("Unknown instance $it") }
        val printable = !selected.all { facts.getValue(it).printable }
        val commands = selected.filter { facts.getValue(it).printable != printable }
            .map { ProjectIntents.Command.SetInstancePrintable(ProjectIntents.SetInstancePrintable(units(it), printable)) }
        Edit(commands, ProjectPrintableChange(printable, commands.size), separate = true)
    }

    /** [start], or its refusal as a failed future: a refused name fails as the browser's promise rejects. */
    private fun <T> later(start: () -> CompletableFuture<T>): CompletableFuture<T> = try {
        start()
    } catch (refused: ProjectFailure) {
        CompletableFuture.failedFuture(refused)
    }

    /** Renames an object (the Objects panel's Rename), trimmed and bounded as the browser's controller takes it. */
    fun renameObject(objectId: String, name: String): CompletableFuture<Unit> = later {
        execute(ProjectIntents.Command.RenameObject(ProjectIntents.RenameObject(units(objectId), units(ProjectNames.bounded(name, "Object name", MAX_NAME_LENGTH)))))
    }

    /** Renames a part (volume). */
    fun renameVolume(volumeId: String, name: String): CompletableFuture<Unit> = later {
        execute(ProjectIntents.Command.RenameVolume(ProjectIntents.RenameVolume(units(volumeId), units(ProjectNames.bounded(name, "Volume name", MAX_NAME_LENGTH)))))
    }

    /** Renames one instance. */
    fun renameInstance(instanceId: String, name: String): CompletableFuture<Unit> = later {
        execute(ProjectIntents.Command.RenameInstance(ProjectIntents.RenameInstance(units(instanceId), units(ProjectNames.bounded(name, "Instance name", MAX_NAME_LENGTH)))))
    }

    /** Lists all `Auxiliaries/` attachments and explicit empty folders in canonical UTF-16 order. */
    fun listAuxiliaries(): CompletableFuture<ProjectIntents.AuxiliariesListReply> = inspect { session ->
        session.listAuxiliaries()
    }

    /** Evaluates geometry printability over the active (or requested) build plate. */
    fun auditPrintability(
        plateId: String? = null,
        externalSlots: List<ProjectIntents.MoonrakerFilamentSlot> = emptyList(),
    ): CompletableFuture<ProjectIntents.PrintabilityReport> = inspect { session ->
        val plate = plateId?.let { ProjectIntents.OptionalId.Value(units(it)) }
            ?: ProjectIntents.OptionalId.Absent(ProjectIntents.Empty)
        session.auditPrintability(ProjectIntents.PrintabilityAuditRequest(plate, externalSlots))
    }

    /** Single tagged Easy-Release Support Interface RPC over the active session. */
    fun supportInterface(
        request: ProjectIntents.SupportInterfaceRequest,
        catalog: ProfileCatalog? = null,
    ): CompletableFuture<ProjectIntents.SupportInterfaceReply> = inspect { session ->
        session.supportInterface(request, catalog)
    }

    /** Clearance-checked Short Prime Tower (No Sparse Layers) query and planner. */
    fun shortPrimeTower(
        request: ProjectIntents.ShortPrimeTowerRequest,
    ): CompletableFuture<ProjectIntents.ShortPrimeTowerReply> = inspect { session ->
        session.shortPrimeTower(request)
    }

    /** Execute a Rust-planned command batch as one atomic Undo/Redo transaction. */
    fun executeCommandBatch(
        label: String,
        commands: List<ProjectIntents.Command>,
    ): CompletableFuture<Boolean> {
        if (commands.isEmpty()) return CompletableFuture.completedFuture(false)
        return refreshed(
            captureSessionGuard().thenCompose { guard ->
                submitted(
                    ProjectIntents.SessionOperation.Transaction(
                        ProjectIntents.GuardedBatch(
                            guard = guard,
                            batch = ProjectIntents.Batch(
                                version = ProjectIntents.VERSION,
                                label = units(label),
                                commands = commands,
                            ),
                        ),
                    ),
                )
            }.thenApply { ack -> ack?.changed ?: true },
        )
    }

    /** Evaluates per-instance, per-volume exact 1:1 facet risk bitmasks for heat-map visualization. */
    fun auditPrintabilityOverlay(plateId: String? = null): CompletableFuture<PrintabilityOverlayResult> = inspect { session ->
        val plate = plateId?.let { ProjectIntents.OptionalId.Value(units(it)) }
            ?: ProjectIntents.OptionalId.Absent(ProjectIntents.Empty)
        session.auditPrintabilityOverlay(ProjectIntents.PrintabilityRiskOverlayRequest(plate))
    }

    /** Evaluates ranked orientation candidates for one object instance. */
    fun suggestBestOrientations(instanceId: String, plateId: String? = null): CompletableFuture<ProjectIntents.BestOrientationReply> = inspect { session ->
        val plate = plateId?.let { ProjectIntents.OptionalId.Value(units(it)) }
            ?: ProjectIntents.OptionalId.Absent(ProjectIntents.Empty)
        session.suggestBestOrientations(ProjectIntents.BestOrientationRequest(units(instanceId), plate))
    }

    /** Applies an explicit canonical pose (`rotation`, `translationMm`) to one instance as a single undoable edit. */
    fun setInstancePose(
        instanceId: String,
        rotation: List<Double>,
        translationMm: List<Double>,
        scale: List<Double> = listOf(1.0, 1.0, 1.0),
    ): CompletableFuture<Unit> = later {
        execute(
            ProjectIntents.Command.SetInstanceTransform(
                ProjectIntents.SetInstanceTransform(
                    instanceId = units(instanceId),
                    transform = ProjectIntents.Transform(
                        translationMm = translationMm,
                        rotation = rotation,
                        scale = scale,
                    ),
                    gestureId = emptyList(),
                ),
            ),
        )
    }

    /** Exports the raw bytes of one `Auxiliaries/` file by relative package path. */
    fun exportAuxiliaryBytes(path: String): CompletableFuture<ByteArray> = inspect { session ->
        session.exportAuxiliary(ProjectIntents.AuxiliaryExportRequest(units(path)))
    }

    /** Exports one `Auxiliaries/` file into [output], returning the byte count written. */
    fun exportAuxiliary(path: String, output: ProjectDocumentOutput): CompletableFuture<Long> =
        exportAuxiliaryBytes(path).thenApply { bytes ->
            output.openOutput().use { stream ->
                stream.write(bytes)
                stream.flush()
            }
            bytes.size.toLong()
        }

    /** Creates an explicit `Auxiliaries/` folder (`Auxiliaries/...`). */
    fun createAuxiliaryFolder(path: String): CompletableFuture<Unit> = later {
        execute(ProjectIntents.Command.CreateAuxiliaryFolder(ProjectIntents.CreateAuxiliaryFolder(units(path))))
    }

    /** Renames or moves an `Auxiliaries/` file or folder (cascading descendants). */
    fun renameAuxiliary(path: String, newPath: String): CompletableFuture<Unit> = later {
        execute(ProjectIntents.Command.RenameAuxiliary(ProjectIntents.RenameAuxiliary(units(path), units(newPath))))
    }

    /** Deletes an `Auxiliaries/` file or folder tree. */
    fun deleteAuxiliary(path: String): CompletableFuture<Unit> = later {
        execute(ProjectIntents.Command.DeleteAuxiliary(ProjectIntents.DeleteAuxiliary(units(path))))
    }

    /** Imports or replaces one `Auxiliaries/` binary file as a single undoable staged edit. */
    fun importAuxiliary(
        path: String,
        bytes: ByteArray,
        mediaType: String? = null,
        label: String? = null,
        assetId: String? = null,
    ): CompletableFuture<Unit> = refreshed(
        outcome(actor.stage { session, _ ->
            val request = ProjectIntents.AuxiliaryStageRequest(
                units(path),
                mediaType?.let { ProjectIntents.OptionalText.Value(units(it)) } ?: ProjectIntents.OptionalText.Absent(ProjectIntents.Empty),
                assetId?.let { ProjectIntents.OptionalId.Value(units(it)) } ?: ProjectIntents.OptionalId.Absent(ProjectIntents.Empty),
                label?.let { ProjectIntents.OptionalText.Value(units(it)) } ?: ProjectIntents.OptionalText.Absent(ProjectIntents.Empty),
            )
            session.stageAuxiliary(request, bytes)
        }).thenApply { result ->
            if (!stagedStep(result)) throw failure(result, null)
        },
    )

    /**
     * Set as an individual object (`instance_to_object`): the first selected
     * instance becomes an object of its own with fresh IDs (the browser's
     * `convertInstanceToIndependentObject`); refused for an object's only
     * instance. Answers the new object's ID, or null without a selected instance.
     */
    fun instanceToObject(): CompletableFuture<String?> = edit { session, snapshot ->
        val first = whole(session).refs.firstOrNull { it is ProjectIntents.SelectionEntity.Instance } as ProjectIntents.SelectionEntity.Instance?
            ?: return@edit null
        val facts = instanceOf(snapshot, text(first.value))
        if (facts.objectInstances <= 1) throw ProjectFailure("Cannot convert sole instance to individual object")
        val objectId = ids.next()
        val volumeIds = ids.next(facts.objectVolumes)
        val instanceId = ids.next()
        val rangeIds = ids.next(facts.objectRanges)
        Edit(
            listOf(
                ProjectIntents.Command.ConvertInstanceToObject(
                    ProjectIntents.ConvertInstanceToObject(
                        first.value,
                        ProjectIntents.IndependentInstanceIds(units(objectId), volumeIds.map(::units), units(instanceId), rangeIds.map(::units)),
                        ProjectIntents.OptionalText.Absent(ProjectIntents.Empty),
                    ),
                ),
            ),
            objectId,
        )
    }

    /**
     * Clone Selected (`edit_duplicate`) and Add Instance (`add_instance`):
     * another instance of the primary selected instance's object, as the
     * browser's `duplicateSelectedInstance` stages it — one "Create instance"
     * that selects the copy. Answers the copy's ID, or null when the primary
     * selection is not an instance.
     */
    fun cloneSelected(): CompletableFuture<String?> {
        var made: String? = null
        return refreshed(
            outcome(actor.stage { session, guard ->
                val primary = whole(session).primary as? ProjectIntents.SelectionEntity.Instance ?: return@stage null
                val id = ids.next()
                session.stageInstanceCopy(guard, text(primary.value), id).also { made = id }
            }).thenApply { result ->
                when (result) {
                    ProjectOutcome.NothingToDo -> null
                    is ProjectOutcome.Completed -> when (val reply = result.reply.result) {
                        is ProjectIntents.SessionResult.Acknowledged, is ProjectIntents.SessionResult.ReceiptUnavailable -> made
                        is ProjectIntents.SessionResult.Error -> throw refusedBy(reply.value)
                        else -> throw failure(result, null)
                    }
                    else -> throw failure(result, null)
                }
            },
        )
    }

    /** Add build plate (`add_plate`): an empty "Plate n", last in order, made active. Answers its ID. */
    fun addPlate(): CompletableFuture<String?> = edit { _, snapshot ->
        val plates = platesOf(snapshot)
        if (plates.size >= MAX_PROJECT_PLATES) throw ProjectFailure("A project cannot contain more than $MAX_PROJECT_PLATES plates")
        val id = ids.next()
        val order = maxOf(-1.0, plates.maxOfOrNull { it.order } ?: -1.0) + 1
        val name = ProjectNames.nextAvailable("Plate", plates.map { it.name })
        Edit(listOf(ProjectIntents.Command.AddPlate(ProjectIntents.AddPlate(units(id), units(name), order, true))), id)
    }

    /**
     * Duplicate a plate (`duplicate_plate`): the plate and everything on it
     * as a new plate with fresh IDs for every editable entity and plate row,
     * minted in the browser's order. Answers the copy's ID.
     */
    fun duplicatePlate(plateId: String): CompletableFuture<String?> = edit { _, snapshot ->
        val shape = snapshot.plateShape(plateId) ?: throw ProjectFailure("Unknown plate $plateId")
        if (platesOf(snapshot).size >= MAX_PROJECT_PLATES) throw ProjectFailure("A project cannot contain more than $MAX_PROJECT_PLATES plates")
        val id = ids.next()
        val objects = shape.objects.map { counts ->
            ProjectIntents.DuplicateObject(
                units(ids.next()), ids.next(counts.volumes).map(::units), ids.next(counts.instances).map(::units), ids.next(counts.layerRanges).map(::units),
            )
        }
        val gcode = ids.next(shape.customGcode).map(::units)
        val thumbnails = ids.next(shape.thumbnails).map(::units)
        Edit(listOf(ProjectIntents.Command.DuplicatePlate(ProjectIntents.DuplicatePlate(units(plateId), units(id), objects, gcode, thumbnails))), id)
    }

    /** Delete a plate (`delete_plate`); the last plate is refused, as the browser refuses it. */
    fun deletePlate(plateId: String): CompletableFuture<Unit?> = edit { _, snapshot ->
        plateOf(snapshot, plateId)
        if (platesOf(snapshot).size <= 1) throw ProjectFailure("Cannot delete the last plate")
        Edit(listOf(ProjectIntents.Command.DeletePlate(ProjectIntents.DeletePlate(units(plateId)))), Unit)
    }

    /** Make a plate the active one (`activate_plate`); the active plate already is. */
    fun activatePlate(plateId: String): CompletableFuture<Unit?> = edit { _, snapshot ->
        if (plateOf(snapshot, plateId).active) null
        else Edit(listOf(ProjectIntents.Command.ActivatePlate(ProjectIntents.ActivatePlate(units(plateId)))), Unit)
    }

    /** Rename a plate (`rename_plate`), bounded as the browser's controller takes a plate name; an unchanged name changes nothing. */
    fun renamePlate(plateId: String, name: String): CompletableFuture<Unit?> = later {
        val next = ProjectNames.bounded(name, "Plate name", MAX_PLATE_NAME_LENGTH)
        edit { _, snapshot ->
            if (plateOf(snapshot, plateId).name == next) null
            else Edit(listOf(ProjectIntents.Command.RenamePlate(ProjectIntents.RenamePlate(units(plateId), units(next)))), Unit)
        }
    }

    /** Include a plate in printing or exclude it (`set_plate_printable`). */
    fun setPlatePrintable(plateId: String, printable: Boolean): CompletableFuture<Unit?> = edit { _, snapshot ->
        if (plateOf(snapshot, plateId).printable == printable) null
        else Edit(listOf(ProjectIntents.Command.SetPlatePrintable(ProjectIntents.SetPlatePrintable(units(plateId), printable))), Unit)
    }

    /** Put the plates in [plateIds]' order (`reorder_plates`). */
    fun reorderPlates(plateIds: List<String>): CompletableFuture<Unit?> = edit { _, _ ->
        Edit(listOf(ProjectIntents.Command.ReorderPlates(ProjectIntents.ReorderPlates(plateIds.map(::units)))), Unit)
    }

    /** Move a plate one place earlier ([by] −1) or later (+1), as the plate bar's Move up and Move down swap neighbours. */
    fun movePlate(plateId: String, by: Int): CompletableFuture<Unit?> = edit { _, snapshot ->
        val order = platesOf(snapshot).map { it.id }.toMutableList()
        val index = order.indexOf(plateId).takeIf { it >= 0 } ?: throw ProjectFailure("Unknown plate $plateId")
        val destination = index + by
        if (destination !in order.indices) return@edit null
        order[index] = order[destination].also { order[destination] = order[index] }
        Edit(listOf(ProjectIntents.Command.ReorderPlates(ProjectIntents.ReorderPlates(order.map(::units)))), Unit)
    }

    // ---- Creation: new geometry, instances and the clipboard, staged as the browser stages them ----
    // Each plans on the actor's authority against exactly the state the current guard names (an
    // edit landing first refuses it as changed), writes the browser's staged records
    // (`ProjectStagedRecords`) and stages them on the actor under that guard — mesh payloads
    // streamed after the records — as one undoable step with the browser's history label.

    /** The latest copy (the browser controller's clipboard), kept across New and Open as the browser keeps it. */
    @Volatile private var clipboard: ProjectActorClipboard? = null

    /** Whether a copy is held, so Paste has something to paste (`hasClipboard`). */
    val hasClipboard: Boolean get() = clipboard != null

    /** What a creation's plan chose: the work to stage (none: nothing to commit) and what the operation answers. */
    private class Creation<T>(val work: StagedWork?, val result: T)

    /** [work]'s records and payloads staged and executed on the actor under [guard] (through [paste]'s upload when it pastes). */
    private fun stage(guard: ProjectActorGuard, work: StagedWork, paste: ProjectActorClipboard?): CompletableFuture<Unit> {
        val bytes = ProjectStagedRecords.encode(work)
        val payloads = ProjectStagedRecords.payloads(work)
        val options = ProjectStagedRecords.options(bytes.size.toLong())
        val write = { _: ProjectPreparation, _: ProjectSnapshot, writer: ProjectCommandWriter -> ProjectStagedRecords.write(writer, bytes) }
        val request = when {
            paste != null -> actor.preparePaste(guard, paste, bytes.size.toLong(), options, write)
            payloads.isEmpty() -> actor.prepareCommands(guard, bytes.size.toLong(), options, write)
            else -> actor.prepareCommands(guard, bytes.size.toLong(), options, write) { _, assets -> ProjectStagedRecords.stream(assets, payloads) }
        }
        return outcome(request).thenApply { result ->
            val completed = result as? ProjectOutcome.Completed ?: throw failure(result, null)
            when (val reply = completed.reply.result) {
                is ProjectIntents.SessionResult.Acknowledged, is ProjectIntents.SessionResult.ReceiptUnavailable -> Unit
                is ProjectIntents.SessionResult.Error -> throw refusedBy(reply.value)
                else -> throw failure(result, null)
            }
        }
    }

    /**
     * Plans on the authority from the state the current guard names (null:
     * nothing selected to act on), then stages the plan's work under that guard.
     */
    private fun <T> create(paste: ProjectActorClipboard? = null, plan: (ProjectSession, ProjectSnapshot) -> Creation<T>?): CompletableFuture<T?> = refreshed(
        query().thenCompose { (state, guard) ->
            inspect { session ->
                session.snapshot().use { snapshot ->
                    if (snapshot.revision() != state.guard.revision) throw ProjectFailure("The project changed meanwhile; try again.")
                    listOfNotNull(plan(session, snapshot))
                }
            }.thenCompose { planned ->
                val creation = planned.firstOrNull() ?: return@thenCompose CompletableFuture.completedFuture<T?>(null)
                val work = creation.work ?: return@thenCompose CompletableFuture.completedFuture<T?>(creation.result)
                stage(guard, work, paste).thenApply<T?> { creation.result }
            }
        },
    )

    /**
     * A primitive (`add_primitive_*`, the browser's `addPrimitive`): a new
     * object named after its file (`cube.stl`) on the active plate, centred on
     * the project's printable area and resting on the bed, its mesh shared with an asset the
     * project already holds with the same bytes — one "Add cube.stl".
     */
    fun addPrimitive(shape: PrimitiveShape): CompletableFuture<ProjectPrimitiveAdded?> = later {
        if (shape == PrimitiveShape.HELPER_CUBE) throw ProjectFailure("The helper cube is not a primitive.")
        create { session, snapshot ->
            val bed = snapshot.workspaceBed(null)
            val drawn = ids.next(Primitives.PRIMITIVE_IDS)
            val request = Primitives.primitiveRequest(shape, bed.areaMm, drawn, NewProjects.timestamp(clock()))
            when (val plan = session.planPrimitiveObject(request)) {
                is PrimitivePlan.Refused -> {
                    ids.giveBack(drawn)
                    throw ProjectFailure(plan.message)
                }
                is PrimitivePlan.Planned -> {
                    // The browser draws an asset ID only for a mesh the project does not hold yet.
                    ids.giveBack(drawn.drop(plan.plan.idsUsed))
                    val made = CanonicalJson.read(plan.plan.objectJson) as ProjectJsonObject
                    val instance = ((made.get("instances") as ProjectJsonArray).get(0) as ProjectJsonObject).get("id") as String
                    val payload = StagedPayload(plan.plan.assetJson, Primitives.payload(shape))
                    Creation(
                        StagedWork.Single(StagedCommand.AddObjectWithAsset(plan.plan.plateId, StagedRecord.of(plan.plan.objectJson), payload)),
                        ProjectPrimitiveAdded(made.get("id") as String, instance, plan.plan.reusedAsset),
                    )
                }
            }
        }
    }

    /**
     * Stages and commits a parametric object (`upsertParametricObject`) along with its baked
     * mesh payloads as a single undoable transaction on [plateId].
     */
    fun upsertParametricObject(
        plateId: String,
        objectJson: String,
        payloads: List<StagedPayload>,
        replaceObjectId: String? = null,
        allowOverride: Boolean = false,
    ): CompletableFuture<Long?> = later {
        create { _, snapshot ->
            Creation(
                StagedWork.Single(
                    StagedCommand.UpsertParametricObject(
                        plateId = plateId,
                        record = StagedRecord.of(objectJson),
                        payloads = payloads,
                        replaceObjectId = replaceObjectId,
                        allowOverride = allowOverride,
                    ),
                ),
                snapshot.revision() + 1L,
            )
        }
    }

    /**
     * Strips parametric recipe binding from [objectId] (`detachParametricObject`), converting
     * it into a normal static mesh in one undoable step.
     */
    fun detachParametricObject(objectId: String): CompletableFuture<Long?> = later {
        create { _, snapshot ->
            Creation(
                StagedWork.Single(StagedCommand.DetachParametricObject(objectId)),
                snapshot.revision() + 1L,
            )
        }
    }

    /**
     * A helper volume (`add_modifier`, `add_support_enforcer`,
     * `add_support_blocker`; the browser's `addHelperVolume`): a 10 mm cube
     * part of the object the primary selected instance, object or part belongs
     * to, named after its role ("Modifier 2") — one "Add modifier to object"
     * that selects the part. Without such a selection it is refused in the
     * browser's words.
     */
    fun addHelperVolume(role: HelperVolumeRole): CompletableFuture<ProjectHelperAdded?> = create { session, _ ->
        val drawn = ids.next(Primitives.HELPER_IDS)
        when (val plan = session.planHelperVolume(Primitives.helperRequest(role, whole(session).primary, drawn))) {
            is PrimitivePlan.Refused -> {
                ids.giveBack(drawn)
                throw ProjectFailure(plan.message)
            }
            is PrimitivePlan.Planned -> {
                ids.giveBack(drawn.drop(plan.plan.idsUsed))
                val volume = (CanonicalJson.read(plan.plan.volumeJson) as ProjectJsonObject).get("id") as String
                val payload = StagedPayload(plan.plan.assetJson, Primitives.payload(PrimitiveShape.HELPER_CUBE))
                Creation(
                    StagedWork.Single(StagedCommand.AddVolume(plan.plan.objectId, StagedRecord.of(plan.plan.volumeJson), payload)),
                    ProjectHelperAdded(plan.plan.objectId, volume),
                )
            }
        }
    }

    /**
     * Set as Negative Part (`set_negative_part`, the browser's
     * `setNegativePart`): a selected part that is not a negative volume
     * becomes one — the semantic editor's "Convert volume to negative part",
     * guarded by the state the part was read on, and refused before anything
     * is submitted in the conversion command's words (the object's last model
     * part, facet paint, a local filament) — and otherwise a negative volume
     * is added to the object the selection names, as [addHelperVolume] adds
     * one ("Add negative part to object", the new part selected). Nothing
     * selected is refused in the browser's words.
     */
    fun setNegativePart(): CompletableFuture<NegativePartResult?> = edit { session, snapshot ->
        val primary = whole(session).primary ?: throw ProjectFailure(NEGATIVE_PART_UNSELECTED)
        val volumeId = (primary as? ProjectIntents.SelectionEntity.Volume)?.let { text(it.value) } ?: return@edit null
        val part = snapshot.volumeRoleEditor(volumeId)?.takeIf { it.role != VolumeRole.NEGATIVE_VOLUME } ?: return@edit null
        val decision = snapshot.volumeRoleDecision(part.volumeId, VolumeRole.NEGATIVE_VOLUME.wire)
        if (decision is VolumeRoleDecision.Blocked) throw ProjectFailure(decision.reason)
        Edit(
            listOf(ProjectIntents.Command.ConvertVolumeRole(ProjectIntents.ConvertVolumeRole(units(part.volumeId), VolumeRole.NEGATIVE_VOLUME.intent))),
            NegativePartResult.Converted(part.volumeId) as NegativePartResult,
        )
    }.thenCompose { converted ->
        if (converted != null) CompletableFuture.completedFuture<NegativePartResult?>(converted)
        else addHelperVolume(HelperVolumeRole.NEGATIVE_VOLUME).thenApply<NegativePartResult?> { added -> added?.let { NegativePartResult.Added(it) } }
    }

    /**
     * Add Magnet Hole (`add_magnet`, the browser's `addMagnetHole`): a
     * negative volume cavity named "Magnet Hole" added to the selected
     * object or instance.
     */
    fun addMagnetHole(): CompletableFuture<ProjectHelperAdded?> =
        addHelperVolume(HelperVolumeRole.NEGATIVE_VOLUME).thenCompose { added ->
            if (added == null) CompletableFuture.completedFuture(null)
            else renameVolume(added.volumeId, "Magnet Hole").thenApply { added }
        }

    private fun targetObjectId(snapshot: ProjectSnapshot, primary: ProjectIntents.SelectionEntity?): String? = when (primary) {
        null -> null
        is ProjectIntents.SelectionEntity.Object -> text(primary.value)
        is ProjectIntents.SelectionEntity.Instance -> {
            val instanceId = text(primary.value)
            snapshot.query().use { root ->
                ProjectFacts.instances(root).firstOrNull { it.id == instanceId }?.objectId
            }
        }
        is ProjectIntents.SelectionEntity.Volume -> {
            val volumeId = text(primary.value)
            snapshot.query().use { root ->
                ProjectFacts.objects(root).firstOrNull { obj -> obj.volumes.any { it.id == volumeId } }?.id
            }
        }
        else -> null
    }

    /**
     * Calculate and apply adaptive layer heights to the selected object (`variable_layer_height`).
     */
    fun adaptiveLayerHeight(qualityFactor: Double = 0.5): CompletableFuture<Boolean> = edit { session, snapshot ->
        val primary = whole(session).primary
        val objectId = targetObjectId(snapshot, primary)
            ?: throw ProjectFailure("Variable layer height requires a selected object or instance")
        val limits = ProjectIntents.LayerHeightLimits(
            layerHeightMm = 0.2,
            minLayerHeightMm = 0.08,
            maxLayerHeightMm = 0.28,
            firstObjectLayerHeightMm = 0.2,
            firstObjectLayerHeightFixed = false,
        )
        Edit(
            listOf(ProjectIntents.Command.AdaptiveLayerHeightProfile(ProjectIntents.AdaptiveLayerHeightProfile(units(objectId), limits, qualityFactor))),
            true,
        )
    }.thenApply { it ?: false }

    /**
     * Smooth variable layer heights on the selected object.
     */
    fun smoothLayerHeight(radius: Double = 1.0, keepMin: Boolean = false): CompletableFuture<Boolean> = edit { session, snapshot ->
        val primary = whole(session).primary
        val objectId = targetObjectId(snapshot, primary)
            ?: throw ProjectFailure("Variable layer height requires a selected object or instance")
        val limits = ProjectIntents.LayerHeightLimits(
            layerHeightMm = 0.2,
            minLayerHeightMm = 0.08,
            maxLayerHeightMm = 0.28,
            firstObjectLayerHeightMm = 0.2,
            firstObjectLayerHeightFixed = false,
        )
        val parameters = ProjectIntents.LayerHeightParameters(limits, 20.0)
        Edit(
            listOf(ProjectIntents.Command.SmoothLayerHeightProfile(ProjectIntents.SmoothLayerHeightProfile(units(objectId), parameters, radius, keepMin))),
            true,
        )
    }.thenApply { it ?: false }

    /**
     * Reset variable layer heights on the selected object.
     */
    fun resetLayerHeight(): CompletableFuture<Boolean> = edit { session, snapshot ->
        val primary = whole(session).primary
        val objectId = targetObjectId(snapshot, primary)
            ?: throw ProjectFailure("Variable layer height requires a selected object or instance")
        Edit(
            listOf(ProjectIntents.Command.ResetLayerHeightProfile(ProjectIntents.ResetLayerHeightProfile(units(objectId)))),
            true,
        )
    }.thenApply { it ?: false }

    /**
     * Add a custom layer event (pause, custom G-code, etc.) at [topZMm] on plate [plateId].
     */
    fun addLayerEvent(
        plateId: String,
        eventType: ProjectIntents.LayerEventType,
        topZMm: Double,
        code: String? = null,
        message: String? = null,
    ): CompletableFuture<String?> = edit { session, snapshot ->
        val id = ids.next(1).first()
        val emptyFinite = ProjectIntents.OptionalFinite.Absent(ProjectIntents.Empty)
        val emptyId = ProjectIntents.OptionalId.Absent(ProjectIntents.Empty)
        val optCode = if (code != null) ProjectIntents.OptionalText.Value(units(code)) else ProjectIntents.OptionalText.Absent(ProjectIntents.Empty)
        val optMessage = if (message != null) ProjectIntents.OptionalText.Value(units(message)) else ProjectIntents.OptionalText.Absent(ProjectIntents.Empty)
        val emptyText = ProjectIntents.OptionalText.Absent(ProjectIntents.Empty)
        val cmd = ProjectIntents.AddLayerEvent(
            customGcodeId = units(id),
            plateId = units(plateId),
            eventType = eventType,
            topZMm = topZMm,
            toolIndex = emptyFinite,
            filamentId = emptyId,
            color = emptyText,
            message = optMessage,
            code = optCode,
        )
        Edit(listOf(ProjectIntents.Command.AddLayerEvent(cmd)), id)
    }

    /**
     * Delete an authored layer event by [customGcodeId].
     */
    fun deleteLayerEvent(customGcodeId: String): CompletableFuture<Boolean> = edit { session, _ ->
        Edit(listOf(ProjectIntents.Command.DeleteLayerEvent(ProjectIntents.DeleteLayerEvent(units(customGcodeId)))), true)
    }.thenApply { it ?: false }

    /**
     * Fill Bed with Instances (`fill_bed_with_instances`, the browser's
     * `fillPlateWithSelection`): copies of the last selected instance laid into
     * its plate's free space in the project's printable area, keeping the active plate's
     * tower clear, as one "Fill n instances" (one copy: "Duplicate instance").
     * Answers how many were added (none commits nothing) and how many free
     * slots the copy limit left; null without a selected instance.
     */
    fun fillBed(): CompletableFuture<ProjectBedFill?> = create { session, snapshot ->
        val selected = whole(session).refs.lastOrNull { it is ProjectIntents.SelectionEntity.Instance } as ProjectIntents.SelectionEntity.Instance?
            ?: return@create null
        val instanceId = text(selected.value)
        val (facts, name) = snapshot.query().use { root ->
            (ProjectFacts.instance(root, instanceId) ?: throw ProjectFailure("Unknown instance $instanceId")) to ProjectFacts.instanceName(root, instanceId)
        }
        val bed = snapshot.workspaceBed(platesOf(snapshot).firstOrNull { it.active }?.id)
        // As arranging does: an edge JSON cannot carry refuses through an inverted rectangle.
        val exclusions = listOfNotNull(bed.keepOut).map { keep ->
            if (listOf(keep.minX, keep.minY, keep.maxX, keep.maxY).all(Double::isFinite)) ProjectIntents.ArrangeRegion(keep.minX, keep.minY, keep.maxX, keep.maxY)
            else ProjectIntents.ArrangeRegion(1.0, 1.0, 0.0, 0.0)
        }
        val absent = ProjectIntents.OptionalFinite.Absent(ProjectIntents.Empty)
        val request = ProjectIntents.BedFillRequest(
            units(facts.plateId), units(instanceId), absent,
            ProjectIntents.ArrangeConstraintsInput(
                bed.areaMm.wire(), absent, absent, exclusions, emptyList(),
                ProjectIntents.OptionalVolumeRoleNames.Absent(ProjectIntents.Empty),
            ),
        )
        when (val reply = session.planBedFill(request)) {
            is ProjectIntents.BedFillReply.Refused -> throw ProjectFailure(text(reply.value.message))
            is ProjectIntents.BedFillReply.Fill -> {
                val placements = reply.value.placements
                val result = ProjectBedFill(placements.size, reply.value.withheldSlotCount)
                if (placements.isEmpty()) return@create Creation(null, result)
                val commands = placements.map { placement ->
                    // `createInstancesAtTransforms` omits an empty name.
                    StagedCommand.CreateInstance(facts.objectId, StagedRecord.instance(ids.next(), placement.transform, facts.printable, name?.takeIf { it.isNotEmpty() }))
                }
                Creation(StagedWork.Transaction(if (commands.size == 1) "Duplicate instance" else "Fill ${commands.size} instances", commands), result)
            }
        }
    }

    /** The object a copy takes: the primary selected object, or the primary selected instance's. */
    private fun copiedObject(session: ProjectSession): String? = when (val primary = whole(session).primary) {
        is ProjectIntents.SelectionEntity.Object -> text(primary.value)
        is ProjectIntents.SelectionEntity.Instance -> session.snapshot().use { snapshot ->
            snapshot.query().use { ProjectFacts.instance(it, text(primary.value))?.objectId }
        }
        else -> null
    }

    /**
     * Copy (`edit_copy`, the browser's `copySelectedObject`): the selected
     * model's whole object and the assets it uses into the clipboard, replacing
     * the copy held; the project is unchanged. Answers the copied object's ID,
     * or null with nothing selected to copy.
     */
    fun copySelected(): CompletableFuture<String?> = query().thenCompose { (_, guard) ->
        inspect { session -> listOfNotNull(copiedObject(session)) }.thenCompose { found ->
            val objectId = found.firstOrNull() ?: return@thenCompose CompletableFuture.completedFuture<String?>(null)
            outcome(
                actor.copyObject(guard, CLIPBOARD) { _, snapshot ->
                    snapshot.query().use { root -> ProjectFacts.objectNode(root, objectId) } ?: error("missing_object")
                },
            ).thenApply<String?> { result ->
                val copied = result as? ProjectOutcome.Copied ?: throw failure(result, null)
                clipboard = copied.clipboard
                refreshActions()
                objectId
            }
        }
    }

    /**
     * Cut (`edit_cut`, the browser's `cutSelectedObject`): Copy, then — when
     * the primary selection is an instance — Delete Selected as one step
     * ("Delete instance", or "Delete object" with its last instance). Answers
     * what was deleted, or null when nothing was (an object row cuts as a copy).
     */
    fun cutSelected(): CompletableFuture<ProjectDeletion?> = copySelected().thenCompose { copied ->
        if (copied == null) CompletableFuture.completedFuture(null) else deletePrimaryInstance()
    }

    /**
     * Paste (`edit_paste`, the browser's `pasteClipboard`): the copied object
     * under fresh IDs (object, then each part, instance and height range) on
     * the active plate, its assets restored when the project no longer holds
     * them — one "Paste model". Answers the new object's ID, or null without a copy.
     */
    fun paste(): CompletableFuture<String?> {
        val source = clipboard ?: return CompletableFuture.completedFuture(null)
        return create(source) { _, _ ->
            val objectId = ids.next()
            val info = source.info
            val command = StagedCommand.ClipboardPaste(
                objectId, ids.next(info.volumes.toInt()), ids.next(info.instances.toInt()), ids.next(info.layerRanges.toInt()),
            )
            Creation(StagedWork.Single(command), objectId)
        }
    }

    // ---- Model tools: split, simplify and measure, as the browser's workspace runs them ----
    // Split to Objects and Split to Parts (CanonicalWorkspaceController's splitSelectedToObjects
    // and splitSelectedToParts, behind CanonicalSplitToObjectsFlow), the Simplify panel's preview,
    // apply and cancel and the menu's one-shot Simplify (OrcaWorkspace.previewSimplify,
    // applySimplifyPreview, cancelSimplifyPreview, simplifySelected) and the Measure tool's picks
    // (pickMeasureFeature), each through the shared core: what a split would split
    // (`split::source`), its components (`split`), the decimation (`simplify`) and the features
    // and measurement (`measure`). Each edit is one guarded step with the core's label: "Split to
    // objects", "Split volume to parts", and "Replace mesh topology" for each simplified part.

    /** A step staged on the authority: true once it committed, false when the plan staged nothing; a refusal fails in the browser's words. */
    private fun stagedStep(result: ProjectOutcome): Boolean = when (result) {
        ProjectOutcome.NothingToDo -> false
        is ProjectOutcome.Completed -> when (val reply = result.reply.result) {
            is ProjectIntents.SessionResult.Acknowledged, is ProjectIntents.SessionResult.ReceiptUnavailable -> true
            is ProjectIntents.SessionResult.Error -> throw refusedBy(reply.value)
            else -> throw failure(result, null)
        }
        else -> throw failure(result, null)
    }

    /** The primary selected instance, or the browser's refusal in [words]. */
    private fun primaryInstance(selection: ProjectSelectionView, words: String): String =
        (selection.primary as? ProjectIntents.SelectionEntity.Instance)?.value?.let(::text) ?: throw ProjectFailure(words)

    /** [target]'s source for [instanceId] in [snapshot], or its refusal in the browser's words. */
    private fun splitSource(snapshot: ProjectSnapshot, instanceId: String, target: SplitTarget): SplitSource =
        when (val found = snapshot.splitSource(instanceId, target)) {
            is SplitSourceResult.Refused -> throw ProjectFailure(found.message)
            is SplitSourceResult.Found -> found.source
        }

    /** A volume's split prepared on [session]'s current state: the handle and its parts, or the core's refusal (the handle closed). */
    private fun prepareSplit(session: ProjectSession, volumeId: String): Pair<ProjectVolumeSplit, ProjectIntents.VolumeSplitPreview> {
        val split = session.captureGuard().use { guard -> session.volumeSplit(guard, ProjectIntents.VolumeSplitRequest(units(volumeId))) }
        try {
            return when (val reply = split.reply()) {
                is ProjectIntents.VolumeSplitReply.Refused -> throw ProjectFailure(text(reply.value.message))
                is ProjectIntents.VolumeSplitReply.Prepared -> split to reply.value
            }
        } catch (failure: Throwable) {
            split.close()
            throw failure
        }
    }

    /** One volume ID per part and one asset ID per distinct geometry, drawn in part order as each geometry first appears (`drawVolumeSplitIds`). */
    private fun drawSplitIds(preview: ProjectIntents.VolumeSplitPreview): Pair<List<String>, List<String>> {
        val volumeIds = ArrayList<String>()
        val assetIds = ArrayList<String>()
        for (part in preview.parts) {
            if (part.geometry == assetIds.size.toLong()) assetIds += ids.next()
            volumeIds += ids.next()
        }
        return volumeIds to assetIds
    }

    /** An object per volume, each with fresh instances for all [instances] of the source (`allocateSeparatedObjectIdentities`). */
    private fun separated(volumeIds: List<String>, instances: Int): List<ProjectIntents.SeparatedObject> = volumeIds.map { volumeId ->
        ProjectIntents.SeparatedObject(units(volumeId), units(ids.next()), ids.next(instances).map(::units))
    }

    /** A split prepared on the authority, staged and executed there as one step; the prepared split is closed either way. */
    private fun <T> stageSplit(split: ProjectVolumeSplit, stage: ProjectIntents.VolumeSplitStage, result: T): CompletableFuture<T> =
        outcome(actor.stage { session, _ -> session.stageVolumeSplit(split, stage) })
            .whenComplete { _, _ -> split.close() }
            .thenApply { outcome ->
                stagedStep(outcome)
                result
            }

    /** A split planned on the authority: the existing volumes' promotion as an intent, or prepared components to stage. */
    private sealed interface SplitPlan<T> {
        class Promote<T>(val edit: Edit<T>, val guard: ProjectIntents.SessionGuard) : SplitPlan<T>
        class Components<T>(val split: ProjectVolumeSplit, val stage: ProjectIntents.VolumeSplitStage, val result: T) : SplitPlan<T>
    }

    /** Plans a split on the authority with [plan], then commits it: an intent under the planned state's guard, or the staged components. */
    private fun <T> split(plan: (ProjectSession) -> SplitPlan<T>): CompletableFuture<T> = refreshed(
        outcome(actor.inspect(plan)).thenCompose { result ->
            @Suppress("UNCHECKED_CAST")
            when (val planned = ((result as? ProjectOutcome.Inspected) ?: throw failure(result, null)).result.getOrThrow() as SplitPlan<T>) {
                is SplitPlan.Promote -> commit(planned.guard, planned.edit)
                is SplitPlan.Components -> stageSplit(planned.split, planned.stage, planned.result)
            }
        },
    )

    /**
     * What Split to Objects will replace, for the operator to confirm (the
     * browser's `getSplitToObjectsConfirmation`): the object of the primary
     * selected instance, how it splits — its volumes promoted, or its one
     * volume separated by connected body —, its triangles and the instances
     * the split replaces. A selection without a primary instance, or an
     * object the workspace would not split, fails in the browser's words.
     */
    fun splitToObjectsConfirmation(): CompletableFuture<SplitConfirmation> = inspect { session ->
        val selection = whole(session)
        val instanceId = primaryInstance(selection, "Split to Objects requires a primary selected model instance")
        session.snapshot().use { snapshot ->
            val source = splitSource(snapshot, instanceId, SplitTarget.OBJECTS)
            SplitConfirmation(
                source.objectName, source.strategy, source.volumeIds.size, source.triangleCount, source.instanceIds,
                snapshot.revision(), snapshot.hash(), selection, source.plateId, source.objectId, instanceId,
            )
        }
    }

    /**
     * Split to Objects of a [confirmation] the operator accepted (the
     * browser's `splitSelectedToObjects`), as one undoable "Split to
     * objects": the object's volumes promoted to objects of their own
     * (`separateObjectVolumes`), or its one volume's connected bodies staged
     * as objects, each with an instance for every instance of the source.
     * The project or the selection having changed since refuses it as stale;
     * a source the workspace would not split fails in the browser's words.
     */
    fun splitSelectedToObjects(confirmation: SplitConfirmation): CompletableFuture<SplitToObjectsResult> = split { session ->
        session.snapshot().use { snapshot ->
            val selection = whole(session)
            val primary = (selection.primary as? ProjectIntents.SelectionEntity.Instance)?.value?.let(::text)
            if (snapshot.revision() != confirmation.revision || snapshot.hash() != confirmation.hash ||
                selection != confirmation.selection || primary != confirmation.primaryInstanceId
            ) {
                throw ProjectFailure(STALE_SPLIT)
            }
            val source = splitSource(snapshot, confirmation.primaryInstanceId, SplitTarget.OBJECTS)
            if (source.plateId != confirmation.plateId || source.objectId != confirmation.objectId) throw ProjectFailure(STALE_SPLIT)
            fun result(identities: List<ProjectIntents.SeparatedObject>) =
                SplitToObjectsResult(identities.map { text(it.objectId) }, identities.flatMap { it.instanceIds.map(::text) })
            if (source.volumeIds.size > 1) {
                val identities = separated(source.volumeIds, source.instanceIds.size)
                val command = ProjectIntents.Command.SeparateObjectVolumes(
                    ProjectIntents.SeparateObjectVolumes(
                        ProjectIntents.SettingsGuard(snapshot.revision(), units(snapshot.hash())), units(source.objectId), identities,
                    ),
                )
                SplitPlan.Promote(Edit(listOf(command), result(identities)), guardOf(session, snapshot))
            } else {
                val (prepared, preview) = prepareSplit(session, source.volumeIds.single())
                try {
                    val (volumeIds, assetIds) = drawSplitIds(preview)
                    val identities = separated(volumeIds, source.instanceIds.size)
                    val stage = ProjectIntents.VolumeSplitStage(
                        volumeIds.map(::units), assetIds.map(::units), ProjectIntents.OptionalSeparatedObjects.Value(identities),
                    )
                    SplitPlan.Components(prepared, stage, result(identities))
                } catch (failure: Throwable) {
                    prepared.close()
                    throw failure
                }
            }
        }
    }

    /**
     * Split to Parts of the primary selected instance's object (the browser's
     * `splitSelectedToParts`): its one volume's connected bodies staged as
     * parts of the same object, one undoable "Split volume to parts". A
     * selection without a primary instance, an object that already has parts
     * or one the workspace would not split fails in the browser's words.
     */
    fun splitSelectedToParts(): CompletableFuture<SplitToPartsResult> = split { session ->
        val instanceId = primaryInstance(whole(session), "Split to Parts requires an instance selection")
        val source = session.snapshot().use { splitSource(it, instanceId, SplitTarget.PARTS) }
        val (prepared, preview) = prepareSplit(session, source.volumeIds.single())
        try {
            val (volumeIds, assetIds) = drawSplitIds(preview)
            val stage = ProjectIntents.VolumeSplitStage(
                volumeIds.map(::units), assetIds.map(::units), ProjectIntents.OptionalSeparatedObjects.Absent(ProjectIntents.Empty),
            )
            SplitPlan.Components(prepared, stage, SplitToPartsResult(preview.parts.size, source.objectName))
        } catch (failure: Throwable) {
            prepared.close()
            throw failure
        }
    }

    /**
     * Planar Cut of the primary selected instance's first model volume using
     * [configuration], staged as parts of the same object ([toObjects] false)
     * or separate objects ([toObjects] true) in one undoable step.
     */
    fun cutSelected(configuration: PlanarCutConfiguration, toObjects: Boolean = configuration.toObjects): CompletableFuture<PlanarCutResult> = refreshed(
        outcome(
            actor.inspect { session ->
                val instanceId = primaryInstance(whole(session), "Cut requires a primary selected model instance")
                val (volumeId, objectName, instanceCount) = session.snapshot().use { snapshot ->
                    snapshot.query().use { root ->
                        val inst = ProjectFacts.instance(root, instanceId) ?: throw ProjectFailure("Unknown instance $instanceId")
                        val objName = ProjectFacts.objectNode(root, inst.objectId)?.use { ProjectFacts.text(it, QueryText.NAME) }?.ifEmpty { null } ?: inst.objectId
                        val objFacts = ProjectFacts.objects(root, inst.plateId).firstOrNull { it.id == inst.objectId }
                            ?: throw ProjectFailure("Unknown object ${inst.objectId}")
                        val firstVolId = objFacts.volumes.firstOrNull { it.model }?.id
                            ?: throw ProjectFailure("Selected object has no model volume to cut")
                        Triple(firstVolId, objName, objFacts.instances.size)
                    }
                }
                val request = ProjectIntents.PlanarCutRequest(
                    units(volumeId),
                    configuration.zMm,
                    configuration.normal,
                    configuration.keepUpper,
                    configuration.keepLower,
                    configuration.placeUpperOnCut,
                    configuration.placeLowerOnCut,
                    configuration.confirmClearPaint,
                    configuration.connectors,
                )
                val prepared = session.captureGuard().use { guard -> session.planarCut(guard, request) }
                try {
                    val preview = when (val reply = prepared.reply()) {
                        is ProjectIntents.PlanarCutReply.Refused -> throw ProjectFailure(text(reply.value.message))
                        is ProjectIntents.PlanarCutReply.Prepared -> reply.value
                    }
                    val volumeIds = preview.parts.map { ids.next() }
                    val assetIds = preview.parts.map { ids.next() }
                    val objects = if (toObjects && volumeIds.size > 1) {
                        ProjectIntents.OptionalSeparatedObjects.Value(separated(volumeIds.drop(1), instanceCount))
                    } else {
                        ProjectIntents.OptionalSeparatedObjects.Absent(ProjectIntents.Empty)
                    }
                    val stage = ProjectIntents.PlanarCutStage(
                        volumeIds.map(::units),
                        assetIds.map(::units),
                        objects,
                    )
                    Triple(prepared, stage, PlanarCutResult(preview.parts.size, preview.contourLoopCount, toObjects, objectName))
                } catch (failure: Throwable) {
                    prepared.close()
                    throw failure
                }
            },
        ).thenCompose { result ->
            @Suppress("UNCHECKED_CAST")
            val inspected = ((result as? ProjectOutcome.Inspected) ?: throw failure(result, null)).result.getOrThrow() as Triple<ProjectPlanarCut, ProjectIntents.PlanarCutStage, PlanarCutResult>
            val (prepared, stage, cutResult) = inspected
            outcome(actor.stage { session, _ -> session.stagePlanarCut(prepared, stage) })
                .whenComplete { _, _ -> prepared.close() }
                .thenApply { outcome ->
                    stagedStep(outcome)
                    cutResult
                }
        },
    )

    /** The simplify preview shown, until it is applied or cancelled (the browser's `simplifyPreview`). */
    @Volatile var simplifyPreview: SimplifyPreview? = null
        private set

    /** Shows [preview] (or none) in place of [expected] and reads the actions that enables (Apply, Cancel); false when another was shown meanwhile. */
    private fun showPreview(preview: SimplifyPreview?, expected: SimplifyPreview?): Boolean {
        synchronized(lock) {
            if (simplifyPreview !== expected) return false
            simplifyPreview = preview
        }
        if (expected !== preview) expected?.parts?.forEach(SimplifyPart::release)
        refreshActions()
        return true
    }

    /** The volumes the workspace's Simplify takes: the model parts the selection paints ([ProjectFacts.selectedModelParts]). */
    private fun simplifyTargets(session: ProjectSession, root: ProjectQueryNode): List<VolumeFacts> =
        ProjectFacts.selectedModelParts(root, whole(session).refs)

    private fun simplifyRequest(volumeId: String, configuration: SimplifyConfiguration) =
        ProjectIntents.VolumeSimplifyRequest(units(volumeId), configuration.useCount, configuration.decimateRatio, configuration.maxError)

    /**
     * The Simplify panel's Preview (`previewSimplify`): every part the
     * selection simplifies decimated with [configuration] and shown, nothing
     * installed — the preview before dropped. Answers the preview, nothing
     * selected, or nothing to simplify (no part would lose a triangle); a part
     * the workspace cannot simplify fails in the browser's words.
     */
    fun previewSimplify(configuration: SimplifyConfiguration): CompletableFuture<SimplifyPreviewResult> {
        cancelSimplifyPreview()
        return inspect { session ->
            session.snapshot().use { snapshot ->
                val targets = snapshot.query().use { root -> simplifyTargets(session, root) }
                if (targets.isEmpty()) return@inspect SimplifyPreviewResult.NothingSelected
                val revision = snapshot.revision()
                val parts = ArrayList<SimplifyPart>()
                try {
                    session.captureGuard().use { guard ->
                        for (volume in targets) {
                            val run = session.volumeSimplify(guard, simplifyRequest(volume.id, configuration))
                            when (val reply = run.reply()) {
                                is ProjectIntents.VolumeSimplifyReply.Prepared -> parts += SimplifyPart(
                                    volume.id, reply.value.beforeTriangles, reply.value.afterTriangles, reply.value.vertexCount,
                                    reply.value.stoppedOnError, text(reply.value.digest), reply.value.byteLength,
                                    volume.assetId, volume.topologyRevision, revision, run,
                                )
                                is ProjectIntents.VolumeSimplifyReply.Unchanged -> run.close()
                                is ProjectIntents.VolumeSimplifyReply.Refused -> {
                                    run.close()
                                    throw ProjectFailure(text(reply.value.message))
                                }
                            }
                        }
                    }
                } catch (failure: Throwable) {
                    parts.forEach(SimplifyPart::release)
                    throw failure
                }
                if (parts.isEmpty()) return@inspect SimplifyPreviewResult.NothingToSimplify(configuration.useCount)
                val preview = SimplifyPreview(configuration, parts)
                if (!showPreview(preview, null)) {
                    // Another preview was shown meanwhile: this one is not.
                    parts.forEach(SimplifyPart::release)
                    throw ProjectFailure("The project changed meanwhile; try again.")
                }
                SimplifyPreviewResult.Previewing(preview)
            }
        }
    }

    /** The panel's Cancel (`cancelSimplifyPreview`): the preview is dropped; the project never changed. Answers whether one was shown. */
    fun cancelSimplifyPreview(): Boolean {
        val shown = simplifyPreview ?: return false
        return showPreview(null, shown)
    }

    /**
     * One previewed part installed as one "Replace mesh topology" under a
     * fresh asset ID (`applyPreparedSimplify`), guarded as the browser guards
     * it, by the part's mesh alone: a volume whose mesh changed since the
     * preview is refused in the browser's words, and one that did not is
     * installed even after other edits — the same decimation of the same mesh
     * run again, which must give the previewed bytes, when the session's
     * state moved on.
     */
    private fun applyPart(part: SimplifyPart, configuration: SimplifyConfiguration): CompletableFuture<Unit> {
        val refusal = java.util.concurrent.atomic.AtomicReference<String?>()
        return outcome(
            actor.stage { session, guard ->
                val stage = ProjectIntents.VolumeSimplifyStage(units(ids.next()))
                val now = session.snapshot().use { snapshot ->
                    snapshot.query().use { root -> ProjectFacts.objects(root).firstNotNullOfOrNull { o -> o.volumes.firstOrNull { it.id == part.volumeId } } }
                }
                val stale = when {
                    now == null -> "is missing"
                    now.assetId != part.assetId -> "changed mesh asset"
                    now.topologyRevision != part.topologyRevision -> "changed topology revision"
                    now.triangleCount != part.beforeTriangles -> "changed triangle count"
                    else -> null
                }
                if (stale != null) {
                    refusal.set("Stale topology guard: volume ${part.volumeId} $stale")
                    return@stage null
                }
                val held = synchronized(part) { part.run }
                if (held == null) {
                    refusal.set("There is no simplify preview to apply.")
                    return@stage null
                }
                try {
                    session.stageVolumeSimplify(held, stage)
                } catch (moved: IllegalStateException) {
                    if (moved.message != "stale") throw moved
                    session.volumeSimplify(guard, simplifyRequest(part.volumeId, configuration)).use { again ->
                        val prepared = again.reply() as? ProjectIntents.VolumeSimplifyReply.Prepared
                        if (prepared == null || text(prepared.value.digest) != part.digest) {
                            refusal.set("Stale topology guard: volume ${part.volumeId} asset topology changed")
                            null
                        } else {
                            session.stageVolumeSimplify(again, stage)
                        }
                    }
                }
            },
        ).thenApply { result ->
            refusal.get()?.let { throw ProjectFailure(it) }
            if (!stagedStep(result)) throw ProjectFailure("Unexpected answer from the project.")
        }
    }

    /**
     * The panel's Apply (`applySimplifyPreview`): exactly the previewed
     * meshes installed, part by part, each its own "Replace mesh topology";
     * the preview is gone either way. A part refused (its mesh changed under
     * the preview) stops there in the browser's words, the parts before it
     * installed. Answers what was installed, or null without a preview.
     */
    fun applySimplifyPreview(): CompletableFuture<SimplifyApplied?> {
        val preview = simplifyPreview ?: return CompletableFuture.completedFuture(null)
        fun from(index: Int): CompletableFuture<Unit> =
            if (index == preview.parts.size) CompletableFuture.completedFuture(Unit)
            else applyPart(preview.parts[index], preview.configuration).thenCompose { from(index + 1) }
        return refreshed(
            from(0).handle { _, error ->
                showPreview(null, preview)
                if (error != null) throw (error as? java.util.concurrent.CompletionException)?.cause ?: error
                SimplifyApplied(preview.parts.size, preview.beforeTriangles, preview.afterTriangles)
            },
        )
    }

    /**
     * The menu's Simplify (`simplify_model`, the browser's
     * `simplifySelected`): each part the selection simplifies decimated by
     * [decimateRatio] percent of its triangles and installed at once, each a
     * "Replace mesh topology"; a part with nothing to remove is left. Answers
     * the parts changed and the triangles before and after (the unchanged
     * counted), or null with nothing selected; a part the workspace cannot
     * simplify stops there in the browser's words.
     */
    fun simplifySelected(decimateRatio: Double = 50.0): CompletableFuture<SimplifyApplied?> {
        val configuration = SimplifyConfiguration(useCount = true, decimateRatio = decimateRatio, maxError = SIMPLIFY_DEFAULT_MAX_ERROR)
        var before = 0L
        var after = 0L
        var changed = 0
        fun from(targets: List<String>, index: Int): CompletableFuture<SimplifyApplied?> {
            if (index == targets.size) return CompletableFuture.completedFuture(SimplifyApplied(changed, before, after))
            val refusal = java.util.concurrent.atomic.AtomicReference<String?>()
            val counts = java.util.concurrent.atomic.AtomicReference<Pair<Long, Long>?>()
            return outcome(
                actor.stage { session, guard ->
                    session.volumeSimplify(guard, simplifyRequest(targets[index], configuration)).use { run ->
                        when (val reply = run.reply()) {
                            is ProjectIntents.VolumeSimplifyReply.Prepared -> {
                                counts.set(reply.value.beforeTriangles to reply.value.afterTriangles)
                                session.stageVolumeSimplify(run, ProjectIntents.VolumeSimplifyStage(units(ids.next())))
                            }
                            is ProjectIntents.VolumeSimplifyReply.Unchanged -> {
                                counts.set(reply.value.triangleCount to reply.value.triangleCount)
                                null
                            }
                            is ProjectIntents.VolumeSimplifyReply.Refused -> {
                                refusal.set(text(reply.value.message))
                                null
                            }
                        }
                    }
                },
            ).thenCompose { result ->
                refusal.get()?.let { throw ProjectFailure(it) }
                stagedStep(result)
                val (was, now) = counts.get() ?: throw failure(result, null)
                before += was
                after += now
                if (now < was) changed++
                from(targets, index + 1)
            }
        }
        return refreshed(
            inspect { session -> session.snapshot().use { snapshot -> snapshot.query().use { root -> simplifyTargets(session, root).map { it.id } } } }
                .thenCompose { targets -> if (targets.isEmpty()) CompletableFuture.completedFuture(null) else from(targets, 0) },
        )
    }

    /** Measure captures by mesh asset, least recently used first (the browser keeps its extractors by asset). */
    private val measured = object : LinkedHashMap<String, ProjectMeasureVolume>(MEASURE_CAPTURES, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, ProjectMeasureVolume>): Boolean =
            (size > MEASURE_CAPTURES).also { if (it) eldest.value.close() }
    }

    /**
     * A Measure pick (`pickMeasureFeature`): the feature the workspace claims
     * at volume-local [point] on facet [triangle] of volume [volumeId], as
     * instance [instanceId] places it, in printer millimetres
     * ([ProjectMeasures.placedTransform]), with its one-line description. A
     * hole an uneven scale distorts answers the browser's words
     * ([MeasurePickResult.Uneven]); a volume or facet the core cannot measure
     * fails in its words.
     */
    fun measurePick(instanceId: String, volumeId: String, triangle: Long, point: List<Double>): CompletableFuture<MeasurePickResult> = inspect { session ->
        val placed = session.snapshot().use { snapshot ->
            snapshot.query().use { root ->
                ProjectFacts.objects(root).firstNotNullOfOrNull { o ->
                    val instance = o.instances.firstOrNull { it.first == instanceId }
                    val volume = o.volumes.firstOrNull { it.id == volumeId }
                    if (instance == null || volume == null) null else volume.assetId to ProjectMeasures.placedTransform(instance.second, volume.transform)
                }
            }
        } ?: throw ProjectFailure("Click a model surface to measure it.")
        val (assetId, transform) = placed
        val capture = synchronized(measured) { measured[assetId] } ?: session.measureVolume(ProjectIntents.MeasureVolumeRequest(units(volumeId))).let { fresh ->
            when (val reply = fresh.reply()) {
                is ProjectIntents.MeasureVolumeReply.Refused -> {
                    fresh.close()
                    throw ProjectFailure(text(reply.value.message))
                }
                is ProjectIntents.MeasureVolumeReply.Captured -> synchronized(measured) {
                    measured.getOrPut(assetId) { fresh }.also { if (it !== fresh) fresh.close() }
                }
            }
        }
        when (val reply = capture.feature(ProjectIntents.MeasureFeatureRequest(triangle, point, false, ProjectIntents.OptionalWorldTransform.Value(transform)))) {
            is ProjectIntents.MeasureFeatureReply.Feature -> MeasurePickResult.Picked(MeasurePick(reply.value.feature, text(reply.value.summary), instanceId))
            is ProjectIntents.MeasureFeatureReply.Refused ->
                if (reply.value.code == ProjectIntents.MeasureRefusalCode.UnevenScale) MeasurePickResult.Uneven(text(reply.value.message))
                else throw ProjectFailure(text(reply.value.message))
        }
    }

    /** The measurement of two picks (`measureSurfaceFeatures`): distances, their X/Y/Z parts and the angle; null when it is not finite. */
    fun measure(first: MeasurePick, second: MeasurePick): ProjectIntents.MeasureResult? =
        (ProjectMeasureVolume.measure(ProjectIntents.MeasureRequest(first.feature, second.feature)) as? ProjectIntents.MeasureReply.Measured)?.value

    // ---- Smart Paint: assistant proposal projection and batch intent planning ----

    /** Describe geometry for Smart Paint (bounding extent and triangle count only). */
    fun smartPaintDescribe(volumeId: String): CompletableFuture<String> =
        inspect { session -> session.smartPaintDescribeGeometry(volumeId) }

    /** Project an assistant proposal onto volume triangles. */
    fun smartPaintProject(volumeId: String, proposalJson: String): CompletableFuture<String> =
        inspect { session -> session.smartPaintProject(volumeId, proposalJson) }

    /** Build an atomic batch intent string applying region assignments. */
    fun smartPaintBuildBatch(
        volumeId: String,
        channel: String,
        proposalJson: String,
        assignmentsJson: String,
    ): CompletableFuture<String> =
        inspect { session -> session.smartPaintBuildBatch(volumeId, channel, proposalJson, assignmentsJson) }

    /** Apply Smart Paint batch intent to the project as an undoable step. */
    fun applySmartPaintBatch(batchIntentJson: String): CompletableFuture<Unit> {
        val batch = ProjectIntents.decodeBatch(batchIntentJson)
        return transaction(text(batch.label), batch.commands)
    }

    /** The first selected model part volume ID, or the first model part on the active plate, or null. */
    fun selectedVolumeId(): CompletableFuture<String?> = inspect { session ->
        session.snapshot().use { snapshot ->
            snapshot.query().use { root ->
                simplifyTargets(session, root).firstOrNull()?.id
                    ?: (ProjectFacts.plates(root).firstOrNull { it.active } ?: ProjectFacts.plates(root).firstOrNull())?.let { plate ->
                        ProjectFacts.objects(root, plate.id)
                            .firstOrNull { it.instances.isNotEmpty() && it.volumes.any { v -> v.model } }
                            ?.volumes?.firstOrNull { v -> v.model }?.id
                    }
                    ?: ProjectFacts.objects(root)
                        .firstOrNull { it.instances.isNotEmpty() && it.volumes.any { v -> v.model } }
                        ?.volumes?.firstOrNull { v -> v.model }?.id
            }
        }
    }

    // ---- Assembly: the browser workspace's alignments of two Measure picks ----

    /**
     * One assembly alignment of the Measure tool's [picks] (the browser's
     * `applyAssemblyAlignment` over `planAssemblyStep`): refused before
     * anything is read without two picks on two models
     * ([ProjectAssemblies.refusal]); otherwise planned on the authority from
     * the second pick's instance as the state the guard names places it — gone
     * from the project, refused — by the core's pinned alignment of [kind]
     * (with its [parameter]: a gap in millimetres, a turn in degrees), and a
     * move committed as one guarded `setInstanceTransform` under the
     * workspace's next `single:<n>` gesture, "Transform instance", as the
     * browser's controller commits it; faces already aligned record nothing,
     * and the plan's refusal answers in the core's words.
     */
    fun alignAssembly(picks: List<MeasurePick>, kind: AssemblyKind, parameter: Double?): CompletableFuture<AssemblyAligned> {
        ProjectAssemblies.refusal(picks)?.let { return CompletableFuture.completedFuture(AssemblyAligned.Refused(it)) }
        val (first, second) = picks
        return answer { _, snapshot ->
            val current = snapshot.query().use { root ->
                ProjectFacts.objects(root).firstNotNullOfOrNull { o -> o.instances.firstOrNull { it.first == second.instanceId }?.second }
            } ?: return@answer Answer<AssemblyAligned>(AssemblyAligned.Refused(AssemblyPairing.GONE))
            when (val planned = ProjectAssemblies.plan(first, second, kind, parameter, current)) {
                is AssemblyAligned.Moved -> Answer(
                    planned,
                    ProjectIntents.Command.SetInstanceTransform(
                        ProjectIntents.SetInstanceTransform(
                            units(planned.instanceId), planned.transform, units(PlacementGestures.single(transformSequence.incrementAndGet())),
                        ),
                    ),
                )
                else -> Answer(planned)
            }
        }
    }

    // ---- Brim ears: the browser workspace's brim-ear tool over the shared core ----

    /** What a plan read on the authority answers, and the one command it commits under that state's guard, if any. */
    private class Answer<T>(val result: T, val command: ProjectIntents.Command? = null)

    /**
     * A plan read on the authority from the state and selection it reads
     * there, as [edit]'s, whose answer may commit nothing: its [Answer.command]
     * runs under that very state's guard, a change in between refusing it as
     * stale.
     */
    private fun <T> answer(plan: (ProjectSession, ProjectSnapshot) -> Answer<T>): CompletableFuture<T> = refreshed(
        outcome(actor.inspect { session -> session.snapshot().use { snapshot -> plan(session, snapshot) to guardOf(session, snapshot) } })
            .thenCompose { result ->
                @Suppress("UNCHECKED_CAST")
                val read = ((result as? ProjectOutcome.Inspected) ?: throw failure(result, null)).result.getOrThrow() as Pair<Answer<T>, ProjectIntents.SessionGuard>
                val (planned, guard) = read
                val command = planned.command ?: return@thenCompose CompletableFuture.completedFuture(planned.result)
                commit(guard, Edit(listOf(command), planned.result))
            },
    )

    /**
     * The one object brim ears go on (`brimEarTargetObject`): the object
     * owning the model parts the selection takes on the active plate
     * ([ProjectFacts.selectedModelParts] — every part on the plate when
     * nothing is selected), or none when they belong to several objects or
     * to none.
     */
    private fun brimEarTarget(session: ProjectSession, snapshot: ProjectSnapshot): String? = snapshot.query().use { root ->
        targetObject(root, ProjectFacts.selectedModelParts(root, whole(session).refs).mapTo(HashSet()) { it.id })
    }

    /** The one object on the active plate owning model parts among [parts], or none. */
    private fun targetObject(root: ProjectQueryNode, parts: Set<String>): String? {
        val plate = ProjectFacts.plates(root).firstOrNull { it.active } ?: return null
        return ProjectFacts.objects(root, plate.id).filter { o -> o.instances.isNotEmpty() && o.volumes.any { it.id in parts } }.map { it.id }.distinct().singleOrNull()
    }

    /** Object [objectId]'s view (`objectBrimEarView`): its ears, the stranded ones and its base; an unknown object refuses in the core's words. */
    private fun brimEarView(session: ProjectSession, objectId: String): ProjectIntents.BrimEarView =
        when (val reply = session.brimEarView(ProjectIntents.BrimEarViewRequest(units(objectId)))) {
            is ProjectIntents.BrimEarViewReply.View -> reply.value
            is ProjectIntents.BrimEarViewReply.Refused -> throw ProjectFailure(text(reply.value.message))
        }

    private fun baseOf(view: ProjectIntents.BrimEarView): Double? = (view.baseZMm as? ProjectIntents.OptionalFinite.Value)?.value

    /**
     * What the brim-ear tool shows now (`getBrimEarSnapshot`), read on the
     * authority: the object ears go on, its ears, the stranded ones and the
     * base a tap places at; an empty state when no single object is in scope.
     */
    fun brimEars(): CompletableFuture<BrimEarState> = inspect { session ->
        session.snapshot().use { snapshot ->
            val target = brimEarTarget(session, snapshot) ?: return@use BrimEarState()
            val view = brimEarView(session, target)
            BrimEarState(
                target,
                view.ears.map { BrimEarPoint(it.positionMm, it.headFrontRadiusMm) },
                view.stranded.map { it.toInt() },
                baseOf(view),
            )
        }
    }

    private fun addBrimEar(session: ProjectSession, objectId: String, point: List<Double>, radiusMm: Double): Answer<Unit> {
        // An ear is a first-layer feature: it sits at the object's base, wherever on the model the tap landed,
        // since the pinned engine drops an ear above the bed (`placeBrimEar`); without a base, where it landed.
        val z = baseOf(brimEarView(session, objectId)) ?: point[2]
        return Answer(Unit, ProjectIntents.Command.AddBrimEar(ProjectIntents.AddBrimEar(units(objectId), ProjectIntents.BrimEar(listOf(point[0], point[1], z), radiusMm))))
    }

    /**
     * One ear on object [objectId] at [pointMm] in the object's own frame
     * (only its X and Y; it sits at the object's base) with front radius
     * [radiusMm], as one "Place brim ear" step (the controller's
     * `addBrimEar`). A radius outside 0.1–20 mm is refused in the core's
     * words.
     */
    fun placeBrimEar(objectId: String, pointMm: List<Double>, radiusMm: Double): CompletableFuture<Unit> = later {
        require(pointMm.size == 3) { "A point has three coordinates" }
        answer { session, _ -> addBrimEar(session, objectId, pointMm, radiusMm) }
    }

    /**
     * A tap's ear (`placeBrimEar`): the tap met part [volumeId] of object
     * [objectId] at [pointMm], in the part's own millimetres; the ear goes
     * where that is in the object's frame ([ProjectBrimEars.objectPoint]), at
     * the object's base, as one "Place brim ear" step.
     */
    fun placeBrimEarOnPart(objectId: String, volumeId: String, pointMm: List<Double>, radiusMm: Double): CompletableFuture<Unit> = later {
        require(pointMm.size == 3) { "A point has three coordinates" }
        answer { session, snapshot ->
            val volume = snapshot.query().use { root -> ProjectFacts.objects(root).firstOrNull { it.id == objectId }?.volumes?.firstOrNull { it.id == volumeId } }
                ?: throw ProjectFailure("Unknown volume $volumeId")
            addBrimEar(session, objectId, ProjectBrimEars.objectPoint(volume.transform, pointMm), radiusMm)
        }
    }

    /**
     * "Place brim ears automatically" (`brim_ears_auto`, `autoPlaceBrimEars`):
     * the outward corners of the target object's first layer that would
     * lift, found by the core's detector with front radius [radiusMm], as one
     * "Place brim ears" step — or why none were placed.
     */
    fun autoPlaceBrimEars(radiusMm: Double): CompletableFuture<BrimEarAuto> = answer { session, snapshot ->
        val target = brimEarTarget(session, snapshot) ?: return@answer Answer(BrimEarAuto.NoTarget)
        if (baseOf(brimEarView(session, target)) == null) return@answer Answer(BrimEarAuto.NoGeometry)
        val request = ProjectIntents.BrimEarDetectRequest(
            units(target), ProjectBrimEars.MAX_ANGLE_DEG, ProjectBrimEars.DETECTION_RADIUS_MM, radiusMm,
            ProjectIntents.OptionalFinite.Absent(ProjectIntents.Empty),
        )
        when (val reply = session.detectBrimEars(request)) {
            is ProjectIntents.BrimEarDetectReply.Refused -> Answer(BrimEarAuto.NoGeometry)
            is ProjectIntents.BrimEarDetectReply.Detected -> {
                val ears = reply.value.ears
                if (ears.isEmpty()) {
                    Answer(BrimEarAuto.NoEars((reply.value.reason as? ProjectIntents.OptionalText.Value)?.value?.let(::text)))
                } else {
                    Answer(
                        BrimEarAuto.Placed(ears.size),
                        ProjectIntents.Command.AddBrimEars(
                            ProjectIntents.AddBrimEars(units(target), ears.map { ProjectIntents.BrimEar(it.positionMm, it.headFrontRadiusMm) }),
                        ),
                    )
                }
            }
        }
    }

    /** "Clear brim ears" (`brim_ears_clear`): every ear of the target object as one "Clear brim ears" step, or why there was nothing to clear. */
    fun clearBrimEars(): CompletableFuture<BrimEarClear> = answer { session, snapshot ->
        val target = brimEarTarget(session, snapshot) ?: return@answer Answer(BrimEarClear.NO_TARGET)
        if (brimEarView(session, target).ears.isEmpty()) return@answer Answer(BrimEarClear.NO_EARS)
        Answer(BrimEarClear.CLEARED, ProjectIntents.Command.ClearBrimEars(ProjectIntents.ClearBrimEars(units(target))))
    }

    /**
     * "Remove a brim ear" (`brim_ears_remove`): ear [index] of the target
     * object as one "Remove brim ear" step (undo puts it back at its index);
     * false, with nothing done, without a single target object.
     */
    fun removeBrimEar(index: Long): CompletableFuture<Boolean> = answer { session, snapshot ->
        val target = brimEarTarget(session, snapshot) ?: return@answer Answer(false)
        Answer(true, ProjectIntents.Command.RemoveBrimEar(ProjectIntents.RemoveBrimEar(units(target), index)))
    }

    // ---- Drawn parts: the browser workspace's Emboss and SVG part tools over the shared core ----

    /**
     * What the Emboss and SVG part tools act on, read from [snapshot] and the
     * selection: the one object the selection's model parts belong to
     * (`brimEarTargetObject`), and the selection's one model part when it is
     * embossed text or an SVG part (`embossTargetVolume`, `svgTargetVolume`,
     * through [ProjectSession.drawnPart]).
     */
    private fun drawnTarget(session: ProjectSession, snapshot: ProjectSnapshot): DrawnPartTarget = snapshot.query().use { root ->
        val parts = ProjectFacts.selectedModelParts(root, whole(session).refs).map { it.id }
        val single = parts.singleOrNull()
        val drawn = single?.let { session.drawnPart(ProjectIntents.DrawnPartRequest(units(it))) } as? ProjectIntents.DrawnPartReply.Part
        DrawnPartTarget(
            targetObject(root, parts.toSet()),
            single.takeIf { drawn?.value?.text == true },
            single.takeIf { drawn?.value?.svg == true },
        )
    }

    /** What the Emboss and SVG part tools act on now, read on the authority. */
    fun drawnPartTarget(): CompletableFuture<DrawnPartTarget> = inspect { session -> session.snapshot().use { drawnTarget(session, it) } }

    /**
     * Stages a drawn part on the authority from the state and selection it
     * reads there, as the browser's tools apply: [plan] chooses the target
     * (none: nothing staged), and the answer it records is what the step
     * answers once committed — a refused cut stages nothing and answers so.
     */
    private fun <T> drawn(plan: (ProjectSession, DrawnPartTarget, java.util.concurrent.atomic.AtomicReference<T>) -> ProjectStagedInput?): CompletableFuture<T> {
        val answer = java.util.concurrent.atomic.AtomicReference<T>()
        return refreshed(
            outcome(actor.stage { session, _ ->
                session.snapshot().use { snapshot -> plan(session, drawnTarget(session, snapshot), answer) }
            }).thenApply { outcome ->
                stagedStep(outcome)
                answer.get() ?: throw failure(outcome, null)
            },
        )
    }

    /**
     * "Add embossed text" (`emboss_apply`, the workspace's `applyEmboss`):
     * [configuration] cut with [font] as a new text part of the one object
     * in scope (placed at the object's origin, as the browser places it), or
     * as a re-cut of the selected text part — one "Add embossed text" or
     * "Edit embossed text" step. The part's identity (a volume, then an
     * asset) is drawn before the cut, as the browser draws it, so a cut the
     * core refuses still spends it.
     */
    fun applyEmboss(font: ProjectEmbossFont, configuration: ProjectIntents.EmbossConfiguration): CompletableFuture<EmbossApplied> =
        drawn { session, target, answer ->
            val recut = target.textVolumeId
            val objectId = target.objectId
            if (recut == null && objectId == null) {
                answer.set(EmbossApplied.NoTarget)
                return@drawn null
            }
            val (volumeId, assetId) = ids.next(2)
            val request = ProjectIntents.EmbossSessionTextRequest(
                objectId?.let { ProjectIntents.OptionalId.Value(units(it)) } ?: ProjectIntents.OptionalId.Absent(ProjectIntents.Empty),
                recut?.let { ProjectIntents.OptionalId.Value(units(it)) } ?: ProjectIntents.OptionalId.Absent(ProjectIntents.Empty),
                if (recut == null) ProjectIntents.OptionalTransform.Value(IDENTITY) else ProjectIntents.OptionalTransform.Absent(ProjectIntents.Empty),
                configuration,
            )
            session.prepareEmbossText(font, request).use { emboss ->
                when (val reply = emboss.reply()) {
                    is ProjectIntents.EmbossReply.Refused -> {
                        answer.set(EmbossApplied.Failed(text(reply.value.message)))
                        null
                    }
                    is ProjectIntents.EmbossReply.Prepared -> {
                        answer.set(EmbossApplied.Cut(recut ?: volumeId, recut != null, reply.value))
                        session.stageEmboss(
                            emboss,
                            if (recut != null) ProjectIntents.EmbossStage.Edit(ProjectIntents.EmbossEdit(units(recut), units(assetId)))
                            else ProjectIntents.EmbossStage.Add(ProjectIntents.EmbossAdd(units(objectId!!), units(volumeId), units(assetId), IDENTITY)),
                        )
                    }
                }
            }
        }

    /**
     * "Add SVG part" (`svg_apply`, the workspace's `applySvgPart`): the
     * drawing [drawing] (the file's bytes) cut with [request] as a new part
     * of the one object in scope, named after the file, or as a re-cut of
     * the selected SVG part — one "Add SVG part" or "Edit SVG part" step. Its
     * identity (a volume, an asset and the drawing's asset) is drawn before
     * the cut, as the browser draws it.
     */
    fun applySvgPart(drawing: ByteArray, request: ProjectIntents.SvgPartRequest): CompletableFuture<SvgPartApplied> =
        drawn { session, target, answer ->
            val recut = target.svgVolumeId
            val objectId = target.objectId
            if (recut == null && objectId == null) {
                answer.set(SvgPartApplied.NoTarget)
                return@drawn null
            }
            val (volumeId, assetId, drawingId) = ids.next(3)
            ProjectSvgPart.prepare(request, drawing).use { svg ->
                when (val reply = svg.reply()) {
                    is ProjectIntents.SvgPartReply.Refused -> {
                        answer.set(SvgPartApplied.Failed(text(reply.value.message)))
                        null
                    }
                    is ProjectIntents.SvgPartReply.Prepared -> {
                        answer.set(SvgPartApplied.Cut(recut ?: volumeId, recut != null, reply.value))
                        session.stageSvgPart(
                            svg,
                            if (recut != null) ProjectIntents.SvgPartStage.Edit(ProjectIntents.SvgPartEdit(units(recut), units(assetId), units(drawingId)))
                            else ProjectIntents.SvgPartStage.Add(ProjectIntents.SvgPartAdd(units(objectId!!), units(volumeId), units(assetId), units(drawingId), IDENTITY)),
                        )
                    }
                }
            }
        }

    // ---- The wipe tower: the browser workspace's auto-placement over the shared core ----

    /**
     * "Auto-place Wipe Tower" (`auto_place_wipe`, the workspace's
     * `autoPlaceWipeTower`): the active plate's tower moved to the corner or
     * edge of its printable rectangle with the most room around its whole
     * printed footprint (`placement::wipe_tower`), enabled, keeping its
     * rotation and filament, as one "Auto-place wipe tower" step — nothing
     * when it is already there. The bed is the workspace's
     * ([ProjectSnapshot.workspaceBed]): its size always, and its printable
     * rectangle when [fromProfile] (a chosen catalog profile states it, which
     * the browser hands over from its profile); otherwise the planner reads
     * the plate's, then the project's, `printable_area`. Answers the pick;
     * a plate the planner refuses fails in its words.
     */
    fun autoPlaceWipeTower(fromProfile: Boolean): CompletableFuture<ProjectIntents.WipeTowerPick?> = answer { session, snapshot ->
        val plate = snapshot.query().use { root -> ProjectFacts.plates(root).firstOrNull { it.active } } ?: return@answer Answer(null)
        val bed = snapshot.workspaceBed(plate.id)
        val rectangle = bed.printableArea?.takeIf { fromProfile }?.let { ProjectIntents.WipeTowerRect(it.xMin, it.yMin, it.xMax, it.yMax) }
        val absent = ProjectIntents.OptionalFinite.Absent(ProjectIntents.Empty)
        val request = ProjectIntents.WipeTowerRequest(
            units(plate.id),
            rectangle?.let { ProjectIntents.OptionalWipeTowerRect.Value(it) } ?: ProjectIntents.OptionalWipeTowerRect.Absent(ProjectIntents.Empty),
            ProjectIntents.OptionalPlanarPosition.Value(listOf(bed.widthMm, bed.depthMm)),
            absent, absent, absent, absent,
            ProjectIntents.OptionalWipeTowerBias.Absent(ProjectIntents.Empty),
            ProjectIntents.OptionalVolumeRoleNames.Absent(ProjectIntents.Empty),
        )
        when (val reply = session.planWipeTower(request)) {
            is ProjectIntents.WipeTowerReply.Refused -> throw ProjectFailure(text(reply.value.message))
            is ProjectIntents.WipeTowerReply.Plan -> Answer(
                reply.value.pick,
                ProjectIntents.Command.SetPlateWipeTower(
                    ProjectIntents.SetPlateWipeTower(
                        units(plate.id),
                        ProjectIntents.OptionalWipeTower.Value(reply.value.wipeTower),
                        ProjectIntents.OptionalText.Absent(ProjectIntents.Empty),
                    ),
                ),
            )
        }
    }

    /** Disables or removes the wipe tower from the active plate. */
    fun disableWipeTower(): CompletableFuture<Boolean> = answer { _, snapshot ->
        val plate = snapshot.query().use { root -> ProjectFacts.plates(root).firstOrNull { it.active } }
            ?: throw ProjectFailure("No active plate found")
        val command = ProjectIntents.Command.SetPlateWipeTower(
            ProjectIntents.SetPlateWipeTower(
                units(plate.id),
                ProjectIntents.OptionalWipeTower.Absent(ProjectIntents.Empty),
                ProjectIntents.OptionalText.Value(units("Disable wipe tower")),
            )
        )
        Answer(true, command)
    }

    /**
     * The ghost the Workspace draws for the active plate's wipe tower (the
     * browser's `rebuildWipeTowerGhost` over `wipeTowerGhost.ts`), read on the
     * authority: the tower's square body at its position, as wide as the
     * footprint the preflight checks, as tall as the plate's tallest model part
     * (or the stand-in), and the margin its brim and rib wall print outside it.
     * Null without an active plate or an enabled tower; a tower the core will
     * not draw (a box that is not finite) draws nothing, as in the browser.
     */
    fun wipeTowerGhost(): CompletableFuture<ProjectIntents.WipeTowerGhost?> = inspect { session ->
        val plate = session.snapshot().use { snapshot ->
            snapshot.query().use { root -> ProjectFacts.plates(root).firstOrNull { it.active } }
        }
        // An inspection answers something: no active plate draws no ghost.
        plate?.let { session.wipeTowerGhost(ProjectIntents.WipeTowerGhostRequest(units(it.id))) }
            ?: ProjectIntents.WipeTowerGhostReply.None(ProjectIntents.Empty)
    }.thenApply { reply -> (reply as? ProjectIntents.WipeTowerGhostReply.Ghost)?.value }

    /**
     * Reads the project's current settings override snapshot (`OrcaWorkspace.getProjectSettingsOverrideSnapshot`).
     *
     * `settingsSnapshot(Project)` partitions stored overrides into upstream-schema
     * `overrides` and non-schema `foreign` (which includes all 38 wave-overhang
     * options and any custom/retired keys), and computes `effectiveConfig` without
     * `foreign`. Recombining `foreign` onto both reproduces the raw project
     * `settingsOverrides` and `config` (`scoped::project_overrides`) verbatim so
     * non-schema settings are visible and never dropped on subsequent writes.
     */
    fun projectSettingsOverrideSnapshot(): CompletableFuture<ProjectSettingsOverrideSnapshot> = inspect { session ->
        session.snapshot().use { snapshot ->
            val result = snapshot.settingsSnapshot(ProjectIntents.SettingsTargetRequest(ProjectIntents.SettingsTarget.Project(ProjectIntents.Empty)))
            val snap = (result as? ProjectIntents.SettingsSnapshotResult.Snapshot)?.value
                ?: throw ProjectFailure("Failed to read project settings snapshot")
            val inheritedJson = text(snap.inheritedConfigJson)
            val foreignJson = text(snap.foreignJson)
            val overridesJson = ConfigMapJson.merge(text(snap.overridesJson), foreignJson)
            val effectiveJson = ConfigMapJson.merge(text(snap.effectiveConfigJson), foreignJson)
            ProjectSettingsOverrideSnapshot(
                inheritedConfigJson = inheritedJson,
                overridesJson = overridesJson,
                effectiveConfigJson = effectiveJson,
                sourceRevision = snap.sourceRevision,
                sourceHash = text(snap.sourceHash),
            )
        }
    }

    /**
     * Whether any region in the project slices with `wave_overhangs` enabled
     * (`projectUsesWaveOverhangs` in `web/src/settings/waveOverhangsProject.ts`).
     *
     * Checks the project's effective config and every plate/object/part/height-range
     * target in the project so imported projects that enable wave overhangs at a
     * narrower scope are also caught before uploading to an external CLI slicer.
     */
    fun usesWaveOverhangs(): CompletableFuture<Boolean> = inspect { session ->
        session.snapshot().use { it.usesWaveOverhangs() }
    }

    /**
     * Commits updated project settings overrides under the state's guard (`applyProjectSettingsOverrides`).
     */
    fun applyProjectSettingsOverrides(
        inheritedConfigJson: String,
        overridesJson: String,
        sourceRevision: Long,
        sourceHash: String,
    ): CompletableFuture<Unit> {
        val command = ProjectIntents.Command.SetProjectSettingsOverrides(
            ProjectIntents.SetProjectSettingsOverrides(
                guard = ProjectIntents.SettingsGuard(sourceRevision, units(sourceHash)),
                inheritedConfigJson = units(inheritedConfigJson),
                overridesJson = units(overridesJson),
            )
        )
        return execute(command)
    }

    /** Reads one object's current scoped settings override snapshot. */
    fun objectSettingsOverrideSnapshot(objectId: String): CompletableFuture<ProjectSettingsOverrideSnapshot> = inspect { session ->
        session.snapshot().use { snapshot ->
            val result = snapshot.settingsSnapshot(
                ProjectIntents.SettingsTargetRequest(
                    ProjectIntents.SettingsTarget.Object(ProjectIntents.ObjectTarget(units(objectId))),
                ),
            )
            val snap = (result as? ProjectIntents.SettingsSnapshotResult.Snapshot)?.value
                ?: throw ProjectFailure("Failed to read object settings snapshot")
            ProjectSettingsOverrideSnapshot(
                inheritedConfigJson = text(snap.inheritedConfigJson),
                overridesJson = text(snap.overridesJson),
                effectiveConfigJson = text(snap.effectiveConfigJson),
                sourceRevision = snap.sourceRevision,
                sourceHash = text(snap.sourceHash),
            )
        }
    }

    /** Commits updated object-scoped settings overrides under the state's guard (`SetScopedOverrides`). */
    fun applyObjectScopedOverrides(
        objectId: String,
        overridesJson: String,
        sourceRevision: Long,
        sourceHash: String,
    ): CompletableFuture<Unit> {
        val command = ProjectIntents.Command.SetScopedOverrides(
            ProjectIntents.SetScopedOverrides(
                guard = ProjectIntents.SettingsGuard(sourceRevision, units(sourceHash)),
                target = ProjectIntents.ScopedTarget.Object(ProjectIntents.ObjectTarget(units(objectId))),
                overridesJson = units(overridesJson),
            ),
        )
        return execute(command)
    }

    /**
     * The menu's Repair mesh (`repair_model`): runs ADMesh repair on the
     * selected model part's volume-local STL mesh via the background engine,
     * and installs the repaired mesh under a [TopologyGuard] matching the
     * volume's topology before the run. Answers true when repaired, or null
     * with nothing selected.
     */
    fun repairSelected(runJob: (LocalRepairJob) -> LocalEngineEnd, jobsRoot: File): CompletableFuture<Boolean?> = refreshed(
        query().thenCompose { (state, guard) ->
            inspect { session ->
                session.snapshot().use { snapshot ->
                    if (snapshot.revision() != state.guard.revision) throw ProjectFailure("The project changed meanwhile; try again.")
                    val refs = whole(session).refs
                    if (refs.isEmpty()) return@use null
                    snapshot.query().use { root ->
                        ProjectFacts.selectedModelParts(root, refs).firstOrNull()
                    }
                }
            }.thenCompose { target ->
                if (target == null) return@thenCompose CompletableFuture.completedFuture<Boolean?>(null)
                val jobId = "repair_${System.currentTimeMillis()}_${ids.next()}"
                var assetDigest: String? = null
                var job: LocalRepairJob? = null
                var cause: Throwable? = null
                outcome(actor.exportDocument(guard, EXPORT) { _, source ->
                    capturing({ cause = it }) {
                        job = LocalSlicing.stageRepair(jobsRoot, jobId, target.id, revision(state.guard)) { out ->
                            source.writeVolumeStl(target.id, out)
                        }
                        assetDigest = source.assetDigest(target.assetId)
                    }
                }).thenCompose { result ->
                    if (result !is ProjectOutcome.Exported) throw failure(result, cause)
                    val digest = checkNotNull(assetDigest) { "missing_asset_digest" }
                    val stagedJob = checkNotNull(job) { "missing_staged_job" }
                    CompletableFuture.supplyAsync {
                        try {
                            val end = runJob(stagedJob)
                            val meshResult = when (end) {
                                is LocalEngineEnd.Reported -> end.result as? LocalEngineResult.MeshCompleted
                                is LocalEngineEnd.Died -> throw ProjectFailure("Engine stopped unexpectedly")
                                LocalEngineEnd.Lost -> throw ProjectFailure("Engine connection lost")
                            } ?: throw ProjectFailure(
                                when (end) {
                                    is LocalEngineEnd.Reported -> when (val r = end.result) {
                                        is LocalEngineResult.Failed -> r.message
                                        is LocalEngineResult.Cancelled -> "Cancelled"
                                        LocalEngineResult.Busy -> "Engine busy"
                                        else -> "Repair failed"
                                    }
                                    else -> "Repair failed"
                                }
                            )
                            val (outputBytes, _) = LocalSlicing.claimMesh(stagedJob.output, meshResult, File(stagedJob.directory, "claimed.stl"))
                            val decoded = NativeProject.decodeStlMesh(outputBytes, ids.next())
                            val payload = StagedPayload(decoded[0] as String, decoded[1] as ByteArray)
                            val topologyGuard = TopologyGuard(
                                volumeId = target.id,
                                assetId = target.assetId,
                                assetDigest = digest,
                                topologyRevision = target.topologyRevision.toLong(),
                                triangleCount = target.triangleCount,
                            )
                            StagedCommand.ReplaceVolumeMesh(topologyGuard, payload)
                        } finally {
                            LocalSlicing.discard(stagedJob.directory)
                        }
                    }.thenCompose { command ->
                        stage(guard, StagedWork.Single(command), null).thenApply { true }
                    }
                }
            }
        }
    )

    /**
     * The menu's Mesh Boolean (`mesh_boolean_union`, `mesh_boolean_subtract`,
     * `mesh_boolean_intersection`): runs CGAL boolean operation [op] on the
     * two selected instances (or one selected instance and the single other instance
     * on the active plate) in world bed coordinates, and installs the result
     * on the target volume under a [BooleanGuard] while deleting the other instance.
     * Answers true when completed, or null with insufficient selection.
     */
    fun booleanSelected(op: String, runJob: (LocalBooleanJob) -> LocalEngineEnd, jobsRoot: File): CompletableFuture<Boolean?> = refreshed(
        query().thenCompose { (state, guard) ->
            inspect { session ->
                session.snapshot().use { snapshot ->
                    if (snapshot.revision() != state.guard.revision) throw ProjectFailure("The project changed meanwhile; try again.")
                    snapshot.query().use { root ->
                        val plate = ProjectFacts.plates(root).firstOrNull { it.active } ?: return@use null
                        val placedObjects = ProjectFacts.objects(root, plate.id).filter { it.instances.isNotEmpty() && it.volumes.any { v -> v.model } }
                        val allPlateInstances = placedObjects.flatMap { it.instances.map { inst -> inst.first } }
                        val selectedInstances = whole(session).instances.filter { id -> allPlateInstances.contains(id) }
                        val targetId: String
                        val otherId: String
                        if (selectedInstances.size == 2) {
                            targetId = selectedInstances.elementAt(0)
                            otherId = selectedInstances.elementAt(1)
                        } else if (selectedInstances.size == 1) {
                            targetId = selectedInstances.first()
                            val others = allPlateInstances.filter { it != targetId }
                            if (others.size == 1) {
                                otherId = others[0]
                            } else {
                                return@use null
                            }
                        } else {
                            return@use null
                        }
                        val targetObj = placedObjects.first { it.instances.any { inst -> inst.first == targetId } }
                        val vol = targetObj.volumes.firstOrNull { it.model } ?: return@use null
                        Triple(targetId, otherId, vol)
                    }
                }
            }.thenCompose { targets ->
                if (targets == null) return@thenCompose CompletableFuture.completedFuture<Boolean?>(null)
                val (targetInstance, otherInstance, targetVolume) = targets
                val jobId = "boolean_${System.currentTimeMillis()}_${ids.next()}"
                var targetAssetDigest: String? = null
                var job: LocalBooleanJob? = null
                var cause: Throwable? = null
                outcome(actor.exportDocument(guard, EXPORT) { _, source ->
                    capturing({ cause = it }) {
                        job = LocalSlicing.stageBoolean(
                            jobsRoot, jobId, targetInstance, otherInstance, op, revision(state.guard),
                            { out -> source.writeStl(ModelExports.stlRequest(archive = false, selected = listOf(targetInstance)), out) },
                            { out -> source.writeStl(ModelExports.stlRequest(archive = false, selected = listOf(otherInstance)), out) },
                        )
                        targetAssetDigest = source.assetDigest(targetVolume.assetId)
                    }
                }).thenCompose { result ->
                    if (result !is ProjectOutcome.Exported) throw failure(result, cause)
                    val digest = checkNotNull(targetAssetDigest) { "missing_asset_digest" }
                    val stagedJob = checkNotNull(job) { "missing_staged_job" }
                    CompletableFuture.supplyAsync {
                        try {
                            val end = runJob(stagedJob)
                            val meshResult = when (end) {
                                is LocalEngineEnd.Reported -> end.result as? LocalEngineResult.MeshCompleted
                                is LocalEngineEnd.Died -> throw ProjectFailure("Engine stopped unexpectedly")
                                LocalEngineEnd.Lost -> throw ProjectFailure("Engine connection lost")
                            } ?: throw ProjectFailure(
                                when (end) {
                                    is LocalEngineEnd.Reported -> when (val r = end.result) {
                                        is LocalEngineResult.Failed -> r.message
                                        is LocalEngineResult.Cancelled -> "Cancelled"
                                        LocalEngineResult.Busy -> "Engine busy"
                                        else -> "Boolean failed"
                                    }
                                    else -> "Boolean failed"
                                }
                            )
                            val (outputBytes, _) = LocalSlicing.claimMesh(stagedJob.output, meshResult, File(stagedJob.directory, "claimed.stl"))
                            val decoded = NativeProject.decodeStlMesh(outputBytes, ids.next())
                            val payload = StagedPayload(decoded[0] as String, decoded[1] as ByteArray)
                            val booleanGuard = BooleanGuard(
                                targetInstanceId = targetInstance,
                                targetVolumeId = targetVolume.id,
                                targetAssetId = targetVolume.assetId,
                                targetAssetDigest = digest,
                                targetTopologyRevision = targetVolume.topologyRevision.toLong(),
                                targetTriangleCount = targetVolume.triangleCount,
                                otherInstanceId = otherInstance,
                            )
                            StagedCommand.MeshBoolean(booleanGuard, payload, op)
                        } finally {
                            LocalSlicing.discard(stagedJob.directory)
                        }
                    }.thenCompose { command ->
                        stage(guard, StagedWork.Single(command), null).thenApply { true }
                    }
                }
            }
        }
    )

    override fun close() {
        synchronized(lock) { timer?.close() }
        cancelSimplifyPreview()
        synchronized(measured) {
            measured.values.forEach(ProjectMeasureVolume::close)
            measured.clear()
        }
        actor.close()
        colorUsageExecutor.shutdownNow()
        synchronized(lock) { listeners.clear() }
        synchronized(showing) {
            disposed = true
            shown?.close()
            shown = null
        }
    }
}

/** What Delete Selected removed: one instance, or its object with its last instance. */
enum class ProjectDeletion { INSTANCE, OBJECT }

/** Outcome of an atomic [ProjectWorkspace.remapModelColors] submission. */
data class RemapModelColorsReceipt(
    val changed: Boolean,
    val emptyEffectiveDelta: Boolean,
    val revision: Long,
    val receiptUnavailable: Boolean = false,
)

/** What Printable did: the state the selected instances took, and how many changed to it. */
data class ProjectPrintableChange(val printable: Boolean, val changed: Int)

/** A primitive placed: its object and instance, and whether its mesh is shared with an asset the project held. */
data class ProjectPrimitiveAdded(val objectId: String, val instanceId: String, val reusedAsset: Boolean)

/** A helper volume added: the object it joined and the new part. */
data class ProjectHelperAdded(val objectId: String, val volumeId: String)

/** What Set as Negative Part did: converted the selected part, or added a negative volume to the selected object. */
sealed interface NegativePartResult {
    data class Converted(val volumeId: String) : NegativePartResult
    data class Added(val added: ProjectHelperAdded) : NegativePartResult
}

/** A bed fill: how many copies were added, and how many free slots the copy limit left. */
data class ProjectBedFill(val created: Int, val withheld: Long)

/** Snapshot of project-level settings overrides, inherited config, and guard. */
data class ProjectSettingsOverrideSnapshot(
    val inheritedConfigJson: String,
    val overridesJson: String,
    val effectiveConfigJson: String,
    val sourceRevision: Long,
    val sourceHash: String,
)

/**
 * Recently used documents, newest first: at most [MAX] entries, one per
 * document, kept as text in a [DeviceTextStore]. Only an identifier the
 * platform resolves (a document URI) and its display name are kept; an entry
 * the platform no longer grants access to is forgotten when it fails.
 */
class RecentDocuments(private val store: DeviceTextStore) {
    companion object {
        const val MAX = 8
        private const val SEPARATOR = '\u0000'
    }

    data class Entry(val uri: String, val name: String)

    val entries: List<Entry>
        get() = store.read().orEmpty().split('\n').mapNotNull { line ->
            val parts = line.split(SEPARATOR)
            if (parts.size == 2 && parts[0].isNotEmpty()) Entry(parts[0], parts[1]) else null
        }.distinctBy { it.uri }.take(MAX)

    private fun write(entries: List<Entry>) = store.write(entries.joinToString("\n") { "${it.uri}$SEPARATOR${it.name}" })

    /** Records [uri] as the newest; returns the entries that fell off the end, whose grants can be released. */
    fun used(uri: String, name: String): List<Entry> {
        val clean = name.filter { it != SEPARATOR && it != '\n' }
        val all = listOf(Entry(uri, clean)) + entries.filter { it.uri != uri }
        write(all.take(MAX))
        return all.drop(MAX)
    }

    fun forget(uri: String) = write(entries.filter { it.uri != uri })
}

/** One active-plate volume mesh captured for 1:1 XR tabletop inspection. */
data class TabletopVolumeMesh(
    val volumeId: String,
    val assetId: String,
    val xyzMm: FloatArray,
    val indices: IntArray,
    val colorHex: String?,
    val instanceTransform: ProjectIntents.Transform,
    val volumeTransform: ProjectIntents.Transform,
    val role: ProjectIntents.VolumeRoleName,
)

/** Self-contained active-plate geometry snapshot produced by [ProjectWorkspace.activePlateTabletopSnapshot]. */
data class TabletopPlateSnapshot(
    val plateId: String?,
    val revision: ProjectRevision,
    val bed: WorkspaceBed,
    val volumes: List<TabletopVolumeMesh>,
    val originalTriangles: Long,
    val decimated: Boolean,
)
