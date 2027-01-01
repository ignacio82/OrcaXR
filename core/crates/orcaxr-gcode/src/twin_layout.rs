// Generated from contracts/live-twin-buffer.json by tools/cross-platform/generate-twin-layout.mjs.
// Do not edit by hand.

pub const MAGIC: [u8; 4] = *b"OXTW";
pub const VERSION: u16 = 1;
pub const HEADER_BYTES: usize = 40;
pub const ALIGNMENT: usize = 4;

pub const OFF_MAGIC: usize = 0;
pub const OFF_VERSION: usize = 4;
pub const OFF_KIND: usize = 6;
pub const OFF_CHUNK_ID: usize = 8;
pub const OFF_VERTEX_COUNT: usize = 12;
pub const OFF_INDEX_COUNT: usize = 16;
pub const OFF_SEGMENT_COUNT: usize = 20;
pub const OFF_ORIGIN_MM: usize = 24;
pub const OFF_QUANT_SCALE: usize = 36;

pub const KIND_GHOST_LINES: u16 = 1;
pub const KIND_RIBBON_CHUNK: u16 = 2;
pub const KIND_EXCLUDE_PRISMS: u16 = 3;

pub const GHOST_VERTEX_STRIDE: usize = 8;
pub const RIBBON_VERTEX_STRIDE: usize = 16;
pub const PRISM_VERTEX_STRIDE: usize = 12;

pub const RIBBON_VERTS_PER_SEGMENT: usize = 12;
pub const RIBBON_INDICES_PER_SEGMENT: usize = 18;

pub const GHOST_LOGICAL_TOOL_MASK: u16 = 63;
pub const GHOST_STRIP_BREAK_FLAG: u16 = 1u16 << 6;
pub const GHOST_PRIME_TOWER_FLAG: u16 = 1u16 << 7;
pub const GHOST_OBJECT_ID_SHIFT: u32 = 8;

pub const MAX_GHOST_VERTICES: usize = 120000;
pub const MAX_RIBBON_CHUNK_VERTICES: usize = 65534;
pub const MAX_RIBBON_CHUNK_SEGMENTS: usize = 5461;
pub const MAX_ACTIVE_RIBBON_SEGMENTS: usize = 120000;
pub const MAX_WINDOW_RECORDS: usize = 240000;
pub const MAX_PRISM_VERTICES: usize = 64;
pub const UNASSIGNED_OBJECT_ID: u8 = 255;

#[inline]
pub const fn align4(bytes: usize) -> usize {
    (bytes + 3) & !3
}
