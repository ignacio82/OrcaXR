package dev.orcaxr.nativeapp.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ShellLayoutTest {
    @Test
    fun materialWidthClassesSplitAt600And840Dp() {
        assertEquals(WidthClass.Compact, WidthClass.of(0))
        assertEquals(WidthClass.Compact, WidthClass.of(599))
        assertEquals(WidthClass.Medium, WidthClass.of(600))
        assertEquals(WidthClass.Medium, WidthClass.of(839))
        assertEquals(WidthClass.Expanded, WidthClass.of(840))
        assertEquals(WidthClass.Expanded, WidthClass.of(2560))
    }

    @Test
    fun aPhoneKeepsTheBottomBarAndOneAreaAtATime() {
        for (width in listOf(360, 412, 480, 599)) {
            for (area in ShellArea.entries) {
                val layout = ShellLayout.of(width, area)
                assertEquals(Navigation.Bar, layout.navigation)
                assertNull("$area at $width dp", layout.viewport)
            }
        }
    }

    @Test
    fun rigidMediumTabletsStaySinglePaneWithRail() {
        for (width in listOf(600, 720, 800, 839)) {
            for (area in ShellArea.entries) {
                val layout = ShellLayout.of(width, area, FoldingPosture.Flat)
                assertEquals(WidthClass.Medium, layout.width)
                assertEquals(Navigation.Rail, layout.navigation)
                assertNull("Flat medium tablet $width dp must stay single pane for $area", layout.viewport)
                assertEquals(SplitOrientation.None, layout.splitOrientation)
                assertEquals(0, layout.hingeSpacerDp)
                assertEquals(0, layout.topPaneHeightDp)
                assertFalse(layout.canCollapsePanel)
            }
        }
    }

    @Test
    fun flatUnfoldedPixelFoldOpensDualPaneWithBottomBarAndCollapsiblePanel() {
        val prepare = ShellLayout.of(790, ShellArea.Prepare, FoldingPosture.FlatUnfolded, panelCollapsed = false)
        assertEquals(Navigation.Bar, prepare.navigation)
        assertEquals(Viewport.Workspace, prepare.viewport)
        assertEquals(ShellLayout.FLAT_UNFOLDED_PANEL_DP, prepare.panelWidthDp)
        assertTrue(prepare.canCollapsePanel)

        val collapsed = ShellLayout.of(790, ShellArea.Prepare, FoldingPosture.FlatUnfolded, panelCollapsed = true)
        assertEquals(0, collapsed.panelWidthDp)
        assertEquals(Viewport.Workspace, collapsed.viewport)
        assertTrue(collapsed.canCollapsePanel)

        val device = ShellLayout.of(790, ShellArea.Device, FoldingPosture.FlatUnfolded)
        assertNull(device.viewport)
        assertFalse(device.canCollapsePanel)

        // Below 700 dp falls back to single-pane
        val narrow = ShellLayout.of(650, ShellArea.Prepare, FoldingPosture.FlatUnfolded)
        assertEquals(Navigation.Bar, narrow.navigation)
        assertNull(narrow.viewport)
        assertFalse(narrow.canCollapsePanel)
    }

    @Test
    fun expandedDesktopRetainsRailAndSidebarWidths() {
        assertEquals(312, ShellLayout.of(840, ShellArea.Prepare).panelWidthDp)
        assertEquals(312, ShellLayout.of(1180, ShellArea.Prepare).panelWidthDp)
        assertEquals(356, ShellLayout.of(1181, ShellArea.Prepare).panelWidthDp)
        assertEquals(356, ShellLayout.of(1280, ShellArea.Preview).panelWidthDp)
        assertEquals(Navigation.Rail, ShellLayout.of(1280, ShellArea.Prepare).navigation)
        assertEquals(Viewport.Workspace, ShellLayout.of(1280, ShellArea.Project).viewport)
        assertNull(ShellLayout.of(1280, ShellArea.Device).viewport)
    }

    @Test
    fun bookHorizontalSplitUsesBottomBarSymmetricOledPaddingAndRtlWidth() {
        // Zero-width OLED crease at x=395 inside 790 dp window -> 12 dp centered (389..401)
        val oledCrease = FoldingPosture.BookHorizontalSplit(hingeLeftDp = 395, hingeRightDp = 395)
        val ltr = ShellLayout.of(790, ShellArea.Prepare, oledCrease, isRtl = false)
        assertEquals(Navigation.Bar, ltr.navigation)
        assertEquals(Viewport.Workspace, ltr.viewport)
        assertEquals(SplitOrientation.Horizontal, ltr.splitOrientation)
        assertEquals(12, ltr.hingeSpacerDp)
        assertEquals(389..401, ltr.verticalHingeDp)
        assertEquals(389, ltr.panelWidthDp)

        // Asymmetric crease in RTL: start pane measures right half (workWidth - hingeEnd)
        val asym = FoldingPosture.BookHorizontalSplit(hingeLeftDp = 360, hingeRightDp = 372)
        val rtl = ShellLayout.of(800, ShellArea.Prepare, asym, leftInsetDp = 10, rightInsetDp = 20, isRtl = true)
        assertEquals(350..362, rtl.verticalHingeDp)
        assertEquals(770 - 362, rtl.panelWidthDp)

        // Device gets Camera viewport in Book split when Live Twin is off, and Toolpath when on
        assertEquals(Viewport.Camera, ShellLayout.of(790, ShellArea.Device, oledCrease).viewport)
        assertEquals(Viewport.Toolpath, ShellLayout.of(790, ShellArea.Device, oledCrease, liveTwinActive = true).viewport)
        assertEquals(Viewport.Toolpath, ShellLayout.of(790, ShellArea.Device, FoldingPosture.FlatUnfolded, liveTwinActive = true).viewport)
        assertEquals(Viewport.Toolpath, ShellLayout.of(1280, ShellArea.Device, FoldingPosture.Flat, liveTwinActive = true).viewport)
        val tabletop = FoldingPosture.TabletopVerticalSplit(hingeTopDp = 400, hingeBottomDp = 400)
        assertEquals(Viewport.Camera, ShellLayout.of(790, ShellArea.Device, tabletop, heightDp = 800).viewport)
        assertEquals(Viewport.Toolpath, ShellLayout.of(790, ShellArea.Device, tabletop, heightDp = 800, liveTwinActive = true).viewport)

        // Below MIN_FOLD_PANEL_DP (220 dp) falls back to single-pane
        val cramped = FoldingPosture.BookHorizontalSplit(hingeLeftDp = 180, hingeRightDp = 192)
        val fallback = ShellLayout.of(500, ShellArea.Prepare, cramped)
        assertNull(fallback.viewport)
        assertEquals(SplitOrientation.None, fallback.splitOrientation)
    }

    @Test
    fun tabletopVerticalSplitAppliesInsetsSymmetricPaddingAndMinimumPaneFallback() {
        // Zero-width OLED horizontal crease at y=400 in 800 dp tall window with 72 dp top inset + 80 dp bottom inset
        val crease = FoldingPosture.TabletopVerticalSplit(hingeTopDp = 400, hingeBottomDp = 400)
        val prepare = ShellLayout.of(
            widthDp = 790,
            area = ShellArea.Prepare,
            posture = crease,
            heightDp = 800,
            topInsetDp = 72,
            bottomInsetDp = 80,
            fontScale = 1.0f,
        )
        assertEquals(Navigation.Bar, prepare.navigation)
        assertEquals(Viewport.Workspace, prepare.viewport)
        assertEquals(SplitOrientation.Vertical, prepare.splitOrientation)
        assertEquals(12, prepare.hingeSpacerDp)
        assertEquals(322, prepare.topPaneHeightDp) // (400 - 72) - 6
        assertEquals(322..334, prepare.horizontalHingeDp)
        assertTrue(prepare.useTwoColumnControls)

        // Large fontScale >= 1.5 disables 2-column control deck
        val scaled = ShellLayout.of(790, ShellArea.Prepare, crease, heightDp = 800, topInsetDp = 72, bottomInsetDp = 80, fontScale = 1.5f)
        assertFalse(scaled.useTwoColumnControls)

        // Short top half (< 180 dp) falls back to single-pane
        val lowCrease = FoldingPosture.TabletopVerticalSplit(hingeTopDp = 200, hingeBottomDp = 200)
        val fallback = ShellLayout.of(790, ShellArea.Prepare, lowCrease, heightDp = 800, topInsetDp = 72, bottomInsetDp = 80)
        assertNull(fallback.viewport)
        assertEquals(SplitOrientation.None, fallback.splitOrientation)
    }
}
