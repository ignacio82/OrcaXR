package dev.orcaxr.nativeapp.project

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.mcp.tools.ModelingTools

/**
 * Manual confirmation modal (2D Compose & Android XR spatial overlay) presented whenever
 * an MCP tool invokes `conflict_policy: "request_override"` on a parametric object with
 * manual facet paint or downstream mesh edits.
 *
 * Shows the exact edits that would be discarded and offers three explicit human actions:
 * "Overwrite", "Fork as New Object", and "Cancel".
 */
@Composable
fun ParametricOverrideDialog(
    pending: ModelingTools.PendingOverrideConfirmation,
    onOverwrite: () -> Unit,
    onForkNewObject: () -> Unit,
    onCancel: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onCancel,
        title = {
            Text(
                text = stringResource(R.string.parametric_override_title),
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
            )
        },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    text = stringResource(R.string.parametric_override_detail, pending.objectName),
                    style = MaterialTheme.typography.bodyMedium,
                )
                if (pending.conflict.paintedChannels.isNotEmpty()) {
                    Text(
                        text = "• " + stringResource(
                            R.string.parametric_override_painted_channels,
                            pending.conflict.paintedChannels.joinToString(", "),
                            pending.conflict.paintedTriangleCount.toString(),
                        ),
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.Medium,
                    )
                }
                if (pending.conflict.modifiedBodyTags.isNotEmpty()) {
                    Text(
                        text = "• " + stringResource(
                            R.string.parametric_override_modified_bodies,
                            pending.conflict.modifiedBodyTags.joinToString(", "),
                        ),
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.Medium,
                    )
                }
                if (pending.conflict.addedNonParametricVolumes.isNotEmpty()) {
                    Text(
                        text = "• " + stringResource(
                            R.string.parametric_override_added_parts,
                            pending.conflict.addedNonParametricVolumes.joinToString(", "),
                        ),
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.Medium,
                    )
                }
                Text(
                    text = stringResource(R.string.parametric_override_fork_hint),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        },
        confirmButton = {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedButton(onClick = onForkNewObject) {
                    Text(stringResource(R.string.parametric_override_fork))
                }
                Button(
                    onClick = onOverwrite,
                    colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error),
                ) {
                    Text(stringResource(R.string.parametric_override_overwrite))
                }
            }
        },
        dismissButton = {
            TextButton(onClick = onCancel) {
                Text(stringResource(R.string.parametric_override_cancel))
            }
        },
    )
}
