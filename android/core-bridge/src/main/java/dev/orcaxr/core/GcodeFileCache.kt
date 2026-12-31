package dev.orcaxr.core

import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest

/**
 * Bounded `256 MiB` LRU disk cache (`cacheDir/gcode_twin/`) for printer G-code
 * files with free-space headroom guard, `(size, modifiedMs)` freshness check,
 * `pin`/`unpin` eviction protection, and mid-stream temp-file drop if an
 * unknown-length stream crosses the cache cap.
 */
class GcodeFileCache(
    private val rootDir: File,
    private val hardCapBytes: Long = HARD_CAP_BYTES,
    private val freeSpaceFloorBytes: Long = FREE_SPACE_FLOOR_BYTES,
) {
    companion object {
        const val HARD_CAP_BYTES = 256L * 1024 * 1024
        const val STATIC_PREVIEW_CAP_BYTES = 64L * 1024 * 1024
        const val FREE_SPACE_FLOOR_BYTES = 128L * 1024 * 1024
        private const val INDEX_FILENAME = "index.json"
    }

    data class Entry(
        val key: String,
        val filename: String,
        val sizeBytes: Long,
        val modifiedMs: Long,
        val lastAccessMs: Long,
    )

    data class Stats(val bytes: Long, val entries: Int)

    inner class StreamWriter internal constructor(
        private val key: String,
        private val filename: String,
        private val budgetBytes: Long,
        private var tempFile: File?,
    ) : AutoCloseable {
        private var stream: BufferedOutputStream? = tempFile?.let { BufferedOutputStream(FileOutputStream(it), 65_536) }
        private var writtenBytes = 0L

        @Volatile var persisted: Boolean = stream != null
            private set

        fun write(bytes: ByteArray, length: Int) {
            if (!persisted || length <= 0) return
            writtenBytes += length
            if (writtenBytes > budgetBytes || writtenBytes > hardCapBytes) {
                dropTemp()
                return
            }
            try {
                stream?.write(bytes, 0, length)
            } catch (_: IOException) {
                dropTemp()
            }
        }

        fun commit(sizeBytes: Long, modifiedMs: Long): File? {
            if (!persisted) return null
            val tmp = tempFile ?: return null
            return try {
                stream?.flush()
                stream?.close()
                stream = null
                val finalSize = if (sizeBytes > 0L) sizeBytes else writtenBytes
                synchronized(lock) {
                    evictLocked(finalSize, key)
                    val target = fileForKey(key)
                    if (target.exists()) target.delete()
                    if (!tmp.renameTo(target)) {
                        tmp.copyTo(target, overwrite = true)
                        tmp.delete()
                    }
                    entries[key] = Entry(key, filename, finalSize, modifiedMs, System.currentTimeMillis())
                    saveIndexLocked()
                    target
                }
            } catch (_: Throwable) {
                dropTemp()
                null
            } finally {
                tempFile = null
                persisted = false
            }
        }

        fun dropTemp() {
            persisted = false
            runCatching { stream?.close() }
            stream = null
            tempFile?.let { runCatching { it.delete() } }
            tempFile = null
        }

        override fun close() {
            if (persisted || tempFile != null) dropTemp()
        }
    }

    private val lock = Any()
    private val entries = LinkedHashMap<String, Entry>()
    private val pinned = HashMap<String, Int>()
    private var loaded = false

    private fun ensureReadyLocked() {
        if (!rootDir.exists()) rootDir.mkdirs()
        if (!loaded) {
            loaded = true
            loadIndexLocked()
        }
    }

    private fun fileForKey(key: String): File {
        val digest = MessageDigest.getInstance("SHA-256").digest(key.toByteArray(Charsets.UTF_8))
        val hex = digest.take(12).joinToString("") { "%02x".format(it.toInt() and 0xff) }
        return File(rootDir, "g_$hex.gcode")
    }

    fun pin(key: String) = synchronized(lock) {
        pinned[key] = (pinned[key] ?: 0) + 1
    }

    fun unpin(key: String) = synchronized(lock) {
        val next = (pinned[key] ?: 0) - 1
        if (next <= 0) pinned.remove(key) else pinned[key] = next
    }

    fun isPinned(key: String): Boolean = synchronized(lock) { (pinned[key] ?: 0) > 0 }

    fun stats(): Stats = synchronized(lock) {
        ensureReadyLocked()
        var total = 0L
        for (e in entries.values) total += e.sizeBytes
        Stats(total, entries.size)
    }

    fun getFresh(key: String, expectedSizeBytes: Long, expectedModifiedMs: Long): File? = synchronized(lock) {
        ensureReadyLocked()
        val meta = entries[key] ?: return null
        if (meta.sizeBytes != expectedSizeBytes || meta.modifiedMs != expectedModifiedMs) return null
        val file = fileForKey(key)
        if (!file.isFile || file.length() != expectedSizeBytes) {
            entries.remove(key)
            runCatching { file.delete() }
            saveIndexLocked()
            return null
        }
        entries[key] = meta.copy(lastAccessMs = System.currentTimeMillis())
        saveIndexLocked()
        file
    }

    fun getAny(key: String): File? = synchronized(lock) {
        ensureReadyLocked()
        val meta = entries[key] ?: return null
        val file = fileForKey(key)
        if (!file.isFile) {
            entries.remove(key)
            saveIndexLocked()
            return null
        }
        entries[key] = meta.copy(lastAccessMs = System.currentTimeMillis())
        file
    }

    fun openStreamWriter(key: String, filename: String, knownSizeBytes: Long? = null): StreamWriter = synchronized(lock) {
        ensureReadyLocked()
        val usable = rootDir.usableSpace
        val freeAllowance = (usable - freeSpaceFloorBytes).coerceAtLeast(0L)
        val budget = minOf(hardCapBytes, if (usable > 0L) freeAllowance else hardCapBytes)
        if (budget <= 0L || (knownSizeBytes != null && knownSizeBytes > budget)) {
            return StreamWriter(key, filename, budget, null)
        }
        val tmp = File(rootDir, "tmp_${System.nanoTime()}.part")
        StreamWriter(key, filename, budget, tmp)
    }

    private fun evictLocked(incomingBytes: Long, skipKey: String) {
        var total = incomingBytes + entries.values.filter { it.key != skipKey }.sumOf { it.sizeBytes }
        if (total <= hardCapBytes) return
        val victims = entries.values
            .filter { it.key != skipKey && (pinned[it.key] ?: 0) <= 0 }
            .sortedBy { it.lastAccessMs }
        for (victim in victims) {
            if (total <= hardCapBytes) break
            entries.remove(victim.key)
            total -= victim.sizeBytes
            runCatching { fileForKey(victim.key).delete() }
        }
    }

    private fun loadIndexLocked() {
        val indexFile = File(rootDir, INDEX_FILENAME)
        if (!indexFile.isFile) return
        val arr = runCatching { CanonicalJson.read(indexFile.readText(Charsets.UTF_8)) as? ProjectJsonArray }.getOrNull() ?: return
        for (i in 0 until arr.length()) {
            val obj = arr.get(i) as? ProjectJsonObject ?: continue
            val key = obj.get("key") as? String ?: continue
            val filename = obj.get("filename") as? String ?: continue
            val size = (obj.get("sizeBytes") as? Number)?.toLong() ?: continue
            val mod = (obj.get("modifiedMs") as? Number)?.toLong() ?: 0L
            val acc = (obj.get("lastAccessMs") as? Number)?.toLong() ?: 0L
            if (fileForKey(key).isFile) {
                entries[key] = Entry(key, filename, size, mod, acc)
            }
        }
    }

    private fun saveIndexLocked() {
        val json = buildString {
            append('[')
            entries.values.forEachIndexed { idx, e ->
                if (idx > 0) append(',')
                append("{\"key\":").append(CanonicalJson.quote(e.key))
                append(",\"filename\":").append(CanonicalJson.quote(e.filename))
                append(",\"sizeBytes\":").append(e.sizeBytes)
                append(",\"modifiedMs\":").append(e.modifiedMs)
                append(",\"lastAccessMs\":").append(e.lastAccessMs).append('}')
            }
            append(']')
        }
        runCatching {
            val tmp = File(rootDir, "$INDEX_FILENAME.tmp")
            tmp.writeText(json, Charsets.UTF_8)
            val target = File(rootDir, INDEX_FILENAME)
            if (target.exists()) target.delete()
            if (!tmp.renameTo(target)) {
                tmp.copyTo(target, overwrite = true)
                tmp.delete()
            }
        }
    }
}
