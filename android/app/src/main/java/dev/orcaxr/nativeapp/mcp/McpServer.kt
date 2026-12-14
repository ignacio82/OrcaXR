package dev.orcaxr.nativeapp.mcp

import kotlinx.coroutines.runBlocking
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.net.SocketTimeoutException
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.Semaphore
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/**
 * Embedded HTTP/SSE and WebSocket server for the Model Context Protocol.
 *
 * Security & resource-isolation invariants:
 * - Bounded HTTP worker pool (`MAX_HTTP_WORKERS = 8`) strictly separated from
 *   bounded long-lived SSE/WebSocket sessions (`MAX_PERSISTENT_SESSIONS = 4`).
 * - `SOCKET_READ_TIMEOUT_MS = 10_000` enforced on every HTTP read before upgrade.
 * - Pre-auth limits: `MAX_REQUEST_LINE_BYTES = 8 KiB`, `MAX_HEADER_COUNT = 64`,
 *   `MAX_TOTAL_HEADER_BYTES = 32 KiB`.
 * - No wildcard CORS (`Access-Control-Allow-Origin: *` is never emitted). Only
 *   loopback or user-configured origins in [McpAuth.allowedCorsOrigins] are allowed.
 * - `Host` header validation blocks DNS rebinding on loopback binds.
 * - `?token=` query auth is rejected with `401` on all `POST` routes and `/mcp/upload`.
 * - Authenticated `POST /mcp/upload` streams `application/octet-stream` (`<= 64 MiB`)
 *   to private storage with max `2` concurrent uploads, `128 MiB` total quota, and
 *   `300 s` TTL, returning a single-use `upload_handle`.
 */
