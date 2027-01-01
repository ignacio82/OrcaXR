package dev.orcaxr.nativeapp.xr.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.device.DeviceModel
import dev.orcaxr.nativeapp.device.PrinterMonitorBody

/** Default and bounded spatial dimensions for the floating XR Printer Monitor panel. */
object SpatialPrinterMonitorLayout {
    val DefaultWidth = 440.dp
    val DefaultHeight = 520.dp
    val MinWidth = 340.dp
    val MinHeight = 420.dp
    val MaxWidth = 640.dp
    val MaxHeight = 760.dp
}

/**
 * Floating 3D Spatial Printer Monitor panel for Android XR Full Space.
 *
 * Keeps live downsampled camera frames, Moonraker telemetry, and Pause/Resume/Cancel
 * controls visible beside the plate while working in Workspace, Prepare, or Preview.
 */
@Composable
fun SpatialPrinterMonitor(
    model: DeviceModel,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
    isPinned: Boolean = false,
    onTogglePin: () -> Unit = {},
) {
    val state = model.state
    val activePrinter = state.printers.firstOrNull { it.id == state.activeId }

    Surface(
        modifier = modifier
            .fillMaxSize()
            .spatialPanel(strong = true),
        color = Color.Transparent,
        shape = RoundedCornerShape(XrSpatialTokens.CornerRadiusParent),
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(XrSpatialTokens.PanelPadding),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = stringResource(R.string.xr_printer_monitor_title),
                        style = MaterialTheme.typography.titleMedium,
                        color = XrSpatialTokens.ColorText,
                        modifier = Modifier.semantics { heading() },
                    )
                    activePrinter?.let { printer ->
                        Text(
                            text = printer.name,
                            style = MaterialTheme.typography.bodySmall,
                            color = XrSpatialTokens.ColorMintBright,
                        )
                    }
                }
                Row(
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    IconButton(
                        onClick = { model.toggleFollowPrint(useBackgroundFgs = false) },
                        enabled = state.connected && !state.demoMode,
                        modifier = Modifier.size(XrSpatialTokens.MinTouchTarget),
                    ) {
                        Icon(
                            painter = painterResource(R.drawable.ic_symbol_notifications_active),
                            contentDescription = stringResource(R.string.action_printer_toggle_follow),
                            tint = if (state.followingPrint) XrSpatialTokens.ColorMint else XrSpatialTokens.ColorTextMuted,
                        )
                    }
                    IconButton(
                        onClick = onTogglePin,
                        modifier = Modifier.size(XrSpatialTokens.MinTouchTarget),
                    ) {
                        Icon(
                            painter = painterResource(
                                if (isPinned) R.drawable.ic_symbol_commit else R.drawable.ic_symbol_crop_free,
                            ),
                            contentDescription = stringResource(
                                if (isPinned) R.string.xr_action_unpin else R.string.xr_action_pin,
                            ),
                            tint = if (isPinned) XrSpatialTokens.ColorMint else XrSpatialTokens.ColorTextMuted,
                        )
                    }
                    IconButton(
                        onClick = onClose,
                        modifier = Modifier.size(XrSpatialTokens.MinTouchTarget),
                    ) {
                        Icon(
                            painter = painterResource(R.drawable.ic_symbol_disabled_by_default),
                            contentDescription = stringResource(R.string.xr_printer_monitor_close),
                            tint = XrSpatialTokens.ColorTextMuted,
                        )
                    }
                }
            }

            if (state.demoMode) {
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    color = MaterialTheme.colorScheme.tertiaryContainer,
                    shape = RoundedCornerShape(10.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = stringResource(R.string.demo_mode_banner),
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.onTertiaryContainer,
                        )
                        androidx.compose.material3.FilledTonalButton(onClick = { model.exitDemoMode() }) {
                            Text(stringResource(R.string.demo_mode_exit))
                        }
                    }
                }
            }

            CompositionLocalProvider(LocalMinimumInteractiveComponentSize provides 58.dp) {
                PrinterMonitorBody(
                    model = model,
                    state = state,
                    modifier = Modifier.weight(1f),
                    emptyTextColor = XrSpatialTokens.ColorTextMuted,
                )
            }
        }
    }
}
