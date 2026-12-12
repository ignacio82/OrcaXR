package dev.orcaxr.nativeapp.ui.studio

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.orcaxr.nativeapp.theme.LocalOrcaTheme

/** Derives card inner padding from XR touch floor (`>= 58 dp`) or wide panes (`>= 420 dp`). */
@Composable
fun studioCardPadding(paneWidthDp: Int = 360): Dp {
    val minTouch = LocalMinimumInteractiveComponentSize.current
    return if (minTouch >= 58.dp || paneWidthDp >= 420) 16.dp else 12.dp
}

/**
 * Compact tonal collapsible card (`bgCard` fill + `1 dp` `stroke` border, `10 dp` radius).
 * Uses `FlowRow` in its header so long localized titles, badges, and trailing actions wrap
 * cleanly instead of crushing into single-character vertical columns down to `245 dp` / `2.0x`.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun StudioCollapsibleCard(
    title: String,
    expanded: Boolean,
    onToggle: () -> Unit,
    modifier: Modifier = Modifier,
    badge: String? = null,
    badgeTone: StudioBadgeTone = StudioBadgeTone.Neutral,
    paneWidthDp: Int = 360,
    subtitle: String? = null,
    trailingHeader: (@Composable () -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val tokens = LocalOrcaTheme.current.tokens.color
    val pad = studioCardPadding(paneWidthDp)
    val minTouch = LocalMinimumInteractiveComponentSize.current

    OutlinedCard(
        modifier = modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.medium,
        colors = CardDefaults.outlinedCardColors(containerColor = Color(tokens.bgCard)),
        border = BorderStroke(1.dp, Color(tokens.stroke)),
    ) {
        Column(
            modifier = Modifier.padding(pad),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            FlowRow(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = minTouch)
                    .clickable(role = Role.Button, onClick = onToggle),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterVertically),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = if (expanded) "▾" else "▸",
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(
                        text = title,
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.semantics { heading() },
                    )
                    if (!badge.isNullOrBlank()) {
                        StudioBadge(text = badge, tone = badgeTone)
                    }
                }
                if (trailingHeader != null) {
                    trailingHeader()
                }
            }
            if (!subtitle.isNullOrBlank() && !expanded) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            AnimatedVisibility(visible = expanded) {
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                    content = content,
                )
            }
        }
    }
}
