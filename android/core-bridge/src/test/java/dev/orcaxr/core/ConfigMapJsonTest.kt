package dev.orcaxr.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ConfigMapJsonTest {
    @Test
    fun parsesOrcaSlicerConfigWithLeadingArraysAndNestedObjects() {
        val raw = """
            {
              "activate_air_filtration": ["0", "0", "0", "0"],
              "auxiliary_fan": "1",
              "detect_overhang_wall": "0",
              "filament_type": ["PLA", "PETG-CF"],
              "nested": {"alpha": [1, 2.5, true, false, null], "text": "a\"b\\c\nd"},
              "nozzle_diameter": ["0.4", "0.6"],
              "wall_loops": 3,
              "wave_overhangs": "1"
            }
        """.trimIndent()

        val parsed = ConfigMapJson.parseObject(raw)
        assertEquals(8, parsed.size)
        assertEquals(listOf("0", "0", "0", "0"), parsed["activate_air_filtration"])
        assertEquals("1", parsed["auxiliary_fan"])
        assertEquals("0", parsed["detect_overhang_wall"])
        assertEquals(listOf("PLA", "PETG-CF"), parsed["filament_type"])
        assertEquals(listOf("0.4", "0.6"), parsed["nozzle_diameter"])
        assertEquals(3L, parsed["wall_loops"])
        assertEquals("1", parsed["wave_overhangs"])

        @Suppress("UNCHECKED_CAST")
        val nested = parsed["nested"] as Map<String, Any?>
        assertEquals(listOf(1L, 2.5, true, false, null), nested["alpha"])
        assertEquals("a\"b\\c\nd", nested["text"])

        // Round-trips canonically without losing arrays or keys
        val serialized = ConfigMapJson.serializeObject(parsed)
        val reparsed = ConfigMapJson.parseObject(serialized)
        assertEquals(parsed, reparsed)
    }

    @Test
    fun mergeRecombinesScopedOverridesAndForeignWaveKeys() {
        val scoped = """{"brim_type":"no_brim","wall_loops":"3"}"""
        val foreign = """{"support_remaining_areas_after_wave_overhangs":"0","wave_overhang_print_speed":"2.5","wave_overhangs":"1"}"""

        val merged = ConfigMapJson.merge(scoped, foreign)
        val map = ConfigMapJson.parseObject(merged)
        assertEquals("no_brim", map["brim_type"])
        assertEquals("3", map["wall_loops"])
        assertEquals("1", map["wave_overhangs"])
        assertEquals("2.5", map["wave_overhang_print_speed"])
        assertEquals("0", map["support_remaining_areas_after_wave_overhangs"])

        // UTF-16 sorted key order
        val keys = map.keys.toList()
        assertEquals(keys.sortedWith { a, b -> a.compareTo(b) }, keys)
    }

    @Test
    fun mergeFastPathsEmptyObjects() {
        val sample = """{"wave_overhangs":"1"}"""
        assertEquals(sample, ConfigMapJson.merge("{}", sample))
        assertEquals(sample, ConfigMapJson.merge(sample, "{}"))
        assertEquals("{}", ConfigMapJson.merge("{}", "{}"))
    }

    @Test
    fun preservesIntegersWithoutTrailingDecimalZero() {
        val serialized = ConfigMapJson.serializeObject(
            mapOf("intVal" to 10, "longVal" to 20L, "wholeDouble" to 3.0, "fracDouble" to 0.35, "flag" to true),
        )
        assertTrue(serialized.contains("\"intVal\":10"))
        assertTrue(serialized.contains("\"longVal\":20"))
        assertTrue(serialized.contains("\"wholeDouble\":3"))
        assertFalse(serialized.contains("3.0"))
        assertTrue(serialized.contains("\"fracDouble\":0.35"))
        assertTrue(serialized.contains("\"flag\":true"))
    }
}
