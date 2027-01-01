import test from 'node:test';
import assert from 'node:assert/strict';
import {
  growthExportFraction,
  negotiateVideoMime,
  selectWebExportSize,
  videoExtensionForMime,
  visibleIndicesPerExportChunk,
} from '../ToolpathVideoExport';
import { LIVE_TWIN_STRIDE } from '../../../../../contracts/generated/live-twin-layout';

void test('ToolpathVideoExport negotiates MP4 first then VP9/VP8 WebM with matching extension', () => {
  assert.equal(
    negotiateVideoMime((m) => m === 'video/mp4;codecs=avc1'),
    'video/mp4;codecs=avc1',
  );
  assert.equal(videoExtensionForMime('video/mp4;codecs=avc1'), 'mp4');
  assert.equal(
    negotiateVideoMime((m) => m === 'video/webm;codecs=vp9'),
    'video/webm;codecs=vp9',
  );
  assert.equal(videoExtensionForMime('video/webm;codecs=vp9'), 'webm');
  assert.equal(
    negotiateVideoMime(() => false),
    null,
  );
});

void test('ToolpathVideoExport selects 1072x1344 portrait preferred and falls back to 720x896 when GPU limit is smaller', () => {
  assert.deepEqual(selectWebExportSize(1072, 1344, 720, 896, 4096), [1072, 1344]);
  assert.deepEqual(selectWebExportSize(1072, 1344, 720, 896, 1024), [720, 896]);
});

void test('ToolpathVideoExport computes monotonic growth fractions and cumulative per-chunk draw ranges', () => {
  assert.equal(growthExportFraction(0, 30, 8), 0);
  assert.equal(growthExportFraction(120, 30, 8), 0.5);
  assert.equal(growthExportFraction(240, 30, 8), 1);
  assert.equal(growthExportFraction(299, 30, 8), 1);

  assert.deepEqual(visibleIndicesPerExportChunk([10, 20, 10], 0.5), [
    10 * LIVE_TWIN_STRIDE.ribbonIndicesPerSegment,
    10 * LIVE_TWIN_STRIDE.ribbonIndicesPerSegment,
    0,
  ]);
});
