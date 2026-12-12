package dev.orcaxr.nativeapp.project

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.style.TextOverflow
import kotlinx.coroutines.launch
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.isSecondaryPressed
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.input.pointer.PointerKeyboardModifiers
import androidx.compose.ui.input.pointer.isCtrlPressed
import androidx.compose.ui.input.pointer.isMetaPressed
import androidx.compose.ui.input.pointer.isShiftPressed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import dev.orcaxr.core.ActionArrangement
import dev.orcaxr.core.ActionPresentation
import dev.orcaxr.core.ProjectActionState
import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.core.ProjectNames
import dev.orcaxr.core.ProjectPlateState
import dev.orcaxr.core.ProjectRecovery
import dev.orcaxr.core.ProjectRowSelection
import dev.orcaxr.core.ProjectView
import dev.orcaxr.core.ProjectWorkspace
import dev.orcaxr.core.TransformTool
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.shell.ActionMenuItem
import dev.orcaxr.nativeapp.shell.ActionSections
import dev.orcaxr.nativeapp.shell.ActionTooltip
import dev.orcaxr.nativeapp.exports.ExportCommands
import dev.orcaxr.nativeapp.prepare.FollowSlicing
import dev.orcaxr.nativeapp.prepare.PrepareModel
import dev.orcaxr.nativeapp.shell.AppActions
import dev.orcaxr.nativeapp.shell.LocalActionRunner
import dev.orcaxr.nativeapp.shell.LocalActionStates
import dev.orcaxr.nativeapp.shell.LocalCommandPalette
import dev.orcaxr.nativeapp.theme.OrcaActionGlyphs
import java.text.DateFormat
import java.util.Date

private fun text(units: List<Int>) = String(CharArray(units.size) { units[it].toChar() })

/** The Project area: the open project's name, objects and history, its document operations and its exports
 * (judged with [prepare]'s facts: the published slice, a slice running). */
