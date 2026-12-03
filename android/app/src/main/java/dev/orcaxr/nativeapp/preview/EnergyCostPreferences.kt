package dev.orcaxr.nativeapp.preview

import android.content.Context

/**
 * Device-local storage for print energy estimation assumptions (`averageWatts`,
 * `costPerKwh`, `currencyCode`), stored strictly outside `ProjectState`, `semanticHash`,
 * `PrinterDirectory`, and slice sidecars.
 */
class EnergyCostPreferences(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun load(): EnergyCostPreferencesData {
        val watts = readDouble(KEY_AVERAGE_WATTS)
        val rate = readDouble(KEY_COST_PER_KWH)
        val currency = prefs.getString(KEY_CURRENCY_CODE, null)
        return EnergyCostEstimator.sanitize(
            EnergyCostPreferencesData(
                averageWatts = watts,
                costPerKwh = rate,
                currencyCode = currency,
            ),
        )
    }

    fun save(raw: EnergyCostPreferencesData): EnergyCostPreferencesData {
        val sanitized = EnergyCostEstimator.sanitize(raw)
        val editor = prefs.edit()
        if (sanitized.averageWatts == null) {
            editor.remove(KEY_AVERAGE_WATTS)
        } else {
            editor.putString(KEY_AVERAGE_WATTS, sanitized.averageWatts.toString())
        }
        if (sanitized.costPerKwh == null) {
            editor.remove(KEY_COST_PER_KWH)
        } else {
            editor.putString(KEY_COST_PER_KWH, sanitized.costPerKwh.toString())
        }
        if (sanitized.currencyCode == null) {
            editor.remove(KEY_CURRENCY_CODE)
        } else {
            editor.putString(KEY_CURRENCY_CODE, sanitized.currencyCode)
        }
        editor.apply()
        return sanitized
    }

    fun clear(): EnergyCostPreferencesData = save(EnergyCostPreferencesData())

    private fun readDouble(key: String): Double? = prefs.getString(key, null)?.toDoubleOrNull()

    private companion object {
        private const val PREFS_NAME = "orcaxr_energy_cost"
        private const val KEY_AVERAGE_WATTS = "average_watts"
        private const val KEY_COST_PER_KWH = "cost_per_kwh"
        private const val KEY_CURRENCY_CODE = "currency_code"
    }
}
