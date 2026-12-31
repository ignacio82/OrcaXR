package dev.orcaxr.nativeapp.send

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.nativeapp.R

/**
 * The browser's `PrintSubmissionDialog`: the printer and its state, the plate,
 * the file and its size, the filaments, the mapping problems (blocking) and
 * mismatches (warnings), the "Before printing" options — unavailable ones
 * disabled with the printer's reason — the exact-name choice, and "Upload and
 * start print", "Upload only" and "Cancel". Back, like the browser's Escape,
 * cancels; nothing is sent unless a button says so.
 */
@Composable
fun SendDialog(
    view: SendDialogView,
    onDecide: (ProjectIntents.PrintWorkflowDecision) -> Unit,
    keepLiveUpdate: Boolean = true,
    onKeepLiveUpdateChanged: ((Boolean) -> Unit)? = null,
    onUseAlreadyUploaded: ((String) -> Unit)? = null,
    onEvaluateSpoolman: ((List<ProjectIntents.ToolHeadMappingEntry>) -> ProjectIntents.SpoolmanCheckReply?)? = null,
    onFetchFileToRemap: ((String) -> Unit)? = null,
) {
    var overwrite by remember(view) { mutableStateOf(false) }
    var spoolmanAcknowledged by remember(view) { mutableStateOf(false) }
    var chosen by remember(view) { mutableStateOf(view.options.filter { it.checked }.map { it.id }.toSet()) }
    var headMap by remember(view) {
        mutableStateOf(view.initialToolHeadMap.associate { it.logicalSlot to it.physicalHead })
    }
    val currentHeadMapEntries = remember(headMap) {
        headMap.entries.sortedBy { it.key }.map { ProjectIntents.ToolHeadMappingEntry(it.key, it.value) }
    }
    val liveReport = remember(view, currentHeadMapEntries) {
        val usage = view.usage
        if (usage != null && view.slots.isNotEmpty() && currentHeadMapEntries.isNotEmpty()) {
            runCatching {
                dev.orcaxr.core.PrinterTools.mapping(
                    ProjectIntents.ToolMappingRequest(
                        usage = usage,
                        slots = ProjectIntents.OptionalMoonrakerFilamentSlots.Value(view.slots),
                        toolHeadMap = ProjectIntents.OptionalToolHeadMappingList.Value(currentHeadMapEntries),
                        u1Strict = ProjectIntents.OptionalFlag.Value(true),
                    ),
                )
            }.getOrNull()
        } else {
            null
        }
    }
    val liveSpoolman = remember(view, currentHeadMapEntries) {
        if (onEvaluateSpoolman != null && currentHeadMapEntries.isNotEmpty()) {
            onEvaluateSpoolman(currentHeadMapEntries)
        } else {
            null
        }
    }
    val activeBlockers = if (liveReport != null) {
        view.readinessBlockers + liveReport.blockers.map { String(CharArray(it.message.size) { i -> it.message[i].toChar() }) }
    } else {
        view.blockers
    }
    val activeSpoolWarnings = liveSpoolman?.warnings?.map { String(CharArray(it.message.size) { i -> it.message[i].toChar() }) }
        ?: view.spoolmanWarnings
    val activeRequiresSpoolAck = liveSpoolman?.requiresConfirmation ?: view.requiresSpoolmanConfirmation
    val activeWarnings = if (liveReport != null) {
        liveReport.warnings.map { String(CharArray(it.message.size) { i -> it.message[i].toChar() }) } + activeSpoolWarnings
    } else {
        view.warnings
    }
    val effectiveStartEnabled = activeBlockers.isEmpty()
    AlertDialog(
        onDismissRequest = { onDecide(view.decide(ProjectIntents.PrintWorkflowDecisionChoice.Cancel)) },
        title = { Text(view.title) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                for ((label, value) in view.facts(overwrite)) {
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(label, Modifier.width(76.dp), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(value, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                    }
                }
                for (message in activeBlockers) Notice(message, blocking = true)
                for (message in activeWarnings) Notice(message, blocking = false)
                // Wave 2 one-to-one head assignment section (or Fetch File to Remap on unscanned stored files).
                if (view.usage != null && view.slots.isNotEmpty() && view.usage.tools.isNotEmpty()) {
                    Card(
                        Modifier.fillMaxWidth(),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
                    ) {
                        Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(
                                stringResource(R.string.send_assign_heads_title),
                                style = MaterialTheme.typography.labelLarge,
                            )
                            val slotList = view.slots
                            for (tool in view.usage.tools) {
                                val assigned = headMap[tool] ?: tool
                                val assignedSlot = slotList.firstOrNull { it.slotIndex == assigned }
                                val headChip = stringResource(R.string.device_live_head_chip, (assigned + 1).toInt())
                                val slotLabel = if (assignedSlot != null) {
                                    val mat = String(CharArray(assignedSlot.material.size) { i -> assignedSlot.material[i].toChar() })
                                    val emptyTag = if (assignedSlot.present == ProjectIntents.OptionalFlag.Value(false)) "Empty" else mat
                                    "$headChip ($emptyTag)"
                                } else {
                                    headChip
                                }
                                Row(
                                    Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text("T$tool", style = MaterialTheme.typography.bodyMedium)
                                    OutlinedButton(onClick = {
                                        val idx = slotList.indexOfFirst { it.slotIndex == assigned }
                                        val nextSlot = slotList[(idx + 1).mod(slotList.size)].slotIndex
                                        headMap = headMap + (tool to nextSlot)
                                    }) {
                                        Text(slotLabel)
                                    }
                                }
                            }
                        }
                    }
                } else if (view.stored && view.usage == null && onFetchFileToRemap != null) {
                    val storedFile = String(CharArray(view.input.filename.size) { i -> view.input.filename[i].toChar() })
                    OutlinedButton(onClick = { onFetchFileToRemap(storedFile) }) {
                        Text(stringResource(R.string.send_fetch_file_to_remap))
                    }
                }
                val existingPath = view.alreadyUploadedPath
                if (!view.stored && existingPath != null && onUseAlreadyUploaded != null) {
                    Card(
                        Modifier.fillMaxWidth(),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.secondary),
                    ) {
                        Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(
                                "This exact sliced G-code is already stored on the printer ($existingPath). You can start it right away without re-uploading.",
                                style = MaterialTheme.typography.bodySmall,
                            )
                            OutlinedButton(onClick = { onUseAlreadyUploaded(existingPath) }) {
                                Text("Start already-uploaded file")
                            }
                        }
                    }
                }
                if (activeRequiresSpoolAck) {
                    Choice(
                        checked = spoolmanAcknowledged,
                        enabled = true,
                        label = androidx.compose.ui.res.stringResource(dev.orcaxr.nativeapp.R.string.send_spoolman_deficit_ack),
                        detail = androidx.compose.ui.res.stringResource(dev.orcaxr.nativeapp.R.string.send_spoolman_upload_only_hint),
                    ) { spoolmanAcknowledged = it }
                }
                // The browser's disabled start button says why on hover; a touch screen shows it.
                if (!effectiveStartEnabled) {
                    Text(
                        view.startRefusal ?: stringResource(R.string.send_resolve_mapping_blockers),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                    )
                }
                view.optionsHeading?.let { heading ->
                    Text(heading, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    for (option in view.options) {
                        Choice(
                            checked = option.available && option.id in chosen,
                            enabled = option.available,
                            label = option.label,
                            detail = option.text,
                        ) { on -> chosen = if (on) chosen + option.id else chosen - option.id }
                    }
                }
                view.overwriteLabel?.let { label ->
                    Choice(checked = overwrite && view.overwriteAllowed, enabled = view.overwriteAllowed, label = label, detail = null) { overwrite = it }
                }
                if (onKeepLiveUpdateChanged != null) {
                    Choice(
                        checked = keepLiveUpdate,
                        enabled = true,
                        label = androidx.compose.ui.res.stringResource(dev.orcaxr.nativeapp.R.string.send_keep_live_update),
                        detail = androidx.compose.ui.res.stringResource(dev.orcaxr.nativeapp.R.string.send_keep_live_update_detail),
                        onChange = onKeepLiveUpdateChanged,
                    )
                }
            }
        },
        // Each button a separate item, so a narrow window wraps them rather than squeezing them.
        confirmButton = {
            val decidedMap = currentHeadMapEntries.takeIf { it.isNotEmpty() }
            TextButton(
                onClick = { onDecide(view.decide(ProjectIntents.PrintWorkflowDecisionChoice.UploadAndPrint, overwrite, chosen, decidedMap)) },
                enabled = effectiveStartEnabled && (!activeRequiresSpoolAck || spoolmanAcknowledged),
            ) { Text(view.startLabel) }
            view.uploadLabel?.let { label ->
                TextButton(onClick = { onDecide(view.decide(ProjectIntents.PrintWorkflowDecisionChoice.Upload, overwrite, chosen, decidedMap)) }) { Text(label) }
            }
        },
        dismissButton = {
            TextButton(onClick = { onDecide(view.decide(ProjectIntents.PrintWorkflowDecisionChoice.Cancel)) }) { Text(view.cancelLabel) }
        },
        // As the browser's overlay: only its buttons or Back (its Escape) answer it, never a stray touch beside it.
        properties = DialogProperties(dismissOnClickOutside = false),
    )
}

