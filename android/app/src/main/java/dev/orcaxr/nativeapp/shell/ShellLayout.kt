package dev.orcaxr.nativeapp.shell

/** The shell's areas, in the bar's order: Workspace, Prepare, Preview, Device, Project. */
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

/** How the areas are reached: a bottom bar on phones and foldables, a start rail on rigid tablets/desktops. */
enum class Navigation { Bar, Rail }

/** What a dual-pane or foldable window shows beside (or above) the area's panel. */
enum class Viewport { Workspace, Toolpath, Camera }

/** Whether the active layout splits panes across a physical hinge horizontally, vertically, or not at all. */
enum class SplitOrientation { None, Horizontal, Vertical }

/**
 * Physical hinge posture derived strictly from Jetpack WindowManager's `FoldingFeature`:
 * - [Flat]: non-foldable phone/tablet/desktop (`FoldingFeature == null`).
 * - [FlatUnfolded]: continuous foldable opened flat (`STATE_FLAT`, `isSeparating == false`).
 * - [BookHorizontalSplit]: vertical separating fold (`hingeLeftDp..hingeRightDp` in window dp).
 * - [TabletopVerticalSplit]: horizontal separating fold (`hingeTopDp..hingeBottomDp` in window dp).
 */
sealed interface FoldingPosture {
    data object Flat : FoldingPosture
    data object FlatUnfolded : FoldingPosture
    data class BookHorizontalSplit(val hingeLeftDp: Int, val hingeRightDp: Int) : FoldingPosture
    data class TabletopVerticalSplit(val hingeTopDp: Int, val hingeBottomDp: Int) : FoldingPosture

    val telemetryName: String
        get() = when (this) {
            Flat -> "flat"
            FlatUnfolded -> "flat_unfolded"
            is BookHorizontalSplit -> "book_horizontal_split"
            is TabletopVerticalSplit -> "tabletop_vertical_split"
        }
}

/**
 * Four-posture shell layout specification for a window `(widthDp x heightDp)` showing [area]
 * under [posture]. Reuses bottom [Navigation.Bar] across Folded, [FoldingPosture.FlatUnfolded],
 * [FoldingPosture.BookHorizontalSplit], and [FoldingPosture.TabletopVerticalSplit] so Book split
 * reclaims the full 80 dp rail, while preserving [Navigation.Rail] on rigid medium tablets
 * (`600..839 dp`) and `>= 840 dp` non-foldable desktops.
 */
