package dev.orcaxr.nativeapp.project

import android.content.Context
import dev.orcaxr.core.LiveSlicingChoice
import dev.orcaxr.core.PresetOption
import dev.orcaxr.core.ProfileCatalog
import dev.orcaxr.core.ProfileCatalogs
import dev.orcaxr.core.ProfileSelection
import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.core.ProjectView
import dev.orcaxr.core.ProjectWorkspace
import dev.orcaxr.core.SelectionSeverity
import dev.orcaxr.core.SlicingProfile
import dev.orcaxr.core.SlicingSlots
import dev.orcaxr.core.SlotEdit
import dev.orcaxr.core.SlotEditResult
import dev.orcaxr.core.with
import org.json.JSONArray
import org.json.JSONObject

/** What the profile pickers show: the choices, what is selected, and what the last selection said. */
data class ProfilesView(
    val ready: Boolean = false,
    val machines: List<PresetOption> = emptyList(),
    val processes: List<PresetOption> = emptyList(),
    val filaments: List<PresetOption> = emptyList(),
    val machine: String? = null,
    val process: String? = null,
    /** Each palette slot's filament preset, the first one the profile's own. */
    val heads: List<String?> = emptyList(),
    /** The printer's heads: one "Filament" picker for one, a picker per head for more. */
    val extruders: Int = 1,
    /** The opened project slices with its own printer and filaments until a profile is chosen. */
    val authored: Boolean = false,
    val status: List<String> = emptyList(),
    val warning: Boolean = false,
    /** Why the catalog could not be loaded, if it could not. */
    val failure: String? = null,
)

/**
 * The browser workspace's profile selection (`OrcaWorkspace.profile` and its
 * head filaments) over the bundled catalog (built once per process and shared
 * by every window: [ProfileCatalogs.shared]), in the shared core: the pickers'
 * choices, selections that apply only when complete, the operator's last
 * choice remembered as the browser's `orcaxr.profiles`, and each applied
 * choice made the project's own configuration as one undoable step. An
 * opened project slices with its own printer and filaments until a profile
 * is chosen. Every method runs on the project worker, which serializes it
 * with opening and replacing projects.
 */
class SlicingProfiles(context: Context, private val publish: (ProfilesView) -> Unit) : AutoCloseable {
    private val assets = context.assets
    private val preferences = context.getSharedPreferences("orcaxr.profiles", Context.MODE_PRIVATE)
    // Written on the project worker; the preflight target reads them on the project's authority.
    @Volatile private var catalog: ProfileCatalog? = null
    val loadedCatalog: ProfileCatalog? get() = catalog
    @Volatile private var live = LiveSlicingChoice.EMPTY
    @Volatile private var authored = false
    private var feedback: Pair<List<String>, Boolean> = emptyList<String>() to false

    /**
     * Loads the catalog and selects the remembered choice (by preset, else by
     * name) or the catalog's default. A pristine project takes it as its
     * starting point, as the browser's new document does: applied, then made
     * the baseline with nothing to undo.
     */
    fun start(workspace: ProjectWorkspace) {
        val loaded = try {
            ProfileCatalogs.shared { assets.open(CATALOG).use { it.readBytes() } }
        } catch (failure: Exception) {
            publish(ProfilesView(failure = "The printer profiles could not be loaded: ${failure.message ?: failure.javaClass.simpleName}"))
            return
        }
        catalog = loaded
        val selection = restored(loaded) ?: loaded.defaultSelection(LiveSlicingChoice.EMPTY)
        selection?.live?.let { live = it }
        val pristine = workspace.view.let { it.undo == null && it.redo == null && !it.dirty && objects(it) == 0 }
        if (live.profile != null) {
            workspace.applySlicingChoice(loaded, live).get()
            if (pristine) workspace.newProject().get()
        }
        show()
    }

