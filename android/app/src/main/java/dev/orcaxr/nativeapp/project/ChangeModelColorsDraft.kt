package dev.orcaxr.nativeapp.project

import dev.orcaxr.core.FilamentOption
import dev.orcaxr.core.ProjectIntents

/** Scope mode for Change Model Colors (`model_remap_colors`). */
enum class ChangeModelColorsScopeMode {
    SELECTED,
    ACTIVE_PLATE,
    PROJECT,
}

/** Pre-apply advisory and conflict warnings for staged model color remaps. */
data class ChangeModelColorsWarnings(
    val mergeConflict: Boolean = false,
    val materialMismatch: Boolean = false,
    val sharedCopyInstanceCount: Long = 0L,
    val wipeTowerUntouched: Boolean = false,
    val layerEventUntouchedCount: Long = 0L,
)

/** One active source color row within the current scope. */
data class ChangeModelColorsRow(
    val sourceFilamentId: String?,
    val name: String,
    val colorHex: String,
    val material: String? = null,
    val objectCount: Long = 0L,
    val volumeCount: Long = 0L,
    val layerRangeCount: Long = 0L,
    val layerEventCount: Long = 0L,
    val paintedFacetCount: Long = 0L,
    val referencedByWipeTower: Boolean = false,
    val referencedByLayerEventCount: Long = 0L,
) {
    val key: String get() = sourceFilamentId ?: UNASSIGNED_KEY

    fun countsSummary(): String = buildList {
        if (objectCount > 0L) add("$objectCount obj")
        if (volumeCount > 0L) add("$volumeCount part")
        if (layerRangeCount > 0L) add("$layerRangeCount range")
        if (layerEventCount > 0L) add(if (layerEventCount == 1L) "1 layer swap" else "$layerEventCount layer swaps")
        if (paintedFacetCount > 0L) add("$paintedFacetCount painted")
    }.joinToString(" · ")

    companion object {
        const val UNASSIGNED_KEY = "__unassigned__"
    }
}

/**
 * Immutable UI-independent draft state for Change Model Colors (`model_remap_colors`).
 * Shared across Android 2D phone/foldable/tablet, Android XR `SpatialInspector`, and Voice handoff.
 */
data class ChangeModelColorsDraftState(
    val isOpen: Boolean = false,
    val scopeMode: ChangeModelColorsScopeMode = ChangeModelColorsScopeMode.ACTIVE_PLATE,
    val pinnedObjectIds: List<String> = emptyList(),
    val activePlateId: String? = null,
    val selectionDrifted: Boolean = false,
    val loading: Boolean = false,
    val applying: Boolean = false,
    val stale: Boolean = false,
    val unknownOutcome: Boolean = false,
    val errorMessage: String? = null,
    val handoffNote: String? = null,
    val revision: Long = 0L,
    val semanticHash: String = "",
    val scopeObjectCount: Long = 0L,
    val affectedInstanceCount: Long = 0L,
    val remainingFilamentBudget: Long = 64L,
    val rows: List<ChangeModelColorsRow> = emptyList(),
    val options: List<FilamentOption> = emptyList(),
    val draftDestinations: Map<String?, String> = emptyMap(),
    val warnings: ChangeModelColorsWarnings = ChangeModelColorsWarnings(),
) {
    val activeChangeCount: Int get() = draftDestinations.size
    val canSwap: Boolean get() = rows.count { it.sourceFilamentId != null } >= 2
}

/** Pure state transitions and wire converters for [ChangeModelColorsDraftState]. */
object ChangeModelColorsDraftLogic {
    private fun units(text: String): List<Int> = List(text.length) { text[it].code }
    private fun text(units: List<Int>): String = String(CharArray(units.size) { units[it].toChar() })

    fun wireScope(state: ChangeModelColorsDraftState): ProjectIntents.ModelColorScope? = when (state.scopeMode) {
        ChangeModelColorsScopeMode.SELECTED -> {
            if (state.pinnedObjectIds.isEmpty()) null
            else ProjectIntents.ModelColorScope.Objects(state.pinnedObjectIds.map(::units))
        }
        ChangeModelColorsScopeMode.ACTIVE_PLATE -> {
            val plateId = state.activePlateId ?: return null
            ProjectIntents.ModelColorScope.Plate(ProjectIntents.PlateScope(units(plateId)))
        }
        ChangeModelColorsScopeMode.PROJECT -> ProjectIntents.ModelColorScope.Project(ProjectIntents.Empty)
    }

