package dev.orcaxr.nativeapp.ai

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceAssistantViewModelTest {
    private class FakeVoice : VoiceSessionGateway {
        var started = 0
        var stopped = 0
        var cancelled = 0
        var cleared = 0
        var spoken = mutableListOf<String>()
        var callback: ((String) -> Unit)? = null

        override fun startListening(onResult: (String) -> Unit) {
            started++
            callback = onResult
        }

        override fun stopListening() {
            stopped++
        }

        override fun cancel() {
            cancelled++
        }

        override fun clearError() {
            cleared++
        }

        override fun speak(text: String) {
            spoken.add(text)
        }
    }

    @Test fun sanitizesExceptionsWithoutLeakingSpokenPrompt() = runBlocking {
        val voice = FakeVoice()
        val logged = mutableListOf<Pair<String, String>>()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val controller = VoiceAssistantController(
            voice = voice,
            assistant = object : VoiceAssistantQueryGateway {
                override suspend fun query(prompt: String, history: List<AssistantMessage>): AssistantResponse {
                    throw IllegalStateException("Secret spoken prompt: $prompt")
                }
            },
            scope = scope,
            logSanitizedError = { s, m -> logged.add(s to m) },
            clockMs = { 42L },
        )

        controller.syncRuntime(available = true, listening = false, partialText = "", soundLevel = 0f, voiceError = null)
        controller.handleSpeechResult("my secret prompt")

        assertEquals(1, logged.size)
        assertEquals("voice", logged.single().first)
        assertEquals("voice_error:IllegalStateException", logged.single().second)
        assertFalse(logged.single().second.contains("secret"))
        assertTrue(controller.state.value.isErrorOutcome)
        assertEquals(42L, controller.state.value.outcomeEpoch)
        assertTrue(controller.state.value.toMcpStatus().hasError)
    }

    @Test fun closeCancelsVoiceAndClearsTransientState() {
        val voice = FakeVoice()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val controller = VoiceAssistantController(
            voice = voice,
            assistant = object : VoiceAssistantQueryGateway {
                override suspend fun query(prompt: String, history: List<AssistantMessage>): AssistantResponse =
                    AssistantResponse(text = "Done")
            },
            scope = scope,
            logSanitizedError = { _, _ -> },
        )

        controller.startListening()
        assertEquals(1, voice.started)
        controller.reportPermissionDenied("denied")
        assertTrue(controller.state.value.isErrorOutcome)
        controller.cancelAndDismiss()
        assertNull(controller.state.value.statusText)
        assertFalse(controller.state.value.isErrorOutcome)
        controller.close()
        assertTrue(voice.cancelled >= 2)
    }
}
