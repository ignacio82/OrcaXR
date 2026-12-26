package dev.orcaxr.nativeapp.prepare

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import dev.orcaxr.core.ProjectIntents
import java.util.Locale
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.shell.ActionTooltip
import dev.orcaxr.nativeapp.pluralMessage
import dev.orcaxr.nativeapp.project.FilamentList
import dev.orcaxr.nativeapp.project.ProjectModel
import dev.orcaxr.nativeapp.project.RecreateModelColorsDialog
import dev.orcaxr.nativeapp.project.VirtualFilamentAuthorDialog
import dev.orcaxr.nativeapp.project.VirtualFilamentDeleteDialog
import dev.orcaxr.nativeapp.project.VirtualFilamentLibraryPanel
import dev.orcaxr.nativeapp.project.inspectorPanel
import dev.orcaxr.nativeapp.project.inspectorPanelItemCount
import dev.orcaxr.nativeapp.project.settingsSideBySide
import dev.orcaxr.core.Diagnostics
import dev.orcaxr.nativeapp.exports.DiagnosticsLog
import kotlinx.coroutines.launch
import dev.orcaxr.core.ProjectActionState
import dev.orcaxr.nativeapp.device.DeviceModel
import dev.orcaxr.nativeapp.exports.ExportCommands
import dev.orcaxr.nativeapp.send.SendProgressBanner
import dev.orcaxr.nativeapp.shell.ActionTexts
import dev.orcaxr.nativeapp.shell.ActionTooltip
import dev.orcaxr.nativeapp.shell.LocalActionRunner
import dev.orcaxr.nativeapp.shell.LocalActionStates
import dev.orcaxr.nativeapp.send.SendWords

