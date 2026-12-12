package dev.orcaxr.nativeapp.ai

import android.content.Context
import android.graphics.Bitmap
import android.util.Log
import com.google.mlkit.genai.common.DownloadStatus
import com.google.mlkit.genai.common.FeatureStatus
import com.google.mlkit.genai.prompt.Generation
import com.google.mlkit.genai.prompt.GenerativeModel
import com.google.mlkit.genai.prompt.ImagePart
import com.google.mlkit.genai.prompt.TextPart
import com.google.mlkit.genai.prompt.generateContentRequest
import dev.orcaxr.nativeapp.mcp.McpJson
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

class AICoreEngine(private val context: Context) : LlmEngine {
    override val backendName: String = "Gemini Nano (Tensor TPU)"
    override val backendKind: LlmBackend = LlmBackend.AICORE

    companion object {
        private const val TAG = "AICoreEngine"
        private const val DEFAULT_TOKEN_LIMIT = 4096
        private const val OUTPUT_TOKEN_RESERVE = 192
        private const val MIN_INPUT_TOKEN_BUDGET = 512
        private val mutex = Mutex()
        @Volatile private var cachedModel: GenerativeModel? = null
        @Volatile private var cachedTokenLimit: Int? = null

        /**
         * Formats an [LlmToolDefinition] into a compact single-line signature + brief description
         * so on-device models (Gemini Nano / AICore) stay well within their input token budget.
         */
        internal fun formatCompactTool(tool: LlmToolDefinition): String {
            val props = (tool.inputSchema["properties"] as? Map<*, *>).orEmpty()
            val required = (tool.inputSchema["required"] as? List<*>)
                ?.mapNotNull { it as? String }
                ?.toSet()
                .orEmpty()

            val paramsText = props.entries.joinToString(", ") { (k, v) ->
                val name = k.toString()
                val spec = v as? Map<*, *>
                val enumVals = (spec?.get("enum") as? List<*>)
                    ?.mapNotNull { it?.toString() }
                    ?.takeIf { it.isNotEmpty() && it.size <= 6 }
                val typeDesc = if (enumVals != null) {
                    enumVals.joinToString("|") { "\"$it\"" }
                } else {
                    (spec?.get("type") as? String) ?: "any"
                }
                val reqMark = if (name in required) "*" else ""
                "$name$reqMark: $typeDesc"
            }

            val firstLine = tool.description
                .lineSequence()
                .map { it.trim() }
                .firstOrNull { it.isNotEmpty() }
                .orEmpty()
                .let { if (it.length > 140) it.take(137).trimEnd() + "..." else it }

            return "- ${tool.name}($paramsText): $firstLine"
        }

        internal fun buildToolCallPrompt(prompt: String, tools: List<LlmToolDefinition>): String {
            val toolsDesc = tools.joinToString("\n") { formatCompactTool(it) }
            return """
You are OrcaXR AI, a 3D printing slicer assistant. Choose a tool when the user asks to perform an action or query live state.

TOOLS (* = required):
$toolsDesc

OUTPUT FORMAT (strict JSON only, no markdown):
- Tool call: {"tool": "<tool_name>", "arguments": { ... }}
- Chat only: {"response": "<short plain-English answer>"}

$prompt
""".trim()
        }

        internal fun trimContextKeepingInstruction(prompt: String, maxChars: Int): String {
            if (prompt.length <= maxChars) return prompt
            val marker = "USER INSTRUCTION:"
            val idx = prompt.lastIndexOf(marker)
            if (idx < 0) return prompt.takeLast(maxChars)
            val tail = prompt.substring(idx)
            val headBudget = (maxChars - tail.length - 16).coerceAtLeast(0)
            if (headBudget <= 0) return tail.take(maxChars)
            return prompt.substring(0, headBudget).trimEnd() + "\n...\n" + tail
        }

        internal fun parseToolCallJson(raw: String): LlmToolCall? {
            val clean = raw.trim()
                .removeSurrounding("```json", "```")
                .removeSurrounding("```", "```")
                .trim()
            val start = clean.indexOf('{')
            val end = clean.lastIndexOf('}')
            if (start < 0 || end <= start) return null

            val jsonStr = clean.substring(start, end + 1)
            val map = McpJson.parseObject(jsonStr) ?: return null
            val tool = (map["tool"] as? String)
                ?: (map["name"] as? String)
                ?: (map["function"] as? String)
                ?: return null
            val trimmedTool = tool.trim()
            if (trimmedTool.isEmpty()) return null
            val args = map["arguments"] ?: map["args"] ?: map["parameters"]
            val argsJson = if (args is Map<*, *>) {
                @Suppress("UNCHECKED_CAST")
                McpJson.stringify(args as Map<String, Any?>)
            } else {
                "{}"
            }
            return LlmToolCall(name = trimmedTool, arguments = argsJson)
        }

        suspend fun checkStatus(): AICoreStatus {
            val model = try {
                obtainModel()
            } catch (t: Throwable) {
                Log.w(TAG, "checkStatus failed to obtain model", t)
                return AICoreStatus.Unavailable(t.message ?: "Could not get AICore client")
            }
            if (model == null) return AICoreStatus.Unavailable("AICore client unavailable")

            return try {
                when (model.checkStatus()) {
                    FeatureStatus.AVAILABLE -> AICoreStatus.Ready
                    FeatureStatus.DOWNLOADABLE -> AICoreStatus.Downloadable
                    FeatureStatus.DOWNLOADING -> AICoreStatus.Downloading(0f, 0L, 0L)
                    FeatureStatus.UNAVAILABLE -> AICoreStatus.Unavailable("AICore reports UNAVAILABLE")
                    else -> AICoreStatus.Unavailable("Unknown FeatureStatus")
                }
            } catch (t: Throwable) {
                Log.w(TAG, "checkStatus threw", t)
                AICoreStatus.Unavailable(t.message ?: "checkStatus error")
            }
        }

        fun downloadFeature(): Flow<AICoreStatus> {
            val model = obtainModel() ?: return flow {
                emit(AICoreStatus.Error("AICore client not available"))
            }

            return flow {
                model.download()
                    .collect { ds ->
                        when (ds) {
                            is DownloadStatus.DownloadStarted -> emit(
                                AICoreStatus.Downloading(0f, 0L, ds.bytesToDownload)
                            )
                            is DownloadStatus.DownloadProgress -> emit(
                                AICoreStatus.Downloading(0f, ds.totalBytesDownloaded, 0L)
                            )
                            is DownloadStatus.DownloadCompleted -> emit(AICoreStatus.Warming)
                            is DownloadStatus.DownloadFailed -> emit(
                                AICoreStatus.Error(ds.e.message ?: "Download failed")
                            )
                        }
                    }
            }.catch { t ->
                Log.w(TAG, "downloadFeature error", t)
                emit(AICoreStatus.Error(t.message ?: "Download flow error"))
            }
        }

        suspend fun warmup(): AICoreStatus {
            val model = obtainModel() ?: return AICoreStatus.Unavailable("Model unavailable")
            return try {
                model.warmup()
                AICoreStatus.Ready
            } catch (c: CancellationException) {
                throw c
            } catch (t: Throwable) {
                Log.w(TAG, "warmup failed", t)
                AICoreStatus.Error(t.message ?: "warmup failed")
            }
        }

        private fun obtainModel(): GenerativeModel? {
            cachedModel?.let { return it }
            return try {
                val client = Generation.getClient()
                cachedModel = client
                client
            } catch (t: Throwable) {
                Log.w(TAG, "Generation.getClient() failed", t)
                null
            }
        }
    }

