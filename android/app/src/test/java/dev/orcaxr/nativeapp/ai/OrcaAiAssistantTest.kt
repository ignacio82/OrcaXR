package dev.orcaxr.nativeapp.ai

import android.graphics.Bitmap
import dev.orcaxr.nativeapp.mcp.McpContent
import dev.orcaxr.nativeapp.mcp.McpTool
import dev.orcaxr.nativeapp.mcp.McpToolRegistry
import dev.orcaxr.nativeapp.mcp.McpToolResult
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OrcaAiAssistantTest {
    class FakeEngine(
        val toolToReturn: LlmToolCall? = null,
        val textToReturn: String = "Test response",
    ) : LlmEngine {
        override val backendName: String = "FakeEngine (TPU)"
        override val backendKind: LlmBackend = LlmBackend.AICORE

        override suspend fun runInference(
            prompt: String,
            images: List<Bitmap>,
            profile: LlmInferenceProfile,
            onToken: ((String) -> Unit)?,
        ): String = textToReturn

        override suspend fun runToolCall(
            prompt: String,
            tools: List<LlmToolDefinition>,
            profile: LlmInferenceProfile,
        ): LlmToolCall? = toolToReturn

        override fun close() {}
    }

    @Test
    fun testToolCallDispatch() = runBlocking {
        val fakeCall = LlmToolCall(
            name = "remap_filaments",
            arguments = """{"mapping":{"1":"3","2":"4"}}""",
        )
        val engine = FakeEngine(toolToReturn = fakeCall)

        var executedArgs: Map<String, Any?>? = null
        val registry = McpToolRegistry()
        registry.registerTool(
            name = "remap_filaments",
            description = "Remap filaments",
            inputSchema = mapOf("type" to "object"),
            handler = { args ->
                executedArgs = args
                McpToolResult.text("Filaments remapped: 1->3, 2->4")
            },
        )

        // Verify tool execution
        val result = registry.callTool(fakeCall.name, mapOf("mapping" to mapOf("1" to "3", "2" to "4")))
        assertNotNull(result)
        requireNotNull(result)
        assertFalse(result.isError)
        assertEquals("Filaments remapped: 1->3, 2->4", (result.content.first() as McpContent.Text).text)
    }

    @Test
    fun testRemapFilamentsSingleSlotReplacement() = runBlocking {
        val fakeCall = LlmToolCall(
            name = "remap_filaments",
            arguments = """{"mapping":{"3":1},"scope":"model"}""",
        )
        val engine = FakeEngine(toolToReturn = fakeCall)

        val registry = McpToolRegistry()
        var receivedMapping: Map<*, *>? = null
        registry.registerTool(
            name = "remap_filaments",
            description = "Remap filaments",
            inputSchema = mapOf("type" to "object"),
            handler = { args ->
                receivedMapping = args["mapping"] as? Map<*, *>
                McpToolResult.text("Slot 3 -> Slot 1 remapped")
            },
        )

        val result = registry.callTool("remap_filaments", mapOf("mapping" to mapOf("3" to 1), "scope" to "model"))
        assertNotNull(result)
        requireNotNull(result)
        assertFalse(result.isError)
        assertEquals(mapOf("3" to 1), receivedMapping)
        assertEquals("Slot 3 -> Slot 1 remapped", (result.content.first() as McpContent.Text).text)
    }

    @Test
    fun testConversationalFallback() = runBlocking {
        val engine = FakeEngine(toolToReturn = null, textToReturn = "Here is some 3D printing advice.")
        val text = engine.runInference("How do I fix bed adhesion?")
        assertEquals("Here is some 3D printing advice.", text)
    }

    @Test
    fun testSmartPaintToolDispatch() = runBlocking {
        val fakeCall = LlmToolCall(
            name = "smart_paint",
            arguments = """{"prompt":"top and bottom","assignments":{"top":"blue","bottom":"white"}}""",
        )
        val registry = McpToolRegistry()
        var receivedArgs: Map<String, Any?>? = null
        registry.registerTool(
            name = "smart_paint",
            description = "Perform smart paint",
            inputSchema = mapOf("type" to "object"),
            handler = { args ->
                receivedArgs = args
                McpToolResult.text("Successfully smart painted: 2 regions")
            },
        )

        val result = registry.callTool("smart_paint", mapOf("prompt" to "top and bottom", "assignments" to mapOf("top" to "blue", "bottom" to "white")))
        assertNotNull(result)
        requireNotNull(result)
        assertFalse(result.isError)
        assertEquals("Successfully smart painted: 2 regions", (result.content.first() as McpContent.Text).text)
    }

    @Test
    fun testScaleModelToolDispatch() = runBlocking {
        val fakeCall = LlmToolCall(
            name = "scale_model",
            arguments = """{"percent":150}""",
        )
        val registry = McpToolRegistry()
        var receivedArgs: Map<String, Any?>? = null
        registry.registerTool(
            name = "scale_model",
            description = "Resize model",
            inputSchema = mapOf("type" to "object"),
            handler = { args ->
                receivedArgs = args
                McpToolResult.text("Resized model to 150 percent.")
            },
        )

        val result = registry.callTool("scale_model", mapOf("percent" to 150))
        assertNotNull(result)
        requireNotNull(result)
        assertFalse(result.isError)
        assertEquals("Resized model to 150 percent.", (result.content.first() as McpContent.Text).text)
    }

    @Test
    fun testTransformModelToolDispatch() = runBlocking {
        val fakeCall = LlmToolCall(
            name = "transform_model",
            arguments = """{"operation":"center"}""",
        )
        val registry = McpToolRegistry()
        var receivedArgs: Map<String, Any?>? = null
        registry.registerTool(
            name = "transform_model",
            description = "Transform model",
            inputSchema = mapOf("type" to "object"),
            handler = { args ->
                receivedArgs = args
                McpToolResult.text("Centered model on the build plate.")
            },
        )

        val result = registry.callTool("transform_model", mapOf("operation" to "center"))
        assertNotNull(result)
        requireNotNull(result)
        assertFalse(result.isError)
        assertEquals("Centered model on the build plate.", (result.content.first() as McpContent.Text).text)
    }

    @Test
    fun testDuplicateModelToolDispatch() = runBlocking {
        val registry = McpToolRegistry()
        registry.registerTool(
            name = "duplicate_model",
            description = "Duplicate model",
            inputSchema = mapOf("type" to "object"),
            handler = { args ->
                val count = (args["count"] as? Number)?.toInt() ?: 1
                McpToolResult.text("Created $count duplicates of the model.")
            },
        )

        val result = registry.callTool("duplicate_model", mapOf("count" to 3))
        assertNotNull(result)
        requireNotNull(result)
        assertFalse(result.isError)
        assertEquals("Created 3 duplicates of the model.", (result.content.first() as McpContent.Text).text)
    }

    @Test
    fun testArrangeBedToolDispatch() = runBlocking {
        val registry = McpToolRegistry()
        registry.registerTool(
            name = "arrange_bed",
            description = "Arrange bed",
            inputSchema = mapOf("type" to "object"),
            handler = { _ ->
                McpToolResult.text("Arranged all models on the build plate.")
            },
        )

        val result = registry.callTool("arrange_bed", emptyMap())
        assertNotNull(result)
        requireNotNull(result)
        assertFalse(result.isError)
        assertEquals("Arranged all models on the build plate.", (result.content.first() as McpContent.Text).text)
    }

    @Test
    fun testDeleteModelToolDispatch() = runBlocking {
        val registry = McpToolRegistry()
        registry.registerTool(
            name = "delete_model",
            description = "Delete model",
            inputSchema = mapOf("type" to "object"),
            handler = { _ ->
                McpToolResult.text("Deleted model from the build plate.")
            },
        )

        val result = registry.callTool("delete_model", emptyMap())
        assertNotNull(result)
        requireNotNull(result)
        assertFalse(result.isError)
        assertEquals("Deleted model from the build plate.", (result.content.first() as McpContent.Text).text)
    }

    @Test
    fun testSpeechQueryNormalization() {
        assertEquals("how long until the printer finishes", OrcaAiAssistant.normalizeSpeechQuery("how kong until the printer finishes"))
        assertEquals("how long until the print finishes", OrcaAiAssistant.normalizeSpeechQuery("how gong until the print finishes"))
        assertEquals("how long is the print", OrcaAiAssistant.normalizeSpeechQuery("how long is the print"))
    }

    @Test
    fun testIsPrinterStatusQuery() {
        assertTrue(OrcaAiAssistant.isPrinterStatusQuery("how long until the printer finishes"))
        assertTrue(OrcaAiAssistant.isPrinterStatusQuery("how kong until the printer finishes"))
        assertTrue(OrcaAiAssistant.isPrinterStatusQuery("when will the printer finish"))
        assertTrue(OrcaAiAssistant.isPrinterStatusQuery("when will the print finish"))
        assertTrue(OrcaAiAssistant.isPrinterStatusQuery("how much time left on the print"))
        assertTrue(OrcaAiAssistant.isPrinterStatusQuery("is the printer still printing"))
        assertTrue(OrcaAiAssistant.isPrinterStatusQuery("what is the printer status"))
        assertFalse(OrcaAiAssistant.isPrinterStatusQuery("how long will this plate take to print"))
        assertFalse(OrcaAiAssistant.isPrinterStatusQuery("scale model to 150%"))
        assertFalse(OrcaAiAssistant.isPrinterStatusQuery("smart paint the top half white"))
    }

    @Test
    fun testFormatDurationForSpeech() {
        assertEquals("1 hour and 4 minutes", OrcaAiAssistant.formatDurationForSpeech("1h 04m"))
        assertEquals("2 hours", OrcaAiAssistant.formatDurationForSpeech("2h 00m"))
        assertEquals("2 hours and 15 minutes", OrcaAiAssistant.formatDurationForSpeech("2h 15m"))
        assertEquals("15 minutes and 30 seconds", OrcaAiAssistant.formatDurationForSpeech("15m 30s"))
        assertEquals("45 seconds", OrcaAiAssistant.formatDurationForSpeech("45s"))
        assertEquals("1 hour", OrcaAiAssistant.formatDurationForSpeech("1h"))
        assertEquals("5 minutes", OrcaAiAssistant.formatDurationForSpeech("5m"))
        assertEquals("", OrcaAiAssistant.formatDurationForSpeech("—"))
        assertEquals("", OrcaAiAssistant.formatDurationForSpeech("-"))
        assertEquals("", OrcaAiAssistant.formatDurationForSpeech(""))
    }

    @Test
    fun testFormatPrinterStatusForTtsPrinting() {
        val json = """
            {
              "connected": true,
              "headline": "Printing 3DBenchy",
              "detail": "45% · about 1h 04m left",
              "progress_percent": 45.0,
              "facts": {
                "Left (approx.)": "1h 04m",
                "Layer": "12 / 150"
              },
              "tone": "Active"
            }
        """.trimIndent()
        val speech = OrcaAiAssistant.formatPrinterStatusForTts(json)
        assertEquals("Printing 3DBenchy is 45 percent complete, with about 1 hour and 4 minutes remaining. On layer 12 of 150.", speech)
    }

    @Test
    fun testFormatPrinterStatusForTtsPrintingWithoutJobName() {
        val json = """
            {
              "connected": true,
              "headline": "Printing",
              "detail": "60% · about 25m left",
              "progress_percent": 60.0,
              "facts": {
                "Left (approx.)": "25m"
              },
              "tone": "Active"
            }
        """.trimIndent()
        val speech = OrcaAiAssistant.formatPrinterStatusForTts(json)
        assertEquals("The print is 60 percent complete, with about 25 minutes remaining.", speech)
    }

    @Test
    fun testFormatPrinterStatusForTtsIdle() {
        val json = """
            {
              "connected": true,
              "headline": "Idle",
              "detail": "Nothing running",
              "tone": "Idle"
            }
        """.trimIndent()
        val speech = OrcaAiAssistant.formatPrinterStatusForTts(json)
        assertEquals("The printer is idle and no print is currently running.", speech)
    }

    @Test
    fun testFormatPrinterStatusForTtsDisconnected() {
        val json = """{"connected": false}"""
        val speech = OrcaAiAssistant.formatPrinterStatusForTts(json)
        assertEquals("The printer is not connected.", speech)
    }

    @Test
    fun testFormatPrinterStatusForTtsConnecting() {
        val json = """{"connected": false, "connecting": true}"""
        val speech = OrcaAiAssistant.formatPrinterStatusForTts(json)
        assertEquals("The printer is currently connecting.", speech)
    }

    @Test
    fun testFormatPrinterStatusForTtsPaused() {
        val json = """
            {
              "connected": true,
              "headline": "Paused",
              "detail": "70% · about 20m left",
              "progress_percent": 70.0,
              "facts": {
                "Left (approx.)": "20m"
              },
              "tone": "Attention"
            }
        """.trimIndent()
        val speech = OrcaAiAssistant.formatPrinterStatusForTts(json)
        assertEquals("The print is currently paused at 70 percent with about 20 minutes remaining.", speech)
    }

    @Test
    fun testIsPrintabilityQueryDetectsCleanPrintPrompts() {
        assertTrue(OrcaAiAssistant.isPrintabilityQuery("Will this print cleanly?"))
        assertTrue(OrcaAiAssistant.isPrintabilityQuery("Please run a printability audit"))
        assertTrue(OrcaAiAssistant.isPrintabilityQuery("Does this model need supports?"))
        assertTrue(OrcaAiAssistant.isPrintabilityQuery("Check overhangs on the active plate"))
        assertFalse(OrcaAiAssistant.isPrintabilityQuery("Resize the model to 150%"))
    }

    @Test
    fun testFormatPrintabilityForTtsReadyAndRemediation() {
        val units: (String) -> List<Int> = { text -> text.map { it.code } }
        val readySummary = dev.orcaxr.core.ProjectIntents.PrintabilitySummary(
            plateId = units("plate-1"),
            plateName = units("Plate 1"),
            objectCount = 1L,
            facetCount = 12L,
            overhangOverBedAreaMm2 = 0.0,
            overhangOverModelAreaMm2 = 0.0,
            overhangPercent = 0.0,
            severeOverhangPercent = 0.0,
            maxBridgeSpanMm = 0.0,
            minFeatureThicknessMm = 5.0,
            bedContactAreaMm2 = 400.0,
            slendernessRatio = 1.0,
            tallestObjectMm = 20.0,
            floatingPartCount = 0L,
            thinFeatureCount = 0L,
            supportEnabled = false,
            brimEnabled = false,
            supportThresholdDeg = 30.0,
            layerHeightMm = 0.2,
            initialLayerHeightMm = 0.2,
            readyToSlice = true,
            headline = units("Ready to slice"),
            remediations = emptyList(),
        )
        assertEquals(
            "Ready to slice cleanly with 400 square millimeters of bed contact and 0.0 percent overhangs.",
            OrcaAiAssistant.formatPrintabilityForTts(readySummary),
        )

        val needsFix = readySummary.copy(
            bedContactAreaMm2 = 120.0,
            overhangPercent = 18.5,
            readyToSlice = false,
            remediations = listOf(
                dev.orcaxr.core.ProjectIntents.PrintabilityRemediation(
                    kind = dev.orcaxr.core.ProjectIntents.PrintabilityRemediationKind.EnableSupports,
                    settingKey = units("enable_support"),
                    recommendedValue = units("1"),
                    title = units("Enable Tree Supports"),
                    reason = units("Overhangs exceed threshold"),
                    targetObjectId = dev.orcaxr.core.ProjectIntents.OptionalId.Absent(dev.orcaxr.core.ProjectIntents.Empty),
                    extruderSlot = dev.orcaxr.core.ProjectIntents.OptionalCounter.Absent(dev.orcaxr.core.ProjectIntents.Empty),
                    requiresWipeTower = false,
                    overrides = listOf(
                        dev.orcaxr.core.ProjectIntents.PrintabilitySettingOverride(
                            units("enable_support"),
                            units("1"),
                        ),
                    ),
                ),
            ),
        )
        assertTrue(OrcaAiAssistant.formatPrintabilityForTts(needsFix).contains("Enable Tree Supports"))
    }

    @Test
    fun testSelectToolsForPromptFiltersInternalToolsAndRanksColorRemapFirst() {
        val tools = listOf(
            LlmToolDefinition("ask_local_ai", "Recursive tool", mapOf("type" to "object")),
            LlmToolDefinition("get_ui_tree", "UI accessibility tree", mapOf("type" to "object")),
            LlmToolDefinition("click_ui_element", "Click UI button", mapOf("type" to "object")),
            LlmToolDefinition("ping", "Ping MCP server", mapOf("type" to "object")),
            LlmToolDefinition("get_app_logs", "Fetch logs", mapOf("type" to "object")),
            LlmToolDefinition("scale_model", "Resize model", mapOf("type" to "object")),
            LlmToolDefinition("transform_model", "Move or rotate model", mapOf("type" to "object")),
            LlmToolDefinition("duplicate_model", "Duplicate model", mapOf("type" to "object")),
            LlmToolDefinition("delete_model", "Delete model", mapOf("type" to "object")),
            LlmToolDefinition("arrange_bed", "Arrange bed", mapOf("type" to "object")),
            LlmToolDefinition("slice_active_plate", "Slice plate", mapOf("type" to "object")),
            LlmToolDefinition("get_printer_status", "Printer status", mapOf("type" to "object")),
            LlmToolDefinition("get_slice_summary", "Slice summary", mapOf("type" to "object")),
            LlmToolDefinition("update_print_settings", "Print settings", mapOf("type" to "object")),
            LlmToolDefinition("smart_paint", "Smart paint regions", mapOf("type" to "object")),
            LlmToolDefinition("semantic_paint_model", "Paint character", mapOf("type" to "object")),
            LlmToolDefinition("assign_filament", "Assign filament slot", mapOf("type" to "object")),
            LlmToolDefinition("remap_filaments", "Remap or swap filament slots", mapOf("type" to "object")),
        )

        val selected = OrcaAiAssistant.selectToolsForPrompt("replace the blue for pink in my model", tools, maxTools = 8)
        val names = selected.map { it.name }
        assertEquals(8, selected.size)
        assertEquals("remap_filaments", names.first())
        assertFalse("ask_local_ai" in names)
        assertFalse("get_ui_tree" in names)
        assertFalse("click_ui_element" in names)
        assertFalse("ping" in names)
        assertFalse("get_app_logs" in names)
    }

    @Test
    fun testParseFilamentRemapCallReplaceAndSwap() {
        val filaments = listOf(
            OrcaAiAssistant.FilamentSlotSummary(1, "#F4C032", "Yellow", "Snapmaker PLA SnapSpeed"),
            OrcaAiAssistant.FilamentSlotSummary(2, "#F24574", "Pink", "Snapmaker PLA SnapSpeed"),
            OrcaAiAssistant.FilamentSlotSummary(3, "#FFFFFF", "White", "Generic PLA"),
            OrcaAiAssistant.FilamentSlotSummary(4, "#1E88E5", "Blue", "Generic PLA"),
        )

        val replace1 = OrcaAiAssistant.parseFilamentRemapCall("replace the blue for pink", filaments)
        assertNotNull(replace1)
        assertEquals("remap_filaments", replace1!!.name)
        val map1 = dev.orcaxr.nativeapp.mcp.McpJson.parseObject(replace1.arguments)?.get("mapping") as? Map<*, *>
        assertEquals(mapOf("4" to 2L), map1)

        val replace2 = OrcaAiAssistant.parseFilamentRemapCall("replace the blue for pink in my model", filaments)
        assertNotNull(replace2)
        val map2 = dev.orcaxr.nativeapp.mcp.McpJson.parseObject(replace2!!.arguments)?.get("mapping") as? Map<*, *>
        assertEquals(mapOf("4" to 2L), map2)

        val replace3 = OrcaAiAssistant.parseFilamentRemapCall("change slot 4 to slot 2", filaments)
        assertNotNull(replace3)
        val map3 = dev.orcaxr.nativeapp.mcp.McpJson.parseObject(replace3!!.arguments)?.get("mapping") as? Map<*, *>
        assertEquals(mapOf("4" to 2L), map3)

        val swap = OrcaAiAssistant.parseFilamentRemapCall("swap yellow and blue", filaments)
        assertNotNull(swap)
        val swapMap = dev.orcaxr.nativeapp.mcp.McpJson.parseObject(swap!!.arguments)?.get("mapping") as? Map<*, *>
        assertEquals(mapOf("1" to 4L, "4" to 1L), swapMap)

        // When multiple slots share the source color (like Sakuryn Dragon's two Blue slots), remap all of them
        val duplicateBlueFilaments = listOf(
            OrcaAiAssistant.FilamentSlotSummary(1, "#FFFFFF", "White", "Generic PLA"),
            OrcaAiAssistant.FilamentSlotSummary(2, "#1E88E5", "Blue", "Generic PLA"),
            OrcaAiAssistant.FilamentSlotSummary(3, "#D81B60", "Pink", "Snapmaker PLA Matte @U1"),
            OrcaAiAssistant.FilamentSlotSummary(4, "#1E88E5", "Blue", "Generic PLA"),
        )
        val multiBlue = OrcaAiAssistant.parseFilamentRemapCall("replace the blue for pink", duplicateBlueFilaments)
        assertNotNull(multiBlue)
        val multiBlueMap = dev.orcaxr.nativeapp.mcp.McpJson.parseObject(multiBlue!!.arguments)?.get("mapping") as? Map<*, *>
        assertEquals(mapOf("2" to 3L, "4" to 3L), multiBlueMap)

        // Region and character painting must NOT trigger remap_filaments
        assertEquals(null, OrcaAiAssistant.parseFilamentRemapCall("smart paint the top half pink", filaments))
        assertEquals(null, OrcaAiAssistant.parseFilamentRemapCall("paint this model like Pikachu", filaments))
        assertEquals(null, OrcaAiAssistant.parseFilamentRemapCall("paint overhangs blue", filaments))
    }

    @Test
    fun testCompactToolFormattingAndToolCallParsing() {
        val tool = LlmToolDefinition(
            name = "remap_filaments",
            description = "Remap or swap filament slots on the model.\nMore verbose details on line 2.",
            inputSchema = mapOf(
                "type" to "object",
                "properties" to mapOf(
                    "mapping" to mapOf("type" to "object", "description" to "Slot mapping"),
                    "scope" to mapOf("type" to "string", "enum" to listOf("model")),
                ),
                "required" to listOf("mapping"),
            ),
        )
        val compact = AICoreEngine.formatCompactTool(tool)
        assertTrue(compact.contains("remap_filaments(mapping*: object, scope: \"model\")"))
        assertFalse(compact.contains("More verbose details"))

        val parsed = AICoreEngine.parseToolCallJson("""```json
            {"tool": "remap_filaments", "arguments": {"mapping": {"4": 2}}}
        ```""")
        assertNotNull(parsed)
        assertEquals("remap_filaments", parsed!!.name)
        assertTrue(parsed.arguments.contains("\"4\""))

        val chatOnly = AICoreEngine.parseToolCallJson("""{"response": "Clean the bed with isopropyl alcohol."}""")
        assertEquals(null, chatOnly)
    }

    @Test
    fun testLiteRtCandidateTokenBudgetsScaleWithDeviceRam() {
        assertEquals(listOf(16384, 8192, 4096), LiteRtEngine.candidateTokenBudgets(16L * 1024 * 1024 * 1024))
        assertEquals(listOf(8192, 4096), LiteRtEngine.candidateTokenBudgets(8L * 1024 * 1024 * 1024))
        assertEquals(listOf(4096), LiteRtEngine.candidateTokenBudgets(4L * 1024 * 1024 * 1024))
    }

    @Test
    fun testCompactFilamentContextSanitizesAliasesAndStaysUnder400Tokens() {
        val options = (0 until 64).map { idx ->
            dev.orcaxr.core.FilamentOption(
                id = if (idx < 48) "phys:$idx" else "mix:$idx",
                mixed = idx >= 48,
                name = "Filament\n\"Inject\" #$idx — very long display name exceeding 24 chars",
                color = "#${((idx * 37) % 256).toString(16).padStart(2, '0')}88CC",
                enabled = true,
                material = "PLA",
                presetId = null,
                toolId = if (idx < 48) idx else null,
                distributionMode = if (idx >= 48) "ratio" else null,
                recipe = emptyList(),
                warnings = emptyList(),
            )
        }
        val compact = OrcaAiAssistant.buildCompactFilamentContext(options)
        assertTrue(compact.isNotEmpty())
        assertTrue("Compact context must be <= 1200 chars (~<=400 tokens), got ${compact.length}", compact.length <= 1200)
        // Approximate whitespace/punctuation token count must stay well under 400 tokens.
        val approxTokens = compact.split(Regex("\\s+")).filter { it.isNotEmpty() }.size
        assertTrue("Expected <= 400 tokens, got $approxTokens", approxTokens <= 400)
        assertFalse("Control chars / quotes must be stripped", compact.contains("\""))
        assertTrue(compact.contains("T1:"))
    }

    @Test
    fun testVoiceAssistantControllerEmitsColorRemapHandoffWithUtteranceScope() = kotlinx.coroutines.runBlocking {
        var handedOff: VoiceColorRemapHandoff? = null
        val controller = VoiceAssistantController(
            voice = object : VoiceSessionGateway {
                override fun startListening(onResult: (String) -> Unit) = onResult("swap blue to purple")
                override fun stopListening() {}
                override fun cancel() {}
                override fun clearError() {}
                override fun speak(text: String) {}
            },
            assistant = object : VoiceAssistantQueryGateway {
                override suspend fun query(prompt: String, history: List<AssistantMessage>): AssistantResponse =
                    AssistantResponse(
                        text = "Opening Change Model Colors so you can review and confirm the color mapping.",
                        handoff = VoiceHandoff.ColorRemap(
                            VoiceColorRemapHandoff(
                                handoffNote = "AMBIGUOUS_FILAMENT: blue matches T1, T3",
                            ),
                        ),
                    )
            },
            scope = this,
            logSanitizedError = { _, _ -> },
            captureUtteranceContext = { VoiceUtteranceContext(guard = null, selectedObjectIds = listOf("obj:1")) },
            onColorRemapHandoff = { handedOff = it },
        )
        controller.startListening()
        kotlinx.coroutines.delay(50)
        val h = requireNotNull(handedOff)
        assertEquals(listOf("obj:1"), h.explicitObjectIds)
        assertTrue(h.handoffNote.contains("AMBIGUOUS_FILAMENT"))
    }

    @Test
    fun testSelectToolsGatesParametricToolsToAvoidWallSettingCollision() {
        val available = listOf(
            LlmToolDefinition("update_print_settings", "Update slicer print settings", emptyMap()),
            LlmToolDefinition("model_update_params", "Adjust named numeric parameters on a parametric model", emptyMap()),
            LlmToolDefinition("model_inspect", "Inspect parametric model dimensions", emptyMap()),
            LlmToolDefinition("slice_active_plate", "Slice active plate", emptyMap()),
        )

        // Without parametric context: "wall" must NOT expose model_update_params
        val withoutParametric = OrcaAiAssistant.selectToolsForPrompt(
            prompt = "increase wall loops to 4",
            availableTools = available,
            hasParametricContext = false,
        )
        assertFalse(withoutParametric.any { it.name == "model_update_params" })
        assertFalse(withoutParametric.any { it.name == "model_inspect" })
        assertEquals("update_print_settings", withoutParametric.first().name)

        // With parametric context: "make wall thickness 3mm thicker" ranks model_update_params first
        val withParametric = OrcaAiAssistant.selectToolsForPrompt(
            prompt = "make wall thickness 3mm thicker",
            availableTools = available,
            hasParametricContext = true,
        )
        assertTrue(withParametric.any { it.name == "model_update_params" })
        assertEquals("model_update_params", withParametric.first().name)
    }

    @Test
    fun testTruncateToolResultForLlmCapsAt1600Chars() {
        val huge = "A".repeat(4000)
        val truncated = OrcaAiAssistant.truncateToolResultForLlm(huge)
        assertEquals(1600, truncated.length)
        assertTrue(truncated.endsWith("..."))
        assertEquals("short", OrcaAiAssistant.truncateToolResultForLlm("short"))
    }

    @Test
    fun testEasyReleaseVoicePromptSelectsUpdatePrintSettingsAndEmitsSupportHandoff() = kotlinx.coroutines.runBlocking {
        val available = listOf(
            LlmToolDefinition("update_print_settings", "Update slicer print settings", emptyMap()),
            LlmToolDefinition("model_update_params", "Adjust named numeric parameters on a parametric model", emptyMap()),
            LlmToolDefinition("model_inspect", "Inspect parametric model dimensions", emptyMap()),
            LlmToolDefinition("slice_active_plate", "Slice active plate", emptyMap()),
        )

        val withoutParametric = OrcaAiAssistant.selectToolsForPrompt(
            prompt = "make supports easier to remove",
            availableTools = available,
            hasParametricContext = false,
        )
        assertEquals("update_print_settings", withoutParametric.first().name)

        val withParametric = OrcaAiAssistant.selectToolsForPrompt(
            prompt = "make supports easier to remove",
            availableTools = available,
            hasParametricContext = true,
        )
        assertEquals("update_print_settings", withParametric.first().name)

        var supportHandoff: VoiceHandoff.SupportInterface? = null
        val controller = VoiceAssistantController(
            voice = object : VoiceSessionGateway {
                override fun startListening(onResult: (String) -> Unit) = onResult("make supports easier to remove")
                override fun stopListening() {}
                override fun cancel() {}
                override fun clearError() {}
                override fun speak(text: String) {}
            },
            assistant = object : VoiceAssistantQueryGateway {
                override suspend fun query(prompt: String, history: List<AssistantMessage>): AssistantResponse =
                    AssistantResponse(
                        text = "Please confirm adding Head 3.",
                        handoff = VoiceHandoff.SupportInterface(
                            confirmSlot = 3,
                            safePresetName = "Snapmaker PETG",
                            handoffNote = "confirmation_required",
                        ),
                    )
            },
            scope = this,
            logSanitizedError = { _, _ -> },
            onSupportInterfaceHandoff = { supportHandoff = it },
        )
        controller.startListening()
        kotlinx.coroutines.delay(50)
        val emitted = requireNotNull(supportHandoff)
        assertEquals(3, emitted.confirmSlot)
        assertEquals("Snapmaker PETG", emitted.safePresetName)
    }
}
