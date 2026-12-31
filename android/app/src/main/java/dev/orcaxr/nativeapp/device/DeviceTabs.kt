package dev.orcaxr.nativeapp.device

import android.graphics.BitmapFactory
import androidx.annotation.StringRes
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import dev.orcaxr.core.PrinterStorage
import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.shell.tabMovesFocus
import kotlinx.coroutines.delay

private fun text(units: List<Int>) = String(CharArray(units.size) { units[it].toChar() })

/** The tabs a connected printer offers, by their names' resources. */
enum class DeviceTab(@StringRes val label: Int) {
    Status(R.string.device_tab_status),
    Files(R.string.device_tab_files),
    History(R.string.device_tab_history),
    Console(R.string.device_tab_console),
    Camera(R.string.device_tab_camera),
}

@Composable
fun FilesTab(model: DeviceModel) {
    val view = model.files
    var filter by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(Unit) { if (view.listing == null) model.openFolder("") }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (view.path.isNotEmpty()) {
                OutlinedButton(onClick = { model.openFolder(view.path.substringBeforeLast('/', "")) }) { Text(stringResource(R.string.device_files_up)) }
            }
            OutlinedButton(onClick = { model.openFolder(view.path) }) { Text(stringResource(R.string.device_files_refresh)) }
        }
        OutlinedTextField(
            value = filter,
            onValueChange = { filter = it },
            label = { Text(stringResource(R.string.device_filter_files)) },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        // Selected file card stays at the top so tapping any file in a 200+ file list immediately reveals Print/Delete.
        view.selected?.let { metadata ->
            val path = text(metadata.path)
            val sizeBytes = (metadata.sizeBytes as? ProjectIntents.OptionalFinite.Value)?.value?.toLong() ?: 0L
            val tooLargeForStaticPreview = sizeBytes > dev.orcaxr.core.GcodeFileCache.STATIC_PREVIEW_CAP_BYTES
            Card(Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    view.thumbnail?.let { bmp ->
                        Image(
                            bmp.asImageBitmap(),
                            contentDescription = path.substringAfterLast('/'),
                            modifier = Modifier.fillMaxWidth().heightIn(max = 160.dp),
                        )
                    }
                    Text(path.substringAfterLast('/'), style = MaterialTheme.typography.titleMedium)
                    (metadata.slicer as? ProjectIntents.OptionalPrinterReplyText.Value)?.let { Text(stringResource(R.string.device_files_sliced_by, text(it.value))) }
                    (metadata.estimatedSeconds as? ProjectIntents.OptionalFinite.Value)?.let {
                        Text(stringResource(R.string.device_files_estimated_min, (it.value / 60).toLong()), style = MaterialTheme.typography.bodySmall)
                    }
                    (metadata.layerCount as? ProjectIntents.OptionalFinite.Value)?.let {
                        Text("Layers: ${it.value.toLong()}", style = MaterialTheme.typography.bodySmall)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(onClick = { model.printFile(path) }) { Text(stringResource(R.string.device_files_print)) }
                        OutlinedButton(
                            onClick = { model.previewStoredFile(path) },
                            enabled = !tooLargeForStaticPreview,
                        ) { Text(stringResource(R.string.action_printer_preview_stored_file)) }
                        OutlinedButton(onClick = { model.deleteFile(path) }) { Text(stringResource(R.string.device_files_delete)) }
                    }
                    if (tooLargeForStaticPreview) {
                        Text(
                            "Static 3D preview is capped at 64 MB. Start this file to view it in Live Twin.",
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                }
            }
        }
        Text(if (view.path.isEmpty()) "gcodes" else "gcodes/${view.path}", style = MaterialTheme.typography.labelLarge)
        val listing = view.listing
        if (listing != null) {
            val folder = text(listing.path)
            val join = { name: String -> if (folder.isEmpty()) name else "$folder/$name" }
            val query = filter.trim()
            val directories = if (query.isEmpty()) listing.directories else listing.directories.filter { text(it.name).contains(query, ignoreCase = true) }
            val files = if (query.isEmpty()) listing.files else listing.files.filter { text(it.name).contains(query, ignoreCase = true) }
            for (directory in directories) {
                val name = text(directory.name)
                Text("📁 $name", Modifier.fillMaxWidth().clickable(role = Role.Button) { model.openFolder(join(name)) }.padding(vertical = 6.dp))
            }
            for (file in files) {
                val name = text(file.name)
                val size = (file.sizeBytes as? ProjectIntents.OptionalFinite.Value)
                    ?.let { (PrinterStorage.size(it.value) as? ProjectIntents.OptionalText.Value)?.let { s -> text(s.value) } }
                Column(Modifier.fillMaxWidth().clickable(role = Role.Button) { model.selectFile(join(name)) }.padding(vertical = 6.dp)) {
                    Text(name, style = MaterialTheme.typography.bodyLarge)
                    size?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
                }
            }
            if (directories.isEmpty() && files.isEmpty()) Text(stringResource(R.string.device_folder_empty))
        }
    }
}

