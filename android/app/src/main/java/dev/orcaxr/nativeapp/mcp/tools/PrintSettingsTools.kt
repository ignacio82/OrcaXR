package dev.orcaxr.nativeapp.mcp.tools

import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.core.ProjectSettingsOverrideSnapshot
import dev.orcaxr.nativeapp.mcp.McpContext
import dev.orcaxr.nativeapp.mcp.McpJson
import dev.orcaxr.nativeapp.mcp.McpToolRegistry
import dev.orcaxr.nativeapp.mcp.McpToolResult
import dev.orcaxr.nativeapp.prepare.MiniJson
import dev.orcaxr.nativeapp.prepare.ProcessSettings
import dev.orcaxr.nativeapp.prepare.WaveDisclosureTier
import dev.orcaxr.nativeapp.prepare.WaveOverhangs
import dev.orcaxr.nativeapp.prepare.WaveValueSource
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * MCP Tools for inspecting and modifying 3D print process settings (Brim, Supports,
 * Layer Height, Infill, Walls) and running deterministic plate printability audits.
 * Accessible by AI agents via MCP and the on-device voice assistant.
 */
object PrintSettingsTools {
    private val WAVE_ALIAS_KEYS = listOf(
        WaveOverhangs.MASTER_KEY,
        "wave_overhang_pattern",
        "wave_overhang_print_speed",
        "wave_overhang_flow_mm3_per_mm",
        "wave_overhang_floor_layers",
        "wave_overhang_floor_use_hilbert",
    )

    private fun utf16(units: List<Int>): String = String(CharArray(units.size) { units[it].toChar() })

    internal fun serializeSupportInterfaceReport(
        report: ProjectIntents.SupportInterfacePlanReport?,
    ): Map<String, Any?>? {
        if (report == null) return null
        return mapOf(
            "status" to report.status.name.replaceFirstChar { it.lowercase() },
            "customized" to report.customized,
            "hardware_class" to report.hardwareClass.name.replaceFirstChar { it.lowercase() },
            "eligible_uncovered_count" to report.eligibleUncoveredCount,
            "wipe_tower_clearance_mm" to (report.wipeTowerClearanceMm as? ProjectIntents.OptionalFinite.Value)?.value,
            "groups" to report.groups.map { g ->
                mapOf(
                    "polymer_family" to utf16(g.polymerFamily),
                    "active_slot" to (g.activeSlot as? ProjectIntents.OptionalCounter.Value)?.value,
                    "object_ids" to g.objectIds.map(::utf16),
                    "candidates" to g.candidates.map { c ->
                        mapOf(
                            "slot" to c.slot,
                            "source" to c.source.name.replaceFirstChar { it.lowercase() },
                            "adoptable" to c.adoptable,
                            "matched_preset_id" to (c.matchedPresetId as? ProjectIntents.OptionalText.Value)?.let { utf16(it.value) },
                            "material_family" to utf16(c.materialFamily),
                            "display_name" to utf16(c.displayName),
                            "removal_method" to c.removalMethod.name.replaceFirstChar { it.lowercase() },
                            "priority" to c.priority,
                            "blocked_reason_code" to (c.blockedReasonCode as? ProjectIntents.OptionalText.Value)?.let { utf16(it.value) },
                        )
                    },
                )
            },
            "skipped_objects" to report.skippedObjects.map { s ->
                mapOf(
                    "object_id" to utf16(s.objectId),
                    "reason_code" to utf16(s.reasonCode),
                    "polymers" to s.polymers.map(::utf16),
                )
            },
            "warnings" to report.warnings.map { w ->
                mapOf(
                    "code" to utf16(w.code),
                    "severity" to utf16(w.severity),
                    "target_slot" to (w.targetSlot as? ProjectIntents.OptionalCounter.Value)?.value,
                    "object_ids" to w.objectIds.map(::utf16),
                )
            },
            "conflicts" to report.conflicts.map { c ->
                mapOf(
                    "code" to utf16(c.code),
                    "severity" to utf16(c.severity),
                    "target_slot" to (c.targetSlot as? ProjectIntents.OptionalCounter.Value)?.value,
                    "object_ids" to c.objectIds.map(::utf16),
                )
            },
        )
    }

