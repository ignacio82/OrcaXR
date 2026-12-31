package dev.orcaxr.nativeapp.send

import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.core.ProjectRevision
import dev.orcaxr.nativeapp.prepare.SlicedPlate
import java.io.File
import java.math.BigDecimal
import java.time.Instant
import java.time.ZoneOffset
import java.util.Locale
import kotlin.math.abs

private fun text(units: List<Int>) = String(CharArray(units.size) { units[it].toChar() })

/** Reads and validates optional `shortPrimeTowerVerification` from the sidecar next to [file]. */
object SendShortTowerVerification {
    @Suppress("UNCHECKED_CAST")
    fun readFromSidecar(file: File): ProjectIntents.ShortPrimeTowerVerification? {
        val sidecar = dev.orcaxr.nativeapp.prepare.SliceOutputs.sidecarFile(file)
        if (!sidecar.isFile) return null
        val root = runCatching {
            dev.orcaxr.nativeapp.prepare.MiniJson.parseMap(sidecar.readText(Charsets.UTF_8))
        }.getOrNull() ?: return null
        val raw = root["shortPrimeTowerVerification"] as? Map<String, Any?> ?: return null
        val enabled = raw["enabled"] as? Boolean ?: false
        val statusStr = raw["status"] as? String ?: "unverifiable"
        val status = when (statusStr) {
            "passed" -> ProjectIntents.ShortTowerVerificationStatus.Passed
            "blocked" -> ProjectIntents.ShortTowerVerificationStatus.Blocked
            else -> ProjectIntents.ShortTowerVerificationStatus.Unverifiable
        }
        val hash = raw["gcodeOutputHash"] as? String ?: ""
        val hw = raw["hardwareProfileId"] as? String
        return ProjectIntents.ShortPrimeTowerVerification(
            enabled = enabled,
            status = status,
            gcodeOutputHash = hash.map { it.code },
            hardwareProfileId = if (hw != null) {
                ProjectIntents.OptionalText.Value(hw.map { it.code })
            } else {
                ProjectIntents.OptionalText.Absent(ProjectIntents.Empty)
            },
            witness = ProjectIntents.OptionalShortTowerWitness.Absent(ProjectIntents.Empty),
        )
    }

    fun validateForSend(
        verification: ProjectIntents.ShortPrimeTowerVerification?,
        artifactHash: String,
    ) {
        if (verification == null || !verification.enabled) return
        val boundHash = text(verification.gcodeOutputHash)
        if (verification.status != ProjectIntents.ShortTowerVerificationStatus.Passed || boundHash != artifactHash) {
            throw IllegalStateException(
                "Short Prime Tower safety verification did not pass for this G-code; upload blocked.",
            )
        }
    }
}

/** A finished slice offered to a printer: its G-code file, the names it is sent under, and whether it is still current. */
class SliceToSend(val file: File, val filename: String, val plateName: String, val isCurrent: () -> Boolean)

/**
 * The browser's `isCurrent` for a slice being sent (`OrcaWorkspace.sendToPrinter`):
 * the same published output, the same active plate, and the project unchanged
 * since it was sliced. Output that fails it is never sent.
 */
object SendGuard {
    fun current(published: SlicedPlate?, sent: SlicedPlate, activePlateId: String?, revision: ProjectRevision?): Boolean =
        published === sent && activePlateId == sent.plateId && revision == sent.revision
}

/** The send as the UI shows it: active phase, byte-accurate upload progress, and any stored file for recovery. */
data class SendState(
    val busy: Boolean = false,
    val status: String? = null,
    val phase: ProjectIntents.PrintSubmissionPhase? = null,
    /** Determinate upload progress in `0f..1f` while streaming bytes, or `null` for indeterminate phases. */
    val progress: Float? = null,
    val uploadedBytes: Long = 0L,
    val totalBytes: Long = 0L,
    val speedBytesPerSec: Long? = null,
    val etaSeconds: Long? = null,
    val error: Boolean = false,
    val cancelled: Boolean = false,
    /** Whether the last failed send can be retried with one tap (slice still current and not yet stored). */
    val canRetry: Boolean = false,
    /** File path stored on the printer (populated on upload-only or post-upload failures so it can be started without re-uploading). */
    val storedPath: String? = null,
)

/** Computed snapshot for one byte-tracked upload tick. */
data class UploadProgressSnapshot(
    val status: String,
    val progress: Float,
    val percent: Int,
    val speedBytesPerSec: Long?,
    val etaSeconds: Long?,
    val detail: String,
)