/** A blocking problem or a warning, as the browser's dialog tints them. */
@Composable
private fun Notice(message: String, blocking: Boolean) {
    val tone = if (blocking) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.tertiary
    Card(
        Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(
            containerColor = if (blocking) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.tertiaryContainer,
        ),
        border = BorderStroke(1.dp, tone),
    ) {
        Text(message, Modifier.padding(10.dp), style = MaterialTheme.typography.bodyMedium)
    }
}

/** A labelled checkbox the whole row toggles, so its name is what accessibility services read. */
@Composable
private fun Choice(checked: Boolean, enabled: Boolean, label: String, detail: String?, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().toggleable(value = checked, enabled = enabled, role = Role.Checkbox, onValueChange = onChange),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Checkbox(checked = checked, onCheckedChange = null, enabled = enabled)
        Column(Modifier.weight(1f).padding(top = 12.dp)) {
            val color = if (enabled) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.55f)
            Text(label, style = MaterialTheme.typography.bodyMedium, color = color)
            detail?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
    }
}

/**
 * Unified send progress & outcome banner shared by Preview, Prepare, and Device screens.
 * Renders a determinate progress bar with MB / rate / ETA while streaming bytes, an
 * indeterminate bar during printer-side phases (Checking, Verifying, Preparing, Starting),
 * and a one-tap "Start stored file" action when a file is already stored on the printer.
 */
