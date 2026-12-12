package dev.orcaxr.nativeapp.theme

import androidx.compose.material3.ColorScheme
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import java.io.File
import kotlin.math.pow
import kotlin.math.roundToInt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Verifies generated studio & XR tokens against WCAG 2.2 AA, monotonic surface
 * container elevation ramps, typography/shape bindings, and vendored static
 * `JetBrains Mono` font metadata.
 */
class OrcaThemeTest {
    /** WCAG 2.x relative luminance of an opaque colour. */
    private fun luminance(argb: Long): Double {
        fun channel(shift: Int): Double {
            val value = ((argb shr shift) and 0xFF) / 255.0
            return if (value <= .04045) value / 12.92 else ((value + .055) / 1.055).pow(2.4)
        }
        assertEquals("opaque", 0xFFL, (argb shr 24) and 0xFF)
        return .2126 * channel(16) + .7152 * channel(8) + .0722 * channel(0)
    }

    private fun contrast(a: Long, b: Long): Double {
        val (light, dark) = listOf(luminance(a), luminance(b)).sortedDescending()
        return (light + .05) / (dark + .05)
    }

    /** Alpha-composite [fg] ARGB over opaque [bg] ARGB. */
    private fun compositeOver(fg: Long, bg: Long): Long {
        val alpha = ((fg shr 24) and 0xFF) / 255.0
        fun mix(shift: Int): Long {
            val f = ((fg shr shift) and 0xFF).toDouble()
            val b = ((bg shr shift) and 0xFF).toDouble()
            return (f * alpha + b * (1.0 - alpha)).roundToInt().toLong() and 0xFFL
        }
        return (0xFFL shl 24) or (mix(16) shl 16) or (mix(8) shl 8) or mix(0)
    }

    private fun Color.argb(): Long = toArgb().toLong() and 0xFFFFFFFFL

    @Test fun contrastIsWcagRelativeLuminance() {
        assertEquals(21.0, contrast(0xFFFFFFFF, 0xFF000000), 1e-9)
        assertTrue(contrast(0xFF767676, 0xFFFFFFFF) >= 4.5)
        assertTrue(contrast(0xFF777777, 0xFFFFFFFF) < 4.5)
    }

    @Test fun theGeneratedTokensMatchStudioDesign() {
        assertEquals(0xFFEBF0F4, OrcaTokens.light.color.bg)
        assertEquals(0xFF070D18, OrcaTokens.dark.color.bg)
        assertEquals(0xFF1B2430, OrcaTokens.light.color.text)
        assertEquals(0xFFEEF2F7, OrcaTokens.dark.color.text)
        assertEquals(0xFFF3F6F9, OrcaTokens.light.viewportTop)
        assertEquals(0xFF060B14, OrcaTokens.dark.viewportBottom)
        assertEquals(
            listOf(4, 6, 10, 12, 12),
            listOf(OrcaTokens.RADIUS_XS, OrcaTokens.RADIUS_SM, OrcaTokens.RADIUS_MD, OrcaTokens.RADIUS_LG, OrcaTokens.RADIUS_XL),
        )
        assertEquals(listOf(5, 8, 12, 20, 24), listOf(OrcaTokens.SPACE_XS, OrcaTokens.SPACE_SM, OrcaTokens.SPACE_MD, OrcaTokens.SPACE_LG, OrcaTokens.SPACE_XL))
        assertEquals(listOf(120, 150, 200), listOf(OrcaTokens.MOTION_FAST_MS, OrcaTokens.MOTION_BASE_MS, OrcaTokens.MOTION_SLOW_MS))
        assertEquals(13f, OrcaTokens.type.body.sizeSp)
        assertEquals(OrcaTextRole(12f, 600, 16f), OrcaTokens.type.tab)
        assertEquals(OrcaTokens.light.color.roleOuterWall, OrcaTokens.dark.color.roleOuterWall)
        assertEquals(OrcaFamily.SANS, OrcaTokens.sans)
        assertEquals(OrcaFamily.MONO, OrcaTokens.mono)
    }

