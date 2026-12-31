package dev.orcaxr.nativeapp.device

import dev.orcaxr.nativeapp.send.PrinterMonitorTelemetry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

class PrintFinishTimeTest {
    // 2026-12-03T18:00:00Z = 1:00 PM EST (America/New_York, UTC-5)
    private val baseMs = Instant.parse("2026-12-03T18:00:00Z").toEpochMilli()
    private val nyZone = ZoneId.of("America/New_York")

    @Test
    fun formatsSameDayIn12And24HourClocks() {
        val input = PrintFinishTime.Input(
            isPrinting = true,
            progress = 0.25,
            printDurationS = 1800.0, // 30m elapsed -> 90m left (1:00 PM -> 2:30 PM)
            nowMs = baseMs,
        )
        assertEquals(
            "2:30 PM",
            PrintFinishTime.format(input, is24Hour = false, tomorrowLabel = "Tomorrow", zoneId = nyZone, locale = Locale.US),
        )
        assertEquals(
            "14:30",
            PrintFinishTime.format(input, is24Hour = true, tomorrowLabel = "Tomorrow", zoneId = nyZone, locale = Locale.UK),
        )
    }

    @Test
    fun formatsTomorrowRollover() {
        val input = PrintFinishTime.Input(
            isPrinting = true,
            progress = 0.10,
            printDurationS = 7200.0, // 2h elapsed -> 18h left (1:00 PM -> Tomorrow 7:00 AM)
            nowMs = baseMs,
        )
        assertEquals(
            "Tomorrow 7:00 AM",
            PrintFinishTime.format(input, is24Hour = false, tomorrowLabel = "Tomorrow", zoneId = nyZone, locale = Locale.US),
        )
        assertEquals(
            "Tomorrow 07:00",
            PrintFinishTime.format(input, is24Hour = true, tomorrowLabel = "Tomorrow", zoneId = nyZone, locale = Locale.UK),
        )
    }

    @Test
    fun formatsMultiDayFutureDate() {
        val input = PrintFinishTime.Input(
            isPrinting = true,
            progress = 0.05,
            printDurationS = 9000.0, // 2.5h elapsed -> 47.5h left (Dec 3 1:00 PM -> Dec 5 12:30 PM)
            nowMs = baseMs,
        )
        assertEquals(
            "Dec 5, 12:30 PM",
            PrintFinishTime.format(input, is24Hour = false, tomorrowLabel = "Tomorrow", zoneId = nyZone, locale = Locale.US),
        )
    }

    @Test
    fun hidesWhenPausedStaleTerminalOrUnderGates() {
        assertNull(
            PrintFinishTime.format(
                PrintFinishTime.Input(isPrinting = false, progress = 0.5, printDurationS = 600.0, nowMs = baseMs),
                is24Hour = true,
                tomorrowLabel = "Tomorrow",
                zoneId = nyZone,
            ),
        )
        assertNull(
            PrintFinishTime.format(
                PrintFinishTime.Input(isPrinting = true, progress = 0.5, printDurationS = 600.0, stale = true, nowMs = baseMs),
                is24Hour = true,
                tomorrowLabel = "Tomorrow",
                zoneId = nyZone,
            ),
        )
        assertNull(
            PrintFinishTime.format(
                PrintFinishTime.Input(isPrinting = true, progress = 0.5, printDurationS = 59.0, nowMs = baseMs),
                is24Hour = true,
                tomorrowLabel = "Tomorrow",
                zoneId = nyZone,
            ),
        )
        assertNull(
            PrintFinishTime.format(
                PrintFinishTime.Input(isPrinting = true, progress = 0.009, printDurationS = 120.0, nowMs = baseMs),
                is24Hour = true,
                tomorrowLabel = "Tomorrow",
                zoneId = nyZone,
            ),
        )
    }

    @Test
    fun activePrintTelemetryFormatsFinishTimeAndHidesWhenPaused() {
        val printing = PrinterMonitorTelemetry(
            state = "printing",
            filename = "benchy.gcode",
            progressPercent = 25,
            currentLayer = 10,
            totalLayers = 40,
            nozzleC = 215.0,
            nozzleTargetC = 215.0,
            bedC = 60.0,
            bedTargetC = 60.0,
            printDurationS = 1800.0,
            estimatedRemainingS = 5400L,
            message = null,
            fetchedAtMs = baseMs,
        )
        assertEquals(
            "2:30 PM",
            printing.formatFinishTime(is24Hour = false, tomorrowLabel = "Tomorrow", zoneId = nyZone, locale = Locale.US),
        )
        assertNull(
            printing.copy(state = "paused").formatFinishTime(is24Hour = false, tomorrowLabel = "Tomorrow", zoneId = nyZone, locale = Locale.US),
        )
    }
}
