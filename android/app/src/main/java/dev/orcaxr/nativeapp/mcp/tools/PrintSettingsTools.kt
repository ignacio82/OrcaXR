package dev.orcaxr.nativeapp.mcp.tools

import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.nativeapp.mcp.McpContext
import dev.orcaxr.nativeapp.mcp.McpJson
import dev.orcaxr.nativeapp.mcp.McpToolRegistry
import dev.orcaxr.nativeapp.mcp.McpToolResult
import dev.orcaxr.nativeapp.prepare.ProcessSettings
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * MCP Tools for inspecting and modifying 3D print process settings (Brim, Supports,
 * Layer Height, Infill, Walls) and running deterministic plate printability audits.
 * Accessible by AI agents via MCP and the on-device voice assistant.
 */
object PrintSettingsTools {
    private fun utf16(units: List<Int>): String = String(CharArray(units.size) { units[it].toChar() })
    fun register(registry: McpToolRegistry, context: McpContext) {
        registry.registerTool(
            name = "get_print_settings",
            description = "Get the current 3D print process settings including brim (bed adhesion), supports, infill, and wall loops.",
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

            val settings = ProcessSettings.resolve(snapshot)
            val settingsMap = mapOf(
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
                "has_overrides" to settings.hasOverrides,
                "total_overrides_count" to settings.totalOverridesCount,
            )

            McpToolResult.text(McpJson.stringify(settingsMap, indent = 2))
        }

        registry.registerTool(
            name = "update_print_settings",
            description = "Update 3D print process settings such as disabling or configuring brim, toggling supports (tree/normal), infill, or walls.",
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
                    "reset_overrides" to mapOf(
                        "type" to "boolean",
                        "description" to "If true, resets all process overrides back to the active preset defaults.",
                    ),
                ),
                "additionalProperties" to false,
            ),
        ) { args ->
            val project = context.project
                ?: return@registerTool McpToolResult.error("Project workspace is not available.")

            val workspace = project.workspace
            val snapshot = try {
                workspace.projectSettingsOverrideSnapshot().get()
            } catch (t: Throwable) {
                return@registerTool McpToolResult.error("Failed to read settings snapshot: ${t.message}")
            }

            var nextOverrides = snapshot.overridesJson
            val appliedChanges = mutableListOf<String>()

            if (args["reset_overrides"] == true) {
                nextOverrides = ProcessSettings.withoutOverrides(nextOverrides)
                appliedChanges.add("Reset all process overrides to profile defaults")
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

            if (appliedChanges.isEmpty()) {
                return@registerTool McpToolResult.error("No valid settings updates were provided.")
            }

            try {
                workspace.applyProjectSettingsOverrides(
                    inheritedConfigJson = snapshot.inheritedConfigJson,
                    overridesJson = nextOverrides,
                    sourceRevision = snapshot.sourceRevision,
                    sourceHash = snapshot.sourceHash,
                ).get()
                project.refreshPrintSettings()
            } catch (t: Throwable) {
                return@registerTool McpToolResult.error("Failed to commit settings update: ${t.message}")
            }

            McpToolResult.text("Successfully updated print process settings:\n" + appliedChanges.joinToString("\n• ", prefix = "• "))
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