    internal fun buildGetPrintSettingsPayload(
        snapshot: ProjectSettingsOverrideSnapshot,
        activeToolheads: List<Int>? = null,
        hasScopedWaveOverrides: Boolean = false,
        supportInterfaceReport: ProjectIntents.SupportInterfacePlanReport? = null,
    ): Map<String, Any?> {
        val settings = ProcessSettings.resolve(snapshot)
        val wave = WaveOverhangs.resolve(
            snapshot = snapshot,
            activeToolheads = activeToolheads,
            hasScopedWaveOverrides = hasScopedWaveOverrides,
        )
        fun waveVal(key: String): Any? = wave.options.firstOrNull { it.option.key == key }?.value
        val activeWaveOverrides = linkedMapOf<String, Any?>()
        val essentialWave = linkedMapOf<String, Any?>()
        for (opt in wave.options) {
            if (opt.source == WaveValueSource.OVERRIDE) {
                activeWaveOverrides[opt.option.key] = opt.value
            }
            if (opt.option.disclosureTier == WaveDisclosureTier.ESSENTIAL) {
                essentialWave[opt.option.key] = opt.value
            }
        }
        return mapOf(
            "brim_type" to settings.brimType,
            "is_brim_disabled" to settings.isBrimDisabled,
            "brim_width_mm" to settings.brimWidthMm,
            "brim_object_gap_mm" to settings.brimObjectGapMm,
            "enable_support" to settings.enableSupport,
            "support_type" to settings.supportType,
            "support_style" to settings.supportStyle,
            "support_on_build_plate_only" to settings.supportOnBuildPlateOnly,
            "support_threshold_angle" to settings.supportThresholdAngle,
            "support_top_z_distance_mm" to settings.supportTopZDistanceMm,
            "layer_height_mm" to settings.layerHeightMm,
            "sparse_infill_density" to settings.sparseInfillDensity,
            "wall_loops" to settings.wallLoops,
            "wave_overhangs" to wave.enabled,
            "wave_overhang_pattern" to waveVal("wave_overhang_pattern"),
            "wave_overhang_print_speed" to waveVal("wave_overhang_print_speed"),
            "wave_overhang_flow_mm3_per_mm" to waveVal("wave_overhang_flow_mm3_per_mm"),
            "wave_overhang_floor_layers" to waveVal("wave_overhang_floor_layers"),
            "wave_overhang_floor_use_hilbert" to waveVal("wave_overhang_floor_use_hilbert"),
            "wave_overhang_notices" to wave.notices.map { it.id },
            "wave_overhangs_detail" to mapOf(
                "enabled" to wave.enabled,
                "active_overrides" to activeWaveOverrides,
                "essential" to essentialWave,
                "notices" to wave.notices.map { it.id },
                "inert_overrides" to wave.compatOverrideKeys,
                "advanced_override_count" to wave.advancedOverrideCount,
            ),
            "has_overrides" to settings.hasOverrides,
            "total_overrides_count" to settings.totalOverridesCount,
            "easy_release_support" to serializeSupportInterfaceReport(supportInterfaceReport),
        )
    }

    internal data class UpdatePlan(
        val ok: Boolean,
        val nextOverridesJson: String? = null,
        val appliedChanges: List<String> = emptyList(),
        val inertWarnings: List<String> = emptyList(),
        val errorMessage: String? = null,
    )

