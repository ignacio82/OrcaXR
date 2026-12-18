/**
 * Pure TypeScript Wave Overhangs G-code confirmation scanner (used only when
 * `?previewCore=typescript` disables the Rust `orcaxr-gcode` preview worker).
 * Mirrors `core/crates/orcaxr-gcode/src/wave_scan.rs`.
 */
export interface WaveScanReport {
  readonly active: boolean;
  readonly debugMarkersDisabled: boolean;
  readonly waveBlockCount: number;
  readonly waveLayerCount: number;
  readonly firstWaveLayer: number | null;
  readonly lastWaveLayer: number | null;
  readonly minWaveZMm: number | null;
  readonly maxWaveZMm: number | null;
}

export const INACTIVE_WAVE_SCAN: WaveScanReport = Object.freeze({
  active: false,
  debugMarkersDisabled: false,
  waveBlockCount: 0,
  waveLayerCount: 0,
  firstWaveLayer: null,
  lastWaveLayer: null,
  minWaveZMm: null,
  maxWaveZMm: null,
});

const TRAILER_CHARS = 65_536;

function parseTrailerBool(raw: string): boolean | undefined {
  const v = raw.trim().toLowerCase();
  if (v === '1' || v === 'true') return true;
  if (v === '0' || v === 'false') return false;
  return undefined;
}

function inspectTrailer(source: string): { waveEnabled: boolean; debugDisabled: boolean } {
  let start = Math.max(0, source.length - TRAILER_CHARS);
  if (start > 0) {
    const nl = source.indexOf('\n', start);
    start = nl >= 0 ? nl + 1 : source.length;
  }
  let waveEnabled = false;
  let debugDisabled = false;
  let pos = start;
  while (pos < source.length) {
    const nl = source.indexOf('\n', pos);
    const end = nl >= 0 ? nl : source.length;
    const line = source.slice(pos, end).trim();
    pos = nl >= 0 ? nl + 1 : source.length;
    if (!line.startsWith(';')) continue;
    const body = line.slice(1).trim();
    if (body.startsWith('wave_overhangs')) {
      const after = body.slice('wave_overhangs'.length).trim();
      if (after.startsWith('=')) {
        const b = parseTrailerBool(after.slice(1));
        if (b !== undefined) waveEnabled = b;
      }
    } else if (body.startsWith('wave_overhang_debug_gcode')) {
      const after = body.slice('wave_overhang_debug_gcode'.length).trim();
      if (after.startsWith('=')) {
        const b = parseTrailerBool(after.slice(1));
        if (b !== undefined) debugDisabled = !b;
      }
    }
  }
  return { waveEnabled, debugDisabled };
}

