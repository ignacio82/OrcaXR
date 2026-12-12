package dev.orcaxr.nativeapp.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.res.ResourcesCompat
import dev.orcaxr.core.Diagnostics
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.exports.DiagnosticsLog
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The app's Material 3 studio theme, built from [OrcaTokens] (generated from
 * `web/src/ui/tokens.ts` by `tools/cross-platform/android-tokens.mjs`):
 * strictly monotonic opaque surface containers for 2D/foldables, 10-role type
 * ramp mapped onto Material 3's 15 typography slots, 1-to-1 shapes, and
 * offline tabular `JetBrains Mono` readouts.
 */
object OrcaThemes {
    private val monoProbed = AtomicBoolean(false)
    @Volatile
    private var monoAvailable: Boolean = true

    /** Bundled static `JetBrains Mono` subset (weights 500 and 600, `<= 300 KB`). */
    val jetBrainsMonoFamily: FontFamily = FontFamily(
        Font(R.font.jetbrains_mono_medium, FontWeight.Medium),
        Font(R.font.jetbrains_mono_semibold, FontWeight.SemiBold),
    )

    internal fun activeMonoFamily(): FontFamily =
        if (monoAvailable) jetBrainsMonoFamily else FontFamily.Monospace

    /** One-shot startup probe ensuring bundled TTFs load on Android; falls back cleanly with redacted log. */
    fun ensureMonoFontProbe(context: android.content.Context) {
        if (!monoProbed.compareAndSet(false, true)) return
        val ok = try {
            ResourcesCompat.getFont(context, R.font.jetbrains_mono_medium) != null &&
                ResourcesCompat.getFont(context, R.font.jetbrains_mono_semibold) != null
        } catch (_: Throwable) {
            false
        }
        if (!ok) {
            monoAvailable = false
            DiagnosticsLog.record(Diagnostics.Level.WARNING, "theme", "jetbrains_mono font fallback to system monospace")
        }
    }

    /** The theme's tokens. */
    fun tokens(dark: Boolean): OrcaThemeTokens = if (dark) OrcaTokens.dark else OrcaTokens.light

    /**
     * Strictly monotonic Material 3 ColorScheme:
     * - Dark (`studioDark`): `surfaceContainerLowest..Highest` ascends in luminance
     *   (`bgSunken < bgChrome < bgCard < bgElevated < surface`), `surfaceBright = surface`, `surfaceDim = bg`.
     * - Light (`studioLight`): `surfaceContainerLowest..Highest` descends in luminance
     *   (`bgCard > bgChrome > bgSunken > bgElevated > surface`), `surfaceBright = bgCard`, `surfaceDim = surface`.
     */
    fun colorScheme(dark: Boolean): ColorScheme {
        val c = tokens(dark).color
        val inversePrimary = if (dark) OrcaTokens.light.color.accent2 else OrcaTokens.dark.color.accentSoft
        return if (dark) {
            darkColorScheme().copy(
                primary = Color(c.accent), onPrimary = Color(c.onAccent),
                primaryContainer = Color(c.selection), onPrimaryContainer = Color(c.text), inversePrimary = Color(inversePrimary),
                secondary = Color(c.accent2), onSecondary = Color(c.onAccent),
                secondaryContainer = Color(c.selection), onSecondaryContainer = Color(c.text),
                tertiary = Color(c.warn), onTertiary = Color(c.onAccent),
                tertiaryContainer = Color(c.warnSurface), onTertiaryContainer = Color(c.text),
                background = Color(c.bg), onBackground = Color(c.text), surface = Color(c.bg), onSurface = Color(c.text),
                surfaceVariant = Color(c.surface), onSurfaceVariant = Color(c.textMuted), surfaceTint = Color(c.accent),
                inverseSurface = Color(c.text), inverseOnSurface = Color(c.bgCard),
                error = Color(c.danger), onError = Color(c.onAccent), errorContainer = Color(c.dangerSurface), onErrorContainer = Color(c.text),
                outline = Color(c.strokeStrong), outlineVariant = Color(c.stroke), scrim = Color.Black,
                surfaceBright = Color(c.surface), surfaceDim = Color(c.bg),
                surfaceContainerLowest = Color(c.bgSunken),
                surfaceContainerLow = Color(c.bgChrome),
                surfaceContainer = Color(c.bgCard),
                surfaceContainerHigh = Color(c.bgElevated),
                surfaceContainerHighest = Color(c.surface),
            )
        } else {
            lightColorScheme().copy(
                primary = Color(c.accent), onPrimary = Color(c.onAccent),
                primaryContainer = Color(c.selection), onPrimaryContainer = Color(c.text), inversePrimary = Color(inversePrimary),
                secondary = Color(c.accent2), onSecondary = Color(c.onAccent),
                secondaryContainer = Color(c.selection), onSecondaryContainer = Color(c.text),
                tertiary = Color(c.warn), onTertiary = Color(c.onAccent),
                tertiaryContainer = Color(c.warnSurface), onTertiaryContainer = Color(c.text),
                background = Color(c.bg), onBackground = Color(c.text), surface = Color(c.bg), onSurface = Color(c.text),
                surfaceVariant = Color(c.surface), onSurfaceVariant = Color(c.textMuted), surfaceTint = Color(c.accent),
                inverseSurface = Color(c.text), inverseOnSurface = Color(c.bgCard),
                error = Color(c.danger), onError = Color(c.onAccent), errorContainer = Color(c.dangerSurface), onErrorContainer = Color(c.text),
                outline = Color(c.strokeStrong), outlineVariant = Color(c.stroke), scrim = Color.Black,
                surfaceBright = Color(c.bgCard), surfaceDim = Color(c.surface),
                surfaceContainerLowest = Color(c.bgCard),
                surfaceContainerLow = Color(c.bgChrome),
                surfaceContainer = Color(c.bgSunken),
                surfaceContainerHigh = Color(c.bgElevated),
                surfaceContainerHighest = Color(c.surface),
            )
        }
    }