    internal fun planPrintSettingsUpdate(
        currentOverridesJson: String,
        args: Map<String, Any?>,
    ): UpdatePlan {
        var nextOverrides = currentOverridesJson
        val appliedChanges = mutableListOf<String>()

        if (args["reset_overrides"] == true) {
            val includeWave = args["reset_wave_overhangs"] != false
            nextOverrides = ProcessSettings.withoutOverrides(nextOverrides, includeWave = includeWave)
            appliedChanges.add(
                if (includeWave) "Reset all process and wave-overhang overrides to profile defaults"
                else "Reset process overrides to profile defaults (kept wave-overhang overrides)",
            )
        }

        (args["brim_type"] as? String)?.let { type ->
            nextOverrides = ProcessSettings.withValue(nextOverrides, ProcessSettings.KEY_BRIM_TYPE, type)
            appliedChanges.add("brim_type = $type")
        }

        (args["brim_width_mm"] as? Number)?.let { width ->
            nextOverrides = ProcessSettings.withValue(nextOverrides, ProcessSettings.KEY_BRIM_WIDTH, width)
            appliedChanges.add("brim_width = ${width}mm")
        }

        (args["enable_support"] as? Boolean)?.let { enable ->
            nextOverrides = ProcessSettings.withValue(nextOverrides, ProcessSettings.KEY_ENABLE_SUPPORT, if (enable) "1" else "0")
            appliedChanges.add("enable_support = $enable")
        }

        (args["support_type"] as? String)?.let { type ->
            nextOverrides = ProcessSettings.withValue(nextOverrides, ProcessSettings.KEY_SUPPORT_TYPE, type)
            appliedChanges.add("support_type = $type")
        }

        (args["support_style"] as? String)?.let { style ->
            nextOverrides = ProcessSettings.withValue(nextOverrides, ProcessSettings.KEY_SUPPORT_STYLE, style)
            appliedChanges.add("support_style = $style")
        }

        (args["support_on_build_plate_only"] as? Boolean)?.let { onPlate ->
            nextOverrides = ProcessSettings.withValue(nextOverrides, ProcessSettings.KEY_SUPPORT_ON_BUILD_PLATE_ONLY, if (onPlate) "1" else "0")
            appliedChanges.add("support_on_build_plate_only = $onPlate")
        }

        (args["support_threshold_angle"] as? Number)?.let { angle ->
            nextOverrides = ProcessSettings.withValue(nextOverrides, ProcessSettings.KEY_SUPPORT_THRESHOLD_ANGLE, angle)
            appliedChanges.add("support_threshold_angle = ${angle}°")
        }

        (args["sparse_infill_density"] as? String)?.let { infill ->
            val formatted = if (infill.endsWith("%")) infill else "$infill%"
            nextOverrides = ProcessSettings.withValue(nextOverrides, ProcessSettings.KEY_SPARSE_INFILL_DENSITY, formatted)
            appliedChanges.add("sparse_infill_density = $formatted")
        }

        (args["wall_loops"] as? Number)?.let { walls ->
            nextOverrides = ProcessSettings.withValue(nextOverrides, ProcessSettings.KEY_WALL_LOOPS, walls.toInt())
            appliedChanges.add("wall_loops = ${walls.toInt()}")
        }

        (args["layer_height_mm"] as? Number)?.let { layerHeight ->
            val clamped = layerHeight.toDouble().coerceIn(0.04, 1.2)
            nextOverrides = ProcessSettings.withValue(nextOverrides, ProcessSettings.KEY_LAYER_HEIGHT, clamped)
            appliedChanges.add("layer_height = $clamped mm")
        }

        // Atomic fail-closed wave-overhang batch validation (aliases + wave_overrides + reset_wave_overhangs)
        val rawWaveOverrides = args["wave_overrides"]
        val waveOverridesMap: Map<String, Any?> = when (rawWaveOverrides) {
            null -> emptyMap()
            is Map<*, *> -> {
                val out = linkedMapOf<String, Any?>()
                for ((k, v) in rawWaveOverrides) {
                    if (k !is String) {
                        return UpdatePlan(ok = false, errorMessage = "wave_overrides keys must be strings.")
                    }
                    out[k] = v
                }
                out
            }
            else -> return UpdatePlan(ok = false, errorMessage = "wave_overrides must be an object mapping wave option keys to values (or null to clear).")
        }

        val waveAliases = linkedMapOf<String, Any?>()
        for (aliasKey in WAVE_ALIAS_KEYS) {
            if (args.containsKey(aliasKey) && args[aliasKey] != null) {
                waveAliases[aliasKey] = args[aliasKey]
            }
        }
        val resetWave = args["reset_wave_overhangs"] == true
        var inertWarnings: List<String> = emptyList()

        if (waveAliases.isNotEmpty() || waveOverridesMap.isNotEmpty() || resetWave) {
            val batch = WaveOverhangs.withBatchOverrides(
                overrides = MiniJson.parseMap(nextOverrides),
                aliases = waveAliases,
                waveOverrides = waveOverridesMap,
                resetWaveOverhangs = resetWave,
            )
            if (!batch.ok) {
                val detail = batch.errors.map { err ->
                    buildMap<String, Any?> {
                        put("key", err.key)
                        put("code", err.code)
                        if (err.min != null) put("min", err.min)
                        if (err.max != null) put("max", err.max)
                        if (err.choices != null) put("choices", err.choices)
                    }
                }
                return UpdatePlan(
                    ok = false,
                    errorMessage = "Invalid wave-overhang settings (no changes applied): ${McpJson.stringify(mapOf("errors" to detail))}",
                )
            }
            nextOverrides = MiniJson.serializeMap(batch.overrides!!)
            inertWarnings = batch.inertWarnings
            if (resetWave) appliedChanges.add("Reset wave-overhang overrides to defaults")
            for ((k, v) in waveAliases) appliedChanges.add("$k = $v")
            for ((k, v) in waveOverridesMap) {
                if (v == null) appliedChanges.add("$k = <cleared>")
                else appliedChanges.add("$k = $v")
            }
        }

        if (appliedChanges.isEmpty()) {
            return UpdatePlan(ok = false, errorMessage = "No valid settings updates were provided.")
        }
        return UpdatePlan(
            ok = true,
            nextOverridesJson = nextOverrides,
            appliedChanges = appliedChanges,
            inertWarnings = inertWarnings,
        )
    }