@Composable
fun HistoryTab(model: DeviceModel) {
    val view = model.history
    LaunchedEffect(Unit) { if (view.pager == null) model.loadHistory() }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        val sampleCount = view.jobs.size
        val sampleSuffix = if (sampleCount > 0) {
            val completed = view.jobs.count { (job, _) -> job.status == ProjectIntents.PrintHistoryStatus.Completed }
            val pct = (completed * 100) / sampleCount
            " ($pct% success across $sampleCount loaded jobs)"
        } else {
            ""
        }
        if (view.totals.isNotEmpty() || sampleSuffix.isNotEmpty()) {
            Text("${view.totals}$sampleSuffix".trim(), style = MaterialTheme.typography.bodySmall)
        }
        for ((job, jobView) in view.jobs) {
            Column(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(text(job.filename), Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
                    Text(text(jobView.status), style = MaterialTheme.typography.labelMedium)
                }
                val usedMm = (job.filamentUsedMm as? ProjectIntents.OptionalFinite.Value)?.value
                val totalMm = (job.filamentTotalMm as? ProjectIntents.OptionalFinite.Value)?.value
                val totalG = (job.filamentWeightTotalG as? ProjectIntents.OptionalFinite.Value)?.value
                val grams = if (usedMm != null && totalMm != null && totalG != null && usedMm > 0.0 && totalMm > 0.0 && totalG > 0.0) {
                    " (%.1f g)".format(totalG * usedMm / totalMm)
                } else {
                    ""
                }
                Text("${text(jobView.facts)}$grams", style = MaterialTheme.typography.bodySmall)
                if (job.fileExists && job.status != ProjectIntents.PrintHistoryStatus.Completed && usedMm != null && usedMm > 0.0) {
                    TextButton(onClick = {
                        val (_, approxLayer) = model.inspectHistoryStopCached(text(job.filename), usedMm)
                        model.previewStoredFile(text(job.filename), approxLayer)
                    }) {
                        Text(stringResource(R.string.device_history_inspect_stop_layer))
                    }
                }
                if (!job.fileExists) Text(stringResource(R.string.device_no_longer_on_printer), style = MaterialTheme.typography.bodySmall)
            }
        }
        view.pager?.let { pager ->
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = { model.loadHistory(pager.previousStart) }, enabled = pager.hasPrevious) { Text(stringResource(R.string.device_history_newer)) }
                Text(text(pager.label), Modifier.weight(1f).padding(top = 12.dp), style = MaterialTheme.typography.bodySmall)
                OutlinedButton(onClick = { model.loadHistory(pager.nextStart) }, enabled = pager.hasNext) { Text(stringResource(R.string.device_history_older)) }
            }
        }
    }
}

