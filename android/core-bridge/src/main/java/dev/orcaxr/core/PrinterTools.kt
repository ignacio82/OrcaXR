package dev.orcaxr.core

/** Filament slots and tool mapping (`orcaxr_printer::tools`), as the browser's
 * `MoonrakerFilamentSlots` and `PrintToolMapping` answer them. */
object PrinterTools {
    /** A Snapmaker filament query reply, as received. */
    fun filamentSlots(text: String): ProjectIntents.FilamentSlotsReply =
        ProjectIntents.decodeFilamentSlotsReply(NativeProject.filamentSlots(text))
    fun mapping(request: ProjectIntents.ToolMappingRequest): ProjectIntents.ToolMappingReport =
        ProjectIntents.decodeToolMappingReport(NativeProject.toolMapping(ProjectIntents.encodeToolMappingRequest(request)))
    fun parseExcludeObjectState(text: String): ProjectIntents.ExcludeObjectState =
        ProjectIntents.decodeExcludeObjectState(NativeProject.parseExcludeObjectState(text))
    fun planExcludeObject(request: ProjectIntents.ExcludeObjectCommandRequest): ProjectIntents.ExcludeObjectCommandPlan =
        ProjectIntents.decodeExcludeObjectCommandPlan(NativeProject.planExcludeObject(ProjectIntents.encodeExcludeObjectCommandRequest(request)))
    fun artifactToolWeights(bytes: ByteArray): List<ProjectIntents.ToolWeight> =
        ProjectIntents.decodeToolWeights(NativeProject.artifactToolWeights(bytes))
    fun parseSpoolmanInventory(statusText: String, spoolsText: String): ProjectIntents.SpoolmanInventory =
        ProjectIntents.decodeSpoolmanInventory(NativeProject.parseSpoolmanInventory(statusText, spoolsText))
    fun evaluateSpoolman(request: ProjectIntents.SpoolmanCheckRequest): ProjectIntents.SpoolmanCheckReply =
        ProjectIntents.decodeSpoolmanCheckReply(NativeProject.evaluateSpoolman(ProjectIntents.encodeSpoolmanCheckRequest(request)))
}

/** Which tools a sliced artifact selects and the filament it declares, read
 * from its bytes in order, decoded as the browser's TextDecoder decodes them.
 * [finish] answers once and releases the scanner. */
class ToolUsageScanner internal constructor(handle: Long) : ProjectHandle(handle) {
    constructor() : this(NativeProject.toolUsageNew())

    fun append(bytes: ByteArray) = read {
        for (start in bytes.indices step ProjectHost.MAX_CHUNK_BYTES)
            NativeProject.toolUsageAppend(it, bytes.copyOfRange(start, minOf(start + ProjectHost.MAX_CHUNK_BYTES, bytes.size)))
    }
    fun finish(): ProjectIntents.GcodeToolUsage = move { ProjectIntents.decodeGcodeToolUsage(NativeProject.toolUsageFinish(it)) }
}
