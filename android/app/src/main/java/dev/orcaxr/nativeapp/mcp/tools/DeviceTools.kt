package dev.orcaxr.nativeapp.mcp.tools

import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.nativeapp.mcp.McpContext
import dev.orcaxr.nativeapp.mcp.McpJson
import dev.orcaxr.nativeapp.mcp.McpToolRegistry
import dev.orcaxr.nativeapp.mcp.McpToolResult

object DeviceTools {
    private fun demoBlocked(device: dev.orcaxr.nativeapp.device.DeviceModel): McpToolResult? =
        if (device.state.demoMode) {
            McpToolResult.error("demo_mode: Printer MCP tools are disabled while isolated Demo U1 mode is active.")
        } else {
            null
        }

    fun register(registry: McpToolRegistry, context: McpContext) {
        registry.registerTool(
            name = "get_printer_status",
            description = "Get connection and telemetry status of the active Klipper/Moonraker 3D printer, including active print progress, remaining time, finish estimate, temperatures, and printer state.",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to emptyMap<String, Any>(),
                "additionalProperties" to false,
            ),
        ) {
            val device = context.device
                ?: return@registerTool McpToolResult.error("Device / printer manager is not available.")
            demoBlocked(device)?.let { return@registerTool it }

            val state = device.state
            val summary = state.summary

            val headline = summary?.headline?.let { String(CharArray(it.size) { i -> it[i].toChar() }) }.orEmpty()
            val detail = summary?.detail?.let { String(CharArray(it.size) { i -> it[i].toChar() }) }.orEmpty()
            val progressPercent = (summary?.progress as? ProjectIntents.OptionalFinite.Value)?.let { it.value * 100.0 }
            val facts = summary?.facts?.associate { fact ->
                val label = String(CharArray(fact.label.size) { i -> fact.label[i].toChar() })
                val value = String(CharArray(fact.value.size) { i -> fact.value[i].toChar() })
                label to value
            }.orEmpty()

            val snap = state.snapshot
            val caps = state.capabilities
            val headsList = state.heads.map { h ->
                mapOf(
                    "index" to h.headIndex,
                    "actual_c" to (h.actualC as? ProjectIntents.OptionalFinite.Value)?.value,
                    "target_c" to (h.targetC as? ProjectIntents.OptionalFinite.Value)?.value,
                    "docking" to h.docking.name.lowercase(),
                    "loaded" to (h.hasFilament as? ProjectIntents.OptionalFlag.Value)?.value,
                    "material" to (h.filamentType as? ProjectIntents.OptionalText.Value)?.let { u -> String(CharArray(u.value.size) { i -> u.value[i].toChar() }) },
                    "color_hex" to (h.colorRgba as? ProjectIntents.OptionalText.Value)?.let { u -> String(CharArray(u.value.size) { i -> u.value[i].toChar() }) },
                    "switch_count" to (h.switchCount as? ProjectIntents.OptionalCounter.Value)?.value,
                )
            }
            val capabilitiesMap = caps?.let { c ->
                mapOf(
                    "head_count" to c.headCount,
                    "has_multi_head" to c.hasMultiHead,
                    "has_u1_control_rpc" to c.hasU1ControlRpc,
                    "has_u1_start_parameters" to c.hasU1StartParameters,
                    "has_pause_at_layer" to c.hasPauseAtLayer,
                    "cavity_led_object" to (c.cavityLedObject as? ProjectIntents.OptionalText.Value)?.let { u -> String(CharArray(u.value.size) { i -> u.value[i].toChar() }) },
                    "has_motion_report" to c.hasMotionReport,
                    "has_u1_camera_monitor" to c.hasU1CameraMonitor,
                    "u1_firmware_too_old" to c.u1FirmwareTooOld,
                )
            }
            val statusMap = mapOf(
                "connected" to state.connected,
                "connecting" to state.connecting,
                "connection_message" to state.connection,
                "active_printer_id" to state.activeId,
                "printers_count" to state.printers.size,
                "headline" to headline,
                "detail" to detail,
                "progress_percent" to progressPercent,
                "facts" to facts,
                "present" to (summary?.present ?: false),
                "stale" to (summary?.stale ?: false),
                "tone" to (summary?.tone?.name ?: "disconnected"),
                "state" to (snap?.state?.name?.lowercase() ?: "disconnected"),
                "klippy_state" to (snap?.klippyState as? ProjectIntents.OptionalText.Value)?.let { u -> String(CharArray(u.value.size) { i -> u.value[i].toChar() }) },
                "filename" to (snap?.filename as? ProjectIntents.OptionalText.Value)?.let { u -> String(CharArray(u.value.size) { i -> u.value[i].toChar() }) },
                "current_layer" to (snap?.currentLayer as? ProjectIntents.OptionalFinite.Value)?.value,
                "total_layers" to (snap?.totalLayers as? ProjectIntents.OptionalFinite.Value)?.value,
                "active_physical_head" to state.activePhysicalHead,
                "heads" to headsList,
                "speed_factor" to state.speedFactor,
                "fan_speed" to state.fanSpeed,
                "cavity_led_on" to state.cavityLedOn,
                "pause_after_layer" to state.pauseAfterLayer,
                "capabilities" to capabilitiesMap,
                "ws_auth_mode" to device.wsAuthMode(),
                "active_camera_mechanism" to device.activeCameraMechanism(),
                "eta_s" to (snap?.estimatedRemainingS as? ProjectIntents.OptionalFinite.Value)?.value,
                "upcoming_tool_changes" to emptyList<Map<String, Any?>>(),
                "gcode_cache_bytes" to device.gcodeFileCache().stats().bytes,
                "gcode_cache_entries" to device.gcodeFileCache().stats().entries,
                "monitor_state" to dev.orcaxr.nativeapp.send.PrinterMonitorCoordinator.fgsMode,
            )

            McpToolResult.text(McpJson.stringify(statusMap, indent = 2))
        }