@Composable
fun SendProgressBanner(
    state: SendState,
    onCancel: () -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    canStartStored: Boolean = false,
    onStartStored: ((String) -> Unit)? = null,
    onRetry: (() -> Unit)? = null,
) {
    if (!state.busy && state.status == null) return
    val containerColor = if (!state.busy && state.error) {
        MaterialTheme.colorScheme.errorContainer
    } else {
        MaterialTheme.colorScheme.surfaceContainerHigh
    }
    val contentColor = if (!state.busy && state.error) {
        MaterialTheme.colorScheme.onErrorContainer
    } else {
        MaterialTheme.colorScheme.onSurface
    }
    val secondaryColor = if (!state.busy && state.error) {
        MaterialTheme.colorScheme.onErrorContainer.copy(alpha = 0.85f)
    } else {
        MaterialTheme.colorScheme.onSurfaceVariant
    }
    val borderColor = if (!state.busy && state.error) {
        MaterialTheme.colorScheme.error
    } else {
        MaterialTheme.colorScheme.outlineVariant
    }

    Card(
        modifier = modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(containerColor = containerColor, contentColor = contentColor),
        border = BorderStroke(1.dp, borderColor),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = SendWords.bannerTitle(state),
                    style = MaterialTheme.typography.labelLarge,
                    color = contentColor,
                )
                if (state.busy && state.totalBytes > 0L && state.phase == ProjectIntents.PrintSubmissionPhase.Uploading) {
                    val metrics = buildList {
                        add("${SendWords.bytes(state.uploadedBytes)} / ${SendWords.bytes(state.totalBytes)}")
                        state.speedBytesPerSec?.let { add(SendWords.rate(it)) }
                        state.etaSeconds?.let { add("${SendWords.duration(it)} left") }
                    }.joinToString(" · ")
                    Text(
                        text = metrics,
                        style = MaterialTheme.typography.labelSmall,
                        color = secondaryColor,
                    )
                }
            }
            if (state.busy) {
                val p = state.progress
                if (p != null) {
                    LinearProgressIndicator(
                        progress = { p.coerceIn(0f, 1f) },
                        modifier = Modifier.fillMaxWidth(),
                    )
                } else {
                    LinearProgressIndicator(modifier = Modifier.fillMaxWidth())
                }
            }
            val statusText = state.status.orEmpty()
            if (statusText.isNotEmpty()) {
                Text(
                    text = statusText,
                    style = MaterialTheme.typography.bodySmall,
                    color = secondaryColor,
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
            ) {
                if (state.busy) {
                    TextButton(onClick = onCancel) {
                        Text(stringResource(R.string.send_cancel))
                    }
                } else {
                    val stored = state.storedPath
                    if (stored != null && canStartStored && onStartStored != null) {
                        OutlinedButton(onClick = { onStartStored(stored) }) {
                            Text(stringResource(R.string.send_start_stored_file))
                        }
                    } else if (state.canRetry && canStartStored && onRetry != null) {
                        OutlinedButton(onClick = onRetry) {
                            Text("Retry send")
                        }
                    }
                    TextButton(onClick = onDismiss) {
                        Text(stringResource(R.string.device_dismiss))
                    }
                }
            }
        }
    }
}