    private fun restored(catalog: ProfileCatalog): ProfileSelection? {
        val saved = preferences.getString(SELECTION, null)?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return null
        val machine = saved.optString("machinePresetId").ifEmpty { null }
        val process = saved.optString("processPresetId").ifEmpty { null }
        val filaments = saved.optJSONArray("filamentPresetIds")?.let { list -> List(list.length()) { list.optString(it).ifEmpty { null } } }
        val byId = if (machine != null && process != null && !filaments.isNullOrEmpty()) {
            catalog.selectPresets(LiveSlicingChoice.EMPTY, machine, process, filaments).takeIf { it.feedback.applied }
        } else null
        return byId ?: catalog.selectByNames(
            LiveSlicingChoice.EMPTY, saved.optString("machine"), saved.optString("process"), saved.optString("filament"),
        ).takeIf { it.feedback.applied }
    }

    private fun objects(view: ProjectView) = view.rows.count { it.kind == ProjectIntents.ObjectTreeRowKind.Object }

    /**
     * A project was opened (or restored) with its own printer and filaments:
     * it slices as authored, and its filaments become the slots a later
     * choice starts from, as the browser adopts an opened project's.
     */
    fun opened(workspace: ProjectWorkspace) {
        authored = true
        live = adopted(workspace, live.copy(profile = null))
        feedback = emptyList<String>() to false
        show()
    }

    /**
     * [current] with the project's own filament slots, which every choice and
     * slot edit starts from (the browser's live palette is the project's,
     * except where its undo leaves the two apart): a slot an undo removed is
     * not brought back by the next choice.
     */
    private fun adopted(workspace: ProjectWorkspace, current: LiveSlicingChoice = live): LiveSlicingChoice =
        current.with(workspace.filamentSlots(current.palette).get())

    /** The project's filaments changed (an edit, undo or redo): the pickers follow them. On the project worker. */
    fun follow(slots: SlicingSlots) {
        if (catalog == null || slots.palette.isEmpty()) return
        val next = live.with(slots)
        if (next == live) return
        live = next
        show()
    }

    /**
     * One of the Filaments list's edits (the browser's Filament tab: add a
     * slot, remove an extra one, a slot's colour, a head's nozzle) on the
     * project's own slots, as one undoable "Update slicing configuration".
     * Edits wait for a chosen profile, as the browser commits none without
     * one; a slot past the palette's limit is refused in the browser's words.
     */
    fun editSlot(workspace: ProjectWorkspace, edit: SlotEdit) {
        val loaded = catalog ?: return
        if (authored || live.profile == null) return
        when (val result = workspace.editFilamentSlots(loaded, live, edit).get()) {
            is SlotEditResult.Edited -> {
                live = result.live
                feedback = emptyList<String>() to false
            }
            is SlotEditResult.Refused -> feedback = listOf(result.message) to true
            SlotEditResult.Unchanged -> return
        }
        show()
    }

    /** Selects presets (absent parts keep the current choice) and, when complete, applies the choice to the project. */
    fun select(
        workspace: ProjectWorkspace,
        machine: String? = null,
        process: String? = null,
        filaments: List<String?>? = null,
    ) {
        val loaded = catalog ?: return
        val selection = loaded.selectPresets(adopted(workspace), machine, process, filaments)
        feedback = selection.feedback.messages to (selection.feedback.severity != SelectionSeverity.INFO)
        val next = selection.live
        if (!selection.feedback.applied || next == null) return show()
        live = next
        authored = false
        remember(loaded)
        show()
        workspace.applySlicingChoice(loaded, next).get()
    }

    /** One head's filament preset, the rest kept. */
    fun selectHead(workspace: ProjectWorkspace, index: Int, filament: String) {
        val heads = (if (catalog != null) adopted(workspace) else live).heads.map { it.presetId }.toMutableList()
        while (heads.size <= index) heads += null
        heads[index] = filament
        select(workspace, filaments = heads)
    }

    data class RebindOutcome(
        val rebound: List<Int> = emptyList(),
        val unmatched: List<Pair<Int, String>> = emptyList(),
    )

    private var candidateCache: Pair<Pair<ProfileCatalog, SlicingProfile>, List<FilamentPresetCandidate>>? = null

