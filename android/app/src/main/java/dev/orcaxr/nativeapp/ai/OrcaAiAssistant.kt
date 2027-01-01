package dev.orcaxr.nativeapp.ai

import android.content.Context
import android.util.Log
import dev.orcaxr.core.FilamentOption
import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.nativeapp.mcp.McpContent
import dev.orcaxr.nativeapp.mcp.McpJson
import dev.orcaxr.nativeapp.mcp.McpManager
import dev.orcaxr.nativeapp.mcp.McpToolResult
import dev.orcaxr.nativeapp.mcp.tools.ModelingTools
import dev.orcaxr.nativeapp.mcp.tools.WorkspaceTools
import dev.orcaxr.nativeapp.project.ChangeModelColorsScopeMode
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Navigation handoff from Voice to the pre-filled Change Model Colors sheet on ambiguity, lossy merge, or stale state. */
data class VoiceColorRemapHandoff(
    val scopeMode: ChangeModelColorsScopeMode? = null,
    val explicitObjectIds: List<String>? = null,
    val prefillDestinations: Map<String?, String> = emptyMap(),
    val handoffNote: String,
    val capturedGuard: ProjectIntents.SessionGuard? = null,
)

/** Conflict handoff when on-device AI hits protected paint or mesh edits on a parametric object. */
data class VoiceParametricConflictHandoff(
    val objectId: String? = null,
    val options: List<String> = listOf("fork_new_object", "detach_parametric", "request_override"),
    val handoffNote: String,
)

/** Host-enforced confirmation/navigation handoff emitted by on-device AI/Voice. */
sealed interface VoiceHandoff {
    data class ColorRemap(val handoff: VoiceColorRemapHandoff) : VoiceHandoff
    data class ParametricConflict(val handoff: VoiceParametricConflictHandoff) : VoiceHandoff
    data class SupportInterface(
        val confirmSlot: Int,
        val safePresetName: String,
        val handoffNote: String,
    ) : VoiceHandoff
}

data class AssistantResponse(
    val text: String,
    val toolCall: LlmToolCall? = null,
    val toolResultText: String? = null,
    val isError: Boolean = false,
    val handoff: VoiceHandoff? = null,
) {
    val colorRemapHandoff: VoiceColorRemapHandoff?
        get() = (handoff as? VoiceHandoff.ColorRemap)?.handoff

    val parametricConflictHandoff: VoiceParametricConflictHandoff?
        get() = (handoff as? VoiceHandoff.ParametricConflict)?.handoff

    val supportInterfaceHandoff: VoiceHandoff.SupportInterface?
        get() = handoff as? VoiceHandoff.SupportInterface
}

data class AssistantMessage(
    val isUser: Boolean,
    val text: String,
    val toolCall: LlmToolCall? = null,
    val toolResult: String? = null,
)

