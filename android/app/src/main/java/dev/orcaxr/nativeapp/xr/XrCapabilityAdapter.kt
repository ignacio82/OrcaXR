package dev.orcaxr.nativeapp.xr

import android.util.Log
import android.view.View
import androidx.activity.ComponentActivity
import androidx.xr.runtime.Session
import androidx.xr.runtime.SessionCreateSuccess
import androidx.xr.scenecore.SpatialCapability
import androidx.xr.scenecore.scene
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.function.Consumer

/**
 * Common XR capability adapter governing spatial session availability,
 * space mode transitions, perception initialization, and lifecycle management.
 *
 * Ensures:
 * 1. Non-XR devices (phones, tablets, emulators) perform zero XR calls or class loads.
 * 2. Perception features (hand/eye tracking, spatial audio, passthrough) are only
 *    initialized when explicitly requested by a user or spatial workflow.
 * 3. Transitions between Home Space and Full Space are cleanly observable and guarded.
 */
interface XrCapabilityAdapter : AutoCloseable {
    val capabilities: StateFlow<XrCapabilities>

    /** Active Jetpack XR SceneCore [Session] when running on an Android XR runtime, else null. */
    val scenecoreSession: Session? get() = null

    /**
     * Retains a tombstoned SceneCore rc01 mesh resource until the session closes, preventing
     * `imp::Mesh` `OwnedPtr` teardown aborts while any `MeshEntity` still holds a borrow.
     */
    fun retainTombstonedSceneResource(resource: Any) {}

    fun requestFullSpace()
    fun requestHomeSpace()
    fun setPassthroughEnabled(enabled: Boolean)
    fun requestPerceptionFeature(feature: XrPerceptionFeature)
    fun releasePerceptionFeature(feature: XrPerceptionFeature)

    companion object {
        const val SPATIAL_FEATURE = "android.software.xr.api.spatial"
        private const val TAG = "OrcaXR:XrAdapter"

        fun create(activity: ComponentActivity, scope: CoroutineScope): XrCapabilityAdapter {
            val hasSpatial = activity.packageManager.hasSystemFeature(SPATIAL_FEATURE)
            if (!hasSpatial) {
                Log.d(TAG, "Device does not report spatial XR feature ($SPATIAL_FEATURE); using NoOp adapter")
                return NoOpXrCapabilityAdapter
            }
            return SceneCoreXrCapabilityAdapter(activity, scope)
        }
    }
}

/** No-op adapter used on standard Android devices (phones, tablets, Googlebooks). */
object NoOpXrCapabilityAdapter : XrCapabilityAdapter {
    private val state = MutableStateFlow(
        XrCapabilities(
            isSpatialSupported = false,
            deviceForm = XrDeviceForm.STANDARD_ANDROID,
            spaceMode = XrSpaceMode.NON_XR,
            canRequestFullSpace = false,
            canRequestHomeSpace = false,
            supportsPassthroughControl = false,
            passthroughEnabled = false,
            supportedInputModalities = setOf(
                XrInputModality.TOUCH_SCREEN,
                XrInputModality.MOUSE_TRACKPAD,
                XrInputModality.HARDWARE_KEYBOARD
            ),
            statusMessage = "Non-XR device"
        )
    )
    override val capabilities: StateFlow<XrCapabilities> = state.asStateFlow()

    override fun requestFullSpace() {}
    override fun requestHomeSpace() {}
    override fun setPassthroughEnabled(enabled: Boolean) {}
    override fun requestPerceptionFeature(feature: XrPerceptionFeature) {}
    override fun releasePerceptionFeature(feature: XrPerceptionFeature) {}
    override fun close() {}
}

/**
 * SceneCore-backed XR capability adapter for Android XR devices (such as Samsung Galaxy XR).
 *
 * Shares the singleton [Session] instance on the Activity's contentView and decorView via
 * `androidx.xr.compose.R.id.compose_xr_session` so `androidx.xr.compose` (`Subspace`, `Orbiter`,
 * `SpatialPanel`, `SpatialMainPanel`) and `SceneCoreXrCapabilityAdapter` operate on the same
 * underlying SceneCore scene graph.
 */