data class ShellLayout(
    val width: WidthClass,
    val navigation: Navigation,
    val viewport: Viewport?,
    val panelWidthDp: Int,
    val posture: FoldingPosture = FoldingPosture.Flat,
    val splitOrientation: SplitOrientation = SplitOrientation.None,
    val hingeSpacerDp: Int = 0,
    val topPaneHeightDp: Int = 0,
    val verticalHingeDp: IntRange? = null,
    val horizontalHingeDp: IntRange? = null,
    val useTwoColumnControls: Boolean = false,
    val canCollapsePanel: Boolean = false,
) {
    companion object {
        const val SIDEBAR_DP = 356
        const val NARROW_SIDEBAR_DP = 312
        const val NARROW_SIDEBAR_UP_TO_DP = 1180
        const val FLAT_UNFOLDED_MIN_DP = 700
        const val FLAT_UNFOLDED_PANEL_DP = 340
        const val MIN_FOLD_PANEL_DP = 220
        const val MIN_TABLETOP_PANE_DP = 180
        const val MIN_HINGE_SPACER_DP = 12
        const val RAIL_WIDTH_DP = 80

        fun of(
            widthDp: Int,
            area: ShellArea,
            posture: FoldingPosture = FoldingPosture.Flat,
            heightDp: Int = 900,
            panelCollapsed: Boolean = false,
            leftInsetDp: Int = 0,
            rightInsetDp: Int = 0,
            topInsetDp: Int = 0,
            bottomInsetDp: Int = 0,
            isRtl: Boolean = false,
            fontScale: Float = 1f,
            liveTwinActive: Boolean = false,
        ): ShellLayout {
            val width = WidthClass.of(widthDp)
            val defaultPanelWidth = if (widthDp > NARROW_SIDEBAR_UP_TO_DP) SIDEBAR_DP else NARROW_SIDEBAR_DP
            val workWidthDp = (widthDp - leftInsetDp - rightInsetDp).coerceAtLeast(0)
            val workHeightDp = (heightDp - topInsetDp - bottomInsetDp).coerceAtLeast(0)

            return when (posture) {
                FoldingPosture.Flat -> {
                    val navigation = if (width == WidthClass.Compact) Navigation.Bar else Navigation.Rail
                    val viewport = if (width != WidthClass.Expanded) {
                        null
                    } else {
                        when (area) {
                            ShellArea.Prepare, ShellArea.Project -> Viewport.Workspace
                            ShellArea.Preview -> Viewport.Toolpath
                            ShellArea.Device -> if (liveTwinActive) Viewport.Toolpath else null
                            ShellArea.Workspace -> null
                        }
                    }
                    ShellLayout(
                        width = width,
                        navigation = navigation,
                        viewport = viewport,
                        panelWidthDp = defaultPanelWidth,
                        posture = posture,
                    )
                }

                FoldingPosture.FlatUnfolded -> {
                    val navigation = Navigation.Bar
                    val supportsDualPane = widthDp >= FLAT_UNFOLDED_MIN_DP
                    val viewport = if (!supportsDualPane) {
                        null
                    } else {
                        when (area) {
                            ShellArea.Prepare, ShellArea.Project -> Viewport.Workspace
                            ShellArea.Preview -> Viewport.Toolpath
                            ShellArea.Device -> if (liveTwinActive) Viewport.Toolpath else null
                            ShellArea.Workspace -> null
                        }
                    }
                    val canCollapse = viewport != null
                    ShellLayout(
                        width = width,
                        navigation = navigation,
                        viewport = viewport,
                        panelWidthDp = when {
                            viewport == null -> defaultPanelWidth
                            panelCollapsed -> 0
                            else -> FLAT_UNFOLDED_PANEL_DP
                        },
                        posture = posture,
                        splitOrientation = SplitOrientation.None,
                        canCollapsePanel = canCollapse,
                    )
                }

                is FoldingPosture.BookHorizontalSplit -> {
                    val navigation = Navigation.Bar
                    val rawCrease = (posture.hingeRightDp - posture.hingeLeftDp).coerceAtLeast(0)
                    val pad = (MIN_HINGE_SPACER_DP - rawCrease).coerceAtLeast(0)
                    val padBefore = pad / 2
                    val padAfter = pad - padBefore
                    val hingeStartLocal = (posture.hingeLeftDp - leftInsetDp - padBefore).coerceIn(0, workWidthDp)
                    val hingeEndLocal = (posture.hingeRightDp - leftInsetDp + padAfter).coerceIn(hingeStartLocal, workWidthDp)
                    val spacer = (hingeEndLocal - hingeStartLocal).coerceAtLeast(MIN_HINGE_SPACER_DP)
                    val leftHalf = hingeStartLocal
                    val rightHalf = (workWidthDp - hingeEndLocal).coerceAtLeast(0)
                    val startHalf = if (isRtl) rightHalf else leftHalf
                    val endHalf = if (isRtl) leftHalf else rightHalf
                    val hingeRange = hingeStartLocal..hingeEndLocal

                    if (area == ShellArea.Workspace) {
                        ShellLayout(
                            width = width,
                            navigation = navigation,
                            viewport = null,
                            panelWidthDp = defaultPanelWidth,
                            posture = posture,
                            verticalHingeDp = hingeRange,
                        )
                    } else if (startHalf < MIN_FOLD_PANEL_DP || endHalf < MIN_FOLD_PANEL_DP) {
                        ShellLayout(
                            width = width,
                            navigation = navigation,
                            viewport = null,
                            panelWidthDp = defaultPanelWidth,
                            posture = posture,
                            verticalHingeDp = hingeRange,
                        )
                    } else {
                        val viewport = when (area) {
                            ShellArea.Prepare, ShellArea.Project -> Viewport.Workspace
                            ShellArea.Preview -> Viewport.Toolpath
                            ShellArea.Device -> if (liveTwinActive) Viewport.Toolpath else Viewport.Camera
                            ShellArea.Workspace -> null
                        }
                        ShellLayout(
                            width = width,
                            navigation = navigation,
                            viewport = viewport,
                            panelWidthDp = startHalf,
                            posture = posture,
                            splitOrientation = SplitOrientation.Horizontal,
                            hingeSpacerDp = spacer,
                            verticalHingeDp = hingeRange,
                        )
                    }
                }

                is FoldingPosture.TabletopVerticalSplit -> {
                    val navigation = Navigation.Bar
                    val rawCrease = (posture.hingeBottomDp - posture.hingeTopDp).coerceAtLeast(0)
                    val pad = (MIN_HINGE_SPACER_DP - rawCrease).coerceAtLeast(0)
                    val padBefore = pad / 2
                    val padAfter = pad - padBefore
                    val hingeTopLocal = (posture.hingeTopDp - topInsetDp - padBefore).coerceIn(0, workHeightDp)
                    val hingeBottomLocal = (posture.hingeBottomDp - topInsetDp + padAfter).coerceIn(hingeTopLocal, workHeightDp)
                    val spacer = (hingeBottomLocal - hingeTopLocal).coerceAtLeast(MIN_HINGE_SPACER_DP)
                    val topHalf = hingeTopLocal
                    val bottomHalf = (workHeightDp - hingeBottomLocal).coerceAtLeast(0)
                    val hingeRange = hingeTopLocal..hingeBottomLocal

                    if (area == ShellArea.Workspace) {
                        ShellLayout(
                            width = width,
                            navigation = navigation,
                            viewport = null,
                            panelWidthDp = defaultPanelWidth,
                            posture = posture,
                            horizontalHingeDp = hingeRange,
                        )
                    } else if (topHalf < MIN_TABLETOP_PANE_DP || bottomHalf < MIN_TABLETOP_PANE_DP) {
                        ShellLayout(
                            width = width,
                            navigation = navigation,
                            viewport = null,
                            panelWidthDp = defaultPanelWidth,
                            posture = posture,
                            horizontalHingeDp = hingeRange,
                        )
                    } else {
                        val viewport = when (area) {
                            ShellArea.Prepare, ShellArea.Project -> Viewport.Workspace
                            ShellArea.Preview -> Viewport.Toolpath
                            ShellArea.Device -> if (liveTwinActive) Viewport.Toolpath else Viewport.Camera
                            ShellArea.Workspace -> null
                        }
                        ShellLayout(
                            width = width,
                            navigation = navigation,
                            viewport = viewport,
                            panelWidthDp = defaultPanelWidth,
                            posture = posture,
                            splitOrientation = SplitOrientation.Vertical,
                            hingeSpacerDp = spacer,
                            topPaneHeightDp = topHalf,
                            horizontalHingeDp = hingeRange,
                            useTwoColumnControls = widthDp >= WidthClass.MEDIUM_DP && fontScale < 1.5f,
                        )
                    }
                }
            }
        }
    }
}