/**
 * The Prepare area: the active plate, the external slicer it can be sliced on
 * (the browser's External Slicer settings — URL, token, connect, on/off,
 * remove, the attested engine or why not), the route a slice takes and why
 * (that slicer when it is on, else this device's own engine),
 * the shared preflight's issues as the browser's panel shows them, and
 * "Slice" / "Cancel Slice" / "Slice All Plates" (enabled as the core enables
 * them) with the job's progress. The first slice on an endpoint asks before
 * uploading; a finished slice opens in Preview — after Slice All Plates the
 * active plate's, each plate's result listed — and one whose project
 * changed afterwards is marked out of date. A current slice
 * goes to the printer the Device area connected ("Send to Printer", through
 * [device]'s shared workflow), with the send's progress and outcome below.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PrepareScreen(
    model: PrepareModel,
    project: ProjectModel,
    device: DeviceModel,
    modifier: Modifier = Modifier,
    useTwoColumnControls: Boolean = false,
) {
    val view = project.view
    val profiles = project.profilesView
    val state = model.state
    val send = device.sendState
    val connection = state.connection
    val plate = view.activePlate
    val context = LocalContext.current
    // The preflight, and the core's gate on the slice actions, follow the project while this area is shown.
    FollowSlicing(model, project)
    // A draft the field edits; the connected endpoint replaces it once canonical.
    var url by rememberSaveable(connection.endpoint) { mutableStateOf(connection.endpoint) }
    // Android 17 asks for the local network first; the check then says what it reached.
    var connecting by rememberSaveable { mutableStateOf<String?>(null) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        connecting?.let(model::connect)
        connecting = null
    }
    val connect = { candidate: String ->
        val granted = Build.VERSION.SDK_INT < ANDROID_17 ||
            context.checkSelfPermission(LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED
        if (granted) {
            model.connect(candidate)
        } else {
            connecting = candidate
            permission.launch(LOCAL_NETWORK)
        }
    }
    // Slicing on this device shows its progress and Cancel in a notification, which Android 13 lets
    // the app post only once the operator allows it: asked once, before the first local slice.
    val notifications = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { model.slice() }
    val allNotifications = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { model.sliceAll() }
    val focusManager = androidx.compose.ui.platform.LocalFocusManager.current
    val slice = {
        focusManager.clearFocus(force = true)
        project.afterPendingWork {
            val ask = Build.VERSION.SDK_INT >= ANDROID_13 && sliceRoute(connection, state.local) == SliceRouteKind.Local &&
                context.checkSelfPermission(NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED && model.askNotifications()
            if (ask) notifications.launch(NOTIFICATIONS) else model.slice()
        }
    }
    var hiddenList by rememberSaveable { mutableStateOf(emptyList<String>()) }
    val hidden = hiddenList.toSet()
    val job = state.job
    var cancelSettled by remember(job != null) { mutableStateOf(false) }
    LaunchedEffect(job != null) {
        if (job != null) {
            kotlinx.coroutines.delay(250)
            cancelSettled = true
        }
    }
    val preflight = state.preflight?.takeIf { it.plateId == plate?.id }
    // The route the rule chooses (the external slicer turned on, or this device's engine); none offers no Slice.
    val route = sliceRoute(connection, state.local)
    // Slice, Slice All Plates, Cancel Slice and Send to Printer enabled as the command palette enables them.
    val facts = PrepareCommands.Facts.of(state, plate?.id, plate?.objects, view.revision, device.state.connected, send.busy)
    val canSlice = PrepareCommands.canSlice(facts)
    val canSliceAll = PrepareCommands.canSliceAll(facts)
    val sliceAll = {
        focusManager.clearFocus(force = true)
        project.afterPendingWork {
            val ask = Build.VERSION.SDK_INT >= ANDROID_13 && route == SliceRouteKind.Local &&
                context.checkSelfPermission(NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED && model.askNotifications()
            if (ask) allNotifications.launch(NOTIFICATIONS) else model.sliceAll()
        }
    }
    // What the command palette or a plate's menu asked, carried out as this area's button for it is, once shown;
    // what has stopped being possible meanwhile says why on the status line instead.
    LaunchedEffect(model.asked) {
        val asked = model.asked ?: return@LaunchedEffect
        if (!PrepareCommands.enabled(asked, facts)) {
            model.answered(PrepareCommands.reason(asked, facts))
            return@LaunchedEffect
        }
        model.answered()
        when (asked) {
            PrepareCommands.SLICE -> slice()
            PrepareCommands.SLICE_ALL -> sliceAll()
            PrepareCommands.CANCEL -> model.cancel()
            PrepareCommands.SEND -> device.send(model.sendable())
        }
    }

    val list = rememberLazyListState()
    val scope = rememberCoroutineScope()
    var widthDp by remember { mutableIntStateOf(0) }
    val density = LocalDensity.current
    Column(modifier.fillMaxWidth()) {
        // Slice and its progress stay above the list, as the browser keeps Slice in its toolbar: the
        // profiles, filaments and the virtual library run to several screens before the slice's own words.
        // While the keyboard is up the bar steps aside, so the field being typed in keeps the room above it
        // (in landscape the keyboard leaves little).
        // Above the list in z as well: a list item scrolled partly under the bar (a text field's
        // bounds are not clipped to the list) otherwise covers the bar's progress and status lines
        // for accessibility services, which leave out what they take to be covered.
        if (!WindowInsets.isImeVisible) Column(Modifier.fillMaxWidth().zIndex(1f).padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            val compactBtnPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 12.dp, vertical = 6.dp)
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                if (job != null) {
                    OutlinedButton(
                        onClick = model::cancel,
                        enabled = cancelSettled && PrepareCommands.canCancel(facts),
                        shape = MaterialTheme.shapes.small,
                        contentPadding = compactBtnPadding,
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.error),
                    ) {
                        Text(stringResource(R.string.prepare_cancel), color = MaterialTheme.colorScheme.error)
                    }
                } else {
                    Button(
                        onClick = slice,
                        enabled = canSlice,
                        shape = MaterialTheme.shapes.small,
                        contentPadding = compactBtnPadding,
                    ) {
                        Text(stringResource(R.string.prepare_slice))
                    }
                    if (view.plates > 1 || canSliceAll) {
                        androidx.compose.material3.FilledTonalButton(
                            onClick = sliceAll,
                            enabled = canSliceAll,
                            shape = MaterialTheme.shapes.small,
                            contentPadding = compactBtnPadding,
                        ) {
                            Text(stringResource(R.string.prepare_slice_all))
                        }
                    }
                }
            }
            if (job == null && !canSlice) {
                val runAction = LocalActionRunner.current
                val reason = PrepareCommands.reason(PrepareCommands.SLICE, facts)?.takeIf { it.isNotBlank() }
                if (reason != null || plate == null || plate.objects == 0) {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterVertically),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        if (reason != null) {
                            Text(
                                text = reason,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.align(Alignment.CenterVertically),
                            )
                        }
                        if (plate == null || plate.objects == 0) {
                            TextButton(
                                onClick = { runAction("file_import_model") },
                                contentPadding = compactBtnPadding,
                            ) {
                                Text(stringResource(R.string.project_import))
                            }
                        }
                    }
                }
            }
            if (job != null) {
                val percent = job.percent
                if (percent != null) {
                    LinearProgressIndicator(progress = { (percent / 100).toFloat().coerceIn(0f, 1f) }, modifier = Modifier.fillMaxWidth())
                } else {
                    LinearProgressIndicator(Modifier.fillMaxWidth())
                }
                Text(PrepareWords.progress(job.message), style = MaterialTheme.typography.bodyMedium)
            }
            state.status?.let { status ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(status, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                    TextButton(onClick = model::dismissStatus) { Text(stringResource(R.string.device_dismiss)) }
                }
            }
            if (send.status != null || send.busy) {
                SendProgressBanner(
                    state = send,
                    onCancel = device::cancelSend,
                    onDismiss = device::dismissSend,
                    canStartStored = device.state.connected,
                    onStartStored = device::printFile,
                    onRetry = device::retryLastSend,
                )
            }
        }
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth().padding(horizontal = 16.dp).onSizeChanged { widthDp = with(density) { it.width.toDp().value.toInt() } },
            state = list,
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item {
                Text(
                    plate?.let { stringResource(R.string.prepare_plate, it.name, it.objects) } ?: stringResource(R.string.prepare_no_plate),
                    style = MaterialTheme.typography.titleLarge,
                    modifier = Modifier.semantics { heading() },
                )
            }
            // The slice's result (and its Send) first: after a slice it is what the operator came back for.
            state.result?.let { result ->
                item {
                    Card(Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(result.name, style = MaterialTheme.typography.titleSmall)
                            Text(
                                if (result.local) stringResource(R.string.prepare_sliced_locally) else stringResource(R.string.prepare_sliced_on, result.endpoint),
                                style = MaterialTheme.typography.bodySmall,
                            )
                            if (result.revision != view.revision) {
                                // Output for a state the project has left is never previewed or sent.
                                Text(PrepareWords.OUT_OF_DATE, color = MaterialTheme.colorScheme.error)
                            } else {
                                val connected = device.state.connected
                                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    OutlinedButton(onClick = model::showResult) { Text(stringResource(R.string.nav_preview)) }
                                    // The browser's Download beside it on its toolbar: the published G-code, where the operator picks.
                                    OutputButton(ExportCommands.DOWNLOAD, model)
                                    // While a send runs, its Cancel send is the status line's, above the list, beside the
                                    // words that name it (the browser's one button turns into it there).
                                    Button(onClick = { device.send(model.sendable()) }, enabled = PrepareCommands.canSend(facts)) {
                                        Text(stringResource(R.string.send_action))
                                    }
                                }
                                if (!connected && !send.busy) Text(SendWords.CONNECT_FIRST, style = MaterialTheme.typography.bodySmall)
                            }
                            // After Slice All Plates: every plate's own result, and which one Preview and Send take.
                            if (state.plates.isNotEmpty()) {
                                Text(stringResource(R.string.prepare_sliced_plates), Modifier.semantics { heading() }, style = MaterialTheme.typography.labelLarge)
                                for (sliced in state.plates) Text(sliced.row, style = MaterialTheme.typography.bodySmall)
                                Text(stringResource(R.string.prepare_sliced_shown, result.plateName), style = MaterialTheme.typography.bodySmall)
                                OutputButton(ExportCommands.DOWNLOAD_ALL, model)
                            }
                        }
                    }
                }
            }
            if (useTwoColumnControls) {
                item(key = "profiles-process-row") {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        ProfilePickers(
                            profiles,
                            enabled = !project.busy,
                            onMachine = project::chooseMachine,
                            onProcess = project::chooseProcess,
                            onFilament = project::chooseFilament,
                            modifier = Modifier.weight(1f),
                        )
                        ProcessSettingsCard(project, modifier = Modifier.weight(1f))
                    }
                }
                item(key = "printability-wave-row") {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        PrintabilityCard(
                            model = model,
                            state = state,
                            activePlate = plate != null && plate.objects > 0,
                            plateId = plate?.id,
                            revision = view.revision,
                            modifier = Modifier.weight(1f),
                        )
                        WaveOverhangsCard(project, modifier = Modifier.weight(1f))
                    }
                }
                // The data-driven Settings Inspector spans full width below paired cards.
                inspectorPanel(project.inspector, settingsSideBySide(widthDp))
                item(key = "wipe-tower-auto") { WipeTowerAuto(project) }
            } else {
                item {
                    ProfilePickers(
                        profiles,
                        enabled = !project.busy,
                        onMachine = project::chooseMachine,
                        onProcess = project::chooseProcess,
                        onFilament = project::chooseFilament,
                    )
                }
                // The essential print and process settings (Brim, Supports, Infill, Walls), matching desktop OrcaSlicer.
                item(key = "process-settings") { ProcessSettingsCard(project) }
                // Deterministic geometry printability analyzer with 1-tap remediation chips.
                item(key = "printability-audit") {
                    PrintabilityCard(
                        model = model,
                        state = state,
                        activePlate = plate != null && plate.objects > 0,
                        plateId = plate?.id,
                        revision = view.revision,
                    )
                }
                // The data-driven Settings Inspector (when opened via "All Process Settings..." or "Settings for").
                inspectorPanel(project.inspector, settingsSideBySide(widthDp))
                // The browser's Process card's "Auto-position wipe tower" (its title the action's hint).
                item(key = "wipe-tower-auto") { WipeTowerAuto(project) }
                // The browser's Process card's "Wave overhangs" section.
                item(key = "wave-overhangs") { WaveOverhangsCard(project) }
            }
            item {
                FilamentList(
                    view,
                    profiles,
                    enabled = !project.busy,
                    onAdd = project::addFilament,
                    onRemove = project::removeFilament,
                    onColor = project::recolorFilament,
                    onNozzle = project::setFilamentNozzle,
                    onOpenLibrary = {
                        val targetIndex = prepareSectionIndex(
                            key = VIRTUAL_FILAMENTS_KEY,
                            hasResult = state.result != null,
                            inspectorItems = inspectorPanelItemCount(project.inspector),
                            useTwoColumnControls = useTwoColumnControls,
                        )
                        if (targetIndex >= 0) {
                            scope.launch { list.animateScrollToItem(targetIndex) }
                        } else {
                            DiagnosticsLog.record(Diagnostics.Level.WARNING, "prepare", "virtual-filaments section index missing")
                        }
                    },
                    onSyncFilaments = {
                        device.queryFilamentSlots().whenComplete { slots, err ->
                            if (err != null) {
                                project.reportMessage(err.message ?: "Printer query failed")
                            } else {
                                project.syncFilamentsFromPrinter(slots)
                            }
                        }
                    },
                    onRecreateColors = {
                        device.queryFilamentSlots().whenComplete { slots, _ ->
                            project.openRecreateColors(slots ?: emptyList())
                        }
                    },
                    onChangeModelColors = { project.openChangeModelColors() },
                )
            }
            item(key = "virtual-filaments") {
                VirtualFilamentLibraryPanel(
                    view.virtualFilaments,
                    project.virtualStatus,
                    project.virtualFailure,
                    busy = project.busy || project.virtualBusy,
                    onOpen = project::openVirtualFilament,
                    onToggle = project::toggleVirtualFilament,
                    onDelete = project::askDeleteVirtualFilament,
                )
            }
            item(key = "slicing-route") {
                var routeExpanded by rememberSaveable(connection.endpoint.isNotEmpty()) {
                    mutableStateOf(connection.endpoint.isNotEmpty())
                }
                val minTouch = androidx.compose.material3.LocalMinimumInteractiveComponentSize.current
                dev.orcaxr.nativeapp.ui.studio.StudioCollapsibleCard(
                    title = stringResource(R.string.prepare_slicing_route_title),
                    expanded = routeExpanded,
                    onToggle = { routeExpanded = !routeExpanded },
                    subtitle = PrepareWords.status(connection),
                    paneWidthDp = widthDp,
                    modifier = Modifier.semantics {
                        testTag = "slicing-route-card"
                    },
                ) {
                    Text(stringResource(R.string.prepare_external_slicer), Modifier.semantics { heading() }, style = MaterialTheme.typography.titleSmall)
                    OutlinedTextField(
                        value = url,
                        onValueChange = { url = it },
                        label = { Text(stringResource(R.string.prepare_url)) },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = state.token,
                        onValueChange = model::setToken,
                        label = { Text(stringResource(R.string.prepare_token)) },
                        singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Text(
                        stringResource(if (state.remember) R.string.prepare_token_remembered else R.string.prepare_token_session),
                        style = MaterialTheme.typography.bodySmall,
                    )
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Button(
                            onClick = { connect(url) },
                            enabled = url.isNotBlank() && connection.phase != SlicerPhase.Probing,
                            shape = MaterialTheme.shapes.small,
                            modifier = Modifier.semantics { testTag = "slicing-route-connect" },
                        ) {
                            Text(stringResource(R.string.prepare_connect))
                        }
                        OutlinedButton(
                            onClick = model::remove,
                            enabled = connection.endpoint.isNotEmpty(),
                            shape = MaterialTheme.shapes.small,
                            modifier = Modifier.semantics { testTag = "slicing-route-remove" },
                        ) {
                            Text(stringResource(R.string.prepare_remove))
                        }
                    }
                    if (connection.endpoint.isNotEmpty()) {
                        val usable = connection.phase != SlicerPhase.Probing
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .heightIn(min = minTouch)
                                .toggleable(value = connection.enabled, enabled = usable, role = Role.Switch, onValueChange = model::setEnabled),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Switch(checked = connection.enabled, onCheckedChange = null, enabled = usable)
                            Text(stringResource(R.string.prepare_enabled))
                        }
                    }
                    Text(
                        PrepareWords.status(connection),
                        style = MaterialTheme.typography.labelLarge,
                        color = if (connection.enabled) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(PrepareWords.hint(connection, state.local), style = MaterialTheme.typography.bodySmall)
                }
            }
            item { Text(PrepareWords.route(connection, state.local), style = MaterialTheme.typography.bodyMedium) }
            if (preflight != null && preflight.cards.isNotEmpty()) {
                // Hidden issues stay hidden through recomputes while the fault stands, as the browser's panel keeps them.
                val present = preflight.cards.map { it.id }.toSet()
                val shown = preflight.cards.filter { it.id !in hidden }
                item { Text(stringResource(R.string.prepare_preflight), Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium) }
                items(shown, key = { "issue:${it.id}" }) { card ->
                    IssueCard(
                        card = card,
                        onHide = { hiddenList = ((hidden intersect present) + card.id).toList() },
                        onAction = { action ->
                            when (action.id) {
                                ProjectIntents.PreflightActionId.AutoPlaceShortTower -> project.applyShortPrimeTower()
                                ProjectIntents.PreflightActionId.DisableShortTower -> project.disableShortPrimeTower()
                                else -> {}
                            }
                        },
                    )
                }
                val hiddenCount = preflight.cards.size - shown.size
                if (hiddenCount > 0) {
                    item {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(pluralMessage(R.plurals.prepare_hidden_issues, hiddenCount), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                            TextButton(onClick = { hiddenList = emptyList() }) { Text(stringResource(R.string.prepare_show)) }
                        }
                    }
                }
                if (preflight.total > preflight.cards.size) {
                    item { Text(stringResource(R.string.project_more_rows, (preflight.total - preflight.cards.size).toInt())) }
                }
            }
        }
    }

    project.virtualAuthor?.let { dialog ->
        VirtualFilamentAuthorDialog(
            dialog,
            view.revision,
            onType = project::typeVirtualFilament,
            onTriangle = project::pickTriangle,
            onSubmit = project::submitVirtualFilament,
            onClose = project::closeVirtualFilament,
        )
    }
    project.virtualDelete?.let { dialog ->
        VirtualFilamentDeleteDialog(dialog, view.revision, onConfirm = project::deleteVirtualFilament, onClose = project::closeDeleteVirtualFilament)
    }

    project.pendingFilamentRemoval?.let { pending ->
        dev.orcaxr.nativeapp.project.RemoveFilamentDialog(
            pending = pending,
            onConfirm = project::confirmRemoveFilament,
            onDismiss = project::cancelRemoveFilament,
        )
    }

    project.recreateColorsPlan?.let { plan ->
        RecreateModelColorsDialog(
            plan = plan,
            library = (view.virtualFilaments as? dev.orcaxr.core.VirtualFilamentLibraryResult.Shown)?.library,
            onApply = project::applyRecreateColors,
            onDismiss = project::closeRecreateColors,
        )
    }

    state.consentFor?.let { endpoint ->
        AlertDialog(
            onDismissRequest = { model.answerConsent(false) },
            title = { Text(PrepareWords.consentTitle(endpoint)) },
            // Enlarged text scrolls inside the dialog rather than pushing its buttons away.
            text = { Text(PrepareWords.CONSENT_DETAIL, Modifier.verticalScroll(rememberScrollState())) },
            confirmButton = { TextButton(onClick = { model.answerConsent(true) }) { Text(stringResource(R.string.prepare_upload)) } },
            dismissButton = { TextButton(onClick = { model.answerConsent(false) }) { Text(stringResource(R.string.device_cancel)) } },
        )
    }
}

/**
 * An output action ([ExportCommands]) as this area offers it: its label,
 * enabled as the command palette enables it (the core's gate with this
 * area's facts), its reason as its tooltip, run as the menus run it.
 */
