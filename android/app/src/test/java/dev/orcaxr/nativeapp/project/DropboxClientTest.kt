package dev.orcaxr.nativeapp.project

import com.sun.net.httpserver.HttpServer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File
import java.net.InetSocketAddress
import java.nio.file.Files

class DropboxClientTest {
    private val sampleId = "0123456789abcdef0123456789abcdef"
    private val sampleToken = "b".repeat(64)

    @Test
    fun formatsAndParsesTransferCodesAndShorthand() {
        val code = DropboxClient.formatTransferCode("http://192.168.1.40:3000/", sampleId, sampleToken)
        assertEquals("${DropboxClient.CODE_PREFIX}|http://192.168.1.40:3000|$sampleId|$sampleToken", code)

        val parsed = DropboxClient.parseTransferCode("  $code  ")
        assertEquals("http://192.168.1.40:3000", parsed.endpoint)
        assertEquals(sampleId, parsed.id)
        assertEquals(sampleToken, parsed.token)

        val shorthand = DropboxClient.parseTransferCode("$sampleId:$sampleToken", "http://192.168.1.40:3000")
        assertEquals(parsed, shorthand)

        try {
            DropboxClient.parseTransferCode("invalid")
            fail("Expected IllegalArgumentException")
        } catch (_: IllegalArgumentException) {
        }
    }

    @Test
    fun roundTripsUploadLatestAndSingleUseDownloadAgainstLocalHttpServer() {
        val payload = byteArrayOf(0x50, 0x4B, 0x03, 0x04, 1, 2, 3, 4, 5)
        var lastAuthHeader: String? = null
        var lastClaimHeader: String? = null
        var claimed = false

        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/api/dropbox") { exchange ->
            val path = exchange.requestURI.path
            when {
                exchange.requestMethod == "POST" && path == "/api/dropbox" -> {
                    lastAuthHeader = exchange.requestHeaders.getFirst("Authorization")
                    exchange.requestBody.readBytes()
                    val json = """{"id":"$sampleId","token":"$sampleToken","filename":"plate.3mf","bytes":${payload.size},"expiresAt":1900000000000}"""
                    val out = json.toByteArray()
                    exchange.responseHeaders.add("Content-Type", "application/json")
                    exchange.sendResponseHeaders(201, out.size.toLong())
                    exchange.responseBody.use { it.write(out) }
                }
                exchange.requestMethod == "GET" && path == "/api/dropbox/latest" -> {
                    lastAuthHeader = exchange.requestHeaders.getFirst("Authorization")
                    val json = if (!claimed) {
                        """{"pending":{"id":"$sampleId","filename":"plate.3mf","bytes":${payload.size},"expiresAt":1900000000000}}"""
                    } else {
                        """{"pending":null}"""
                    }
                    val out = json.toByteArray()
                    exchange.responseHeaders.add("Content-Type", "application/json")
                    exchange.sendResponseHeaders(200, out.size.toLong())
                    exchange.responseBody.use { it.write(out) }
                }
                exchange.requestMethod == "GET" && path == "/api/dropbox/$sampleId" -> {
                    lastClaimHeader = exchange.requestHeaders.getFirst("X-OrcaXR-Dropbox-Token")
                    claimed = true
                    exchange.responseHeaders.add("Content-Disposition", """attachment; filename="plate.3mf"""")
                    exchange.sendResponseHeaders(200, payload.size.toLong())
                    exchange.responseBody.use { it.write(payload) }
                }
                else -> {
                    exchange.sendResponseHeaders(404, -1)
                }
            }
        }
        server.start()
        val tempDir = Files.createTempDirectory("orcaxr-dropbox-test").toFile()
        try {
            val endpoint = "http://127.0.0.1:${server.address.port}"
            val client = DropboxClient()

            val srcFile = File(tempDir, "src.3mf").apply { writeBytes(payload) }
            val uploaded = client.upload(endpoint, "srv-token", srcFile, "plate.3mf")
            assertEquals("Bearer srv-token", lastAuthHeader)
            assertEquals(sampleId, uploaded.id)
            assertEquals("plate.3mf", uploaded.filename)
            assertTrue(uploaded.transferCode.startsWith("${DropboxClient.CODE_PREFIX}|$endpoint|"))

            val latest = client.latest(endpoint, "srv-token")
            assertNotNull(latest)
            assertEquals(sampleId, latest!!.id)

            val dstFile = File(tempDir, "dst.3mf")
            val downloaded = client.download(endpoint, sampleId, dstFile, claimToken = sampleToken)
            assertEquals(sampleToken, lastClaimHeader)
            assertEquals("plate.3mf", downloaded.filename)
            assertArrayEquals(payload, dstFile.readBytes())

            assertNull(client.latest(endpoint, "srv-token"))
        } finally {
            server.stop(0)
            tempDir.deleteRecursively()
        }
    }
}
