package dev.orcaxr.nativeapp.shell

/** The shell's areas, in the bar's order: the Workspace (the home), then the plan's Prepare, Preview, Device and Project. */
enum class ShellArea { Workspace, Prepare, Preview, Device, Project }

/** Material's window width classes: compact below 600 dp, medium below 840 dp, expanded from there. */
enum class WidthClass {
    Compact, Medium, Expanded;

    companion object {
        fun of(widthDp: Int): WidthClass = when {
            widthDp < MEDIUM_DP -> Compact
            widthDp < EXPANDED_DP -> Medium
            else -> Expanded
        }

        const val MEDIUM_DP = 600
        const val EXPANDED_DP = 840
    }
}

/** How the areas are reached: a bottom bar on a narrow window, a rail along the start edge otherwise. */
enum class Navigation { Bar, Rail }

/** What a dual-pane or foldable window shows beside (or above) the area's panel. */
enum class Viewport { Workspace, Toolpath, Camera }

/** Whether the active layout splits panes across a physical hinge horizontally, vertically, or not at all. */
enum class SplitOrientation { None, Horizontal, Vertical }

/**
 * Physical hinge posture derived strictly from Jetpack WindowManager's
 * `FoldingFeature` when `isSeparating == true`. Flat devices (including 7–8"
 * tablets at `600..839 dp`) remain [Flat] so standard [WidthClass] rules stay
 * untouched.
 */
sealed interface FoldingPosture {
    data object Flat : FoldingPosture

    /** Vertical separating fold (book / unfolded dual-pane): hinge spans [hingeLeftDp]..[hingeRightDp] in window dp. */
    data class BookHorizontalSplit(val hingeLeftDp: Int, val hingeRightDp: Int) : FoldingPosture

    /** Horizontal separating fold (tabletop / half-opened): hinge spans [hingeTopDp]..[hingeBottomDp] in window dp. */
    data class TabletopVerticalSplit(val hingeTopDp: Int, val hingeBottomDp: Int) : FoldingPosture
}

/**
 * The shell's arrangement for a window [widthDp] wide showing [area] under [posture].
 * The browser's flat shell (web/index.html, `WorkspaceViews`) docks the parameter
 * sidebar at the inline start beside the 3D viewport — 356 px wide, 312 px in
 * windows up to 1180 px, a sheet over the viewport on phones — and makes the
 * Device page take the whole work area. Here a flat compact window keeps the
 * bottom bar and one area at a time; medium and expanded ones put a rail at
 * the start; an expanded one shows the area's panel at the start beside the
 * [viewport] — the Workspace beside Prepare and Project (whose object tree is
 * the browser sidebar's Objects card), the toolpath view beside Preview's
 * controls — while the Workspace and Device fill the work area.
 *
 * When a foldable reports a separating [FoldingPosture.BookHorizontalSplit] or
 * [FoldingPosture.TabletopVerticalSplit], panes split around the physical hinge
 * with at least [MIN_HINGE_SPACER_DP] separation, and Device pairs its controls
 * with a live [Viewport.Camera] pane.
 */
