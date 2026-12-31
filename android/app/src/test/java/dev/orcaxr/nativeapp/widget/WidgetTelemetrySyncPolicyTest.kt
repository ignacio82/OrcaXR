package dev.orcaxr.nativeapp.widget

import dev.orcaxr.nativeapp.send.MonitorHeadTelemetry
import dev.orcaxr.nativeapp.send.PrinterMonitorTelemetry
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WidgetTelemetrySyncPolicyTest {
    private fun sample(
        state: String = "printing",
        progress: Int = 42,
        layer: Int = 50,
        nozzle: Double = 210.2,
        activeHead: Int? = 0,
        heads: List<MonitorHeadTelemetry> = listOf(
            MonitorHeadTelemetry(0, 210.2, 210.0, "#1E88E5", true, activeHead == 0),
            MonitorHeadTelemetry(1, 35.0, 0.0, "#FF0000", true, activeHead == 1),
        ),
    ) = PrinterMonitorTelemetry(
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
        activePhysicalHead = activeHead,
        heads = heads,
    )

    @Test
    fun deduplicatesIdenticalTelemetryAndPushesMeaningfulChanges() {
        val initial = sample()
        assertTrue(WidgetTelemetrySyncPolicy.shouldPush(null, initial))
        val fp = WidgetTelemetrySyncPolicy.fingerprint(initial)

        // Sub-degree noise that rounds identically should not trigger redundant widget IPC
        assertFalse(WidgetTelemetrySyncPolicy.shouldPush(fp, sample(nozzle = 210.4)))

        // Progress, layer, temp, active head, head color, or state change triggers immediate push
        assertTrue(WidgetTelemetrySyncPolicy.shouldPush(fp, sample(progress = 43)))
        assertTrue(WidgetTelemetrySyncPolicy.shouldPush(fp, sample(layer = 51)))
        assertTrue(WidgetTelemetrySyncPolicy.shouldPush(fp, sample(nozzle = 211.0)))
        assertTrue(WidgetTelemetrySyncPolicy.shouldPush(fp, sample(state = "paused")))
        assertTrue(WidgetTelemetrySyncPolicy.shouldPush(fp, sample(activeHead = 1)))
    }

    @Test
    fun headPillsHideForSingleHeadOrNarrowWidgets() {
        val fourHeads = (0..3).map { MonitorHeadTelemetry(it, 200.0, 200.0, "#FFFFFF", true, it == 0) }
        val oneHead = listOf(MonitorHeadTelemetry(0, 200.0, 200.0, "#FFFFFF", true, true))

        assertTrue(WidgetTelemetrySyncPolicy.shouldShowHeadPills(fourHeads, minWidthDp = 150))
        assertFalse(WidgetTelemetrySyncPolicy.shouldShowHeadPills(fourHeads, minWidthDp = 149))
        assertFalse(WidgetTelemetrySyncPolicy.shouldShowHeadPills(oneHead, minWidthDp = 300))
    }

    @Test
    fun refreshesThumbnailOnlyWhenInteractiveActiveAndStale() {
        val active = sample(state = "printing")
        val done = sample(state = "complete")
        val now = 200_000L

        assertFalse(WidgetTelemetrySyncPolicy.shouldRefreshThumbnail(0L, now, isInteractive = false, active))
        assertFalse(WidgetTelemetrySyncPolicy.shouldRefreshThumbnail(now - 120_000L, now, isInteractive = false, active))
        assertFalse(WidgetTelemetrySyncPolicy.shouldRefreshThumbnail(now - 30_000L, now, isInteractive = true, active))
        assertTrue(WidgetTelemetrySyncPolicy.shouldRefreshThumbnail(now - 60_000L, now, isInteractive = true, active))
        assertTrue(WidgetTelemetrySyncPolicy.shouldRefreshThumbnail(0L, now, isInteractive = true, active))
        assertFalse(WidgetTelemetrySyncPolicy.shouldRefreshThumbnail(0L, now, isInteractive = true, done))
    }
}
