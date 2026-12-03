package dev.orcaxr.nativeapp.device

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.orcaxr.nativeapp.R

/**
 * Floating trailing-edge Workspace Printer Drawer for Android 2D and Foldable windows.
 *
 * Composed inside the existing work `Box` so opening or closing the drawer never
 * reparents `Work(...)`, `FilamentScene`, or `PreviewScreen`. Delegates live camera,
 * telemetry, Pause/Resume/Cancel, and Klipper `EXCLUDE_OBJECT` controls to [PrinterMonitorBody].
 */
@Composable
fun WorkspacePrinterDrawer(
    model: DeviceModel,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val state = model.state
    val activePrinter = state.printers.firstOrNull { it.id == state.activeId }

    Surface(
        modifier = modifier.widthIn(min = 280.dp, max = 400.dp),
        shape = RoundedCornerShape(16.dp),
        tonalElevation = 6.dp,
        shadowElevation = 8.dp,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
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
                        modifier = Modifier.semantics { heading() },
                    )
                    activePrinter?.let { printer ->
                        Text(
                            text = printer.name,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.primary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                IconButton(
                    onClick = onClose,
                    modifier = Modifier.size(48.dp),
                ) {
                    Icon(
                        painter = painterResource(R.drawable.ic_symbol_disabled_by_default),
                        contentDescription = stringResource(R.string.xr_printer_monitor_close),
                    )
                }
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            PrinterMonitorBody(
                model = model,
                state = state,
                modifier = Modifier.weight(1f, fill = false),
            )
        }
    }
}