    fun applyUsageReply(
        current: ChangeModelColorsDraftState,
        reply: ProjectIntents.ModelColorUsageReply,
        options: List<FilamentOption>,
        defaultUnassignedLabel: String = "Default (Unassigned)",
        preserveDraft: Boolean = false,
        prefillDestinations: Map<String?, String>? = null,
    ): ChangeModelColorsDraftState {
        val byId = options.associateBy { it.id }
        val rows = reply.entries.map { entry ->
            val fid = when (val opt = entry.filamentId) {
                is ProjectIntents.OptionalId.Value -> text(opt.value)
                is ProjectIntents.OptionalId.Absent -> null
            }
            val option = fid?.let(byId::get)
            ChangeModelColorsRow(
                sourceFilamentId = fid,
                name = option?.name ?: defaultUnassignedLabel,
                colorHex = option?.color ?: "#B8BEC8",
                material = option?.material,
                objectCount = entry.objectCount,
                volumeCount = entry.volumeCount,
                layerRangeCount = entry.layerRangeCount,
                layerEventCount = entry.layerEventCount,
                paintedFacetCount = entry.paintedFacetCount,
                referencedByWipeTower = entry.referencedByWipeTower,
                referencedByLayerEventCount = entry.referencedByLayerEventCount,
            )
        }
        val presentKeys = rows.map { it.sourceFilamentId }.toSet()
        val rawDraft = when {
            prefillDestinations != null -> prefillDestinations
            preserveDraft -> current.draftDestinations
            else -> emptyMap()
        }
        val filteredDraft = LinkedHashMap<String?, String>()
        for ((src, dst) in rawDraft) {
            if (src in presentKeys && (src == null || src != dst)) {
                filteredDraft[src] = dst
            }
        }
        val warnings = computeWarnings(
            rows = rows,
            options = options,
            draftDestinations = filteredDraft,
            scopeObjectCount = reply.scopeObjectCount,
            affectedInstanceCount = reply.affectedInstanceCount,
        )
        return current.copy(
            loading = false,
            stale = false,
            unknownOutcome = false,
            errorMessage = null,
            revision = reply.revision,
            semanticHash = text(reply.hash),
            scopeObjectCount = reply.scopeObjectCount,
            affectedInstanceCount = reply.affectedInstanceCount,
            remainingFilamentBudget = reply.remainingFilamentBudget,
            rows = rows,
            options = options,
            draftDestinations = filteredDraft,
            warnings = warnings,
        )
    }

    fun withDestination(
        state: ChangeModelColorsDraftState,
        sourceFilamentId: String?,
        destinationFilamentId: String,
    ): ChangeModelColorsDraftState {
        val next = LinkedHashMap(state.draftDestinations)
        if (sourceFilamentId != null && sourceFilamentId == destinationFilamentId) {
            next.remove(sourceFilamentId)
        } else {
            next[sourceFilamentId] = destinationFilamentId
        }
        return state.copy(
            errorMessage = null,
            draftDestinations = next,
            warnings = computeWarnings(
                state.rows,
                state.options,
                next,
                state.scopeObjectCount,
                state.affectedInstanceCount,
            ),
        )
    }

    fun swapPair(
        state: ChangeModelColorsDraftState,
        sourceA: String,
        sourceB: String,
    ): ChangeModelColorsDraftState {
        if (sourceA == sourceB) return state
        val targetA = state.draftDestinations[sourceA] ?: sourceA
        val targetB = state.draftDestinations[sourceB] ?: sourceB
        val next = LinkedHashMap(state.draftDestinations)
        if (targetB == sourceA) next.remove(sourceA) else next[sourceA] = targetB
        if (targetA == sourceB) next.remove(sourceB) else next[sourceB] = targetA
        return state.copy(
            errorMessage = null,
            draftDestinations = next,
            warnings = computeWarnings(
                state.rows,
                state.options,
                next,
                state.scopeObjectCount,
                state.affectedInstanceCount,
            ),
        )
    }

    fun swapFirstTwo(state: ChangeModelColorsDraftState): ChangeModelColorsDraftState {
        val assigned = state.rows.mapNotNull { it.sourceFilamentId }
        if (assigned.size < 2) return state
        return swapPair(state, assigned[0], assigned[1])
    }

