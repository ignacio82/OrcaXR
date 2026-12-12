package dev.orcaxr.nativeapp.ui.studio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class StudioPrimitivesTest {
    @Test fun reconcileKeepsLocalDraftWhileFocused() {
        assertEquals("25", StudioNumericDraft.reconcile(draft = "25", canonical = "15", focused = true))
    }

    @Test fun reconcileAdoptsCanonicalUpdateWhenUnfocused() {
        assertEquals("20%", StudioNumericDraft.reconcile(draft = "15%", canonical = "20%", focused = false))
    }

    @Test fun commitOrRevertAcceptsValidDraft() {
        var committedValue: Int? = null
        val (text, ok) = StudioNumericDraft.commitOrRevert(" 25 ", "15") { raw ->
            val parsed = raw.removeSuffix("%").toIntOrNull()
            if (parsed != null && parsed in 0..100) {
                committedValue = parsed
                true
            } else {
                false
            }
        }
        assertTrue(ok)
        assertEquals("25", text)
        assertEquals(25, committedValue)
    }

    @Test fun commitOrRevertRevertsEmptyOrInvalidDraft() {
        val (emptyText, emptyOk) = StudioNumericDraft.commitOrRevert("   ", "15%") { true }
        assertFalse(emptyOk)
        assertEquals("15%", emptyText)

        val (badText, badOk) = StudioNumericDraft.commitOrRevert("abc", "15%") { raw ->
            raw.removeSuffix("%").toIntOrNull() != null
        }
        assertFalse(badOk)
        assertEquals("15%", badText)
    }
}