    /** A studio text role as a Compose style: size, weight, line height, and sans or bundled mono family. */
    fun style(role: OrcaTextRole): TextStyle = TextStyle(
        fontFamily = if (role.mono) activeMonoFamily() else family(OrcaTokens.sans),
        fontWeight = FontWeight(role.weight),
        fontSize = role.sizeSp.sp,
        lineHeight = role.lineHeightSp?.sp ?: TextStyle.Default.lineHeight,
        letterSpacing = 0.sp,
    )

    private fun family(family: OrcaFamily): FontFamily = when (family) {
        OrcaFamily.SANS -> FontFamily.SansSerif
        OrcaFamily.MONO -> activeMonoFamily()
        OrcaFamily.SERIF -> FontFamily.Serif
    }

    /** Tabular JetBrains Mono style for numeric inputs, telemetry strips, and layer scrubbers. */
    val numericStyle: TextStyle
        get() = TextStyle(
            fontFamily = activeMonoFamily(),
            fontWeight = FontWeight.Medium,
            fontSize = 13.sp,
            lineHeight = 18.sp,
            letterSpacing = 0.sp,
            fontFeatureSettings = "tnum",
        )

    /** Section kicker / overline label style. */
    val kickerStyle: TextStyle = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 11.sp,
        lineHeight = 14.sp,
        letterSpacing = 0.4.sp,
    )

    /** Compact helper/badge label style. */
    val compactLabelStyle: TextStyle = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Medium,
        fontSize = 11.5.sp,
        lineHeight = 15.sp,
        letterSpacing = 0.sp,
    )

    /** Material 3's 15 typography slots mapped from the 10-role studio ramp. */
    val typography: Typography = OrcaTokens.type.let { t ->
        val title = style(t.pageTitle)
        Typography(
            displayLarge = title, displayMedium = title, displaySmall = title,
            headlineLarge = title, headlineMedium = title, headlineSmall = title, titleLarge = title,
            titleMedium = style(t.cardHeading), titleSmall = style(t.sectionHeading),
            bodyLarge = style(t.body), bodyMedium = style(t.body), bodySmall = style(t.note),
            labelLarge = style(t.button), labelMedium = style(t.fieldLabel), labelSmall = style(t.unit),
        )
    }

    /** Studio shapes mapped 1-to-1 to generated `OrcaTokens.RADIUS_*` (`4 / 6 / 10 / 12 / 12 dp`). */
    val shapes = Shapes(
        extraSmall = RoundedCornerShape(OrcaTokens.RADIUS_XS.dp),
        small = RoundedCornerShape(OrcaTokens.RADIUS_SM.dp),
        medium = RoundedCornerShape(OrcaTokens.RADIUS_MD.dp),
        large = RoundedCornerShape(OrcaTokens.RADIUS_LG.dp),
        extraLarge = RoundedCornerShape(OrcaTokens.RADIUS_XL.dp),
    )
}

/** The theme in force, with roles Material has no name for (chrome, viewport wash, plate). */
@Immutable
class OrcaThemeState(val dark: Boolean) {
    val tokens: OrcaThemeTokens = OrcaThemes.tokens(dark)

    val chrome: Color get() = Color(tokens.color.bgChrome)
    val viewportTop: Color get() = Color(tokens.viewportTop)
    val viewportBottom: Color get() = Color(tokens.viewportBottom)
}

val LocalOrcaTheme = staticCompositionLocalOf { OrcaThemeState(dark = false) }

/** Puts the studio light or [dark] theme in force for [content]. */
@Composable
fun OrcaTheme(dark: Boolean, content: @Composable () -> Unit) {
    val context = LocalContext.current
    LaunchedEffect(Unit) { OrcaThemes.ensureMonoFontProbe(context) }
    val scheme = remember(dark) { OrcaThemes.colorScheme(dark) }
    val state = remember(dark) { OrcaThemeState(dark) }
    MaterialTheme(colorScheme = scheme, shapes = OrcaThemes.shapes, typography = OrcaThemes.typography) {
        CompositionLocalProvider(LocalOrcaTheme provides state, content = content)
    }
}