    @Test fun materialSurfaceContainersAreStrictlyMonotonic() {
        val darkScheme = OrcaThemes.colorScheme(true)
        val darkRamp = listOf(
            darkScheme.surfaceContainerLowest,
            darkScheme.surfaceContainerLow,
            darkScheme.surfaceContainer,
            darkScheme.surfaceContainerHigh,
            darkScheme.surfaceContainerHighest,
        ).map { luminance(it.argb()) }
        for (i in 1 until darkRamp.size) {
            assertTrue("dark surfaceContainer[$i] must ascend: $darkRamp", darkRamp[i] > darkRamp[i - 1])
        }
        assertEquals(OrcaTokens.dark.color.surface, darkScheme.surfaceBright.argb())
        assertEquals(OrcaTokens.dark.color.bg, darkScheme.surfaceDim.argb())

        val lightScheme = OrcaThemes.colorScheme(false)
        val lightRamp = listOf(
            lightScheme.surfaceContainerLowest,
            lightScheme.surfaceContainerLow,
            lightScheme.surfaceContainer,
            lightScheme.surfaceContainerHigh,
            lightScheme.surfaceContainerHighest,
        ).map { luminance(it.argb()) }
        for (i in 1 until lightRamp.size) {
            assertTrue("light surfaceContainer[$i] must descend: $lightRamp", lightRamp[i] < lightRamp[i - 1])
        }
        assertEquals(OrcaTokens.light.color.bgCard, lightScheme.surfaceBright.argb())
        assertEquals(OrcaTokens.light.color.surface, lightScheme.surfaceDim.argb())
    }

    @Test fun typographyUsesGeneratedStudioScale() {
        val type = OrcaThemes.typography
        assertEquals(18.sp, type.titleLarge.fontSize)
        assertEquals(FontWeight(600), type.titleLarge.fontWeight)
        assertEquals(24.sp, type.titleLarge.lineHeight)
        assertEquals(14.sp, type.titleMedium.fontSize)
        assertEquals(13.sp, type.bodyMedium.fontSize)
        assertEquals(11.5.sp, type.bodySmall.fontSize)
        assertEquals(16.sp, type.bodySmall.lineHeight)
        assertEquals(13.sp, type.labelLarge.fontSize)
        assertEquals(12.sp, type.labelMedium.fontSize)
        assertEquals(11.sp, type.labelSmall.fontSize)
        assertEquals(FontFamily.SansSerif, type.bodyMedium.fontFamily)
        assertEquals(type.titleLarge, type.displayLarge)
        assertEquals("tnum", OrcaThemes.numericStyle.fontFeatureSettings)
    }

    @Test fun everyStudioPairMeetsWcagAa() {
        for ((name, tokens) in listOf("light" to OrcaTokens.light, "dark" to OrcaTokens.dark)) {
            val failures = OrcaTokens.contrastPairs.mapNotNull { pair ->
                val ratio = contrast(tokens.color.role(pair.fg), tokens.color.role(pair.bg))
                if (ratio < pair.use.minimum) "${pair.fg} on ${pair.bg} ${"%.2f".format(ratio)}" else null
            }
            assertEquals("$name: studio pairs below WCAG AA", emptyList<String>(), failures)
        }
    }

    @Test fun everyXrSpatialPairMeetsWcagAaOverBackdrop() {
        val failures = OrcaTokens.xrContrastPairs.mapNotNull { pair ->
            val bgOverBackdrop = compositeOver(pair.bg, pair.backdrop)
            val fgOverBg = compositeOver(pair.fg, bgOverBackdrop)
            val ratio = contrast(fgOverBg, bgOverBackdrop)
            if (ratio < pair.minRatio) "${pair.name} ${"%.2f".format(ratio)} < ${pair.minRatio}" else null
        }
        assertEquals("xrSpatial pairs below WCAG AA", emptyList<String>(), failures)
    }

