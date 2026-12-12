package dev.orcaxr.nativeapp.ui.studio

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.orcaxr.nativeapp.theme.LocalOrcaTheme
import dev.orcaxr.nativeapp.theme.OrcaThemes

enum class StudioBadgeTone {
    Neutral,
    Accent,
    Ok,
    Warn,
    Danger,
}

/** Compact tonal status pill (`Optimal`, `3 overrides`, printer status). */
@Composable
fun StudioBadge(
    text: String,
    tone: StudioBadgeTone = StudioBadgeTone.Neutral,
    modifier: Modifier = Modifier,
) {
    val c = LocalOrcaTheme.current.tokens.color
    val (bg, fg) = when (tone) {
        StudioBadgeTone.Neutral -> Color(c.surface) to Color(c.textMuted)
        StudioBadgeTone.Accent -> Color(c.selection) to Color(c.text)
        StudioBadgeTone.Ok -> Color(c.selection) to Color(c.ok)
        StudioBadgeTone.Warn -> Color(c.warnSurface) to Color(c.warn)
        StudioBadgeTone.Danger -> Color(c.dangerSurface) to Color(c.danger)
    }
    Surface(
        modifier = modifier,
        shape = MaterialTheme.shapes.extraSmall,
        color = bg,
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelSmall,
            color = fg,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
        )
    }
}

/** Tabular `JetBrains Mono` telemetry row (`2h 14m · 42g · $1.40`, nozzle/bed temps). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun StudioMetricStrip(
    items: List<Pair<String, String>>,
    modifier: Modifier = Modifier,
) {
    if (items.isEmpty()) return
    val c = LocalOrcaTheme.current.tokens.color
    FlowRow(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        for ((label, value) in items) {
            Surface(
                shape = MaterialTheme.shapes.small,
                color = Color(c.bgSunken),
            ) {
                Column(
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                    verticalArrangement = Arrangement.spacedBy(1.dp),
                ) {
                    Text(
                        text = label,
                        style = OrcaThemes.compactLabelStyle,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = value,
                        style = OrcaThemes.numericStyle,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}
