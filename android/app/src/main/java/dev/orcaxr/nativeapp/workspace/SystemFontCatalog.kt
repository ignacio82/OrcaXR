package dev.orcaxr.nativeapp.workspace

import android.graphics.fonts.SystemFonts
import dev.orcaxr.core.ProjectEmbossFont
import java.io.File
import java.io.RandomAccessFile

/**
 * One TrueType outline font face installed on the Android device, suitable for
 * the Emboss Text tool's `glyf` reader.
 */
data class SystemFontEntry(
    val id: String,
    val displayName: String,
    val filePath: String,
    val ttcIndex: Int,
)

/**
 * Discovers installed Android system fonts with TrueType (`glyf`) outlines by
 * inspecting at most 1 KiB of SFNT / TTC table-directory headers per face,
 * rejecting CFF (`OTTO`) and color bitmap (`CBDT`/`CBLC`) fonts and sorting
 * results in canonical UTF-16 code-unit order.
 */
object SystemFontCatalog {
    private const val HEADER_READ_LIMIT = 1024
    private const val TAG_SFNT_TRUETYPE = 0x00010000
    private const val TAG_TRUE = 0x74727565 // 'true'
    private const val TAG_TTCF = 0x74746366 // 'ttcf'
    private const val TAG_OTTO = 0x4F54544F // 'OTTO'
    private const val TAG_GLYF = 0x676C7966 // 'glyf'
    private const val TAG_CBDT = 0x43424454 // 'CBDT'
    private const val TAG_CBLC = 0x43424C43 // 'CBLC'

    private const val DEFAULT_FONT_FILENAME = "Roboto-Regular.ttf"

    /**
     * Inspects an in-memory SFNT or TTC header prefix (`<= 1 KiB`) and returns
     * `true` iff the target face is a TrueType outline font with a `glyf` table
     * and neither `OTTO` nor bitmap color (`CBDT`/`CBLC`) tables.
     */
    internal fun hasTrueTypeOutlines(header: ByteArray, length: Int = header.size, ttcIndex: Int = 0): Boolean {
        val limit = minOf(length, header.size, HEADER_READ_LIMIT)
        if (limit < 12 || ttcIndex < 0) return false
        val rootTag = u32be(header, 0)
        if (rootTag == TAG_TTCF) {
            val numFonts = u32be(header, 8)
            if (numFonts <= 0 || ttcIndex >= numFonts) return false
            val entryOffset = 12 + ttcIndex * 4
            if (entryOffset + 4 > limit) return false
            val faceOffset = u32be(header, entryOffset)
            if (faceOffset < 12) return false
            return inspectSfntAt(header, limit, faceOffset)
        }
        if (ttcIndex != 0) return false
        return inspectSfntAt(header, limit, 0)
    }

    /**
     * Reads at most 1 KiB from [file] (and at most 1 KiB at the selected TTC
     * face offset when needed) to verify `glyf` TrueType outline support.
     */
    internal fun inspectFontFile(file: File, ttcIndex: Int): Boolean {
        if (!file.isFile || !file.canRead()) return false
        val fileLength = file.length()
        if (fileLength < 12L || fileLength > ProjectEmbossFont.MAX_FONT_BYTES.toLong()) return false
        return runCatching {
            RandomAccessFile(file, "r").use { raf ->
                val head = ByteArray(HEADER_READ_LIMIT)
                val read = raf.read(head)
                if (read < 12) return@use false
                if (u32be(head, 0) != TAG_TTCF) {
                    return@use ttcIndex == 0 && inspectSfntAt(head, read, 0)
                }
                val numFonts = u32be(head, 8)
                if (numFonts <= 0 || ttcIndex < 0 || ttcIndex >= numFonts) return@use false
                val entryOffset = 12L + ttcIndex.toLong() * 4L
                if (entryOffset + 4L > fileLength) return@use false
                val faceOffset = if (entryOffset + 4L <= read) {
                    u32be(head, entryOffset.toInt()).toLong() and 0xFFFF_FFFFL
                } else {
                    raf.seek(entryOffset)
                    val entryBytes = ByteArray(4)
                    if (raf.read(entryBytes) != 4) return@use false
                    u32be(entryBytes, 0).toLong() and 0xFFFF_FFFFL
                }
                if (faceOffset < 12L || faceOffset + 12L > fileLength) return@use false
                if (faceOffset + 12L <= read && faceOffset <= (read - 12)) {
                    val remaining = read - faceOffset.toInt()
                    val numTables = u16be(head, faceOffset.toInt() + 4)
                    if (numTables in 1..64 && 12 + numTables * 16 <= remaining) {
                        return@use inspectSfntAt(head, read, faceOffset.toInt())
                    }
                }
                raf.seek(faceOffset)
                val faceBuf = ByteArray(HEADER_READ_LIMIT)
                val faceRead = raf.read(faceBuf)
                faceRead >= 12 && inspectSfntAt(faceBuf, faceRead, 0)
            }
        }.getOrDefault(false)
    }

