package dev.orcaxr.nativeapp.prepare

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.orcaxr.core.PresetOption
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.project.ProfilesView
import dev.orcaxr.nativeapp.ui.studio.StudioCollapsibleCard
import dev.orcaxr.nativeapp.ui.studio.StudioSelectRow

/**
 * Compact profile pickers (`Printer`, `Process`, and per-head `Filament` rows) inside a
 * single [StudioCollapsibleCard] using [StudioSelectRow] + [DropdownMenu] across all widths,
 * cutting 4-head Snapmaker U1 height from `~424 dp` to `~260 dp` while keeping Android's
 * `"Pop-Up Window"` dropdown focus behavior.
 */
@Composable
fun ProfilePickers(
    profiles: ProfilesView,
    enabled: Boolean,
    onMachine: (String) -> Unit,
    onProcess: (String) -> Unit,
    onFilament: (Int, String) -> Unit,
    modifier: Modifier = Modifier,
    paneWidthDp: Int = 360,
) {
    var expanded by rememberSaveable { mutableStateOf(true) }
    val machineName = profiles.machines.firstOrNull { it.id == profiles.machine }?.label
        ?: stringResource(R.string.prepare_own_settings)

    StudioCollapsibleCard(
        title = stringResource(R.string.prepare_printer),
        expanded = expanded,
        onToggle = { expanded = !expanded },
        subtitle = machineName,
        paneWidthDp = paneWidthDp,
        modifier = modifier,
    ) {
        profiles.failure?.let {
            Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
            return@StudioCollapsibleCard
        }
        if (!profiles.ready) return@StudioCollapsibleCard
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Picker(stringResource(R.string.prepare_printer), profiles.machines, profiles.machine, enabled, onMachine)
            Picker(stringResource(R.string.prepare_process), profiles.processes, profiles.process, enabled, onProcess)
            if (profiles.extruders <= 1) {
                Picker(stringResource(R.string.prepare_filament), profiles.filaments, profiles.heads.firstOrNull(), enabled) {
                    onFilament(0, it)
                }
            } else {
                for (index in 0 until profiles.extruders) {
                    Picker(
                        stringResource(R.string.prepare_head_filament, (index + 1).toString()),
                        profiles.filaments,
                        profiles.heads.getOrNull(index),
                        enabled,
                    ) { onFilament(index, it) }
                }
            }
            for (index in profiles.extruders.coerceAtLeast(1) until profiles.heads.size) {
                Picker(
                    stringResource(R.string.prepare_palette_filament, (index + 1).toString()),
                    profiles.filaments,
                    profiles.heads[index],
                    enabled,
                ) { onFilament(index, it) }
            }
            for (message in profiles.status) {
                Text(
                    message,
                    style = MaterialTheme.typography.bodySmall,
                    color = if (profiles.warning) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun Picker(
    label: String,
    options: List<PresetOption>,
    selected: String?,
    enabled: Boolean,
    onChoose: (String) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    val minTouch = LocalMinimumInteractiveComponentSize.current
    val usable = enabled && options.isNotEmpty()
    val shown = when {
        options.isEmpty() -> stringResource(R.string.prepare_no_presets)
        else -> options.firstOrNull { it.id == selected }?.label ?: stringResource(R.string.prepare_own_settings)
    }
    Box(Modifier.fillMaxWidth()) {
        StudioSelectRow(
            label = label,
            value = shown,
            enabled = usable,
            onClick = { open = true },
        )
        DropdownMenu(
            expanded = open && usable,
            onDismissRequest = { open = false },
        ) {
            for (option in options) {
                DropdownMenuItem(
                    text = { Text(option.label) },
                    modifier = Modifier.heightIn(min = minTouch),
                    onClick = {
                        open = false
                        if (option.id != selected) onChoose(option.id)
                    },
                )
            }
        }
    }
}
