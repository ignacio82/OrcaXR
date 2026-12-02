package dev.orcaxr.nativeapp.prepare

import dev.orcaxr.core.ProjectIntents
import java.io.File

/** Lifecycle state of one plate in the external multi-plate queue ledger. */
enum class PlateQueueStatus {
    Queued,
    Printing,
    Completed,
    Failed,
}

/**
 * External queue ledger record keyed by `(projectId, plateId, slicedGcodeSha256)`.
 *
 * Strictly stored outside `ProjectState`, `CommandBus`, and `semanticHash` so
 * queueing, printing, and completing plates never alters canonical project
 * revisions, dirty flags, or `SendGuard.current`!
 */
data class PlateQueueEntry(
    val projectId: String,
    val plateId: String,
    val plateName: String,
    val slicedGcodeSha256: String,
    val status: PlateQueueStatus,
    val lastJobId: String? = null,
    val lastPrinterId: String? = null,
    val updatedAtEpochMs: Long = 0L,
)

/**
 * Persistent JSON-backed external ledger for multi-plate batch tracking.
 *
 * Stored in app-private storage (`context.filesDir/plate_queue_ledger.json`).
 * Thread-safe via synchronization; atomic write via temporary sibling rename.
 */
class PlateQueueStore(
    private val file: File,
    private val clock: () -> Long = { System.currentTimeMillis() },
) {
    private val lock = Any()
    private val entries = LinkedHashMap<Triple<String, String, String>, PlateQueueEntry>()

    init {
        loadLocked()
    }

    fun allEntries(): List<PlateQueueEntry> = synchronized(lock) { entries.values.toList() }

    fun entriesForProject(projectId: String): List<PlateQueueEntry> = synchronized(lock) {
        entries.values.filter { it.projectId == projectId }
    }

    fun statusFor(projectId: String, plateId: String, slicedGcodeSha256: String): PlateQueueEntry? =
        synchronized(lock) { entries[Triple(projectId, plateId, slicedGcodeSha256)] }

    fun latestForPlate(projectId: String, plateId: String): PlateQueueEntry? = synchronized(lock) {
        entries.values
            .filter { it.projectId == projectId && it.plateId == plateId }
            .maxByOrNull { it.updatedAtEpochMs }
    }

    fun enqueue(
        projectId: String,
        plateId: String,
        plateName: String,
        slicedGcodeSha256: String,
    ): PlateQueueEntry = synchronized(lock) {
        val key = Triple(projectId, plateId, slicedGcodeSha256)
        val entry = PlateQueueEntry(
            projectId = projectId,
            plateId = plateId,
            plateName = plateName,
            slicedGcodeSha256 = slicedGcodeSha256,
            status = PlateQueueStatus.Queued,
            updatedAtEpochMs = clock(),
        )
        entries[key] = entry
        persistLocked()
        entry
    }

    fun markPrinting(
        projectId: String,
        plateId: String,
        plateName: String,
        slicedGcodeSha256: String,
        jobId: String?,
        printerId: String?,
    ): PlateQueueEntry = synchronized(lock) {
        val key = Triple(projectId, plateId, slicedGcodeSha256)
        val entry = PlateQueueEntry(
            projectId = projectId,
            plateId = plateId,
            plateName = plateName,
            slicedGcodeSha256 = slicedGcodeSha256,
            status = PlateQueueStatus.Printing,
            lastJobId = jobId,
            lastPrinterId = printerId,
            updatedAtEpochMs = clock(),
        )
        entries[key] = entry
        persistLocked()
        entry
    }

    fun markTerminal(
        projectId: String,
        plateId: String,
        slicedGcodeSha256: String,
        status: PlateQueueStatus,
        jobId: String? = null,
        printerId: String? = null,
    ): PlateQueueEntry? = synchronized(lock) {
        val key = Triple(projectId, plateId, slicedGcodeSha256)
        val existing = entries[key] ?: return null
        val updated = existing.copy(
            status = status,
            lastJobId = jobId ?: existing.lastJobId,
            lastPrinterId = printerId ?: existing.lastPrinterId,
            updatedAtEpochMs = clock(),
        )
        entries[key] = updated
        persistLocked()
        updated
    }

    fun remove(projectId: String, plateId: String, slicedGcodeSha256: String): Boolean = synchronized(lock) {
        val removed = entries.remove(Triple(projectId, plateId, slicedGcodeSha256)) != null
        if (removed) persistLocked()
        removed
    }

    /**
     * Reconciles live Moonraker `PrintJobSnapshot` state against any `Printing`
     * entry bound to [printerId] and [filename], transitioning it to `Completed`
     * or `Failed` and returning the next `Queued` plate entry if one exists.
     */
    fun onPrinterJobState(
        printerId: String?,
        filename: String?,
        state: ProjectIntents.PrintJobState,
    ): PlateQueueEntry? = synchronized(lock) {
        val terminal = when (state) {
            ProjectIntents.PrintJobState.Complete -> PlateQueueStatus.Completed
            ProjectIntents.PrintJobState.Cancelled,
            ProjectIntents.PrintJobState.Error -> PlateQueueStatus.Failed
            else -> return null
        }
        var transitionedProject: String? = null
        for ((key, entry) in entries.toList()) {
            if (entry.status != PlateQueueStatus.Printing) continue
            val printerMatches = printerId == null || entry.lastPrinterId == null || entry.lastPrinterId == printerId
            val fileMatches = filename == null || entry.lastJobId == null || entry.lastJobId == filename
            if (printerMatches && fileMatches) {
                entries[key] = entry.copy(status = terminal, updatedAtEpochMs = clock())
                transitionedProject = entry.projectId
            }
        }
        if (transitionedProject != null) {
            persistLocked()
            return entries.values.firstOrNull {
                it.projectId == transitionedProject && it.status == PlateQueueStatus.Queued
            }
        }
        null
    }

    fun nextQueued(projectId: String): PlateQueueEntry? = synchronized(lock) {
        entries.values.firstOrNull { it.projectId == projectId && it.status == PlateQueueStatus.Queued }
    }

    private fun loadLocked() {
        entries.clear()
        if (!file.exists()) return
        val raw = runCatching { file.readText(Charsets.UTF_8) }.getOrNull() ?: return
        val trimmed = raw.trim()
        if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return
        val inner = trimmed.substring(1, trimmed.length - 1).trim()
        if (inner.isEmpty()) return
        for (objText in splitJsonObjects(inner)) {
            val fields = parseFlatJsonObject(objText) ?: continue
            val projectId = fields["projectId"] ?: continue
            val plateId = fields["plateId"] ?: continue
            val plateName = fields["plateName"] ?: plateId
            val hash = fields["slicedGcodeSha256"] ?: continue
            val status = runCatching { PlateQueueStatus.valueOf(fields["status"].orEmpty()) }
                .getOrNull() ?: PlateQueueStatus.Queued
            val updatedAt = fields["updatedAtEpochMs"]?.toLongOrNull() ?: 0L
            val entry = PlateQueueEntry(
                projectId = projectId,
                plateId = plateId,
                plateName = plateName,
                slicedGcodeSha256 = hash,
                status = status,
                lastJobId = fields["lastJobId"]?.ifEmpty { null },
                lastPrinterId = fields["lastPrinterId"]?.ifEmpty { null },
                updatedAtEpochMs = updatedAt,
            )
            entries[Triple(projectId, plateId, hash)] = entry
        }
    }

    private fun persistLocked() {
        file.parentFile?.mkdirs()
        val sb = StringBuilder()
        sb.append("[\n")
        entries.values.forEachIndexed { idx, e ->
            if (idx > 0) sb.append(",\n")
            sb.append("  {")
            sb.append("\"projectId\":\"").append(escape(e.projectId)).append("\",")
            sb.append("\"plateId\":\"").append(escape(e.plateId)).append("\",")
            sb.append("\"plateName\":\"").append(escape(e.plateName)).append("\",")
            sb.append("\"slicedGcodeSha256\":\"").append(escape(e.slicedGcodeSha256)).append("\",")
            sb.append("\"status\":\"").append(e.status.name).append("\",")
            sb.append("\"lastJobId\":\"").append(escape(e.lastJobId.orEmpty())).append("\",")
            sb.append("\"lastPrinterId\":\"").append(escape(e.lastPrinterId.orEmpty())).append("\",")
            sb.append("\"updatedAtEpochMs\":\"").append(e.updatedAtEpochMs).append("\"")
            sb.append("}")
        }
        sb.append("\n]\n")
        val tmp = File(file.parentFile, "${file.name}.tmp")
        tmp.writeText(sb.toString(), Charsets.UTF_8)
        if (!tmp.renameTo(file)) {
            file.writeText(sb.toString(), Charsets.UTF_8)
            tmp.delete()
        }
    }

    private companion object {
        fun escape(value: String): String = buildString(value.length) {
            for (ch in value) {
                when (ch) {
                    '\\' -> append("\\\\")
                    '"' -> append("\\\"")
                    '\n' -> append("\\n")
                    '\r' -> append("\\r")
                    '\t' -> append("\\t")
                    else -> append(ch)
                }
            }
        }

        fun splitJsonObjects(text: String): List<String> {
            val out = mutableListOf<String>()
            var depth = 0
            var inString = false
            var escaped = false
            var start = -1
            for (i in text.indices) {
                val c = text[i]
                if (inString) {
                    if (escaped) escaped = false
                    else if (c == '\\') escaped = true
                    else if (c == '"') inString = false
                    continue
                }
                when (c) {
                    '"' -> inString = true
                    '{' -> {
                        if (depth == 0) start = i
                        depth++
                    }
                    '}' -> {
                        depth--
                        if (depth == 0 && start >= 0) {
                            out.add(text.substring(start, i + 1))
                            start = -1
                        }
                    }
                }
            }
            return out
        }

        fun parseFlatJsonObject(obj: String): Map<String, String>? {
            val s = obj.trim()
            if (!s.startsWith("{") || !s.endsWith("}")) return null
            val map = LinkedHashMap<String, String>()
            var i = 1
            val end = s.length - 1
            fun skipWs() { while (i < end && s[i].isWhitespace()) i++ }
            fun readStr(): String? {
                skipWs()
                if (i >= end || s[i] != '"') return null
                i++
                val sb = StringBuilder()
                while (i < end) {
                    val c = s[i++]
                    if (c == '"') return sb.toString()
                    if (c == '\\' && i < end) {
                        when (val esc = s[i++]) {
                            'n' -> sb.append('\n')
                            'r' -> sb.append('\r')
                            't' -> sb.append('\t')
                            else -> sb.append(esc)
                        }
                    } else {
                        sb.append(c)
                    }
                }
                return null
            }
            while (i < end) {
                skipWs()
                if (i >= end) break
                val key = readStr() ?: return null
                skipWs()
                if (i >= end || s[i] != ':') return null
                i++
                val value = readStr() ?: return null
                map[key] = value
                skipWs()
                if (i < end && s[i] == ',') i++
            }
            return map
        }
    }
}
