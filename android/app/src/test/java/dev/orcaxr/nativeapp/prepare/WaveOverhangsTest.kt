package dev.orcaxr.nativeapp.prepare

import dev.orcaxr.core.ProjectSettingsOverrideSnapshot
import dev.orcaxr.nativeapp.R
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WaveOverhangsTest {
    @Test
    fun catalogContainsAll38OptionsInEngineOrder() {
        assertEquals(38, WaveOverhangs.OPTIONS.size)
        val keys = WaveOverhangs.OPTIONS.map { it.key }.toSet()
        assertEquals(38, keys.size)
        assertTrue(keys.contains(WaveOverhangs.MASTER_KEY))
        assertTrue(keys.contains("support_remaining_areas_after_wave_overhangs"))
        assertTrue(keys.contains("wave_overhangs_instead_of_bridges"))
        assertTrue(keys.contains("wave_overhang_pattern"))
        assertTrue(keys.contains("wave_overhang_flow_mm3_per_mm"))
        assertTrue(keys.contains("wave_overhang_floor_layers"))
        assertTrue(keys.contains("wave_overhang_debug_gcode"))

        val pattern = WaveOverhangs.OPTIONS_BY_KEY["wave_overhang_pattern"]!!
        assertEquals(listOf("monotonic", "zigzag", "smart"), pattern.choices)
    }

    @Test
    fun resolveWithDefaults() {
        val snapshot = ProjectSettingsOverrideSnapshot(
            inheritedConfigJson = "{}",
            overridesJson = "{}",
            effectiveConfigJson = "{}",
            sourceRevision = 1L,
            sourceHash = "abc",
        )
        val state = WaveOverhangs.resolve(snapshot)
        assertFalse(state.enabled)
        assertFalse(state.hasOverrides)
        assertEquals(0, state.overrideCount)
        assertEquals(38, state.options.size)
        val master = state.options.first { it.option.key == WaveOverhangs.MASTER_KEY }
        assertEquals(false, master.value)
        assertEquals(WaveValueSource.DEFAULT, master.source)
        assertTrue(master.applies)

        // Sub-options do not apply when master switch is off
        val bridges = state.options.first { it.option.key == "wave_overhangs_instead_of_bridges" }
        assertFalse(bridges.applies)
    }

    @Test
    fun resolveWithMasterEnabledAndOverrides() {
        val overrides = """{"${WaveOverhangs.MASTER_KEY}":"1","wave_overhang_pattern":"monotonic","wave_overhang_print_speed":"3.5","layer_height":"0.2"}"""

        val snapshot = ProjectSettingsOverrideSnapshot(
            inheritedConfigJson = "{}",
            overridesJson = overrides,
            effectiveConfigJson = overrides,
            sourceRevision = 2L,
            sourceHash = "def",
        )
        val state = WaveOverhangs.resolve(snapshot)
        assertTrue(state.enabled)
        assertTrue(state.hasOverrides)
        assertEquals(3, state.overrideCount)

        val master = state.options.first { it.option.key == WaveOverhangs.MASTER_KEY }
        assertEquals(true, master.value)
        assertEquals(WaveValueSource.OVERRIDE, master.source)

        val pattern = state.options.first { it.option.key == "wave_overhang_pattern" }
        assertEquals("monotonic", pattern.value)
        assertEquals(WaveValueSource.OVERRIDE, pattern.source)
        assertTrue(pattern.applies)

        val speed = state.options.first { it.option.key == "wave_overhang_print_speed" }
        assertEquals(3.5, speed.value)
        assertEquals(WaveValueSource.OVERRIDE, speed.source)
        assertTrue(speed.applies)

        // Sub-option without override falls back to default
        val flow = state.options.first { it.option.key == "wave_overhang_flow_mm3_per_mm" }
        assertEquals(0.15, flow.value)
        assertEquals(WaveValueSource.DEFAULT, flow.source)
        assertTrue(flow.applies)
    }

    @Test
    fun resolveParsesRealOrcaSlicerProfileWithLeadingArrays() {
        val inherited = """{"activate_air_filtration":["0","0","0","0"],"auxiliary_fan":"0","detect_overhang_wall":"0","filament_type":["PLA","PETG-CF","PCTG","TPU"],"nozzle_diameter":["0.6","0.6"],"spiral_mode":"1","wall_loops":"0"}"""
        val overrides = """{"${WaveOverhangs.MASTER_KEY}":"1","wave_overhang_print_speed":"8","wave_overhang_aux_fan_speed":"50"}"""
        val effective = """{"activate_air_filtration":["0","0","0","0"],"auxiliary_fan":"0","detect_overhang_wall":"0","filament_type":["PLA","PETG-CF","PCTG","TPU"],"nozzle_diameter":["0.6","0.6"],"spiral_mode":"1","wall_loops":"0","${WaveOverhangs.MASTER_KEY}":"1","wave_overhang_print_speed":"8","wave_overhang_aux_fan_speed":"50"}"""

        val snapshot = ProjectSettingsOverrideSnapshot(
            inheritedConfigJson = inherited,
            overridesJson = overrides,
            effectiveConfigJson = effective,
            sourceRevision = 10L,
            sourceHash = "real-profile",
        )
        val state = WaveOverhangs.resolve(snapshot)
        assertTrue(state.enabled)

        val noticeIds = state.notices.map { it.id }.toSet()
        assertTrue(noticeIds.contains("detect-overhang-wall-off"))
        assertTrue(noticeIds.contains("no-walls"))
        assertTrue(noticeIds.contains("spiral-vase"))
        assertTrue(noticeIds.contains("material-poor"))
        assertTrue(noticeIds.contains("material-untested"))

        val poorNotice = state.notices.first { it.id == "material-poor" }
        assertEquals(listOf("PETG-CF"), poorNotice.formatArgs)
        val untestedNotice = state.notices.first { it.id == "material-untested" }
        assertEquals(listOf("PCTG, TPU"), untestedNotice.formatArgs)

        // Nozzle-matched flow suggestion for 0.6 mm nozzle: 0.15 * (0.6/0.4)^2 = 0.34
        val flowOpt = state.options.first { it.option.key == "wave_overhang_flow_mm3_per_mm" }
        val flowNote = flowOpt.notes.firstOrNull { it.fix?.id == "use-nozzle-flow" }
        assertNotNull(flowNote)
        assertEquals(0.34, flowNote!!.fix!!.value)

        // Print speed > 5 mm/s warning
        val speedOpt = state.options.first { it.option.key == "wave_overhang_print_speed" }
        assertTrue(speedOpt.notes.any { it.messageRes == R.string.wave_note_speed_too_fast && it.tone == WaveNoteTone.WARN })

        // Aux fan warning when printer has no auxiliary fan
        val auxOpt = state.options.first { it.option.key == "wave_overhang_aux_fan_speed" }
        assertTrue(auxOpt.notes.any { it.messageRes == R.string.wave_note_no_aux_fan && it.tone == WaveNoteTone.WARN })
    }

    @Test
    fun blockerAndMaterialNoticesHiddenWhenDisabledButUnknownKeysShown() {
        val effective = """{"detect_overhang_wall":"0","wall_loops":0,"spiral_mode":"1","filament_type":["PETG"],"wave_overhang_algorithm":"kaiser"}"""
        val snapshot = ProjectSettingsOverrideSnapshot(
            inheritedConfigJson = """{"wave_overhang_algorithm":"kaiser"}""",
            overridesJson = "{}",
            effectiveConfigJson = effective,
            sourceRevision = 4L,
            sourceHash = "jkl",
        )
        val state = WaveOverhangs.resolve(snapshot)
        assertFalse(state.enabled)
        assertEquals(listOf("unknown-keys"), state.notices.map { it.id })
        // Inherited unknown key is not removable via project override removal
        assertNull(state.notices.first().fixId)
        assertEquals(R.plurals.wave_notice_unknown_keys, state.notices.first().pluralsRes)
    }

    @Test
    fun noticeDetectionWhenEnabled() {
        val overrides = """{"${WaveOverhangs.MASTER_KEY}":"1","wave_overhang_algorithm":"kaiser"}"""
        val effective = """{"${WaveOverhangs.MASTER_KEY}":"1","detect_overhang_wall":"0","wall_loops":0,"spiral_mode":"1","wave_overhang_algorithm":"kaiser"}"""

        val snapshot = ProjectSettingsOverrideSnapshot(
            inheritedConfigJson = "{}",
            overridesJson = overrides,
            effectiveConfigJson = effective,
            sourceRevision = 4L,
            sourceHash = "jkl",
        )
        val state = WaveOverhangs.resolve(snapshot)
        val noticeIds = state.notices.map { it.id }.toSet()
        assertTrue(noticeIds.contains("detect-overhang-wall-off"))
        assertTrue(noticeIds.contains("no-walls"))
        assertTrue(noticeIds.contains("spiral-vase"))
        assertTrue(noticeIds.contains("unknown-keys"))
        val unknownNotice = state.notices.first { it.id == "unknown-keys" }
        assertEquals("remove-unknown", unknownNotice.fixId)
    }

    @Test
    fun conditionalRequirementsAndCornerNotesEnforced() {
        val overrides = """{"${WaveOverhangs.MASTER_KEY}":"1","wave_overhang_corner_taper_enable":"1","wave_overhang_line_spacing":"0.35","wave_overhang_line_spacing_corner":"0.40","wave_overhang_floor_use_hilbert":"1","wave_overhang_floor_layers":"2","wave_overhang_floor_hilbert_layers":"5"}"""

        val snapshot = ProjectSettingsOverrideSnapshot(
            inheritedConfigJson = "{}",
            overridesJson = overrides,
            effectiveConfigJson = overrides,
            sourceRevision = 3L,
            sourceHash = "ghi",
        )
        val state = WaveOverhangs.resolve(snapshot)
        assertTrue(state.enabled)

        val cornerEnable = state.options.first { it.option.key == "wave_overhang_corner_taper_enable" }
        assertTrue(cornerEnable.notes.any { it.messageRes == R.string.wave_note_corner_incomplete })

        val cornerSpacing = state.options.first { it.option.key == "wave_overhang_line_spacing_corner" }
        assertTrue(cornerSpacing.applies)
        assertTrue(cornerSpacing.notes.any { it.messageRes == R.string.wave_note_corner_spacing_too_wide })

        val hilbertLayers = state.options.first { it.option.key == "wave_overhang_floor_hilbert_layers" }
        assertTrue(hilbertLayers.applies)
        assertTrue(hilbertLayers.notes.any { it.messageRes == R.string.wave_note_capped_by_floors })
    }

    @Test
    fun rejectedStoredValueReportedAndDefaultsUsed() {
        val overrides = """{"${WaveOverhangs.MASTER_KEY}":"1","wave_overhang_pattern":"spiral"}"""
        val snapshot = ProjectSettingsOverrideSnapshot(
            inheritedConfigJson = "{}",
            overridesJson = overrides,
            effectiveConfigJson = overrides,
            sourceRevision = 5L,
            sourceHash = "rej",
        )
        val state = WaveOverhangs.resolve(snapshot)
        val pattern = state.options.first { it.option.key == "wave_overhang_pattern" }
        assertEquals("smart", pattern.value)
        assertEquals("spiral", pattern.rejected)
        assertTrue(pattern.notes.any { it.messageRes == R.string.wave_note_rejected })
    }

    @Test
    fun singleElementArrayValuesParseAsScalars() {
        val snapshot = ProjectSettingsOverrideSnapshot(
            inheritedConfigJson = """{"${WaveOverhangs.MASTER_KEY}":["1"],"wave_overhang_print_speed":["2.25"]}""",
            overridesJson = "{}",
            effectiveConfigJson = """{"${WaveOverhangs.MASTER_KEY}":["1"],"wave_overhang_print_speed":["2.25"]}""",
            sourceRevision = 6L,
            sourceHash = "arr",
        )
        val state = WaveOverhangs.resolve(snapshot)
        assertTrue(state.enabled)
        assertEquals(2.25, state.options.first { it.option.key == "wave_overhang_print_speed" }.value)
    }

    @Test
    fun numericValidationRefusesOutOfRangeAndNonIntegerInputs() {
        val fan = WaveOverhangs.OPTIONS_BY_KEY["wave_overhang_fan_speed"]!!
        val (validFan, okProblem) = WaveOverhangs.parseAndValidateNumericInput(fan, "85")
        assertEquals(85, validFan)
        assertNull(okProblem)

        val (fracFan, intProblem) = WaveOverhangs.parseAndValidateNumericInput(fan, "85.5")
        assertNull(fracFan)
        assertEquals(R.string.wave_problem_integer, intProblem?.messageRes)

        val (highFan, maxProblem) = WaveOverhangs.parseAndValidateNumericInput(fan, "150")
        assertNull(highFan)
        assertEquals(R.string.wave_problem_max, maxProblem?.messageRes)
        assertEquals(listOf("100"), maxProblem?.formatArgs)

        val spacing = WaveOverhangs.OPTIONS_BY_KEY["wave_overhang_line_spacing"]!!
        val (lowSpacing, minProblem) = WaveOverhangs.parseAndValidateNumericInput(spacing, "0")
        assertNull(lowSpacing)
        assertEquals(R.string.wave_problem_min, minProblem?.messageRes)
        assertEquals(listOf("0.01"), minProblem?.formatArgs)

        // withValue refuses out-of-range values rather than silently clamping
        val unchanged = WaveOverhangs.withValue("{}", "wave_overhang_fan_speed", 150)
        assertEquals("{}", unchanged)
    }

    @Test
    fun steppingRespectsBoundsAndWrapsEnums() {
        val fanOpt = WaveOverhangs.OPTIONS_BY_KEY["wave_overhang_fan_speed"]!!
        val fanState = WaveOptionState(fanOpt, 100, WaveValueSource.DEFAULT, applies = true)
        assertEquals(100, WaveOverhangs.steppedValue(fanState, 1))
        assertEquals(95, WaveOverhangs.steppedValue(fanState, -1))

        val patOpt = WaveOverhangs.OPTIONS_BY_KEY["wave_overhang_pattern"]!!
        val patState = WaveOptionState(patOpt, "smart", WaveValueSource.DEFAULT, applies = true)
        assertEquals("monotonic", WaveOverhangs.steppedValue(patState, 1))
        assertEquals("zigzag", WaveOverhangs.steppedValue(patState, -1))
    }

    @Test
    fun valueMutationAndResetPreservesArraysAndOtherSettings() {
        var json = """{"filament_colour":["#FF0000","#00FF00"],"other_setting":"foo"}"""
        json = WaveOverhangs.withValue(json, WaveOverhangs.MASTER_KEY, true)
        json = WaveOverhangs.withValue(json, "wave_overhang_print_speed", 2.5)

        val obj1 = MiniJson.parseMap(json)
        assertEquals("1", obj1[WaveOverhangs.MASTER_KEY])
        assertEquals("2.5", obj1["wave_overhang_print_speed"])
        assertEquals("foo", obj1["other_setting"])
        assertEquals(listOf("#FF0000", "#00FF00"), obj1["filament_colour"])

        // Single key removal
        json = WaveOverhangs.withoutValue(json, "wave_overhang_print_speed")
        val obj2 = MiniJson.parseMap(json)
        assertFalse(obj2.containsKey("wave_overhang_print_speed"))
        assertTrue(obj2.containsKey(WaveOverhangs.MASTER_KEY))
        assertEquals("foo", obj2["other_setting"])
        assertEquals(listOf("#FF0000", "#00FF00"), obj2["filament_colour"])

        // Reset all wave overrides preserves other settings and arrays
        json = WaveOverhangs.withoutOverrides(json)
        val obj3 = MiniJson.parseMap(json)
        assertFalse(obj3.containsKey(WaveOverhangs.MASTER_KEY))
        assertEquals("foo", obj3["other_setting"])
        assertEquals(listOf("#FF0000", "#00FF00"), obj3["filament_colour"])
    }

    @Test
    fun fixNotice() {
        val json = WaveOverhangs.withNoticeFix("""{"wave_overhang_algorithm":"kaiser","wave_overhangs":"1"}""", "remove-unknown")
        val obj = MiniJson.parseMap(json)
        assertFalse(obj.containsKey("wave_overhang_algorithm"))
        assertEquals("1", obj["wave_overhangs"])

        val fixed = WaveOverhangs.withNoticeFix("{}", "enable-overhang-detection")
        assertEquals("1", MiniJson.parseMap(fixed)["detect_overhang_wall"])
    }

    @Test
    @Suppress("UNCHECKED_CAST")
    fun replaysSharedCrossPlatformWaveOverhangVectors() {
        val candidates = listOf(
            java.io.File("../testdata/cross-platform/wave-overhang-vectors.json"),
            java.io.File("../../testdata/cross-platform/wave-overhang-vectors.json"),
            java.io.File("testdata/cross-platform/wave-overhang-vectors.json"),
        )
        val file = candidates.firstOrNull { it.exists() }
            ?: error("Could not locate testdata/cross-platform/wave-overhang-vectors.json from ${java.io.File(".").absolutePath}")
        val root = MiniJson.parseMap(file.readText())

        fun asMap(v: Any?): Map<String, Any?> = (v as? Map<*, *>)?.entries?.associate { it.key.toString() to it.value } ?: emptyMap()
        fun asList(v: Any?): List<Any?> = (v as? List<*>) ?: emptyList()
        fun asIntList(v: Any?): List<Int> = asList(v).map { (it as Number).toInt() }
        fun asStringList(v: Any?): List<String> = asList(v).map { it.toString() }

        for (raw in asList(root["nozzleTempSafety"])) {
            val v = asMap(raw)
            val name = v["name"].toString()
            val res = WaveOverhangs.waveNozzleTempSafety(asMap(v["effectiveConfig"]), asIntList(v["activeToolheads"]))
            assertEquals("$name: minSafeTemp", (v["expectedMinSafeTemp"] as Number).toInt(), res.minSafeTemp)
            assertEquals("$name: customInitial", (v["expectedCustomInitial"] as Number).toInt(), res.customInitial)
            assertEquals("$name: divergent", v["expectedDivergent"] as Boolean, res.divergentMultiMaterial)
        }

        for (raw in asList(root["sentinelStepping"])) {
            val v = asMap(raw)
            val name = v["name"].toString()
            val opt = WaveOverhangs.OPTIONS_BY_KEY[v["key"].toString()]!!
            val currentVal: Any = if (opt.kind == WaveOptionKind.INT) (v["current"] as Number).toInt() else (v["current"] as Number).toDouble()
            val next = WaveOverhangs.steppedValue(
                WaveOptionState(opt, currentVal, WaveValueSource.OVERRIDE, applies = true),
                (v["direction"] as Number).toInt(),
                asMap(v["effectiveConfig"]),
                asIntList(v["activeToolheads"]),
            )
            assertEquals(name, (v["expected"] as Number).toDouble(), (next as Number).toDouble(), 1e-6)
        }

        for (raw in asList(root["autoClearPreservesInherited"])) {
            val v = asMap(raw)
            val name = v["name"].toString()
            val key = v["key"].toString()
            val overrides = asMap(v["overrides"])
            val inherited = asMap(v["inheritedConfig"])
            val next = if (v.containsKey("targetValue") && v["targetValue"] != null) {
                WaveOverhangs.withTargetOrClear(overrides, inherited, key, v["targetValue"]!!)
            } else {
                MiniJson.parseMap(
                    WaveOverhangs.withAuto(MiniJson.serializeMap(overrides), MiniJson.serializeMap(inherited), key),
                )
            }
            val expectedHasKey = v["expectedHasKey"] as Boolean
            assertEquals("$name: hasKey", expectedHasKey, next.containsKey(key))
            if (expectedHasKey) assertEquals("$name: value", v["expectedValue"].toString(), next[key].toString())
        }

        for (raw in asList(root["multiToolhead"])) {
            val v = asMap(raw)
            val name = v["name"].toString()
            val nozzle = WaveOverhangs.waveNozzleDiameter(asMap(v["effectiveConfig"]), asIntList(v["activeToolheads"]))
            val expectedNozzle = (v["expectedSharedNozzle"] as? Number)?.toDouble()
            if (expectedNozzle == null) {
                assertNull("$name: nozzle", nozzle)
            } else {
                assertNotNull("$name: nozzle", nozzle)
                assertEquals("$name: nozzle", expectedNozzle, nozzle!!, 1e-6)
            }
            val mat = WaveOverhangs.waveMaterialAssessment(asMap(v["effectiveConfig"]), asIntList(v["activeToolheads"]))
            assertEquals("$name: poor", asStringList(v["expectedPoorMaterials"]), mat.poor)
            assertEquals("$name: untested", asStringList(v["expectedUntestedMaterials"]), mat.untested)
        }

        for (raw in asList(root["batchValidation"])) {
            val v = asMap(raw)
            val name = v["name"].toString()
            val res = WaveOverhangs.withBatchOverrides(
                overrides = asMap(v["overrides"]),
                aliases = asMap(v["aliases"]),
                waveOverrides = asMap(v["waveOverrides"]),
                resetWaveOverhangs = v["resetWaveOverhangs"] as Boolean,
            )
            val expectedOk = v["expectedOk"] as Boolean
            assertEquals("$name: ok", expectedOk, res.ok)
            if (expectedOk) {
                assertEquals("$name: inertWarnings", asStringList(v["expectedInertWarnings"]), res.inertWarnings)
                assertEquals("$name: overrides", asMap(v["expectedOverrides"]), res.overrides)
            } else {
                assertEquals("$name: errorKeys", asStringList(v["expectedErrorKeys"]), res.errors.map { it.key })
                assertEquals("$name: errorCodes", asStringList(v["expectedErrorCodes"]), res.errors.map { it.code })
            }
        }
    }
}
