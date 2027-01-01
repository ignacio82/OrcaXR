package dev.orcaxr.nativeapp.device

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.orcaxr.nativeapp.R
import dev.orcaxr.renderer.LiveTwinCameraMode
import kotlin.math.roundToInt

/**
 * Live 3D Print Twin control panel: status/degradation badges, camera modes,
 * Time Machine layer scrubber, contextual "Pause after layer N", and two-step
 * `PieceCard` routing **Skip Piece** through root-hoisted `DeviceConfirmationDialogs`.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun LiveTwinPanel(
    state: LiveTwinState,
    canPauseAtLayer: Boolean,
    onSelectCameraMode: (LiveTwinCameraMode) -> Unit,
    onScrubLayer: (Int) -> Unit,
    onReturnToLive: () -> Unit,
    onPauseAfterLayer: (Int) -> Unit,
    onSkipPiece: (String) -> Unit,
    onDismissPiece: () -> Unit,
    onCloseLiveTwin: () -> Unit,
    modifier: Modifier = Modifier,
) {
    OutlinedCard(
        modifier = modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.medium,
        colors = CardDefaults.outlinedCardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
        ),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(
                        text = stringResource(R.string.live_twin_title),
                        style = MaterialTheme.typography.titleMedium,
                    )
                    val modeLabel = if (state.timeMachineActive) {
                        "${stringResource(R.string.live_twin_time_machine_badge)} ${state.targetLayer}/${state.totalLayers}"
                    } else {
                        stringResource(R.string.live_twin_live_layer, state.liveLayer, state.totalLayers)
                    }
                    Text(
                        text = "$modeLabel - ${state.trackerState}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                OutlinedButton(
                    onClick = onCloseLiveTwin,
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                ) {
                    Text(stringResource(R.string.live_twin_close))
                }
            }

            if (state.loading) {
                Text(
                    text = stringResource(R.string.live_twin_loading),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.primary,
                )
            }
            if (state.lowerLayersSimplified) {
                Text(
                    text = stringResource(R.string.live_twin_lower_simplified),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (state.preWindowTruncated) {
                Text(
                    text = stringResource(R.string.live_twin_window_truncated),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.tertiary,
                )
            }
            if (state.hasUnknownStopLayerExclusion) {
                Text(
                    text = stringResource(R.string.live_twin_excluded_unknown_stop),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.tertiary,
                )
            }
            state.warning?.let { warn ->
                Text(
                    text = warn,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }

            // Camera mode chips
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                FilterChip(
                    selected = state.cameraMode == LiveTwinCameraMode.FREE,
                    onClick = { onSelectCameraMode(LiveTwinCameraMode.FREE) },
                    label = { Text(stringResource(R.string.live_twin_camera_free)) },
                )
                FilterChip(
                    selected = state.cameraMode == LiveTwinCameraMode.FOLLOW_NOZZLE,
                    onClick = { onSelectCameraMode(LiveTwinCameraMode.FOLLOW_NOZZLE) },
                    label = { Text(stringResource(R.string.live_twin_camera_follow)) },
                )
                FilterChip(
                    selected = state.cameraMode == LiveTwinCameraMode.TOP,
                    onClick = { onSelectCameraMode(LiveTwinCameraMode.TOP) },
                    label = { Text(stringResource(R.string.live_twin_camera_top)) },
                )
            }

            // Time Machine layer scrubber
            val maxLayer = state.totalLayers.coerceAtLeast(1)
            val currentVal = (if (state.timeMachineActive) state.targetLayer else state.liveLayer)
                .coerceIn(1, maxLayer)
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        text = stringResource(R.string.live_twin_time_machine_badge),
                        style = MaterialTheme.typography.labelLarge,
                    )
                    if (state.timeMachineActive) {
                        TextButton(onClick = onReturnToLive) {
                            Text(stringResource(R.string.live_twin_return_live))
                        }
                    }
                }
                if (maxLayer > 1) {
                    Slider(
                        value = currentVal.toFloat(),
                        onValueChange = { raw -> onScrubLayer(raw.roundToInt().coerceIn(1, maxLayer)) },
                        valueRange = 1f..maxLayer.toFloat(),
                    )
                }
                if (state.timeMachineActive && state.targetLayer > state.liveLayer && canPauseAtLayer) {
                    OutlinedButton(
                        onClick = { onPauseAfterLayer(state.targetLayer) },
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                    ) {
                        Text(stringResource(R.string.live_twin_pause_after_layer, state.targetLayer.toString()))
                    }
                }
            }

            // Step 1/2 Tap-to-Exclude PieceCard
            state.selectedPiece?.let { piece ->
                OutlinedCard(
                    modifier = Modifier.fillMaxWidth(),
                    colors = CardDefaults.outlinedCardColors(
                        containerColor = MaterialTheme.colorScheme.surfaceContainer,
                    ),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(piece.name, style = MaterialTheme.typography.titleSmall)
                            if (piece.excluded) {
                                Text(
                                    text = if (piece.stopLayer > 0) {
                                        stringResource(R.string.live_twin_piece_excluded_at, piece.stopLayer)
                                    } else {
                                        stringResource(R.string.live_twin_excluded_unknown_stop)
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            if (!piece.excluded) {
                                Button(
                                    onClick = { onSkipPiece(piece.name) },
                                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                                ) {
                                    Text(stringResource(R.string.live_twin_skip_piece))
                                }
                            }
                            TextButton(onClick = onDismissPiece) {
                                Text(stringResource(R.string.device_dismiss))
                            }
                        }
                    }
                }
            }
        }
    }
}
