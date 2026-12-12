package dev.orcaxr.nativeapp

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.unit.dp
import dev.orcaxr.nativeapp.theme.LocalOrcaTheme
import dev.orcaxr.nativeapp.theme.OrcaTheme
import dev.orcaxr.nativeapp.theme.OrcaTokens
import dev.orcaxr.nativeapp.ui.studio.StudioCollapsibleCard
import dev.orcaxr.nativeapp.ui.studio.StudioNumericField
import dev.orcaxr.nativeapp.xr.ui.XrSpatialTokens

/**
 * Debug-only harness `Activity` exercising shared studio controls and sibling modal dialogs
 * under Galaxy XR Full Space Mode's forced dark studio theme (`OrcaTheme(dark = true)`) and
 * `58.dp` `LocalMinimumInteractiveComponentSize` floor for automated instrumented checks.
 */
class XrSharedScreenHarnessActivity : ComponentActivity() {
    @Volatile
    internal var observedDarkTheme: Boolean = false

    @Volatile
    internal var observedSurfaceArgb: Int = 0

    @Volatile
    internal var observedMinTouchDp: Float = 0f

    private var showDialog by mutableStateOf(false)
    private var cardExpanded by mutableStateOf(true)
    private var numericValue by mutableStateOf("15")

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            OrcaTheme(dark = true) {
                CompositionLocalProvider(
                    LocalMinimumInteractiveComponentSize provides XrSpatialTokens.MinTouchTarget,
                ) {
                    observedDarkTheme = LocalOrcaTheme.current.dark
                    observedSurfaceArgb = MaterialTheme.colorScheme.background.toArgb()
                    observedMinTouchDp = LocalMinimumInteractiveComponentSize.current.value

                    Surface(
                        modifier = Modifier.fillMaxSize(),
                        color = MaterialTheme.colorScheme.background,
                    ) {
                        Column(
                            modifier = Modifier
                                .fillMaxSize()
                                .padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            StudioCollapsibleCard(
                                title = stringResource(R.string.prepare_printability_title),
                                expanded = cardExpanded,
                                onToggle = { cardExpanded = !cardExpanded },
                                modifier = Modifier.semantics { testTag = "xr-harness-card" },
                            ) {
                                Button(
                                    onClick = { showDialog = true },
                                    modifier = Modifier.semantics { testTag = "xr-harness-primary" },
                                ) {
                                    Text(stringResource(R.string.prepare_slice))
                                }
                                OutlinedButton(
                                    onClick = {},
                                    modifier = Modifier.semantics { testTag = "xr-harness-secondary" },
                                ) {
                                    Text(stringResource(R.string.prepare_printability_check))
                                }
                                StudioNumericField(
                                    label = stringResource(R.string.settings_infill_density),
                                    value = numericValue,
                                    unit = "%",
                                    onCommit = {
                                        numericValue = it
                                        true
                                    },
                                    modifier = Modifier.semantics { testTag = "xr-harness-numeric" },
                                )
                            }
                        }
                        if (showDialog) {
                            AlertDialog(
                                onDismissRequest = { showDialog = false },
                                title = { Text(stringResource(R.string.prepare_slicing_route_title)) },
                                text = { Text(stringResource(R.string.preview_connect_printer_hint)) },
                                confirmButton = {
                                    TextButton(
                                        onClick = { showDialog = false },
                                        modifier = Modifier.semantics { testTag = "xr-harness-dialog-ok" },
                                    ) {
                                        Text(stringResource(R.string.device_confirm))
                                    }
                                },
                            )
                        }
                    }
                }
            }
        }
    }

    internal fun expectedDarkBackgroundArgb(): Int = OrcaTokens.dark.color.bg.toInt()
}