@Composable
private fun OutputButton(id: String, model: PrepareModel) {
    val action = LocalActionStates.current(model.state.actions[id] ?: ProjectActionState(id, id, false))
    val run = LocalActionRunner.current
    ActionTooltip(ActionTexts.tooltip(action)) {
        OutlinedButton(onClick = { run(id) }, enabled = action.enabled) { Text(ActionTexts.label(action)) }
    }
}

/**
 * Keeps what the slice actions are judged by current while shown — the
 * Prepare area, or the command palette over any area: the active plate's
 * preflight as the project and its profiles change, and Slice, Slice All
 * Plates and Cancel Slice as the core enables them (the browser's registry
 * gate), read again whenever what it judges changes: the project, a slice
 * running, a blocking preflight.
 */
@Composable
fun FollowSlicing(model: PrepareModel, project: ProjectModel) {
    val view = project.view
    val plate = view.activePlate
    LaunchedEffect(view.revision, plate, project.profilesView) { model.refreshPreflight() }
    val blocked = model.state.preflight?.takeIf { it.plateId == plate?.id }?.canSlice == false
    // The published slice too: the output actions' `gcodeReady` is whether it is still the project's.
    LaunchedEffect(view.revision, plate?.id, model.state.job != null, blocked, model.state.result, model.state.plates) { model.refreshActions() }
}

