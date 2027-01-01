package dev.orcaxr.nativeapp

import android.view.View
import androidx.compose.ui.unit.LayoutDirection
import androidx.core.view.WindowInsetsCompat
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.orcaxr.nativeapp.mcp.UiInspector
import dev.orcaxr.nativeapp.shell.FoldPostureOverride
import dev.orcaxr.nativeapp.shell.FoldPostureSource
import dev.orcaxr.nativeapp.shell.FoldingPosture
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Instrumented verification for Pixel Fold 4-posture continuity, narrow-pane layout safety,
 * top-chrome collision absence, hinge clearance, and Galaxy XR dark/58 dp shared-screen rules.
 *
 * Uses only existing `ActivityScenario`, debug [FoldPostureSource], [UiInspector], and
 * `MainActivity.telemetryHost` with zero added Gradle dependencies.
 */
@RunWith(AndroidJUnit4::class)
class FoldPostureContinuityDeviceTest {

    @After
    fun tearDown() {
        FoldPostureSource.clear()
    }

    private fun waitIdle(ms: Long = 350L) {
        InstrumentationRegistry.getInstrumentation().waitForIdleSync()
        Thread.sleep(ms)
        InstrumentationRegistry.getInstrumentation().waitForIdleSync()
    }

    private data class InspectionSnapshot(
        val rootWidth: Int,
        val topSystemInsetPx: Int,
        val leftSystemInsetPx: Int,
        val rightSystemInsetPx: Int,
        val elements: List<Map<String, Any?>>,
    )

    @Suppress("UNCHECKED_CAST")
    private fun inspectInteractive(scenario: ActivityScenario<out androidx.activity.ComponentActivity>): InspectionSnapshot {
        var rootWidth = 0
        var topInset = 0
        var leftInset = 0
        var rightInset = 0
        var elements: List<Map<String, Any?>> = emptyList()
        scenario.onActivity { activity ->
            val decor: View = activity.window.decorView
            rootWidth = decor.width
            val insets = decor.rootWindowInsets?.let { raw ->
                WindowInsetsCompat.toWindowInsetsCompat(raw, decor)
                    .getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            }
            topInset = insets?.top ?: 0
            leftInset = insets?.left ?: 0
            rightInset = insets?.right ?: 0
            elements = UiInspector.getInteractiveElements(decor)
        }
        return InspectionSnapshot(rootWidth, topInset, leftInset, rightInset, elements)
    }

    private fun clickByLabel(scenario: ActivityScenario<MainActivity>, label: String): Boolean {
        var clicked = false
        scenario.onActivity { activity ->
            clicked = UiInspector.clickElement(activity.window.decorView, label)
        }
        if (clicked) waitIdle(250L)
        return clicked
    }

    @Suppress("UNCHECKED_CAST")
    private fun assertNoCollisionsOrVerticalWrap(
        tag: String,
        snapshot: InspectionSnapshot,
        density: Float,
        verticalHingePx: IntRange? = null,
        horizontalHingePx: IntRange? = null,
    ) {
        val rootWidth = snapshot.rootWidth
        val topChrome = mutableListOf<Pair<String, List<Int>>>()
        val headerThresholdPx = snapshot.topSystemInsetPx + (72f * density).roundToInt()
        for (el in snapshot.elements) {
            val clickable = el["clickable"] == true
            val bounds = el["bounds"] as? List<Int> ?: continue
            if (bounds.size != 4) continue
            val (l, t, r, b) = bounds
            val w = r - l
            val h = b - t
            if (w <= 0 || h <= 0) continue

            val label = (el["text"] as? String) ?: (el["description"] as? String) ?: ""
            val role = (el["role"] as? String) ?: ""

            // Every clickable control must stay clear of the Android status bar, caption bar, and display cutout.
            if (clickable) {
                assertTrue(
                    "$tag: '$label' overlaps top system bar/cutout (top=$t < inset=${snapshot.topSystemInsetPx}, bounds=$bounds)",
                    t >= snapshot.topSystemInsetPx - 2,
                )
                assertTrue(
                    "$tag: '$label' overlaps left system bar/cutout (left=$l < inset=${snapshot.leftSystemInsetPx}, bounds=$bounds)",
                    l >= snapshot.leftSystemInsetPx - 2,
                )
            }

            // Zero horizontal clipping past the window right edge or right system bar/cutout (2 px rounding tolerance).
            if (rootWidth > 0) {
                val maxRight = if (clickable) rootWidth - snapshot.rightSystemInsetPx else rootWidth
                assertTrue(
                    "$tag: '$label' clipped past maxRight=$maxRight ($bounds)",
                    r <= maxRight + 2,
                )
            }

            // No single-character vertical wrapping on labeled buttons (regression guard for PrintabilityCard).
            if (clickable && role == "Button" && label.length >= 6) {
                assertTrue(
                    "$tag: button '$label' wrapped vertically ($w x $h px, bounds=$bounds)",
                    h <= max(w * 2.5f, 120f * density),
                )
            }

            // Top-chrome pairwise collision check (includes StudioHeaderBar strictly below top system insets).
            if (clickable && b <= headerThresholdPx) {
                topChrome.add(label to bounds)
            }

            // Hinge-clearance check for interactive controls.
            if (clickable && verticalHingePx != null && verticalHingePx.last > verticalHingePx.first) {
                val crosses = l < verticalHingePx.first && r > verticalHingePx.last
                assertTrue(
                    "$tag: '$label' crosses vertical hinge $verticalHingePx ($bounds)",
                    !crosses,
                )
            }
            if (clickable && horizontalHingePx != null && horizontalHingePx.last > horizontalHingePx.first) {
                val crosses = t < horizontalHingePx.first && b > horizontalHingePx.last
                assertTrue(
                    "$tag: '$label' crosses horizontal hinge $horizontalHingePx ($bounds)",
                    !crosses,
                )
            }
        }

        assertTrue("$tag: expected interactive top-bar controls below topSystemInsetPx=${snapshot.topSystemInsetPx}", topChrome.isNotEmpty())

        for (i in topChrome.indices) {
            val (na, a) = topChrome[i]
            for (j in i + 1 until topChrome.size) {
                val (nb, b) = topChrome[j]
                val ox = min(a[2], b[2]) - max(a[0], b[0])
                val oy = min(a[3], b[3]) - max(a[1], b[1])
                assertTrue(
                    "$tag: top-chrome collision between '$na' $a and '$nb' $b",
                    ox <= 2 || oy <= 2,
                )
            }
        }
    }

