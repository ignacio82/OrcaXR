package dev.orcaxr.nativeapp.shell

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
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
        // The emulator smoke's phone: 720 x 1280 px at 240 dpi is 480 dp wide; a large phone is 411 dp.
        for (width in listOf(360, 411, 480, 599)) {
            for (area in ShellArea.entries) {
                val layout = ShellLayout.of(width, area)
                assertEquals(Navigation.Bar, layout.navigation)
                assertNull("$area at $width dp", layout.viewport)
            }
        }
    }

    @Test
    fun aMediumWindowHasTheRailAndStillOneAreaAtATime() {
        // A portrait tablet or a half-screen desktop window; the smoke's 720 px at 160 dpi.
        for (width in listOf(600, 720, 839)) {
            for (area in ShellArea.entries) {
                val layout = ShellLayout.of(width, area)
                assertEquals(Navigation.Rail, layout.navigation)
                assertNull("$area at $width dp", layout.viewport)
            }
        }
    }

    @Test
    fun anExpandedWindowPutsTheAreasPanelBesideTheViewportAsTheBrowsersSidebar() {
        for (width in listOf(840, 1280)) {
            fun viewport(area: ShellArea) = ShellLayout.of(width, area).let {
                assertEquals(Navigation.Rail, it.navigation)
                it.viewport
            }
            assertEquals(Viewport.Workspace, viewport(ShellArea.Prepare))
            // The object tree, which the browser's sidebar shows as its Objects card.
            assertEquals(Viewport.Workspace, viewport(ShellArea.Project))
            assertEquals(Viewport.Toolpath, viewport(ShellArea.Preview))
            // The Workspace is the viewport itself; Device is a full page, as the browser's.
            assertNull(viewport(ShellArea.Workspace))
            assertNull(viewport(ShellArea.Device))
        }
    }

    @Test
    fun thePanelIsTheBrowsersSidebarWidthNarrowingInWindowsUpTo1180Dp() {
        assertEquals(312, ShellLayout.of(840, ShellArea.Prepare).panelWidthDp)
        assertEquals(312, ShellLayout.of(1180, ShellArea.Prepare).panelWidthDp)
        assertEquals(356, ShellLayout.of(1181, ShellArea.Prepare).panelWidthDp)
        assertEquals(356, ShellLayout.of(1280, ShellArea.Preview).panelWidthDp)
    }

    @Test
    fun flatTabletsInMediumWidthStaySinglePaneWithZeroHingeSpacer() {
        for (width in listOf(600, 720, 800, 839)) {
            for (area in ShellArea.entries) {
                val layout = ShellLayout.of(width, area, FoldingPosture.Flat)
                assertEquals(WidthClass.Medium, layout.width)
                assertEquals(Navigation.Rail, layout.navigation)
                assertNull("Flat medium tablet $width dp must stay single pane for $area", layout.viewport)
                assertEquals(SplitOrientation.None, layout.splitOrientation)
                assertEquals(0, layout.hingeSpacerDp)
                assertEquals(0, layout.topPaneHeightDp)
            }
        }
    }

    @Test
    fun bookHorizontalSplitAccountsForRailAndMinimumHingeClearance() {
        // Pixel Fold inner display (~790 dp wide, vertical separating crease at 390..400 dp -> 10 dp < 12 dp min)
        val posture = FoldingPosture.BookHorizontalSplit(hingeLeftDp = 390, hingeRightDp = 400)
        val prepare = ShellLayout.of(790, ShellArea.Prepare, posture)
        assertEquals(Navigation.Rail, prepare.navigation)
        assertEquals(Viewport.Workspace, prepare.viewport)
        assertEquals(SplitOrientation.Horizontal, prepare.splitOrientation)
        assertEquals(ShellLayout.MIN_HINGE_SPACER_DP, prepare.hingeSpacerDp)
        assertEquals(390 - ShellLayout.RAIL_WIDTH_DP, prepare.panelWidthDp)

        val device = ShellLayout.of(790, ShellArea.Device, posture)
        assertEquals(Viewport.Camera, device.viewport)
        assertEquals(SplitOrientation.Horizontal, device.splitOrientation)
        assertEquals(12, device.hingeSpacerDp)

        val preview = ShellLayout.of(790, ShellArea.Preview, posture)
        assertEquals(Viewport.Toolpath, preview.viewport)

        val workspace = ShellLayout.of(790, ShellArea.Workspace, posture)
        assertNull(workspace.viewport)
        assertEquals(SplitOrientation.None, workspace.splitOrientation)
        assertEquals(0, workspace.hingeSpacerDp)

        // Wide hinge (> 12 dp) preserves exact hinge width
        val wideHinge = FoldingPosture.BookHorizontalSplit(hingeLeftDp = 410, hingeRightDp = 434)
        assertEquals(24, ShellLayout.of(844, ShellArea.Project, wideHinge).hingeSpacerDp)
    }

    @Test
    fun tabletopVerticalSplitPlacesViewportAboveHingeAndControlsBelow() {
        val posture = FoldingPosture.TabletopVerticalSplit(hingeTopDp = 360, hingeBottomDp = 368)
        val prepare = ShellLayout.of(790, ShellArea.Prepare, posture)
        assertEquals(Viewport.Workspace, prepare.viewport)
        assertEquals(SplitOrientation.Vertical, prepare.splitOrientation)
        assertEquals(ShellLayout.MIN_HINGE_SPACER_DP, prepare.hingeSpacerDp)
        assertEquals(360, prepare.topPaneHeightDp)

        val preview = ShellLayout.of(790, ShellArea.Preview, posture)
        assertEquals(Viewport.Toolpath, preview.viewport)
        assertEquals(SplitOrientation.Vertical, preview.splitOrientation)
        assertEquals(360, preview.topPaneHeightDp)

        val device = ShellLayout.of(790, ShellArea.Device, posture)
        assertEquals(Viewport.Camera, device.viewport)
        assertEquals(SplitOrientation.Vertical, device.splitOrientation)
        assertEquals(360, device.topPaneHeightDp)
    }
}