        registry.registerTool(
            name = "list_printers",
            description = "List all configured Klipper/Moonraker printers and their connection addresses, as well as the active printer selection.",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to emptyMap<String, Any>(),
                "additionalProperties" to false,
            ),
        ) {
            val device = context.device
                ?: return@registerTool McpToolResult.error("Device manager is not available.")
            demoBlocked(device)?.let { return@registerTool it }

            val printersList = device.state.printers.map { p ->
                mapOf(
                    "id" to p.id,
                    "name" to p.name,
                    "address" to p.address,
                    "is_active" to (p.id == device.state.activeId),
                )
            }

            val result = mapOf(
                "active_id" to device.state.activeId,
                "connected" to device.state.connected,
                "connecting" to device.state.connecting,
                "printers" to printersList,
            )

            McpToolResult.text(McpJson.stringify(result, indent = 2))
        }

        registry.registerTool(
            name = "connect_printer",
            description = "Connect to a Klipper/Moonraker printer. Optionally specify 'printer_name' or 'printer_id' to activate before connecting.",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "printer_name" to mapOf(
                        "type" to "string",
                        "description" to "Name of the printer to select and connect to (e.g. 'lava').",
                    ),
                    "printer_id" to mapOf(
                        "type" to "string",
                        "description" to "UUID ID of the printer to select and connect to.",
                    ),
                ),
                "additionalProperties" to false,
            ),
        ) { args ->
            val device = context.device
                ?: return@registerTool McpToolResult.error("Device manager is not available.")
            demoBlocked(device)?.let { return@registerTool it }

            val targetName = args["printer_name"] as? String
            val targetId = args["printer_id"] as? String

            if (targetId != null) {
                device.activate(targetId)
            } else if (targetName != null) {
                val match = device.state.printers.firstOrNull { it.name.equals(targetName, ignoreCase = true) }
                    ?: return@registerTool McpToolResult.error("No configured printer found with name '$targetName'. Available: ${device.state.printers.map { it.name }}")
                device.activate(match.id)
            }

            device.connect()
            McpToolResult.text("Initiated connection to printer. Use 'get_printer_status' to monitor connection state.")
        }

        registry.registerTool(
            name = "disconnect_printer",
            description = "Disconnect from the currently active Klipper/Moonraker printer.",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to emptyMap<String, Any>(),
                "additionalProperties" to false,
            ),
        ) {
            val device = context.device
                ?: return@registerTool McpToolResult.error("Device manager is not available.")
            demoBlocked(device)?.let { return@registerTool it }

            device.disconnect()
            McpToolResult.text("Disconnected from printer.")
        }

        registry.registerTool(
            name = "send_to_printer",
            description = "Upload the current sliced plate G-code to the connected Moonraker printer. Prompts the confirmation flow.",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to emptyMap<String, Any>(),
                "additionalProperties" to false,
            ),
        ) {
            val device = context.device
                ?: return@registerTool McpToolResult.error("Device manager is not available.")
            demoBlocked(device)?.let { return@registerTool it }
            val prepare = context.prepare
                ?: return@registerTool McpToolResult.error("Prepare model is not available.")

            if (!device.state.connected) {
                return@registerTool McpToolResult.error("No printer is currently connected.")
            }

            val sendable = prepare.sendable()
            if (sendable == null) {
                return@registerTool McpToolResult.error("No valid slice available to send. Please slice the active plate first.")
            }

            context.runOnMain {
                device.send(sendable)
            }
            McpToolResult.text("Initiated send of sliced plate '${sendable.filename}' to printer. Use 'get_send_dialog' to inspect confirmation options or 'get_send_status' to monitor progress.")
        }

        registry.registerTool(
            name = "get_send_dialog",
            description = "Get detailed information about the currently open 'Send to printer' confirmation dialog, including printer state, file details, blockers, warnings, and configurable start options (e.g. bed leveling calibration, timelapse) without taking a screenshot.",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to emptyMap<String, Any>(),
                "additionalProperties" to false,
            ),
        ) {
            val device = context.device
                ?: return@registerTool McpToolResult.error("Device manager is not available.")
            demoBlocked(device)?.let { return@registerTool it }

            val pending = device.sendConfirmation
            if (pending == null) {
                val status = mapOf(
                    "is_showing" to false,
                    "send_busy" to device.sendState.busy,
                    "send_status" to device.sendState.status,
                )
                return@registerTool McpToolResult.text(McpJson.stringify(status, indent = 2))
            }

            val view = pending.view
            val optionsList = view.options.map { opt ->
                mapOf(
                    "id" to when (opt.id) {
                        ProjectIntents.PrintStartOptionId.BedLeveling -> "bed_leveling"
                        ProjectIntents.PrintStartOptionId.Timelapse -> "timelapse"
                    },
                    "label" to opt.label,
                    "detail" to opt.text,
                    "available" to opt.available,
                    "default_checked" to opt.checked,
                )
            }

            val factsMap = view.facts(overwrite = false).associate { it.first to it.second }

            val result = mapOf(
                "is_showing" to true,
                "title" to view.title,
                "facts" to factsMap,
                "blockers" to view.blockers,
                "warnings" to view.warnings,
                "gcode_already_levels_bed" to view.gcodeAlreadyLevelsBed,
                "start_enabled" to view.startEnabled,
                "start_refusal" to view.startRefusal,
                "start_options" to optionsList,
                "overwrite_allowed" to view.overwriteAllowed,
                "overwrite_label" to view.overwriteLabel,
                "start_label" to view.startLabel,
                "upload_label" to view.uploadLabel,
                "send_busy" to device.sendState.busy,
                "send_status" to device.sendState.status,
            )

            McpToolResult.text(McpJson.stringify(result, indent = 2))
        }

        registry.registerTool(
            name = "answer_send_dialog",
            description = "Confirm or cancel the 'Send to printer' confirmation dialog. Allows choosing between Upload & Print, Upload only, or Cancel, and toggling start options such as bed leveling calibration.",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "choice" to mapOf(
                        "type" to "string",
                        "enum" to listOf("upload_and_print", "upload", "cancel"),
                        "description" to "The decision choice to make.",
                    ),
                    "enable_bed_leveling" to mapOf(
                        "type" to "boolean",
                        "description" to "Whether to enable bed leveling calibration before printing (default false, as printer PRINT_START handles homing and leveling).",
                    ),
                    "enable_timelapse" to mapOf(
                        "type" to "boolean",
                        "description" to "Whether to enable timelapse recording (default false).",
                    ),
                    "overwrite" to mapOf(
                        "type" to "boolean",
                        "description" to "Whether to overwrite existing file if the name collides (default false).",
                    ),
                ),
                "required" to listOf("choice"),
                "additionalProperties" to false,
            ),
        ) { args ->
            val device = context.device
                ?: return@registerTool McpToolResult.error("Device manager is not available.")
            demoBlocked(device)?.let { return@registerTool it }

            val pending = device.sendConfirmation
                ?: return@registerTool McpToolResult.error("No send confirmation dialog is currently waiting for input.")

            val choiceStr = args["choice"] as? String ?: "cancel"
            val choice = when (choiceStr) {
                "upload_and_print" -> ProjectIntents.PrintWorkflowDecisionChoice.UploadAndPrint
                "upload" -> ProjectIntents.PrintWorkflowDecisionChoice.Upload
                else -> ProjectIntents.PrintWorkflowDecisionChoice.Cancel
            }

            val view = pending.view
            val chosenSet = mutableSetOf<ProjectIntents.PrintStartOptionId>()
            val enableBedLeveling = args["enable_bed_leveling"] as? Boolean
                ?: view.options.firstOrNull { it.id == ProjectIntents.PrintStartOptionId.BedLeveling }?.checked ?: false
            val enableTimelapse = args["enable_timelapse"] as? Boolean
                ?: view.options.firstOrNull { it.id == ProjectIntents.PrintStartOptionId.Timelapse }?.checked ?: false

            if (enableBedLeveling) chosenSet.add(ProjectIntents.PrintStartOptionId.BedLeveling)
            if (enableTimelapse) chosenSet.add(ProjectIntents.PrintStartOptionId.Timelapse)

            val overwrite = (args["overwrite"] as? Boolean) ?: false
            val decision = view.decide(choice, overwrite = overwrite, chosen = chosenSet)

            context.runOnMain {
                device.answerSend(decision)
            }

            McpToolResult.text("Successfully answered send dialog with choice '$choiceStr' (bed_leveling=$enableBedLeveling, timelapse=$enableTimelapse, overwrite=$overwrite).")
        }

        registry.registerTool(
            name = "get_send_status",
            description = "Get current status of sending a sliced model to the printer (idle, busy, uploading progress, preparing, completed, or failed message).",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to emptyMap<String, Any>(),
                "additionalProperties" to false,
            ),
        ) {
            val device = context.device
                ?: return@registerTool McpToolResult.error("Device manager is not available.")
            demoBlocked(device)?.let { return@registerTool it }

            val send = device.sendState
            val status = mapOf(
                "busy" to send.busy,
                "status" to send.status,
                "phase" to send.phase?.name?.lowercase(),
                "progress_percent" to send.progress?.let { (it * 100f).toInt().coerceIn(0, 100) },
                "uploaded_bytes" to send.uploadedBytes,
                "total_bytes" to send.totalBytes,
                "speed_bytes_per_sec" to send.speedBytesPerSec,
                "eta_seconds" to send.etaSeconds,
                "error" to send.error,
                "stored_path" to send.storedPath,
                "is_confirmation_showing" to (device.sendConfirmation != null),
                "connected" to device.state.connected,
                "connecting" to device.state.connecting,
            )

            McpToolResult.text(McpJson.stringify(status, indent = 2))
        }

        registry.registerTool(
            name = "control_printer",
            description = "Send operational command to the connected printer (pause, resume, cancel, emergency_stop).",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "command" to mapOf(
                        "type" to "string",
                        "enum" to listOf("pause", "resume", "cancel", "emergency_stop"),
                        "description" to "The command to dispatch to the printer.",
                    ),
                ),
                "required" to listOf("command"),
                "additionalProperties" to false,
            ),
        ) { args ->
            val command = args["command"] as? String
                ?: return@registerTool McpToolResult.error("Missing required parameter: command")

            val device = context.device
                ?: return@registerTool McpToolResult.error("Device manager is not available.")
            demoBlocked(device)?.let { return@registerTool it }

            if (!device.state.connected) {
                return@registerTool McpToolResult.error("No printer is currently connected.")
            }

            val cmd = when (command) {
                "pause" -> ProjectIntents.PrintJobCommand.Pause
                "resume" -> ProjectIntents.PrintJobCommand.Resume
                "cancel" -> ProjectIntents.PrintJobCommand.Cancel
                "emergency_stop" -> ProjectIntents.PrintJobCommand.EmergencyStop
                else -> return@registerTool McpToolResult.error("Unsupported command: $command")
            }

            context.runOnMain {
                device.command(cmd)
            }

            McpToolResult.text("Dispatched command '$command' to printer.")
        }

        registry.registerTool(
            name = "get_device_diagnostics",
            description = "Get comprehensive low-level printer diagnostics, including Moonraker WebSocket status, connection configuration, send state, pending dialog facts/blockers, and recent device logs without screenshots.",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to emptyMap<String, Any>(),
                "additionalProperties" to false,
            ),
        ) {
            val device = context.device
                ?: return@registerTool McpToolResult.error("Device manager is not available.")
            demoBlocked(device)?.let { return@registerTool it }

            val state = device.state
            val sendState = device.sendState
            val pending = device.sendConfirmation

            val confirmationMap = pending?.let {
                val v = it.view
                mapOf(
                    "title" to v.title,
                    "facts" to v.facts(false).associate { f -> f.first to f.second },
                    "blockers" to v.blockers,
                    "warnings" to v.warnings,
                    "start_enabled" to v.startEnabled,
                    "start_refusal" to v.startRefusal,
                    "options" to v.options.map { opt ->
                        mapOf(
                            "id" to when (opt.id) {
                                ProjectIntents.PrintStartOptionId.BedLeveling -> "bed_leveling"
                                ProjectIntents.PrintStartOptionId.Timelapse -> "timelapse"
                            },
                            "label" to opt.label,
                            "checked" to opt.checked,
                            "available" to opt.available,
                            "text" to opt.text,
                        )
                    },
                )
            }

            val recentDeviceLogs = context.getRecentLogs("OrcaXR", limit = 30)

            val diag = mapOf(
                "connected" to state.connected,
                "connecting" to state.connecting,
                "active_id" to state.activeId,
                "connection_message" to state.connection,
                "send" to mapOf(
                    "busy" to sendState.busy,
                    "status" to sendState.status,
                ),
                "send_confirmation" to confirmationMap,
                "recent_logs" to recentDeviceLogs,
            )

            McpToolResult.text(McpJson.stringify(diag, indent = 2))
        }

        registry.registerTool(
            name = "inspect_history_stop",
            description = "Read-only cache-only approximate stop-layer estimation for a historical print job using filament_used_mm. Never triggers a network download.",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "filename" to mapOf("type" to "string", "description" to "Stored G-code filename on the printer."),
                    "filament_used_mm" to mapOf("type" to "number", "description" to "Filament length extruded before the job stopped (mm)."),
                ),
                "required" to listOf("filename", "filament_used_mm"),
                "additionalProperties" to false,
            ),
        ) { args ->
            val device = context.device
                ?: return@registerTool McpToolResult.error("Device manager is not available.")
            demoBlocked(device)?.let { return@registerTool it }
            val filename = args["filename"] as? String
                ?: return@registerTool McpToolResult.error("Missing required parameter: filename")
            val usedMm = (args["filament_used_mm"] as? Number)?.toDouble()
                ?: return@registerTool McpToolResult.error("Missing required parameter: filament_used_mm")
            val (cached, approxLayer) = device.inspectHistoryStopCached(filename, usedMm)
            val payload = mapOf(
                "filename" to filename,
                "filament_used_mm" to usedMm,
                "cached" to cached,
                "approximate_layer" to approxLayer,
                "approximate" to true,
                "read_only" to true,
            )
            McpToolResult.text(McpJson.stringify(payload, indent = 2))
        }

        registry.registerTool(
            name = "get_live_twin_status",
            description = "Get read-only Live 3D Print Twin status including mode, tracked physical layer, Time Machine target layer, active physical head, tracker state, and excluded objects.",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to emptyMap<String, Any>(),
                "additionalProperties" to false,
            ),
        ) {
            val device = context.device
                ?: return@registerTool McpToolResult.error("Device manager is not available.")
            demoBlocked(device)?.let { return@registerTool it }
            val twin = device.liveTwin
            val payload = mapOf(
                "active" to twin.active,
                "mode" to twin.diagnosticsMode,
                "live_layer" to twin.liveLayer,
                "target_layer" to twin.targetLayer,
                "active_physical_head" to twin.activePhysicalHead,
                "tracker_state" to twin.trackerState,
                "excluded_objects" to twin.excludedObjectNames,
            )
            McpToolResult.text(McpJson.stringify(payload, indent = 2))
        }
    }
}