@Composable
fun ConsoleTab(model: DeviceModel) {
    val view = model.console
    var script by rememberSaveable { mutableStateOf("") }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Column(Modifier.fillMaxWidth().heightIn(min = 120.dp)) {
            if (view.lines.isEmpty()) Text(stringResource(R.string.device_console_responses_empty), style = MaterialTheme.typography.bodySmall)
            for (line in view.lines.takeLast(CONSOLE_SHOWN)) {
                val prefix = when (line.kind) {
                    ProjectIntents.ConsoleLineKind.Sent -> "› "
                    ProjectIntents.ConsoleLineKind.Error -> "! "
                    ProjectIntents.ConsoleLineKind.Received -> ""
                }
                Text(prefix + text(line.text), style = MaterialTheme.typography.bodySmall)
            }
        }
        // Several lines of G-code: Tab still moves on rather than typing into the script.
        OutlinedTextField(script, { script = it }, label = { Text(stringResource(R.string.device_console_gcode_label)) }, modifier = Modifier.fillMaxWidth().tabMovesFocus())
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = { model.sendScript(script); script = "" }, enabled = script.isNotBlank()) { Text(stringResource(R.string.device_console_send)) }
            OutlinedButton(onClick = model::loadMacros) { Text(stringResource(R.string.device_console_show_macros)) }
        }
        for (macro in view.macros) MacroRow(model, macro)
    }
}

@Composable
private fun MacroRow(model: DeviceModel, macro: ProjectIntents.PrinterMacro) {
    val values = remember(macro) { mutableStateMapOf<String, String>() }
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(text(macro.name), style = MaterialTheme.typography.titleSmall)
            (macro.description as? ProjectIntents.OptionalPrinterReplyText.Value)?.let { Text(text(it.value), style = MaterialTheme.typography.bodySmall) }
            for (parameter in macro.parameters) {
                val name = text(parameter.name)
                val default = (parameter.defaultValue as? ProjectIntents.OptionalPrinterReplyText.Value)?.let { text(it.value) }
                OutlinedTextField(
                    values[name] ?: "", { values[name] = it }, singleLine = true,
                    label = { Text(if (default != null) "$name (default $default)" else name) },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            TextButton(onClick = { model.runMacro(macro, values.toMap()) }) { Text(stringResource(R.string.device_console_run_macro, text(macro.name))) }
        }
    }
}

@Composable
fun CameraTab(model: DeviceModel, renderActive: Boolean = true) {
    val view = model.cameras
    LaunchedEffect(Unit) { if (view.cameras.isEmpty()) model.loadCameras() }
    // Frames are fetched only while the camera is on screen and the app is in front.
    val lifecycleOwner = LocalLifecycleOwner.current
    val lifecycle by lifecycleOwner.lifecycle.currentStateAsState()
    val camera = view.cameras.getOrNull(view.selected)
    DisposableEffect(model, lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE) {
                model.cancelCameraFrame()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            model.cancelCameraFrame()
        }
    }
    LaunchedEffect(camera, lifecycle.isAtLeast(Lifecycle.State.RESUMED), renderActive) {
        if (!renderActive || camera == null || !lifecycle.isAtLeast(Lifecycle.State.RESUMED)) {
            if (!renderActive) model.cancelCameraFrame()
            return@LaunchedEffect
        }
        while (true) {
            model.fetchFrame()
            delay(model.pollIntervalMs())
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (view.cameras.isEmpty()) Text(stringResource(R.string.device_camera_none))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            view.cameras.forEachIndexed { index, each ->
                OutlinedButton(onClick = { model.selectCamera(index) }, enabled = index != view.selected) { Text(text(each.name)) }
            }
        }
        camera?.let { selected ->
            Text(view.description, style = MaterialTheme.typography.bodySmall)
            (selected.unsupportedReason as? ProjectIntents.OptionalPrinterReplyText.Value)?.let { Text(text(it.value)) }
            val bitmap = view.bitmap ?: remember(view.frame) { view.frame?.let { BitmapFactory.decodeByteArray(it, 0, it.size) } }
            if (bitmap != null) {
                Image(
                    bitmap.asImageBitmap(),
                    contentDescription = stringResource(R.string.device_camera_frame_description, text(selected.name)),
                    modifier = Modifier.fillMaxWidth().graphicsLayer {
                        // How the camera is mounted.
                        rotationZ = selected.rotationDegrees.toFloat()
                        scaleX = if (selected.flipHorizontal) -1f else 1f
                        scaleY = if (selected.flipVertical) -1f else 1f
                    },
                )
            } else if (view.failure == null) {
                Text(stringResource(R.string.device_camera_waiting), style = MaterialTheme.typography.bodySmall)
            }
            view.failure?.let { Text(it, style = MaterialTheme.typography.bodySmall) }
        }
    }
}

private const val CONSOLE_SHOWN = 40