/** Inspects a sliced G-code's start sequence to detect built-in bed leveling before layer moves. */
object SendGcodeInspection {
    private const val MAX_HEADER_BYTES = 1024 * 1024
    private val LEVELING_COMMANDS = setOf("BED_MESH_CALIBRATE", "AUTO_BED_MESH_CALIBRATE", "G29")

    fun hasBuiltInBedLeveling(file: File): Boolean = runCatching {
        val limit = minOf(file.length(), MAX_HEADER_BYTES.toLong()).toInt()
        if (limit <= 0) return@runCatching false
        file.inputStream().bufferedReader(Charsets.UTF_8).use { reader ->
            var scanned = 0
            while (scanned < limit) {
                val line = reader.readLine() ?: break
                scanned += line.length + 1
                val result = inspectLine(line)
                if (result != null) return@runCatching result
            }
        }
        false
    }.getOrDefault(false)

    fun hasBuiltInBedLeveling(gcodeHeader: String): Boolean {
        for (rawLine in gcodeHeader.lineSequence()) {
            val result = inspectLine(rawLine)
            if (result != null) return result
        }
        return false
    }

    /** Returns `true` if a leveling command is found, `false` if print layers began, or `null` to keep scanning. */
    private fun inspectLine(rawLine: String): Boolean? {
        val trimmed = rawLine.trim()
        if (trimmed.startsWith(";LAYER:0", ignoreCase = true) ||
            trimmed.startsWith(";LAYER_CHANGE", ignoreCase = true) ||
            (trimmed.startsWith(";TYPE:", ignoreCase = true) && !trimmed.equals(";TYPE:Custom", ignoreCase = true))
        ) {
            return false
        }
        val code = trimmed.substringBefore(';').trim()
        if (code.isEmpty()) return null
        val command = code.takeWhile { !it.isWhitespace() }.uppercase(Locale.ROOT)
        return if (command in LEVELING_COMMANDS) true else null
    }
}

/**
 * The browser's words for a send (`web/src/main.ts`'s submission handler). The
 * button's own words — "Send to Printer", "Cancel send" — are string resources.
 */
object SendWords {
    const val CANCELLING = "Cancelling the send…"
    const val SLICE_FIRST = "Slice the active plate before sending it to the printer."
    const val BUSY = "A send is already in progress; cancel it before starting another."
    const val DECLINED = "Send cancelled; nothing was uploaded."
    /** The browser connects as it sends; this device sends only to the printer the Device area connected. */
    const val CONNECT_FIRST = "Connect to a printer in the Device area to send this plate."

    fun failed(reason: String) = "Send failed: $reason"

    /** The status line for each step the workflow reports. */
    fun phase(phase: ProjectIntents.PrintSubmissionPhase, filename: String): String = when (phase) {
        ProjectIntents.PrintSubmissionPhase.Checking -> "Checking the printer…"
        ProjectIntents.PrintSubmissionPhase.Confirming -> "Confirm the send options…"
        ProjectIntents.PrintSubmissionPhase.Uploading -> "Uploading $filename…"
        ProjectIntents.PrintSubmissionPhase.Verifying -> "Verifying the stored file…"
        ProjectIntents.PrintSubmissionPhase.Preparing -> "Preparing the printer with the confirmed options…"
        ProjectIntents.PrintSubmissionPhase.Starting -> "Starting the print…"
        ProjectIntents.PrintSubmissionPhase.Completed -> "Send completed."
    }

    /** Each second of an upload. */
    fun uploadElapsed(filename: String, elapsedMs: Long, totalBytes: Long): String {
        val seconds = elapsedMs / 1000
        val clock = "${seconds / 60}m ${(seconds % 60).toString().padStart(2, '0')}s"
        return "Uploading $filename (${fixed(totalBytes / 1048576.0, 1)} MB) — $clock elapsed. Press Cancel send to stop."
    }

