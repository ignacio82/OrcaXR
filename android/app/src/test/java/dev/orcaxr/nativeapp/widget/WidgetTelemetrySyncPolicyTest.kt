package dev.orcaxr.nativeapp.widget

import dev.orcaxr.nativeapp.send.ActivePrintTelemetry
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WidgetTelemetrySyncPolicyTest {
    private fun sample(
        state: String = "printing",
        progress: Int = 42,
        layer: Int = 50,
        nozzle: Double = 210.2,
    ) = ActivePrintTelemetry(
        state = state,
        filename = "benchy.gcode",
        progressPercent = progress,
        currentLayer = layer,
        totalLayers = 120,
        nozzleC = nozzle,
        nozzleTargetC = 210.0,
        bedC = 60.0,
        bedTargetC = 60.0,
        printDurationS = 1200.0,
        estimatedRemainingS = 1800L,
        message = null,
        fetchedAtMs = 10_000L,
    )

    @Test
    fun deduplicatesIdenticalTelemetryAndPushesMeaningfulChanges() {
        val initial = sample()
        assertTrue(WidgetTelemetrySyncPolicy.shouldPush(null, initial))
        val fp = WidgetTelemetrySyncPolicy.fingerprint(initial)

        // Sub-degree noise that rounds identically should not trigger redundant widget IPC
        assertFalse(WidgetTelemetrySyncPolicy.shouldPush(fp, sample(nozzle = 210.4)))

        // Progress, layer, temp, or state change triggers immediate push
        assertTrue(WidgetTelemetrySyncPolicy.shouldPush(fp, sample(progress = 43)))
        assertTrue(WidgetTelemetrySyncPolicy.shouldPush(fp, sample(layer = 51)))
        assertTrue(WidgetTelemetrySyncPolicy.shouldPush(fp, sample(nozzle = 211.0)))
        assertTrue(WidgetTelemetrySyncPolicy.shouldPush(fp, sample(state = "paused")))
    }

    @Test
    fun refreshesThumbnailOnlyWhenInteractiveActiveAndStale() {
        val active = sample(state = "printing")
        val done = sample(state = "complete")
        val now = 200_000L

        // Screen off -> never fetch camera JPEG in background
        assertFalse(WidgetTelemetrySyncPolicy.shouldRefreshThumbnail(0L, now, isInteractive = false, active))
        assertFalse(WidgetTelemetrySyncPolicy.shouldRefreshThumbnail(now - 120_000L, now, isInteractive = false, active))

        // Screen awake but thumbnail fresh (< 60 s) -> skip
        assertFalse(WidgetTelemetrySyncPolicy.shouldRefreshThumbnail(now - 30_000L, now, isInteractive = true, active))

        // Screen awake and stale (>= 60 s) -> refresh
        assertTrue(WidgetTelemetrySyncPolicy.shouldRefreshThumbnail(now - 60_000L, now, isInteractive = true, active))
        assertTrue(WidgetTelemetrySyncPolicy.shouldRefreshThumbnail(0L, now, isInteractive = true, active))

        // Terminal print -> no automatic camera refresh
        assertFalse(WidgetTelemetrySyncPolicy.shouldRefreshThumbnail(0L, now, isInteractive = true, done))
    }
}
