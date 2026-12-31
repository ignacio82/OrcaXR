package dev.orcaxr.nativeapp.widget

import android.appwidget.AppWidgetManager
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import dev.orcaxr.core.AppCredentialVault
import dev.orcaxr.core.PrinterDirectory
import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.nativeapp.MainActivity
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.device.PreferencesTextStore
import dev.orcaxr.nativeapp.send.PrinterMonitorCoordinator
import dev.orcaxr.nativeapp.theme.OrcaTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class PrinterCameraWidgetConfigureActivity : ComponentActivity() {

    private var appWidgetId = AppWidgetManager.INVALID_APPWIDGET_ID
    private val http by lazy { PrinterMonitorCoordinator.lanHttpClient(this) }

    private fun text(units: List<Int>) = String(CharArray(units.size) { units[it].toChar() })

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setResult(RESULT_CANCELED)

        appWidgetId = intent?.extras?.getInt(
            AppWidgetManager.EXTRA_APPWIDGET_ID,
            AppWidgetManager.INVALID_APPWIDGET_ID,
        ) ?: AppWidgetManager.INVALID_APPWIDGET_ID

        if (appWidgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
            finish()
            return
        }

        val store = PreferencesTextStore(this, "orcaxr.printers", "directory")
        val directory = PrinterDirectory.load(store.read())
        val printers = directory.printers

        setContent {
            OrcaTheme(dark = true) {
                Scaffold(
                    containerColor = MaterialTheme.colorScheme.background,
                ) { innerPadding ->
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(innerPadding)
                            .padding(16.dp),
                    ) {
                        if (printers.isEmpty()) {
                            EmptyPrintersState()
                        } else {
                            ConfigureContent(
                                printers = printers.map { entry ->
                                    PrinterItem(
                                        id = text(entry.id),
                                        name = text(entry.name),
                                        host = text(entry.host),
                                        port = entry.port.toInt(),
                                    )
                                },
                            )
                        }
                    }
                }
            }
        }
    }

    private data class PrinterItem(
        val id: String,
        val name: String,
        val host: String,
        val port: Int,
    )

    @Composable
    private fun EmptyPrintersState() {
        Column(
            modifier = Modifier.fillMaxSize(),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text(
                text = stringResource(R.string.widget_camera_no_printers),
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurface,
            )
            Spacer(modifier = Modifier.height(16.dp))
            Button(
                onClick = {
                    startActivity(Intent(this@PrinterCameraWidgetConfigureActivity, MainActivity::class.java))
                    finish()
                },
            ) {
                Text("Open OrcaXR")
            }
        }
    }

    @Composable
    private fun ConfigureContent(printers: List<PrinterItem>) {
        var selectedPrinterIndex by remember { mutableIntStateOf(0) }
        val selectedPrinter = printers.getOrNull(selectedPrinterIndex) ?: printers.first()

        var webcams by remember { mutableStateOf<List<ProjectIntents.PrinterCamera>>(emptyList()) }
        var loadingWebcams by remember { mutableStateOf(false) }
        var selectedWebcamUid by remember { mutableStateOf("") }
        var previewBitmap by remember { mutableStateOf<Bitmap?>(null) }
        var loadingPreview by remember { mutableStateOf(false) }

        // Query webcams when selected printer changes via shared Rust `orcaxr-printer::camera`.
        LaunchedEffect(selectedPrinter) {
            loadingWebcams = true
            webcams = emptyList()
            previewBitmap = null
            withContext(Dispatchers.IO) {
                try {
                    val apiKey = AppCredentialVault.shared(this@PrinterCameraWidgetConfigureActivity).current
                        .printerApiKeys.firstOrNull { text(it.key) == selectedPrinter.id }?.let { text(it.secret) }
                    val list = PrinterCameraWidgetFetcher.queryCamerasViaCore(
                        http,
                        selectedPrinter.host,
                        selectedPrinter.port,
                        apiKey,
                        hasU1CameraMonitor = true,
                    )
                    webcams = list
                    selectedWebcamUid = list.firstOrNull { it.enabled }?.let { text(it.uid) }
                        ?: list.firstOrNull()?.let { text(it.uid) } ?: ""
                } catch (_: Exception) {
                    webcams = emptyList()
                } finally {
                    loadingWebcams = false
                }
            }
        }

        val selectedWebcam = webcams.firstOrNull { text(it.uid) == selectedWebcamUid }

        // Fetch live preview through `orcaxr-printer::camera` (zero X-Api-Key leak on direct URLs).
        LaunchedEffect(selectedWebcam, selectedPrinter) {
            if (selectedWebcam == null) {
                previewBitmap = null
                return@LaunchedEffect
            }
            loadingPreview = true
            withContext(Dispatchers.IO) {
                try {
                    val apiKey = AppCredentialVault.shared(this@PrinterCameraWidgetConfigureActivity).current
                        .printerApiKeys.firstOrNull { text(it.key) == selectedPrinter.id }?.let { text(it.secret) }
                    val baseUrl = PrinterCameraWidgetFetcher.baseUrl(selectedPrinter.host, selectedPrinter.port)
                    val bytes = PrinterCameraWidgetFetcher.fetchCameraSnapshotBytes(
                        http,
                        baseUrl,
                        selectedWebcam,
                        apiKey,
                    )
                    previewBitmap = bytes?.let {
                        PrinterCameraWidgetFetcher.decodeAndBoundBitmap(
                            it,
                            PrinterCameraWidgetFetcher.MAX_IMAGE_WIDTH,
                            PrinterCameraWidgetFetcher.MAX_IMAGE_HEIGHT,
                            selectedWebcam.rotationDegrees.toInt(),
                            selectedWebcam.flipHorizontal,
                            selectedWebcam.flipVertical,
                        )
                    }
                } catch (_: Exception) {
                    previewBitmap = null
                } finally {
                    loadingPreview = false
                }
            }
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Text(
                text = stringResource(R.string.widget_camera_configure_title),
                style = MaterialTheme.typography.headlineSmall,
                color = MaterialTheme.colorScheme.onBackground,
            )

            // Printer selector Card
            Card(
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = stringResource(R.string.widget_camera_select_printer),
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    printers.forEachIndexed { index, printer ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { selectedPrinterIndex = index }
                                .padding(vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RadioButton(
                                selected = selectedPrinterIndex == index,
                                onClick = { selectedPrinterIndex = index },
                            )
                            Column(modifier = Modifier.padding(start = 8.dp)) {
                                Text(
                                    text = printer.name,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                                Text(
                                    text = "${printer.host}:${printer.port}",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f),
                                )
                            }
                        }
                    }
                }
            }

            // Camera selector Card
            Card(
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = stringResource(R.string.widget_camera_select_camera),
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    if (loadingWebcams) {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp),
                            horizontalArrangement = Arrangement.Center,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            CircularProgressIndicator(modifier = Modifier.size(24.dp))
                            Spacer(modifier = Modifier.size(12.dp))
                            Text(
                                text = stringResource(R.string.widget_camera_loading),
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    } else if (webcams.isEmpty()) {
                        Text(
                            text = stringResource(R.string.widget_camera_no_cameras),
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.error,
                        )
                    } else {
                        webcams.forEach { webcam ->
                            val uid = text(webcam.uid)
                            val camName = text(webcam.name)
                            val fps = webcam.targetFps.toInt()
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { selectedWebcamUid = uid }
                                    .padding(vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                RadioButton(
                                    selected = selectedWebcamUid == uid,
                                    onClick = { selectedWebcamUid = uid },
                                )
                                Column(modifier = Modifier.padding(start = 8.dp)) {
                                    Text(
                                        text = "$camName (${webcam.service.name.lowercase()})",
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                    Text(
                                        text = "$fps fps",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f),
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // Live preview Card
            Card(
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = stringResource(R.string.widget_camera_preview_header),
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .aspectRatio(16f / 9f)
                            .clip(RoundedCornerShape(8.dp))
                            .background(MaterialTheme.colorScheme.surface),
                        contentAlignment = Alignment.Center,
                    ) {
                        if (loadingPreview) {
                            CircularProgressIndicator(modifier = Modifier.size(32.dp))
                        } else if (previewBitmap != null) {
                            Image(
                                bitmap = previewBitmap!!.asImageBitmap(),
                                contentDescription = selectedWebcam?.let { text(it.name) },
                                modifier = Modifier.fillMaxSize(),
                                contentScale = ContentScale.Fit,
                            )
                        } else {
                            Text(
                                text = stringResource(R.string.widget_camera_error),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.5f),
                            )
                        }
                    }
                }
            }

            // Action button
            Button(
                onClick = {
                    val config = CameraWidgetConfig(
                        printerId = selectedPrinter.id,
                        printerName = selectedPrinter.name,
                        printerHost = selectedPrinter.host,
                        printerPort = selectedPrinter.port,
                        cameraUid = selectedWebcam?.let { text(it.uid) } ?: "default",
                        cameraName = selectedWebcam?.let { text(it.name) }.orEmpty(),
                        cameraSnapshotUrl = null,
                    )
                    PrinterCameraWidgetPrefs.saveConfig(
                        this@PrinterCameraWidgetConfigureActivity,
                        appWidgetId,
                        config,
                    )
                    PrinterCameraWidgetFetcher.fetchAndUpdateAsync(
                        this@PrinterCameraWidgetConfigureActivity,
                        appWidgetId,
                    )
                    val resultValue = Intent().apply {
                        putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
                    }
                    setResult(RESULT_OK, resultValue)
                    finish()
                },
                modifier = Modifier.fillMaxWidth(),
                enabled = selectedWebcam != null,
            ) {
                Text(stringResource(R.string.widget_camera_add_widget))
            }

            Spacer(modifier = Modifier.height(24.dp))
        }
    }
}