    override suspend fun runInference(
        prompt: String,
        images: List<Bitmap>,
        profile: LlmInferenceProfile,
        onToken: ((String) -> Unit)?,
    ): String = mutex.withLock {
        val model = obtainModel() ?: error("AICore model unavailable")
        val image = images.firstOrNull()

        val request = if (image != null) {
            generateContentRequest(ImagePart(image), TextPart(prompt)) {
                temperature = profile.temperature.coerceIn(0f, 1f)
                topK = profile.topK
                candidateCount = 1
            }
        } else {
            generateContentRequest(TextPart(prompt)) {
                temperature = profile.temperature.coerceIn(0f, 1f)
                topK = profile.topK
                candidateCount = 1
            }
        }

        val sb = StringBuilder()
        try {
            model.generateContentStream(request)
                .onEach { response ->
                    val text = response.candidates.firstOrNull()?.text.orEmpty()
                    if (text.isNotEmpty()) {
                        sb.append(text)
                        onToken?.invoke(sb.toString())
                    }
                }
                .collect { /* consume */ }
        } catch (c: CancellationException) {
            throw c
        } catch (t: Throwable) {
            Log.e(TAG, "generateContentStream failed", t)
            throw t
        }
        sb.toString()
    }

    private suspend fun resolveInputTokenBudget(model: GenerativeModel): Pair<Int, Int> {
        val tokenLimit = cachedTokenLimit ?: try {
            model.getTokenLimit().also { limit ->
                if (limit > 0) cachedTokenLimit = limit
            }
        } catch (t: Throwable) {
            Log.w(TAG, "getTokenLimit failed, using fallback $DEFAULT_TOKEN_LIMIT", t)
            DEFAULT_TOKEN_LIMIT
        }
        val effectiveLimit = if (tokenLimit > 0) tokenLimit else DEFAULT_TOKEN_LIMIT
        val maxInput = (effectiveLimit - OUTPUT_TOKEN_RESERVE).coerceAtLeast(MIN_INPUT_TOKEN_BUDGET)
        return effectiveLimit to maxInput
    }