    /** Enumerates available device TrueType system fonts on a background thread. */
    fun listAvailableFonts(): List<SystemFontEntry> {
        val rawFonts = runCatching { SystemFonts.getAvailableFonts() }.getOrNull() ?: return emptyList()
        val dedup = LinkedHashMap<String, SystemFontEntry>()
        for (font in rawFonts) {
            val file = runCatching { font.file }.getOrNull() ?: continue
            val ttcIndex = runCatching { font.ttcIndex }.getOrElse { 0 }
            if (ttcIndex < 0) continue
            val path = file.absolutePath
            val id = "$path#$ttcIndex"
            if (dedup.containsKey(id)) continue
            if (!inspectFontFile(file, ttcIndex)) continue
            val displayName = if (ttcIndex > 0) "${file.name} (#$ttcIndex)" else file.name
            dedup[id] = SystemFontEntry(id = id, displayName = displayName, filePath = path, ttcIndex = ttcIndex)
        }
        return dedup.values.sortedWith(
            Comparator { a, b ->
                val byName = a.displayName.compareTo(b.displayName)
                if (byName != 0) byName else a.id.compareTo(b.id)
            },
        )
    }

    /** Selects `Roboto-Regular.ttf` by default when available, else the first entry. */
    fun defaultFont(entries: List<SystemFontEntry>): SystemFontEntry? =
        entries.firstOrNull { it.ttcIndex == 0 && File(it.filePath).name == DEFAULT_FONT_FILENAME }
            ?: entries.firstOrNull()

    /** Lazily reads the full bytes of [entry] when selected for embossing. */
    fun readFontBytes(entry: SystemFontEntry, maxBytes: Int = ProjectEmbossFont.MAX_FONT_BYTES): ByteArray? {
        val file = File(entry.filePath)
        if (!file.isFile || !file.canRead()) return null
        val len = file.length()
        if (len <= 0L || len > maxBytes.toLong()) return null
        return runCatching { file.readBytes() }.getOrNull()
    }

    private fun inspectSfntAt(buf: ByteArray, limit: Int, offset: Int): Boolean {
        if (offset < 0 || offset + 12 > limit) return false
        val version = u32be(buf, offset)
        if (version == TAG_OTTO) return false
        if (version != TAG_SFNT_TRUETYPE && version != TAG_TRUE) return false
        val numTables = u16be(buf, offset + 4)
        if (numTables <= 0 || numTables > 64) return false
        var hasGlyf = false
        for (index in 0 until numTables) {
            val recordAt = offset + 12 + index * 16
            if (recordAt + 16 > limit) break
            val tag = u32be(buf, recordAt)
            if (tag == TAG_CBDT || tag == TAG_CBLC) return false
            if (tag == TAG_GLYF) hasGlyf = true
        }
        return hasGlyf
    }

    private fun u32be(bytes: ByteArray, at: Int): Int =
        ((bytes[at].toInt() and 0xFF) shl 24) or
            ((bytes[at + 1].toInt() and 0xFF) shl 16) or
            ((bytes[at + 2].toInt() and 0xFF) shl 8) or
            (bytes[at + 3].toInt() and 0xFF)

    private fun u16be(bytes: ByteArray, at: Int): Int =
        ((bytes[at].toInt() and 0xFF) shl 8) or (bytes[at + 1].toInt() and 0xFF)
}
