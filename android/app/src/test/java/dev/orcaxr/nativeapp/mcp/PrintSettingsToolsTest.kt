package dev.orcaxr.nativeapp.mcp

import dev.orcaxr.core.ProjectSettingsOverrideSnapshot
import dev.orcaxr.nativeapp.device.DeviceModel
import dev.orcaxr.nativeapp.mcp.tools.PrintSettingsTools
import dev.orcaxr.nativeapp.prepare.MiniJson
import dev.orcaxr.nativeapp.prepare.PrepareModel
import dev.orcaxr.nativeapp.project.ProjectModel
import java.util.concurrent.CompletableFuture
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PrintSettingsToolsTest {

    private fun mockContext(projectModel: ProjectModel? = null): McpContext = object : McpContext {
        override val project: ProjectModel? = projectModel
        override val prepare: PrepareModel? = null
        override val device: DeviceModel? = null
        override fun runAction(actionId: String): Boolean = false
        override fun captureScreenshot(width: Int, height: Int, format: String): CompletableFuture<String> =
            CompletableFuture.completedFuture("")
        override fun runOnMain(block: () -> Unit) = block()
    }

    @Test
    fun registersToolsCorrectly() {
        val registry = McpToolRegistry()
        val context = mockContext()

        PrintSettingsTools.register(registry, context)

        val getTool = registry.getTool("get_print_settings")
        assertNotNull(getTool)
        assertEquals("get_print_settings", getTool?.name)

        val updateTool = registry.getTool("update_print_settings")
        assertNotNull(updateTool)
        assertEquals("update_print_settings", updateTool?.name)
        @Suppress("UNCHECKED_CAST")
        val props = updateTool?.inputSchema?.get("properties") as? Map<String, Any>
        assertNotNull(props?.get("wave_overrides"))
        assertNotNull(props?.get("reset_wave_overhangs"))

        val auditTool = registry.getTool("audit_printability")
        assertNotNull(auditTool)
        assertEquals("audit_printability", auditTool?.name)
    }

    @Test
    fun errorWhenProjectUnavailable() = runBlocking {
        val registry = McpToolRegistry()
        val context = mockContext()

        PrintSettingsTools.register(registry, context)

        val getTool = registry.getTool("get_print_settings")!!
        val getResult = getTool.handler(emptyMap())
        assertTrue(getResult.isError)
        assertTrue(getResult.content.first().let { (it as McpContent.Text).text.contains("Project workspace is not available") })

        val updateTool = registry.getTool("update_print_settings")!!
        val updateResult = updateTool.handler(mapOf("brim_type" to "no_brim"))
        assertTrue(updateResult.isError)
        assertTrue(updateResult.content.first().let { (it as McpContent.Text).text.contains("Project workspace is not available") })

        val auditTool = registry.getTool("audit_printability")!!
        val auditResult = auditTool.handler(emptyMap())
        assertTrue(auditResult.isError)
        assertTrue(auditResult.content.first().let { (it as McpContent.Text).text.contains("Project workspace is not available") })
    }

    @Test
    fun getPrintSettingsPreservesBooleanWaveKeyAndAddsDetailBlock() {
        val snapshot = ProjectSettingsOverrideSnapshot(
            inheritedConfigJson = """{"nozzle_diameter":["0.6"],"filament_type":["PLA"]}""",
            overridesJson = """{"wave_overhangs":"1","wave_overhang_travel_speed":"55","wave_overhang_min_angle":"45"}""",
            effectiveConfigJson = """{"nozzle_diameter":["0.6"],"filament_type":["PLA"],"wave_overhangs":"1","wave_overhang_travel_speed":"55","wave_overhang_min_angle":"45"}""",
            sourceRevision = 2L,
            sourceHash = "h2",
        )
        val payload = PrintSettingsTools.buildGetPrintSettingsPayload(snapshot, activeToolheads = listOf(0))
        assertEquals(true, payload["wave_overhangs"])
        @Suppress("UNCHECKED_CAST")
        val detail = payload["wave_overhangs_detail"] as Map<String, Any?>
        assertEquals(true, detail["enabled"])
        assertEquals(1, detail["advanced_override_count"])
        assertEquals(listOf("wave_overhang_min_angle"), detail["inert_overrides"])
        @Suppress("UNCHECKED_CAST")
        val essential = detail["essential"] as Map<String, Any?>
        assertEquals(6, essential.size)
        @Suppress("UNCHECKED_CAST")
        val notices = detail["notices"] as List<String>
        assertTrue(notices.contains("nozzle-flow-mismatch"))
    }

    @Test
    fun updatePrintSettingsWaveBatchIsAtomicFailClosedAndHandlesReset() {
        // Conflict between top-level alias and wave_overrides rejects atomically
        val conflict = PrintSettingsTools.planPrintSettingsUpdate(
            """{"layer_height":"0.2"}""",
            mapOf(
                "wave_overhang_print_speed" to 2.0,
                "wave_overrides" to mapOf("wave_overhang_print_speed" to 1.8),
            ),
        )
        assertFalse(conflict.ok)
        assertNull(conflict.nextOverridesJson)
        assertTrue(conflict.errorMessage!!.contains("conflict"))

        // Out-of-bounds value fails atomically without mutating valid keys
        val outOfBounds = PrintSettingsTools.planPrintSettingsUpdate(
            """{"layer_height":"0.2"}""",
            mapOf(
                "wave_overhangs" to true,
                "wave_overrides" to mapOf("wave_overhang_fan_speed" to 150),
            ),
        )
        assertFalse(outOfBounds.ok)
        assertTrue(outOfBounds.errorMessage!!.contains("max"))

        // Valid wave_overrides + inert key emits inertWarnings + null clears key
        val valid = PrintSettingsTools.planPrintSettingsUpdate(
            """{"wave_overhang_travel_speed":"50"}""",
            mapOf(
                "wave_overhangs" to true,
                "wave_overrides" to mapOf(
                    "wave_overhang_travel_speed" to null,
                    "wave_overhang_nozzle_temp" to 195,
                    "wave_overhang_min_angle" to 45,
                ),
            ),
        )
        assertTrue(valid.ok)
        assertEquals(listOf("wave_overhang_min_angle"), valid.inertWarnings)
        val map = MiniJson.parseMap(valid.nextOverridesJson!!)
        assertEquals("1", map["wave_overhangs"])
        assertEquals("195", map["wave_overhang_nozzle_temp"])
        assertEquals("45", map["wave_overhang_min_angle"])
        assertFalse(map.containsKey("wave_overhang_travel_speed"))

        // reset_overrides clears wave keys by default
        val resetAll = PrintSettingsTools.planPrintSettingsUpdate(
            """{"brim_type":"no_brim","wave_overhangs":"1","wave_overhang_print_speed":"1.5"}""",
            mapOf("reset_overrides" to true),
        )
        assertTrue(resetAll.ok)
        assertTrue(MiniJson.parseMap(resetAll.nextOverridesJson!!).isEmpty())

        // reset_overrides with reset_wave_overhangs=false keeps wave keys
        val resetKeepWave = PrintSettingsTools.planPrintSettingsUpdate(
            """{"brim_type":"no_brim","wave_overhangs":"1"}""",
            mapOf("reset_overrides" to true, "reset_wave_overhangs" to false),
        )
        assertTrue(resetKeepWave.ok)
        assertEquals(mapOf("wave_overhangs" to "1"), MiniJson.parseMap(resetKeepWave.nextOverridesJson!!))
    }

    @Test
    fun serializeSupportInterfaceReportEmitsStructuredMcpFields() {
        fun u(s: String) = List(s.length) { s[it].code }
        val report = dev.orcaxr.core.ProjectIntents.SupportInterfacePlanReport(
            status = dev.orcaxr.core.ProjectIntents.SupportInterfaceStatus.Off,
            customized = false,
            scope = dev.orcaxr.core.ProjectIntents.OptionalSupportInterfaceScope.Absent(dev.orcaxr.core.ProjectIntents.Empty),
            hardwareClass = dev.orcaxr.core.ProjectIntents.MachineSupportCapability.MultiHeadToolchanger,
            groups = listOf(
                dev.orcaxr.core.ProjectIntents.SupportInterfacePolymerGroup(
                    polymerFamily = u("PLA"),
                    activeSlot = dev.orcaxr.core.ProjectIntents.OptionalCounter.Absent(dev.orcaxr.core.ProjectIntents.Empty),
                    objectIds = listOf(u("obj:1")),
                    candidates = listOf(
                        dev.orcaxr.core.ProjectIntents.SupportInterfaceCandidate(
                            slot = 3L,
                            filamentId = dev.orcaxr.core.ProjectIntents.OptionalId.Absent(dev.orcaxr.core.ProjectIntents.Empty),
                            source = dev.orcaxr.core.ProjectIntents.SupportCandidateSource.PrinterUnsynced,
                            adoptable = true,
                            matchedPresetId = dev.orcaxr.core.ProjectIntents.OptionalText.Value(u("Snapmaker PETG @U1")),
                            materialFamily = u("PETG"),
                            displayName = u("Snapmaker PETG"),
                            removalMethod = dev.orcaxr.core.ProjectIntents.SupportRemovalMethod.PeelOff,
                            priority = 2L,
                            blockedReasonCode = dev.orcaxr.core.ProjectIntents.OptionalText.Absent(dev.orcaxr.core.ProjectIntents.Empty),
                        ),
                    ),
                ),
            ),
            skippedObjects = emptyList(),
            eligibleUncoveredCount = 1L,
            warnings = emptyList(),
            conflicts = emptyList(),
            impactCodes = emptyList(),
            wipeTowerClearanceMm = dev.orcaxr.core.ProjectIntents.OptionalFinite.Absent(dev.orcaxr.core.ProjectIntents.Empty),
        )
        val serialized = PrintSettingsTools.serializeSupportInterfaceReport(report)!!
        assertEquals("off", serialized["status"])
        assertEquals("multiHeadToolchanger", serialized["hardware_class"])
        assertEquals(1L, serialized["eligible_uncovered_count"])
        @Suppress("UNCHECKED_CAST")
        val groups = serialized["groups"] as List<Map<String, Any?>>
        assertEquals("PLA", groups.single()["polymer_family"])
    }
}
