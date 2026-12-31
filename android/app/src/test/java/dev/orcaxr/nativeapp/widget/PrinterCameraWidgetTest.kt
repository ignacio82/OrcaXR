package dev.orcaxr.nativeapp.widget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PrinterCameraWidgetTest {
    @Test
    fun baseUrlNormalizesPlainHostIpv6AndExplicitSchemes() {
        assertEquals("http://192.168.1.228:7125", PrinterCameraWidgetFetcher.baseUrl("192.168.1.228", 7125))
        assertEquals("http://[fe80::1]:7125", PrinterCameraWidgetFetcher.baseUrl("fe80::1", 7125))
        assertEquals("https://printer.local", PrinterCameraWidgetFetcher.baseUrl("https://printer.local/", 7125))
    }

    @Test
    fun widgetBitmapBoundsStayUnderOneMiBBinderLimit() {
        // 640 * 480 * 2 bytes (RGB_565) = 614,400 bytes (600 KiB), leaving > 400 KiB headroom under 1 MiB Binder IPC.
        val maxRawBytes = PrinterCameraWidgetFetcher.MAX_IMAGE_WIDTH * PrinterCameraWidgetFetcher.MAX_IMAGE_HEIGHT * 2
        assertEquals(640, PrinterCameraWidgetFetcher.MAX_IMAGE_WIDTH)
        assertEquals(480, PrinterCameraWidgetFetcher.MAX_IMAGE_HEIGHT)
        assertTrue("RGB_565 widget bitmap must remain well below 1 MiB Binder cap", maxRawBytes <= 614_400)
    }
}
