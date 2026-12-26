package dev.orcaxr.nativeapp.ai

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import dev.orcaxr.core.Diagnostics
import dev.orcaxr.nativeapp.exports.DiagnosticsLog
import dev.orcaxr.nativeapp.mcp.McpVoiceStatus
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch

/**
 * Standard 1-arg `AndroidViewModel` compatible with `by viewModels()` in `MainActivity`.
 * Holds application-scoped voice/LLM singletons (never an Activity context) and delegates
 * all state/sanitization logic to [VoiceAssistantController], tearing down in [onCleared].
 */
class VoiceAssistantViewModel(application: Application) : AndroidViewModel(application) {
    private val appContext = application.applicationContext
    private val modelManager = LlmModelManager.getInstance(appContext)
    private val voiceManager = VoiceInputManager.getInstance(appContext)
    private val assistant = OrcaAiAssistant(appContext, modelManager)

    /** Optional utterance-start hook capturing `(SessionGuard, selectedObjectIds)` for Voice color handoff. */
    @Volatile var captureUtteranceContext: (() -> VoiceUtteranceContext?)? = null

    /** Optional UI navigation hook opening the pre-filled Change Model Colors sheet on ambiguity/merge/stale outcomes. */
    @Volatile var onColorRemapHandoff: ((VoiceColorRemapHandoff) -> Unit)? = null

    /** Optional UI confirmation hook for unsynced printer spool adoption during Easy-Release Support Interface. */
    @Volatile var onSupportInterfaceHandoff: ((VoiceHandoff.SupportInterface) -> Unit)? = null

    private val controller = VoiceAssistantController(
        voice = object : VoiceSessionGateway {
            override fun startListening(onResult: (String) -> Unit) = voiceManager.startListening(onResult)
            override fun stopListening() = voiceManager.stopListening()
            override fun cancel() = voiceManager.cancel()
            override fun clearError() = voiceManager.clearError()
            override fun speak(text: String) = voiceManager.speak(text)
        },
        assistant = object : VoiceAssistantQueryGateway {
            override suspend fun query(prompt: String, history: List<AssistantMessage>): AssistantResponse =
                assistant.query(prompt, history)
        },
        scope = viewModelScope,
        logSanitizedError = { scope, sanitized ->
            DiagnosticsLog.record(Diagnostics.Level.ERROR, scope, sanitized)
        },
        captureUtteranceContext = { captureUtteranceContext?.invoke() },
        onColorRemapHandoff = { handoff -> onColorRemapHandoff?.invoke(handoff) },
        onSupportInterfaceHandoff = { handoff -> onSupportInterfaceHandoff?.invoke(handoff) },
    )

    val state: StateFlow<VoiceUiState> = controller.state

    @Volatile
    var latestMcpStatus: McpVoiceStatus = McpVoiceStatus()
        private set

    init {
        viewModelScope.launch {
            val availability = combine(
                modelManager.activeEngine,
                modelManager.aiCoreStatus,
                modelManager.downloadState,
            ) { engine, aiCore, dl ->
                engine != null || aiCore is AICoreStatus.Ready || dl is DownloadState.Ready
            }
            combine(
                availability,
                voiceManager.isListening,
                voiceManager.partialText,
                voiceManager.soundLevel,
                voiceManager.lastError,
            ) { available, listening, partial, level, err ->
                controller.syncRuntime(available, listening, partial, level, err)
            }.collect { }
        }
        viewModelScope.launch {
            state.collect { ui -> latestMcpStatus = ui.toMcpStatus() }
        }
    }

    fun startListening() = controller.startListening()
    fun stopListening() = controller.stopListening()
    fun reportPermissionDenied(message: String) = controller.reportPermissionDenied(message)
    fun dismissTransient() = controller.dismissTransient()
    fun cancelAndDismiss() = controller.cancelAndDismiss()

    override fun onCleared() {
        controller.close()
        super.onCleared()
    }
}