@Composable
fun ProjectScreen(model: ProjectModel, prepare: PrepareModel, modifier: Modifier = Modifier) {
    val view = model.view
    // Any document: providers often report a 3MF or STL only as bytes; the content decides.
    val open = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri -> uri?.let { model.intakePick(it, preferImport = false) } }
    val import = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri -> uri?.let { model.intakePick(it, preferImport = true) } }
    val saveAs = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(MIME_3MF)) { uri -> uri?.let(model::saveTo) }
    val suggested = "${view.name.ifBlank { "Untitled project" }}.3mf"
    // "Save" in the unsaved-changes dialog with nowhere to save yet: ask where, then go on.
    val saveBeforeGoingOn = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(MIME_3MF), model::saveAsAnswered)
    val context = LocalContext.current
    LaunchedEffect(model.shareRequest) {
        model.shareRequest?.let { context.startActivity(it); model.shareShown() }
    }
    LaunchedEffect(model.saveAsRequested) { if (model.saveAsRequested) saveBeforeGoingOn.launch(suggested) }
    // A document action asked from elsewhere (the command palette, the Workspace's Save): this area's pickers and dialogs carry it out.
    LaunchedEffect(model.documentRequest) {
        val request = model.documentRequest ?: return@LaunchedEffect
        model.documentShown()
        when (request) {
            "file_new_project" -> model.newProject()
            "file_open_project" -> open.launch(arrayOf("*/*"))
            "file_import_model" -> import.launch(arrayOf("*/*"))
            "file_save_project" -> if (!model.save()) saveAs.launch(suggested)
            "file_save_project_as" -> saveAs.launch(suggested)
        }
    }
    var pendingAuxExportPath by remember { mutableStateOf<String?>(null) }
    var showAuxNewFolder by remember { mutableStateOf(false) }
    var renamingAux by remember { mutableStateOf<ProjectIntents.AuxiliaryEntryView?>(null) }
    var pickingAuxAction by remember { mutableStateOf<String?>(null) }
    val importAux = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        uri?.let { model.importAuxiliary(it) }
    }
    val exportAux = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("*/*")) { uri ->
        val path = pendingAuxExportPath
        pendingAuxExportPath = null
        if (uri != null && path != null) model.exportAuxiliary(path, uri)
    }
    val emptyAuxMessage = stringResource(R.string.project_aux_empty)
    LaunchedEffect(model.auxiliaryRequest) {
        val request = model.auxiliaryRequest ?: return@LaunchedEffect
        model.auxiliaryShown()
        when (request) {
            "auxiliaries_import" -> importAux.launch(arrayOf("*/*"))
            "auxiliaries_new_folder" -> showAuxNewFolder = true
            "auxiliaries_open", "auxiliaries_rename", "auxiliaries_delete" -> {
                if (model.auxiliaries.isEmpty()) {
                    model.reportMessage(emptyAuxMessage)
                } else {
                    pickingAuxAction = request
                }
            }
        }
    }
    var renaming by remember { mutableStateOf<Renaming?>(null) }
    var claimingDropbox by remember { mutableStateOf(false) }
    var dropboxCodeDraft by remember { mutableStateOf("") }
    val transferCopiedMsg = stringResource(R.string.project_dropbox_code_copied)
    // The column's width decides whether a setting's name and control share a line.
    var widthDp by remember { mutableIntStateOf(0) }
    val density = LocalDensity.current
    val listState = rememberLazyListState()
    val coroutineScope = rememberCoroutineScope()
    val compactBtnPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp)
    val minTouch = LocalMinimumInteractiveComponentSize.current

    LazyColumn(
        modifier.fillMaxWidth().padding(horizontal = 16.dp).onSizeChanged { widthDp = with(density) { it.width.toDp().value.toInt() } },
        state = listState,
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(view.name, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleLarge)
                val state = stringResource(if (view.dirty) R.string.project_unsaved else R.string.project_saved)
                Text(view.document?.let { "$it · $state" } ?: state, style = MaterialTheme.typography.bodySmall)
                if (model.busy || !view.ready) LinearProgressIndicator(Modifier.fillMaxWidth())
            }
        }
        model.message?.let { message ->
            item(key = "project_message") {
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    colors = CardDefaults.cardColors(
                        containerColor = MaterialTheme.colorScheme.errorContainer,
                        contentColor = MaterialTheme.colorScheme.onErrorContainer,
                    ),
                ) {
                    Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(message, Modifier.weight(1f))
                        TextButton(onClick = model::dismissMessage) { Text(stringResource(R.string.device_dismiss)) }
                    }
                }
            }
        }
        items(model.recoveries, key = { "recovery:" + it.session }) { entry -> Recovered(entry, model, view.ready && !model.busy) }
        // Primary 3-action document bar + overflow menu (bringing Plates & Objects above the fold).
        item(key = "project_primary_actions") {
            val enabled = view.ready && !model.busy
            var overflowOpen by remember { mutableStateOf(false) }
            var exportOpen by remember { mutableStateOf(false) }
            val run = LocalActionRunner.current
            val states = LocalActionStates.current
            val moreLabel = stringResource(R.string.project_plate_actions, stringResource(R.string.nav_project))
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
                itemVerticalAlignment = Alignment.CenterVertically,
            ) {
                Button(
                    onClick = { import.launch(arrayOf("*/*")) },
                    enabled = enabled,
                    shape = MaterialTheme.shapes.small,
                    contentPadding = compactBtnPadding,
                ) { Text(stringResource(R.string.project_import), maxLines = 1) }
                OutlinedButton(
                    onClick = { if (!model.save()) saveAs.launch(suggested) },
                    enabled = enabled,
                    shape = MaterialTheme.shapes.small,
                    contentPadding = compactBtnPadding,
                ) { Text(stringResource(R.string.project_save), maxLines = 1) }
                OutlinedButton(
                    onClick = { open.launch(arrayOf("*/*")) },
                    enabled = enabled,
                    shape = MaterialTheme.shapes.small,
                    contentPadding = compactBtnPadding,
                ) { Text(stringResource(R.string.project_open), maxLines = 1) }
                Box {
                    IconButton(
                        onClick = { overflowOpen = true },
                        enabled = enabled,
                        modifier = Modifier
                            .size(minTouch)
                            .semantics {
                                contentDescription = moreLabel
                                testTag = "project-overflow-button"
                            },
                    ) {
                        Text("⋮", style = MaterialTheme.typography.titleMedium)
                    }
                    DropdownMenu(expanded = overflowOpen, onDismissRequest = { overflowOpen = false }) {
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.project_new)) },
                            onClick = { overflowOpen = false; model.newProject() },
                        )
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.project_save_as)) },
                            onClick = { overflowOpen = false; saveAs.launch(suggested) },
                        )
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.project_share)) },
                            onClick = { overflowOpen = false; model.share() },
                        )
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.export_menu)) },
                            onClick = {
                                overflowOpen = false
                                exportOpen = true
                            },
                        )
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.project_auxiliaries)) },
                            onClick = {
                                overflowOpen = false
                                val auxIndex = listState.layoutInfo.totalItemsCount - 1
                                if (auxIndex >= 0) coroutineScope.launch { listState.animateScrollToItem(auxIndex) }
                            },
                        )
                        HorizontalDivider()
                        val openPalette = LocalCommandPalette.current
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.palette_open)) },
                            onClick = { overflowOpen = false; openPalette() },
                        )
                    }
                    DropdownMenu(expanded = exportOpen, onDismissRequest = { exportOpen = false }) {
                        FollowSlicing(prepare, model)
                        for (id in ExportCommands.MENU) {
                            val action = states(prepare.state.actions[id] ?: ProjectActionState(id, id, false))
                            ActionMenuItem(action, onClick = {
                                exportOpen = false
                                run(id)
                            })
                        }
                    }
                }
            }
        }
        // Compact Undo/Redo history row + SingleChoiceSegmentedButtonRow opening Edit/Add/View/Help menus.
        item(key = "project_history_and_menus") {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    OutlinedButton(
                        onClick = model::undo,
                        enabled = view.undo != null && !model.busy,
                        shape = MaterialTheme.shapes.small,
                        contentPadding = compactBtnPadding,
                    ) {
                        Text(view.undo?.takeIf { it.isNotEmpty() }?.let { stringResource(R.string.project_undo_named, it) } ?: stringResource(R.string.project_undo))
                    }
                    OutlinedButton(
                        onClick = model::redo,
                        enabled = view.redo != null && !model.busy,
                        shape = MaterialTheme.shapes.small,
                        contentPadding = compactBtnPadding,
                    ) {
                        Text(view.redo?.takeIf { it.isNotEmpty() }?.let { stringResource(R.string.project_redo_named, it) } ?: stringResource(R.string.project_redo))
                    }
                }
                ProjectMenusSegmentedRow(view = view, model = model)
            }
        }
        item { Text(stringResource(R.string.project_plates), Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium) }
        itemsIndexed(view.plateList, key = { _, plate -> "plate:" + plate.id }) { index, plate ->
            PlateRow(plate, index, view, model) { renaming = Renaming.Plate(plate.id, plate.name) }
        }
        item {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                OutlinedButton(
                    onClick = { model.perform("add_plate") },
                    enabled = !model.busy && ProjectEditing.enabled(view, "add_plate"),
                    shape = MaterialTheme.shapes.small,
                    contentPadding = compactBtnPadding,
                ) {
                    Text(stringResource(R.string.project_add_plate))
                }
                OutlinedButton(
                    onClick = { model.inspector.open(InspectorPanel.Settings("project")) },
                    enabled = !model.busy && view.ready,
                    shape = MaterialTheme.shapes.small,
                    contentPadding = compactBtnPadding,
                ) {
                    Text(stringResource(R.string.project_settings_title))
                }
            }
        }
        item { Text(stringResource(R.string.project_objects), Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium) }
        items(view.rows, key = { "row:" + text(it.key) }) { row -> TreeRow(row, view, model) { renaming = Renaming.Entity(it.entity, it.name) } }
        if (view.totalRows > view.rows.size) {
            item { Text(stringResource(R.string.project_more_rows, view.totalRows - view.rows.size), style = MaterialTheme.typography.bodySmall) }
        }
        // The selection's filament, one press away (the browser's selection filament bar).
        item(key = "filament-bar") {
            SelectionFilamentBar(
                view.filaments,
                model.filamentStatus,
                model.busy,
                onAssign = { id, name -> model.assignFilament(id, name) },
                onChangeModelColors = { model.openChangeModelColors() },
            )
        }
        // The transform inspector of the selected instance, under the tree.
        view.inspector?.let { inspector ->
            items(TransformInspector.TOOLS, key = { "inspector:" + it.name }) { tool ->
                InspectorTool(tool, inspector.fields(tool).texts, model.inspectorEdits, ProjectEditing.enabled(view, TransformInspector.action(tool))) {
                    model.editTransform(tool, it)
                }
            }
        }
        // The semantic editor's volume roles for the selected part (a hint for an object, instance or range).
        volumeRoleItems(model.inspector)
        // The inspector's other panels, as the tree's Settings and Layer ranges rows open them.
        inspectorPanel(model.inspector, settingsSideBySide(widthDp))
        // The browser's Tools: the Simplify panel.
        item(key = "simplify") { SimplifyPanel(view, model) }
        item(key = "dropbox") {
            val enabled = view.ready && !model.busy
            val endpoint = prepare.state.connection.endpoint
            val serverToken = prepare.state.token
            val hasTransfer = model.lastDropboxTransfer != null
            var dropboxExpanded by rememberSaveable(hasTransfer) { mutableStateOf(hasTransfer) }
            dev.orcaxr.nativeapp.ui.studio.StudioCollapsibleCard(
                title = stringResource(R.string.project_dropbox_heading),
                expanded = dropboxExpanded,
                onToggle = { dropboxExpanded = !dropboxExpanded },
                subtitle = model.lastDropboxTransfer?.filename,
                paneWidthDp = widthDp,
            ) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    OutlinedButton(
                        onClick = { model.sendToDropbox(endpoint, serverToken) },
                        enabled = enabled,
                        shape = MaterialTheme.shapes.small,
                        contentPadding = compactBtnPadding,
                    ) { Text(stringResource(R.string.project_dropbox_send)) }
                    OutlinedButton(
                        onClick = { model.receiveLatestFromDropbox(endpoint, serverToken) },
                        enabled = enabled,
                        shape = MaterialTheme.shapes.small,
                        contentPadding = compactBtnPadding,
                    ) { Text(stringResource(R.string.project_dropbox_receive)) }
                    OutlinedButton(
                        onClick = {
                            dropboxCodeDraft = ""
                            claimingDropbox = true
                        },
                        enabled = enabled,
                        shape = MaterialTheme.shapes.small,
                        contentPadding = compactBtnPadding,
                    ) { Text(stringResource(R.string.project_dropbox_claim_code)) }
                }
                model.lastDropboxTransfer?.let { receipt ->
                    OutlinedCard(
                        modifier = Modifier.fillMaxWidth(),
                        shape = MaterialTheme.shapes.small,
                        colors = CardDefaults.outlinedCardColors(
                            containerColor = MaterialTheme.colorScheme.surfaceContainer,
                        ),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                    ) {
                        Row(
                            Modifier.fillMaxWidth().padding(10.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(Modifier.weight(1f)) {
                                Text(receipt.filename, style = MaterialTheme.typography.bodyMedium)
                                Text(
                                    stringResource(R.string.project_dropbox_ready_hint),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            TextButton(
                                onClick = {
                                    val clipboard = context.getSystemService(android.content.ClipboardManager::class.java)
                                    clipboard?.setPrimaryClip(
                                        android.content.ClipData.newPlainText("OrcaXR transfer code", receipt.transferCode),
                                    )
                                    model.reportMessage(transferCopiedMsg)
                                },
                            ) { Text(stringResource(R.string.project_dropbox_copy_code)) }
                            TextButton(onClick = model::clearDropboxTransfer) {
                                Text(stringResource(R.string.device_dismiss))
                            }
                        }
                    }
                }
            }
        }
        item(key = "auxiliaries") {
            AuxiliariesCard(
                view = view,
                model = model,
                onImport = { importAux.launch(arrayOf("*/*")) },
                onNewFolder = { showAuxNewFolder = true },
                onOpen = { path, suggestedName ->
                    pendingAuxExportPath = path
                    exportAux.launch(suggestedName)
                },
                onRename = { entry -> renamingAux = entry },
            )
        }
        if (model.recent.isNotEmpty()) {
            item { Text(stringResource(R.string.project_recent), Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium) }
            items(model.recent, key = { "recent:" + it.uri }) { entry ->
                Text(
                    entry.name,
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = minTouch)
                        .clickable(enabled = view.ready && !model.busy) { model.openRecent(entry) }
                        .padding(vertical = 8.dp),
                    style = MaterialTheme.typography.bodyLarge,
                )
            }
        }
    }

    renaming?.let { request -> RenameDialog(request, model) { renaming = null } }
    if (showAuxNewFolder) {
        NewAuxiliaryFolderDialog(
            onConfirm = { folderPath ->
                showAuxNewFolder = false
                model.createAuxiliaryFolder(folderPath)
            },
            onDismiss = { showAuxNewFolder = false },
        )
    }
    renamingAux?.let { entry ->
        RenameAuxiliaryDialog(
            entry = entry,
            onConfirm = { oldPath, newPath ->
                renamingAux = null
                model.renameAuxiliary(oldPath, newPath)
            },
            onDismiss = { renamingAux = null },
        )
    }
    pickingAuxAction?.let { action ->
        val entries = if (action == "auxiliaries_open") {
            model.auxiliaries.filter { it.kind == ProjectIntents.AuxiliaryEntryKind.File }
        } else {
            model.auxiliaries
        }
        PickAuxiliaryDialog(
            entries = entries,
            onPick = { entry ->
                pickingAuxAction = null
                val path = text(entry.path)
                val name = text(entry.name)
                when (action) {
                    "auxiliaries_open" -> {
                        pendingAuxExportPath = path
                        exportAux.launch(name.ifBlank { "auxiliary.bin" })
                    }
                    "auxiliaries_rename" -> renamingAux = entry
                    "auxiliaries_delete" -> model.deleteAuxiliary(path)
                }
            },
            onDismiss = { pickingAuxAction = null },
        )
    }
    model.pendingSplit?.let { confirmation -> SplitDialog(confirmation, model) }
    model.pendingDiscard?.let { pending ->
        AlertDialog(
            onDismissRequest = { model.answerDiscard(DiscardAnswer.Cancel) },
            title = { Text(stringResource(R.string.project_discard_title, pending.name)) },
            text = { Text(stringResource(R.string.project_discard_detail), Modifier.verticalScroll(rememberScrollState())) },
            confirmButton = {
                Row {
                    TextButton(onClick = { model.answerDiscard(DiscardAnswer.Discard) }) { Text(stringResource(R.string.project_discard)) }
                    TextButton(onClick = { model.answerDiscard(DiscardAnswer.Save) }) { Text(stringResource(R.string.project_guard_save)) }
                }
            },
            dismissButton = { TextButton(onClick = { model.answerDiscard(DiscardAnswer.Cancel) }) { Text(stringResource(R.string.device_cancel)) } },
        )
    }
    model.pendingConflict?.let { pending ->
        AlertDialog(
            onDismissRequest = { model.answerConflict(ConflictAnswer.Cancel) },
            title = { Text(stringResource(R.string.project_conflict_title, pending.name)) },
            text = { Text(stringResource(R.string.project_conflict_detail), Modifier.verticalScroll(rememberScrollState())) },
            confirmButton = {
                Row {
                    TextButton(onClick = { model.answerConflict(ConflictAnswer.Overwrite) }) { Text(stringResource(R.string.project_overwrite)) }
                    TextButton(onClick = { model.answerConflict(ConflictAnswer.SaveAs) }) { Text(stringResource(R.string.project_save_as)) }
                }
            },
            dismissButton = { TextButton(onClick = { model.answerConflict(ConflictAnswer.Cancel) }) { Text(stringResource(R.string.device_cancel)) } },
        )
    }
    model.pendingThreeMf?.let { pending ->
        AlertDialog(
            onDismissRequest = { model.answerThreeMf(ThreeMfChoice.Cancel) },
            title = { Text(stringResource(R.string.project_intake_title, pending.filename)) },
            text = { Text(stringResource(R.string.project_intake_detail), Modifier.verticalScroll(rememberScrollState())) },
            confirmButton = {
                Row {
                    TextButton(onClick = { model.answerThreeMf(ThreeMfChoice.Geometry) }) { Text(stringResource(R.string.project_intake_import_geometry)) }
                    TextButton(onClick = { model.answerThreeMf(ThreeMfChoice.Project) }) { Text(stringResource(R.string.project_intake_open_project)) }
                }
            },
            dismissButton = { TextButton(onClick = { model.answerThreeMf(ThreeMfChoice.Cancel) }) { Text(stringResource(R.string.device_cancel)) } },
        )
    }
    model.pendingImport?.let { pending ->
        AlertDialog(
            onDismissRequest = { model.answerImport(false) },
            title = { Text(stringResource(R.string.project_import_title, pending.filename)) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(stringResource(R.string.project_import_objects, pending.objects))
                    for (notice in pending.notices) Text("• $notice", style = MaterialTheme.typography.bodySmall)
                    if (pending.blocked) Text(stringResource(R.string.project_import_blocked))
                }
            },
            confirmButton = {
                TextButton(onClick = { model.answerImport(true) }, enabled = !pending.blocked) {
                    Text(stringResource(if (pending.acknowledgements.isEmpty()) R.string.project_import_confirm else R.string.project_import_accept))
                }
            },
            dismissButton = { TextButton(onClick = { model.answerImport(false) }) { Text(stringResource(R.string.device_cancel)) } },
        )
    }
    if (claimingDropbox) {
        AlertDialog(
            onDismissRequest = { claimingDropbox = false },
            title = { Text(stringResource(R.string.project_dropbox_claim_code)) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(stringResource(R.string.project_dropbox_claim_prompt), style = MaterialTheme.typography.bodySmall)
                    OutlinedTextField(
                        value = dropboxCodeDraft,
                        onValueChange = { dropboxCodeDraft = it },
                        label = { Text(stringResource(R.string.project_dropbox_claim_placeholder)) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val code = dropboxCodeDraft.trim()
                        claimingDropbox = false
                        if (code.isNotEmpty()) {
                            model.receiveDropboxWithCode(
                                rawCode = code,
                                fallbackEndpoint = prepare.state.connection.endpoint,
                                serverToken = prepare.state.token,
                            )
                        }
                    },
                    enabled = dropboxCodeDraft.isNotBlank(),
                ) { Text(stringResource(R.string.project_dropbox_receive)) }
            },
            dismissButton = {
                TextButton(onClick = { claimingDropbox = false }) { Text(stringResource(R.string.device_cancel)) }
            },
        )
    }
}

