// Generated from contracts/live-twin-buffer.json by tools/cross-platform/generate-twin-layout.mjs.
// Do not edit by hand.

export const LIVE_TWIN_MAGIC = 'OXTW' as const;
export const LIVE_TWIN_MAGIC_BYTES = [79, 88, 84, 87] as const;
export const LIVE_TWIN_VERSION = 1 as const;
export const LIVE_TWIN_HEADER_BYTES = 40 as const;
export const LIVE_TWIN_ALIGNMENT = 4 as const;

export const LIVE_TWIN_OFFSETS = {
  magic: 0,
  version: 4,
  kind: 6,
  chunkId: 8,
  vertexCount: 12,
  indexCount: 16,
  segmentCount: 20,
  originMm: 24,
  quantScale: 36,
} as const;

export const LIVE_TWIN_KIND = {
  ghostLines: 1,
  ribbonChunk: 2,
  excludePrisms: 3,
} as const;

export const LIVE_TWIN_STRIDE = {
  ghostVertex: 8,
  ribbonVertex: 16,
  prismVertex: 12,
  ribbonVertsPerSegment: 12,
  ribbonIndicesPerSegment: 18,
} as const;

export const LIVE_TWIN_GHOST_BITS = {
  logicalToolMask: 63,
  stripBreakFlag: 64,
  primeTowerFlag: 128,
  objectIdShift: 8,
  objectIdMask: 255,
} as const;

export const LIVE_TWIN_LIMITS = {
  maxGhostVertices: 120000,
  maxRibbonChunkVertices: 65534,
  maxRibbonChunkSegments: 5461,
  maxActiveRibbonSegments: 120000,
  maxWindowRecords: 240000,
  maxPrismVertices: 64,
  unassignedObjectId: 255,
} as const;

export function align4(bytes: number): number {
  return (bytes + 3) & ~3;
}

export interface LiveTwinPacketHeader {
  readonly version: number;
  readonly kind: number;
  readonly chunkId: number;
  readonly vertexCount: number;
  readonly indexCount: number;
  readonly segmentCount: number;
  readonly originMm: readonly [number, number, number];
  readonly quantScale: number;
}

export function readLiveTwinHeader(buffer: ArrayBuffer): LiveTwinPacketHeader {
  if (buffer.byteLength < LIVE_TWIN_HEADER_BYTES) {
    throw new Error('OXTW packet shorter than 40-byte header');
  }
  const view = new DataView(buffer);
  for (let i = 0; i < 4; i += 1) {
    if (view.getUint8(i) !== LIVE_TWIN_MAGIC_BYTES[i]) {
      throw new Error('Invalid OXTW packet magic');
    }
  }
  const version = view.getUint16(LIVE_TWIN_OFFSETS.version, true);
  if (version !== LIVE_TWIN_VERSION) {
    throw new Error(`Unsupported OXTW packet version ${version}`);
  }
  return {
    version,
    kind: view.getUint16(LIVE_TWIN_OFFSETS.kind, true),
    chunkId: view.getUint32(LIVE_TWIN_OFFSETS.chunkId, true),
    vertexCount: view.getUint32(LIVE_TWIN_OFFSETS.vertexCount, true),
    indexCount: view.getUint32(LIVE_TWIN_OFFSETS.indexCount, true),
    segmentCount: view.getUint32(LIVE_TWIN_OFFSETS.segmentCount, true),
    originMm: [
      view.getFloat32(LIVE_TWIN_OFFSETS.originMm, true),
      view.getFloat32(LIVE_TWIN_OFFSETS.originMm + 4, true),
      view.getFloat32(LIVE_TWIN_OFFSETS.originMm + 8, true),
    ],
    quantScale: view.getFloat32(LIVE_TWIN_OFFSETS.quantScale, true),
  };
}
