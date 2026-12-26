package dev.orcaxr.nativeapp.prepare

import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.nativeapp.send.SendShortTowerVerification
import dev.orcaxr.nativeapp.workspace.WipeTowerGhosts
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ShortPrimeTowerTest {
    private fun units(s: String): List<Int> = s.map { it.code }

    @Test
    fun statusHelpersClassifyEnabledAndToggleableStates() {
        assertTrue(isShortPrimeTowerEnabled(ProjectIntents.ShortPrimeTowerStatus.EnabledSafe))
        assertTrue(isShortPrimeTowerEnabled(ProjectIntents.ShortPrimeTowerStatus.EnabledNeedsRelocation))
        assertTrue(isShortPrimeTowerEnabled(ProjectIntents.ShortPrimeTowerStatus.EnabledBlocked))
        assertFalse(isShortPrimeTowerEnabled(ProjectIntents.ShortPrimeTowerStatus.Available))
        assertFalse(isShortPrimeTowerEnabled(ProjectIntents.ShortPrimeTowerStatus.Blocked))

        assertTrue(canEnableShortPrimeTower(ProjectIntents.ShortPrimeTowerStatus.Available))
        assertTrue(canEnableShortPrimeTower(ProjectIntents.ShortPrimeTowerStatus.AvailableWithRelocation))
        assertFalse(canEnableShortPrimeTower(ProjectIntents.ShortPrimeTowerStatus.Blocked))
        assertFalse(canEnableShortPrimeTower(ProjectIntents.ShortPrimeTowerStatus.UnavailableUnverifiedPrinter))
        assertFalse(canEnableShortPrimeTower(ProjectIntents.ShortPrimeTowerStatus.UnavailableCustomToolchangeGcode))
    }

    @Test
    fun sendValidationAllowsPassedAndBlocksFailedOrMismatchedHashes() {
        val hash = "sha256:${"a".repeat(64)}"
        val passed = ProjectIntents.ShortPrimeTowerVerification(
            enabled = true,
            status = ProjectIntents.ShortTowerVerificationStatus.Passed,
            gcodeOutputHash = units(hash),
            hardwareProfileId = ProjectIntents.OptionalText.Value(units("Snapmaker U1")),
            witness = ProjectIntents.OptionalShortTowerWitness.Absent(ProjectIntents.Empty),
        )
        SendShortTowerVerification.validateForSend(passed, hash)
        SendShortTowerVerification.validateForSend(null, hash)

        val mismatched = passed.copy(gcodeOutputHash = units("sha256:${"b".repeat(64)}"))
        var threw = false
        try {
            SendShortTowerVerification.validateForSend(mismatched, hash)
        } catch (_: IllegalStateException) {
            threw = true
        }
        assertTrue("Hash mismatch must block send", threw)

        val blocked = passed.copy(status = ProjectIntents.ShortTowerVerificationStatus.Blocked)
        threw = false
        try {
            SendShortTowerVerification.validateForSend(blocked, hash)
        } catch (_: IllegalStateException) {
            threw = true
        }
        assertTrue("Blocked status must block send", threw)
    }

    @Test
    fun wipeTowerGhostProjectsShortTowerEnvelopeAndWitnessMarkers() {
        val rect = ProjectIntents.WipeTowerRect(0.0, 0.0, 100.0, 100.0)
        val witness = ProjectIntents.ShortTowerWitness(
            lineNumber = 99L,
            failureMode = ProjectIntents.ShortTowerFailureMode.ToolheadShroud,
            nozzleXyzMm = listOf(20.0, 20.0, 0.4),
            obstacleXyzMm = listOf(45.0, 20.0, 35.0),
            requiredClearanceMm = 35.0,
            actualClearanceMm = 0.4,
        )
        val ghost = ProjectIntents.WipeTowerGhost(
            positionMm = listOf(10.0, 10.0),
            widthMm = 35.0,
            heightMm = 40.0,
            standIn = false,
            marginMm = 5.0,
            shortTowerEnvelope = ProjectIntents.OptionalShortTowerEnvelope.Value(
                ProjectIntents.ShortTowerEnvelope(
                    shroudBoxMm = rect,
                    gantryBandBoxMm = ProjectIntents.WipeTowerRect(0.5, 0.0, 270.5, 100.0),
                    safeHeightCeilingMm = 266.5,
                    witness = ProjectIntents.OptionalShortTowerWitness.Value(witness),
                ),
            ),
        )
        val markers = WipeTowerGhosts.markers(ghost)
        // body + edges + footprint + shroud edges + gantry band + witness box = 6 markers
        assertEquals(6, markers.size)
        assertTrue(markers.any { it.shape == WipeTowerGhosts.SHROUD_EDGES })
        assertTrue(markers.any { it.shape == WipeTowerGhosts.GANTRY_BAND })
        assertTrue(markers.any { it.shape == WipeTowerGhosts.WITNESS_BOX })
    }
}
