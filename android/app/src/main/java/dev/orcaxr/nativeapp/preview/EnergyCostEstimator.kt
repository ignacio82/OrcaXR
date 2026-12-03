package dev.orcaxr.nativeapp.preview

import java.util.Locale
import kotlin.math.floor

/**
 * Pure JVM print electrical energy and cost estimator matching Web's `EnergyCostEstimator.ts`.
 *
 * Operates strictly on verified G-code duration (`GcodeArtifactSummary.estimatedSeconds`)
 * and device-local wattage/rate assumptions without substituting defaults for missing inputs.
 */
const val MAX_ENERGY_WATTS = 10_000.0
const val MAX_COST_PER_KWH = 1_000.0

data class EnergyCostPreferencesData(
    val averageWatts: Double? = null,
    val costPerKwh: Double? = null,
    val currencyCode: String? = null,
)

data class EnergyWattagePreset(
    val id: String,
    val label: String,
    val averageWatts: Double,
)

data class EnergyCostEstimate(
    val assumedWatts: Double?,
    val energyKwh: Double?,
    val energyCost: Double?,
    val currencyCode: String?,
)

object EnergyCostEstimator {
    private val CURRENCY_PATTERN = Regex("^[!-~]{1,8}$")

    val PRESETS: List<EnergyWattagePreset> = listOf(
        EnergyWattagePreset(id = "snapmaker-u1", label = "Snapmaker U1", averageWatts = 180.0),
        EnergyWattagePreset(id = "elegoo-centauri-carbon", label = "Elegoo Centauri Carbon", averageWatts = 160.0),
    )

    fun sanitize(raw: EnergyCostPreferencesData): EnergyCostPreferencesData = EnergyCostPreferencesData(
        averageWatts = sanitizePositiveFinite(raw.averageWatts, MAX_ENERGY_WATTS),
        costPerKwh = sanitizePositiveFinite(raw.costPerKwh, MAX_COST_PER_KWH),
        currencyCode = sanitizeCurrencyCode(raw.currencyCode),
    )

    fun compute(durationSeconds: Double?, prefs: EnergyCostPreferencesData): EnergyCostEstimate {
        val safe = sanitize(prefs)
        val assumedWatts = safe.averageWatts
        if (durationSeconds == null || !durationSeconds.isFinite() || durationSeconds < 0.0 || assumedWatts == null) {
            return EnergyCostEstimate(
                assumedWatts = assumedWatts,
                energyKwh = null,
                energyCost = null,
                currencyCode = null,
            )
        }
        val energyKwh = (durationSeconds / 3600.0) * (assumedWatts / 1000.0)
        val hasRate = safe.costPerKwh != null && safe.currencyCode != null
        val energyCost = if (hasRate) energyKwh * safe.costPerKwh!! else null
        return EnergyCostEstimate(
            assumedWatts = assumedWatts,
            energyKwh = energyKwh,
            energyCost = energyCost,
            currencyCode = if (hasRate) safe.currencyCode else null,
        )
    }

    fun formatWatts(watts: Double): String =
        if (floor(watts) == watts) watts.toLong().toString() else String.format(Locale.US, "%.1f", watts)

    fun format(estimate: EnergyCostEstimate): String? {
        val kwh = estimate.energyKwh ?: return null
        val watts = estimate.assumedWatts ?: return null
        val kwhText = String.format(Locale.US, "%.2f kWh", kwh)
        val wattsText = formatWatts(watts)
        val cost = estimate.energyCost
        val currency = estimate.currencyCode
        return if (cost != null && currency != null) {
            String.format(Locale.US, "Est. %s · %.2f %s (@ %s W)", kwhText, cost, currency, wattsText)
        } else {
            "Est. $kwhText (@ $wattsText W)"
        }
    }

    private fun sanitizePositiveFinite(value: Double?, max: Double): Double? =
        if (value != null && value.isFinite() && value > 0.0 && value <= max) value else null

    private fun sanitizeCurrencyCode(value: String?): String? {
        val trimmed = value?.trim() ?: return null
        return if (CURRENCY_PATTERN.matches(trimmed)) trimmed else null
    }
}