class McpServer(
    private val auth: McpAuth,
    private val jsonRpc: McpJsonRpc,
    private val uploadDir: File = File(System.getProperty("java.io.tmpdir"), "orcaxr-mcp-uploads"),
    private val clockMs: () -> Long = { System.currentTimeMillis() },
    private val uploadTtlMs: Long = DEFAULT_UPLOAD_TTL_MS,
) : AutoCloseable {

    data class StagedUpload(
        val handle: String,
        val file: File,
        val filename: String,
        val sizeBytes: Long,
        val createdAtMs: Long,
    ) : AutoCloseable {
        override fun close() {
            try {
                file.delete()
            } catch (_: Exception) {
            }
        }
    }

    private val isRunning = AtomicBoolean(false)
    private var serverSocket: ServerSocket? = null

    private val acceptExecutor = Executors.newSingleThreadExecutor { task ->
        Thread(task, "OrcaXR-McpAccept").apply { isDaemon = true }
    }

    private val httpPool = ThreadPoolExecutor(
        MAX_HTTP_WORKERS,
        MAX_HTTP_WORKERS,
        60L,
        TimeUnit.SECONDS,
        ArrayBlockingQueue(HTTP_QUEUE_CAPACITY),
        { task -> Thread(task, "OrcaXR-McpHttp").apply { isDaemon = true } },
    ).apply {
        allowCoreThreadTimeOut(true)
    }

    private val persistentPool = Executors.newFixedThreadPool(MAX_PERSISTENT_SESSIONS) { task ->
        Thread(task, "OrcaXR-McpSession").apply { isDaemon = true }
    }
    private val persistentSlots = Semaphore(MAX_PERSISTENT_SESSIONS)

    private val uploadConcurrency = Semaphore(MAX_CONCURRENT_UPLOADS)
    private val stagedUploads = ConcurrentHashMap<String, StagedUpload>()
    private val stagedUploadBytes = AtomicLong(0L)
    private val uploadQuotaLock = Any()

    private val activeConnections = AtomicInteger(0)
    private val sseSessions = ConcurrentHashMap<String, SseSession>()

    val port: Int get() = serverSocket?.localPort ?: auth.serverPort
    val running: Boolean get() = isRunning.get()
    val clientCount: Int get() = activeConnections.get()
    val activePersistentSessionCount: Int get() = MAX_PERSISTENT_SESSIONS - persistentSlots.availablePermits()
    val stagedUploadCount: Int get() = stagedUploads.size
    val stagedUploadTotalBytes: Long get() = stagedUploadBytes.get()

    private class SseSession(
        val id: String,
        val output: OutputStream,
    ) {
        fun sendEvent(event: String, data: String) {
            synchronized(output) {
                output.write("event: $event\r\ndata: $data\r\n\r\n".toByteArray(Charsets.UTF_8))
                output.flush()
            }
        }
    }

    private class HttpParseException(
        val statusCode: Int,
        val statusText: String,
        override val message: String,
    ) : Exception(message)

    @Synchronized
    fun start(): Boolean {
        if (isRunning.get()) return true
        val host = if (auth.allowLan) "0.0.0.0" else "127.0.0.1"
        val port = auth.serverPort
        return try {
            uploadDir.mkdirs()
            sweepAllUploads()
            val socket = ServerSocket()
            socket.reuseAddress = true
            socket.bind(InetSocketAddress(InetAddress.getByName(host), port))
            serverSocket = socket
            isRunning.set(true)
            acceptExecutor.execute { acceptLoop(socket) }
            logI("McpServer started on $host:$port (allowLan=${auth.allowLan})")
            true
        } catch (e: Exception) {
            logE("Failed to start McpServer on $host:$port", e)
            false
        }
    }

    @Synchronized
    fun stop() {
        if (!isRunning.compareAndSet(true, false)) return
        try {
            serverSocket?.close()
        } catch (_: Exception) {
        }
        serverSocket = null
        sseSessions.clear()
        sweepAllUploads()
        logI("McpServer stopped")
    }

    override fun close() {
        stop()
        acceptExecutor.shutdownNow()
        httpPool.shutdownNow()
        persistentPool.shutdownNow()
    }

    /**
     * Atomically consumes a single-use upload handle produced by `POST /mcp/upload`.
     * Caller owns deleting [StagedUpload.file] (e.g. via `use { ... }`) once read/staged.
     */
    fun consumeUpload(handle: String): StagedUpload? {
        sweepExpiredUploads()
        if (handle.isBlank()) return null
        val entry = stagedUploads.remove(handle) ?: return null
        synchronized(uploadQuotaLock) {
            val next = (stagedUploadBytes.get() - entry.sizeBytes).coerceAtLeast(0L)
            stagedUploadBytes.set(next)
        }
        if (clockMs() - entry.createdAtMs > uploadTtlMs || !entry.file.isFile) {
            entry.close()
            return null
        }
        return entry
    }

    fun sweepExpiredUploads() {
        val now = clockMs()
        val iterator = stagedUploads.entries.iterator()
        while (iterator.hasNext()) {
            val (_, entry) = iterator.next()
            if (now - entry.createdAtMs > uploadTtlMs || !entry.file.isFile) {
                if (stagedUploads.remove(entry.handle, entry)) {
                    synchronized(uploadQuotaLock) {
                        val next = (stagedUploadBytes.get() - entry.sizeBytes).coerceAtLeast(0L)
                        stagedUploadBytes.set(next)
                    }
                    entry.close()
                }
            }
        }
    }

    private fun sweepAllUploads() {
        val entries = stagedUploads.values.toList()
        stagedUploads.clear()
        synchronized(uploadQuotaLock) {
            stagedUploadBytes.set(0L)
        }
        for (entry in entries) {
            entry.close()
        }
        try {
            uploadDir.listFiles()?.forEach { f ->
                if (f.isFile && f.name.startsWith("upload_")) {
                    f.delete()
                }
            }
        } catch (_: Exception) {
        }
    }

    private fun acceptLoop(socket: ServerSocket) {
        while (isRunning.get() && !socket.isClosed) {
            try {
                val client = socket.accept()
                activeConnections.incrementAndGet()
                try {
                    httpPool.execute {
                        var handedOff = false
                        try {
                            handedOff = handleClient(client)
                        } catch (_: SocketTimeoutException) {
                            try {
                                val out = BufferedOutputStream(client.getOutputStream())
                                writeResponse(out, 408, "Request Timeout", "text/plain", "Request Timeout\n".toByteArray(), null)
                            } catch (_: Exception) {
                            }
                        } catch (e: HttpParseException) {
                            try {
                                val out = BufferedOutputStream(client.getOutputStream())
                                writeResponse(out, e.statusCode, e.statusText, "text/plain", "${e.message}\n".toByteArray(), null)
                            } catch (_: Exception) {
                            }
                        } catch (e: Exception) {
                            if (isRunning.get() && e !is SocketException) {
                                logW("Error handling MCP client: ${e.message}")
                            }
                        } finally {
                            if (!handedOff) {
                                activeConnections.decrementAndGet()
                                try {
                                    client.close()
                                } catch (_: Exception) {
                                }
                            }
                        }
                    }
                } catch (_: RejectedExecutionException) {
                    try {
                        client.soTimeout = 1000
                        val out = BufferedOutputStream(client.getOutputStream())
                        writeResponse(out, 503, "Service Unavailable", "text/plain", "Server busy\n".toByteArray(), null)
                    } catch (_: Exception) {
                    } finally {
                        activeConnections.decrementAndGet()
                        try {
                            client.close()
                        } catch (_: Exception) {
                        }
                    }
                }
            } catch (e: Exception) {
                if (!isRunning.get() || socket.isClosed) break
                logW("Error accepting client: ${e.message}")
            }
        }
    }

    /**
     * Handles one incoming HTTP request.
     * @return `true` if socket ownership was transferred to the persistent SSE/WS session pool.
     */
    private fun handleClient(client: Socket): Boolean {
        client.soTimeout = SOCKET_READ_TIMEOUT_MS
        val input = BufferedInputStream(client.getInputStream())
        val output = BufferedOutputStream(client.getOutputStream())

        // Read bounded HTTP request line (pre-auth)
        val requestLine = readLineBounded(input, MAX_REQUEST_LINE_BYTES, 414, "URI Too Long") ?: return false
        val parts = requestLine.split(" ")
        if (parts.size < 2) {
            writeResponse(output, 400, "Bad Request", "text/plain", "Malformed request line\n".toByteArray(), null)
            return false
        }
        val method = parts[0].uppercase()
        val fullPath = parts[1]

        // Parse path and query params
        val pathParts = fullPath.split("?", limit = 2)
        val path = pathParts[0]
        val query = if (pathParts.size > 1) pathParts[1] else ""
        val queryParams = parseQuery(query)

        // Read bounded HTTP headers (pre-auth)
        val headers = mutableMapOf<String, String>()
        var headerCount = 0
        var totalHeaderBytes = 0
        while (true) {
            val line = readLineBounded(input, MAX_REQUEST_LINE_BYTES, 431, "Request Header Fields Too Large") ?: break
            if (line.isEmpty()) break
            headerCount += 1
            totalHeaderBytes += line.length + 2
            if (headerCount > MAX_HEADER_COUNT || totalHeaderBytes > MAX_TOTAL_HEADER_BYTES) {
                throw HttpParseException(431, "Request Header Fields Too Large", "Header limits exceeded")
            }
            val colon = line.indexOf(':')
            if (colon <= 0) {
                throw HttpParseException(400, "Bad Request", "Malformed header")
            }
            val headerName = line.substring(0, colon).trim().lowercase()
            val headerVal = line.substring(colon + 1).trim()
            headers[headerName] = headerVal
        }

        // Validate Host header to block DNS rebinding attacks
        val hostHeader = headers["host"]
        if (!isValidHostHeader(hostHeader, allowLan = auth.allowLan)) {
            writeResponse(output, 403, "Forbidden", "text/plain", "Forbidden Host header\n".toByteArray(), null)
            return false
        }

        // Validate Origin header strictly (no wildcard CORS)
        val originHeader = headers["origin"]
        val allowedOrigin: String? = if (!originHeader.isNullOrBlank()) {
            val normalized = McpAuth.normalizeOrigin(originHeader)
            if (normalized == null || !auth.isOriginAllowed(normalized)) {
                writeResponse(output, 403, "Forbidden", "text/plain", "Forbidden Origin\n".toByteArray(), null)
                return false
            }
            normalized
        } else {
            null
        }

        // Handle CORS preflight (never emits wildcard '*')
        if (method == "OPTIONS") {
            writeResponse(
                output,
                statusCode = 204,
                statusText = "No Content",
                contentType = "text/plain",
                body = ByteArray(0),
                allowedOrigin = allowedOrigin,
            )
            return false
        }

        // Authenticate: reject ?token= query auth on ALL POST routes and /mcp/upload
        val authHeader = headers["authorization"]
        val queryTokenPresent = queryParams.containsKey("token")
        val isQueryAuthForbidden = method == "POST" || path == "/mcp/upload"
        if (isQueryAuthForbidden && queryTokenPresent) {
            writeResponse(
                output,
                statusCode = 401,
                statusText = "Unauthorized",
                contentType = "text/plain",
                body = "Query token authentication is forbidden on this endpoint; use Authorization: Bearer\n".toByteArray(Charsets.UTF_8),
                allowedOrigin = allowedOrigin,
            )
            return false
        }

        val tokenCandidate = if (!authHeader.isNullOrBlank()) {
            authHeader
        } else if (!isQueryAuthForbidden) {
            queryParams["token"]
        } else {
            null
        }

        if (!auth.validateToken(tokenCandidate)) {
            writeResponse(
                output,
                statusCode = 401,
                statusText = "Unauthorized",
                contentType = "text/plain",
                body = "Unauthorized\n".toByteArray(Charsets.UTF_8),
                allowedOrigin = allowedOrigin,
            )
            return false
        }

        // Routing
        return when {
            path == "/mcp/status" && method == "GET" -> {
                val status = mapOf(
                    "status" to "ok",
                    "server" to "OrcaXR Android MCP",
                    "version" to "0.2.0",
                    "active_connections" to activeConnections.get(),
                    "persistent_sessions" to activePersistentSessionCount,
                    "max_persistent_sessions" to MAX_PERSISTENT_SESSIONS,
                    "parametric_enabled" to auth.parametricEnabled,
                )
                val bytes = McpJson.stringify(status, indent = 2).toByteArray(Charsets.UTF_8)
                writeResponse(output, 200, "OK", "application/json", bytes, allowedOrigin)
                false
            }
            path == "/mcp/upload" && method == "POST" -> {
                handleBinaryUpload(input, output, headers, allowedOrigin)
                false
            }
            path == "/mcp/sse" && method == "GET" -> {
                handoffPersistentSession(client, output, allowedOrigin) {
                    handleSse(output, allowedOrigin)
                }
            }
            (path == "/mcp" || path == "/mcp/message") && method == "POST" -> {
                handleHttpPostMessage(input, output, headers, queryParams, allowedOrigin)
                false
            }
            (path == "/mcp/ws" || headers["upgrade"]?.equals("websocket", ignoreCase = true) == true) -> {
                val clientKey = headers["sec-websocket-key"]
                if (clientKey.isNullOrBlank()) {
                    writeResponse(output, 400, "Bad Request", "text/plain", "Missing Sec-WebSocket-Key\n".toByteArray(), allowedOrigin)
                    return false
                }
                handoffPersistentSession(client, output, allowedOrigin) {
                    handleWebSocket(input, output, clientKey)
                }
            }
            else -> {
                val notFound = "Not Found: $path\n".toByteArray(Charsets.UTF_8)
                writeResponse(output, 404, "Not Found", "text/plain", notFound, allowedOrigin)
                false
            }
        }
    }

    private fun handoffPersistentSession(
        client: Socket,
        output: OutputStream,
        allowedOrigin: String?,
        sessionTask: () -> Unit,
    ): Boolean {
        if (!persistentSlots.tryAcquire()) {
            writeResponse(
                output,
                statusCode = 503,
                statusText = "Service Unavailable",
                contentType = "text/plain",
                body = "Persistent session limit ($MAX_PERSISTENT_SESSIONS) reached\n".toByteArray(Charsets.UTF_8),
                allowedOrigin = allowedOrigin,
            )
            return false
        }
        return try {
            client.soTimeout = 0 // Keep-alive after upgrade
            persistentPool.execute {
                try {
                    sessionTask()
                } catch (e: Exception) {
                    if (isRunning.get() && e !is SocketException) {
                        logW("Persistent MCP session error: ${e.message}")
                    }
                } finally {
                    persistentSlots.release()
                    activeConnections.decrementAndGet()
                    try {
                        client.close()
                    } catch (_: Exception) {
                    }
                }
            }
            true
        } catch (_: RejectedExecutionException) {
            persistentSlots.release()
            writeResponse(output, 503, "Service Unavailable", "text/plain", "Session pool busy\n".toByteArray(), allowedOrigin)
            false
        }
    }

    private fun handleBinaryUpload(
        input: InputStream,
        output: OutputStream,
        headers: Map<String, String>,
        allowedOrigin: String?,
    ) {
        val rawContentType = headers["content-type"]?.substringBefore(';')?.trim()?.lowercase()
        if (rawContentType != "application/octet-stream") {
            writeResponse(
                output,
                statusCode = 415,
                statusText = "Unsupported Media Type",
                contentType = "application/json",
                body = McpJson.stringify(mapOf("error" to "Content-Type must be application/octet-stream")).toByteArray(Charsets.UTF_8),
                allowedOrigin = allowedOrigin,
            )
            return
        }

        val contentLength = headers["content-length"]?.toLongOrNull()
        if (contentLength == null || contentLength <= 0L) {
            writeResponse(
                output,
                statusCode = 400,
                statusText = "Bad Request",
                contentType = "application/json",
                body = McpJson.stringify(mapOf("error" to "Invalid or missing Content-Length")).toByteArray(Charsets.UTF_8),
                allowedOrigin = allowedOrigin,
            )
            return
        }
        if (contentLength > MAX_UPLOAD_FILE_BYTES) {
            writeResponse(
                output,
                statusCode = 413,
                statusText = "Payload Too Large",
                contentType = "application/json",
                body = McpJson.stringify(
                    mapOf(
                        "error" to "Upload exceeds maximum size of $MAX_UPLOAD_FILE_BYTES bytes",
                        "max_bytes" to MAX_UPLOAD_FILE_BYTES,
                    ),
                ).toByteArray(Charsets.UTF_8),
                allowedOrigin = allowedOrigin,
            )
            return
        }

        if (!uploadConcurrency.tryAcquire()) {
            writeResponse(
                output,
                statusCode = 503,
                statusText = "Service Unavailable",
                contentType = "application/json",
                body = McpJson.stringify(mapOf("error" to "Too many concurrent uploads (max $MAX_CONCURRENT_UPLOADS)")).toByteArray(Charsets.UTF_8),
                allowedOrigin = allowedOrigin,
            )
            return
        }

        var reservedBytes = 0L
        var tempFile: File? = null
        try {
            sweepExpiredUploads()
            synchronized(uploadQuotaLock) {
                if (stagedUploadBytes.get() + contentLength > MAX_UPLOAD_QUOTA_BYTES) {
                    writeResponse(
                        output,
                        statusCode = 507,
                        statusText = "Insufficient Storage",
                        contentType = "application/json",
                        body = McpJson.stringify(
                            mapOf(
                                "error" to "Upload staging quota ($MAX_UPLOAD_QUOTA_BYTES bytes) exceeded",
                            ),
                        ).toByteArray(Charsets.UTF_8),
                        allowedOrigin = allowedOrigin,
                    )
                    return
                }
                stagedUploadBytes.addAndGet(contentLength)
                reservedBytes = contentLength
            }

            val filename = sanitizeFilename(headers["x-filename"])
            val handle = UUID.randomUUID().toString()
            uploadDir.mkdirs()
            val outFile = File(uploadDir, "upload_$handle.bin")
            tempFile = outFile

            var written = 0L
            val buf = ByteArray(64 * 1024)
            FileOutputStream(outFile).use { fos ->
                while (written < contentLength) {
                    val toRead = minOf(buf.size.toLong(), contentLength - written).toInt()
                    val r = input.read(buf, 0, toRead)
                    if (r < 0) break
                    fos.write(buf, 0, r)
                    written += r
                }
            }

            if (written != contentLength) {
                outFile.delete()
                releaseReservedBytes(reservedBytes)
                reservedBytes = 0L
                writeResponse(
                    output,
                    statusCode = 400,
                    statusText = "Bad Request",
                    contentType = "application/json",
                    body = McpJson.stringify(mapOf("error" to "Truncated upload body")).toByteArray(Charsets.UTF_8),
                    allowedOrigin = allowedOrigin,
                )
                return
            }

            val entry = StagedUpload(
                handle = handle,
                file = outFile,
                filename = filename,
                sizeBytes = written,
                createdAtMs = clockMs(),
            )
            stagedUploads[handle] = entry
            tempFile = null // Ownership transferred to stagedUploads
            reservedBytes = 0L

            val resp = McpJson.stringify(
                mapOf(
                    "upload_handle" to handle,
                    "filename" to filename,
                    "size_bytes" to written,
                    "expires_in_seconds" to (uploadTtlMs / 1000L),
                ),
            ).toByteArray(Charsets.UTF_8)
            writeResponse(output, 201, "Created", "application/json", resp, allowedOrigin)
        } finally {
            if (tempFile != null) {
                try {
                    tempFile.delete()
                } catch (_: Exception) {
                }
            }
            if (reservedBytes > 0L) {
                releaseReservedBytes(reservedBytes)
            }
            uploadConcurrency.release()
        }
    }

    private fun releaseReservedBytes(bytes: Long) {
        synchronized(uploadQuotaLock) {
            val next = (stagedUploadBytes.get() - bytes).coerceAtLeast(0L)
            stagedUploadBytes.set(next)
        }
    }

    private fun handleSse(output: OutputStream, allowedOrigin: String?) {
        val sessionId = UUID.randomUUID().toString()
        val corsHeader = if (allowedOrigin != null) {
            "Access-Control-Allow-Origin: $allowedOrigin\r\nVary: Origin\r\n"
        } else {
            ""
        }
        output.write(
            ("HTTP/1.1 200 OK\r\n" +
                "Content-Type: text/event-stream\r\n" +
                "Cache-Control: no-cache\r\n" +
                "Connection: keep-alive\r\n" +
                corsHeader +
                "\r\n").toByteArray(Charsets.UTF_8),
        )
        output.flush()

        val session = SseSession(sessionId, output)
        sseSessions[sessionId] = session

        // Emit initial endpoint event pointing client to the message POST endpoint
        session.sendEvent("endpoint", "/mcp/message?sessionId=$sessionId")

        try {
            // Keep connection alive with periodic comments
            while (isRunning.get()) {
                Thread.sleep(15_000)
                synchronized(output) {
                    output.write(":\r\n\r\n".toByteArray(Charsets.UTF_8))
                    output.flush()
                }
            }
        } catch (_: Exception) {
        } finally {
            sseSessions.remove(sessionId)
        }
    }

    private fun handleHttpPostMessage(
        input: InputStream,
        output: OutputStream,
        headers: Map<String, String>,
        queryParams: Map<String, String>,
        allowedOrigin: String?,
    ) {
        val contentLength = headers["content-length"]?.toIntOrNull() ?: 0
        if (contentLength <= 0 || contentLength > MAX_PAYLOAD_BYTES) {
            val err = "Payload too large or invalid Content-Length\n".toByteArray(Charsets.UTF_8)
            writeResponse(output, 400, "Bad Request", "text/plain", err, allowedOrigin)
            return
        }

        val bodyBytes = ByteArray(contentLength)
        var readTotal = 0
        while (readTotal < contentLength) {
            val r = input.read(bodyBytes, readTotal, contentLength - readTotal)
            if (r < 0) break
            readTotal += r
        }
        if (readTotal < contentLength) {
            writeResponse(output, 400, "Bad Request", "text/plain", "Truncated request body\n".toByteArray(), allowedOrigin)
            return
        }
        val rawMessage = String(bodyBytes, Charsets.UTF_8)

        val responseJson = runBlocking {
            jsonRpc.handleMessage(rawMessage)
        }

        val sessionId = queryParams["sessionId"]
        val sseSession = if (sessionId != null) sseSessions[sessionId] else null

        if (sseSession != null && responseJson != null) {
            sseSession.sendEvent("message", responseJson)
            writeResponse(output, 202, "Accepted", "text/plain", ByteArray(0), allowedOrigin)
        } else if (responseJson != null) {
            val respBytes = responseJson.toByteArray(Charsets.UTF_8)
            writeResponse(output, 200, "OK", "application/json", respBytes, allowedOrigin)
        } else {
            writeResponse(output, 204, "No Content", "text/plain", ByteArray(0), allowedOrigin)
        }
    }

    private fun handleWebSocket(
        input: InputStream,
        output: OutputStream,
        clientKey: String,
    ) {
        val acceptKey = computeWebSocketAccept(clientKey)
        val handshake = "HTTP/1.1 101 Switching Protocols\r\n" +
            "Upgrade: websocket\r\n" +
            "Connection: Upgrade\r\n" +
            "Sec-WebSocket-Accept: $acceptKey\r\n" +
            "\r\n"
        output.write(handshake.toByteArray(Charsets.UTF_8))
        output.flush()

        // Read/write WebSocket frames
        while (isRunning.get()) {
            val frame = readWebSocketFrame(input) ?: break
            when (frame.opcode) {
                OPCODE_TEXT -> {
                    val message = String(frame.payload, Charsets.UTF_8)
                    val response = runBlocking {
                        jsonRpc.handleMessage(message)
                    }
                    if (response != null) {
                        sendWebSocketTextFrame(output, response)
                    }
                }
                OPCODE_PING -> {
                    sendWebSocketPongFrame(output, frame.payload)
                }
                OPCODE_CLOSE -> {
                    sendWebSocketCloseFrame(output)
                    break
                }
            }
        }
    }

    private class WsFrame(val opcode: Int, val payload: ByteArray)

    private fun readWebSocketFrame(input: InputStream): WsFrame? {
        val b0 = input.read()
        if (b0 < 0) return null
        val b1 = input.read()
        if (b1 < 0) return null

        val opcode = b0 and 0x0F
        val isMasked = (b1 and 0x80) != 0
        var payloadLen = (b1 and 0x7F).toLong()

        if (payloadLen == 126L) {
            val b2 = input.read()
            val b3 = input.read()
            if (b2 < 0 || b3 < 0) return null
            payloadLen = ((b2 and 0xFF) shl 8 or (b3 and 0xFF)).toLong()
        } else if (payloadLen == 127L) {
            var len = 0L
            for (i in 0 until 8) {
                val b = input.read()
                if (b < 0) return null
                len = (len shl 8) or (b and 0xFF).toLong()
            }
            payloadLen = len
        }

        if (payloadLen < 0L || payloadLen > MAX_PAYLOAD_BYTES) {
            logW("WebSocket frame payload out of bounds: $payloadLen bytes")
            return null
        }

        val maskKey = ByteArray(4)
        if (isMasked) {
            var read = 0
            while (read < 4) {
                val r = input.read(maskKey, read, 4 - read)
                if (r < 0) return null
                read += r
            }
        }

        val payload = ByteArray(payloadLen.toInt())
        var readTotal = 0
        while (readTotal < payload.size) {
            val r = input.read(payload, readTotal, payload.size - readTotal)
            if (r < 0) return null
            readTotal += r
        }

        if (isMasked) {
            for (i in payload.indices) {
                payload[i] = (payload[i].toInt() xor maskKey[i % 4].toInt()).toByte()
            }
        }

        return WsFrame(opcode, payload)
    }

    private fun sendWebSocketTextFrame(output: OutputStream, text: String) {
        val payload = text.toByteArray(Charsets.UTF_8)
        synchronized(output) {
            output.write(0x81) // FIN + text opcode
            writeWebSocketLength(output, payload.size)
            output.write(payload)
            output.flush()
        }
    }

    private fun sendWebSocketPongFrame(output: OutputStream, payload: ByteArray) {
        synchronized(output) {
            output.write(0x8A) // FIN + pong opcode
            writeWebSocketLength(output, payload.size)
            output.write(payload)
            output.flush()
        }
    }

    private fun sendWebSocketCloseFrame(output: OutputStream) {
        synchronized(output) {
            output.write(0x88) // FIN + close opcode
            output.write(0x00) // length 0
            output.flush()
        }
    }

    private fun writeWebSocketLength(output: OutputStream, length: Int) {
        when {
            length < 126 -> output.write(length)
            length <= 65535 -> {
                output.write(126)
                output.write((length shr 8) and 0xFF)
                output.write(length and 0xFF)
            }
            else -> {
                output.write(127)
                for (i in 7 downTo 0) {
                    output.write(((length.toLong() shr (i * 8)) and 0xFF).toInt())
                }
            }
        }
    }

    private fun computeWebSocketAccept(key: String): String {
        val input = key.trim() + WEBSOCKET_MAGIC_GUID
        val sha1 = MessageDigest.getInstance("SHA-1").digest(input.toByteArray(Charsets.ISO_8859_1))
        return Base64.getEncoder().encodeToString(sha1)
    }

    private fun writeResponse(
        output: OutputStream,
        statusCode: Int,
        statusText: String,
        contentType: String,
        body: ByteArray,
        allowedOrigin: String?,
    ) {
        val corsHeaders = if (allowedOrigin != null) {
            "Access-Control-Allow-Origin: $allowedOrigin\r\n" +
                "Vary: Origin\r\n" +
                "Access-Control-Allow-Headers: Authorization, Content-Type, X-Filename\r\n" +
                "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
        } else {
            ""
        }
        val headers = "HTTP/1.1 $statusCode $statusText\r\n" +
            "Content-Type: $contentType\r\n" +
            "Content-Length: ${body.size}\r\n" +
            corsHeaders +
            "Connection: close\r\n" +
            "\r\n"
        output.write(headers.toByteArray(Charsets.UTF_8))
        if (body.isNotEmpty()) output.write(body)
        output.flush()
    }

    private fun readLineBounded(
        input: InputStream,
        maxBytes: Int,
        overflowStatus: Int,
        overflowText: String,
    ): String? {
        val baos = ByteArrayOutputStream()
        while (true) {
            val b = input.read()
            if (b < 0) {
                if (baos.size() == 0) return null
                break
            }
            if (b == '\n'.code) break
            if (b != '\r'.code) {
                if (baos.size() >= maxBytes) {
                    throw HttpParseException(overflowStatus, overflowText, "Line exceeded $maxBytes bytes")
                }
                baos.write(b)
            }
        }
        return baos.toString(Charsets.UTF_8.name())
    }

    private fun parseQuery(query: String): Map<String, String> {
        if (query.isEmpty()) return emptyMap()
        val result = mutableMapOf<String, String>()
        query.split("&").forEach { pair ->
            val eq = pair.indexOf('=')
            if (eq > 0) {
                val k = pair.substring(0, eq)
                val v = pair.substring(eq + 1)
                result[k] = v
            }
        }
        return result
    }

    companion object {
        private const val TAG = "OrcaXR-McpServer"
        private const val WEBSOCKET_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        const val MAX_HTTP_WORKERS = 8
        const val HTTP_QUEUE_CAPACITY = 16
        const val MAX_PERSISTENT_SESSIONS = 4
        const val SOCKET_READ_TIMEOUT_MS = 10_000
        const val MAX_REQUEST_LINE_BYTES = 8 * 1024 // 8 KiB
        const val MAX_HEADER_COUNT = 64
        const val MAX_TOTAL_HEADER_BYTES = 32 * 1024 // 32 KiB
        const val MAX_PAYLOAD_BYTES = 4 * 1024 * 1024 // 4 MiB JSON-RPC / WS frame
        const val MAX_UPLOAD_FILE_BYTES = 64L * 1024L * 1024L // 64 MiB
        const val MAX_UPLOAD_QUOTA_BYTES = 128L * 1024L * 1024L // 128 MiB aggregate
        const val MAX_CONCURRENT_UPLOADS = 2
        const val DEFAULT_UPLOAD_TTL_MS = 300_000L // 300 s
        private const val OPCODE_TEXT = 1
        private const val OPCODE_CLOSE = 8
        private const val OPCODE_PING = 9

        internal fun isValidHostHeader(hostHeader: String?, allowLan: Boolean): Boolean {
            if (hostHeader.isNullOrBlank()) return false
            if (hostHeader.any { it.isISOControl() || it.isWhitespace() || it == ',' }) return false
            val hostOnly = if (hostHeader.startsWith("[")) {
                val close = hostHeader.indexOf(']')
                if (close < 0) return false
                val rest = hostHeader.substring(close + 1)
                if (rest.isNotEmpty() && (!rest.startsWith(":") || rest.substring(1).toIntOrNull() !in 1..65535)) {
                    return false
                }
                hostHeader.substring(1, close).lowercase()
            } else {
                val parts = hostHeader.split(':')
                if (parts.size > 2) return false
                if (parts.size == 2 && parts[1].toIntOrNull() !in 1..65535) return false
                parts[0].lowercase()
            }
            if (hostOnly.isEmpty()) return false
            if (hostOnly == "localhost" || hostOnly == "127.0.0.1" || hostOnly == "::1") {
                return true
            }
            if (!allowLan) return false
            // On LAN, allow valid IPv4/IPv6 literals or RFC-1123 hostnames only
            return hostOnly.all { it.isLetterOrDigit() || it == '.' || it == '-' || it == ':' }
        }

        internal fun sanitizeFilename(raw: String?): String {
            if (raw.isNullOrBlank()) return "upload.bin"
            val leaf = raw.replace('\\', '/').substringAfterLast('/').trim()
            val cleaned = buildString(leaf.length.coerceAtMost(128)) {
                for (ch in leaf) {
                    if (length >= 128) break
                    if (ch.code in 0x20..0x7E && ch != '/' && ch != '\\' && ch != ':' && ch != '*' && ch != '?' && ch != '"' && ch != '<' && ch != '>' && ch != '|') {
                        append(ch)
                    } else {
                        append('_')
                    }
                }
            }.trim('.')
            if (cleaned.isEmpty() || cleaned == "." || cleaned == "..") {
                return "upload.bin"
            }
            return cleaned
        }

        private fun logI(msg: String) {
            try {
                android.util.Log.i(TAG, msg)
            } catch (_: Throwable) {
                println("[$TAG] $msg")
            }
        }

        private fun logW(msg: String) {
            try {
                android.util.Log.w(TAG, msg)
            } catch (_: Throwable) {
                System.err.println("[$TAG] WARN: $msg")
            }
        }

        private fun logE(msg: String, tr: Throwable? = null) {
            try {
                android.util.Log.e(TAG, msg, tr)
            } catch (_: Throwable) {
                System.err.println("[$TAG] ERROR: $msg ${tr?.message ?: ""}")
            }
        }
    }
}
