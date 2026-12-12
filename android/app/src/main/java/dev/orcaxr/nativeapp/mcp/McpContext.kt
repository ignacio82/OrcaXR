package dev.orcaxr.nativeapp.mcp

import dev.orcaxr.nativeapp.device.DeviceModel
import dev.orcaxr.nativeapp.prepare.PrepareModel
import dev.orcaxr.nativeapp.preview.PreviewModel
import dev.orcaxr.nativeapp.project.ProjectModel
import dev.orcaxr.renderer.filament.FilamentScene
import java.util.concurrent.CompletableFuture

/** Immutable thread-safe snapshot of the active shell layout for MCP inspection. */
data class McpShellLayoutSnapshot(
    val windowWDp: Int = 0,
    val windowHDp: Int = 0,
    val nav: String = "bar",
    val panelWDp: Int = 0,
    val viewport: String? = null,
    val hingeDp: Int = 0,
)

/** Immutable boolean/enum voice assistant telemetry (never exposes raw speech transcripts). */
data class McpVoiceStatus(
    val available: Boolean = false,
    val listening: Boolean = false,
    val executing: Boolean = false,
    val hasError: Boolean = false,
)

/** Active-area gated action status for MCP `get_ui_state`. */
data class McpGatedAction(
    val id: String,
    val enabled: Boolean,
    val reason: String = "",
)

/**
 * Access interface connecting MCP tools to the live Android application models,
 * UI action runners, navigation, dialog state, logs, and hardware viewport screenshot captures.
 */
interface McpContext {
    val project: ProjectModel?
    val prepare: PrepareModel?
    val device: DeviceModel?
    val preview: PreviewModel? get() = null

    /** The active product area name: "workspace", "prepare", "preview", "device", or "project". */
    val activeArea: String get() = "workspace"

    /** Current foldable posture tag (`flat`, `flat_unfolded`, `book_horizontal_split`, `tabletop_vertical_split`). */
    val foldingPosture: String get() = "flat"

    /** Thread-safe immutable snapshot of the active shell layout. */
    val shellLayout: McpShellLayoutSnapshot get() = McpShellLayoutSnapshot()

    /** Whether the in-window Printer Monitor overlay is currently open. */
    val printerDrawerOpen: Boolean get() = false

    /** Thread-safe boolean/enum voice status. */
    val voiceStatus: McpVoiceStatus get() = McpVoiceStatus()

    /** Latest thread-safe Filament metrics snapshot for Workspace and Preview viewports. */
    val workspaceMetrics: FilamentScene.Metrics? get() = null
    val previewMetrics: FilamentScene.Metrics? get() = null

    /** Evaluates gated actions for the active area on the UI thread. */
    fun gatedActionsForActiveArea(): List<McpGatedAction> = emptyList()

    /** Navigates directly to the specified area name on the UI thread. */
    fun navigateTo(area: String): Boolean = false

    /** The identifier of any currently active/open dialog (e.g. "printer_drawer", "command_palette"), or null. */
    val activeDialog: String? get() = null

    /** Dismisses whatever modal dialog is currently presented. Returns the dismissed dialog name or null. */
    fun dismissActiveDialog(): String? = null

    /** Runs an application action through the standard catalog gateway. */
    fun runAction(actionId: String): Boolean

    /** Captures an image of the current window or viewport, returning base64 encoded bytes. */
    fun captureScreenshot(width: Int = 0, height: Int = 0, format: String = "png"): CompletableFuture<String>

    /** Runs a block on the Android UI/Main Looper thread. */
    fun runOnMain(block: () -> Unit)

    /** Retrieves recent timestamped log entries from the in-app log ring buffer. */
    fun getRecentLogs(filter: String? = null, limit: Int = 50): List<String> = emptyList()

    /** Dumps the full semantic UI accessibility tree for headless inspection without screenshots. */
    fun getUiTree(): Map<String, Any?> = emptyMap()

    /** Gets a flat list of all interactive buttons, switches, checkboxes, inputs, and tabs on screen. */
    fun getInteractiveElements(): List<Map<String, Any?>> = emptyList()

    /** Clicks a visible UI element by matching its text or content description. */
    fun clickElement(target: String, role: String? = null): Boolean = false

    /** Types text into a targeted or focused input field. */
    fun setTextInput(text: String, target: String? = null): Boolean = false
}
