import assert from 'node:assert/strict';
import { decodeWaveScanReport, scanWaveOverhangGcodeTs } from '../waveGcodeScan';

let passed = 0;
function test(name: string, fn: () => void): void {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

test('non-wave G-code exits inactive via trailer check', () => {
  const report = scanWaveOverhangGcodeTs(';LAYER_CHANGE\n;Z:0.2\nG1 X10 Y10 E1.0\n; wave_overhangs = 0\n');
  assert.equal(report.active, false);
  assert.equal(report.waveBlockCount, 0);
});

test('debug markers disabled reports debugMarkersDisabled without false zero-wave warning', () => {
  const report = scanWaveOverhangGcodeTs(
    ';LAYER_CHANGE\n;Z:8.2\nG1 X10 Y10 E1.0\n; wave_overhangs = 1\n; wave_overhang_debug_gcode = 0\n',
  );
  assert.equal(report.active, true);
  assert.equal(report.debugMarkersDisabled, true);
  assert.equal(report.waveBlockCount, 0);
});

test('tracks M82/M83/G92 E, XY motion, CHANGE_LAYER, and ignores pure unretracts', () => {
  const gcode = [
    'M82',
    ';LAYER_CHANGE',
    ';Z:0.2',
    'G92 E0',
    'G1 X0 Y0 E0',
    '; CHANGE_LAYER',
    ';Z:8.2',
    '; WAVE_OVERHANG_START',
    'G0 X5 Y5',
    'G1 E1.0',
    '; WAVE_OVERHANG_END',
    '; WAVE_OVERHANG_START',
    'G1 X15 Y5 E2.5 F120',
    '; WAVE_OVERHANG_END',
    'M83',
    ';LAYER_CHANGE',
    ';Z:8.4',
    '; WAVE_OVERHANG_START',
    'G1 X20 Y5 E0.4 F120',
    '; WAVE_OVERHANG_END',
    '; wave_overhangs = 1',
    '; wave_overhang_debug_gcode = 1',
  ].join('\n');
  const report = scanWaveOverhangGcodeTs(gcode);
  assert.equal(report.active, true);
  assert.equal(report.debugMarkersDisabled, false);
  assert.equal(report.waveBlockCount, 2);
  assert.equal(report.waveLayerCount, 2);
  assert.equal(report.firstWaveLayer, 2);
  assert.equal(report.lastWaveLayer, 3);
  assert.equal(report.minWaveZMm, 8.2);
  assert.equal(report.maxWaveZMm, 8.4);
});

test('decodeWaveScanReport parses Rust camelCase JSON cleanly', () => {
  const parsed = decodeWaveScanReport(
    JSON.stringify({
      active: true,
      debugMarkersDisabled: false,
      waveBlockCount: 4,
      waveLayerCount: 2,
      firstWaveLayer: 41,
      lastWaveLayer: 42,
      minWaveZMm: 8.2,
      maxWaveZMm: 8.4,
    }),
  );
  assert.equal(parsed.waveBlockCount, 4);
  assert.equal(parsed.firstWaveLayer, 41);
  assert.equal(parsed.maxWaveZMm, 8.4);
});

console.log(`${passed} wave G-code scan checks passed`);