@Composable
private fun Recovered(entry: ProjectRecovery.Entry, model: ProjectModel, enabled: Boolean) {
    val captured = remember(entry.capturedAtMs) {
        DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(entry.capturedAtMs))
    }
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(stringResource(R.string.project_recovered_title, entry.projectName), style = MaterialTheme.typography.titleSmall)
            Text(
                stringResource(if (entry.damaged) R.string.project_recovered_damaged else R.string.project_recovered_detail, captured),
                style = MaterialTheme.typography.bodySmall,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (!entry.damaged) Button(onClick = { model.restore(entry) }, enabled = enabled) { Text(stringResource(R.string.project_restore)) }
                OutlinedButton(onClick = { model.discardRecovered(entry) }, enabled = enabled) { Text(stringResource(R.string.project_discard)) }
            }
        }
    }
}

/** What the rename dialog renames: an object or part of the tree, or a plate of the plate bar. */
private sealed interface Renaming {
    val name: String
    data class Entity(val entity: ProjectIntents.ObjectTreeEntity, override val name: String) : Renaming
    data class Plate(val id: String, override val name: String) : Renaming
}

private enum class ProjectMenuKind { Edit, Add, View, Help }

/**
 * Compact `SingleChoiceSegmentedButtonRow` opening the existing `Edit`, `Add`, `View`, and `Help`
 * `DropdownMenu`s with Back-dismissal and full action-section fidelity.
 */