/** One issue, as the browser's preflight card: severity and code, message, help, path, entities, and Hide. */
@Composable
private fun IssueCard(
    card: PreflightCard,
    onHide: () -> Unit,
    onAction: (PreflightCardAction) -> Unit = {},
) {
    val tone = if (card.error) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.tertiary
    Card(
        Modifier.fillMaxWidth(),
        colors = CardDefaults.cardColors(
            containerColor = if (card.error) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.tertiaryContainer,
        ),
        border = BorderStroke(1.dp, tone),
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.Top) {
                Text(card.heading, Modifier.weight(1f).semantics { heading() }, style = MaterialTheme.typography.labelLarge)
                TextButton(onClick = onHide) { Text(stringResource(R.string.prepare_hide)) }
            }
            Text(card.message, style = MaterialTheme.typography.bodyMedium)
            Text(card.help, style = MaterialTheme.typography.bodySmall)
            card.path?.let { Text(stringResource(R.string.prepare_path, it), style = MaterialTheme.typography.bodySmall) }
            for (entity in card.entities) Text("• $entity", style = MaterialTheme.typography.bodySmall)
            if (card.actions.isNotEmpty()) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (action in card.actions) {
                        if (action.id == ProjectIntents.PreflightActionId.AutoPlaceShortTower ||
                            action.id == ProjectIntents.PreflightActionId.DisableShortTower
                        ) {
                            OutlinedButton(onClick = { onAction(action) }) {
                                Text(action.label)
                            }
                        }
                    }
                }
            }
        }
    }
}