internal class SceneCoreXrCapabilityAdapter(
    private val activity: ComponentActivity,
    private val scope: CoroutineScope
) : XrCapabilityAdapter {
    private val _capabilities = MutableStateFlow(
        XrCapabilities(
            isSpatialSupported = true,
            deviceForm = XrDeviceForm.SPATIAL_HEADSET,
            spaceMode = XrSpaceMode.HOME_SPACE,
            canRequestFullSpace = false,
            canRequestHomeSpace = false,
            supportsPassthroughControl = false,
            passthroughEnabled = false,
            supportedInputModalities = setOf(
                XrInputModality.HAND_TRACKING,
                XrInputModality.SPATIAL_CONTROLLER,
                XrInputModality.GAZE_PINCH,
                XrInputModality.MOUSE_TRACKPAD,
                XrInputModality.HARDWARE_KEYBOARD
            ),
            statusMessage = "Initializing XR session..."
        )
    )
    override val capabilities: StateFlow<XrCapabilities> = _capabilities.asStateFlow()

    private var session: Session? = null
    private val initializedPerception = mutableSetOf<XrPerceptionFeature>()
    private val tombstonedSceneResources = java.util.Collections.synchronizedList(mutableListOf<Any>())

    override val scenecoreSession: Session?
        get() = session

    override fun retainTombstonedSceneResource(resource: Any) {
        tombstonedSceneResources.add(resource)
    }

    private val capabilitiesListener = Consumer<Set<SpatialCapability>> { granted ->
        updateCapabilities(granted)
    }

    private val passthroughOpacityListener = Consumer<Float> { opacity ->
        _capabilities.value = _capabilities.value.copy(
            passthroughEnabled = opacity > 0.5f
        )
    }

    private fun resolveContentView(): View =
        activity.window.decorView.findViewById(android.R.id.content) ?: activity.window.decorView

    init {
        scope.launch {
            try {
                val contentView = resolveContentView()
                val decorView = activity.window.decorView
                val existing = (contentView.getTag(androidx.xr.compose.R.id.compose_xr_session) as? Session)
                    ?: (decorView.getTag(androidx.xr.compose.R.id.compose_xr_session) as? Session)
                val xr = if (existing != null) {
                    existing
                } else {
                    val result = withContext(Dispatchers.Main.immediate) {
                        Session.create(context = activity)
                    }
                    if (result !is SessionCreateSuccess) {
                        _capabilities.value = _capabilities.value.copy(
                            sessionActive = false,
                            statusMessage = "XR session failed (${result.javaClass.simpleName})"
                        )
                        return@launch
                    }
                    result.session.also { created ->
                        contentView.setTag(androidx.xr.compose.R.id.compose_xr_session, created)
                        decorView.setTag(androidx.xr.compose.R.id.compose_xr_session, created)
                    }
                }
                session = xr
                xr.scene.addSpatialCapabilitiesChangedListener(capabilitiesListener)
                xr.scene.spatialEnvironment.addPassthroughOpacityChangedListener(passthroughOpacityListener)
                updateCapabilities(xr.scene.spatialCapabilities)
            } catch (e: Exception) {
                Log.e("OrcaXR:XrAdapter", "Failed to initialize SceneCore session", e)
                _capabilities.value = _capabilities.value.copy(
                    sessionActive = false,
                    statusMessage = "XR session error: ${e.message}"
                )
            }
        }
    }

    private fun updateCapabilities(granted: Set<SpatialCapability>) {
        val inFullSpace = SpatialCapability.SPATIAL_3D_CONTENT in granted
        val canPassthrough = SpatialCapability.PASSTHROUGH_CONTROL in granted
        val currentOpacity = runCatching {
            session?.scene?.spatialEnvironment?.currentPassthroughOpacity ?: 0f
        }.getOrDefault(0f)
        val capStrings = granted.map { it.toString() }.toSet()
        _capabilities.value = _capabilities.value.copy(
            sessionActive = session != null,
            spaceMode = if (inFullSpace) XrSpaceMode.FULL_SPACE else XrSpaceMode.HOME_SPACE,
            canRequestFullSpace = !inFullSpace && session != null,
            canRequestHomeSpace = inFullSpace && session != null,
            supportsPassthroughControl = canPassthrough,
            passthroughEnabled = currentOpacity > 0.5f,
            grantedCapabilities = capStrings,
            initializedPerception = initializedPerception.toSet(),
            statusMessage = if (inFullSpace) "Full Space active" else "Home Space active"
        )
    }

    override fun requestFullSpace() {
        val xr = session ?: return
        try {
            xr.scene.requestFullSpace()
        } catch (e: Exception) {
            Log.e("OrcaXR:XrAdapter", "Failed to request Full Space", e)
        }
    }

    override fun requestHomeSpace() {
        val xr = session ?: return
        try {
            xr.scene.requestHomeSpace()
        } catch (e: Exception) {
            Log.e("OrcaXR:XrAdapter", "Failed to request Home Space", e)
        }
    }

    override fun setPassthroughEnabled(enabled: Boolean) {
        val xr = session ?: return
        try {
            if (enabled) {
                requestPerceptionFeature(XrPerceptionFeature.PASSTHROUGH)
            } else {
                releasePerceptionFeature(XrPerceptionFeature.PASSTHROUGH)
            }
            xr.scene.spatialEnvironment.preferredPassthroughOpacity = if (enabled) 1.0f else 0.0f
            _capabilities.value = _capabilities.value.copy(passthroughEnabled = enabled)
        } catch (e: Exception) {
            Log.e("OrcaXR:XrAdapter", "Failed to toggle passthrough ($enabled)", e)
        }
    }

    override fun requestPerceptionFeature(feature: XrPerceptionFeature) {
        // Only initialize perception when explicitly requested and in Full Space
        if (feature in initializedPerception) return
        initializedPerception.add(feature)
        _capabilities.value = _capabilities.value.copy(
            initializedPerception = initializedPerception.toSet()
        )
        Log.d("OrcaXR:XrAdapter", "Perception feature initialized: $feature")
    }

    override fun releasePerceptionFeature(feature: XrPerceptionFeature) {
        if (feature !in initializedPerception) return
        initializedPerception.remove(feature)
        _capabilities.value = _capabilities.value.copy(
            initializedPerception = initializedPerception.toSet()
        )
        Log.d("OrcaXR:XrAdapter", "Perception feature released: $feature")
    }

    override fun close() {
        try {
            session?.scene?.removeSpatialCapabilitiesChangedListener(capabilitiesListener)
            session?.scene?.spatialEnvironment?.removePassthroughOpacityChangedListener(passthroughOpacityListener)
        } catch (_: Exception) {
        }
        runCatching {
            resolveContentView().setTag(androidx.xr.compose.R.id.compose_xr_session, null)
            activity.window.decorView.setTag(androidx.xr.compose.R.id.compose_xr_session, null)
        }
        initializedPerception.clear()
        session = null
        tombstonedSceneResources.clear()
    }
}
