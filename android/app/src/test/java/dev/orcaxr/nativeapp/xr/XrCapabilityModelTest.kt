package dev.orcaxr.nativeapp.xr

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class XrCapabilityModelTest {

    @Test
    fun defaultXrCapabilitiesAreSafeForNonXr() {
        val defaultCaps = XrCapabilities()
        assertFalse(defaultCaps.isSpatialSupported)
        assertEquals(XrDeviceForm.STANDARD_ANDROID, defaultCaps.deviceForm)
        assertEquals(XrSpaceMode.NON_XR, defaultCaps.spaceMode)
        assertFalse(defaultCaps.canRequestFullSpace)
        assertFalse(defaultCaps.canRequestHomeSpace)
        assertFalse(defaultCaps.supportsPassthroughControl)
        assertFalse(defaultCaps.passthroughEnabled)
        assertFalse(defaultCaps.sessionActive)
    }

    @Test
    fun noOpXrCapabilityAdapterIsIdempotentAndSafe() {
        val adapter = NoOpXrCapabilityAdapter
        val initial = adapter.capabilities.value
        assertFalse(initial.isSpatialSupported)
        assertEquals(XrSpaceMode.NON_XR, initial.spaceMode)
        assertFalse(initial.supportsPassthroughControl)
        assertFalse(initial.passthroughEnabled)
        assertTrue(XrInputModality.TOUCH_SCREEN in initial.supportedInputModalities)

        adapter.requestFullSpace()
        adapter.requestHomeSpace()
        adapter.setPassthroughEnabled(true)
        adapter.requestPerceptionFeature(XrPerceptionFeature.PASSTHROUGH)
        adapter.releasePerceptionFeature(XrPerceptionFeature.PASSTHROUGH)
        adapter.close()

        val after = adapter.capabilities.value
        assertEquals(initial, after)
    }

    @Test
    fun passthroughAndSpaceModeCopyTransitionsPreserveImmutability() {
        val homeCaps = XrCapabilities(
            isSpatialSupported = true,
            deviceForm = XrDeviceForm.SPATIAL_HEADSET,
            spaceMode = XrSpaceMode.HOME_SPACE,
            canRequestFullSpace = true,
            canRequestHomeSpace = false,
            supportsPassthroughControl = false,
            passthroughEnabled = false,
            sessionActive = true
        )
        val fullSpaceCaps = homeCaps.copy(
            spaceMode = XrSpaceMode.FULL_SPACE,
            canRequestFullSpace = false,
            canRequestHomeSpace = true,
            supportsPassthroughControl = true,
            passthroughEnabled = true
        )
        assertEquals(XrSpaceMode.FULL_SPACE, fullSpaceCaps.spaceMode)
        assertTrue(fullSpaceCaps.supportsPassthroughControl)
        assertTrue(fullSpaceCaps.passthroughEnabled)
        assertFalse(homeCaps.passthroughEnabled)
    }
}
