package dev.orcaxr.core

import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.Buffer
import okio.ByteString
import org.json.JSONObject

/**
 * Isolated procedural offline Snapmaker U1 adapter (`demo://u1`) backed by
 * `orcaxr-printer::demo::DemoPrinter` via `NativeProject.printerDemo*`.
 *
 * Intercepts HTTP and WebSocket exchanges in memory BEFORE `LocalNetworkAccess`,
 * `LanTransportPolicy`, or any OS socket is touched, using internal non-routed
 * sentinel `http://127.0.0.1:1` without relaxing `moonraker::endpoint`.
 * Never writes to `PrinterDirectory`, `AppCredentialVault`, `GcodeFileCache`,
 * `PlateQueueStore`, `ProjectState`, or foreground monitoring services.
 */
class DemoMoonrakerAdapter : AutoCloseable {
    companion object {
        const val DEMO_IDENTITY = "demo://u1"
        const val DEMO_PRINTER_ID = "demo://u1"
        const val DEMO_PRINTER_NAME = "Demo Snapmaker U1 (Simulated)"
        const val DEMO_SENTINEL_ENDPOINT = "http://127.0.0.1:1"
        private const val TICK_INTERVAL_MS = 250L

        fun isDemoIdentity(endpointOrId: String?): Boolean =
            endpointOrId?.trim()?.equals(DEMO_IDENTITY, ignoreCase = true) == true
    }

    private val lock = Any()
    private var handle: Long = NativeProject.printerDemoCreate()
    private var closed = false
    private val ticker = Executors.newSingleThreadScheduledExecutor { r ->
        Thread(r, "orcaxr-demo-u1").apply { isDaemon = true }
    }

    /** Returns the procedural 4-head 3-piece PLA G-code bytes directly in memory (zero disk cache). */
    fun gcodeBytes(): ByteArray = synchronized(lock) {
        check(!closed) { "closed" }
        NativeProject.printerDemoGcodeBytes(handle)
    }

    /** Returns the current synthetic camera monitor JPEG bytes directly over binary JNI. */
    fun cameraJpeg(): ByteArray = synchronized(lock) {
        check(!closed) { "closed" }
        NativeProject.printerDemoCameraJpeg(handle)
    }

    /** Application-level OkHttp interceptor that short-circuits all HTTP calls in memory. */
    fun httpInterceptor(): Interceptor = Interceptor { chain ->
        val req = chain.request()
        val rawPath = req.url.encodedPath + (req.url.encodedQuery?.let { "?$it" } ?: "")
        if (req.method.equals("GET", ignoreCase = true) && req.url.encodedPath == "/server/files/camera/monitor.jpg") {
            val jpeg = cameraJpeg()
            return@Interceptor Response.Builder()
                .request(req)
                .protocol(Protocol.HTTP_1_1)
                .code(200)
                .message("OK")
                .addHeader("Content-Type", "image/jpeg")
                .body(jpeg.toResponseBody("image/jpeg".toMediaType()))
                .build()
        }
        val bodyStr = req.body?.let { body ->
            val buf = Buffer()
            body.writeTo(buf)
            buf.readUtf8()
        }.orEmpty()
        val replyJson = synchronized(lock) {
            if (closed) return@synchronized """{"status":503,"headers":{"content-type":"application/json"},"body":"{}"}"""
            NativeProject.printerDemoHttp(handle, req.method, rawPath, bodyStr)
        }
        val parsed = JSONObject(replyJson)
        val status = parsed.optInt("status", 200)
        val headersObj = parsed.optJSONObject("headers")
        val contentType = headersObj?.optString("content-type", "application/json") ?: "application/json"
        val respBody = parsed.optString("body", "")
        val builder = Response.Builder()
            .request(req)
            .protocol(Protocol.HTTP_1_1)
            .code(status)
            .message(if (status in 200..299) "OK" else "Error")
            .body(respBody.toResponseBody(contentType.toMediaType()))
        headersObj?.keys()?.forEach { key ->
            builder.addHeader(key, headersObj.optString(key, ""))
        }
        builder.build()
    }

    /** In-memory OkHttp WebSocket.Factory driven by `DemoPrinter.ws_send` and `tick`. */
    fun webSocketFactory(): WebSocket.Factory = WebSocket.Factory { request, listener ->
        DemoWebSocket(request, listener)
    }

    /** Builds an isolated OkHttpClient that never allocates real sockets or touches LAN policy. */
    fun httpClient(): OkHttpClient = OkHttpClient.Builder()
        .addInterceptor(httpInterceptor())
        .build()

