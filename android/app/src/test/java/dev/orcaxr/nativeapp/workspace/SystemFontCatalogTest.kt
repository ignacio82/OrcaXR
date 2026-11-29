package dev.orcaxr.nativeapp.workspace

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayOutputStream

class SystemFontCatalogTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun acceptsStandardAndAppleTrueTypeWithGlyf() {
        val standard = sfnt(version = 0x00010000, tables = listOf("head", "glyf", "loca"))
        assertTrue(SystemFontCatalog.hasTrueTypeOutlines(standard))

        val apple = sfnt(version = tag("true"), tables = listOf("head", "glyf"))
        assertTrue(SystemFontCatalog.hasTrueTypeOutlines(apple))
    }

    @Test
    fun rejectsCffOttoColorBitmapAndMissingGlyf() {
        val cff = sfnt(version = tag("OTTO"), tables = listOf("CFF ", "head"))
        assertFalse(SystemFontCatalog.hasTrueTypeOutlines(cff))

        val cbdt = sfnt(version = 0x00010000, tables = listOf("glyf", "CBDT", "head"))
        assertFalse(SystemFontCatalog.hasTrueTypeOutlines(cbdt))

        val cblc = sfnt(version = 0x00010000, tables = listOf("glyf", "CBLC", "head"))
        assertFalse(SystemFontCatalog.hasTrueTypeOutlines(cblc))

        val noGlyf = sfnt(version = 0x00010000, tables = listOf("head", "hhea", "maxp"))
        assertFalse(SystemFontCatalog.hasTrueTypeOutlines(noGlyf))
    }

    @Test
    fun inspectsTtcCollectionsPerIndexWithinOneKilobyte() {
        val face0 = sfnt(version = 0x00010000, tables = listOf("head", "glyf"))
        val face1 = sfnt(version = tag("OTTO"), tables = listOf("CFF ", "head"))
        val collection = ttc(listOf(face0, face1))

        assertTrue(SystemFontCatalog.hasTrueTypeOutlines(collection, collection.size, ttcIndex = 0))
        assertFalse(SystemFontCatalog.hasTrueTypeOutlines(collection, collection.size, ttcIndex = 1))
        assertFalse(SystemFontCatalog.hasTrueTypeOutlines(collection, collection.size, ttcIndex = 2))
    }

    @Test
    fun inspectsOnDiskTtcWithSecondFacePastOneKilobyte() {
        val face0 = sfnt(version = 0x00010000, tables = listOf("head", "glyf"))
        val face1 = sfnt(version = 0x00010000, tables = listOf("head", "glyf", "maxp"))
        val ttcOffsetHeader = 12 + 2 * 4
        val face0At = ttcOffsetHeader
        val face1At = 2048 // past the initial 1 KiB read

        val bytes = ByteArray(2048 + face1.size + 64)
        writeU32(bytes, 0, tag("ttcf"))
        writeU32(bytes, 4, 0x00010000)
        writeU32(bytes, 8, 2)
        writeU32(bytes, 12, face0At)
        writeU32(bytes, 16, face1At)
        face0.copyInto(bytes, face0At)
        face1.copyInto(bytes, face1At)

        val file = tempFolder.newFile("Family.ttc")
        file.writeBytes(bytes)

        assertTrue(SystemFontCatalog.inspectFontFile(file, 0))
        assertTrue(SystemFontCatalog.inspectFontFile(file, 1))
        assertFalse(SystemFontCatalog.inspectFontFile(file, 2))
    }

    @Test
    fun selectsRobotoRegularAsDefaultWhenPresent() {
        val entries = listOf(
            SystemFontEntry("/system/fonts/NotoSans-Regular.ttf#0", "NotoSans-Regular.ttf", "/system/fonts/NotoSans-Regular.ttf", 0),
            SystemFontEntry("/system/fonts/Roboto-Regular.ttf#1", "Roboto-Regular.ttf (#1)", "/system/fonts/Roboto-Regular.ttf", 1),
            SystemFontEntry("/system/fonts/Roboto-Regular.ttf#0", "Roboto-Regular.ttf", "/system/fonts/Roboto-Regular.ttf", 0),
        )
        assertEquals("Roboto-Regular.ttf", SystemFontCatalog.defaultFont(entries)?.displayName)
    }

    @Test
    fun rejectsTruncatedHeaders() {
        assertFalse(SystemFontCatalog.hasTrueTypeOutlines(ByteArray(8)))
    }

    private fun tag(name: String): Int {
        require(name.length == 4)
        return ((name[0].code and 0xFF) shl 24) or
            ((name[1].code and 0xFF) shl 16) or
            ((name[2].code and 0xFF) shl 8) or
            (name[3].code and 0xFF)
    }

    private fun sfnt(version: Int, tables: List<String>): ByteArray {
        val out = ByteArrayOutputStream()
        writeU32(out, version)
        writeU16(out, tables.size)
        writeU16(out, 16)
        writeU16(out, 0)
        writeU16(out, 0)
        for (name in tables) {
            writeU32(out, tag(name))
            writeU32(out, 0)
            writeU32(out, 0)
            writeU32(out, 0)
        }
        return out.toByteArray()
    }

    private fun ttc(faces: List<ByteArray>): ByteArray {
        val headerSize = 12 + faces.size * 4
        val out = ByteArrayOutputStream()
        writeU32(out, tag("ttcf"))
        writeU32(out, 0x00010000)
        writeU32(out, faces.size)
        var cursor = headerSize
        for (face in faces) {
            writeU32(out, cursor)
            cursor += face.size
        }
        for (face in faces) out.write(face)
        return out.toByteArray()
    }

    private fun writeU32(out: ByteArrayOutputStream, value: Int) {
        out.write((value ushr 24) and 0xFF)
        out.write((value ushr 16) and 0xFF)
        out.write((value ushr 8) and 0xFF)
        out.write(value and 0xFF)
    }

    private fun writeU16(out: ByteArrayOutputStream, value: Int) {
        out.write((value ushr 8) and 0xFF)
        out.write(value and 0xFF)
    }

    private fun writeU32(buf: ByteArray, at: Int, value: Int) {
        buf[at] = ((value ushr 24) and 0xFF).toByte()
        buf[at + 1] = ((value ushr 16) and 0xFF).toByte()
        buf[at + 2] = ((value ushr 8) and 0xFF).toByte()
        buf[at + 3] = (value and 0xFF).toByte()
    }
}
