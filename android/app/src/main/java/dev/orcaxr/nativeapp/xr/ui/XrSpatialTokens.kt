package dev.orcaxr.nativeapp.xr.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import dev.orcaxr.nativeapp.theme.OrcaTokens

/**
 * Ergonomic spatial design system tokens for Android XR, strictly following
 * DESIGN.md and the Jetpack XR spatial UI guidelines.
 *
 * Key constraints:
 * 1. Physical targets: minimum 58 dp (representing 58 mm target at 1 m distance, ~2.5° arc).
 * 2. Visual hierarchy: deep navy frosted glass panels floating over the 3D scene.
 *    Root panels use 80% opacity, elevated controls use 92%, and recessed surfaces use 55%.
 * 3. Borders: thin 10-20% opacity hairline strokes without heavy drop shadows to avoid
 *    stereoscopic depth conflicts in XR headsets.
 * 4. Radii: 24 dp on parent cards, 8 dp on child controls and chips.
 */
object XrSpatialTokens {
    /** Minimum interactable target size for hand rays and touch pointers in XR (58 mm floor). */
    val MinTouchTarget = 58.dp

    /** Standard corner radius for parent spatial panels (rounded.xl). */
    val CornerRadiusParent = 24.dp

    /** Standard corner radius for child buttons, chips, and controls (rounded.md). */
    val CornerRadiusChild = 8.dp

    /** Standard inner padding for spatial cards. */
    val PanelPadding = 16.dp

    /** Spacing between items inside spatial cards. */
    val ItemSpacing = 8.dp

    // Multi-Panel Subspace Cockpit geometry (Jetpack XR SpatialCurvedRow)
    val CockpitCurveRadius = 825.dp
    val CockpitPanelSpacing = 20.dp
    val CockpitPanelHeight = 640.dp
    val LeftDockWidth = 360.dp
    val LeftDockProjectWidth = 440.dp
    val CenterViewportWidth = 920.dp
    val RightInspectorWidth = 400.dp
    val OrbiterEdgeOffset = 16.dp

    // Generated spatial palette (`OrcaTokens.xrSpatial`, from web/src/ui/tokens.ts)
    val ColorMint = Color(OrcaTokens.xrSpatial.mint)
    val ColorMintBright = Color(OrcaTokens.xrSpatial.mintBright)
    val ColorMintDeep = Color(OrcaTokens.xrSpatial.mintDeep)
    val ColorWarn = Color(OrcaTokens.xrSpatial.warn)
    val ColorRed = Color(OrcaTokens.xrSpatial.red)
    val ColorBgDeep = Color(OrcaTokens.xrSpatial.bgDeep)

    // Frosted-glass panel surfaces
    val ColorPanel = Color(OrcaTokens.xrSpatial.panel)
    val ColorPanelStrong = Color(OrcaTokens.xrSpatial.panelStrong)
    val ColorPanelSoft = Color(OrcaTokens.xrSpatial.panelSoft)

    // Hairline boundary strokes (lineStrong meets WCAG 2.2 AA 3:1 over panel/panelSoft)
    val ColorLine = Color(OrcaTokens.xrSpatial.line)
    val ColorLineStrong = Color(OrcaTokens.xrSpatial.lineStrong)

    // Text hierarchy (textDim meets WCAG 2.2 AA 4.5:1 over panel/panelSoft)
    val ColorText = Color(OrcaTokens.xrSpatial.text)
    val ColorTextMuted = Color(OrcaTokens.xrSpatial.textMuted)
    val ColorTextDim = Color(OrcaTokens.xrSpatial.textDim)
}

/** Applies standard frosted-glass spatial card styling to a composable. */
fun Modifier.spatialPanel(
    strong: Boolean = false,
    radius: androidx.compose.ui.unit.Dp = XrSpatialTokens.CornerRadiusParent
): Modifier = this
    .background(
        color = if (strong) XrSpatialTokens.ColorPanelStrong else XrSpatialTokens.ColorPanel,
        shape = RoundedCornerShape(radius)
    )
    .border(
        BorderStroke(1.dp, if (strong) XrSpatialTokens.ColorLineStrong else XrSpatialTokens.ColorLine),
        shape = RoundedCornerShape(radius)
    )