private const val VIRTUAL_FILAMENTS_KEY = "virtual-filaments"

/** Ordered section keys before and including [VIRTUAL_FILAMENTS_KEY], matching the LazyColumn in [PrepareScreen]. */
internal fun prepareSectionIndex(
    key: String,
    hasResult: Boolean,
    inspectorItems: Int,
    useTwoColumnControls: Boolean = false,
): Int {
    val keys = buildList {
        add("plate-header")
        if (hasResult) add("slice-result")
        if (useTwoColumnControls) {
            add("profiles-process-row")
            add("printability-wave-row")
            repeat(inspectorItems) { add("inspector:$it") }
            add("wipe-tower-auto")
        } else {
            add("profiles")
            add("process-settings")
            add("printability-audit")
            repeat(inspectorItems) { add("inspector:$it") }
            add("wipe-tower-auto")
            add("wave-overhangs")
        }
        add("filaments")
        add(VIRTUAL_FILAMENTS_KEY)
    }
    return keys.indexOf(key)
}
private const val ANDROID_17 = 37
private const val ANDROID_13 = 33
private const val NOTIFICATIONS = Manifest.permission.POST_NOTIFICATIONS
private const val LOCAL_NETWORK = Manifest.permission.ACCESS_LOCAL_NETWORK

/**
 * The browser's Process card switch "Auto-position wipe tower"
 * (`#chk-wipe-tower-auto`): switched on, the active plate's tower is placed
 * where it has the most room at once, as one undoable step; the whole row is
 * the switch, named by its words, with the browser's title as its tooltip and
 * the last status beneath it. Enabled as the core enables `auto_place_wipe`.
 */
