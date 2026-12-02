package dev.orcaxr.nativeapp.send

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ActivePrintMonitorRepoTest {
    @Test
    fun parsesCompleteMoonrakerStatusPayload() {
        val json = """
            {
              "result": {
                "status": {
                  "print_stats": {
                    "state": "printing",
                    "filename": "benchy_4head.gcode",
                    "print_duration": 600.0,
                    "message": "",
                    "info": {
                      "current_layer": 42,
                      "total_layer": 120
                    }
                  },
                  "virtual_sdcard": {
                    "progress": 0.40
                  },
                  "display_status": {
                    "progress": 0.40,
                    "message": "Printing layer 42"
                  },
                  "extruder": {
                    "temperature": 209.6,
                    "target": 210.0
                  },
                  "heater_bed": {
                    "temperature": 59.8,
                    "target": 60.0
                  }
                }
              }
            }
        """.trimIndent()

        val telemetry = ActivePrintMonitorRepo.parseStatusJson(json, fetchedAtMs = 1234L)!!
        assertEquals("printing", telemetry.state)
        assertEquals("benchy_4head.gcode", telemetry.filename)
        assertEquals(40, telemetry.progressPercent)
        assertEquals(42, telemetry.currentLayer)
        assertEquals(120, telemetry.totalLayers)
        assertEquals("42/120", telemetry.formatLayer())
        assertEquals("N 210°/210°C · B 60°/60°C", telemetry.formatTemps())
        assertEquals(900L, telemetry.estimatedRemainingS)
        assertEquals("15m left", telemetry.formatEta())
        assertFalse(telemetry.isHeating)
        assertFalse(telemetry.isTerminal)
        assertTrue(telemetry.isActive)
    }

    @Test
    fun detectsHeatingAndHandlesAbsentFieldsGracefully() {
        val json = """
            {
              "result": {
                "status": {
                  "print_stats": {
                    "state": "printing",
                    "filename": "part.gcode"
                  },
                  "extruder": {
                    "temperature": 145.0,
                    "target": 215.0
                  }
                }
              }
            }
        """.trimIndent()

        val telemetry = ActivePrintMonitorRepo.parseStatusJson(json)!!
        assertTrue(telemetry.isHeating)
        assertEquals(0, telemetry.progressPercent)
        assertNull(telemetry.currentLayer)
        assertNull(telemetry.totalLayers)
        assertNull(telemetry.formatLayer())
        assertNull(telemetry.estimatedRemainingS)
        assertEquals("N 145°/215°C", telemetry.formatTemps())
    }

    @Test
    fun recognizesTerminalStatesAndAdaptiveCadence() {
        val done = ActivePrintMonitorRepo.parseStatusJson(
            """{"result":{"status":{"print_stats":{"state":"complete","filename":"done.gcode"}}}}""",
        )!!
        assertTrue(done.isTerminal)
        assertFalse(done.isActive)
        assertEquals(100, done.progressPercent)

        assertEquals(
            ActivePrintMonitorRepo.FOREGROUND_POLL_MS,
            ActivePrintMonitorRepo.resolvePollIntervalMs(isInteractive = true, uiForeground = true),
        )
        assertEquals(
            ActivePrintMonitorRepo.BACKGROUND_POLL_MS,
            ActivePrintMonitorRepo.resolvePollIntervalMs(isInteractive = false, uiForeground = true),
        )
        assertEquals(
            ActivePrintMonitorRepo.BACKGROUND_POLL_MS,
            ActivePrintMonitorRepo.resolvePollIntervalMs(isInteractive = true, uiForeground = false),
        )
    }

    @Test
    fun rejectsUnrelatedOrEmptyJsonWithoutThrowing() {
        assertNull(ActivePrintMonitorRepo.parseStatusJson("{}"))
        assertNull(ActivePrintMonitorRepo.parseStatusJson("not-json"))
    }
}
