package dev.orcaxr.nativeapp.shell

import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import dev.orcaxr.nativeapp.theme.LocalOrcaTheme
import dev.orcaxr.nativeapp.theme.OrcaThemes
import dev.orcaxr.nativeapp.theme.OrcaTokens

/** One area of the shell's navigation: its name and its icon. */
class ShellDestination(@param:StringRes val label: Int, @param:DrawableRes val icon: Int)

/**
 * Pure-Kotlin helper partitioning destinations into physical left/right halves for Book split:
 * - LTR: `[0, 1, 2] | spacer | [3, 4]` (start 3 on left, end 2 on right).
 * - RTL: `[4, 3] | spacer | [2, 1, 0]` (start 3 on physical right, end 2 on physical left).
 */
internal fun <T> partitionBookBar(destinations: List<T>, isRtl: Boolean): Pair<List<T>, List<T>> {
    if (destinations.size <= 1) return destinations to emptyList()
    val split = (destinations.size + 1) / 2 // 5 -> 3 + 2
    return if (!isRtl) {
        destinations.subList(0, split) to destinations.subList(split, destinations.size)
    } else {
        destinations.subList(split, destinations.size).reversed() to destinations.subList(0, split).reversed()
    }
}

/**
 * Bottom navigation bar for Folded, FlatUnfolded, Book, and Tabletop postures.
 * When [verticalHingeDp] is non-null (Book split), renders a `LayoutDirection.Ltr`
 * `Row(LeftZone, Spacer(hingeWidth), RightZone)` reusing [NavigationRows.arrange]
 * independently per physical half so zero items cross the physical vertical crease.
 */
@Composable
fun ShellBar(
    destinations: List<ShellDestination>,
    selected: Int,
    onSelect: (Int) -> Unit,
    verticalHingeDp: IntRange? = null,
) {
    val isRtl = LocalLayoutDirection.current == LayoutDirection.Rtl
    Surface(color = LocalOrcaTheme.current.chrome, contentColor = MaterialTheme.colorScheme.onSurface) {
        Column {
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            val insetsMod = Modifier
                .windowInsetsPadding(
                    WindowInsets.navigationBars.union(WindowInsets.displayCutout)
                        .only(WindowInsetsSides.Horizontal + WindowInsetsSides.Bottom),
                )
                .selectableGroup()

            if (verticalHingeDp != null && verticalHingeDp.first > 0) {
                val (leftItems, rightItems) = partitionBookBar(destinations, isRtl)
                val hingeWidth = (verticalHingeDp.last - verticalHingeDp.first).coerceAtLeast(ShellLayout.MIN_HINGE_SPACER_DP)
                val parentDirection = LocalLayoutDirection.current
                CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
                    Row(
                        modifier = insetsMod.fillMaxWidth().height(IntrinsicSize.Max),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        CompositionLocalProvider(LocalLayoutDirection provides parentDirection) {
                            NavigationZone(
                                destinations = leftItems,
                                selected = selected,
                                onSelect = onSelect,
                                modifier = Modifier.width(verticalHingeDp.first.dp).fillMaxHeight(),
                            )
                        }
                        Spacer(Modifier.width(hingeWidth.dp))
                        CompositionLocalProvider(LocalLayoutDirection provides parentDirection) {
                            NavigationZone(
                                destinations = rightItems,
                                selected = selected,
                                onSelect = onSelect,
                                modifier = Modifier.weight(1f).fillMaxHeight(),
                            )
                        }
                    }
                }
            } else {
                NavigationZone(
                    destinations = destinations,
                    selected = selected,
                    onSelect = onSelect,
                    modifier = insetsMod.fillMaxWidth(),
                )
            }
        }
    }
}

