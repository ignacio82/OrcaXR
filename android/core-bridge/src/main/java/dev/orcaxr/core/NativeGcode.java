package dev.orcaxr.core;

import java.nio.ByteBuffer;

final class NativeGcode {
    static { System.loadLibrary("orcaxr_android"); }
    private NativeGcode() {}
    static native long open(int version, int sourceUnits, String options);
    static native void append(long handle, int offset, char[] units);
    static native String seal(long handle);
    static native String page(long handle, int start, int count);
    static native String textWindow(long handle, double from, double count);
    static native String textSearch(long handle, char[] query, int limit);
    static native String summary(long handle);
    static native String waveScan(long handle);
    static native int prepare(long handle, int first, int last);
    static native int prepareView(long handle, String request);
    static native void copy(long handle, ByteBuffer target);
    static native void close(long handle);
    static native char[] decodeUtf8(byte[] bytes);
    // File → Export Toolpaths as OBJ… of the sealed source, streamed to the sink; its length in bytes.
    static native long toolpathObj(long handle, ProjectJsonSink sink);
    // What the status line says of a finished slice and the engine's totals in it, streamed through (SliceStatusTally).
    static native long tallyOpen();
    static native void tallyPush(long handle, byte[] bytes, int length);
    static native String tallyFigures(long handle);
    static native String tallySummary(long handle);
    static native void tallyClose(long handle);
    // Where a G-code's thumbnail blocks go, found as it streams through (GcodeThumbnails).
    static native long anchorOpen();
    static native void anchorPush(long handle, byte[] bytes, int length);
    static native long anchorFinish(long handle, int blocks);
    static native void anchorClose(long handle);
    // Standalone streaming UTF-8 causal 2.5D & 3-bucket macro verifier for Short Prime Tower.
    static native long shortTowerVerifyOpen(String envelopeJson);
    static native void shortTowerVerifyPush(long handle, byte[] bytes, int length);
    static native String shortTowerVerifyFinish(long handle);
    static native void shortTowerVerifyCancel(long handle);
    static native void shortTowerVerifyClose(long handle);
    // LivePrintPlan (Wave 2) and unified Live Twin handle pool.
    static native long twinPlanOpen(long fileSize);
    static native void twinPlanPush(long handle, byte[] bytes, int length);
    static native String twinPlanFinish(long handle);
    static native String twinPlanQueryLive(long handle, long filePosition, double printDurationS, double progress, double speedFactor, String activeToolMapJson);
    static native int twinPlanLayerAtFilament(long handle, double filamentUsedMm);
    static native void twinPlanClose(long handle);
    // Live Twin session & OXTW v1 packet staging (Wave 4).
    static native long twinSessionOpen(long planHandle, String paletteJson);
    static native void twinSessionSetPalette(long handle, String paletteJson);
    static native int twinPrepareGhost(long handle, int maxVerts);
    static native int twinPrepareExcludePrisms(long handle);
    static native String twinSessionAdvance(long handle, String cursorJson);
    static native void twinSessionPushWindow(long handle, long startByte, byte[] chunk, int length);
    static native String twinSessionLayerCutoff(long handle, int targetLayer);
    static native int twinPrepareRibbonChunk(long handle, int chunkId);
    static native int twinCopyPacket(long handle, ByteBuffer outBuf);
    static native int twinPickPrism(long handle, float[] rayOrigin, float[] rayDir);
    static native void twinSessionClose(long handle);
    // Streaming offline ribbon exporter for growth video export (Wave 5).
    static native long twinExportOpen(String paletteJson, int maxSegments);
    static native void twinExportPush(long handle, byte[] bytes, int length);
    static native int twinExportFinish(long handle);
    static native int twinExportPrepareChunk(long handle, int chunkIndex);
    static native void twinExportClose(long handle);
}