class OrcaAiAssistant(
    private val context: Context,
    private val modelManager: LlmModelManager = LlmModelManager.getInstance(context),
) {
    internal data class FilamentSlotSummary(
        val slot: Int,
        val colorHex: String,
        val colorName: String,
        val name: String,
    )

    companion object {
        private const val TAG = "OrcaAiAssistant"
        internal const val MAX_TOOLS_PER_QUERY = 10

        /**
         * Curated allowlist of user-facing voice/assistant tools.
         * Excludes internal MCP UI-scraping, diagnostics, and recursive tools (e.g. `ask_local_ai`,
         * `get_ui_tree`, `click_ui_element`, `ping`, `get_app_logs`) so on-device models stay within
         * their token budget and maintain high tool-selection accuracy.
         */
        /**
         * Compact, sanitized filament alias context (`T1..Tn` physical + `M1..Mm` virtual,
         * printable ASCII <= 24 chars, bounded to <= 1,200 chars / <= 400 tokens even at 64 filaments).
         */
        internal fun buildCompactFilamentContext(options: List<FilamentOption>, maxChars: Int = 1200): String {
            val sb = StringBuilder()
            val physical = options.filter { !it.mixed }
            val virtual = options.filter { it.mixed }
            for ((idx, opt) in physical.withIndex()) {
                val safeName = WorkspaceTools.sanitizeAliasName(opt.name, 24)
                val line = "- T${idx + 1}: ${ColorNames.nameOf(opt.color)} (${opt.color}) $safeName\n"
                if (sb.length + line.length > maxChars) break
                sb.append(line)
            }
            for ((idx, opt) in virtual.take(16).withIndex()) {
                val safeName = WorkspaceTools.sanitizeAliasName(opt.name, 24)
                val line = "- M${idx + 1} [virtual]: ${ColorNames.nameOf(opt.color)} (${opt.color}) $safeName\n"
                if (sb.length + line.length > maxChars) break
                sb.append(line)
            }
            return sb.toString().trimEnd()
        }

        internal val ASSISTANT_TOOL_NAMES: Set<String> = setOf(
            // Colors, filaments & painting
            "remap_filaments",
            "assign_filament",
            "sync_filaments",
            "smart_paint",
            "semantic_paint_model",
            // Geometry & plate layout
            "scale_model",
            "transform_model",
            "duplicate_model",
            "delete_model",
            "arrange_bed",
            "add_primitive",
            "suggest_best_orientation",
            // Parametric CAD parameter adjustment & inspection (gated on active parametric context)
            "model_update_params",
            "model_inspect",
            // Slicing, settings & printability
            "slice_active_plate",
            "cancel_slice",
            "get_slice_summary",
            "get_slice_status",
            "update_print_settings",
            "get_print_settings",
            "audit_printability",
            "disable_wipe_tower",
            // Printer telemetry & control
            "get_printer_status",
            "control_printer",
            "connect_printer",
            "disconnect_printer",
            "send_to_printer",
            // General canonical actions (undo/redo/repair/etc.)
            "invoke_action",
        )

        private val DEFAULT_TOOL_PRIORITY: List<String> = listOf(
            "model_update_params",
            "remap_filaments",
            "scale_model",
            "transform_model",
            "smart_paint",
            "semantic_paint_model",
            "slice_active_plate",
            "get_printer_status",
            "get_slice_summary",
            "update_print_settings",
            "arrange_bed",
            "duplicate_model",
            "delete_model",
            "assign_filament",
            "audit_printability",
            "model_inspect",
            "invoke_action",
            "control_printer",
            "send_to_printer",
        )

        private val TOOL_KEYWORDS: Map<String, List<String>> = mapOf(
            "remap_filaments" to listOf("replace", "swap", "change", "switch", "turn", "color", "colour", "filament", "slot", "spool", "remap", "red", "blue", "pink", "yellow", "white", "black", "green", "orange", "purple", "gray", "grey", "cyan", "magenta", "brown", "teal"),
            "assign_filament" to listOf("assign", "filament", "slot", "extruder", "color", "colour", "spool", "material"),
            "sync_filaments" to listOf("sync", "add filament", "add color", "palette", "filament", "slot"),
            "smart_paint" to listOf("paint", "smart paint", "top", "bottom", "overhang", "support", "seam", "half", "region", "brush"),
            "semantic_paint_model" to listOf("paint", "pikachu", "pumpkin", "frog", "fox", "benchy", "character", "theme", "realistic", "spectrum", "like a"),
            "scale_model" to listOf("scale", "resize", "size", "bigger", "smaller", "double", "half", "shrink", "enlarge", "percent", "%", "fit", "maximize"),
            "transform_model" to listOf("move", "center", "centre", "rotate", "turn", "spin", "degrees", "drop", "bed", "flat", "position", "reset rotation"),
            "duplicate_model" to listOf("duplicate", "copy", "copies", "clone", "another"),
            "delete_model" to listOf("delete", "remove", "clear", "erase"),
            "arrange_bed" to listOf("arrange", "pack", "nest", "layout", "organize"),
            "add_primitive" to listOf("add", "create", "cube", "sphere", "cylinder", "cone", "disc", "torus", "primitive"),
            "suggest_best_orientation" to listOf("orient", "orientation", "rotate", "best angle", "lay", "flat", "overhang"),
            "model_update_params" to listOf("parameter", "parameters", "parametric", "width", "height", "depth", "thickness", "diameter", "hole", "holes", "radius", "fillet", "chamfer", "wall thickness", "wider", "thicker", "taller", "deeper", "mm", "millimeter", "millimeters"),
            "model_inspect" to listOf("inspect", "measure", "dimensions", "bounds", "clearance", "section", "parameter", "parameters", "how wide", "how tall", "how thick"),
            "slice_active_plate" to listOf("slice", "slicing", "gcode", "prepare"),
            "cancel_slice" to listOf("cancel", "stop", "abort", "slice", "slicing"),
            "get_slice_summary" to listOf("slice", "estimate", "how long", "print time", "filament", "weight", "layer", "take to print"),
            "get_slice_status" to listOf("slice", "slicing", "progress", "status"),
            "update_print_settings" to listOf(
                "brim", "support", "supports", "tree", "infill", "wall", "walls", "loop", "loops",
                "layer height", "setting", "settings", "adhesion",
                "easier to remove", "easy release", "easy-release", "removable support", "peel off",
                "breakaway", "support interface", "dissolvable", "soluble", "pva", "bvoh", "hips",
                "petg interface", "pla interface",
            ),
            "get_print_settings" to listOf("brim", "support", "supports", "infill", "wall", "setting", "settings", "current"),
            "audit_printability" to listOf("printability", "print cleanly", "overhang", "bridge", "floating", "thin wall", "audit", "check"),
            "disable_wipe_tower" to listOf("wipe tower", "prime tower", "tower"),
            "get_printer_status" to listOf("printer", "print", "finish", "done", "remaining", "time left", "how long", "status", "progress", "temperature", "nozzle", "bed", "temp", "heating", "head", "heads", "fan", "speed", "light", "led", "layer"),
            "control_printer" to listOf("pause", "resume", "cancel", "stop", "emergency", "printer", "print"),
            "connect_printer" to listOf("connect", "printer", "moonraker", "klipper"),
            "disconnect_printer" to listOf("disconnect", "printer"),
            "send_to_printer" to listOf("send", "upload", "print now", "start print", "printer"),
            "invoke_action" to listOf("undo", "redo", "repair", "split", "center", "drop", "arrange", "action", "light", "led", "pause after layer"),
        )

        /**
         * Filters MCP tools to the assistant-safe subset and ranks the most relevant tools
         * for [prompt], returning at most [maxTools] ordered highest-relevance first.
         *
         * Parametric tools (`model_update_params`, `model_inspect`) are included ONLY when
         * [hasParametricContext] is true, preventing collisions with `update_print_settings`
         * for slicing queries such as "increase wall count" on static meshes.
         */
        internal fun selectToolsForPrompt(
            prompt: String,
            availableTools: List<LlmToolDefinition>,
            maxTools: Int = MAX_TOOLS_PER_QUERY,
            hasParametricContext: Boolean = false,
        ): List<LlmToolDefinition> {
            if (availableTools.isEmpty() || maxTools <= 0) return emptyList()
            val parametricOnlyTools = setOf("model_update_params", "model_inspect")
            val nonRecursive = availableTools.filter {
                it.name != "ask_local_ai" && (hasParametricContext || it.name !in parametricOnlyTools)
            }
            val candidates = nonRecursive.filter { it.name in ASSISTANT_TOOL_NAMES }
                .ifEmpty { nonRecursive }
            if (candidates.size <= maxTools) {
                return candidates.sortedByDescending { scoreToolForPrompt(prompt, it) }
            }
            return candidates
                .sortedWith(
                    compareByDescending<LlmToolDefinition> { scoreToolForPrompt(prompt, it) }
                        .thenBy { tool ->
                            val idx = DEFAULT_TOOL_PRIORITY.indexOf(tool.name)
                            if (idx >= 0) idx else Int.MAX_VALUE
                        }
                        .thenBy { it.name },
                )
                .take(maxTools)
        }

        internal fun truncateToolResultForLlm(raw: String, maxChars: Int = 1600): String =
            if (raw.length <= maxChars) raw else raw.substring(0, maxChars - 3) + "..."

        private fun scoreToolForPrompt(prompt: String, tool: LlmToolDefinition): Int {
            val lower = prompt.lowercase()
            var score = 0
            val keywords = TOOL_KEYWORDS[tool.name].orEmpty()
            for (kw in keywords) {
                if (lower.contains(kw)) {
                    score += if (kw.contains(' ')) 6 else 4
                }
            }
            val words = Regex("""[a-z0-9]+""").findAll(lower).map { it.value }.filter { it.length >= 3 }.toSet()
            val nameTokens = tool.name.lowercase().split('_').toSet()
            for (w in words) {
                if (w in nameTokens) score += 5
            }
            return score
        }

        private val PAINT_EXCLUSION_REGEX = Regex(
            """\b(?:smart\s+paint|paint|painted|painting|top|bottom|left|right|front|back|overhang|overhangs|support|supports|seam|seams|half|like\s+a?|pikachu|pumpkin|frog|fox|benchy|eyes|head|face|wings|tail|feet|hands|layer|height)\b""",
            RegexOption.IGNORE_CASE,
        )

        private val SWAP_COLORS_REGEX = Regex(
            """\b(?:swap|exchange|trade|flip|invert|switch)\s+(?:the\s+)?([a-z0-9# ]+?)\s+(?:and|with)\s+(?:the\s+)?([a-z0-9# ]+?)(?:\s+(?:in|on|for|of)\s+(?:my|the|this)\s+(?:model|object|plate|dragon|print|part|parts).*)?[.!?]*$""",
            RegexOption.IGNORE_CASE,
        )

        private val REPLACE_COLOR_REGEX = Regex(
            """\b(?:replace|change|switch|turn|convert|swap\s+out)\s+(?:all\s+)?(?:the\s+)?([a-z0-9# ]+?)\s+(?:for|with|to|into)\s+(?:the\s+)?([a-z0-9# ]+?)(?:\s+(?:in|on|for|of)\s+(?:my|the|this)\s+(?:model|object|plate|dragon|print|part|parts).*)?[.!?]*$""",
            RegexOption.IGNORE_CASE,
        )

        private val MAKE_COLOR_REGEX = Regex(
            """\bmake\s+(?:all\s+)?(?:the\s+)?([a-z0-9# ]+?)\s+(?:into\s+|be\s+)?([a-z0-9# ]+?)(?:\s+(?:in|on|for|of)\s+(?:my|the|this)\s+(?:model|object|plate|dragon|print|part|parts).*)?[.!?]*$""",
            RegexOption.IGNORE_CASE,
        )

        private val FILLER_WORDS_REGEX = Regex(
            """\b(?:the|my|this|that|all|filament|filaments|color|colour|colors|colours|spool|spools|material|parts?|areas?|sections?|please|model|object)\b""",
            RegexOption.IGNORE_CASE,
        )

        private val SLOT_CAPTURE_REGEX = Regex("""^(?:slot|extruder|tool|spool|#)\s*#?\s*(\d+)$""", RegexOption.IGNORE_CASE)

        private fun resolveAllSlotsInSummaries(rawPhrase: String, filaments: List<FilamentSlotSummary>): List<FilamentSlotSummary> {
            val cleaned = rawPhrase
                .replace(FILLER_WORDS_REGEX, " ")
                .replace(Regex("""\s+"""), " ")
                .trim()
            if (cleaned.isEmpty()) return emptyList()

            val directNum = cleaned.toIntOrNull()
                ?: SLOT_CAPTURE_REGEX.matchEntire(cleaned)?.groupValues?.get(1)?.toIntOrNull()
            if (directNum != null) {
                return filaments.filter { it.slot == directNum }
            }

            val norm = cleaned.lowercase().replace("grey", "gray")
            val exact = filaments.filter { it.colorName.lowercase().replace("grey", "gray") == norm }
            if (exact.isNotEmpty()) return exact
            return filaments.filter {
                val c = it.colorName.lowercase().replace("grey", "gray")
                c.contains(norm) || norm.contains(c)
            }
        }

        private fun resolveSlotInSummaries(rawPhrase: String, filaments: List<FilamentSlotSummary>): FilamentSlotSummary? {
            val matches = resolveAllSlotsInSummaries(rawPhrase, filaments)
            return if (matches.size == 1) matches.first() else matches.firstOrNull()
        }

        /**
         * Deterministic parser for unambiguous whole-model filament replacement / swap voice commands
         * (e.g. "replace the blue for pink", "change blue to pink", "swap yellow and blue").
         * When multiple slots share the source color name (e.g. two Blue slots in a 3MF), all matching
         * source slots are remapped to the target slot.
         * Excludes regional/character paint requests so those stay routed to `smart_paint` / `semantic_paint_model`.
         */
        internal fun parseFilamentRemapCall(
            prompt: String,
            filaments: List<FilamentSlotSummary>,
        ): LlmToolCall? {
            if (filaments.size < 2) return null
            val trimmed = prompt.trim()
            if (trimmed.isEmpty() || PAINT_EXCLUSION_REGEX.containsMatchIn(trimmed)) return null

            // Check swap first ("swap blue and pink", "switch blue and pink")
            SWAP_COLORS_REGEX.find(trimmed)?.let { match ->
                val a = resolveSlotInSummaries(match.groupValues[1], filaments)
                val b = resolveSlotInSummaries(match.groupValues[2], filaments)
                if (a != null && b != null && a.slot != b.slot) {
                    val args = McpJson.stringify(
                        mapOf("mapping" to mapOf(a.slot.toString() to b.slot, b.slot.toString() to a.slot)),
                    )
                    return LlmToolCall(name = "remap_filaments", arguments = args)
                }
            }

            // Check directional replace ("replace the blue for pink", "change blue to pink")
            val replaceMatch = REPLACE_COLOR_REGEX.find(trimmed) ?: MAKE_COLOR_REGEX.find(trimmed)
            if (replaceMatch != null) {
                val dst = resolveSlotInSummaries(replaceMatch.groupValues[2], filaments) ?: return null
                val sources = resolveAllSlotsInSummaries(replaceMatch.groupValues[1], filaments)
                    .filter { it.slot != dst.slot }
                if (sources.isNotEmpty()) {
                    val mapping = linkedMapOf<String, Any>()
                    for (src in sources) {
                        mapping[src.slot.toString()] = dst.slot
                    }
                    val args = McpJson.stringify(mapOf("mapping" to mapping))
                    return LlmToolCall(name = "remap_filaments", arguments = args)
                }
            }
            return null
        }

        internal fun buildCommandRules(selectedToolNames: Set<String>): String = buildString {
            if ("model_update_params" in selectedToolNames) {
                appendLine("- Adjust parametric dimensions (e.g. 'make wall 3mm thicker', 'set hole diameter to 5mm'): call `model_update_params` with `params` (absolute mm) or `deltas` (relative mm) using parameter names from PARAMETRIC OBJECT.")
            }
            if ("model_inspect" in selectedToolNames) {
                appendLine("- Measure or inspect a parametric object's dimensions or parameters: call `model_inspect`.")
            }
            if ("remap_filaments" in selectedToolNames) {
                appendLine("- Replace color (e.g. 'replace blue for pink'): call `remap_filaments` with mapping={\"<src_slot>\": <dst_slot>} (ONLY changed slots).")
                appendLine("- Swap two colors (e.g. 'swap blue and pink'): call `remap_filaments` with mapping={\"<slotA>\": <slotB>, \"<slotB>\": <slotA>}.")
            }
            if ("assign_filament" in selectedToolNames) {
                appendLine("- Assign slot to selected model/part: call `assign_filament` with slot=<slot_number>.")
            }
            if ("smart_paint" in selectedToolNames) {
                appendLine("- Paint a region (e.g. 'paint top half white', 'paint overhangs'): call `smart_paint` with prompt and assignments.")
            }
            if ("semantic_paint_model" in selectedToolNames) {
                appendLine("- Paint as character/theme (e.g. 'paint like Pikachu'): call `semantic_paint_model` with character.")
            }
            if ("scale_model" in selectedToolNames) {
                appendLine("- Scale/resize: call `scale_model` with percent=<num>, factor=<num>, or action=\"fit_volume\"|\"reset\".")
            }
            if ("transform_model" in selectedToolNames) {
                appendLine("- Move/center/drop/rotate: call `transform_model` with operation=\"center\"|\"drop_to_bed\"|\"rotate\"|\"reset_rotation\" (and z_deg for rotate).")
            }
            if ("duplicate_model" in selectedToolNames) {
                appendLine("- Duplicate/copy: call `duplicate_model` with count=<num>.")
            }
            if ("delete_model" in selectedToolNames) {
                appendLine("- Delete/remove model: call `delete_model`.")
            }
            if ("arrange_bed" in selectedToolNames) {
                appendLine("- Auto-arrange bed: call `arrange_bed`.")
            }
            if ("slice_active_plate" in selectedToolNames) {
                appendLine("- Slice active plate: call `slice_active_plate`.")
            }
            if ("update_print_settings" in selectedToolNames) {
                appendLine("- Change brim/supports/infill/walls or enable easy-release support interface (`easy_release_support: \"interface\"`): call `update_print_settings`.")
            }
            if ("get_printer_status" in selectedToolNames) {
                appendLine("- Live printer progress/time left/temps: call `get_printer_status`.")
            }
            if ("get_slice_summary" in selectedToolNames) {
                appendLine("- Sliced print time/filament estimate: call `get_slice_summary`.")
            }
            if ("audit_printability" in selectedToolNames) {
                appendLine("- Check printability/overhangs/bridges: call `audit_printability`.")
            }
            if ("invoke_action" in selectedToolNames) {
                appendLine("- Undo/redo: call `invoke_action` with action_id=\"edit_undo\" or \"edit_redo\".")
            }
        }.trim()

        /**
         * Normalizes speech recognition mishearings and phonetic typos (e.g. "how kong" -> "how long").
         */
        fun normalizeSpeechQuery(prompt: String): String {
            var normalized = prompt.trim()
            normalized = normalized.replace(Regex("""\bhow\s+(?:kong|gong)\b""", RegexOption.IGNORE_CASE), "how long")
            return normalized
        }

        /**
         * Checks whether a user prompt asks about the live physical printer's completion time,
         * remaining print duration, or print status.
         */
        fun isPrinterStatusQuery(prompt: String): Boolean {
            val lower = prompt.lowercase()
            val mentionsPrinterOrJob = lower.contains("printer") || lower.contains("print job") || lower.contains("the print") || lower.contains("live twin") || lower.contains("time machine")
            val asksStatusOrTelemetry = lower.contains("finish") || lower.contains("done") || lower.contains("complete") ||
                    lower.contains("time left") || lower.contains("remaining") || lower.contains("how long") || lower.contains("how kong") ||
                    lower.contains("printing") || lower.contains("status") || lower.contains("progress") ||
                    lower.contains("temperature") || lower.contains("nozzle") || lower.contains("bed temp")
            if (mentionsPrinterOrJob && asksStatusOrTelemetry) return true
            if (Regex("""\bhow\s+(?:long|kong)\s+until\b.*\b(?:finish|done|end)\b""", RegexOption.IGNORE_CASE).containsMatchIn(lower)) return true
            if (Regex("""\bwhen\s+(?:will|does|is)\b.*\b(?:finish|done)\b""", RegexOption.IGNORE_CASE).containsMatchIn(lower)) return true
            return false
        }

        /**
         * Formats duration strings (e.g. "1h 04m", "25m 10s", "45s") into natural spoken English.
         */
        fun formatDurationForSpeech(raw: String): String {
            val clean = raw.trim()
                .removePrefix("about").removePrefix("approximately")
                .removeSuffix("left").removeSuffix("remaining").trim()
            if (clean.isBlank() || clean == "—" || clean == "-") return ""

            val hMatch = Regex("""(\d+)\s*h(?:our(?:s)?)?""", RegexOption.IGNORE_CASE).find(clean)
            val mMatch = Regex("""(\d+)\s*m(?:in(?:ute)?(?:s)?)?(?!\w)""", RegexOption.IGNORE_CASE).find(clean)
            val sMatch = Regex("""(\d+)\s*s(?:ec(?:ond)?(?:s)?)?(?!\w)""", RegexOption.IGNORE_CASE).find(clean)

            val hours = hMatch?.groupValues?.get(1)?.toIntOrNull()
            val minutes = mMatch?.groupValues?.get(1)?.toIntOrNull()
            val seconds = sMatch?.groupValues?.get(1)?.toIntOrNull()

            val parts = mutableListOf<String>()
            if (hours != null && hours > 0) {
                parts.add(if (hours == 1) "1 hour" else "$hours hours")
            }
            if (minutes != null && (minutes > 0 || hours == null)) {
                parts.add(if (minutes == 1) "1 minute" else "$minutes minutes")
            }
            if (seconds != null && hours == null) {
                parts.add(if (seconds == 1) "1 second" else "$seconds seconds")
            }
            return when (parts.size) {
                0 -> ""
                1 -> parts[0]
                2 -> "${parts[0]} and ${parts[1]}"
                else -> "${parts[0]}, ${parts[1]}, and ${parts[2]}"
            }
        }

        /**
         * Formats printer telemetry JSON from get_printer_status into concise, natural spoken English
         * suitable for Text-to-Speech (TTS).
         */
        fun formatPrinterStatusForTts(resultText: String): String {
            val obj = McpJson.parseObject(resultText) ?: return "Printer status unavailable."
            val connected = obj["connected"] as? Boolean ?: false
            val connecting = obj["connecting"] as? Boolean ?: false

            if (!connected) {
                return if (connecting) "The printer is currently connecting." else "The printer is not connected."
            }

            val headline = obj["headline"] as? String
            val detail = obj["detail"] as? String
            val progressPercent = (obj["progress_percent"] as? Number)?.toDouble()
            val facts = obj["facts"] as? Map<*, *>
            val tone = obj["tone"] as? String

            val headlineLower = (headline ?: "").lowercase()
            val isPrinting = headlineLower.startsWith("printing") || tone == "Active"
            val isPaused = headlineLower.startsWith("paused") || tone == "Attention"
            val isFinished = headlineLower.startsWith("finished") || headlineLower.startsWith("complete")
            val isIdle = headlineLower == "idle" || headlineLower == "standby" || tone == "Idle"
            val isError = headlineLower.startsWith("error") || tone == "Danger"

            // Look for remaining duration in facts or detail
            val rawLeft = facts?.get("Left (approx.)") as? String
            val spokenLeft = rawLeft?.let { formatDurationForSpeech(it) }?.ifBlank { null }
                ?: detail?.let { formatDurationForSpeech(it) }?.ifBlank { null }

            val pct = progressPercent?.toInt()

            if (isPrinting) {
                val printJobName = headline?.removePrefix("Printing")?.removePrefix("printing")
                    ?.trim()?.removeSuffix(".gcode")?.replace('_', ' ')?.ifBlank { null }

                val prefix = if (!printJobName.isNullOrBlank()) "Printing $printJobName is" else "The print is"
                val timePhrase = if (!spokenLeft.isNullOrBlank()) "with about $spokenLeft remaining" else ""
                val progressPhrase = when {
                    pct != null && timePhrase.isNotBlank() -> "$pct percent complete, $timePhrase."
                    pct != null -> "$pct percent complete."
                    timePhrase.isNotBlank() -> "$timePhrase."
                    else -> "in progress."
                }

                val layerInfo = facts?.get("Layer") as? String
                val layerPhrase = if (!layerInfo.isNullOrBlank()) {
                    val layerSpoken = VoiceInputManager.sanitizeForTts(layerInfo)
                    " On layer $layerSpoken."
                } else ""

                return "$prefix $progressPhrase$layerPhrase".trim()
            }

            if (isPaused) {
                val timePhrase = if (!spokenLeft.isNullOrBlank()) " with about $spokenLeft remaining" else ""
                return if (pct != null) {
                    "The print is currently paused at $pct percent$timePhrase."
                } else {
                    "The print is currently paused."
                }
            }

            if (isFinished) {
                return "The print is finished and ready on the bed."
            }

            if (isIdle) {
                val nozzle = facts?.get("Nozzle") as? String
                val nozzleTemp = nozzle?.let { Regex("""(\d+)\s*°C""").find(it)?.groupValues?.get(1)?.toIntOrNull() }
                return if (nozzleTemp != null && nozzleTemp > 50) {
                    "The printer is idle and no print is currently running. The nozzle is at $nozzleTemp degrees."
                } else {
                    "The printer is idle and no print is currently running."
                }
            }

            if (isError) {
                val msg = headline?.removePrefix("Error:")?.removePrefix("Error")?.trim() ?: "unknown error"
                return "The printer reported an error: $msg."
            }

            val factsStr = facts?.entries?.take(2)?.joinToString(", ") { "${it.key} is ${it.value}" }
            return buildString {
                if (!headline.isNullOrBlank()) append("Printer is $headline. ")
                if (!factsStr.isNullOrBlank()) append(factsStr)
            }.ifBlank { "Printer is connected." }
        }

        /**
         * Returns true when a user query asks whether the active build plate will print cleanly,
         * or asks about overhangs, bridges, thin walls, floating parts, or needed supports/brim.
         */
        fun isPrintabilityQuery(prompt: String): Boolean {
            val lower = prompt.lowercase()
            if (lower.contains("printability") || lower.contains("print cleanly") || lower.contains("will this print")) {
                return true
            }
            if (lower.contains("need support") || lower.contains("need supports") || lower.contains("need a brim") || lower.contains("need brim")) {
                return true
            }
            val asksCheck = lower.contains("check") || lower.contains("audit") || lower.contains("analyze") || lower.contains("analyse") || lower.contains("any")
            val mentionsGeo = lower.contains("overhang") || lower.contains("bridge") || lower.contains("floating") || lower.contains("thin wall") || lower.contains("bed contact")
            return asksCheck && mentionsGeo
        }

        internal fun formatPrintabilityForTts(summary: ProjectIntents.PrintabilitySummary): String {
            fun utf16(units: List<Int>): String = String(CharArray(units.size) { units[it].toChar() })
            if (summary.floatingPartCount > 0) {
                return "${summary.floatingPartCount} floating part sits above the build plate. Drop it to the bed before slicing."
            }
            if (summary.readyToSlice) {
                return "Ready to slice cleanly with %.0f square millimeters of bed contact and %.1f percent overhangs."
                    .format(java.util.Locale.US, summary.bedContactAreaMm2, summary.overhangPercent)
            }
            val fixes = summary.remediations.joinToString(", ") { utf16(it.title) }
            return if (fixes.isNotBlank()) {
                "Found %.1f percent overhangs and %.0f square millimeters of bed contact. Recommended fixes: %s."
                    .format(java.util.Locale.US, summary.overhangPercent, summary.bedContactAreaMm2, fixes)
            } else {
                VoiceInputManager.sanitizeForTts(utf16(summary.headline))
            }
        }

        /**
         * Formats `audit_printability` JSON result text into concise spoken English for TTS.
         */
        fun formatPrintabilityReportForTts(resultText: String): String {
            val obj = McpJson.parseObject(resultText) ?: return "Printability audit completed."
            val floating = (obj["floating_part_count"] as? Number)?.toLong() ?: 0L
            val ready = obj["ready_to_slice"] as? Boolean ?: false
            val bedContact = (obj["bed_contact_area_mm2"] as? Number)?.toDouble() ?: 0.0
            val overhang = (obj["overhang_percent"] as? Number)?.toDouble() ?: 0.0
            if (floating > 0L) {
                return "$floating floating part sits above the build plate. Drop it to the bed before slicing."
            }
            if (ready) {
                return "Ready to slice cleanly with %.0f square millimeters of bed contact and %.1f percent overhangs."
                    .format(java.util.Locale.US, bedContact, overhang)
            }
            val remediations = (obj["remediations"] as? List<*>)
                ?.mapNotNull { (it as? Map<*, *>)?.get("title") as? String }
                ?.takeIf { it.isNotEmpty() }
                ?.joinToString(", ")
            return if (!remediations.isNullOrBlank()) {
                "Found %.1f percent overhangs and %.0f square millimeters of bed contact. Recommended fixes: %s."
                    .format(java.util.Locale.US, overhang, bedContact, remediations)
            } else {
                VoiceInputManager.sanitizeForTts((obj["headline"] as? String).orEmpty())
                    .ifBlank { "Printability audit completed." }
            }
        }
    }

    suspend fun query(
        userPrompt: String,
        history: List<AssistantMessage> = emptyList(),
        onToken: ((String) -> Unit)? = null,
    ): AssistantResponse = withContext(Dispatchers.IO) {
        val normalizedPrompt = normalizeSpeechQuery(userPrompt)
        if (isPrintabilityQuery(normalizedPrompt) && McpManager.registry?.getTool("audit_printability") != null) {
            val result = try {
                McpManager.registry?.callTool("audit_printability", emptyMap())
            } catch (_: Throwable) {
                null
            }
            if (result != null) {
                val resultText = result.content.joinToString("\n") {
                    when (it) {
                        is McpContent.Text -> it.text
                        is McpContent.Image -> "[Image]"
                    }
                }
                val text = if (result.isError) {
                    "Could not check printability: ${VoiceInputManager.sanitizeForTts(resultText)}."
                } else {
                    formatPrintabilityReportForTts(resultText)
                }
                return@withContext AssistantResponse(
                    text = text,
                    toolCall = LlmToolCall(name = "audit_printability", arguments = "{}"),
                    toolResultText = resultText,
                    isError = result.isError,
                )
            }
        }
        val engine = modelManager.ensureInitialized()
        if (engine == null) {
            val aicore = modelManager.aiCoreStatus.value
            val dl = modelManager.downloadState.value
            return@withContext AssistantResponse(
                text = "No on-device AI model is active yet.\n" +
                       "• Tensor TPU (AICore): ${formatAiCoreStatus(aicore)}\n" +
                       "• Local Gemma: ${formatDownloadState(dl)}\n\n" +
                       "Please download or enable a model in Settings to use Orca AI offline.",
                isError = true,
            )
        }

        // 1. Prepare compact structured context (no duplicate raw workspace JSON blob)
        val project = McpManager.context?.project
        val allOptions = project?.view?.filaments?.options.orEmpty()
        val filamentSummaries = allOptions
            .filter { !it.mixed }
            .mapIndexed { idx, opt ->
                FilamentSlotSummary(
                    slot = idx + 1,
                    colorHex = opt.color,
                    colorName = ColorNames.nameOf(opt.color),
                    name = opt.name,
                )
            }

        val filamentsSummary = buildCompactFilamentContext(allOptions)

        val allObjects = project?.view?.rows?.filter { it.kind.name == "Object" }.orEmpty()
        val activePlateObjects = allObjects.take(12).joinToString("\n") { row ->
            val label = String(CharArray(row.label.size) { row.label[it].toChar() })
            val fil = (row.indicators.filament as? ProjectIntents.OptionalObjectTreeFilament.Value)?.value?.let { f ->
                val color = String(CharArray(f.color.size) { f.color[it].toChar() })
                val colorName = ColorNames.nameOf(color)
                val slotMatch = filamentSummaries.firstOrNull { it.colorHex.equals(color, ignoreCase = true) }
                if (slotMatch != null) "using Slot ${slotMatch.slot} $colorName ($color)" else "using $colorName ($color)"
            } ?: "default filament"
            "- \"$label\": $fil"
        }.let { list ->
            if (allObjects.size > 12) "$list\n- (+${allObjects.size - 12} more objects)" else list
        }

        val workspaceHeader = project?.view?.let { v ->
            val activePlateName = v.activePlate?.name ?: "Plate 1"
            "Project: \"${v.name}\" | Plate: $activePlateName (${v.plates} total) | Objects: ${allObjects.size} | Selected: ${v.selection.total}"
        }.orEmpty()

        val printerTelemetry = try {
            val device = McpManager.context?.device
            val state = device?.state
            if (state?.connected == true) {
                val summary = state.summary
                val headline = summary?.headline?.let { String(CharArray(it.size) { i -> it[i].toChar() }) }.orEmpty()
                val progress = (summary?.progress as? ProjectIntents.OptionalFinite.Value)?.let { " ${(it.value * 100).toInt()}%" }.orEmpty()
                val facts = summary?.facts?.take(3)?.joinToString(", ") { fact ->
                    val label = String(CharArray(fact.label.size) { i -> fact.label[i].toChar() })
                    val value = String(CharArray(fact.value.size) { i -> fact.value[i].toChar() })
                    "$label: $value"
                }.orEmpty()
                "Printer: Connected ($headline$progress${if (facts.isNotBlank()) ", $facts" else ""})"
            } else "Printer: Disconnected"
        } catch (_: Throwable) {
            "Printer: Disconnected"
        }

        val sliceTelemetry = try {
            val prep = McpManager.context?.prepare
            val res = prep?.state?.result
            if (res != null) {
                "Slice ready: ${res.row.ifBlank { res.summary }}"
            } else if (prep?.state?.job != null) {
                "Slicing: ${prep.state.job?.percent ?: 0}%"
            } else "Plate not sliced"
        } catch (_: Throwable) {
            "Plate not sliced"
        }

        val selectedObjectId = project?.view?.selection?.primary?.let { primary ->
            when (primary) {
                is ProjectIntents.SelectionEntity.Object -> String(CharArray(primary.value.size) { primary.value[it].toChar() })
                else -> null
            }
        }
        val parametricSummary = ModelingTools.activeParametricSummaryForAi(selectedObjectId)
        val hasParametricContext = !parametricSummary.isNullOrBlank()

        // 2. Filter and rank assistant-safe tools so on-device models stay within token limits
        val allTools = McpManager.registry?.listTools()?.map { mcpTool ->
            @Suppress("UNCHECKED_CAST")
            LlmToolDefinition(
                name = mcpTool.name,
                description = mcpTool.description,
                inputSchema = mcpTool.inputSchema as Map<String, Any>,
            )
        }.orEmpty()
        val tools = selectToolsForPrompt(normalizedPrompt, allTools, hasParametricContext = hasParametricContext)
        val selectedToolNames = tools.map { it.name }.toSet()
        val commandRules = buildCommandRules(selectedToolNames)

        val promptWithContext = buildString {
            if (history.isNotEmpty()) {
                appendLine("RECENT HISTORY:")
                for (msg in history.takeLast(4)) {
                    val role = if (msg.isUser) "User" else "Assistant"
                    appendLine("$role: ${msg.text.trim().take(160)}")
                }
                appendLine()
            }
            if (workspaceHeader.isNotBlank()) {
                appendLine("WORKSPACE: $workspaceHeader")
            }
            if (!parametricSummary.isNullOrBlank()) {
                appendLine(parametricSummary)
            }
            if (filamentsSummary.isNotBlank()) {
                appendLine("LOADED FILAMENTS:")
                appendLine(filamentsSummary)
            }
            if (activePlateObjects.isNotBlank()) {
                appendLine("OBJECTS ON PLATE:")
                appendLine(activePlateObjects)
            }
            appendLine("TELEMETRY: $printerTelemetry | $sliceTelemetry")
            if (commandRules.isNotBlank()) {
                appendLine()
                appendLine("RULES:")
                appendLine(commandRules)
            }
            appendLine()
            appendLine("USER INSTRUCTION:")
            append(normalizedPrompt)
        }.trim()

        Log.i(TAG, "Running tool inference on ${engine.backendName} with ${tools.size}/${allTools.size} tools (contextChars=${promptWithContext.length})...")
        var toolCallError: Throwable? = null
        var toolCall = try {
            engine.runToolCall(promptWithContext, tools, LlmInferenceProfile.COMMAND)
        } catch (t: Throwable) {
            toolCallError = t
            Log.w(TAG, "runToolCall threw: ${t.message}", t)
            null
        }

        // Normalize direct canonical action IDs (e.g. Gemini Nano emitting {"tool":"edit_undo"} instead of invoke_action)
        if (toolCall != null &&
            McpManager.registry?.getTool(toolCall.name) == null &&
            McpManager.registry?.getTool("invoke_action") != null &&
            toolCall.name in setOf("edit_undo", "edit_redo", "arrange_all", "center_on_plate", "drop_to_bed", "split_to_objects", "repair_mesh")
        ) {
            val actionId = toolCall.name
            Log.i(TAG, "Normalizing direct action tool '$actionId' to invoke_action")
            toolCall = LlmToolCall(name = "invoke_action", arguments = McpJson.stringify(mapOf("action_id" to actionId)))
        }

        // Resilient routing safeguards for unambiguous slicer/printer/color-remap commands
        if (isPrintabilityQuery(normalizedPrompt)) {
            if (toolCall == null || toolCall.name == "get_slice_summary") {
                Log.i(TAG, "Routing query to audit_printability (was: ${toolCall?.name})")
                toolCall = LlmToolCall(name = "audit_printability", arguments = "{}")
            }
        } else if (isPrinterStatusQuery(normalizedPrompt)) {
            if (toolCall == null || toolCall.name == "get_slice_summary") {
                Log.i(TAG, "Routing query to get_printer_status (was: ${toolCall?.name})")
                toolCall = LlmToolCall(name = "get_printer_status", arguments = "{}")
            }
        } else {
            val parsedRemap = parseFilamentRemapCall(normalizedPrompt, filamentSummaries)
            if (parsedRemap != null && McpManager.registry?.getTool("remap_filaments") != null) {
                val parsedMap = (McpJson.parseObject(parsedRemap.arguments)?.get("mapping") as? Map<*, *>).orEmpty()
                val modelMap: Map<*, *> = if (toolCall?.name == "remap_filaments") {
                    (McpJson.parseObject(toolCall.arguments)?.get("mapping") as? Map<*, *>).orEmpty()
                } else {
                    emptyMap<Any?, Any?>()
                }
                val needsRedirect = toolCall == null ||
                    toolCall.name !in setOf("remap_filaments", "smart_paint", "semantic_paint_model") ||
                    (toolCall.name == "remap_filaments" && parsedMap.size > modelMap.size && modelMap.keys.all { it in parsedMap.keys })
                if (needsRedirect) {
                    Log.i(TAG, "Routing color remap query to remap_filaments (was: ${toolCall?.name}): ${parsedRemap.arguments}")
                    toolCall = parsedRemap
                }
            }
        }

        if (toolCall != null && McpManager.registry?.getTool(toolCall.name) != null) {
            Log.i(TAG, "Model selected tool: ${toolCall.name} with args: ${toolCall.arguments}")
            val rawParsedArgs = McpJson.parseObject(toolCall.arguments) ?: emptyMap()
            val parsedArgs = if (toolCall.name == "model_update_params") {
                LinkedHashMap(rawParsedArgs).apply { put("local_priority", true) }
            } else {
                rawParsedArgs
            }
            val result = try {
                McpManager.registry?.callTool(toolCall.name, parsedArgs)
            } catch (t: Throwable) {
                McpToolResult.error(t.message ?: "Unexpected tool error")
            }

            val rawResultText = result?.content?.joinToString("\n") {
                when (it) {
                    is McpContent.Text -> it.text
                    is McpContent.Image -> "[Image captured: ${it.mimeType}]"
                }
            } ?: "Tool executed."
            val resultText = if (toolCall.name in setOf("model_update_params", "model_inspect")) {
                truncateToolResultForLlm(rawResultText)
            } else {
                rawResultText
            }

            var handoff: VoiceHandoff? = null
            val summaryText = if (result?.isError == true) {
                val isRemapHandoff = toolCall.name == "remap_filaments" && (
                    resultText.contains("AMBIGUOUS_FILAMENT") ||
                        resultText.contains("LOSSY_MERGE_REQUIRES_CONFIRMATION") ||
                        resultText.contains("STALE_STATE")
                    )
                val isParametricConflict = toolCall.name == "model_update_params" &&
                    resultText.contains("paint_or_edit_conflict")
                val isSupportConfirm = toolCall.name == "update_print_settings" &&
                    resultText.contains("confirmation_required")
                if (isRemapHandoff) {
                    val requestedScope = when (parsedArgs["scope"] as? String) {
                        "selected" -> ChangeModelColorsScopeMode.SELECTED
                        "active_plate" -> ChangeModelColorsScopeMode.ACTIVE_PLATE
                        "project" -> ChangeModelColorsScopeMode.PROJECT
                        else -> null
                    }
                    handoff = VoiceHandoff.ColorRemap(
                        VoiceColorRemapHandoff(
                            scopeMode = requestedScope,
                            handoffNote = resultText.trim(),
                        ),
                    )
                    "Opening Change Model Colors so you can review and confirm the color mapping."
                } else if (isParametricConflict) {
                    val errObj = McpJson.parseObject(rawResultText)
                    @Suppress("UNCHECKED_CAST")
                    val details = errObj?.get("details") as? Map<String, Any?>
                    val conflictObjectId = details?.get("object_id") as? String
                    handoff = VoiceHandoff.ParametricConflict(
                        VoiceParametricConflictHandoff(
                            objectId = conflictObjectId,
                            handoffNote = resultText.trim(),
                        ),
                    )
                    "That parametric model has manual paint or mesh edits. You can fork it as a new object or confirm overwriting it."
                } else if (isSupportConfirm) {
                    val errObj = McpJson.parseObject(rawResultText)
                    val slot = (errObj?.get("confirm_slot") as? Number)?.toInt() ?: 1
                    val rawPreset = (errObj?.get("confirm_preset_name") as? String).orEmpty()
                    val safePreset = WorkspaceTools.sanitizeAliasName(rawPreset, 48).ifEmpty { "support spool" }
                    handoff = VoiceHandoff.SupportInterface(
                        confirmSlot = slot,
                        safePresetName = safePreset,
                        handoffNote = (errObj?.get("message") as? String)?.trim() ?: resultText.trim(),
                    )
                    "Head $slot ($safePreset) is on the printer and not yet in this project. Please confirm to add it and enable easy-release supports."
                } else {
                    val cleanError = VoiceInputManager.sanitizeForTts(resultText)
                        .removePrefix("Failed to")
                        .removePrefix("Error:")
                        .trim()
                    "Could not execute ${toolCall.name}: $cleanError."
                }
            } else {
                when (toolCall.name) {
                    "model_update_params" -> "Updated the parametric model parameters."
                    "model_inspect" -> {
                        val obj = McpJson.parseObject(rawResultText)
                        val name = obj?.get("name") as? String
                        if (!name.isNullOrBlank()) "Inspected parametric model $name." else "Inspected the parametric model."
                    }
                    "scale_model" -> resultText.trim()
                    "transform_model" -> resultText.trim()
                    "duplicate_model" -> resultText.trim()
                    "delete_model" -> resultText.trim()
                    "arrange_bed" -> resultText.trim()
                    "remap_filaments" -> {
                        if (resultText.contains("0 scopes", ignoreCase = true) ||
                            resultText.contains("No filament changes", ignoreCase = true)
                        ) {
                            VoiceInputManager.sanitizeForTts(resultText.trim())
                        } else {
                            "Updated model filament colors."
                        }
                    }
                    "smart_paint", "smart_paint_apply" -> "Smart painted the 3D model."
                    "semantic_paint_model" -> resultText.trim()
                    "slice_active_plate" -> "Started slicing the active build plate."
                    "assign_filament" -> "Assigned filament to the selected model."
                    "invoke_action" -> "Executed action ${parsedArgs["action_id"] ?: ""}."
                    "get_slice_summary" -> {
                        val obj = McpJson.parseObject(resultText)
                        val row = obj?.get("row_description") as? String ?: obj?.get("summary") as? String
                        if (!row.isNullOrBlank()) {
                            VoiceInputManager.sanitizeForTts(row)
                        } else {
                            "Slice summary retrieved."
                        }
                    }
                    "get_printer_status" -> formatPrinterStatusForTts(resultText)
                    "audit_printability" -> formatPrintabilityReportForTts(resultText)
                    else -> VoiceInputManager.sanitizeForTts(resultText.trim())
                }
            }

            return@withContext AssistantResponse(
                text = summaryText,
                toolCall = toolCall,
                toolResultText = resultText,
                isError = (result?.isError ?: false) && handoff == null,
                handoff = handoff,
            )
        }

        // Never fall back to hallucinated chat when tool inference itself errored out.
        if (toolCallError != null) {
            val detail = VoiceInputManager.sanitizeForTts(toolCallError.message ?: "inference failed").trim()
            return@withContext AssistantResponse(
                text = "Could not process that command: $detail.",
                isError = true,
            )
        }

        // If no tool was called, run plain inference to chat or explain
        Log.i(TAG, "No tool triggered, generating conversational answer...")
        val conversationalPrompt = """
You are OrcaXR AI, a voice-enabled 3D printing slicer assistant.
Respond in 1 or 2 short, direct sentences (maximum 25 words) that sound completely natural when read by text-to-speech.
RULES:
- NEVER use emojis or pictographs.
- NEVER use markdown formatting like asterisks, bullet points, hashtags, or code blocks.
- Speak in plain, clear conversational English.

$promptWithContext
""".trim()

        val responseText = try {
            val raw = engine.runInference(conversationalPrompt, profile = LlmInferenceProfile.CHAT, onToken = onToken)
            VoiceInputManager.sanitizeForTts(raw)
        } catch (t: Throwable) {
            Log.e(TAG, "runInference threw", t)
            "Error running inference: ${t.message}"
        }

        AssistantResponse(
            text = responseText,
            isError = false,
        )
    }

    private fun formatAiCoreStatus(status: AICoreStatus): String = when (status) {
        is AICoreStatus.Ready -> "Ready (Tensor TPU)"
        is AICoreStatus.Downloadable -> "Available (Download required in system)"
        is AICoreStatus.Downloading -> "Downloading (${(status.progress * 100).toInt()}%)"
        is AICoreStatus.Warming -> "Warming up"
        is AICoreStatus.Unavailable -> "Unavailable (${status.reason})"
        is AICoreStatus.Error -> "Error: ${status.message}"
        AICoreStatus.Unknown -> "Probing..."
    }

    private fun formatDownloadState(state: DownloadState): String = when (state) {
        is DownloadState.Ready -> "Ready (${state.file.name})"
        is DownloadState.Downloading -> "Downloading (${(state.progress * 100).toInt()}%)"
        is DownloadState.Idle -> "Not downloaded (Tap to download Gemma 4 E2B)"
        is DownloadState.Error -> "Error: ${state.message}"
    }
}
