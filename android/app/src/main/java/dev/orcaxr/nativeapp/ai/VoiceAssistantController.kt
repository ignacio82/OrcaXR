package dev.orcaxr.nativeapp.ai

import dev.orcaxr.core.ProjectIntents
import dev.orcaxr.nativeapp.mcp.McpVoiceStatus
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** Platform-free voice UI state snapshot. */
data class VoiceUiState(
    val available: Boolean = false,
    val listening: Boolean = false,
    val executing: Boolean = false,
    val partialText: String = "",
    val soundLevel: Float = 0f,
    val statusText: String? = null,
    val errorText: String? = null,
    val isErrorOutcome: Boolean = false,
    val outcomeEpoch: Long = 0L,
) {
    val active: Boolean
        get() = listening || executing || !statusText.isNullOrBlank() || !errorText.isNullOrBlank()

    fun toMcpStatus(): McpVoiceStatus = McpVoiceStatus(
        available = available,
        listening = listening,
        executing = executing,
        hasError = isErrorOutcome || !errorText.isNullOrBlank(),
    )
}

/** Platform-free gateway interfaces so [VoiceAssistantController] runs on plain JVM JUnit. */
interface VoiceSessionGateway {
    fun startListening(onResult: (String) -> Unit)
    fun stopListening()
    fun cancel()
    fun clearError()
    fun speak(text: String)
}

interface VoiceAssistantQueryGateway {
    suspend fun query(prompt: String, history: List<AssistantMessage>): AssistantResponse
}

/** Snapshot captured at speech start so Voice color handoffs preserve the spoken scope/guard. */
data class VoiceUtteranceContext(
    val guard: ProjectIntents.SessionGuard? = null,
    val selectedObjectIds: List<String> = emptyList(),
)

/**
 * Pure-Kotlin voice orchestration controller owned by [VoiceAssistantViewModel].
 * Sanitizes voice/LLM exceptions to error class name before logging so raw spoken prompts
 * never reach [DiagnosticsLog] or LAN MCP logs.
 */
class VoiceAssistantController(
    private val voice: VoiceSessionGateway,
    private val assistant: VoiceAssistantQueryGateway,
    private val scope: CoroutineScope,
    private val logSanitizedError: (scope: String, sanitized: String) -> Unit,
    private val clockMs: () -> Long = System::currentTimeMillis,
    private val captureUtteranceContext: (() -> VoiceUtteranceContext?)? = null,
    private val onColorRemapHandoff: ((VoiceColorRemapHandoff) -> Unit)? = null,
    private val onSupportInterfaceHandoff: ((VoiceHandoff.SupportInterface) -> Unit)? = null,
) {
    private val _state = MutableStateFlow(VoiceUiState())
    val state: StateFlow<VoiceUiState> = _state.asStateFlow()

    private val history = ArrayDeque<AssistantMessage>()
    private var activeJob: Job? = null
    @Volatile private var utteranceContext: VoiceUtteranceContext? = null

    fun syncRuntime(
        available: Boolean,
        listening: Boolean,
        partialText: String,
        soundLevel: Float,
        voiceError: String?,
    ) {
        val current = _state.value
        _state.value = current.copy(
            available = available,
            listening = listening,
            partialText = partialText,
            soundLevel = soundLevel,
            errorText = voiceError,
        )
    }

    fun startListening() {
        utteranceContext = runCatching { captureUtteranceContext?.invoke() }.getOrNull()
        _state.value = _state.value.copy(statusText = null, isErrorOutcome = false)
        voice.startListening(::handleSpeechResult)
    }

    fun stopListening() {
        voice.stopListening()
    }

    fun reportPermissionDenied(message: String) {
        _state.value = _state.value.copy(
            statusText = message,
            isErrorOutcome = true,
            outcomeEpoch = clockMs(),
        )
    }

    fun handleSpeechResult(spokenPrompt: String) {
        val trimmed = spokenPrompt.trim()
        if (trimmed.isEmpty() || _state.value.executing) return
        _state.value = _state.value.copy(
            executing = true,
            statusText = null,
            isErrorOutcome = false,
        )
        val snapshot = history.toList()
        activeJob?.cancel()
        activeJob = scope.launch {
            try {
                val res = assistant.query(trimmed, snapshot)
                history.addLast(AssistantMessage(isUser = true, text = trimmed))
                history.addLast(
                    AssistantMessage(
                        isUser = false,
                        text = res.text,
                        toolCall = res.toolCall,
                        toolResult = res.toolResultText,
                    ),
                )
                while (history.size > 8) history.removeFirst()
                res.colorRemapHandoff?.let { rawHandoff ->
                    val captured = utteranceContext
                    val enriched = rawHandoff.copy(
                        explicitObjectIds = rawHandoff.explicitObjectIds ?: captured?.selectedObjectIds?.takeIf { it.isNotEmpty() },
                        capturedGuard = rawHandoff.capturedGuard ?: captured?.guard,
                    )
                    onColorRemapHandoff?.invoke(enriched)
                }
                res.supportInterfaceHandoff?.let { handoff ->
                    onSupportInterfaceHandoff?.invoke(handoff)
                }
                voice.speak(res.text)
                _state.value = _state.value.copy(
                    executing = false,
                    statusText = res.text,
                    isErrorOutcome = res.isError,
                    outcomeEpoch = clockMs(),
                )
            } catch (failure: Throwable) {
                val sanitized = sanitizeThrowable(failure)
                logSanitizedError("voice", sanitized)
                _state.value = _state.value.copy(
                    executing = false,
                    statusText = sanitized,
                    isErrorOutcome = true,
                    outcomeEpoch = clockMs(),
                )
            }
        }
    }

    fun dismissTransient() {
        val current = _state.value
        if (!current.listening && !current.executing) {
            voice.clearError()
            _state.value = current.copy(statusText = null, errorText = null, isErrorOutcome = false)
        }
    }

    fun cancelAndDismiss() {
        activeJob?.cancel()
        activeJob = null
        voice.cancel()
        voice.clearError()
        _state.value = _state.value.copy(
            listening = false,
            executing = false,
            statusText = null,
            errorText = null,
            isErrorOutcome = false,
        )
    }

    fun close() {
        activeJob?.cancel()
        activeJob = null
        voice.cancel()
        history.clear()
    }

    companion object {
        /** Strips exception messages (which may echo spoken prompts) down to class name only. */
        fun sanitizeThrowable(failure: Throwable): String =
            "voice_error:${failure.javaClass.simpleName.ifBlank { "Throwable" }}"
    }
}
