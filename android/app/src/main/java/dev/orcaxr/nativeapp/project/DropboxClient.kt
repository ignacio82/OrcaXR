package dev.orcaxr.nativeapp.project

import dev.orcaxr.core.LanTransportPolicy
import dev.orcaxr.core.LocalNetworkAccess
import dev.orcaxr.core.LocalNetworkPermission
import dev.orcaxr.nativeapp.widget.SimpleJson
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.URI
import java.util.Locale
import java.util.concurrent.TimeUnit

data class DropboxUploadResult(
    val id: String,
    val token: String,
    val filename: String,
    val bytes: Long,
    val expiresAtMs: Long,
    val transferCode: String,
)

data class DropboxPendingItem(
    val id: String,
    val filename: String,
    val bytes: Long,
    val expiresAtMs: Long,
)

data class DropboxDownloadResult(
    val file: File,
    val filename: String,
    val bytes: Long,
)

data class ParsedDropboxTransferCode(
    val endpoint: String,
    val id: String,
    val token: String,
)

/**
 * Client for OrcaXR's opt-in `server/server.js` `/api/dropbox` file continuity route.
 * Enforces the exact same transport security boundaries as `ExternalSlicerClient`:
 * [LocalNetworkAccess.gate], [LanTransportPolicy.cleartextGuard], no HTTP redirects,
 * no automatic retries, streaming multipart upload, and bounded streaming download to disk.
 */
