package dev.orcaxr.nativeapp.project

import dev.orcaxr.core.FilamentOption
import dev.orcaxr.core.ProjectIntents
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ChangeModelColorsTest {
    private fun u(text: String): List<Int> = List(text.length) { text[it].code }

    private fun options(): List<FilamentOption> = listOf(
        FilamentOption("f0", false, "Blue PLA", "#0000FF", true, "PLA", null, 0, null, emptyList(), emptyList()),
        FilamentOption("f1", false, "Pink PETG", "#FF66CC", true, "PETG", null, 1, null, emptyList(), emptyList()),
        FilamentOption("f2", false, "Yellow PLA", "#FFFF00", true, "PLA", null, 2, null, emptyList(), emptyList()),
        FilamentOption("m0", true, "Purple Mix", "#8833CC", true, "PLA", null, null, "ratio", emptyList(), emptyList()),
    )

    private fun sampleReply(): ProjectIntents.ModelColorUsageReply = ProjectIntents.ModelColorUsageReply(
        revision = 7L,
        hash = u("hash7"),
        scopeObjectCount = 1L,
        affectedInstanceCount = 2L,
        entries = listOf(
            ProjectIntents.ModelColorUsageEntry(
                filamentId = ProjectIntents.OptionalId.Value(u("f0")),
                objectCount = 1L,
                volumeCount = 0L,
                layerRangeCount = 0L,
                layerEventCount = 0L,
                paintedFacetCount = 12L,
                referencedByWipeTower = true,
                referencedByLayerEventCount = 1L,
            ),
            ProjectIntents.ModelColorUsageEntry(
                filamentId = ProjectIntents.OptionalId.Value(u("f1")),
                objectCount = 0L,
                volumeCount = 1L,
                layerRangeCount = 0L,
                layerEventCount = 1L,
                paintedFacetCount = 0L,
                referencedByWipeTower = false,
                referencedByLayerEventCount = 0L,
            ),
            ProjectIntents.ModelColorUsageEntry(
                filamentId = ProjectIntents.OptionalId.Absent(ProjectIntents.Empty),
                objectCount = 1L,
                volumeCount = 0L,
                layerRangeCount = 0L,
                layerEventCount = 0L,
                paintedFacetCount = 0L,
                referencedByWipeTower = false,
                referencedByLayerEventCount = 0L,
            ),
        ),
        remainingFilamentBudget = 60L,
    )

    @Test fun swapAndWarningsTrackSimultaneousRemapsAndPreviewColors() {
        val base = ChangeModelColorsDraftLogic.applyUsageReply(
            current = ChangeModelColorsDraftState(
                isOpen = true,
                scopeMode = ChangeModelColorsScopeMode.SELECTED,
                pinnedObjectIds = listOf("obj1"),
            ),
            reply = sampleReply(),
            options = options(),
        )
        assertEquals(3, base.rows.size)
        assertEquals("1 part · 1 layer swap", base.rows[1].countsSummary())
        assertEquals("Default (Unassigned)", base.rows[2].name)

        // One-tap swap between Blue PLA (f0) and Pink PETG (f1)
        val swapped = ChangeModelColorsDraftLogic.swapFirstTwo(base)
        assertEquals(2, swapped.activeChangeCount)
        assertEquals("f1", swapped.draftDestinations["f0"])
        assertEquals("f0", swapped.draftDestinations["f1"])
        assertFalse(swapped.warnings.mergeConflict)
        assertTrue(swapped.warnings.materialMismatch)
        assertEquals(2L, swapped.warnings.sharedCopyInstanceCount)
        assertTrue(swapped.warnings.wipeTowerUntouched)
        assertEquals(1L, swapped.warnings.layerEventUntouchedCount)

        // Live preview maps source -> destination 0xRRGGBB
        val preview = ChangeModelColorsDraftLogic.buildPreviewColorMap(swapped)
        assertEquals(0xFF66CC, preview["f0"])
        assertEquals(0x0000FF, preview["f1"])

        // Target virtual filament + unassigned null -> m0 produces merge warning
        val merged = ChangeModelColorsDraftLogic.withDestination(
            ChangeModelColorsDraftLogic.withDestination(swapped, "f0", "m0"),
            null,
            "m0",
        )
        assertTrue(merged.warnings.mergeConflict)
        assertEquals(3, ChangeModelColorsDraftLogic.buildMappings(merged).size)
    }

    @Test fun recreateBuildCommandWiresNewMixedFilamentsInsteadOfEmptyList() {
        val draftJson = """{"components":[{"filamentId":"f0","weight":0.5},{"filamentId":"f1","weight":0.5}]}"""
        val plan = RecreateModelColorsPlan(
            matches = listOf(
                ModelColorMatchRow(
                    source = ModelColorUsage("#8833CC", listOf("f0"), "Blue", listOf("Cube"), 4),
                    destination = ModelColorMatchDestination(
                        kind = "new-mixed",
                        filamentId = null,
                        displayColor = "#8833CC",
                        name = "Auto Purple",
                        deltaE2000 = 0.8,
                        draftJson = draftJson,
                    ),
                ),
            ),
            availablePhysicalCount = 3,
            canGenerateFullSpectrum = true,
            averageDeltaE2000 = 0.8,
            maxDeltaE2000 = 0.8,
        )
        val cmd = RecreateModelColorsEngine.buildRecreateCommand(plan, emptyMap())
        assertEquals(1, cmd.newMixedFilaments.size)
        assertEquals(cmd.newMixedFilaments[0].mixedFilamentId, cmd.mappings[0].destinationFilamentId)
        assertEquals(2, cmd.newMixedFilaments[0].components.size)
    }
}
