#!/usr/bin/env node
/**
 * Generate and verify the shared OXTW v1 binary packet layout constants
 * across Rust (`core/crates/orcaxr-gcode/src/twin_layout.rs`), TypeScript
 * (`contracts/generated/live-twin-layout.ts`), and Kotlin
 * (`android/renderer-api/src/main/java/dev/orcaxr/renderer/LiveTwinLayout.kt`)
 * from `contracts/live-twin-buffer.json`.
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const schemaPath = resolve(root, "contracts", "live-twin-buffer.json");
const schema = JSON.parse(readFileSync(schemaPath, "utf8"));

assert.equal(schema.version, 1, "OXTW version must be 1");
assert.equal(schema.magic, "OXTW", "OXTW magic must be OXTW");
assert.equal(schema.headerBytes, 40, "OXTW header must be 40 bytes");

const magicBytes = [...Buffer.from(schema.magic, "ascii")];
assert.equal(magicBytes.length, 4);

const offsetByName = Object.fromEntries(schema.header.map((f) => [f.name, f.offset]));

const rustContent = `// Generated from contracts/live-twin-buffer.json by tools/cross-platform/generate-twin-layout.mjs.
// Do not edit by hand.

pub const MAGIC: [u8; 4] = *b"${schema.magic}";
pub const VERSION: u16 = ${schema.version};
pub const HEADER_BYTES: usize = ${schema.headerBytes};
pub const ALIGNMENT: usize = ${schema.alignment};

pub const OFF_MAGIC: usize = ${offsetByName.magic};
pub const OFF_VERSION: usize = ${offsetByName.version};
pub const OFF_KIND: usize = ${offsetByName.kind};
pub const OFF_CHUNK_ID: usize = ${offsetByName.chunk_id};
pub const OFF_VERTEX_COUNT: usize = ${offsetByName.vertex_count};
pub const OFF_INDEX_COUNT: usize = ${offsetByName.index_count};
pub const OFF_SEGMENT_COUNT: usize = ${offsetByName.segment_count};
pub const OFF_ORIGIN_MM: usize = ${offsetByName.origin_mm};
pub const OFF_QUANT_SCALE: usize = ${offsetByName.quant_scale};

pub const KIND_GHOST_LINES: u16 = ${schema.kinds.ghost_lines.id};
pub const KIND_RIBBON_CHUNK: u16 = ${schema.kinds.ribbon_chunk.id};
pub const KIND_EXCLUDE_PRISMS: u16 = ${schema.kinds.exclude_prisms.id};

pub const GHOST_VERTEX_STRIDE: usize = ${schema.kinds.ghost_lines.vertexStride};
pub const RIBBON_VERTEX_STRIDE: usize = ${schema.kinds.ribbon_chunk.vertexStride};
pub const PRISM_VERTEX_STRIDE: usize = ${schema.kinds.exclude_prisms.vertexStride};

pub const RIBBON_VERTS_PER_SEGMENT: usize = ${schema.kinds.ribbon_chunk.verticesPerSegment};
pub const RIBBON_INDICES_PER_SEGMENT: usize = ${schema.kinds.ribbon_chunk.indicesPerSegment};

pub const GHOST_LOGICAL_TOOL_MASK: u16 = ${schema.kinds.ghost_lines.bitfields.logicalToolMask};
pub const GHOST_STRIP_BREAK_FLAG: u16 = 1u16 << ${schema.kinds.ghost_lines.bitfields.stripBreakBit};
pub const GHOST_PRIME_TOWER_FLAG: u16 = 1u16 << ${schema.kinds.ghost_lines.bitfields.primeTowerBit};
pub const GHOST_OBJECT_ID_SHIFT: u32 = ${schema.kinds.ghost_lines.bitfields.objectIdShift};

pub const MAX_GHOST_VERTICES: usize = ${schema.limits.maxGhostVertices};
pub const MAX_RIBBON_CHUNK_VERTICES: usize = ${schema.limits.maxRibbonChunkVertices};
pub const MAX_RIBBON_CHUNK_SEGMENTS: usize = ${schema.limits.maxRibbonChunkSegments};
pub const MAX_ACTIVE_RIBBON_SEGMENTS: usize = ${schema.limits.maxActiveRibbonSegments};
pub const MAX_WINDOW_RECORDS: usize = ${schema.limits.maxWindowRecords};
pub const MAX_PRISM_VERTICES: usize = ${schema.limits.maxPrismVertices};
pub const UNASSIGNED_OBJECT_ID: u8 = ${schema.limits.unassignedObjectId};

#[inline]
pub const fn align4(bytes: usize) -> usize {
    (bytes + 3) & !3
}
`;

const tsContent = `// Generated from contracts/live-twin-buffer.json by tools/cross-platform/generate-twin-layout.mjs.
// Do not edit by hand.

export const LIVE_TWIN_MAGIC = '${schema.magic}' as const;
export const LIVE_TWIN_MAGIC_BYTES = [${magicBytes.join(', ')}] as const;
export const LIVE_TWIN_VERSION = ${schema.version} as const;
export const LIVE_TWIN_HEADER_BYTES = ${schema.headerBytes} as const;
export const LIVE_TWIN_ALIGNMENT = ${schema.alignment} as const;

export const LIVE_TWIN_OFFSETS = {
  magic: ${offsetByName.magic},
  version: ${offsetByName.version},
  kind: ${offsetByName.kind},
  chunkId: ${offsetByName.chunk_id},
  vertexCount: ${offsetByName.vertex_count},
  indexCount: ${offsetByName.index_count},
  segmentCount: ${offsetByName.segment_count},
  originMm: ${offsetByName.origin_mm},
  quantScale: ${offsetByName.quant_scale},
} as const;

export const LIVE_TWIN_KIND = {
  ghostLines: ${schema.kinds.ghost_lines.id},
  ribbonChunk: ${schema.kinds.ribbon_chunk.id},
  excludePrisms: ${schema.kinds.exclude_prisms.id},
} as const;

export const LIVE_TWIN_STRIDE = {
  ghostVertex: ${schema.kinds.ghost_lines.vertexStride},
  ribbonVertex: ${schema.kinds.ribbon_chunk.vertexStride},
  prismVertex: ${schema.kinds.exclude_prisms.vertexStride},
  ribbonVertsPerSegment: ${schema.kinds.ribbon_chunk.verticesPerSegment},
  ribbonIndicesPerSegment: ${schema.kinds.ribbon_chunk.indicesPerSegment},
} as const;

export const LIVE_TWIN_GHOST_BITS = {
  logicalToolMask: ${schema.kinds.ghost_lines.bitfields.logicalToolMask},
  stripBreakFlag: ${1 << schema.kinds.ghost_lines.bitfields.stripBreakBit},
  primeTowerFlag: ${1 << schema.kinds.ghost_lines.bitfields.primeTowerBit},
  objectIdShift: ${schema.kinds.ghost_lines.bitfields.objectIdShift},
  objectIdMask: ${schema.kinds.ghost_lines.bitfields.objectIdMask},
} as const;

export const LIVE_TWIN_LIMITS = {
  maxGhostVertices: ${schema.limits.maxGhostVertices},
  maxRibbonChunkVertices: ${schema.limits.maxRibbonChunkVertices},
  maxRibbonChunkSegments: ${schema.limits.maxRibbonChunkSegments},
  maxActiveRibbonSegments: ${schema.limits.maxActiveRibbonSegments},
  maxWindowRecords: ${schema.limits.maxWindowRecords},
  maxPrismVertices: ${schema.limits.maxPrismVertices},
  unassignedObjectId: ${schema.limits.unassignedObjectId},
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
    throw new Error(\`Unsupported OXTW packet version \${version}\`);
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
`;

const ktContent = `// Generated from contracts/live-twin-buffer.json by tools/cross-platform/generate-twin-layout.mjs.
// Do not edit by hand.
package dev.orcaxr.renderer

import java.nio.ByteBuffer
import java.nio.ByteOrder

object LiveTwinLayout {
    const val MAGIC = "${schema.magic}"
    const val VERSION = ${schema.version}
    const val HEADER_BYTES = ${schema.headerBytes}
    const val ALIGNMENT = ${schema.alignment}

    const val OFF_MAGIC = ${offsetByName.magic}
    const val OFF_VERSION = ${offsetByName.version}
    const val OFF_KIND = ${offsetByName.kind}
    const val OFF_CHUNK_ID = ${offsetByName.chunk_id}
    const val OFF_VERTEX_COUNT = ${offsetByName.vertex_count}
    const val OFF_INDEX_COUNT = ${offsetByName.index_count}
    const val OFF_SEGMENT_COUNT = ${offsetByName.segment_count}
    const val OFF_ORIGIN_MM = ${offsetByName.origin_mm}
    const val OFF_QUANT_SCALE = ${offsetByName.quant_scale}

    const val KIND_GHOST_LINES = ${schema.kinds.ghost_lines.id}
    const val KIND_RIBBON_CHUNK = ${schema.kinds.ribbon_chunk.id}
    const val KIND_EXCLUDE_PRISMS = ${schema.kinds.exclude_prisms.id}

    const val GHOST_VERTEX_STRIDE = ${schema.kinds.ghost_lines.vertexStride}
    const val RIBBON_VERTEX_STRIDE = ${schema.kinds.ribbon_chunk.vertexStride}
    const val PRISM_VERTEX_STRIDE = ${schema.kinds.exclude_prisms.vertexStride}

    const val RIBBON_VERTS_PER_SEGMENT = ${schema.kinds.ribbon_chunk.verticesPerSegment}
    const val RIBBON_INDICES_PER_SEGMENT = ${schema.kinds.ribbon_chunk.indicesPerSegment}

    const val GHOST_LOGICAL_TOOL_MASK = ${schema.kinds.ghost_lines.bitfields.logicalToolMask}
    const val GHOST_STRIP_BREAK_FLAG = ${1 << schema.kinds.ghost_lines.bitfields.stripBreakBit}
    const val GHOST_PRIME_TOWER_FLAG = ${1 << schema.kinds.ghost_lines.bitfields.primeTowerBit}
    const val GHOST_OBJECT_ID_SHIFT = ${schema.kinds.ghost_lines.bitfields.objectIdShift}
    const val GHOST_OBJECT_ID_MASK = ${schema.kinds.ghost_lines.bitfields.objectIdMask}

    const val MAX_GHOST_VERTICES = ${schema.limits.maxGhostVertices}
    const val MAX_RIBBON_CHUNK_VERTICES = ${schema.limits.maxRibbonChunkVertices}
    const val MAX_RIBBON_CHUNK_SEGMENTS = ${schema.limits.maxRibbonChunkSegments}
    const val MAX_ACTIVE_RIBBON_SEGMENTS = ${schema.limits.maxActiveRibbonSegments}
    const val MAX_WINDOW_RECORDS = ${schema.limits.maxWindowRecords}
    const val MAX_PRISM_VERTICES = ${schema.limits.maxPrismVertices}
    const val UNASSIGNED_OBJECT_ID = ${schema.limits.unassignedObjectId}

    fun align4(bytes: Int): Int = (bytes + 3) and 3.inv()

    data class Header(
        val version: Int,
        val kind: Int,
        val chunkId: Int,
        val vertexCount: Int,
        val indexCount: Int,
        val segmentCount: Int,
        val originXMm: Float,
        val originYMm: Float,
        val originZMm: Float,
        val quantScale: Float,
    )

    fun readHeader(buf: ByteBuffer): Header {
        require(buf.remaining() >= HEADER_BYTES) { "OXTW packet shorter than 40-byte header" }
        val dup = buf.duplicate().order(ByteOrder.LITTLE_ENDIAN)
        val b0 = dup.get(dup.position() + 0).toInt().toChar()
        val b1 = dup.get(dup.position() + 1).toInt().toChar()
        val b2 = dup.get(dup.position() + 2).toInt().toChar()
        val b3 = dup.get(dup.position() + 3).toInt().toChar()
        require(b0 == 'O' && b1 == 'X' && b2 == 'T' && b3 == 'W') { "Invalid OXTW magic" }
        val base = dup.position()
        val version = dup.getShort(base + OFF_VERSION).toInt() and 0xFFFF
        require(version == VERSION) { "Unsupported OXTW version: $version" }
        return Header(
            version = version,
            kind = dup.getShort(base + OFF_KIND).toInt() and 0xFFFF,
            chunkId = dup.getInt(base + OFF_CHUNK_ID),
            vertexCount = dup.getInt(base + OFF_VERTEX_COUNT),
            indexCount = dup.getInt(base + OFF_INDEX_COUNT),
            segmentCount = dup.getInt(base + OFF_SEGMENT_COUNT),
            originXMm = dup.getFloat(base + OFF_ORIGIN_MM),
            originYMm = dup.getFloat(base + OFF_ORIGIN_MM + 4),
            originZMm = dup.getFloat(base + OFF_ORIGIN_MM + 8),
            quantScale = dup.getFloat(base + OFF_QUANT_SCALE),
        )
    }
}
`;

const outputs = [
  [resolve(root, "core/crates/orcaxr-gcode/src/twin_layout.rs"), rustContent],
  [resolve(root, "contracts/generated/live-twin-layout.ts"), tsContent],
  [resolve(root, "android/renderer-api/src/main/java/dev/orcaxr/renderer/LiveTwinLayout.kt"), ktContent],
];

const write = process.argv.includes("--write");
for (const [target, content] of outputs) {
  if (write) {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
  } else {
    const actual = readFileSync(target, "utf8");
    assert.equal(actual, content, `OXTW v1 layout drift in ${target}; run with --write`);
  }
}
console.log("OXTW v1 live-twin layout bindings agree with contracts/live-twin-buffer.json.");