    /** Every filament preset candidate the active printer and process can actually use. */
    fun filamentCandidates(): List<FilamentPresetCandidate> {
        val loaded = catalog ?: return emptyList()
        val profile = live.profile.takeUnless { authored } ?: return emptyList()
        candidateCache?.takeIf { it.first.first === loaded && it.first.second == profile }?.let { return it.second }

        val candidates = mutableListOf<FilamentPresetCandidate>()
        for (position in 0 until loaded.profileCount()) {
            val entry = loaded.profile(position)
            if (text(entry.machinePresetId) == profile.machinePresetId && text(entry.processPresetId) == profile.processPresetId) {
                val cfg = loaded.profileConfig(position)
                val typeEntry = cfg.entries.firstOrNull { text(it.key) == "filament_type" }
                val material = typeEntry?.let { text(it.value).trim() }.orEmpty()
                if (material.isNotEmpty()) {
                    val vendor = when (val v = entry.filamentVendor) {
                        is ProjectIntents.OptionalText.Value -> text(v.value).trim().ifEmpty { null }
                        is ProjectIntents.OptionalText.Absent -> null
                    }
                    fun flag(key: String): Boolean {
                        val raw = cfg.entries.firstOrNull { text(it.key) == key }?.let { text(it.value).trim().lowercase() }
                        return raw == "1" || raw == "true"
                    }
                    candidates += FilamentPresetCandidate(
                        presetId = text(entry.filamentPresetId),
                        presetName = text(entry.filamentPresetName).ifEmpty { text(entry.filamentName) },
                        material = material,
                        vendor = vendor,
                        isSupport = flag("filament_is_support"),
                        isSoluble = flag("filament_soluble"),
                    )
                }
            }
        }
        candidateCache = (loaded to profile) to candidates
        return candidates
    }

    /**
     * Points each reported tool at a filament preset that actually declares the
     * material the printer says is loaded, and adopts its colour and configuration.
     */
    fun adoptPrinterFilaments(
        workspace: ProjectWorkspace,
        slots: List<ProjectIntents.MoonrakerFilamentSlot>,
    ): RebindOutcome {
        val loaded = catalog ?: return RebindOutcome()
        val profile = live.profile.takeUnless { authored } ?: return RebindOutcome()
        val candidates = filamentCandidates()
        if (candidates.isEmpty()) return RebindOutcome()

        val choices = loaded.slicingChoices(profile.machinePresetId, profile.processPresetId)
        val extruders = choices.extruders.coerceAtLeast(1)
        val nextPresetIds = live.heads.map { it.presetId }.toMutableList()
        while (nextPresetIds.size < extruders) nextPresetIds += null

        var changed = false
        val rebound = mutableListOf<Int>()
        val unmatched = mutableListOf<Pair<Int, String>>()

        for (slot in slots) {
            val toolId = slot.slotIndex.toInt()
            if (toolId < 0 || toolId >= nextPresetIds.size) continue
            val material = text(slot.material).trim()
            val materialRaw = when (val r = slot.materialRaw) {
                is ProjectIntents.OptionalText.Value -> text(r.value).trim().ifEmpty { null }
                is ProjectIntents.OptionalText.Absent -> null
            }
            val subType = when (val s = slot.subType) {
                is ProjectIntents.OptionalText.Value -> text(s.value).trim().ifEmpty { null }
                is ProjectIntents.OptionalText.Absent -> null
            }
            val vendor = text(slot.vendor).trim().ifEmpty { null }
            if (material.isEmpty()) continue

            val reported = ReportedFilamentSlot(
                material = material,
                subType = subType,
                vendor = vendor,
                materialRaw = materialRaw,
            )
            val currentPresetId = nextPresetIds[toolId]
            val bound = candidates.find { it.presetId == currentPresetId }
            if (bound != null && FilamentPresetMatching.filamentPresetAgreesWithSlot(bound, reported)) {
                continue
            }
            val match = FilamentPresetMatching.matchFilamentPreset(candidates, reported)
            if (match == null) {
                unmatched += toolId to material
                continue
            }
            if (nextPresetIds[toolId] != match.presetId) {
                nextPresetIds[toolId] = match.presetId
                rebound += toolId
                changed = true
            }
        }

        if (changed) {
            select(workspace, filaments = nextPresetIds)
        } else {
            live = adopted(workspace)
            show()
        }
        return RebindOutcome(rebound, unmatched)
    }

