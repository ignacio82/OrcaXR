package dev.orcaxr.core

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class WaveOverhangsBridgeTest {
    private val waitSeconds = 30L

    @Test
    fun waveOverhangsRoundTripsAcrossRealJniProjectWorkspace() {
        CoreCompatibility.verify()
        ProjectWorkspace(clock = { 1_791_550_609_936 }, resolver = LocalTimestampResolver { it }).use { workspace ->
            workspace.ready().get(waitSeconds, TimeUnit.SECONDS)
            assertFalse(workspace.usesWaveOverhangs().get(waitSeconds, TimeUnit.SECONDS))

            // Enable wave overhangs and tune a sub-option
            val initial = workspace.projectSettingsOverrideSnapshot().get(waitSeconds, TimeUnit.SECONDS)
            val withWave = ConfigMapJson.merge(
                initial.overridesJson,
                """{"wave_overhangs":"1","wave_overhang_print_speed":"2.2","wave_overhang_pattern":"monotonic"}""",
            )
            workspace.applyProjectSettingsOverrides(
                inheritedConfigJson = initial.inheritedConfigJson,
                overridesJson = withWave,
                sourceRevision = initial.sourceRevision,
                sourceHash = initial.sourceHash,
            ).get(waitSeconds, TimeUnit.SECONDS)

            // Re-reading projectSettingsOverrideSnapshot MUST retain wave_overhangs & sub-options
            val afterWave = workspace.projectSettingsOverrideSnapshot().get(waitSeconds, TimeUnit.SECONDS)
            val overridesAfterWave = ConfigMapJson.parseObject(afterWave.overridesJson)
            val effectiveAfterWave = ConfigMapJson.parseObject(afterWave.effectiveConfigJson)
            assertEquals("1", overridesAfterWave["wave_overhangs"])
            assertEquals("2.2", overridesAfterWave["wave_overhang_print_speed"])
            assertEquals("monotonic", overridesAfterWave["wave_overhang_pattern"])
            assertEquals("1", effectiveAfterWave["wave_overhangs"])
            assertEquals("2.2", effectiveAfterWave["wave_overhang_print_speed"])
            assertTrue(workspace.usesWaveOverhangs().get(waitSeconds, TimeUnit.SECONDS))

            // Editing a normal process setting (brim_type) must NOT wipe wave overrides
            val withBrim = ConfigMapJson.merge(afterWave.overridesJson, """{"brim_type":"no_brim"}""")
            workspace.applyProjectSettingsOverrides(
                inheritedConfigJson = afterWave.inheritedConfigJson,
                overridesJson = withBrim,
                sourceRevision = afterWave.sourceRevision,
                sourceHash = afterWave.sourceHash,
            ).get(waitSeconds, TimeUnit.SECONDS)

            val afterBrim = workspace.projectSettingsOverrideSnapshot().get(waitSeconds, TimeUnit.SECONDS)
            val overridesAfterBrim = ConfigMapJson.parseObject(afterBrim.overridesJson)
            assertEquals("no_brim", overridesAfterBrim["brim_type"])
            assertEquals("1", overridesAfterBrim["wave_overhangs"])
            assertEquals("2.2", overridesAfterBrim["wave_overhang_print_speed"])
            assertTrue(workspace.usesWaveOverhangs().get(waitSeconds, TimeUnit.SECONDS))

            // Turning wave_overhangs off updates snapshot and usesWaveOverhangs()
            val turnedOff = ConfigMapJson.merge(afterBrim.overridesJson, """{"wave_overhangs":"0"}""")
            workspace.applyProjectSettingsOverrides(
                inheritedConfigJson = afterBrim.inheritedConfigJson,
                overridesJson = turnedOff,
                sourceRevision = afterBrim.sourceRevision,
                sourceHash = afterBrim.sourceHash,
            ).get(waitSeconds, TimeUnit.SECONDS)

            val afterOff = workspace.projectSettingsOverrideSnapshot().get(waitSeconds, TimeUnit.SECONDS)
            assertEquals("0", ConfigMapJson.parseObject(afterOff.overridesJson)["wave_overhangs"])
            assertFalse(workspace.usesWaveOverhangs().get(waitSeconds, TimeUnit.SECONDS))
        }
    }
}