    private suspend fun countPromptTokens(model: GenerativeModel, text: String): Int? = try {
        val req = generateContentRequest(TextPart(text)) {}
        model.countTokens(req).totalTokens
    } catch (t: Throwable) {
        Log.w(TAG, "countTokens failed: ${t.message}")
        null
    }

    override suspend fun runToolCall(
        prompt: String,
        tools: List<LlmToolDefinition>,
        profile: LlmInferenceProfile,
    ): LlmToolCall? {
        val model = obtainModel() ?: error("AICore model unavailable")
        val (tokenLimit, maxInputTokens) = resolveInputTokenBudget(model)

        var activeTools = tools
        var activePrompt = prompt
        var structuredPrompt = buildToolCallPrompt(activePrompt, activeTools)
        var tokenCount = countPromptTokens(model, structuredPrompt)

        // Progressively drop lower-priority trailing tools until the prompt fits the model's budget.
        while (tokenCount != null && tokenCount > maxInputTokens && activeTools.size > 1) {
            val nextSize = (activeTools.size * maxInputTokens / tokenCount).coerceIn(1, activeTools.size - 1)
            activeTools = activeTools.take(nextSize)
            structuredPrompt = buildToolCallPrompt(activePrompt, activeTools)
            tokenCount = countPromptTokens(model, structuredPrompt)
        }

        // If still over budget (e.g. very large context), trim context while keeping the user instruction.
        var trimAttempts = 0
        while (tokenCount != null && tokenCount > maxInputTokens && trimAttempts < 3) {
            val targetChars = (activePrompt.length.toLong() * maxInputTokens / tokenCount * 85 / 100)
                .toInt()
                .coerceAtLeast(256)
            activePrompt = trimContextKeepingInstruction(activePrompt, targetChars)
            structuredPrompt = buildToolCallPrompt(activePrompt, activeTools)
            tokenCount = countPromptTokens(model, structuredPrompt)
            trimAttempts++
        }

        Log.i(
            TAG,
            "runToolCall: tools=${activeTools.size}/${tools.size}, tokens=${tokenCount ?: -1}/$maxInputTokens (limit=$tokenLimit, chars=${structuredPrompt.length})",
        )

        val raw = runInference(structuredPrompt, profile = profile)
        Log.d(TAG, "runToolCall raw output: ${raw.take(240)}")
        return parseToolCallJson(raw)
    }

    override fun close() {
        // AICore client is process-scoped, don't close singleton
    }
}
