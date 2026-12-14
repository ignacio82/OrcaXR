package dev.orcaxr.nativeapp.mcp

import android.content.SharedPreferences
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.nio.file.Files
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

class McpServerTest {

    private class FakeSharedPreferences : SharedPreferences {
        val map = ConcurrentHashMap<String, Any>()

        override fun getAll(): MutableMap<String, *> = HashMap(map)
        override fun getString(key: String, defValue: String?): String? = map[key] as? String ?: defValue
        override fun getStringSet(key: String, defValues: MutableSet<String>?): MutableSet<String>? =
            @Suppress("UNCHECKED_CAST") (map[key] as? MutableSet<String> ?: defValues)
        override fun getInt(key: String, defValue: Int): Int = (map[key] as? Number)?.toInt() ?: defValue
        override fun getLong(key: String, defValue: Long): Long = (map[key] as? Number)?.toLong() ?: defValue
        override fun getFloat(key: String, defValue: Float): Float = (map[key] as? Number)?.toFloat() ?: defValue
        override fun getBoolean(key: String, defValue: Boolean): Boolean = map[key] as? Boolean ?: defValue
        override fun contains(key: String): Boolean = map.containsKey(key)
        override fun edit(): SharedPreferences.Editor = Editor(this)
        override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) {}
        override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) {}

        class Editor(private val parent: FakeSharedPreferences) : SharedPreferences.Editor {
            private val pending = mutableMapOf<String, Any?>()
            private var clearFlag = false

            override fun putString(key: String, value: String?): SharedPreferences.Editor = apply { pending[key] = value }
            override fun putStringSet(key: String, values: MutableSet<String>?): SharedPreferences.Editor = apply { pending[key] = values }
            override fun putInt(key: String, value: Int): SharedPreferences.Editor = apply { pending[key] = value }
            override fun putLong(key: String, value: Long): SharedPreferences.Editor = apply { pending[key] = value }
            override fun putFloat(key: String, value: Float): SharedPreferences.Editor = apply { pending[key] = value }
            override fun putBoolean(key: String, value: Boolean): SharedPreferences.Editor = apply { pending[key] = value }
            override fun remove(key: String): SharedPreferences.Editor = apply { pending[key] = null }
            override fun clear(): SharedPreferences.Editor = apply { clearFlag = true }
            override fun commit(): Boolean { apply(); return true }
            override fun apply() {
                if (clearFlag) parent.map.clear()
                pending.forEach { (k, v) ->
                    if (v == null) parent.map.remove(k) else parent.map[k] = v
                }
            }
        }
    }

    private fun findFreePort(): Int {
        ServerSocket(0).use { return it.localPort }
    }

    private fun newServer(
        clock: AtomicLong = AtomicLong(1_000_000L),
        ttlMs: Long = McpServer.DEFAULT_UPLOAD_TTL_MS,
    ): Triple<McpAuth, McpServer, File> {
        val prefs = FakeSharedPreferences()
        val auth = McpAuth(prefs)
        auth.serverPort = findFreePort()

        val registry = McpToolRegistry()
        registry.registerTool(
            name = "ping_tool",
            description = "Returns pong",
            inputSchema = mapOf("type" to "object"),
        ) {
            McpToolResult.text("pong")
        }

        val uploadDir = Files.createTempDirectory("orcaxr-mcp-test-").toFile()
        val server = McpServer(
            auth = auth,
            jsonRpc = McpJsonRpc(registry),
            uploadDir = uploadDir,
            clockMs = { clock.get() },
            uploadTtlMs = ttlMs,
        )
        return Triple(auth, server, uploadDir)
    }

    private fun rawHttpRequest(port: Int, request: String): String {
        Socket("127.0.0.1", port).use { socket ->
            socket.soTimeout = 3000
            socket.getOutputStream().write(request.toByteArray(Charsets.UTF_8))
            socket.getOutputStream().flush()
            val reader = BufferedReader(InputStreamReader(socket.getInputStream(), Charsets.UTF_8))
            val sb = StringBuilder()
            var line = reader.readLine()
            while (line != null) {
                sb.append(line).append("\r\n")
                line = reader.readLine()
            }
            return sb.toString()
        }
    }

    @Test
    fun mcpServerHandlesAuthAndRpcOverHttp() {
        val (auth, server, uploadDir) = newServer()
        assertTrue(server.start())
        assertTrue(server.running)

        val port = server.port
        val token = auth.token

        try {
            // 1. Unauthorized request should get 401
            val conn1 = URL("http://127.0.0.1:$port/mcp/status").openConnection() as HttpURLConnection
            conn1.connectTimeout = 3000
            conn1.readTimeout = 3000
            assertEquals(401, conn1.responseCode)
            assertNull("Wildcard CORS must never be emitted", conn1.getHeaderField("Access-Control-Allow-Origin"))
            conn1.disconnect()

            // 2. Authorized status query
            val conn2 = URL("http://127.0.0.1:$port/mcp/status").openConnection() as HttpURLConnection
            conn2.setRequestProperty("Authorization", "Bearer $token")
            conn2.connectTimeout = 3000
            conn2.readTimeout = 3000
            assertEquals(200, conn2.responseCode)
            val statusBody = conn2.inputStream.bufferedReader().readText()
            val statusMap = McpJson.parseObject(statusBody)
            assertNotNull(statusMap)
            assertEquals("ok", statusMap!!["status"])
            conn2.disconnect()

            // 3. Authorized tool call over POST /mcp
            val conn3 = URL("http://127.0.0.1:$port/mcp").openConnection() as HttpURLConnection
            conn3.requestMethod = "POST"
            conn3.doOutput = true
            conn3.setRequestProperty("Authorization", "Bearer $token")
            conn3.setRequestProperty("Content-Type", "application/json")

            val rpcRequest = McpJson.stringify(
                mapOf(
                    "jsonrpc" to "2.0",
                    "id" to 42,
                    "method" to "tools/call",
                    "params" to mapOf(
                        "name" to "ping_tool",
                        "arguments" to emptyMap<String, Any>(),
                    ),
                ),
            )

            conn3.outputStream.use { it.write(rpcRequest.toByteArray(Charsets.UTF_8)) }
            assertEquals(200, conn3.responseCode)

            val rpcResponseBody = conn3.inputStream.bufferedReader().readText()
            val rpcResponse = McpJson.parseObject(rpcResponseBody)
            assertNotNull(rpcResponse)
            assertEquals(42L, (rpcResponse!!["id"] as Number).toLong())
            @Suppress("UNCHECKED_CAST")
            val result = rpcResponse["result"] as Map<String, Any?>
            @Suppress("UNCHECKED_CAST")
            val content = result["content"] as List<Map<String, Any?>>
            assertEquals("pong", content[0]["text"])
            conn3.disconnect()

            // 4. Query-string ?token= on POST /mcp MUST be rejected with 401
            val conn4 = URL("http://127.0.0.1:$port/mcp?token=$token").openConnection() as HttpURLConnection
            conn4.requestMethod = "POST"
            conn4.doOutput = true
            conn4.setRequestProperty("Content-Type", "application/json")
            conn4.outputStream.use { it.write(rpcRequest.toByteArray(Charsets.UTF_8)) }
            assertEquals(401, conn4.responseCode)
            conn4.disconnect()
        } finally {
            server.close()
            uploadDir.deleteRecursively()
            assertFalse(server.running)
        }
    }

    @Test
    fun sseSessionCapDoesNotStarveHttpWorkersAndRejectsOverflowWith503() {
        val (auth, server, uploadDir) = newServer()
        assertTrue(server.start())
        val port = server.port
        val token = auth.token
        val openSockets = mutableListOf<Socket>()

        try {
            // Open MAX_PERSISTENT_SESSIONS (4) concurrent SSE sessions
            repeat(McpServer.MAX_PERSISTENT_SESSIONS) {
                val sock = Socket("127.0.0.1", port)
                sock.soTimeout = 3000
                val req = "GET /mcp/sse HTTP/1.1\r\n" +
                    "Host: 127.0.0.1:$port\r\n" +
                    "Authorization: Bearer $token\r\n" +
                    "\r\n"
                sock.getOutputStream().write(req.toByteArray(Charsets.UTF_8))
                sock.getOutputStream().flush()
                val reader = BufferedReader(InputStreamReader(sock.getInputStream(), Charsets.UTF_8))
                val statusLine = reader.readLine()
                assertTrue("Expected 200 OK on SSE #$it, got $statusLine", statusLine.startsWith("HTTP/1.1 200"))
                // Read headers until blank line and verify no wildcard CORS on SSE
                while (true) {
                    val h = reader.readLine() ?: break
                    if (h.isEmpty()) break
                    assertFalse("SSE must never emit wildcard CORS", h.contains("Access-Control-Allow-Origin: *"))
                }
                openSockets.add(sock)
            }

            // 5th SSE connection must fail fast with 503 Service Unavailable
            val overflowResp = rawHttpRequest(
                port,
                "GET /mcp/sse HTTP/1.1\r\nHost: 127.0.0.1:$port\r\nAuthorization: Bearer $token\r\n\r\n",
            )
            assertTrue("Expected 503 for 5th SSE session, got:\n$overflowResp", overflowResp.startsWith("HTTP/1.1 503"))

            // Regular HTTP requests must still succeed immediately (HTTP pool not starved)
            val statusResp = rawHttpRequest(
                port,
                "GET /mcp/status HTTP/1.1\r\nHost: 127.0.0.1:$port\r\nAuthorization: Bearer $token\r\n\r\n",
            )
            assertTrue("HTTP /mcp/status must remain healthy while SSE slots full", statusResp.startsWith("HTTP/1.1 200"))
        } finally {
            openSockets.forEach { runCatching { it.close() } }
            server.close()
            uploadDir.deleteRecursively()
        }
    }

    @Test
    fun preAuthLineHeaderHostCorsAndNegativeWsLengthAreRejected() {
        val (auth, server, uploadDir) = newServer()
        auth.allowedCorsOrigins = setOf("https://trusted.local:8443")
        assertTrue(server.start())
        val port = server.port
        val token = auth.token

        try {
            // Oversized request line (> 8 KiB) rejected before auth with 414
            val longPath = "/" + "a".repeat(McpServer.MAX_REQUEST_LINE_BYTES + 64)
            val lineResp = rawHttpRequest(port, "GET $longPath HTTP/1.1\r\nHost: 127.0.0.1:$port\r\n\r\n")
            assertTrue("Expected 414 for >8KiB request line, got:\n$lineResp", lineResp.startsWith("HTTP/1.1 414"))

            // Too many headers (> 64) rejected before auth with 431
            val manyHeaders = buildString {
                append("GET /mcp/status HTTP/1.1\r\nHost: 127.0.0.1:$port\r\n")
                for (i in 0..McpServer.MAX_HEADER_COUNT + 2) {
                    append("X-H$i: v\r\n")
                }
                append("\r\n")
            }
            val hdrResp = rawHttpRequest(port, manyHeaders)
            assertTrue("Expected 431 for >64 headers, got:\n$hdrResp", hdrResp.startsWith("HTTP/1.1 431"))

            // DNS rebinding Host header rejected with 403 on loopback
            val badHost = rawHttpRequest(
                port,
                "GET /mcp/status HTTP/1.1\r\nHost: evil.attacker.example:$port\r\nAuthorization: Bearer $token\r\n\r\n",
            )
            assertTrue("Expected 403 for non-loopback Host, got:\n$badHost", badHost.startsWith("HTTP/1.1 403"))

            // Disallowed Origin rejected with 403
            val badOrigin = rawHttpRequest(
                port,
                "GET /mcp/status HTTP/1.1\r\nHost: 127.0.0.1:$port\r\nOrigin: https://evil.example\r\nAuthorization: Bearer $token\r\n\r\n",
            )
            assertTrue("Expected 403 for disallowed Origin, got:\n$badOrigin", badOrigin.startsWith("HTTP/1.1 403"))

            // Loopback Origin allowed and echoed exactly (never *)
            val loopbackOrigin = rawHttpRequest(
                port,
                "GET /mcp/status HTTP/1.1\r\nHost: 127.0.0.1:$port\r\nOrigin: http://localhost:5173\r\nAuthorization: Bearer $token\r\n\r\n",
            )
            assertTrue(loopbackOrigin.startsWith("HTTP/1.1 200"))
            assertTrue(loopbackOrigin.contains("Access-Control-Allow-Origin: http://localhost:5173\r\n"))
            assertFalse(loopbackOrigin.contains("Access-Control-Allow-Origin: *"))

            // User-configured Origin allowed and echoed
            val configuredOrigin = rawHttpRequest(
                port,
                "GET /mcp/status HTTP/1.1\r\nHost: 127.0.0.1:$port\r\nOrigin: https://trusted.local:8443\r\nAuthorization: Bearer $token\r\n\r\n",
            )
            assertTrue(configuredOrigin.startsWith("HTTP/1.1 200"))
            assertTrue(configuredOrigin.contains("Access-Control-Allow-Origin: https://trusted.local:8443\r\n"))

            // WebSocket frame with 64-bit signed-negative length (0x8000000000000000) closes cleanly
            Socket("127.0.0.1", port).use { ws ->
                ws.soTimeout = 3000
                val wsNonce = java.util.Base64.getEncoder()
                    .encodeToString("0123456789abcdef".toByteArray(Charsets.UTF_8))
                val upgrade = "GET /mcp/ws HTTP/1.1\r\n" +
                    "Host: 127.0.0.1:$port\r\n" +
                    "Authorization: Bearer $token\r\n" +
                    "Upgrade: websocket\r\n" +
                    "Connection: Upgrade\r\n" +
                    "Sec-WebSocket-Key: $wsNonce\r\n" +
                    "Sec-WebSocket-Version: 13\r\n\r\n"
                ws.getOutputStream().write(upgrade.toByteArray(Charsets.UTF_8))
                ws.getOutputStream().flush()
                val reader = BufferedReader(InputStreamReader(ws.getInputStream(), Charsets.UTF_8))
                val line = reader.readLine()
                assertTrue("Expected 101 Switching Protocols, got $line", line.startsWith("HTTP/1.1 101"))
                while (true) {
                    val h = reader.readLine() ?: break
                    if (h.isEmpty()) break
                }
                // Send malformed WS frame: FIN+TEXT (0x81), MASK+127 (0xFF), 8-byte signed negative length (0x8000...)
                val badFrame = byteArrayOf(
                    0x81.toByte(),
                    0xFF.toByte(),
                    0x80.toByte(), 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01,
                    0x00, 0x00, 0x00, 0x00,
                )
                ws.getOutputStream().write(badFrame)
                ws.getOutputStream().flush()
                // Server should close connection cleanly instead of throwing NegativeArraySizeException
                assertEquals(-1, ws.getInputStream().read())
            }
        } finally {
            server.close()
            uploadDir.deleteRecursively()
        }
    }

    @Test
    fun binaryUploadEnforcesBearerAuthSizeCapSanitizationSingleUseAndTtlEviction() {
        val clock = AtomicLong(10_000L)
        val (auth, server, uploadDir) = newServer(clock = clock, ttlMs = 300_000L)
        assertTrue(server.start())
        val port = server.port
        val token = auth.token

        try {
            // 1. ?token= on /mcp/upload MUST return 401
            val badAuth = rawHttpRequest(
                port,
                "POST /mcp/upload?token=$token HTTP/1.1\r\n" +
                    "Host: 127.0.0.1:$port\r\n" +
                    "Content-Type: application/octet-stream\r\n" +
                    "Content-Length: 4\r\n\r\nabcd",
            )
            assertTrue("Expected 401 for ?token= on /mcp/upload, got:\n$badAuth", badAuth.startsWith("HTTP/1.1 401"))

            // 2. Oversized Content-Length (> 64 MiB) rejected immediately with 413
            val tooLarge = rawHttpRequest(
                port,
                "POST /mcp/upload HTTP/1.1\r\n" +
                    "Host: 127.0.0.1:$port\r\n" +
                    "Authorization: Bearer $token\r\n" +
                    "Content-Type: application/octet-stream\r\n" +
                    "Content-Length: ${McpServer.MAX_UPLOAD_FILE_BYTES + 1}\r\n\r\n",
            )
            assertTrue("Expected 413 for >64MiB upload, got:\n$tooLarge", tooLarge.startsWith("HTTP/1.1 413"))

            // 3. Valid binary upload streams to private dir, sanitizes X-Filename, and returns single-use handle
            val payload = "ISO-10303-21;\nEND-ISO-10303-21;\n".toByteArray(Charsets.UTF_8)
            val conn = URL("http://127.0.0.1:$port/mcp/upload").openConnection() as HttpURLConnection
            conn.requestMethod = "POST"
            conn.doOutput = true
            conn.setRequestProperty("Authorization", "Bearer $token")
            conn.setRequestProperty("Content-Type", "application/octet-stream")
            conn.setRequestProperty("X-Filename", "../../etc/bracket:v1.step")
            conn.setFixedLengthStreamingMode(payload.size)
            conn.outputStream.use { it.write(payload) }
            assertEquals(201, conn.responseCode)

            val respMap = McpJson.parseObject(conn.inputStream.bufferedReader().readText())!!
            val handle = respMap["upload_handle"] as String
            assertEquals("bracket_v1.step", respMap["filename"])
            assertEquals(payload.size.toLong(), (respMap["size_bytes"] as Number).toLong())
            assertEquals(1, server.stagedUploadCount)
            conn.disconnect()

            val staged = server.consumeUpload(handle)
            assertNotNull(staged)
            staged!!.use {
                assertEquals("bracket_v1.step", it.filename)
                assertArrayEquals(payload, it.file.readBytes())
            }
            assertFalse("Staged file should be deleted on close", staged.file.exists())
            assertNull("Upload handle must be single-use", server.consumeUpload(handle))
            assertEquals(0L, server.stagedUploadTotalBytes)

            // 4. TTL expiry evicts unconsumed uploads after 300 s
            val conn2 = URL("http://127.0.0.1:$port/mcp/upload").openConnection() as HttpURLConnection
            conn2.requestMethod = "POST"
            conn2.doOutput = true
            conn2.setRequestProperty("Authorization", "Bearer $token")
            conn2.setRequestProperty("Content-Type", "application/octet-stream")
            conn2.setRequestProperty("X-Filename", "expire.stl")
            conn2.setFixedLengthStreamingMode(payload.size)
            conn2.outputStream.use { it.write(payload) }
            assertEquals(201, conn2.responseCode)
            val handle2 = McpJson.parseObject(conn2.inputStream.bufferedReader().readText())!!["upload_handle"] as String
            conn2.disconnect()

            assertEquals(1, server.stagedUploadCount)
            clock.addAndGet(300_001L)
            server.sweepExpiredUploads()
            assertEquals(0, server.stagedUploadCount)
            assertEquals(0L, server.stagedUploadTotalBytes)
            assertNull(server.consumeUpload(handle2))
        } finally {
            server.close()
            uploadDir.deleteRecursively()
        }
    }
}