@Composable
private fun ProjectMenusSegmentedRow(view: ProjectView, model: ProjectModel) {
    var openMenu by remember { mutableStateOf<ProjectMenuKind?>(null) }
    val enabled = view.ready && !model.busy
    val entries = listOf(
        ProjectMenuKind.Edit to R.string.project_edit_menu,
        ProjectMenuKind.Add to R.string.project_add_menu,
        ProjectMenuKind.View to R.string.project_view_menu,
        ProjectMenuKind.Help to R.string.project_help_menu,
    )
    Box(Modifier.fillMaxWidth()) {
        SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
            entries.forEachIndexed { index, (kind, labelRes) ->
                SegmentedButton(
                    selected = openMenu == kind,
                    onClick = { openMenu = if (openMenu == kind) null else kind },
                    enabled = enabled,
                    shape = SegmentedButtonDefaults.itemShape(index = index, count = entries.size),
                    icon = {},
                ) {
                    Text(
                        text = stringResource(labelRes),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        DropdownMenu(
            expanded = openMenu == ProjectMenuKind.Edit,
            onDismissRequest = { openMenu = null },
        ) {
            fun choose(action: ProjectActionState) {
                openMenu = null
                model.perform(action.id)
            }
            for (action in ProjectEditing.editMenu(view)) ActionMenuItem(action, onClick = { choose(action) })
            HorizontalDivider()
            for (action in ProjectEditing.placementMenu(view)) ToolMenuItem(action, model) { choose(action) }
            HorizontalDivider()
            for (action in ProjectEditing.toolsMenu(view)) ToolMenuItem(action, model) { choose(action) }
        }
        DropdownMenu(
            expanded = openMenu == ProjectMenuKind.Add,
            onDismissRequest = { openMenu = null },
        ) {
            for (action in ProjectEditing.addMenu(view)) {
                ActionMenuItem(action) {
                    openMenu = null
                    model.perform(action.id)
                }
            }
        }
        DropdownMenu(
            expanded = openMenu == ProjectMenuKind.View,
            onDismissRequest = { openMenu = null },
        ) {
            for (action in ProjectEditing.viewMenu(view)) {
                val on = model.viewToggleActive(action.id)
                ActionMenuItem(action, trailing = if (on) "✓" else null) {
                    openMenu = null
                    model.perform(action.id)
                }
            }
        }
        DropdownMenu(
            expanded = openMenu == ProjectMenuKind.Help,
            onDismissRequest = { openMenu = null },
        ) {
            for (action in ProjectEditing.helpMenu(view)) {
                ActionMenuItem(action) {
                    openMenu = null
                    model.perform(action.id)
                }
            }
        }
    }
}

/** A menu entry that may be a Workspace tool (Lay flat, Measure): checked while it is on, and choosable then to end it. */
@Composable
private fun ToolMenuItem(action: ProjectActionState, model: ProjectModel, onClick: () -> Unit) {
    val on = model.toolActive(action.id)
    Box(if (AppActions.isTool(action.id)) Modifier.semantics { selected = on } else Modifier) {
        ActionMenuItem(action, enabled = action.enabled || on, trailing = if (on) "✓" else null, onClick = onClick)
    }
}

/**
 * One transform tool of the inspector, using 3-up [dev.orcaxr.nativeapp.ui.studio.StudioNumericField]s
 * preserving `contentDescription = "$title $axis"`, hardware `Enter` (retaining focus) / `Escape`,
 * and non-`EditText` semantics for `android-inspector-smoke.py`.
 */
@Composable
private fun InspectorTool(tool: TransformTool, shown: List<String>, edits: Int, enabled: Boolean, onEdit: (List<String>) -> Unit) {
    val title = stringResource(
        when (tool) {
            TransformTool.MOVE -> R.string.project_inspector_move
            TransformTool.ROTATE -> R.string.project_inspector_rotate
            TransformTool.SCALE -> R.string.project_inspector_scale
        },
    )
    val axes = listOf(stringResource(R.string.project_inspector_x), stringResource(R.string.project_inspector_y), stringResource(R.string.project_inspector_z))
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(title, style = MaterialTheme.typography.titleSmall)
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            for (axis in 0 until TransformInspector.AXES) {
                val description = "$title ${axes[axis]}"
                dev.orcaxr.nativeapp.ui.studio.StudioNumericField(
                    label = axes[axis],
                    value = shown[axis],
                    onCommit = { nextText ->
                        val updated = shown.toMutableList().also { it[axis] = nextText }
                        val change = TransformInspector.change(shown[axis], updated, axis)
                        if (change != null) {
                            onEdit(change)
                            true
                        } else {
                            nextText.trim() == shown[axis]
                        }
                    },
                    contentDescription = description,
                    enabled = enabled,
                    resetKey = edits,
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

/**
 * One plate of the plate bar (the browser's plate manager): the active one
 * marked, tapped to activate; its printing switch; and its own actions —
 * rename, move up or down, duplicate, delete — each on this plate.
 */
@Composable
private fun PlateRow(plate: ProjectPlateState, index: Int, view: ProjectView, model: ProjectModel, onRename: () -> Unit) {
    val enabled = view.ready && !model.busy
    var open by remember { mutableStateOf(false) }
    val activate = stringResource(R.string.project_activate_plate)
    val include = stringResource(R.string.project_set_plate_printable)
    Row(
        Modifier.fillMaxWidth().clickable(enabled = enabled && !plate.active) { model.activatePlate(plate.id) },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(
            selected = plate.active,
            onClick = { model.activatePlate(plate.id) },
            enabled = enabled,
            modifier = Modifier.semantics { contentDescription = "$activate: ${plate.name}" },
        )
        Text(plate.name, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
        Checkbox(
            checked = plate.printable,
            onCheckedChange = { model.setPlatePrintable(plate.id, it) },
            enabled = enabled,
            modifier = Modifier.semantics { contentDescription = "$include: ${plate.name}" },
        )
        Box {
            val actions = stringResource(R.string.project_plate_actions, plate.name)
            TextButton(onClick = { open = true }, enabled = enabled, modifier = Modifier.semantics { contentDescription = actions }) { Text("⋮") }
            DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                fun choose(action: () -> Unit) {
                    open = false
                    action()
                }
                val count = view.plateList.size
                DropdownMenuItem(text = { Text(stringResource(R.string.project_rename_plate)) }, onClick = { choose(onRename) })
                DropdownMenuItem(text = { Text(stringResource(R.string.project_plate_move_up)) }, onClick = { choose { model.movePlate(plate.id, -1) } }, enabled = index > 0)
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.project_plate_move_down)) },
                    onClick = { choose { model.movePlate(plate.id, 1) } },
                    enabled = index < count - 1,
                )
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.project_plate_duplicate)) },
                    onClick = { choose { model.duplicatePlate(plate.id) } },
                    enabled = count < ProjectWorkspace.MAX_PROJECT_PLATES,
                )
                DropdownMenuItem(text = { Text(stringResource(R.string.project_delete_plate)) }, onClick = { choose { model.deletePlate(plate.id) } }, enabled = count > 1)
            }
        }
    }
}

