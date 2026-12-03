package dev.orcaxr.nativeapp.device

import android.content.Context
import android.text.format.DateFormat
import dev.orcaxr.nativeapp.R
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale
import kotlin.math.roundToLong

/**
 * Wall-clock estimated print finish time formatter matching Web's `PrintFinishTime.ts`.
 *
 * Computes a local wall-clock finish label (e.g. `2:35 PM`, `14:35`, `Tomorrow 8:12 AM`,
 * or `Dec 5, 8:12 AM`) once a print is actively running (`state == "printing"`), has passed
 * 60 seconds and 1% progress, and is not stale. Hides the estimate while paused, idle,
 * terminal, or early in the print.
 */
object PrintFinishTime {
    const val MIN_ELAPSED_SECONDS = 60.0
    const val MIN_PROGRESS = 0.01
    const val MAX_REMAINING_SECONDS = 30.0 * 24.0 * 3600.0

    data class Input(
        val isPrinting: Boolean,
        val progress: Double?,
        val printDurationS: Double?,
        val estimatedRemainingS: Double? = null,
        val stale: Boolean = false,
        val nowMs: Long = System.currentTimeMillis(),
    )

    data class Computed(
        val finishEpochMs: Long,
        val remainingS: Double,
    )

    fun computeFinishEpochMs(input: Input): Computed? {
        if (input.stale || !input.isPrinting) return null
        val elapsed = input.printDurationS ?: return null
        val progress = input.progress ?: return null
        if (!elapsed.isFinite() || elapsed < MIN_ELAPSED_SECONDS) return null
        if (!progress.isFinite() || progress < MIN_PROGRESS || progress >= 1.0) return null

        val remaining = input.estimatedRemainingS
            ?.takeIf { it.isFinite() && it > 0.0 }
            ?: ((elapsed * (1.0 - progress)) / progress)

        if (!remaining.isFinite() || remaining <= 0.0 || remaining > MAX_REMAINING_SECONDS) {
            return null
        }

        val finishMs = input.nowMs + (remaining * 1000.0).roundToLong()
        return Computed(finishEpochMs = finishMs, remainingS = remaining)
    }

    fun format(
        input: Input,
        is24Hour: Boolean,
        tomorrowLabel: String,
        zoneId: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault(),
    ): String? {
        val computed = computeFinishEpochMs(input) ?: return null
        val nowZoned = Instant.ofEpochMilli(input.nowMs).atZone(zoneId)
        val finishZoned = Instant.ofEpochMilli(computed.finishEpochMs).atZone(zoneId)

        val timePattern = if (is24Hour) "HH:mm" else "h:mm a"
        val timeText = DateTimeFormatter.ofPattern(timePattern, locale).format(finishZoned)
        val dayDiff = ChronoUnit.DAYS.between(nowZoned.toLocalDate(), finishZoned.toLocalDate())

        return when {
            dayDiff <= 0L -> timeText
            dayDiff == 1L -> "$tomorrowLabel $timeText"
            else -> {
                val dateText = DateTimeFormatter.ofPattern("MMM d", locale).format(finishZoned)
                "$dateText, $timeText"
            }
        }
    }

    fun formatForDevice(context: Context, input: Input): String? = format(
        input = input,
        is24Hour = DateFormat.is24HourFormat(context),
        zoneId = ZoneId.systemDefault(),
        locale = Locale.getDefault(),
        tomorrowLabel = context.getString(R.string.print_finish_tomorrow),
    )
}
