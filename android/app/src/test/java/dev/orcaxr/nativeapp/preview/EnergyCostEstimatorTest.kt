package dev.orcaxr.nativeapp.preview

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class EnergyCostEstimatorTest {
    @Test
    fun computesValidKwhAndCostMatchingWeb() {
        val prefs = EnergyCostPreferencesData(averageWatts = 180.0, costPerKwh = 0.18, currencyCode = "USD")
        val est = EnergyCostEstimator.compute(durationSeconds = 9000.0, prefs = prefs)
        assertEquals(180.0, est.assumedWatts!!, 1e-9)
        assertEquals(0.45, est.energyKwh!!, 1e-9)
        assertEquals(0.081, est.energyCost!!, 1e-9)
        assertEquals("USD", est.currencyCode)
        assertEquals("Est. 0.45 kWh · 0.08 USD (@ 180 W)", EnergyCostEstimator.format(est))
    }

    @Test
    fun zeroDurationYieldsZeroKwh() {
        val prefs = EnergyCostPreferencesData(averageWatts = 180.0, costPerKwh = 0.18, currencyCode = "USD")
        val est = EnergyCostEstimator.compute(durationSeconds = 0.0, prefs = prefs)
        assertEquals(0.0, est.energyKwh!!, 1e-9)
        assertEquals(0.0, est.energyCost!!, 1e-9)
        assertEquals("Est. 0.00 kWh · 0.00 USD (@ 180 W)", EnergyCostEstimator.format(est))
    }

    @Test
    fun negativeNonFiniteOrNullDurationReturnsNull() {
        val prefs = EnergyCostPreferencesData(averageWatts = 180.0, costPerKwh = 0.18, currencyCode = "USD")
        for (bad in listOf(-1.0, Double.NaN, Double.POSITIVE_INFINITY, Double.NEGATIVE_INFINITY, null)) {
            val est = EnergyCostEstimator.compute(durationSeconds = bad, prefs = prefs)
            assertNull(est.energyKwh)
            assertNull(est.energyCost)
            assertNull(EnergyCostEstimator.format(est))
        }
    }

    @Test
    fun missingRateOrCurrencyOmitsCostWithoutInventingFallback() {
        val noRate = EnergyCostEstimator.compute(
            durationSeconds = 3600.0,
            prefs = EnergyCostPreferencesData(averageWatts = 160.0, costPerKwh = null, currencyCode = "EUR"),
        )
        assertEquals(0.16, noRate.energyKwh!!, 1e-9)
        assertNull(noRate.energyCost)
        assertNull(noRate.currencyCode)
        assertEquals("Est. 0.16 kWh (@ 160 W)", EnergyCostEstimator.format(noRate))

        val noCurrency = EnergyCostEstimator.compute(
            durationSeconds = 3600.0,
            prefs = EnergyCostPreferencesData(averageWatts = 160.0, costPerKwh = 0.25, currencyCode = "   "),
        )
        assertEquals(0.16, noCurrency.energyKwh!!, 1e-9)
        assertNull(noCurrency.energyCost)
        assertNull(noCurrency.currencyCode)
        assertEquals("Est. 0.16 kWh (@ 160 W)", EnergyCostEstimator.format(noCurrency))
    }

    @Test
    fun sanitizeRejectsInvalidBoundsAndMissingWattageReturnsNull() {
        val invalid = EnergyCostEstimator.sanitize(
            EnergyCostPreferencesData(averageWatts = -10.0, costPerKwh = Double.POSITIVE_INFINITY, currencyCode = "USD EUR"),
        )
        assertNull(invalid.averageWatts)
        assertNull(invalid.costPerKwh)
        assertNull(invalid.currencyCode)

        val est = EnergyCostEstimator.compute(durationSeconds = 3600.0, prefs = invalid)
        assertNull(est.assumedWatts)
        assertNull(est.energyKwh)
        assertNull(EnergyCostEstimator.format(est))
    }

    @Test
    fun referencePresetsMatchExpectedMachines() {
        assertEquals(
            listOf("snapmaker-u1" to 180.0, "elegoo-centauri-carbon" to 160.0),
            EnergyCostEstimator.PRESETS.map { it.id to it.averageWatts },
        )
    }
}