/**
 * One row of the plates-and-objects tree, as the browser's Objects panel
 * shows it: indented by level, opened and closed by its disclosure,
 * highlighted when its entity is selected. A tap selects it (Ctrl/Meta
 * toggles, Shift extends a range, from a hardware keyboard), its check box
 * toggles it, and a long-press — or a secondary click, the keyboard's menu
 * key or Shift+F10 — opens its menu: Rename for an object or part, then the
 * catalogue's actions in their sections (the scene's menu for the row's
 * kind), which act on the selection — without changing the selection, as the
 * browser's Objects panel does.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun TreeRow(row: ProjectIntents.ObjectTreeRow, view: ProjectView, model: ProjectModel, onRename: (ProjectEditing.Choice.Rename) -> Unit) {
    val key = text(row.key)
    val label = text(row.label)
    var menu by remember { mutableStateOf(false) }
    var modifiers by remember { mutableStateOf(PointerKeyboardModifiers(0)) }
    val selectable = ProjectEditing.selectable(row)
    // A Settings or Layer ranges row opens the inspector's panel for its node instead of selecting.
    val opens = InspectorRows.opens(row)
    val choices = if (menu) ProjectEditing.rowMenu(row, view) else emptyList()
    val actions = stringResource(R.string.project_plate_actions, label)
    Box {
        Row(
            Modifier.fillMaxWidth()
                .background(if (row.selected) MaterialTheme.colorScheme.secondaryContainer else Color.Transparent)
                .pointerInput(Unit) {
                    // The keyboard's modifiers as the pointer goes down: what a click activates with. A secondary
                    // click (the mouse's right button) opens the row's menu, as the browser's `contextmenu` does.
                    awaitPointerEventScope {
                        while (true) {
                            val event = awaitPointerEvent(PointerEventPass.Initial)
                            modifiers = event.keyboardModifiers
                            if (event.type == PointerEventType.Press && event.buttons.isSecondaryPressed) {
                                event.changes.forEach { it.consume() }
                                menu = true
                            }
                        }
                    }
                }
                // The keyboard's menu key, or Shift+F10, opens it too, as the browser's Objects panel lets them.
                .onKeyEvent { event ->
                    val opens = event.key == Key.Menu || (event.key == Key.F10 && event.isShiftPressed)
                    if (opens && event.type == KeyEventType.KeyUp && selectable) menu = true
                    opens
                }
                .combinedClickable(
                    enabled = selectable || opens != null,
                    onClick = {
                        if (opens != null) model.inspector.open(opens)
                        else model.selectRow(key, ProjectEditing.rowMode(modifiers.isShiftPressed, modifiers.isCtrlPressed || modifiers.isMetaPressed))
                    },
                    // As the browser's Objects panel: the menu opens without changing the selection.
                    // TalkBack offers it as the row's long-press action, named for the row.
                    onLongClickLabel = actions,
                    onLongClick = { menu = true },
                )
                .semantics { selected = row.selected }
                .padding(start = (16 * row.level.coerceIn(0L, 6L)).toInt().dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            when (row.expansion) {
                ProjectIntents.ObjectTreeRowExpansion.Leaf -> Spacer(Modifier.size(40.dp))
                else -> {
                    val open = row.expansion == ProjectIntents.ObjectTreeRowExpansion.Expanded
                    val description = stringResource(if (open) R.string.project_row_collapse else R.string.project_row_expand, label)
                    TextButton(onClick = { model.toggleRow(key) }, modifier = Modifier.size(40.dp).semantics { contentDescription = description }) {
                        Text(if (open) "▾" else "▸")
                    }
                }
            }
            if (selectable) {
                val description = stringResource(R.string.project_row_select, label)
                Checkbox(
                    checked = row.selected,
                    onCheckedChange = { model.selectRow(key, ProjectRowSelection.Toggle) },
                    modifier = Modifier.semantics { contentDescription = description },
                )
            }
            Column(Modifier.weight(1f).padding(vertical = 6.dp)) {
                Text(label, style = MaterialTheme.typography.bodyLarge)
                (row.description as? ProjectIntents.OptionalText.Value)?.let { Text(text(it.value), style = MaterialTheme.typography.bodySmall) }
                TreeIndicators(row)
            }
        }
        DropdownMenu(expanded = menu && choices.isNotEmpty(), onDismissRequest = { menu = false }) {
            // The Objects panel's own Rename first, then the catalogue's menu for the row in its sections.
            for (choice in choices) if (choice is ProjectEditing.Choice.Rename) {
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.project_rename)) },
                    onClick = {
                        menu = false
                        onRename(choice)
                    },
                    modifier = Modifier.pointerHoverIcon(PointerIcon.Hand),
                )
            }
            val actions = choices.filterIsInstance<ProjectEditing.Choice.Action>().map { it.state }
            val sections = remember(actions) { ActionPresentation.arrange(actions, ActionArrangement.CONTEXT) { it.id } }
            ActionSections(sections, enabled = { !model.busy && (it.enabled || model.toolActive(it.id)) }) { action ->
                menu = false
                model.perform(action.id)
            }
        }
    }
}

/** Renames an object, part or plate: the name trimmed and bounded as the browser takes it, a plate's checked as its plate manager checks it. */
@Composable
private fun RenameDialog(request: Renaming, model: ProjectModel, close: () -> Unit) {
    var name by remember(request) { mutableStateOf(request.name) }
    val problem = if (request is Renaming.Plate) ProjectNames.plateNameProblem(name) else null
    val blank = ProjectNames.trim(name).isEmpty()
    AlertDialog(
        onDismissRequest = close,
        title = { Text(stringResource(R.string.project_rename_title, request.name)) },
        text = {
            OutlinedTextField(
                name, { name = it },
                label = { Text(stringResource(R.string.project_rename_name)) },
                singleLine = true,
                isError = problem != null,
                supportingText = problem?.let { { Text(it) } },
                modifier = Modifier.fillMaxWidth(),
            )
        },
        confirmButton = {
            TextButton(
                onClick = {
                    close()
                    when (request) {
                        is Renaming.Entity -> model.rename(request.entity, name)
                        is Renaming.Plate -> model.renamePlate(request.id, name)
                    }
                },
                enabled = problem == null && !blank,
            ) { Text(stringResource(R.string.project_guard_save)) }
        },
        dismissButton = { TextButton(onClick = close) { Text(stringResource(R.string.device_cancel)) } },
    )
}

