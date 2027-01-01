package dev.orcaxr.nativeapp.device

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.PrimaryScrollableTabRow
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.send.SendProgressBanner

private fun text(units: List<Int>) = String(CharArray(units.size) { units[it].toChar() })

/** Controls whether [DeviceScreen] renders the full 2D list, only printer selection/discovery, or only the active printer tabs. */
enum class DeviceDisplayMode {
    Adaptive2D,
    PrintersAndDiscoveryOnly,
    ActivePrinterOnly,
}

/** The Device area: saved printers, the active one's key and connection, its status and job commands. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun DeviceScreen(
    model: DeviceModel,
    modifier: Modifier = Modifier,
    displayMode: DeviceDisplayMode = DeviceDisplayMode.Adaptive2D,
    cameraPaneActive: Boolean = false,
    liveTwinPaneActive: Boolean = false,
) {
    val state = model.state
    val context = LocalContext.current
    // A permission changed in the system settings is read again on return.
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_RESUME) model.refresh() }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    // Denied for good: the system no longer asks, so only its settings can grant it. It is read
    // from the answer itself — the rationale flag is not state, and nothing else changes when it
    // flips on a second denial, so the card would keep offering a request that does nothing.
    var deniedForGood by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(state.localNetworkGranted) { if (state.localNetworkGranted) deniedForGood = false }
    // Set while the permission is asked for so a search can follow.
    var finding by rememberSaveable { mutableStateOf(false) }
    val findNeedsPermission = stringResource(R.string.device_find_needs_permission)
    val findNeedsSettings = stringResource(R.string.device_find_needs_settings)
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        deniedForGood = !granted && (context as? Activity)?.shouldShowRequestPermissionRationale(LOCAL_NETWORK) == false
        model.refresh()
        if (finding) {
            finding = false
            if (granted) model.findPrinters() else model.notify(if (deniedForGood) findNeedsSettings else findNeedsPermission)
        }
    }
    val find = {
        if (Build.VERSION.SDK_INT >= ANDROID_17 && !state.localNetworkGranted) {
            finding = true
            permission.launch(LOCAL_NETWORK)
        } else {
            model.findPrinters()
        }
    }
    var adding by rememberSaveable { mutableStateOf(false) }
    val visibleTabs = remember(cameraPaneActive) {
        if (cameraPaneActive) DeviceTab.entries.filter { it != DeviceTab.Camera } else DeviceTab.entries
    }
    var tab by rememberSaveable { mutableStateOf(model.requestedTab ?: DeviceTab.Status) }
    LaunchedEffect(model.requestedTab, cameraPaneActive) {
        model.requestedTab?.let { requested ->
            tab = if (cameraPaneActive && requested == DeviceTab.Camera) DeviceTab.Status else requested
            model.requestedTab = null
        }
    }
    LaunchedEffect(cameraPaneActive) {
        if (cameraPaneActive && tab == DeviceTab.Camera) tab = DeviceTab.Status
    }
    val effectiveTab = if (tab in visibleTabs) tab else DeviceTab.Status
    val minTouch = LocalMinimumInteractiveComponentSize.current
    var removing by rememberSaveable { mutableStateOf(false) }

    val showPrintersSection = displayMode != DeviceDisplayMode.ActivePrinterOnly
    val showActivePrinterSection = displayMode != DeviceDisplayMode.PrintersAndDiscoveryOnly

    LazyColumn(
        modifier.fillMaxWidth().padding(horizontal = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (state.demoMode) {
            item(key = "demo_banner") {
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    colors = CardDefaults.cardColors(
                        containerColor = MaterialTheme.colorScheme.tertiaryContainer,
                        contentColor = MaterialTheme.colorScheme.onTertiaryContainer,
                    ),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = stringResource(R.string.demo_mode_banner),
                            style = MaterialTheme.typography.labelLarge,
                        )
                        FilledTonalButton(
                            onClick = { model.exitDemoMode() },
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
                        ) {
                            Text(stringResource(R.string.demo_mode_exit), style = MaterialTheme.typography.labelMedium)
                        }
                    }
                }
            }
        }
        if (showPrintersSection) {
            item { Text(stringResource(R.string.device_printers), Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge) }
            if (state.printers.isEmpty()) {
                item { Text(stringResource(R.string.device_no_printers)) }
            }
            items(state.printers, key = { it.id }) { printer ->
                Row(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = minTouch)
                        .selectable(
                            selected = printer.id == state.activeId,
                            onClick = { model.activate(printer.id) },
                            role = Role.RadioButton,
                        ),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    RadioButton(selected = printer.id == state.activeId, onClick = null)
                    Column(Modifier.padding(start = 8.dp)) {
                        Text(printer.name, style = MaterialTheme.typography.bodyLarge)
                        Text(printer.address, style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
            item {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    OutlinedButton(
                        onClick = { adding = true },
                        shape = MaterialTheme.shapes.small,
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                    ) { Text(stringResource(R.string.device_add_printer)) }
                    OutlinedButton(
                        onClick = find,
                        enabled = !state.discovery.searching,
                        shape = MaterialTheme.shapes.small,
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                    ) { Text(stringResource(R.string.device_find_printers)) }
                    if (!state.demoMode) {
                        FilledTonalButton(
                            onClick = { model.enterDemoMode() },
                            shape = MaterialTheme.shapes.small,
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                        ) { Text(stringResource(R.string.demo_mode_try)) }
                    }
                }
            }
            if (state.discovery.searching) {
                item { Text(stringResource(R.string.device_finding), style = MaterialTheme.typography.bodySmall) }
            } else if (state.discovery.searched && state.discovery.proposals.isEmpty()) {
                item { Text(stringResource(R.string.device_found_none), style = MaterialTheme.typography.bodySmall) }
            }
            items(state.discovery.proposals, key = { "found:${it.key}" }) { proposal -> Proposal(proposal, model) }
        }
        if (showActivePrinterSection && state.activeId == null && displayMode == DeviceDisplayMode.ActivePrinterOnly) {
            item {
                Card(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(stringResource(R.string.device_printers), style = MaterialTheme.typography.titleMedium)
                        Text(stringResource(R.string.device_no_printers))
                    }
                }
            }
        }
        if (showActivePrinterSection && state.activeId != null) {
            val sendState = model.sendState
            if (sendState.busy || sendState.status != null) {
                item(key = "send_progress_banner") {
                    SendProgressBanner(
                        state = sendState,
                        onCancel = model::cancelSend,
                        onDismiss = model::dismissSend,
                        canStartStored = state.connected,
                        onStartStored = model::printFile,
                        onRetry = model::retryLastSend,
                    )
                }
            }
            if (state.localNetworkBlocked) {
                item {
                    Card(Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(stringResource(R.string.device_local_network_needed))
                            if (!deniedForGood && Build.VERSION.SDK_INT >= ANDROID_17) {
                                Button(onClick = { permission.launch(LOCAL_NETWORK) }) {
                                    Text(stringResource(R.string.device_local_network_allow))
                                }
                            } else {
                                // Denied for good: only the system settings can change it now.
                                Button(onClick = {
                                    context.startActivity(
                                        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)),
                                    )
                                }) { Text(stringResource(R.string.device_open_settings)) }
                            }
                        }
                    }
                }
            }
            item { CredentialFields(state, model) }
            if (model.liveTwin.active) {
                item {
                    LiveTwinPanel(
                        state = model.liveTwin,
                        canPauseAtLayer = state.hasPauseAtLayer,
                        onSelectCameraMode = model::setLiveTwinCameraMode,
                        onScrubLayer = model::scrubLiveTwinLayer,
                        onReturnToLive = model::returnLiveTwinToLive,
                        onPauseAfterLayer = { layer -> model.setPauseAfterLayer(layer.toLong()) },
                        onSkipPiece = { pieceName -> model.requestExcludeObject(pieceName) },
                        onDismissPiece = model::dismissSelectedLiveTwinPiece,
                        onCloseLiveTwin = model::closeLiveTwin,
                    )
                }
            } else if (!liveTwinPaneActive && state.connected && (state.snapshot?.state == ProjectIntents.PrintJobState.Printing || state.snapshot?.state == ProjectIntents.PrintJobState.Paused)) {
                item {
                    OutlinedButton(
                        onClick = model::openLiveTwin,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(stringResource(R.string.action_printer_open_live_twin))
                    }
                }
            }
            if (state.connected) {
                item {
                    PrimaryScrollableTabRow(
                        selectedTabIndex = visibleTabs.indexOf(effectiveTab).coerceAtLeast(0),
                        edgePadding = 0.dp,
                    ) {
                        for (each in visibleTabs) {
                            Tab(
                                selected = effectiveTab == each,
                                onClick = { tab = each },
                                modifier = Modifier.heightIn(min = minTouch),
                                text = { Text(stringResource(each.label), maxLines = 1) },
                            )
                        }
                    }
                }
            }
            item {
                when (if (state.connected) effectiveTab else DeviceTab.Status) {
                    DeviceTab.Status -> Connection(state, model)
                    DeviceTab.Files -> FilesTab(model)
                    DeviceTab.History -> HistoryTab(model)
                    DeviceTab.Console -> ConsoleTab(model)
                    DeviceTab.Camera -> CameraTab(model)
                }
            }
            item {
                TextButton(onClick = { removing = true }) { Text(stringResource(R.string.device_remove_printer)) }
            }
        }
        model.message?.let { message ->
            item {
                Card(Modifier.fillMaxWidth()) {
                    Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(message, Modifier.weight(1f))
                        TextButton(onClick = model::dismissMessage) { Text(stringResource(R.string.device_dismiss)) }
                    }
                }
            }
        }
    }

    if (adding) AddPrinterDialog(onDismiss = { adding = false }) { name, address, port ->
        adding = false
        model.addPrinter(name, address, port)
    }
    if (removing) {
        val name = state.printers.firstOrNull { it.id == state.activeId }?.name.orEmpty()
        AlertDialog(
            onDismissRequest = { removing = false },
            title = { Text(stringResource(R.string.device_remove_title, name)) },
            text = { Text(stringResource(R.string.device_remove_detail), Modifier.verticalScroll(rememberScrollState())) },
            confirmButton = { TextButton(onClick = { removing = false; model.removeActive() }) { Text(stringResource(R.string.device_remove)) } },
            dismissButton = { TextButton(onClick = { removing = false }) { Text(stringResource(R.string.device_keep)) } },
        )
    }
}

@Composable
internal fun DeviceConfirmationDialogs(model: DeviceModel, state: DeviceState) {
    model.ask?.let { pending ->
        AlertDialog(
            onDismissRequest = { model.answerAsk(false) },
            title = { Text(pending.title) },
            text = { Text(pending.detail, Modifier.verticalScroll(rememberScrollState())) },
            confirmButton = { TextButton(onClick = { model.answerAsk(true) }) { Text(pending.confirm) } },
            dismissButton = { TextButton(onClick = { model.answerAsk(false) }) { Text(stringResource(R.string.device_cancel)) } },
        )
    }
    model.confirmation?.let { pending ->
        val intent = pending.intent
        AlertDialog(
            onDismissRequest = { model.answer(false) },
            title = { Text(stringResource(R.string.device_confirm_title, text(intent.printerLabel))) },
            text = {
                Text(state.commands.firstOrNull { it.command == intent.command }?.let { text(it.label) }.orEmpty(), Modifier.verticalScroll(rememberScrollState()))
            },
            confirmButton = { TextButton(onClick = { model.answer(true) }) { Text(stringResource(R.string.device_confirm)) } },
            dismissButton = { TextButton(onClick = { model.answer(false) }) { Text(stringResource(R.string.device_do_not)) } },
        )
    }
}

@Composable
private fun Proposal(proposal: ProposalRow, model: DeviceModel) {
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(proposal.name, style = MaterialTheme.typography.titleSmall)
            Text(proposal.address, style = MaterialTheme.typography.bodySmall)
            Text(
                stringResource(if (proposal.needsKey) R.string.device_found_needs_key else R.string.device_found_verified),
                style = MaterialTheme.typography.bodySmall,
            )
            if (proposal.savedAs != null) {
                Text(stringResource(R.string.device_found_saved, proposal.savedAs), style = MaterialTheme.typography.labelMedium)
            } else {
                TextButton(onClick = { model.addDiscovered(proposal.key) }) { Text(stringResource(R.string.device_found_add, proposal.name)) }
            }
        }
    }
}

@Composable
private fun CredentialFields(state: DeviceState, model: DeviceModel) {
    // A draft the field edits; it is the active printer's key once applied.
    var key by remember(state.activeId, state.apiKey) { mutableStateOf(state.apiKey) }
    val collapseByDefault = state.apiKey.isNotEmpty() || state.connected
    var expanded by rememberSaveable(state.activeId, collapseByDefault) { mutableStateOf(!collapseByDefault) }
    val minTouch = LocalMinimumInteractiveComponentSize.current
    dev.orcaxr.nativeapp.ui.studio.StudioCollapsibleCard(
        title = stringResource(R.string.device_connection_api_key),
        expanded = expanded,
        onToggle = { expanded = !expanded },
        subtitle = if (state.connected) state.connection.ifBlank { null } else null,
    ) {
        OutlinedTextField(
            value = key,
            onValueChange = { key = it },
            label = { Text(stringResource(R.string.device_api_key)) },
            singleLine = true,
            visualTransformation = PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedButton(
            onClick = { model.setApiKey(key) },
            enabled = key.trim() != state.apiKey,
            shape = MaterialTheme.shapes.small,
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
        ) {
            Text(stringResource(R.string.device_save_key))
        }
        // The whole row is the switch, so it is named by its words.
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = minTouch)
                .toggleable(value = state.remember, role = Role.Switch, onValueChange = model::setRemember),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Switch(checked = state.remember, onCheckedChange = null)
            Text(stringResource(R.string.device_remember), Modifier.weight(1f))
        }
        TextButton(onClick = model::forgetCredentials) { Text(stringResource(R.string.device_forget)) }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun Connection(state: DeviceState, model: DeviceModel) {
    val minTouch = LocalMinimumInteractiveComponentSize.current
    val compactBtnPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp)
    val safetyCommands = state.commands.filter {
        it.command == ProjectIntents.PrintJobCommand.EmergencyStop ||
            it.command == ProjectIntents.PrintJobCommand.FirmwareRestart
    }
    val activeJobCommands = state.commands.filter {
        it.command == ProjectIntents.PrintJobCommand.Pause ||
            it.command == ProjectIntents.PrintJobCommand.Resume ||
            it.command == ProjectIntents.PrintJobCommand.Cancel
    }
    val visibleJobCommands = activeJobCommands.filter { it.allowed }

    OutlinedCard(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.medium,
        colors = CardDefaults.outlinedCardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
        ),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (state.connection.isNotBlank()) {
                dev.orcaxr.nativeapp.ui.studio.StudioBadge(
                    text = state.connection,
                    tone = when {
                        state.connected -> dev.orcaxr.nativeapp.ui.studio.StudioBadgeTone.Ok
                        state.connecting -> dev.orcaxr.nativeapp.ui.studio.StudioBadgeTone.Accent
                        else -> dev.orcaxr.nativeapp.ui.studio.StudioBadgeTone.Neutral
                    },
                )
            }
            state.summary?.let { summary ->
                Text(text(summary.headline), style = MaterialTheme.typography.titleMedium)
                Text(text(summary.detail), style = MaterialTheme.typography.bodyMedium)
                (summary.progressLabel as? ProjectIntents.OptionalText.Value)?.let {
                    Text(text(it.value), style = dev.orcaxr.nativeapp.theme.OrcaThemes.numericStyle)
                }
                state.estimatedFinishTime?.let { finish ->
                    Text(
                        stringResource(R.string.device_estimated_finish, finish),
                        style = dev.orcaxr.nativeapp.theme.OrcaThemes.numericStyle,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                if (summary.facts.isNotEmpty()) {
                    dev.orcaxr.nativeapp.ui.studio.StudioMetricStrip(
                        items = summary.facts.map { fact -> text(fact.label) to text(fact.value) },
                    )
                }
            }
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (state.connected || state.connecting) {
                    OutlinedButton(
                        onClick = model::disconnect,
                        shape = MaterialTheme.shapes.small,
                        contentPadding = compactBtnPadding,
                    ) { Text(stringResource(R.string.device_disconnect)) }
                } else {
                    Button(
                        onClick = model::connect,
                        shape = MaterialTheme.shapes.small,
                        contentPadding = compactBtnPadding,
                    ) { Text(stringResource(R.string.device_connect)) }
                }
            }
            // Active print controls: shown only during active/paused prints.
            if (visibleJobCommands.isNotEmpty()) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    for (command in visibleJobCommands) {
                        OutlinedButton(
                            onClick = { model.command(command.command) },
                            enabled = command.allowed,
                            shape = MaterialTheme.shapes.small,
                            contentPadding = compactBtnPadding,
                        ) { Text(text(command.label)) }
                    }
                }
            }
            // Permanent safety row: Emergency Stop & Firmware Restart remain reachable whenever reported.
            if (safetyCommands.isNotEmpty()) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    for (command in safetyCommands) {
                        val isEstop = command.command == ProjectIntents.PrintJobCommand.EmergencyStop
                        OutlinedButton(
                            onClick = { model.command(command.command) },
                            enabled = command.allowed,
                            shape = MaterialTheme.shapes.small,
                            contentPadding = compactBtnPadding,
                            border = if (isEstop && command.allowed) {
                                BorderStroke(1.dp, MaterialTheme.colorScheme.error)
                            } else {
                                BorderStroke(1.dp, MaterialTheme.colorScheme.outline)
                            },
                        ) {
                            Text(
                                text(command.label),
                                color = if (isEstop && command.allowed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
                            )
                        }
                    }
                }
                for (command in safetyCommands) {
                    (command.reason as? ProjectIntents.OptionalText.Value)?.let {
                        Text(text(it.value), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
            if (state.connected) {
                LiveControlsSection(state, model)
                Row(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = minTouch)
                        .toggleable(
                            value = state.keepLiveUpdateWhilePrinting,
                            role = Role.Switch,
                            onValueChange = model::setKeepLiveUpdateWhilePrinting,
                        ),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Switch(checked = state.keepLiveUpdateWhilePrinting, onCheckedChange = null)
                    Text(stringResource(R.string.send_keep_live_update), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                }
                ExcludeObjectSection(state.excludeObject, model)
            }
        }
    }
}

private fun parseColorHex(hex: String?): Color? {
    if (hex.isNullOrBlank()) return null
    val cleaned = hex.trim().removePrefix("#")
    return runCatching {
        when (cleaned.length) {
            6 -> Color(("FF$cleaned").toLong(16).toInt())
            8 -> {
                // RRGGBBAA -> AARRGGBB
                val rgb = cleaned.substring(0, 6)
                val alpha = cleaned.substring(6, 8)
                Color(("$alpha$rgb").toLong(16).toInt())
            }
            else -> null
        }
    }.getOrNull()
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun LiveControlsSection(state: DeviceState, model: DeviceModel) {
    val minTouch = LocalMinimumInteractiveComponentSize.current
    if (state.u1FirmwareTooOld) {
        OutlinedCard(
            modifier = Modifier.fillMaxWidth(),
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.tertiary),
        ) {
            Text(
                text = stringResource(R.string.device_live_u1_firmware_too_old),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.tertiary,
                modifier = Modifier.padding(10.dp),
            )
        }
    }

    if (state.heads.isNotEmpty()) {
        var headsExpanded by rememberSaveable(state.activeId) { mutableStateOf(false) }
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            for (head in state.heads) {
                val isActive = state.activePhysicalHead == head.headIndex
                val hex = (head.colorRgba as? ProjectIntents.OptionalText.Value)?.let { text(it.value) }
                val swatch = parseColorHex(hex) ?: MaterialTheme.colorScheme.outline
                val loaded = (head.hasFilament as? ProjectIntents.OptionalFlag.Value)?.value
                val actualC = (head.actualC as? ProjectIntents.OptionalFinite.Value)?.value ?: 0.0
                val targetC = (head.targetC as? ProjectIntents.OptionalFinite.Value)?.value ?: 0.0
                OutlinedCard(
                    onClick = { headsExpanded = !headsExpanded },
                    border = BorderStroke(
                        if (isActive) 1.5.dp else 1.dp,
                        if (isActive) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,
                    ),
                ) {
                    Column(Modifier.padding(horizontal = 10.dp, vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Box(
                                Modifier
                                    .size(8.dp)
                                    .clip(CircleShape)
                                    .background(if (loaded == false) swatch.copy(alpha = 0.35f) else swatch),
                            )
                            Text(
                                stringResource(R.string.device_live_head_chip, (head.headIndex + 1).toString()),
                                style = MaterialTheme.typography.labelMedium,
                            )
                        }
                        val tempText = if (targetC > 0.0) {
                            "${actualC.toInt()}/${targetC.toInt()} °C"
                        } else {
                            "${actualC.toInt()} °C"
                        }
                        Text(tempText, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
        dev.orcaxr.nativeapp.ui.studio.StudioCollapsibleCard(
            title = stringResource(R.string.device_live_heads_detail),
            expanded = headsExpanded,
            onToggle = { headsExpanded = !headsExpanded },
        ) {
            for (head in state.heads) {
                val key = "head_${head.headIndex}"
                val targetC = (head.targetC as? ProjectIntents.OptionalFinite.Value)?.value ?: 0.0
                LiveCommitSlider(
                    label = stringResource(R.string.device_live_head_target, (head.headIndex + 1).toString()),
                    value = targetC.toFloat().coerceIn(0f, 300f),
                    range = 0f..300f,
                    pending = key in state.liveControlPending,
                    formatValue = { v -> if (v <= 0f) stringResource(R.string.device_live_temp_off) else "${v.toInt()} °C" },
                    onCommit = { v ->
                        val target = if (v > 0f && v < 30f) 30.0 else v.toInt().toDouble()
                        model.submitLiveControl(
                            key,
                            ProjectIntents.LiveMachineControlCommand.SetHeadTemp(
                                ProjectIntents.HeadTempSetpoint(head.headIndex, target),
                            ),
                        )
                    },
                )
            }
        }
    }

    val speedPct = ((state.speedFactor ?: 1.0) * 100.0).toFloat().coerceIn(10f, 300f)
    LiveCommitSlider(
        label = stringResource(R.string.device_live_speed_label),
        value = speedPct,
        range = 10f..300f,
        pending = "speed" in state.liveControlPending,
        formatValue = { "${it.toInt()}%" },
        onCommit = { v ->
            model.submitLiveControl("speed", ProjectIntents.LiveMachineControlCommand.SetSpeedPercent(v.toInt().toDouble()))
        },
    )

    val fanPct = ((state.fanSpeed ?: 0.0) * 100.0).toFloat().coerceIn(0f, 100f)
    LiveCommitSlider(
        label = stringResource(R.string.device_live_fan_label),
        value = fanPct,
        range = 0f..100f,
        pending = "fan" in state.liveControlPending,
        formatValue = { "${it.toInt()}%" },
        onCommit = { v ->
            model.submitLiveControl("fan", ProjectIntents.LiveMachineControlCommand.SetFanPercent(v.toInt().toDouble()))
        },
    )

    val bedTarget = (state.snapshot?.bed as? ProjectIntents.OptionalPrintJobTemperature.Value)?.value?.targetC?.toFloat()?.coerceIn(0f, 100f) ?: 0f
    LiveCommitSlider(
        label = stringResource(R.string.device_live_bed_temp_label),
        value = bedTarget,
        range = 0f..100f,
        pending = "bed" in state.liveControlPending,
        formatValue = { v -> if (v <= 0f) stringResource(R.string.device_live_temp_off) else "${v.toInt()} °C" },
        onCommit = { v ->
            val target = if (v > 0f && v < 30f) 30.0 else v.toInt().toDouble()
            model.submitLiveControl("bed", ProjectIntents.LiveMachineControlCommand.SetBedTemp(target))
        },
    )

    if (state.hasCavityLed) {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = minTouch)
                .toggleable(
                    value = state.cavityLedOn == true,
                    role = Role.Switch,
                    onValueChange = { next ->
                        model.submitLiveControl("light", ProjectIntents.LiveMachineControlCommand.SetCavityLight(next))
                    },
                ),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Switch(checked = state.cavityLedOn == true, onCheckedChange = null)
            Text(stringResource(R.string.device_live_chamber_light), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
            if ("light" in state.liveControlPending) {
                Text(stringResource(R.string.device_live_pending), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.tertiary)
            }
        }
    }

    if (state.hasPauseAtLayer) {
        val jobState = state.snapshot?.state
        val activePrint = jobState == ProjectIntents.PrintJobState.Printing || jobState == ProjectIntents.PrintJobState.Paused
        Row(
            Modifier.fillMaxWidth().heightIn(min = minTouch),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val statusText = state.pauseAfterLayer?.let {
                stringResource(R.string.device_live_pause_armed, it.toString())
            } ?: stringResource(R.string.device_live_pause_idle)
            Text(statusText, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            OutlinedButton(
                onClick = model::openPauseAfterLayerPrompt,
                enabled = activePrint,
                shape = MaterialTheme.shapes.small,
                contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
            ) { Text(stringResource(R.string.device_live_pause_after_layer)) }
            if (state.pauseAfterLayer != null) {
                TextButton(onClick = { model.setPauseAfterLayer(null) }) {
                    Text(stringResource(R.string.device_live_clear_pause))
                }
            }
        }
    }

    Row(
        Modifier.fillMaxWidth().heightIn(min = minTouch),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        OutlinedButton(
            onClick = { model.toggleFollowPrint(useBackgroundFgs = true) },
            enabled = state.connected,
            shape = MaterialTheme.shapes.small,
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
        ) {
            Text(
                stringResource(
                    if (state.followingPrint) R.string.monitor_following_action else R.string.action_printer_toggle_follow,
                ),
            )
        }
    }

    if (model.pauseAfterLayerPromptOpen) {
        val currentLayer = (state.snapshot?.currentLayer as? ProjectIntents.OptionalFinite.Value)?.value?.toLong() ?: 0L
        var layerDraft by rememberSaveable(model.pauseAfterLayerPromptOpen) {
            mutableStateOf((state.pauseAfterLayer ?: (currentLayer + 1L)).coerceAtLeast(1L).toString())
        }
        AlertDialog(
            onDismissRequest = model::dismissPauseAfterLayerPrompt,
            title = { Text(stringResource(R.string.device_live_pause_dialog_title)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(stringResource(R.string.device_live_pause_dialog_desc), style = MaterialTheme.typography.bodySmall)
                    OutlinedTextField(
                        value = layerDraft,
                        onValueChange = { layerDraft = it.filter(Char::isDigit) },
                        label = { Text(stringResource(R.string.device_live_layer_number_label)) },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    )
                }
            },
            confirmButton = {
                TextButton(onClick = {
                    val parsed = layerDraft.toLongOrNull()
                    if (parsed != null && parsed >= 1L) model.setPauseAfterLayer(parsed)
                    model.dismissPauseAfterLayerPrompt()
                }) { Text(stringResource(R.string.device_live_arm_pause)) }
            },
            dismissButton = {
                TextButton(onClick = model::dismissPauseAfterLayerPrompt) { Text(stringResource(R.string.device_cancel)) }
            },
        )
    }
}

@Composable
private fun LiveCommitSlider(
    label: String,
    value: Float,
    range: ClosedFloatingPointRange<Float>,
    pending: Boolean,
    formatValue: @Composable (Float) -> String,
    onCommit: (Float) -> Unit,
) {
    var dragging by remember { mutableStateOf(false) }
    var draft by remember(value) { mutableStateOf(value) }
    val shown = if (dragging) draft else value
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Text(label, style = MaterialTheme.typography.bodySmall)
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                if (pending) {
                    Text(stringResource(R.string.device_live_pending), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.tertiary)
                }
                Text(formatValue(shown), style = dev.orcaxr.nativeapp.theme.OrcaThemes.numericStyle)
            }
        }
        Slider(
            value = shown.coerceIn(range.start, range.endInclusive),
            onValueChange = {
                dragging = true
                draft = it
            },
            onValueChangeFinished = {
                dragging = false
                onCommit(draft)
            },
            valueRange = range,
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

@Composable
private fun ExcludeObjectSection(
    excludeState: ProjectIntents.ExcludeObjectState?,
    model: DeviceModel,
) {
    if (excludeState == null) return
    if (!excludeState.available) {
        (excludeState.hint as? ProjectIntents.OptionalText.Value)?.let { hint ->
            Text(
                text(hint.value),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        return
    }
    if (excludeState.objects.isEmpty()) return
    Text(
        stringResource(R.string.device_exclude_objects_heading),
        style = MaterialTheme.typography.titleSmall,
    )
    val remainingCount = excludeState.objects.count { !it.excluded }
    for (obj in excludeState.objects) {
        val name = text(obj.name)
        Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val tag = when {
                obj.excluded -> stringResource(R.string.device_exclude_status_excluded)
                obj.current -> stringResource(R.string.device_exclude_status_printing)
                else -> stringResource(R.string.device_exclude_status_active)
            }
            Text("$name · $tag", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
            val isLastRemaining = !obj.excluded && remainingCount <= 1
            TextButton(
                onClick = {
                    if (isLastRemaining) model.command(ProjectIntents.PrintJobCommand.Cancel)
                    else model.requestExcludeObject(name)
                },
                enabled = !obj.excluded,
            ) {
                Text(
                    stringResource(
                        if (isLastRemaining) R.string.device_exclude_cancel_instead else R.string.device_exclude_action,
                    ),
                )
            }
        }
    }
}

@Composable
private fun AddPrinterDialog(onDismiss: () -> Unit, onAdd: (String, String, Int?) -> Unit) {
    var name by rememberSaveable { mutableStateOf("") }
    var address by rememberSaveable { mutableStateOf("") }
    var port by rememberSaveable { mutableStateOf("") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.device_add_printer)) },
        text = {
            // Scrolls when enlarged text or the keyboard leaves it too little room: every field stays reachable.
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(name, { name = it }, label = { Text(stringResource(R.string.device_printer_name)) }, singleLine = true)
                OutlinedTextField(address, { address = it }, label = { Text(stringResource(R.string.device_printer_address)) }, singleLine = true)
                OutlinedTextField(
                    port, { port = it.filter(Char::isDigit) }, label = { Text(stringResource(R.string.device_printer_port)) }, singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                )
            }
        },
        confirmButton = {
            TextButton(onClick = { onAdd(name, address, port.toIntOrNull()) }) { Text(stringResource(R.string.device_save)) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.device_cancel)) } },
    )
}

private const val ANDROID_17 = 37
private const val LOCAL_NETWORK = Manifest.permission.ACCESS_LOCAL_NETWORK
