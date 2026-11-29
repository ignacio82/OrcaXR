package dev.orcaxr.nativeapp.xr.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Card
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.device.CameraTab
import dev.orcaxr.nativeapp.device.Connection
import dev.orcaxr.nativeapp.device.DeviceConfirmationDialogs
import dev.orcaxr.nativeapp.device.DeviceModel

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
    renderConfirmationDialogs: Boolean = true,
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

            Column(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (state.activeId == null) {
                    Text(
                        text = stringResource(R.string.xr_printer_monitor_no_printer),
                        style = MaterialTheme.typography.bodyMedium,
                        color = XrSpatialTokens.ColorTextMuted,
                    )
                } else {
                    if (state.connected) {
                        CameraTab(model)
                    }
                    Connection(state, model)
                }
                model.message?.let { message ->
                    Card(Modifier.fillMaxWidth()) {
                        Row(
                            Modifier.padding(12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = message,
                                style = MaterialTheme.typography.bodySmall,
                                modifier = Modifier.weight(1f),
                            )
                            TextButton(onClick = model::dismissMessage) {
                                Text(stringResource(R.string.device_dismiss))
                            }
                        }
                    }
                }
            }
        }
    }

    if (renderConfirmationDialogs) {
        DeviceConfirmationDialogs(model, state)
    }
}