    /** Byte-accurate upload progress with percentage, size, throughput, and ETA. */
    fun uploadProgress(
        filename: String,
        writtenBytes: Long,
        totalBytes: Long,
        elapsedMs: Long,
    ): UploadProgressSnapshot {
        val clampedTotal = totalBytes.coerceAtLeast(0L)
        val clampedWritten = if (clampedTotal > 0L) writtenBytes.coerceIn(0L, clampedTotal) else 0L
        val progress = if (clampedTotal > 0L) {
            (clampedWritten.toDouble() / clampedTotal.toDouble()).toFloat().coerceIn(0f, 1f)
        } else {
            0f
        }
        val finished = clampedTotal > 0L && clampedWritten >= clampedTotal
        val percent = if (finished) 100 else (progress * 100f).toInt().coerceIn(0, 99)
        val speed = if (!finished && elapsedMs >= 1000L && clampedWritten > 0L) {
            (clampedWritten * 1000L) / elapsedMs
        } else {
            null
        }
        val eta = if (speed != null && speed > 0L && clampedTotal > clampedWritten) {
            (clampedTotal - clampedWritten + speed - 1L) / speed
        } else {
            null
        }
        val elapsedSec = if (elapsedMs >= 1000L) elapsedMs / 1000L else null
        val detail = if (finished) {
            if (elapsedSec != null) {
                "${bytes(clampedTotal)} · saving on printer · ${duration(elapsedSec)}"
            } else {
                "${bytes(clampedTotal)} · saving on printer"
            }
        } else {
            buildList {
                add("${bytes(clampedWritten)} / ${bytes(clampedTotal)}")
                if (speed != null) add(rate(speed))
                if (eta != null) add("${duration(eta)} left")
            }.joinToString(" · ")
        }
        val status = if (finished) {
            if (elapsedSec != null) {
                "Finishing upload of $filename (${bytes(clampedTotal)}) — waiting for printer to save… (${duration(elapsedSec)})"
            } else {
                "Finishing upload of $filename (${bytes(clampedTotal)}) — waiting for printer to save…"
            }
        } else {
            "Uploading $filename — $percent% ($detail)"
        }
        return UploadProgressSnapshot(
            status = status,
            progress = progress,
            percent = percent,
            speedBytesPerSec = speed,
            etaSeconds = eta,
            detail = detail,
        )
    }

    /** Transfer speed formatted cleanly (`B/s`, `KB/s`, or `MB/s`). */
    fun rate(bytesPerSec: Long): String = when {
        bytesPerSec < 1024 -> "$bytesPerSec B/s"
        bytesPerSec < 1024 * 1024 -> "${fixed(bytesPerSec / 1024.0, 0)} KB/s"
        else -> "${fixed(bytesPerSec / (1024.0 * 1024.0), 1)} MB/s"
    }

    /** Short remaining duration (`42s` or `3m 05s`). */
    fun duration(seconds: Long): String {
        val clamped = seconds.coerceAtLeast(0L)
        return if (clamped < 60) "${clamped}s" else "${clamped / 60}m ${(clamped % 60).toString().padStart(2, '0')}s"
    }

    /** Short header label for the send progress banner. */
    fun bannerTitle(state: SendState): String = when {
        !state.busy && state.error -> "Send failed"
        !state.busy && state.cancelled -> "Send cancelled"
        !state.busy -> "Send complete"
        state.phase == ProjectIntents.PrintSubmissionPhase.Uploading -> {
            val pct = state.progress?.let { (it * 100f).toInt().coerceIn(0, 100) }
            if (pct != null) "Uploading · $pct%" else "Uploading"
        }
        state.phase == ProjectIntents.PrintSubmissionPhase.Checking -> "Checking printer"
        state.phase == ProjectIntents.PrintSubmissionPhase.Confirming -> "Waiting for confirmation"
        state.phase == ProjectIntents.PrintSubmissionPhase.Verifying -> "Verifying file"
        state.phase == ProjectIntents.PrintSubmissionPhase.Preparing -> "Preparing printer"
        state.phase == ProjectIntents.PrintSubmissionPhase.Starting -> "Starting print"
        else -> "Sending to printer"
    }

    private val UPLOADED_FILE_PATTERN = Regex("""Uploaded file:\s+(.+?)\.(?:\s|$)""")
    private val STORED_PREFIX_PATTERN = Regex("""^(.+?\.gcode)\s+is stored\.""")

    /** Extracts a stored G-code path from a post-upload failure message so the operator can start it directly. */
    fun extractStoredPath(message: String?): String? {
        if (message.isNullOrBlank()) return null
        val uploaded = UPLOADED_FILE_PATTERN.find(message)?.groupValues?.getOrNull(1)?.trim()
        if (!uploaded.isNullOrEmpty()) return uploaded
        val prefixed = STORED_PREFIX_PATTERN.find(message)?.groupValues?.getOrNull(1)?.trim()
        return prefixed?.takeIf { it.isNotEmpty() }
    }