    @Test
    fun foldPostureTransitionsPreserveGpuContinuityAndLayoutSafety() {
        val density = InstrumentationRegistry.getInstrumentation().targetContext.resources.displayMetrics.density
        val areas = listOf("Workspace", "Prepare", "Preview", "Device", "Project")

        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            waitIdle(600L)

            // 1. Folded cover screen (412 dp)
            FoldPostureSource.setOverride(
                FoldPostureOverride(
                    posture = FoldingPosture.Flat,
                    windowWidthDp = 412,
                    windowHeightDp = 915,
                ),
            )
            waitIdle()
            val snapFolded = inspectInteractive(scenario)
            assertNoCollisionsOrVerticalWrap("Folded-412dp", snapFolded, density)

            // 2. FlatUnfolded inner display (790 dp) — expanded and collapsed panel
            FoldPostureSource.setOverride(
                FoldPostureOverride(
                    posture = FoldingPosture.FlatUnfolded,
                    windowWidthDp = 790,
                    windowHeightDp = 700,
                ),
            )
            waitIdle()
            clickByLabel(scenario, "Prepare")
            val snapUnfolded = inspectInteractive(scenario)
            assertNoCollisionsOrVerticalWrap("FlatUnfolded-790dp-Prepare", snapUnfolded, density)

            // Toggle panel collapse/expand in FlatUnfolded
            if (clickByLabel(scenario, "Collapse panel")) {
                val snapCollapsed = inspectInteractive(scenario)
                assertNoCollisionsOrVerticalWrap("FlatUnfolded-collapsed", snapCollapsed, density)
                clickByLabel(scenario, "Expand panel")
            }

            // 3. BookHorizontalSplit (vertical hinge at 390..400 dp)
            FoldPostureSource.setOverride(
                FoldPostureOverride(
                    posture = FoldingPosture.BookHorizontalSplit(hingeLeftDp = 390, hingeRightDp = 400),
                    windowWidthDp = 790,
                    windowHeightDp = 700,
                ),
            )
            waitIdle()
            val vHingePx = (390 * density).roundToInt()..(400 * density).roundToInt()
            val snapBook = inspectInteractive(scenario)
            assertNoCollisionsOrVerticalWrap("BookHorizontalSplit", snapBook, density, verticalHingePx = vHingePx)

            // 4. TabletopVerticalSplit (horizontal hinge at 340..352 dp, with status bar + IME toggled)
            FoldPostureSource.setOverride(
                FoldPostureOverride(
                    posture = FoldingPosture.TabletopVerticalSplit(hingeTopDp = 340, hingeBottomDp = 352),
                    windowWidthDp = 790,
                    windowHeightDp = 700,
                    topInsetDp = 28,
                    imeVisible = false,
                ),
            )
            waitIdle()
            val hHingePx = (340 * density).roundToInt()..(352 * density).roundToInt()
            val snapTabletop = inspectInteractive(scenario)
            assertNoCollisionsOrVerticalWrap("Tabletop-noIME", snapTabletop, density, horizontalHingePx = hHingePx)

            FoldPostureSource.setOverride(
                FoldPostureOverride(
                    posture = FoldingPosture.TabletopVerticalSplit(hingeTopDp = 340, hingeBottomDp = 352),
                    windowWidthDp = 790,
                    windowHeightDp = 700,
                    topInsetDp = 28,
                    imeVisible = true,
                ),
            )
            waitIdle()
            val snapTabletopIme = inspectInteractive(scenario)
            assertNoCollisionsOrVerticalWrap("Tabletop-IME", snapTabletopIme, density)

            FoldPostureSource.setOverride(
                FoldPostureOverride(
                    posture = FoldingPosture.TabletopVerticalSplit(hingeTopDp = 340, hingeBottomDp = 352),
                    windowWidthDp = 790,
                    windowHeightDp = 700,
                    topInsetDp = 28,
                    imeVisible = false,
                ),
            )
            waitIdle()

            // Verify GPU continuity across all same-display posture + IME transitions
            scenario.onActivity { activity ->
                val wsCreations = activity.telemetryHost.workspace.creationCount()
                val wsMetrics = activity.telemetryHost.workspace.latestMetrics()
                val pvCreations = activity.telemetryHost.preview.creationCount()
                val pvMetrics = activity.telemetryHost.preview.latestMetrics()
                assertTrue("Workspace Filament engine recreated during posture transitions (creations=$wsCreations)", wsCreations <= 1L)
                assertEquals("Workspace SwapChain recreated on same-display transitions", 0L, wsMetrics?.swapChainRecreations ?: 0L)
                assertTrue("Preview Filament engine recreated during posture transitions (creations=$pvCreations)", pvCreations <= 1L)
                assertEquals("Preview SwapChain recreated on same-display transitions", 0L, pvMetrics?.swapChainRecreations ?: 0L)
            }

            // 5. 245 dp narrow-pane stress sweep across all 5 areas at 1.0x, 2.0x, en-XA, and RTL ar-XB
            val stressConfigs = listOf(
                Triple("245dp-1.0x-LTR", 1.0f, LayoutDirection.Ltr to null),
                Triple("245dp-2.0x-LTR", 2.0f, LayoutDirection.Ltr to null),
                Triple("245dp-1.0x-en-XA", 1.0f, LayoutDirection.Ltr to "en-XA"),
                Triple("245dp-1.0x-ar-XB-RTL", 1.0f, LayoutDirection.Rtl to "ar-XB"),
            )
            for ((label, scale, dirAndLocale) in stressConfigs) {
                FoldPostureSource.setOverride(
                    FoldPostureOverride(
                        posture = FoldingPosture.Flat,
                        windowWidthDp = 245,
                        windowHeightDp = 760,
                        fontScale = scale,
                        layoutDirection = dirAndLocale.first,
                        localeTag = dirAndLocale.second,
                    ),
                )
                waitIdle(250L)
                for (area in areas) {
                    clickByLabel(scenario, area)
                    val snapStress = inspectInteractive(scenario)
                    assertNoCollisionsOrVerticalWrap("$label-$area", snapStress, density)
                }
            }
        }
    }

    @Test
    fun xrSharedScreenHarnessEnforcesDarkStudioTokensAnd58DpTouchFloor() {
        val density = InstrumentationRegistry.getInstrumentation().targetContext.resources.displayMetrics.density
        val min58Px = (58f * density).roundToInt() - 2

        ActivityScenario.launch(XrSharedScreenHarnessActivity::class.java).use { scenario ->
            waitIdle(400L)
            var isDark = false
            var surfaceArgb = 0
            var expectedArgb = 0
            var minTouchDp = 0f
            scenario.onActivity { activity ->
                isDark = activity.observedDarkTheme
                surfaceArgb = activity.observedSurfaceArgb
                expectedArgb = activity.expectedDarkBackgroundArgb()
                minTouchDp = activity.observedMinTouchDp
            }
            assertTrue("XR harness must force OrcaTheme(dark = true)", isDark)
            assertEquals("XR harness background must match dark studio bg token", expectedArgb, surfaceArgb)
            assertTrue("XR harness must enforce >= 58 dp touch floor (was $minTouchDp)", minTouchDp >= 58f)

            val elements = inspectInteractive(scenario).elements
            val primary = elements.firstOrNull { it["test_tag"] == "xr-harness-primary" }
            assertTrue("Expected xr-harness-primary control in semantics tree", primary != null)
            @Suppress("UNCHECKED_CAST")
            val bounds = primary!!["bounds"] as List<Int>
            assertTrue(
                "XR primary button height must clear 58 dp floor (${bounds[3] - bounds[1]} px < $min58Px px)",
                (bounds[3] - bounds[1]) >= min58Px,
            )
        }
    }

    @Test
    fun toolpathViewportPreservesSingleEngineAcrossPreviewAndDeviceImeToggle() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            waitIdle(400L)
            FoldPostureSource.setOverride(
                FoldPostureOverride(
                    posture = FoldingPosture.Flat,
                    windowWidthDp = 412,
                    windowHeightDp = 915,
                    imeVisible = false,
                ),
            )
            waitIdle(250L)
            clickByLabel(scenario, "Preview")
            waitIdle(300L)
            FoldPostureSource.setOverride(
                FoldPostureOverride(
                    posture = FoldingPosture.Flat,
                    windowWidthDp = 412,
                    windowHeightDp = 915,
                    imeVisible = true,
                ),
            )
            waitIdle(250L)
            var previewCreations = 0L
            scenario.onActivity { activity ->
                previewCreations = activity.telemetryHost.preview.creationCount()
            }
            assertTrue("Shared toolpath engine should be created at most once (was $previewCreations)", previewCreations <= 1L)
        }
    }
}