data class ShellLayout(
    val width: WidthClass,
    val navigation: Navigation,
    /** Shown at the end (or top in tabletop) beside the area's panel, or none when the area fills the work area. */
    val viewport: Viewport?,
    /** The panel's width beside the [viewport], as the browser's sidebar or the start pane before a vertical hinge. */
    val panelWidthDp: Int,
    /** Active physical folding posture. */
    val posture: FoldingPosture = FoldingPosture.Flat,
    /** Hinge split direction when [posture] is separating and [viewport] is non-null. */
    val splitOrientation: SplitOrientation = SplitOrientation.None,
    /** Gutter width/height reserved for the physical hinge (`0` when flat). */
    val hingeSpacerDp: Int = 0,
    /** Top pane height in dp above a horizontal hinge (`0` when not in tabletop split). */
    val topPaneHeightDp: Int = 0,
) {
    companion object {
        /** The browser's sidebar widths and the window width below which it narrows (`@media (max-width: 1180px)`). */
        const val SIDEBAR_DP = 356
        const val NARROW_SIDEBAR_DP = 312
        const val NARROW_SIDEBAR_UP_TO_DP = 1180

        /** Minimum gutter reserved across a physical separating fold so controls never straddle the crease. */
        const val MIN_HINGE_SPACER_DP = 12

        /** Navigation rail width subtracted from the start pane width in [FoldingPosture.BookHorizontalSplit]. */
        const val RAIL_WIDTH_DP = 80

        /** Minimum start-pane width for controls in [FoldingPosture.BookHorizontalSplit]. */
        const val MIN_FOLD_PANEL_DP = 220

        fun of(
            widthDp: Int,
            area: ShellArea,
            posture: FoldingPosture = FoldingPosture.Flat,
        ): ShellLayout {
            val width = WidthClass.of(widthDp)
            val navigation = if (width == WidthClass.Compact) Navigation.Bar else Navigation.Rail
            val defaultPanelWidth = if (widthDp > NARROW_SIDEBAR_UP_TO_DP) SIDEBAR_DP else NARROW_SIDEBAR_DP

            return when (posture) {
                FoldingPosture.Flat -> {
                    val viewport = if (width != WidthClass.Expanded) {
                        null
                    } else {
                        when (area) {
                            ShellArea.Prepare, ShellArea.Project -> Viewport.Workspace
                            ShellArea.Preview -> Viewport.Toolpath
                            ShellArea.Workspace, ShellArea.Device -> null
                        }
                    }
                    ShellLayout(
                        width = width,
                        navigation = navigation,
                        viewport = viewport,
                        panelWidthDp = defaultPanelWidth,
                        posture = posture,
                        splitOrientation = SplitOrientation.None,
                        hingeSpacerDp = 0,
                        topPaneHeightDp = 0,
                    )
                }

                is FoldingPosture.BookHorizontalSplit -> {
                    val viewport = when (area) {
                        ShellArea.Prepare, ShellArea.Project -> Viewport.Workspace
                        ShellArea.Preview -> Viewport.Toolpath
                        ShellArea.Device -> Viewport.Camera
                        ShellArea.Workspace -> null
                    }
                    val hingeWidth = (posture.hingeRightDp - posture.hingeLeftDp).coerceAtLeast(MIN_HINGE_SPACER_DP)
                    val railOffset = if (navigation == Navigation.Rail) RAIL_WIDTH_DP else 0
                    val startPanel = (posture.hingeLeftDp - railOffset).coerceAtLeast(MIN_FOLD_PANEL_DP)
                    ShellLayout(
                        width = width,
                        navigation = navigation,
                        viewport = viewport,
                        panelWidthDp = if (viewport != null) startPanel else defaultPanelWidth,
                        posture = posture,
                        splitOrientation = if (viewport != null) SplitOrientation.Horizontal else SplitOrientation.None,
                        hingeSpacerDp = if (viewport != null) hingeWidth else 0,
                        topPaneHeightDp = 0,
                    )
                }

                is FoldingPosture.TabletopVerticalSplit -> {
                    val viewport = when (area) {
                        ShellArea.Prepare, ShellArea.Project -> Viewport.Workspace
                        ShellArea.Preview -> Viewport.Toolpath
                        ShellArea.Device -> Viewport.Camera
                        ShellArea.Workspace -> null
                    }
                    val hingeHeight = (posture.hingeBottomDp - posture.hingeTopDp).coerceAtLeast(MIN_HINGE_SPACER_DP)
                    ShellLayout(
                        width = width,
                        navigation = navigation,
                        viewport = viewport,
                        panelWidthDp = defaultPanelWidth,
                        posture = posture,
                        splitOrientation = if (viewport != null) SplitOrientation.Vertical else SplitOrientation.None,
                        hingeSpacerDp = if (viewport != null) hingeHeight else 0,
                        topPaneHeightDp = if (viewport != null) posture.hingeTopDp.coerceAtLeast(0) else 0,
                    )
                }
            }
        }
    }
}