    /** What a finished send did. */
    fun result(result: ProjectIntents.PrintSubmissionResult): String {
        val kilobytes = fixed(result.verifiedBytes / 1024.0, 0)
        return if (result.startedPrint) {
            "Printing ${text(result.path)} — $kilobytes KB verified on the printer."
        } else {
            "Uploaded ${text(result.path)} — $kilobytes KB verified; start it from the printer when ready."
        }
    }

    /** The dialog's size of a file (`formatBytes`). */
    fun bytes(byteLength: Long): String = when {
        byteLength < 1024 -> "$byteLength B"
        byteLength < 1024 * 1024 -> "${fixed(byteLength / 1024.0, 0)} KB"
        else -> "${fixed(byteLength / (1024.0 * 1024.0), 1)} MB"
    }

    /** The exact-name choice (`printOverwriteLabel`): the file it names and, when it replaces one, that file's identity. */
    fun overwrite(target: ProjectIntents.PrintOverwrite): String {
        if (!target.allowed) {
            return (target.reason as? ProjectIntents.OptionalText.Value)?.let { text(it.value) } ?: "Replacing this file is unavailable."
        }
        val name = text(target.filename)
        val existing = (target.existing as? ProjectIntents.OptionalPrintFileIdentity.Value)?.value
            ?: return "Use exact name $name (new file)"
        return "Use exact name $name, replacing ${jsNumber(existing.size)} bytes modified ${modified(existing.modified)}"
    }

    /** `Number.prototype.toFixed`: an exact binary value rounded half up, as both define it for these quotients. */
    private fun fixed(value: Double, digits: Int) = String.format(Locale.ROOT, "%.${digits}f", value)

    /** `new Date(seconds * 1000).toISOString()`, or the number itself when that is no date. */
    internal fun modified(seconds: Double): String {
        val ms = seconds * 1000
        if (!ms.isFinite() || abs(ms) > MAX_TIME_MS) return jsNumber(seconds)
        val at = Instant.ofEpochMilli(ms.toLong()).atOffset(ZoneOffset.UTC)
        val year = at.year
        val yearText = if (year in 0..9999) "%04d".format(Locale.ROOT, year) else (if (year < 0) "-" else "+") + "%06d".format(Locale.ROOT, abs(year))
        return yearText + String.format(
            Locale.ROOT, "-%02d-%02dT%02d:%02d:%02d.%03dZ",
            at.monthValue, at.dayOfMonth, at.hour, at.minute, at.second, at.nano / 1_000_000,
        )
    }

    /** A number as JavaScript writes it (`Number::toString`), from its shortest round-trip digits. */
    internal fun jsNumber(value: Double): String {
        if (value.isNaN()) return "NaN"
        if (value.isInfinite()) return if (value > 0) "Infinity" else "-Infinity"
        if (value == 0.0) return "0"
        val sign = if (value < 0) "-" else ""
        val decimal = BigDecimal(abs(value).toString()).stripTrailingZeros()
        val digits = decimal.unscaledValue().toString()
        val k = digits.length
        // value = 0.digits × 10^n
        val n = k - decimal.scale()
        return sign + when {
            n in k..21 -> digits + "0".repeat(n - k)
            n in 1..21 -> digits.substring(0, n) + "." + digits.substring(n)
            n in -5..0 -> "0." + "0".repeat(-n) + digits
            else -> {
                val exponent = n - 1
                digits.substring(0, 1) + (if (k > 1) "." + digits.substring(1) else "") +
                    "e" + (if (exponent > 0) "+" else "-") + abs(exponent)
            }
        }
    }

    private const val MAX_TIME_MS = 8.64e15
}

/** One "Before printing" choice: what it does when available, why not when it is not. */
data class SendOption(
    val id: ProjectIntents.PrintStartOptionId,
    val label: String,
    val text: String,
    val available: Boolean,
    /** As the dialog opens: on only when the printer can and the core suggests it. */
    val checked: Boolean,
)

/**
 * The browser's `PrintSubmissionDialog` for one confirmation: exactly what is
 * about to be sent and to which printer, the mapping problems that block
 * starting it, the start options the printer supports (unavailable ones kept,
 * with the printer's reason), the explicit exact-name choice, and two separate
 * buttons — storing and starting are never one action with a checkbox.
 */