class DropboxClient(
    baseClient: OkHttpClient = OkHttpClient(),
    localNetwork: LocalNetworkPermission? = null,
) {
    companion object {
        const val CODE_PREFIX = "orcaxr-dropbox:v1"
        const val MAX_DOWNLOAD_BYTES = 256L * 1024L * 1024L
        private const val MAX_JSON_REPLY_BYTES = 256 * 1024
        private val ID_RE = Regex("^[0-9a-fA-F]{32}$")
        private val TOKEN_RE = Regex("^[0-9a-fA-F]{64}$")
        private val MEDIA_3MF = SharedProjects.MIME_3MF.toMediaType()
        private val MEDIA_OCTET = "application/octet-stream".toMediaType()

        fun normalizeEndpoint(raw: String): String? {
            val trimmed = raw.trim().trimEnd('/')
            if (trimmed.isEmpty()) return null
            val uri = runCatching { URI(trimmed) }.getOrNull() ?: return null
            val scheme = uri.scheme?.lowercase(Locale.ROOT) ?: return null
            if (scheme != "http" && scheme != "https") return null
            if (uri.host.isNullOrBlank() || !uri.userInfo.isNullOrEmpty()) return null
            return buildString {
                append(scheme).append("://").append(uri.rawAuthority)
                val path = uri.rawPath?.trimEnd('/').orEmpty()
                if (path.isNotEmpty() && path != "/") append(path)
            }
        }

        fun formatTransferCode(endpoint: String, id: String, token: String): String {
            val normalized = normalizeEndpoint(endpoint)
                ?: throw IllegalArgumentException("A valid http(s) server URL is required.")
            require(ID_RE.matches(id) && TOKEN_RE.matches(token)) {
                "Invalid dropbox transfer identifier or claim token."
            }
            return "$CODE_PREFIX|$normalized|${id.lowercase(Locale.ROOT)}|${token.lowercase(Locale.ROOT)}"
        }

        fun parseTransferCode(raw: String, fallbackEndpoint: String = ""): ParsedDropboxTransferCode {
            val trimmed = raw.trim()
            if (trimmed.isEmpty()) throw IllegalArgumentException("Enter a transfer code.")

            if (trimmed.startsWith("$CODE_PREFIX|")) {
                val parts = trimmed.split('|')
                if (parts.size != 4) throw IllegalArgumentException("Transfer code is malformed.")
                val endpoint = normalizeEndpoint(parts[1])
                    ?: throw IllegalArgumentException("Transfer code contains an invalid server URL.")
                val id = parts[2].trim().lowercase(Locale.ROOT)
                val token = parts[3].trim().lowercase(Locale.ROOT)
                if (!ID_RE.matches(id) || !TOKEN_RE.matches(token)) {
                    throw IllegalArgumentException("Transfer code contains an invalid transfer ID or claim token.")
                }
                return ParsedDropboxTransferCode(endpoint, id, token)
            }

            val colon = trimmed.indexOf(':')
            if (colon > 0) {
                val id = trimmed.substring(0, colon).trim().lowercase(Locale.ROOT)
                val token = trimmed.substring(colon + 1).trim().lowercase(Locale.ROOT)
                if (ID_RE.matches(id) && TOKEN_RE.matches(token)) {
                    val endpoint = normalizeEndpoint(fallbackEndpoint)
                        ?: throw IllegalArgumentException("Configure an external slicer server URL in Prepare first, or paste the full transfer code.")
                    return ParsedDropboxTransferCode(endpoint, id, token)
                }
            }

            throw IllegalArgumentException("Unrecognized transfer code format.")
        }

        internal fun parseContentDispositionFilename(header: String?, fallback: String): String {
            if (header.isNullOrBlank()) return fallback
            val quoted = Regex("""filename="([^"]+)"""", RegexOption.IGNORE_CASE).find(header)
            if (quoted != null && quoted.groupValues[1].isNotBlank()) return quoted.groupValues[1].trim()
            val bare = Regex("""filename=([^;\s]+)""", RegexOption.IGNORE_CASE).find(header)
            if (bare != null && bare.groupValues[1].isNotBlank()) return bare.groupValues[1].trim()
            return fallback
        }
    }

    private val http: OkHttpClient = baseClient.newBuilder()
        .apply { localNetwork?.let { addInterceptor(LocalNetworkAccess.gate(it, baseClient.dns)) } }
        .addNetworkInterceptor(LanTransportPolicy.cleartextGuard)
        .connectionPool(LanTransportPolicy.idleConnections())
        .followRedirects(false)
        .followSslRedirects(false)
        .retryOnConnectionFailure(false)
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .build()

    fun upload(
        endpoint: String,
        serverToken: String,
        file: File,
        filename: String,
    ): DropboxUploadResult {
        val base = normalizeEndpoint(endpoint)
            ?: throw IOException("Configure an external slicer server URL in Prepare first.")
        val safeName = filename.trim().ifEmpty { "project.3mf" }
        val mediaType = if (safeName.lowercase(Locale.ROOT).endsWith(".3mf")) MEDIA_3MF else MEDIA_OCTET
        val multipart = MultipartBody.Builder()
            .setType(MultipartBody.FORM)
            .addFormDataPart("file", safeName, file.asRequestBody(mediaType))
            .build()
        val req = Request.Builder()
            .url("$base/api/dropbox")
            .post(multipart)
            .apply {
                if (serverToken.isNotBlank()) header("Authorization", "Bearer ${serverToken.trim()}")
            }
            .build()

        http.newCall(req).execute().use { response ->
            val body = readBoundedString(response)
            if (!response.isSuccessful) {
                throw IOException(describeError(response.code, body, "Dropbox upload failed"))
            }
            val obj = SimpleJson.parse(body) as? Map<*, *>
                ?: throw IOException("Server returned an invalid dropbox transfer receipt.")
            val id = (obj["id"] as? String)?.trim().orEmpty()
            val token = (obj["token"] as? String)?.trim().orEmpty()
            if (!ID_RE.matches(id) || !TOKEN_RE.matches(token)) {
                throw IOException("Server returned an invalid dropbox transfer receipt.")
            }
            val outName = (obj["filename"] as? String)?.trim()?.ifEmpty { null } ?: safeName
            val outBytes = (obj["bytes"] as? Number)?.toLong() ?: file.length()
            val expiresAt = (obj["expiresAt"] as? Number)?.toLong() ?: (System.currentTimeMillis() + 120_000L)
            return DropboxUploadResult(
                id = id,
                token = token,
                filename = outName,
                bytes = outBytes,
                expiresAtMs = expiresAt,
                transferCode = formatTransferCode(base, id, token),
            )
        }
    }

    fun latest(endpoint: String, serverToken: String): DropboxPendingItem? {
        val base = normalizeEndpoint(endpoint)
            ?: throw IOException("Configure an external slicer server URL in Prepare first.")
        val req = Request.Builder()
            .url("$base/api/dropbox/latest")
            .get()
            .apply {
                if (serverToken.isNotBlank()) header("Authorization", "Bearer ${serverToken.trim()}")
            }
            .build()

        http.newCall(req).execute().use { response ->
            val body = readBoundedString(response)
            if (!response.isSuccessful) {
                throw IOException(describeError(response.code, body, "Failed to check server dropbox"))
            }
            val obj = SimpleJson.parse(body) as? Map<*, *> ?: return null
            val pending = obj["pending"] as? Map<*, *> ?: return null
            val id = (pending["id"] as? String)?.trim().orEmpty()
            if (!ID_RE.matches(id)) return null
            val name = (pending["filename"] as? String)?.trim()?.ifEmpty { null } ?: "project.3mf"
            val bytes = (pending["bytes"] as? Number)?.toLong() ?: 0L
            val expiresAt = (pending["expiresAt"] as? Number)?.toLong() ?: System.currentTimeMillis()
            return DropboxPendingItem(id = id, filename = name, bytes = bytes, expiresAtMs = expiresAt)
        }
    }

    fun download(
        endpoint: String,
        id: String,
        targetFile: File,
        serverToken: String = "",
        claimToken: String = "",
        fallbackFilename: String = "project.3mf",
    ): DropboxDownloadResult {
        val base = normalizeEndpoint(endpoint)
            ?: throw IOException("Configure an external slicer server URL in Prepare first.")
        if (!ID_RE.matches(id)) throw IOException("Invalid transfer ID.")
        val req = Request.Builder()
            .url("$base/api/dropbox/${id.lowercase(Locale.ROOT)}")
            .get()
            .apply {
                if (claimToken.isNotBlank()) {
                    header("X-OrcaXR-Dropbox-Token", claimToken.trim())
                } else if (serverToken.isNotBlank()) {
                    header("Authorization", "Bearer ${serverToken.trim()}")
                }
            }
            .build()

        http.newCall(req).execute().use { response ->
            if (!response.isSuccessful) {
                val body = readBoundedString(response)
                throw IOException(describeError(response.code, body, "Dropbox download failed"))
            }
            val body = response.body ?: throw IOException("Empty dropbox download response.")
            val filename = parseContentDispositionFilename(
                response.header("Content-Disposition"),
                fallbackFilename.trim().ifEmpty { "project.3mf" },
            )
            var total = 0L
            targetFile.parentFile?.mkdirs()
            try {
                body.byteStream().use { input ->
                    FileOutputStream(targetFile).use { output ->
                        val buffer = ByteArray(64 * 1024)
                        while (true) {
                            val read = input.read(buffer)
                            if (read < 0) break
                            total += read
                            if (total > MAX_DOWNLOAD_BYTES) {
                                throw IOException("Downloaded transfer exceeds the 256 MiB limit.")
                            }
                            output.write(buffer, 0, read)
                        }
                    }
                }
            } catch (failure: Throwable) {
                targetFile.delete()
                throw failure
            }
            return DropboxDownloadResult(file = targetFile, filename = filename, bytes = total)
        }
    }

    private fun readBoundedString(response: okhttp3.Response): String {
        val body = response.body ?: return ""
        val source = body.source()
        source.request(MAX_JSON_REPLY_BYTES.toLong() + 1)
        val available = minOf(source.buffer.size, MAX_JSON_REPLY_BYTES.toLong())
        return source.buffer.clone().readUtf8(available)
    }

    private fun describeError(status: Int, body: String, fallback: String): String {
        val parsed = runCatching { SimpleJson.parse(body) as? Map<*, *> }.getOrNull()
        val error = parsed?.get("error") as? Map<*, *>
        val code = error?.get("code") as? String
        val msg = error?.get("message") as? String
        if (status == 404 && code == "NOT_FOUND") {
            return "Server dropbox is disabled. Start the OrcaXR server with ORCAXR_DROPBOX=1 to enable device handoff."
        }
        if (status == 404 && code == "DROPBOX_NOT_FOUND") {
            return "Transfer not found, already claimed, or expired."
        }
        if (!msg.isNullOrBlank()) return msg
        return when (status) {
            401 -> "Server authentication failed. Check the external slicer bearer token in Prepare."
            413 -> "Project file exceeds the server upload limit."
            else -> "$fallback (HTTP $status)."
        }
    }
}
