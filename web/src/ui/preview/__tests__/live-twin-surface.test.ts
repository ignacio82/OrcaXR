import assert from 'node:assert/strict';
import {
  decodeRibbonColorLinearRgba,
  LiveTwinExclusionMask,
  maskGhostLineIndices,
  maskRibbonChunkIndices,
  printerMmToWorld,
  SRGB_U8_TO_LINEAR_LUT,
  WebMotionTimeline,
  worldRayToPrinterMm,
} from '../LiveTwinSurface';
import { LIVE_TWIN_STRIDE } from '../../../../../contracts/generated/live-twin-layout';

let passed = 0;
function test(name: string, fn: () => void): void {
  fn();
  console.log(`  ✓ ${name}`);
  passed += 1;
}

test('bed-centered coordinate transform and inverse pick ray round-trip exactly', () => {
  const [wx, wy, wz] = printerMmToWorld(185, 115, 20, 135, 135, 1.0);
  assert.ok(Math.abs(wx - 0.05) < 1e-6);
  assert.ok(Math.abs(wy - 0.02) < 1e-6);
  assert.ok(Math.abs(wz - 0.02) < 1e-6);

  const { originMm, dirMm } = worldRayToPrinterMm([0.05, 0.1, 0.02], [0, -1, 0], 135, 135, 1.0);
  assert.ok(Math.abs(originMm[0] - 185) < 1e-4);
  assert.ok(Math.abs(originMm[1] - 115) < 1e-4);
  assert.ok(Math.abs(originMm[2] - 100) < 1e-4);
  assert.deepEqual(dirMm, [0, 0, -1]);
});

test('256-entry sRGB -> linear LUT decodes mid-grey accurately and forces alpha = 1.0 for WebXR', () => {
  assert.equal(SRGB_U8_TO_LINEAR_LUT.length, 256);
  assert.equal(SRGB_U8_TO_LINEAR_LUT[0], 0);
  assert.ok(Math.abs(SRGB_U8_TO_LINEAR_LUT[255] - 1) < 1e-6);
  assert.ok(SRGB_U8_TO_LINEAR_LUT[128] > 0.21 && SRGB_U8_TO_LINEAR_LUT[128] < 0.22);

  const out = new Float32Array(4);
  decodeRibbonColorLinearRgba(128, 255, 0, out, 0);
  assert.equal(out[3], 1.0, 'alpha must be forced to 1.0 (255) for WebXR passthrough safety');
  assert.ok(out[1] > 0.99);
  assert.equal(out[2], 0);
});

test('Uint32Array(4) 128-bit exclusion mask preserves already-printed ribbons and masks ghost above stopLayer', () => {
  const mask = new LiveTwinExclusionMask();
  mask.setExcluded(1, true, 2);
  mask.setExcluded(70, true, 0);
  assert.equal(mask.isExcluded(1), true);
  assert.equal(mask.isExcluded(70), true);
  assert.equal(mask.isExcluded(0), false);
  assert.equal(mask.hasUnknownStopLayer(), true);

  const stride = LIVE_TWIN_STRIDE.ribbonIndicesPerSegment;
  const origRibbon = new Uint16Array(3 * stride);
  for (let i = 0; i < origRibbon.length; i += 1) origRibbon[i] = i + 1;
  const outRibbon = new Uint16Array(origRibbon.length);
  maskRibbonChunkIndices(origRibbon, new Uint8Array([1, 1, 70]), new Uint32Array([2, 3, 5]), mask, outRibbon);
  assert.equal(outRibbon[0], 1, 'layer <= stopLayer remains visible');
  for (let i = stride; i < 2 * stride; i += 1) {
    assert.equal(outRibbon[i], 0, 'layer > stopLayer becomes degenerate (0,0,0)');
  }
  assert.equal(outRibbon[2 * stride], 2 * stride + 1, 'unknown stopLayer keeps printed ribbons intact');

  const origGhost = new Uint32Array([0, 1, 2, 3, 4, 5]);
  const outGhost = new Uint32Array(6);
  maskGhostLineIndices(
    origGhost,
    new Uint8Array([1, 1, 1, 1, 70, 70]),
    new Float32Array([0.4, 0.4, 0.6, 0.6, 0.2, 0.2]),
    [0.2, 0.4, 0.6],
    mask,
    outGhost,
  );
  assert.deepEqual([...outGhost], [0, 1, 0, 0, 0, 0]);
});

test('WebMotionTimeline stays monotonic across transient jitter and clamps on pause/reboot', () => {
  const tl = new WebMotionTimeline();
  const pos: [number, number, number] = [0, 0, 0];
  assert.equal(tl.sample(pos, 10), false);

  tl.push({ eventtime: 100, state: 'printing', liveLayer: 1, activePhysicalHead: 0, arcPoints: [[0, 0, 0.2, 0]] }, 10);
  tl.push(
    {
      eventtime: 101,
      state: 'printing',
      liveLayer: 1,
      activePhysicalHead: 0,
      arcPoints: [
        [0, 0, 0.2, 0],
        [10, 0, 0.2, 10],
      ],
    },
    11,
  );
  assert.equal(tl.sample(pos, 10.9), true);
  assert.ok(Math.abs(pos[0] - 5) < 0.25);

  const prevX = pos[0];
  for (let i = 1; i <= 5; i += 1) {
    tl.push(
      {
        eventtime: 101 + i * 0.1,
        state: 'printing',
        liveLayer: 1,
        activePhysicalHead: 0,
        arcPoints: [[10 + i, 0, 0.2, 10 + i]],
      },
      15 + i * 0.25,
    );
    tl.sample(pos, 15 + i * 0.25);
    assert.ok(pos[0] >= prevX - 1e-4, 'transient lag must never rewind nozzle');
  }

  tl.push({ eventtime: 103, state: 'paused', liveLayer: 1, activePhysicalHead: 0, arcPoints: [[15, 0, 0.2, 15]] }, 20);
  tl.sample(pos, 25);
  assert.equal(pos[0], 15);
});

console.log(`\nLive Twin surface & MotionTimeline: ${passed} tests passed.`);