    /** Builds a [PrinterSessionClient] bound strictly to this in-memory demo adapter. */
    fun openSession(clock: () -> Double = { System.currentTimeMillis().toDouble() }): PrinterSessionClient {
        val absentFinite = ProjectIntents.OptionalFinite.Absent(ProjectIntents.Empty)
        val absentText = ProjectIntents.OptionalText.Absent(ProjectIntents.Empty)
        val absentFlag = ProjectIntents.OptionalFlag.Absent(ProjectIntents.Empty)
        val client = PrinterSessionClient(
            openClient = { selection ->
                val cfg = ProjectIntents.MoonrakerTransportConfig(
                    endpoint = selection.endpoint,
                    defaultPort = ProjectIntents.OptionalFinite.Value(selection.port.toDouble()),
                    sameOriginProxy = absentText,
                    pageOrigin = absentText,
                    versionPolicy = ProjectIntents.MoonrakerVersionPolicyInput(
                        ProjectIntents.OptionalMoonrakerApiVersionInput.Absent(ProjectIntents.Empty),
                        absentFinite,
                    ),
                    clientName = ProjectIntents.OptionalText.Value(textUnits("OrcaXR-Android-Demo")),
                    clientVersion = absentText,
                    requestTimeoutMs = ProjectIntents.OptionalFinite.Value(8_000.0),
                    socketOpenTimeoutMs = ProjectIntents.OptionalFinite.Value(5_000.0),
                    heartbeatIntervalMs = ProjectIntents.OptionalFinite.Value(15_000.0),
                    heartbeatTimeoutMs = ProjectIntents.OptionalFinite.Value(10_000.0),
                    reconnect = ProjectIntents.MoonrakerReconnectPolicyInput(
                        absentFinite,
                        absentFinite,
                        absentFinite,
                        absentFinite,
                        absentFlag,
                    ),
                    enableExtendedCapabilities = ProjectIntents.OptionalFlag.Value(true),
                    supportsSocketHeaders = ProjectIntents.OptionalFlag.Value(true),
                )
                MoonrakerClient(
                    config = cfg,
                    http = httpClient(),
                    clock = clock,
                    localNetwork = null,
                    demoAdapter = this,
                )
            },
            clock = clock,
        )
        client.select(
            ProjectIntents.PrinterSelection(
                id = textUnits(DEMO_PRINTER_ID),
                name = ProjectIntents.OptionalText.Value(textUnits(DEMO_PRINTER_NAME)),
                endpoint = textUnits(DEMO_SENTINEL_ENDPOINT),
                port = 1L,
                apiKey = absentText,
                enableExtendedCapabilities = ProjectIntents.OptionalFlag.Value(true),
            ),
        )
        return client
    }

    override fun close() {
        synchronized(lock) {
            if (closed) return
            closed = true
            NativeProject.close(handle)
            handle = 0L
        }
        ticker.shutdownNow()
    }

    private fun textUnits(s: String): List<Int> = List(s.length) { i -> s[i].code }

    private inner class DemoWebSocket(
        private val req: Request,
        private val listener: WebSocketListener,
    ) : WebSocket {
        @Volatile private var wsClosed = false
        private var tickFuture: ScheduledFuture<*>? = null

        init {
            ticker.execute {
                if (wsClosed) return@execute
                val openResponse = Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(101)
                    .message("Switching Protocols")
                    .build()
                runCatching { listener.onOpen(this, openResponse) }
                tickFuture = ticker.scheduleAtFixedRate({
                    if (wsClosed) return@scheduleAtFixedRate
                    val reply = synchronized(lock) {
                        if (closed) null else NativeProject.printerDemoTick(handle, System.currentTimeMillis().toDouble())
                    } ?: return@scheduleAtFixedRate
                    emitFrames(reply)
                }, TICK_INTERVAL_MS, TICK_INTERVAL_MS, TimeUnit.MILLISECONDS)
            }
        }

        private fun emitFrames(json: String) {
            val frames = runCatching { JSONObject(json).optJSONArray("frames") }.getOrNull() ?: return
            for (i in 0 until frames.length()) {
                if (wsClosed) break
                val frame = frames.optString(i, "")
                if (frame.isNotEmpty()) {
                    runCatching { listener.onMessage(this, frame) }
                }
            }
        }

        override fun request(): Request = req
        override fun queueSize(): Long = 0L

        override fun send(text: String): Boolean {
            if (wsClosed) return false
            ticker.execute {
                if (wsClosed) return@execute
                val reply = synchronized(lock) {
                    if (closed) null else NativeProject.printerDemoWsSend(handle, text)
                } ?: return@execute
                emitFrames(reply)
            }
            return true
        }

        override fun send(bytes: ByteString): Boolean = send(bytes.utf8())

        override fun close(code: Int, reason: String?): Boolean {
            if (wsClosed) return false
            wsClosed = true
            tickFuture?.cancel(false)
            ticker.execute {
                runCatching { listener.onClosing(this, code, reason.orEmpty()) }
                runCatching { listener.onClosed(this, code, reason.orEmpty()) }
            }
            return true
        }

        override fun cancel() {
            wsClosed = true
            tickFuture?.cancel(false)
        }
    }
}
