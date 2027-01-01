package dev.orcaxr.nativeapp.mcp

import dev.orcaxr.core.Diagnostics
import dev.orcaxr.nativeapp.exports.DiagnosticsLog
import dev.orcaxr.renderer.filament.FilamentScene
import java.util.concurrent.atomic.AtomicLong

/**
 * Lifecycle-surviving per-viewport telemetry owner hosted outside `movableContentOf`
 * (at Activity/ViewModel scope) so accidental composable recreation increments
 * `engineEpoch >= 2` instead of silently resetting to `1`.
 */
class RendererTelemetryHost {
    class ViewportSlot(val name: String) {
        private val creations = AtomicLong(0L)
        @Volatile
        var activeScene: FilamentScene? = null
            private set

        @Volatile
        private var lastClosedMetrics: FilamentScene.Metrics? = null

        fun nextEpoch(): Long = creations.incrementAndGet()

        fun creationCount(): Long = creations.get()

        fun attach(scene: FilamentScene) {
            activeScene = scene
        }

        fun detach(scene: FilamentScene) {
            lastClosedMetrics = scene.latestMetrics()
            if (activeScene === scene) activeScene = null
        }

        fun recordLifecycle(event: String) {
            DiagnosticsLog.record(Diagnostics.Level.INFO, "renderer.$name", event)
        }

        fun latestMetrics(): FilamentScene.Metrics? = activeScene?.latestMetrics() ?: lastClosedMetrics
    }

    val workspace = ViewportSlot("workspace")
    val preview = ViewportSlot("preview")
    val liveTwin = ViewportSlot("liveTwin")
}