    fun autoMatchCurrentColors(state: ChangeModelColorsDraftState): ChangeModelColorsDraftState {
        val enabled = state.options.filter { it.enabled }
        if (enabled.isEmpty() || state.rows.isEmpty()) return state
        val next = LinkedHashMap(state.draftDestinations)
        for (row in state.rows) {
            var best: FilamentOption? = null
            var bestDelta = Double.POSITIVE_INFINITY
            for (candidate in enabled) {
                val delta = ColorMath.deltaE2000(row.colorHex, candidate.color)
                if (delta < bestDelta - 1e-6) {
                    bestDelta = delta
                    best = candidate
                }
            }
            if (best != null) {
                if (row.sourceFilamentId != null && best.id == row.sourceFilamentId) {
                    next.remove(row.sourceFilamentId)
                } else {
                    next[row.sourceFilamentId] = best.id
                }
            }
        }
        return state.copy(
            errorMessage = null,
            draftDestinations = next,
            warnings = computeWarnings(
                state.rows,
                state.options,
                next,
                state.scopeObjectCount,
                state.affectedInstanceCount,
            ),
        )
    }

    fun resetDraft(state: ChangeModelColorsDraftState): ChangeModelColorsDraftState = state.copy(
        errorMessage = null,
        draftDestinations = emptyMap(),
        warnings = ChangeModelColorsWarnings(),
    )

    fun computeWarnings(
        rows: List<ChangeModelColorsRow>,
        options: List<FilamentOption>,
        draftDestinations: Map<String?, String>,
        scopeObjectCount: Long,
        affectedInstanceCount: Long,
    ): ChangeModelColorsWarnings {
        if (draftDestinations.isEmpty()) return ChangeModelColorsWarnings()
        val byId = options.associateBy { it.id }
        val targetCounts = LinkedHashMap<String, Int>()
        var materialMismatch = false
        var wipeTowerUntouched = false
        var layerEventsUntouched = 0L

        for (row in rows) {
            val staged = draftDestinations[row.sourceFilamentId]
            val effective = staged ?: row.sourceFilamentId
            if (effective != null) {
                targetCounts[effective] = (targetCounts[effective] ?: 0) + 1
            }
            if (staged != null) {
                if (row.referencedByWipeTower) wipeTowerUntouched = true
                layerEventsUntouched += row.referencedByLayerEventCount
                val srcMat = row.material?.trim()?.uppercase()?.takeIf { it.isNotEmpty() }
                val dstMat = byId[staged]?.material?.trim()?.uppercase()?.takeIf { it.isNotEmpty() }
                if (srcMat != null && dstMat != null && srcMat != dstMat) {
                    materialMismatch = true
                }
            }
        }
        val mergeConflict = targetCounts.values.any { it > 1 }
        val sharedCopies = if (affectedInstanceCount > scopeObjectCount) affectedInstanceCount else 0L
        return ChangeModelColorsWarnings(
            mergeConflict = mergeConflict,
            materialMismatch = materialMismatch,
            sharedCopyInstanceCount = sharedCopies,
            wipeTowerUntouched = wipeTowerUntouched,
            layerEventUntouchedCount = layerEventsUntouched,
        )
    }

    fun buildMappings(state: ChangeModelColorsDraftState): List<ProjectIntents.ModelColorMapping> =
        state.draftDestinations.entries.mapNotNull { (src, dst) ->
            if (src != null && src == dst) return@mapNotNull null
            ProjectIntents.ModelColorMapping(
                sourceFilamentId = if (src == null) ProjectIntents.OptionalId.Absent(ProjectIntents.Empty)
                else ProjectIntents.OptionalId.Value(units(src)),
                destinationFilamentId = units(dst),
            )
        }

    /** Maps `sourceFilamentId? -> 0xRRGGBB` for non-destructive live preview via `SceneSync`. */
    fun buildPreviewColorMap(state: ChangeModelColorsDraftState): Map<String?, Int> {
        if (!state.isOpen || state.stale || state.draftDestinations.isEmpty()) return emptyMap()
        val byId = state.options.associateBy { it.id }
        val out = LinkedHashMap<String?, Int>()
        for ((src, dst) in state.draftDestinations) {
            val hex = byId[dst]?.color ?: continue
            val norm = ColorMath.normalizeHex(hex)?.removePrefix("#") ?: continue
            val rgb = norm.toIntOrNull(16) ?: continue
            out[src] = rgb
        }
        return out
    }
}