@Composable
private fun NavigationZone(
    destinations: List<ShellDestination>,
    selected: Int,
    onSelect: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    Layout(
        content = { for (destination in destinations) ShellItem(destination, destination.label == selected, onSelect) },
        modifier = modifier,
    ) { items, constraints ->
        val available = constraints.maxWidth.coerceAtLeast(1)
        val natural = items.map { it.maxIntrinsicWidth(Constraints.Infinity) }
        var next = 0
        val rows = NavigationRows.arrange(natural, available).map { widths ->
            val row = items.subList(next, next + widths.size).also { next += widths.size }
            val height = row.indices.maxOf { row[it].maxIntrinsicHeight(widths[it]) }
            row.indices.map { row[it].measure(Constraints.fixed(widths[it], height)) }
        }
        val contentHeight = rows.sumOf { row -> row.maxOf { it.height } }
        val totalHeight = contentHeight.coerceAtLeast(constraints.minHeight)
        layout(available, totalHeight) {
            var y = (totalHeight - contentHeight) / 2
            for (row in rows) {
                var x = 0
                for (item in row) {
                    item.placeRelative(x, y)
                    x += item.width
                }
                y += row.maxOf { it.height }
            }
        }
    }
}

/**
 * Navigation rail for rigid medium tablets (`600..839 dp`) and `>= 840 dp` non-foldable desktops.
 * Keeps `widthIn(min = 80.dp, max = windowWidth / 3)` expansion so `en-XA` and `2.0x` labels never clip.
 */
@Composable
fun ShellRail(destinations: List<ShellDestination>, selected: Int, onSelect: (Int) -> Unit, modifier: Modifier = Modifier) {
    val widest = (LocalWindowInfo.current.containerDpSize.width.value / 3).coerceAtLeast(RAIL_MIN_DP.toFloat())
    Surface(modifier.fillMaxHeight(), color = LocalOrcaTheme.current.chrome, contentColor = MaterialTheme.colorScheme.onSurface) {
        Row {
            Column(
                Modifier.width(IntrinsicSize.Max).widthIn(min = RAIL_MIN_DP.dp, max = widest.dp).fillMaxHeight()
                    .verticalScroll(rememberScrollState()).selectableGroup().padding(vertical = OrcaTokens.SPACE_SM.dp),
                verticalArrangement = Arrangement.spacedBy(OrcaTokens.SPACE_XS.dp),
            ) {
                for (destination in destinations) ShellItem(destination, destination.label == selected, onSelect, Modifier.fillMaxWidth())
            }
            VerticalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        }
    }
}

/** One area: its icon in the indicator over its name, a tab in its group. */
@Composable
private fun ShellItem(destination: ShellDestination, selected: Boolean, onSelect: (Int) -> Unit, modifier: Modifier = Modifier) {
    val colors = MaterialTheme.colorScheme
    val minTouch = LocalMinimumInteractiveComponentSize.current
    Column(
        modifier
            .widthIn(min = MIN_TOUCH_DP.dp)
            .heightIn(min = minTouch)
            .selectable(selected = selected, onClick = { onSelect(destination.label) }, role = Role.Tab)
            .padding(horizontal = ITEM_PADDING_DP.dp, vertical = OrcaTokens.SPACE_SM.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(OrcaTokens.SPACE_XS.dp),
    ) {
        Box(
            Modifier.widthIn(max = INDICATOR_DP.dp).fillMaxWidth().height(32.dp)
                .background(if (selected) colors.primary else Color.Transparent, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(painterResource(destination.icon), contentDescription = null, tint = if (selected) colors.onPrimary else colors.onSurfaceVariant)
        }
        Text(
            stringResource(destination.label),
            style = OrcaThemes.style(OrcaTokens.type.tab),
            color = if (selected) colors.onSurface else colors.onSurfaceVariant,
            textAlign = TextAlign.Center,
        )
    }
}

private const val RAIL_MIN_DP = 80
private const val MIN_TOUCH_DP = 48
private const val INDICATOR_DP = 64
private const val ITEM_PADDING_DP = 2
