package dev.orcaxr.nativeapp.shell

import androidx.compose.ui.unit.LayoutDirection
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowLayoutInfo
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/** Debug-only override applied at `StudioShell` root for deterministic instrumented posture tests. */
data class FoldPostureOverride(
    val posture: FoldingPosture? = null,
    val windowWidthDp: Int? = null,
    val windowHeightDp: Int? = null,
    val leftInsetDp: Int? = null,
    val rightInsetDp: Int? = null,
    val topInsetDp: Int? = null,
    val bottomInsetDp: Int? = null,
    val imeVisible: Boolean? = null,
    val fontScale: Float? = null,
    val layoutDirection: LayoutDirection? = null,
    val localeTag: String? = null,
)

/**
 * Debug implementation of `FoldPostureSource` exposing a test-driven [override] flow
 * without requiring `BuildConfig.DEBUG` or extra Gradle dependencies.
 */
object FoldPostureSource {
    private val _override = MutableStateFlow<FoldPostureOverride?>(null)
    val override: StateFlow<FoldPostureOverride?> = _override.asStateFlow()

    fun setOverride(value: FoldPostureOverride?) {
        _override.value = value
    }

    fun clear() {
        _override.value = null
    }

    fun resolvePosture(windowLayoutInfo: WindowLayoutInfo?, density: Float): FoldingPosture {
        _override.value?.posture?.let { return it }
        return postureFromWindowLayout(windowLayoutInfo, density)
    }
}

internal fun postureFromWindowLayout(windowLayoutInfo: WindowLayoutInfo?, density: Float): FoldingPosture {
    val features = windowLayoutInfo?.displayFeatures?.filterIsInstance<FoldingFeature>().orEmpty()
    val separating = features.firstOrNull { it.isSeparating }
    if (separating != null) {
        val bounds = separating.bounds
        val safeDensity = if (density > 0f) density else 1f
        return when (separating.orientation) {
            FoldingFeature.Orientation.VERTICAL -> FoldingPosture.BookHorizontalSplit(
                hingeLeftDp = (bounds.left / safeDensity).toInt(),
                hingeRightDp = (bounds.right / safeDensity).toInt(),
            )
            FoldingFeature.Orientation.HORIZONTAL -> FoldingPosture.TabletopVerticalSplit(
                hingeTopDp = (bounds.top / safeDensity).toInt(),
                hingeBottomDp = (bounds.bottom / safeDensity).toInt(),
            )
            else -> FoldingPosture.FlatUnfolded
        }
    }
    return if (features.any { it.state == FoldingFeature.State.FLAT }) {
        FoldingPosture.FlatUnfolded
    } else {
        FoldingPosture.Flat
    }
}