class SendDialogView(
    val input: ProjectIntents.PrintWorkflowConfirmation,
    val spoolmanReply: ProjectIntents.SpoolmanCheckReply? = null,
    val gcodeAlreadyLevelsBed: Boolean = false,
    /** Verified remote path on this printer whose SHA-256 and byte length already match this exact slice. */
    val alreadyUploadedPath: String? = null,
) {
    val stored = input.stored
    val title = if (stored) "Start stored file" else "Send to printer"
    val readinessBlockers = input.blockers.map(::text)
    val mappingBlockers = input.mappingBlockers.map(::text)
    val blockers = readinessBlockers + mappingBlockers
    val slots: List<ProjectIntents.MoonrakerFilamentSlot> =
        (input.slots as? ProjectIntents.OptionalMoonrakerFilamentSlots.Value)?.value.orEmpty()
    val usage: ProjectIntents.GcodeToolUsage? =
        (input.usage as? ProjectIntents.OptionalGcodeToolUsage.Value)?.value
    val initialToolHeadMap: List<ProjectIntents.ToolHeadMappingEntry> =
        (input.toolHeadMap as? ProjectIntents.OptionalToolHeadMappingList.Value)?.value.orEmpty()
    val spoolmanWarnings = spoolmanReply?.warnings?.map { text(it.message) }.orEmpty()
    val requiresSpoolmanConfirmation = spoolmanReply?.requiresConfirmation == true
    val warnings = input.warnings.map(::text) + spoolmanWarnings
    val options = input.startOptions.map { option ->
        val baseText = text(if (option.available) option.detail else option.reason)
        val detailText = if (
            gcodeAlreadyLevelsBed &&
            option.available &&
            option.id == ProjectIntents.PrintStartOptionId.BedLeveling
        ) {
            "$baseText Note: this sliced G-code already runs heated bed levelling at print start, so this extra pre-print probe is usually unnecessary."
        } else {
            baseText
        }
        SendOption(
            option.id, text(option.label), detailText, option.available,
            option.available && option.defaultEnabled,
        )
    }
    /** "Before printing" shows only when the printer offered options. */
    val optionsHeading = if (options.isEmpty()) null else "Before printing"
    /** The exact-name choice; a stored file has none. */
    val overwriteLabel = if (stored) null else SendWords.overwrite(input.overwrite)
    val overwriteAllowed = !stored && input.overwrite.allowed
    val startLabel = if (stored) "Start print" else "Upload and start print"
    /** A mapping problem disables starting while still allowing the file to be stored. */
    val startEnabled = blockers.isEmpty()
    /** Why starting is disabled (the browser's hint on its disabled button). */
    val startRefusal = if (startEnabled) null else "Resolve the filament mapping problems above before starting this print"
    val uploadLabel = if (stored) null else "Upload only"
    val cancelLabel = "Cancel"

    /** Printer, Plate, File — the exact name once it is chosen — and Filaments. */
    fun facts(overwrite: Boolean): List<Pair<String, String>> {
        val file = if (overwrite && overwriteAllowed) text(input.overwrite.filename) else text(input.filename)
        return listOf(
            "Printer" to "${text(input.endpointLabel)} — ${text(input.printerStateLabel)}",
            "Plate" to text(input.plateName),
            "File" to "$file (${SendWords.bytes(input.byteLength)})",
            "Filaments" to text(input.toolSummary),
        )
    }

    /** The decision a button makes: only enabled choices count, in the printer's order. */
    fun decide(
        choice: ProjectIntents.PrintWorkflowDecisionChoice,
        overwrite: Boolean = false,
        chosen: Set<ProjectIntents.PrintStartOptionId> = emptySet(),
        toolHeadMap: List<ProjectIntents.ToolHeadMappingEntry>? = null,
    ): ProjectIntents.PrintWorkflowDecision = if (choice == ProjectIntents.PrintWorkflowDecisionChoice.Cancel) {
        CANCEL
    } else {
        ProjectIntents.PrintWorkflowDecision(
            choice,
            overwrite && overwriteAllowed,
            options.filter { it.available && it.id in chosen }.map { it.id },
            if (toolHeadMap != null) ProjectIntents.OptionalToolHeadMappingList.Value(toolHeadMap)
            else ProjectIntents.OptionalToolHeadMappingList.Absent(ProjectIntents.Empty),
        )
    }

    companion object {
        /** Closing the dialog, or anything that withdraws it, sends nothing. */
        val CANCEL = ProjectIntents.PrintWorkflowDecision(
            ProjectIntents.PrintWorkflowDecisionChoice.Cancel, false, emptyList(),
            ProjectIntents.OptionalToolHeadMappingList.Absent(ProjectIntents.Empty),
        )
    }
}