@Composable
private fun AuxiliariesCard(
    view: ProjectView,
    model: ProjectModel,
    onImport: () -> Unit,
    onNewFolder: () -> Unit,
    onOpen: (String, String) -> Unit,
    onRename: (ProjectIntents.AuxiliaryEntryView) -> Unit,
) {
    val busy = !view.ready || model.busy
    val minTouch = LocalMinimumInteractiveComponentSize.current
    val compactBtnPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp)
    OutlinedCard(
        modifier = Modifier.fillMaxWidth(),
        shape = MaterialTheme.shapes.medium,
        colors = CardDefaults.outlinedCardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
        ),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                stringResource(R.string.project_auxiliaries),
                Modifier.semantics { heading() },
                style = MaterialTheme.typography.titleMedium,
            )
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                OutlinedButton(
                    onClick = onImport,
                    enabled = !busy,
                    shape = MaterialTheme.shapes.small,
                    contentPadding = compactBtnPadding,
                ) {
                    Text(stringResource(R.string.project_aux_import))
                }
                OutlinedButton(
                    onClick = onNewFolder,
                    enabled = !busy,
                    shape = MaterialTheme.shapes.small,
                    contentPadding = compactBtnPadding,
                ) {
                    Text(stringResource(R.string.project_aux_new_folder))
                }
            }
            if (model.auxiliaries.isEmpty()) {
                Text(
                    stringResource(R.string.project_aux_empty),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                for (entry in model.auxiliaries) {
                    val path = text(entry.path)
                    val name = text(entry.name)
                    val isFolder = entry.kind == ProjectIntents.AuxiliaryEntryKind.Folder
                    val mediaType = (entry.mediaType as? ProjectIntents.OptionalText.Value)?.let { text(it.value) }
                    var rowMenuOpen by remember(path) { mutableStateOf(false) }
                    val actionsLabel = stringResource(R.string.project_plate_actions, name.ifBlank { path })
                    HorizontalDivider()
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .heightIn(min = minTouch)
                            .padding(vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Column(Modifier.weight(1f)) {
                            Text(
                                if (isFolder) "$path/" else path,
                                style = MaterialTheme.typography.bodyMedium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            val subtitle = if (isFolder) {
                                stringResource(R.string.project_aux_folder)
                            } else {
                                buildString {
                                    append("${entry.byteLength} B")
                                    if (!mediaType.isNullOrEmpty()) append(" · $mediaType")
                                }
                            }
                            Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Box {
                            IconButton(
                                onClick = { rowMenuOpen = true },
                                enabled = !busy,
                                modifier = Modifier
                                    .size(minTouch)
                                    .semantics { contentDescription = actionsLabel },
                            ) {
                                Text("⋮", style = MaterialTheme.typography.titleMedium)
                            }
                            DropdownMenu(expanded = rowMenuOpen, onDismissRequest = { rowMenuOpen = false }) {
                                if (!isFolder) {
                                    DropdownMenuItem(
                                        text = { Text(stringResource(R.string.project_aux_open)) },
                                        onClick = {
                                            rowMenuOpen = false
                                            onOpen(path, name.ifBlank { "auxiliary.bin" })
                                        },
                                    )
                                }
                                DropdownMenuItem(
                                    text = { Text(stringResource(R.string.project_rename)) },
                                    onClick = {
                                        rowMenuOpen = false
                                        onRename(entry)
                                    },
                                )
                                DropdownMenuItem(
                                    text = { Text(stringResource(R.string.prepare_remove)) },
                                    onClick = {
                                        rowMenuOpen = false
                                        model.deleteAuxiliary(path)
                                    },
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun NewAuxiliaryFolderDialog(
    onConfirm: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    var folderPath by remember { mutableStateOf("Auxiliaries/Notes") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.project_aux_new_folder_title)) },
        text = {
            OutlinedTextField(
                value = folderPath,
                onValueChange = { folderPath = it },
                label = { Text(stringResource(R.string.project_aux_path_label)) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
        },
        confirmButton = {
            TextButton(
                onClick = { onConfirm(folderPath) },
                enabled = folderPath.trim().isNotEmpty(),
            ) {
                Text(stringResource(R.string.project_aux_create))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.device_cancel)) }
        },
    )
}

@Composable
private fun RenameAuxiliaryDialog(
    entry: ProjectIntents.AuxiliaryEntryView,
    onConfirm: (String, String) -> Unit,
    onDismiss: () -> Unit,
) {
    val currentPath = remember(entry) { text(entry.path) }
    var targetPath by remember(entry) { mutableStateOf(currentPath) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.project_rename_title, currentPath)) },
        text = {
            OutlinedTextField(
                value = targetPath,
                onValueChange = { targetPath = it },
                label = { Text(stringResource(R.string.project_aux_path_label)) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
        },
        confirmButton = {
            TextButton(
                onClick = { onConfirm(currentPath, targetPath) },
                enabled = targetPath.trim().isNotEmpty() && targetPath.trim() != currentPath,
            ) {
                Text(stringResource(R.string.project_guard_save))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.device_cancel)) }
        },
    )
}

@Composable
private fun PickAuxiliaryDialog(
    entries: List<ProjectIntents.AuxiliaryEntryView>,
    onPick: (ProjectIntents.AuxiliaryEntryView) -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.project_aux_choose_title)) },
        text = {
            if (entries.isEmpty()) {
                Text(stringResource(R.string.project_aux_empty))
            } else {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    for (entry in entries) {
                        val path = text(entry.path)
                        val label = if (entry.kind == ProjectIntents.AuxiliaryEntryKind.Folder) "$path/" else path
                        TextButton(onClick = { onPick(entry) }, modifier = Modifier.fillMaxWidth()) {
                            Text(label, modifier = Modifier.fillMaxWidth())
                        }
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.device_cancel)) }
        },
    )
}

private const val MIME_3MF = "model/3mf"