    @Test fun everyPairTheAppDrawsMeetsWcagAa() {
        for (dark in listOf(false, true)) {
            val s: ColorScheme = OrcaThemes.colorScheme(dark)
            val t = OrcaThemes.tokens(dark)
            val chrome = t.color.bgChrome
            val text = 4.5
            val ui = 3.0
            val pairs = listOf(
                Triple("onBackground/background", s.onBackground to s.background, text),
                Triple("onSurfaceVariant/background", s.onSurfaceVariant to s.background, text),
                Triple("onSurface/card", s.onSurface to Color(t.color.bgCard), text),
                Triple("onSurfaceVariant/card", s.onSurfaceVariant to Color(t.color.bgCard), text),
                Triple("onSurface/surfaceContainerHighest", s.onSurface to s.surfaceContainerHighest, text),
                Triple("onSurface/menu", s.onSurface to s.surfaceContainer, text),
                Triple("onSurface/dialog", s.onSurface to s.surfaceContainerHigh, text),
                Triple("onSurfaceVariant/dialog", s.onSurfaceVariant to s.surfaceContainerHigh, text),
                Triple("primary/background", s.primary to s.background, text),
                Triple("primary/card", s.primary to Color(t.color.bgCard), text),
                Triple("primary/dialog", s.primary to s.surfaceContainerHigh, text),
                Triple("onPrimary/primary", s.onPrimary to s.primary, text),
                Triple("error/background", s.error to s.background, text),
                Triple("error/card", s.error to Color(t.color.bgCard), text),
                Triple("error/dialog", s.error to s.surfaceContainerHigh, text),
                Triple("onSecondaryContainer/secondaryContainer", s.onSecondaryContainer to s.secondaryContainer, text),
                Triple("onSurfaceVariant/secondaryContainer", s.onSurfaceVariant to s.secondaryContainer, text),
                Triple("onTertiaryContainer/tertiaryContainer", s.onTertiaryContainer to s.tertiaryContainer, text),
                Triple("onErrorContainer/errorContainer", s.onErrorContainer to s.errorContainer, text),
                Triple("inverseOnSurface/inverseSurface", s.inverseOnSurface to s.inverseSurface, text),
                Triple("inversePrimary/inverseSurface", s.inversePrimary to s.inverseSurface, text),
                Triple("onBackground/viewportTop", s.onBackground to Color(t.viewportTop), text),
                Triple("onBackground/viewportBottom", s.onBackground to Color(t.viewportBottom), text),
                Triple("onSurface/chrome", s.onSurface to Color(chrome), text),
                Triple("onSurfaceVariant/chrome", s.onSurfaceVariant to Color(chrome), text),
                Triple("outline/background", s.outline to s.background, ui),
                Triple("outline/card", s.outline to Color(t.color.bgCard), ui),
                Triple("outline/dialog", s.outline to s.surfaceContainerHigh, ui),
                Triple("primary/chrome", s.primary to Color(chrome), ui),
                Triple("error/errorContainer", s.error to s.errorContainer, ui),
                Triple("onSurfaceVariant/surfaceContainerLowest", s.onSurfaceVariant to s.surfaceContainerLowest, text),
            )
            val failures = pairs.mapNotNull { (name, colours, minimum) ->
                val ratio = contrast(colours.first.argb(), colours.second.argb())
                if (ratio < minimum) "$name ${"%.2f".format(ratio)} < $minimum" else null
            }
            assertEquals("dark=$dark: Material pairs below WCAG AA", emptyList<String>(), failures)
        }
    }

    @Test fun vendoredJetBrainsMonoSubsetMeetsBudgetAndFormat() {
        val candidates = listOf(
            File("src/main/res/font"),
            File("app/src/main/res/font"),
            File("android/app/src/main/res/font"),
        )
        val fontDir = candidates.firstOrNull { it.isDirectory }
            ?: throw AssertionError("Could not locate res/font from ${File(".").absolutePath}")
        val files = listOf(
            File(fontDir, "jetbrains_mono_medium.ttf"),
            File(fontDir, "jetbrains_mono_semibold.ttf"),
        )
        var totalBytes = 0L
        for (file in files) {
            assertTrue("Missing font ${file.path}", file.isFile)
            val header = file.readBytes().take(4)
            assertEquals(
                "Invalid TrueType sfnt header for ${file.name}",
                listOf<Byte>(0x00, 0x01, 0x00, 0x00),
                header,
            )
            totalBytes += file.length()
        }
        assertTrue("Combined font size $totalBytes exceeds 300 KB", totalBytes <= 300 * 1024)
        val appDir = fontDir.parentFile?.parentFile?.parentFile?.parentFile
        assertTrue("Missing OFL license", File(appDir, "LICENSE-JetBrains-Mono.txt").isFile)
    }
}