    fun register(registry: McpToolRegistry, context: McpContext) {
        registry.registerTool(
            name = "get_print_settings",
            description = "Get the current 3D print process settings including brim (bed adhesion), supports, infill, wall loops, and wave overhangs.",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to emptyMap<String, Any>(),
                "additionalProperties" to false,
            ),
        ) {
            val project = context.project
                ?: return@registerTool McpToolResult.error("Project workspace is not available.")

            val workspace = project.workspace
            val snapshot = try {
                workspace.projectSettingsOverrideSnapshot().get()
            } catch (t: Throwable) {
                return@registerTool McpToolResult.error("Failed to read settings snapshot: ${t.message}")
            }

            val activeTools = runCatching { project.resolveActivePlateToolheads(snapshot) }.getOrNull()
            val preliminary = WaveOverhangs.resolve(snapshot, activeToolheads = activeTools, hasScopedWaveOverrides = false)
            val hasScoped = if (!preliminary.enabled) {
                runCatching { workspace.usesWaveOverhangs().get() }.getOrDefault(false)
            } else {
                false
            }
            val supportReport = project.evaluateSupportInterfaceNow()
            val settingsMap = buildGetPrintSettingsPayload(
                snapshot = snapshot,
                activeToolheads = activeTools,
                hasScopedWaveOverrides = hasScoped,
                supportInterfaceReport = supportReport,
            )

            McpToolResult.text(McpJson.stringify(settingsMap, indent = 2))
        }