@Composable
private fun WipeTowerAuto(project: ProjectModel) {
    val enabled = !project.busy && project.view.actions["auto_place_wipe"]?.enabled == true
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        ActionTooltip(stringResource(R.string.action_hint_auto_place_wipe)) {
            Row(
                Modifier.fillMaxWidth().toggleable(value = project.wipeTowerAuto, enabled = enabled, role = Role.Switch, onValueChange = project::switchWipeTowerAuto),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Switch(checked = project.wipeTowerAuto, onCheckedChange = null, enabled = enabled)
                Text(stringResource(R.string.prepare_wipe_tower_auto))
            }
        }
        project.wipeTowerStatus?.let {
            Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, style = MaterialTheme.typography.bodySmall)
        }
    }
}

private fun utf16Text(units: List<Int>): String = String(CharArray(units.size) { units[it].toChar() })

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun PrintabilityCard(
    model: PrepareModel,
    state: PrepareState,
    activePlate: Boolean,
    plateId: String?,
    revision: dev.orcaxr.core.ProjectRevision?,
    modifier: Modifier = Modifier,
) {
    val report = state.printabilityReport?.takeIf {
        state.printabilityPlateId == plateId && state.printabilityRevision == revision
    }
    var expanded by rememberSaveable { mutableStateOf(true) }
    val compactBtnPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 12.dp, vertical = 6.dp)
    val badgeText = when (report) {
        is ProjectIntents.PrintabilityReport.Summary ->
            if (report.value.readyToSlice) stringResource(R.string.prepare_orient_optimal) else null
        else -> null
    }

    dev.orcaxr.nativeapp.ui.studio.StudioCollapsibleCard(
        title = stringResource(R.string.prepare_printability_title),
        expanded = expanded,
        onToggle = { expanded = !expanded },
        badge = badgeText,
        badgeTone = dev.orcaxr.nativeapp.ui.studio.StudioBadgeTone.Ok,
        modifier = modifier,
    ) {
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            androidx.compose.material3.FilledTonalButton(
                onClick = model::checkPrintability,
                enabled = activePlate && !state.printabilityChecking,
                shape = MaterialTheme.shapes.small,
                contentPadding = compactBtnPadding,
            ) {
                Text(
                    stringResource(
                        if (state.printabilityChecking) R.string.prepare_printability_checking
                        else R.string.prepare_printability_check,
                    ),
                    maxLines = 1,
                )
            }
            OutlinedButton(
                onClick = { model.suggestBestOrientations() },
                enabled = activePlate && !state.orientationChecking,
                shape = MaterialTheme.shapes.small,
                contentPadding = compactBtnPadding,
            ) {
                Text(
                    stringResource(
                        if (state.orientationChecking) R.string.prepare_orient_checking
                        else R.string.prepare_orient_suggest,
                    ),
                    maxLines = 1,
                )
            }
            OutlinedButton(
                onClick = model::togglePrintabilityHeatmap,
                enabled = activePlate,
                shape = MaterialTheme.shapes.small,
                contentPadding = compactBtnPadding,
            ) {
                Text(
                    stringResource(
                        if (state.heatmapEnabled) R.string.prepare_printability_heatmap_on
                        else R.string.prepare_printability_heatmap_off,
                    ),
                    maxLines = 1,
                )
            }
        }
        if (state.printabilityChecking || state.orientationChecking) {
            LinearProgressIndicator(Modifier.fillMaxWidth())
        }
        when (val orient = state.orientationReply) {
            is ProjectIntents.BestOrientationReply.Refused -> {
                Text(
                    utf16Text(orient.value.message),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }
            is ProjectIntents.BestOrientationReply.Ready -> {
                val osum = orient.value
                val instId = utf16Text(osum.instanceId)
                if (osum.hasLayerRangeWarning) {
                    (osum.warningMessage as? ProjectIntents.OptionalText.Value)?.let { warn ->
                        Text(
                            utf16Text(warn.value),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.error,
                        )
                    }
                }
                for (cand in osum.candidates) {
                    FlowRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterVertically),
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(
                                "#${cand.rank} ${utf16Text(cand.label)}",
                                style = MaterialTheme.typography.labelLarge,
                            )
                            Text(
                                stringResource(
                                    R.string.printability_delta_summary,
                                    String.format(Locale.US, "%+.1f mm", cand.heightDeltaMm),
                                    String.format(Locale.US, "%+.0f mm²", cand.bedContactGainMm2),
                                    String.format(Locale.US, "%+.0f%%", -cand.supportReductionPercent),
                                ),
                                style = dev.orcaxr.nativeapp.theme.OrcaThemes.numericStyle,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        if (cand.alreadyOptimal) {
                            dev.orcaxr.nativeapp.ui.studio.StudioBadge(
                                text = stringResource(R.string.prepare_orient_optimal),
                                tone = dev.orcaxr.nativeapp.ui.studio.StudioBadgeTone.Ok,
                            )
                        } else {
                            TextButton(
                                onClick = { model.applyOrientationCandidate(instId, cand) },
                                shape = MaterialTheme.shapes.small,
                                contentPadding = compactBtnPadding,
                            ) {
                                Text(stringResource(R.string.prepare_orient_apply))
                            }
                        }
                    }
                }
            }
            null -> Unit
        }
        when (report) {
            null -> {
                Text(
                    stringResource(R.string.prepare_printability_empty_hint),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            is ProjectIntents.PrintabilityReport.Refused -> {
                Text(
                    utf16Text(report.value.message),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }
            is ProjectIntents.PrintabilityReport.Summary -> {
                val summary = report.value
                Text(
                    utf16Text(summary.headline),
                    style = MaterialTheme.typography.bodyMedium,
                    color = if (summary.readyToSlice) {
                        MaterialTheme.colorScheme.primary
                    } else {
                        MaterialTheme.colorScheme.error
                    },
                )
                Text(
                    stringResource(
                        R.string.prepare_printability_metrics,
                        String.format(Locale.US, "%.0f", summary.bedContactAreaMm2),
                        String.format(Locale.US, "%.1f", summary.overhangPercent),
                        String.format(Locale.US, "%.1f", summary.maxBridgeSpanMm),
                        summary.floatingPartCount.toInt(),
                    ),
                    style = dev.orcaxr.nativeapp.theme.OrcaThemes.numericStyle,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (summary.remediations.isNotEmpty()) {
                    Text(
                        stringResource(R.string.prepare_printability_remediations),
                        style = MaterialTheme.typography.labelLarge,
                    )
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        for (remediation in summary.remediations) {
                            SuggestionChip(
                                onClick = { model.applyRemediation(remediation) },
                                label = { Text(utf16Text(remediation.title)) },
                            )
                        }
                    }
                }
            }
        }
    }
}