    /** The preflight target for a project of `toolCount` tools: its own configuration while it owns it, else the chosen profile's. */
    fun target(toolCount: Int): ProjectIntents.PreflightTarget {
        val loaded = catalog
        if (authored || loaded == null) return ProjectWorkspace.AUTHORED
        return ProfileCatalogs.preflightTarget(loaded, live, toolCount) ?: ProjectWorkspace.AUTHORED
    }

    /** The catalog's profiles by their presets, for the catalog they were read from. */
    private var positions: Pair<ProfileCatalog, Map<SlicingProfile, Long>>? = null

    private fun text(units: List<Int>) = String(CharArray(units.size) { units[it].toChar() })

    /**
     * File → Export Config… (`OrcaWorkspace.exportActiveConfig`): the chosen
     * catalog profile's `orcaxr_config.json` as the browser writes it, or
     * null when there is none — an opened project slicing with its own
     * printer and filaments, as the browser's profile is then none.
     */
    fun configExport(): String? {
        val loaded = catalog ?: return null
        val profile = live.profile.takeUnless { authored } ?: return null
        val known = positions?.takeIf { it.first === loaded }?.second ?: run {
            val byPresets = HashMap<SlicingProfile, Long>()
            for (position in 0 until loaded.profileCount()) {
                val entry = loaded.profile(position)
                // The first of two equal triples, as the browser's lookup finds it.
                byPresets.putIfAbsent(SlicingProfile(text(entry.machinePresetId), text(entry.processPresetId), text(entry.filamentPresetId)), position)
            }
            positions = loaded to byPresets
            byPresets
        }
        return known[profile]?.let(loaded::configExport)
    }

    /** The choice as the browser's `orcaxr.profiles` keeps it: the presets, and their names to fall back on. */
    private fun remember(catalog: ProfileCatalog) {
        val profile = live.profile ?: return
        val names = catalog.slicingChoices(profile.machinePresetId, profile.processPresetId)
        fun name(options: List<PresetOption>, id: String) = options.firstOrNull { it.id == id }?.name.orEmpty()
        val record = JSONObject()
            .put("machinePresetId", profile.machinePresetId)
            .put("processPresetId", profile.processPresetId)
            .put("filamentPresetIds", JSONArray(live.heads.map { it.presetId ?: JSONObject.NULL }.ifEmpty { listOf(profile.filamentPresetId) }))
            .put("machine", name(names.machines, profile.machinePresetId))
            .put("process", name(names.processes, profile.processPresetId))
            .put("filament", name(names.filaments, profile.filamentPresetId))
        preferences.edit().putString(SELECTION, record.toString()).apply()
    }

    private fun show() {
        val loaded = catalog ?: return
        val profile = live.profile.takeUnless { authored }
        val choices = loaded.slicingChoices(profile?.machinePresetId, profile?.processPresetId)
        publish(
            ProfilesView(
                ready = true,
                machines = choices.machines,
                processes = if (profile != null) choices.processes else emptyList(),
                filaments = if (profile != null) choices.filaments else emptyList(),
                machine = profile?.machinePresetId,
                process = profile?.processPresetId,
                heads = if (profile != null) live.heads.map { it.presetId }.ifEmpty { listOf(profile.filamentPresetId) } else emptyList(),
                extruders = choices.extruders,
                authored = authored,
                status = feedback.first,
                warning = feedback.second,
            ),
        )
    }

    /** Lets go of the process's shared catalog, which stays open for other windows. */
    override fun close() {
        catalog = null
    }

    private companion object {
        const val CATALOG = "profiles/catalog.json"
        const val SELECTION = "selection"
    }
}