export function scanWaveOverhangGcodeTs(source: string): WaveScanReport {
  const { waveEnabled, debugDisabled } = inspectTrailer(source);
  if (!waveEnabled) return INACTIVE_WAVE_SCAN;
  if (debugDisabled) {
    return { ...INACTIVE_WAVE_SCAN, active: true, debugMarkersDisabled: true };
  }

  let layer = 0;
  let currentZ: number | null = null;
  let relativeE = false;
  let lastE = 0;
  let lastX: number | null = null;
  let lastY: number | null = null;

  let inWave = false;
  let blockHasExtrusion = false;
  let waveBlockCount = 0;
  let waveLayerCount = 0;
  let lastRecordedLayer: number | null = null;
  let firstWaveLayer: number | null = null;
  let lastWaveLayer: number | null = null;
  let minWaveZMm: number | null = null;
  let maxWaveZMm: number | null = null;

  const recordBlock = () => {
    const effectiveLayer = Math.max(1, layer);
    waveBlockCount += 1;
    if (lastRecordedLayer !== effectiveLayer) {
      waveLayerCount += 1;
      lastRecordedLayer = effectiveLayer;
    }
    if (firstWaveLayer === null) firstWaveLayer = effectiveLayer;
    lastWaveLayer = effectiveLayer;
    if (currentZ !== null) {
      minWaveZMm = minWaveZMm === null ? currentZ : Math.min(minWaveZMm, currentZ);
      maxWaveZMm = maxWaveZMm === null ? currentZ : Math.max(maxWaveZMm, currentZ);
    }
  };

  let pos = 0;
  while (pos < source.length) {
    const nl = source.indexOf('\n', pos);
    const end = nl >= 0 ? nl : source.length;
    const line = source.slice(pos, end).trim();
    pos = nl >= 0 ? nl + 1 : source.length;
    if (!line) continue;

    if (line.startsWith(';')) {
      if (line.startsWith(';LAYER_CHANGE') || line.startsWith('; CHANGE_LAYER')) {
        layer += 1;
      } else if (line.startsWith(';Z:')) {
        const z = Number(line.slice(3).trim());
        if (Number.isFinite(z)) currentZ = z;
      } else if (line.startsWith('; WAVE_OVERHANG_START')) {
        inWave = true;
        blockHasExtrusion = false;
      } else if (line.startsWith('; WAVE_OVERHANG_END')) {
        if (inWave && blockHasExtrusion) recordBlock();
        inWave = false;
        blockHasExtrusion = false;
      }
      continue;
    }

    const semi = line.indexOf(';');
    const code = (semi >= 0 ? line.slice(0, semi) : line).trim();
    if (!code) continue;
    const parts = code.split(/\s+/);
    const head = parts[0]!.toUpperCase();
    if (head === 'M82') {
      relativeE = false;
      continue;
    }
    if (head === 'M83') {
      relativeE = true;
      continue;
    }
    if (head === 'G92') {
      for (let i = 1; i < parts.length; i += 1) {
        const tok = parts[i]!;
        if (tok[0] === 'E' || tok[0] === 'e') {
          const ev = Number(tok.slice(1));
          if (Number.isFinite(ev)) lastE = ev;
        }
      }
      continue;
    }
    if (head !== 'G0' && head !== 'G1' && head !== 'G2' && head !== 'G3') continue;

    let x: number | null = null;
    let y: number | null = null;
    let z: number | null = null;
    let e: number | null = null;
    for (let i = 1; i < parts.length; i += 1) {
      const tok = parts[i]!;
      const c = tok[0]?.toUpperCase();
      const v = Number(tok.slice(1));
      if (!Number.isFinite(v)) continue;
      if (c === 'X') x = v;
      else if (c === 'Y') y = v;
      else if (c === 'Z') z = v;
      else if (c === 'E') e = v;
    }
    if (z !== null && currentZ === null) currentZ = z;
    const movedXy =
      (x !== null && (lastX === null || Math.abs(x - lastX) > 1e-6)) ||
      (y !== null && (lastY === null || Math.abs(y - lastY) > 1e-6));
    let deltaE = 0;
    if (e !== null) {
      deltaE = relativeE ? e : e - lastE;
      lastE = relativeE ? lastE + e : e;
    }
    if (x !== null) lastX = x;
    if (y !== null) lastY = y;
    if (inWave && head !== 'G0' && movedXy && deltaE > 1e-7) {
      blockHasExtrusion = true;
    }
  }

  if (inWave && blockHasExtrusion) recordBlock();

  return {
    active: true,
    debugMarkersDisabled: false,
    waveBlockCount,
    waveLayerCount,
    firstWaveLayer,
    lastWaveLayer,
    minWaveZMm,
    maxWaveZMm,
  };
}

export function decodeWaveScanReport(json: string): WaveScanReport {
  const raw = JSON.parse(json) as Partial<WaveScanReport>;
  return {
    active: raw.active === true,
    debugMarkersDisabled: raw.debugMarkersDisabled === true,
    waveBlockCount:
      typeof raw.waveBlockCount === 'number' && Number.isFinite(raw.waveBlockCount) ? raw.waveBlockCount : 0,
    waveLayerCount:
      typeof raw.waveLayerCount === 'number' && Number.isFinite(raw.waveLayerCount) ? raw.waveLayerCount : 0,
    firstWaveLayer: typeof raw.firstWaveLayer === 'number' ? raw.firstWaveLayer : null,
    lastWaveLayer: typeof raw.lastWaveLayer === 'number' ? raw.lastWaveLayer : null,
    minWaveZMm: typeof raw.minWaveZMm === 'number' && Number.isFinite(raw.minWaveZMm) ? raw.minWaveZMm : null,
    maxWaveZMm: typeof raw.maxWaveZMm === 'number' && Number.isFinite(raw.maxWaveZMm) ? raw.maxWaveZMm : null,
  };
}
