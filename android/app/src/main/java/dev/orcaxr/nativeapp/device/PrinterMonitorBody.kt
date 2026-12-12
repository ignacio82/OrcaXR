package dev.orcaxr.nativeapp.device

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.orcaxr.nativeapp.R

/**
 * Shared scrollable printer monitor body reused by both Android XR Full Space
 * (`SpatialPrinterMonitor`) and 2D/Foldable (`WorkspacePrinterDrawer`).
 *
 * Confirmation dialogs are hosted once at `MainActivity` root beside `SendDialog`,
 * so this composable never mounts `DeviceConfirmationDialogs` directly.
 */
@Composable
fun PrinterMonitorBody(
    model: DeviceModel,
    state: DeviceState,
    modifier: Modifier = Modifier,
    emptyTextColor: Color = MaterialTheme.colorScheme.onSurfaceVariant,
) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (state.activeId == null) {
            Text(
                text = stringResource(R.string.xr_printer_monitor_no_printer),
                style = MaterialTheme.typography.bodyMedium,
                color = emptyTextColor,
            )
        } else {
            if (state.connected) {
                CameraTab(model)
            }
            Connection(state, model)
        }
        model.message?.let { message ->
            OutlinedCard(
                modifier = Modifier.fillMaxWidth(),
                shape = MaterialTheme.shapes.medium,
                colors = CardDefaults.outlinedCardColors(
                    containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                ),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            ) {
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
