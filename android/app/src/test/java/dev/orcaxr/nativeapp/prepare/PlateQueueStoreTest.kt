package dev.orcaxr.nativeapp.prepare

import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.core.ProjectRevision
import dev.orcaxr.nativeapp.send.SendGuard
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files

class PlateQueueStoreTest {
    @Test
    fun externalLedgerPersistsTransitionsWithoutAlteringProjectRevisionOrSendGuard() {
        val dir = Files.createTempDirectory("plate-queue-test").toFile()
        try {
            val ledgerFile = File(dir, "plate_queue_ledger.json")
            var now = 1_000L
            val store = PlateQueueStore(ledgerFile) { now }

            val canonicalRevision = ProjectRevision(
                revision = 42L,
                semanticHash = "canonical-hash-42",
                assetFingerprint = "assets-42",
            )
            val plate1 = SlicedPlate(
                file = File(dir, "plate1.gcode"),
                name = "plate1.gcode",
                plateId = "plate-1",
                plateName = "Plate 1",
                revision = canonicalRevision,
                endpoint = "local",
                summary = "Plate 1 ready",
                local = true,
            )
            val plate2 = SlicedPlate(
                file = File(dir, "plate2.gcode"),
                name = "plate2.gcode",
                plateId = "plate-2",
                plateName = "Plate 2",
                revision = canonicalRevision,
                endpoint = "local",
                summary = "Plate 2 ready",
                local = true,
            )

            // Queue Plate 1 and Plate 2 externally.
            store.enqueue("proj-1", plate1.plateId, plate1.plateName, "sha256:aaa")
            now = 2_000L
            store.enqueue("proj-1", plate2.plateId, plate2.plateName, "sha256:bbb")

            // SendGuard and canonical ProjectRevision remain strictly invariant.
            assertTrue(SendGuard.current(plate1, plate1, "plate-1", canonicalRevision))

            // Start printing Plate 1.
            now = 3_000L
            store.markPrinting("proj-1", plate1.plateId, plate1.plateName, "sha256:aaa", "plate1.gcode", "printer-u1")
            assertEquals(
                PlateQueueStatus.Printing,
                store.statusFor("proj-1", "plate-1", "sha256:aaa")?.status,
            )

            // Reload from disk to verify persistence.
            val reloaded = PlateQueueStore(ledgerFile) { now }
            assertEquals(2, reloaded.entriesForProject("proj-1").size)
            assertEquals(
                PlateQueueStatus.Printing,
                reloaded.statusFor("proj-1", "plate-1", "sha256:aaa")?.status,
            )

            // Printer reports completion of Plate 1 -> Plate 1 transitions to Completed, returns Plate 2 as next queued!
            now = 4_000L
            val next = reloaded.onPrinterJobState("printer-u1", "plate1.gcode", ProjectIntents.PrintJobState.Complete)
            assertNotNull(next)
            assertEquals("plate-2", next?.plateId)
            assertEquals(
                PlateQueueStatus.Completed,
                reloaded.statusFor("proj-1", "plate-1", "sha256:aaa")?.status,
            )
            // SendGuard for Plate 2 still passes against the untouched canonical revision!
            assertTrue(SendGuard.current(plate2, plate2, "plate-2", canonicalRevision))
        } finally {
            dir.deleteRecursively()
        }
    }
}
