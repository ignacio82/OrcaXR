package dev.orcaxr.core

import org.json.JSONObject

/** Result of `GcodeSession.waveScan()` — trailer-first Wave Overhangs confirmation. */
data class WaveScanReport(
    val active: Boolean = false,
    val debugMarkersDisabled: Boolean = false,
    val waveBlockCount: Long = 0L,
    val waveLayerCount: Int = 0,
    val firstWaveLayer: Int? = null,
    val lastWaveLayer: Int? = null,
    val minWaveZMm: Double? = null,
    val maxWaveZMm: Double? = null,
) {
    companion object {
        fun fromJson(obj: JSONObject): WaveScanReport = WaveScanReport(
            active = obj.optBoolean("active", false),
            debugMarkersDisabled = obj.optBoolean("debugMarkersDisabled", false),
            waveBlockCount = obj.optLong("waveBlockCount", 0L),
            waveLayerCount = obj.optInt("waveLayerCount", 0),
            firstWaveLayer = if (obj.isNull("firstWaveLayer")) null else obj.optInt("firstWaveLayer"),
            lastWaveLayer = if (obj.isNull("lastWaveLayer")) null else obj.optInt("lastWaveLayer"),
            minWaveZMm = if (obj.isNull("minWaveZMm")) null else obj.optDouble("minWaveZMm").takeIf { it.isFinite() },
            maxWaveZMm = if (obj.isNull("maxWaveZMm")) null else obj.optDouble("maxWaveZMm").takeIf { it.isFinite() },
        )
    }
}