        registry.registerTool(
            name = "update_print_settings",
            description = "Update 3D print process settings such as disabling or configuring brim, toggling supports (tree/normal), infill, walls, or any wave-overhang setting.",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "brim_type" to mapOf(
                        "type" to "string",
                        "description" to "Brim adhesion type: 'no_brim' (disabled), 'auto_brim', 'outer_only', 'inner_only', 'outer_and_inner', or 'brim_ears'.",
                        "enum" to listOf("no_brim", "auto_brim", "outer_only", "inner_only", "outer_and_inner", "brim_ears"),
                    ),
                    "brim_width_mm" to mapOf(
                        "type" to "number",
                        "description" to "Brim width in millimeters (e.g. 5.0).",
                    ),
                    "enable_support" to mapOf(
                        "type" to "boolean",
                        "description" to "Enable or disable support generation.",
                    ),
                    "support_type" to mapOf(
                        "type" to "string",
                        "description" to "Support structure type: 'normal(auto)', 'tree(auto)', 'normal(manual)', or 'tree(manual)'.",
                        "enum" to listOf("normal(auto)", "tree(auto)", "normal(manual)", "tree(manual)"),
                    ),
                    "support_style" to mapOf(
                        "type" to "string",
                        "description" to "Support pattern style: 'default', 'snug', 'tree_slim', 'tree_strong', 'tree_hybrid', or 'organic'.",
                        "enum" to listOf("default", "snug", "tree_slim", "tree_strong", "tree_hybrid", "organic"),
                    ),
                    "support_on_build_plate_only" to mapOf(
                        "type" to "boolean",
                        "description" to "Whether supports should only start from the build plate (not on model surfaces).",
                    ),
                    "support_threshold_angle" to mapOf(
                        "type" to "number",
                        "description" to "Overhang angle threshold in degrees for generating support (e.g. 30.0).",
                    ),
                    "layer_height_mm" to mapOf(
                        "type" to "number",
                        "description" to "Primary slicing layer height in mm (0.04 to 1.20).",
                    ),
                    "sparse_infill_density" to mapOf(
                        "type" to "string",
                        "description" to "Sparse infill density percentage (e.g. '15%').",
                    ),
                    "wall_loops" to mapOf(
                        "type" to "integer",
                        "description" to "Number of wall perimeters/loops (e.g. 2).",
                    ),
                    "wave_overhangs" to mapOf(
                        "type" to "boolean",
                        "description" to "Enable or disable experimental wave overhangs for support-free steep/horizontal overhangs.",
                    ),
                    "wave_overhang_pattern" to mapOf(
                        "type" to "string",
                        "description" to "Wave overhang ring pattern: 'smart', 'monotonic', or 'zigzag'.",
                        "enum" to listOf("smart", "monotonic", "zigzag"),
                    ),
                    "wave_overhang_print_speed" to mapOf(
                        "type" to "number",
                        "description" to "Wave overhang print speed in mm/s (1.5-2.5 recommended, min 0.1).",
                    ),
                    "wave_overhang_flow_mm3_per_mm" to mapOf(
                        "type" to "number",
                        "description" to "Wave overhang flow in mm3/mm (0.15 default for 0.4mm nozzle, range 0.02-1.5).",
                    ),
                    "wave_overhang_floor_layers" to mapOf(
                        "type" to "integer",
                        "description" to "Number of solid floor layers above wave overhangs (0-20).",
                    ),
                    "wave_overhang_floor_use_hilbert" to mapOf(
                        "type" to "boolean",
                        "description" to "Use Hilbert curve infill for floor layers above wave overhangs to reduce warping.",
                    ),
                    "wave_overrides" to mapOf(
                        "type" to "object",
                        "description" to "Map of any of the 38 wave-overhang keys to values (or null to clear an individual key). Validated atomically fail-closed against contracts/wave-overhangs.json.",
                        "additionalProperties" to true,
                    ),
                    "reset_wave_overhangs" to mapOf(
                        "type" to "boolean",
                        "description" to "If true, clears all wave-overhang overrides back to defaults. Set false alongside reset_overrides=true to keep wave overrides.",
                    ),
                    "reset_overrides" to mapOf(
                        "type" to "boolean",
                        "description" to "If true, resets all process (and wave-overhang unless reset_wave_overhangs=false) overrides back to profile defaults.",
                    ),
                    "easy_release_support" to mapOf(
                        "type" to "string",
                        "description" to "Quick Supports mode: 'off', 'standard', or 'interface' (easy-release dedicated or complementary support interface).",
                        "enum" to listOf("off", "standard", "interface"),
                    ),
                    "support_interface_slot" to mapOf(
                        "type" to "integer",
                        "description" to "Optional 1-based head/slot index to use as the easy-release support interface material.",
                    ),
                    "confirm_printer_spool_adoption" to mapOf(
                        "type" to "boolean",
                        "description" to "Explicit user confirmation allowing adoption of an unsynced printer spool into the project.",
                    ),
                ),
                "additionalProperties" to false,
            ),
        ) { args ->
            val project = context.project
                ?: return@registerTool McpToolResult.error("Project workspace is not available.")

            val easyReleaseMode = (args["easy_release_support"] as? String)?.trim()?.lowercase()
            val supportInterfaceSlot = (args["support_interface_slot"] as? Number)?.toInt()
            val confirmAdoption = args["confirm_printer_spool_adoption"] == true
            if (easyReleaseMode != null && easyReleaseMode !in setOf("off", "standard", "interface")) {
                return@registerTool McpToolResult.error("easy_release_support must be 'off', 'standard', or 'interface'.")
            }

            val otherArgs = args.filterKeys {
                it != "easy_release_support" && it != "support_interface_slot" && it != "confirm_printer_spool_adoption"
            }

            val workspace = project.workspace
            val appliedNotes = mutableListOf<String>()
            var inertWarnings: List<String> = emptyList()

            if (otherArgs.isNotEmpty() || easyReleaseMode == null) {
                val snapshot = try {
                    workspace.projectSettingsOverrideSnapshot().get()
                } catch (t: Throwable) {
                    return@registerTool McpToolResult.error("Failed to read settings snapshot: ${t.message}")
                }

                val plan = planPrintSettingsUpdate(snapshot.overridesJson, otherArgs)
                if (!plan.ok || plan.nextOverridesJson == null) {
                    return@registerTool McpToolResult.error(plan.errorMessage ?: "Invalid print settings update.")
                }

                try {
                    workspace.applyProjectSettingsOverrides(
                        inheritedConfigJson = snapshot.inheritedConfigJson,
                        overridesJson = plan.nextOverridesJson,
                        sourceRevision = snapshot.sourceRevision,
                        sourceHash = snapshot.sourceHash,
                    ).get()
                    project.refreshPrintSettings()
                    project.refreshWaveSettings()
                } catch (t: Throwable) {
                    return@registerTool McpToolResult.error("Failed to commit settings update: ${t.message}")
                }
                appliedNotes.addAll(plan.appliedChanges)
                inertWarnings = plan.inertWarnings
            }

            if (easyReleaseMode != null) {
                val actionId = if (easyReleaseMode == "interface") "support_interface_apply" else "support_interface_clear"
                val actionState = project.view.actions[actionId]
                if (actionState != null && !actionState.enabled) {
                    return@registerTool McpToolResult.error(
                        actionState.reason ?: "Action $actionId is unavailable in the current project state.",
                    )
                }
                val outcome = try {
                    withContext(Dispatchers.IO) {
                        project.applySupportInterfaceForTool(
                            mode = easyReleaseMode,
                            candidateSlot = supportInterfaceSlot,
                            allowUnsyncedAdoption = confirmAdoption,
                        )
                    }
                } catch (t: Throwable) {
                    return@registerTool McpToolResult.error("Failed to update easy-release support interface: ${t.message}")
                }
                if (outcome.confirmationRequired) {
                    return@registerTool McpToolResult.error(
                        McpJson.stringify(
                            mapOf(
                                "code" to "confirmation_required",
                                "confirm_slot" to (outcome.confirmSlot ?: 1),
                                "confirm_preset_name" to (outcome.confirmPresetName ?: ""),
                                "message" to outcome.message,
                                "easy_release_support" to serializeSupportInterfaceReport(outcome.report),
                            ),
                        ),
                    )
                }
                if (!outcome.applied) {
                    return@registerTool McpToolResult.error(outcome.message)
                }
                appliedNotes.add(outcome.message)
            }

            val response = buildString {
                append("Successfully updated print process settings:\n")
                append(appliedNotes.joinToString("\n• ", prefix = "• "))
                if (inertWarnings.isNotEmpty()) {
                    append("\n\nInert compatibility warnings (ignored by engine): ")
                    append(inertWarnings.joinToString(", "))
                }
            }
            McpToolResult.text(response)
        }

        registry.registerTool(
            name = "set_short_prime_tower",
            description = "Enable or disable clearance-checked Short Prime Tower (No Sparse Layers) on the active plate. Returns structured clearance diagnostics when blocked.",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "enabled" to mapOf(
                        "type" to "boolean",
                        "description" to "True to enable clearance-checked Short Prime Tower (auto-moving tower if needed), false to restore full-height prime tower.",
                    ),
                ),
                "required" to listOf("enabled"),
                "additionalProperties" to false,
            ),
        ) { args ->
            val project = context.project
                ?: return@registerTool McpToolResult.error("Project workspace is not available.")
            val enabled = args["enabled"] as? Boolean
                ?: return@registerTool McpToolResult.error("Parameter 'enabled' must be a boolean.")
            val outcome = withContext(Dispatchers.IO) {
                project.applyShortPrimeTowerForTool(enabled)
            }
            val eval = outcome.evaluation
            val payload = mapOf(
                "ok" to outcome.ok,
                "status" to (eval?.status?.name ?: "unavailable"),
                "reasonCode" to (outcome.reasonCode ?: (eval?.reasonCode as? ProjectIntents.OptionalText.Value)?.let { utf16(it.value) }),
                "plateId" to eval?.plateId?.let(::utf16),
                "blockingObjectIds" to (eval?.blockingObjectIds?.map(::utf16) ?: emptyList<String>()),
                "clearanceDeficitMm" to (eval?.clearanceDeficitMm as? ProjectIntents.OptionalFinite.Value)?.value,
                "suggestedPositionMm" to (eval?.suggestedPositionMm as? ProjectIntents.OptionalPlanarPosition.Value)?.value,
                "message" to outcome.message,
            )
            if (outcome.ok) {
                McpToolResult.text(McpJson.stringify(payload, indent = 2))
            } else {
                McpToolResult.error(McpJson.stringify(payload, indent = 2))
            }
        }

        registry.registerTool(
            name = "audit_printability",
            description = "Run deterministic geometry printability analysis on the active or requested build plate (overhangs, bridge spans, bed contact, slenderness, floating parts, and actionable remediations).",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "plate_id" to mapOf(
                        "type" to "string",
                        "description" to "Optional plate ID to audit; defaults to the active build plate.",
                    ),
                ),
                "additionalProperties" to false,
            ),
        ) { args ->
            val project = context.project
                ?: return@registerTool McpToolResult.error("Project workspace is not available.")
            val workspace = project.workspace

            val plateId = (args["plate_id"] as? String)?.takeIf { it.isNotBlank() }
            val report = try {
                withContext(Dispatchers.IO) { workspace.auditPrintability(plateId).get() }
            } catch (t: Throwable) {
                return@registerTool McpToolResult.error("Failed to audit printability: ${t.message}")
            }

            when (report) {
                is ProjectIntents.PrintabilityReport.Refused ->
                    McpToolResult.error(utf16(report.value.message))
                is ProjectIntents.PrintabilityReport.Summary -> {
                    val s = report.value
                    val payload = mapOf(
                        "plate_id" to utf16(s.plateId),
                        "plate_name" to utf16(s.plateName),
                        "object_count" to s.objectCount,
                        "facet_count" to s.facetCount,
                        "bed_contact_area_mm2" to s.bedContactAreaMm2,
                        "overhang_over_bed_area_mm2" to s.overhangOverBedAreaMm2,
                        "overhang_over_model_area_mm2" to s.overhangOverModelAreaMm2,
                        "overhang_percent" to s.overhangPercent,
                        "severe_overhang_percent" to s.severeOverhangPercent,
                        "max_bridge_span_mm" to s.maxBridgeSpanMm,
                        "min_feature_thickness_mm" to s.minFeatureThicknessMm,
                        "thin_feature_count" to s.thinFeatureCount,
                        "slenderness_ratio" to s.slendernessRatio,
                        "tallest_object_mm" to s.tallestObjectMm,
                        "floating_part_count" to s.floatingPartCount,
                        "support_enabled" to s.supportEnabled,
                        "brim_enabled" to s.brimEnabled,
                        "support_threshold_deg" to s.supportThresholdDeg,
                        "layer_height_mm" to s.layerHeightMm,
                        "initial_layer_height_mm" to s.initialLayerHeightMm,
                        "ready_to_slice" to s.readyToSlice,
                        "headline" to utf16(s.headline),
                        "easy_release_support" to serializeSupportInterfaceReport(project.evaluateSupportInterfaceNow(plateId)),
                        "remediations" to s.remediations.map { r ->
                            mapOf(
                                "kind" to r.kind.name,
                                "setting_key" to utf16(r.settingKey),
                                "recommended_value" to utf16(r.recommendedValue),
                                "title" to utf16(r.title),
                                "reason" to utf16(r.reason),
                                "target_object_id" to (r.targetObjectId as? ProjectIntents.OptionalId.Value)?.let { utf16(it.value) },
                                "extruder_slot" to (r.extruderSlot as? ProjectIntents.OptionalCounter.Value)?.value,
                                "requires_wipe_tower" to r.requiresWipeTower,
                                "overrides" to r.overrides.map { ov ->
                                    mapOf(
                                        "setting_key" to utf16(ov.settingKey),
                                        "value" to utf16(ov.value),
                                    )
                                },
                            )
                        },
                    )
                    McpToolResult.text(McpJson.stringify(payload, indent = 2))
                }
            }
        }

        registry.registerTool(
            name = "suggest_best_orientation",
            description = "Evaluate ranked candidate orientations for an object instance on the build plate (support reduction %, bed contact gain, height delta, and layer-range warnings).",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "instance_id" to mapOf(
                        "type" to "string",
                        "description" to "Instance ID to evaluate; defaults to the first selected or first instance on the active plate.",
                    ),
                    "plate_id" to mapOf(
                        "type" to "string",
                        "description" to "Optional plate ID; defaults to the active build plate.",
                    ),
                ),
                "additionalProperties" to false,
            ),
        ) { args ->
            val project = context.project
                ?: return@registerTool McpToolResult.error("Project workspace is not available.")
            val workspace = project.workspace
            val plateId = (args["plate_id"] as? String)?.takeIf { it.isNotBlank() }
            val firstRowInstance = project.view.rows
                .asSequence()
                .mapNotNull { (it.entity as? ProjectIntents.OptionalObjectTreeEntity.Value)?.value as? ProjectIntents.ObjectTreeEntity.Instance }
                .firstOrNull()
                ?.let { utf16(it.value) }
            val instanceId = (args["instance_id"] as? String)?.takeIf { it.isNotBlank() }
                ?: project.view.selection.instances.firstOrNull()
                ?: firstRowInstance
                ?: return@registerTool McpToolResult.error("No object instance available on the active plate.")

            val reply = try {
                withContext(Dispatchers.IO) { workspace.suggestBestOrientations(instanceId, plateId).get() }
            } catch (t: Throwable) {
                return@registerTool McpToolResult.error("Failed to evaluate orientations: ${t.message}")
            }
            when (reply) {
                is ProjectIntents.BestOrientationReply.Refused ->
                    McpToolResult.error(utf16(reply.value.message))
                is ProjectIntents.BestOrientationReply.Ready -> {
                    val s = reply.value
                    val payload = mapOf(
                        "plate_id" to utf16(s.plateId),
                        "instance_id" to utf16(s.instanceId),
                        "object_id" to utf16(s.objectId),
                        "baseline_overhang_area_mm2" to s.baselineOverhangAreaMm2,
                        "baseline_bed_contact_area_mm2" to s.baselineBedContactAreaMm2,
                        "baseline_height_mm" to s.baselineHeightMm,
                        "has_layer_range_warning" to s.hasLayerRangeWarning,
                        "warning_message" to (s.warningMessage as? ProjectIntents.OptionalText.Value)?.let { utf16(it.value) },
                        "candidates" to s.candidates.map { c ->
                            mapOf(
                                "rank" to c.rank,
                                "label" to utf16(c.label),
                                "rotation" to c.rotation,
                                "translation_mm" to c.translationMm,
                                "overhang_area_mm2" to c.overhangAreaMm2,
                                "severe_overhang_percent" to c.severeOverhangPercent,
                                "bed_contact_area_mm2" to c.bedContactAreaMm2,
                                "height_mm" to c.heightMm,
                                "support_reduction_percent" to c.supportReductionPercent,
                                "bed_contact_gain_mm2" to c.bedContactGainMm2,
                                "height_delta_mm" to c.heightDeltaMm,
                                "score" to c.score,
                                "already_optimal" to c.alreadyOptimal,
                            )
                        },
                    )
                    McpToolResult.text(McpJson.stringify(payload, indent = 2))
                }
            }
        }
    }
}
