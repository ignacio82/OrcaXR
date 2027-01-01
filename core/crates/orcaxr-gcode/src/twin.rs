//! Windowed Live 3D Print Twin engine (`TwinSession`, `PathTracker`, beveled
//! ribbon chunker, Time Machine layer cutoffs, and double-sided prism picking).
//!
//! I/O-free: hosts pull `[startByte, startByte + len)` chunks (`256 KiB..=1 MiB`)
//! on `NeedBytes` and feed them via [`TwinSession::push_window`].
use crate::{
    line_kernel::{KernelEvent, LineKernel, MoveRecord, NO_OBJECT_ID},
    plan::{ExcludePrismTriangle, LivePrintPlan, MAX_OBJECTS, OxtwHeader, write_oxtw_header},
    twin_layout::{
        HEADER_BYTES, KIND_RIBBON_CHUNK, MAX_ACTIVE_RIBBON_SEGMENTS, MAX_RIBBON_CHUNK_SEGMENTS,
        MAX_WINDOW_RECORDS, RIBBON_INDICES_PER_SEGMENT, RIBBON_VERTEX_STRIDE,
        RIBBON_VERTS_PER_SEGMENT, UNASSIGNED_OBJECT_ID, align4,
    },
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeSet, HashMap, VecDeque},
    sync::Arc,
};

const MIN_PULL_BYTES: u32 = 256 * 1024;
const MAX_PULL_BYTES: u32 = 1024 * 1024;
const CORRIDOR_LOOKBACK_BYTES: u64 = 65_536;
const MAX_XY_ERROR_MM: f64 = 0.15;
const FORWARD_PROGRESS_WEIGHT: f64 = 0.002;
const DESYNC_MISS_THRESHOLD: u32 = 8;
const COLLINEAR_EPSILON_MM: f32 = 0.05;
const DARK_FILAMENT_LUMINANCE_FLOOR: f32 = 0.14;

/// Default sRGB head colors when palette omits a head.
const DEFAULT_HEAD_COLORS_SRGB: [[u8; 3]; 8] = [
    [0xFF, 0x6B, 0x35], // Head 0 orange
    [0x3B, 0x9E, 0xFF], // Head 1 blue
    [0x22, 0xC5, 0x5E], // Head 2 green
    [0xEC, 0x48, 0x99], // Head 3 magenta
    [0xFA, 0xCC, 0x15], // Head 4 yellow
    [0xA8, 0x55, 0xF7], // Head 5 purple
    [0x06, 0xB6, 0xD4], // Head 6 cyan
    [0xE5, 0xE7, 0xEB], // Head 7 light gray
];

/// Self-contained camelCase telemetry cursor emitted by `PrinterSession::live_twin_cursor()`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cursor {
    pub file_position: Option<u64>,
    pub live_xyz_mm: Option<[f64; 3]>,
    pub homing_origin_xyz_mm: Option<[f64; 3]>,
    pub active_physical_head: Option<u16>,
    #[serde(default)]
    pub print_state: String,
    pub eventtime: Option<f64>,
    pub speed_factor: Option<f64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToolMapEntryDto {
    logical_slot: u16,
    physical_head: u16,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PaletteDto {
    #[serde(default)]
    head_colors_rgba: Vec<String>,
    #[serde(default)]
    active_tool_map: Vec<ToolMapEntryDto>,
}

#[derive(Debug, Clone)]
pub(crate) struct TwinPalette {
    /// Linear RGB per physical head (0..=15), with dark-filament floor applied.
    head_linear_rgb: [[f32; 3]; 16],
    /// Maps logical tool slot `0..=63` -> physical head `0..=15`.
    tool_map: [u8; 64],
}

impl Default for TwinPalette {
    fn default() -> Self {
        let mut head_linear_rgb = [[0.5; 3]; 16];
        for (i, rgb) in head_linear_rgb.iter_mut().enumerate() {
            let srgb = DEFAULT_HEAD_COLORS_SRGB[i % DEFAULT_HEAD_COLORS_SRGB.len()];
            *rgb = srgb_u8_to_linear_floored(srgb);
        }
        let mut tool_map = [0u8; 64];
        for (slot, head) in tool_map.iter_mut().enumerate() {
            *head = (slot % 16) as u8;
        }
        Self {
            head_linear_rgb,
            tool_map,
        }
    }
}

impl TwinPalette {
    pub(crate) fn from_json(json: &str) -> Result<Self, &'static str> {
        let dto: PaletteDto = serde_json::from_str(json).map_err(|_| "invalid_request")?;
        let mut palette = Self::default();
        for (i, hex) in dto.head_colors_rgba.iter().take(16).enumerate() {
            if let Some(srgb) = parse_hex_rgb(hex) {
                palette.head_linear_rgb[i] = srgb_u8_to_linear_floored(srgb);
            }
        }
        for entry in &dto.active_tool_map {
            if entry.logical_slot < 64 && entry.physical_head < 16 {
                palette.tool_map[usize::from(entry.logical_slot)] = entry.physical_head as u8;
            }
        }
        Ok(palette)
    }

    #[inline]
    fn linear_rgb_for_logical_tool(&self, logical_tool: u8) -> [f32; 3] {
        let phys = self.tool_map[usize::from(logical_tool) % 64];
        self.head_linear_rgb[usize::from(phys) % 16]
    }
}

#[derive(Debug, Clone, Copy)]
struct WindowMove {
    seq: u64,
    start_byte: u64,
    end_byte: u64,
    start: [f32; 3],
    end: [f32; 3],
    start_dist_mm: f64,
    end_dist_mm: f64,
    layer_1based: u32,
    logical_tool: u8,
    active_object_id: u8,
    width_mm: f32,
    height_mm: f32,
    is_extrusion: bool,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct RibbonSegment {
    pub(crate) p0: [f32; 3],
    pub(crate) p1: [f32; 3],
    pub(crate) width_mm: f32,
    pub(crate) height_mm: f32,
    pub(crate) logical_tool: u8,
    pub(crate) object_id: u8,
    pub(crate) layer_1based: u32,
}

#[derive(Debug, Clone)]
struct RibbonChunk {
    chunk_id: u32,
    segments: Vec<RibbonSegment>,
    min_layer: u32,
    max_layer: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FrameDeltaDto {
    eventtime: f64,
    live_layer: u32,
    active_physical_head: i32,
    state: &'static str,
    arc_points: Vec<[f64; 4]>,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum AdvanceReplyDto {
    #[serde(rename = "needBytes", rename_all = "camelCase")]
    NeedBytes { start_byte: u64, len: u32 },
    #[serde(rename = "ready", rename_all = "camelCase")]
    Ready {
        delta: FrameDeltaDto,
        dirty_chunks: Vec<u32>,
        evicted_chunks: Vec<u32>,
    },
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum LayerCutoffDto {
    #[serde(rename = "inWindow", rename_all = "camelCase")]
    InWindow {
        chunk_id: u32,
        index_count: u32,
        tip_xyz_mm: [f32; 3],
    },
    #[serde(rename = "preWindow", rename_all = "camelCase")]
    PreWindow { z_mm: f32 },
}

/// Windowed, I/O-free Live 3D Print Twin session bound to a shared `Arc<LivePrintPlan>`.
pub struct TwinSession {
    plan: Arc<LivePrintPlan>,
    object_ids: HashMap<String, u8>,
    prism_tris: Vec<ExcludePrismTriangle>,
    palette: TwinPalette,

    // Rolling window of parsed G-code move records (<= 240,000).
    kernel: Option<LineKernel>,
    window: VecDeque<WindowMove>,
    window_start_byte: u64,
    window_end_byte: u64,
    window_truncated: bool,
    next_move_seq: u64,
    cum_path_dist_mm: f64,

    // PathTracker state.
    last_matched_seq: Option<u64>,
    last_matched_byte: u64,
    last_matched_dist_mm: f64,
    last_matched_xyz: Option<[f64; 3]>,
    last_live_layer: u32,
    last_eventtime: f64,
    last_physical_head: i32,
    consecutive_misses: u32,

    // Chunked beveled ribbon state (<= 120,000 active segments across chunks).
    committed_seq: u64,
    chunks: VecDeque<RibbonChunk>,
    next_chunk_id: u32,
    total_active_segments: usize,
    ever_evicted_chunks: bool,
    dirty_chunks: BTreeSet<u32>,
    evicted_chunks: Vec<u32>,
}

impl TwinSession {
    pub fn from_plan(plan: Arc<LivePrintPlan>, palette_json: &str) -> Result<Self, &'static str> {
        let palette = TwinPalette::from_json(palette_json)?;
        let mut object_ids = HashMap::with_capacity(plan.objects.len());
        for obj in &plan.objects {
            object_ids.insert(obj.name.clone(), obj.id);
        }
        let prism_tris = plan.build_exclude_prism_triangles();
        Ok(Self {
            plan,
            object_ids,
            prism_tris,
            palette,
            kernel: None,
            window: VecDeque::new(),
            window_start_byte: 0,
            window_end_byte: 0,
            window_truncated: false,
            next_move_seq: 1,
            cum_path_dist_mm: 0.0,
            last_matched_seq: None,
            last_matched_byte: 0,
            last_matched_dist_mm: 0.0,
            last_matched_xyz: None,
            last_live_layer: 1,
            last_eventtime: 0.0,
            last_physical_head: -1,
            consecutive_misses: 0,
            committed_seq: 0,
            chunks: VecDeque::new(),
            next_chunk_id: 1,
            total_active_segments: 0,
            ever_evicted_chunks: false,
            dirty_chunks: BTreeSet::new(),
            evicted_chunks: Vec::new(),
        })
    }

    pub fn plan(&self) -> &Arc<LivePrintPlan> {
        &self.plan
    }

    /// Updates head colors and active tool mapping, marking all active ribbon
    /// chunks dirty so hosts re-upload them with updated CPU shading.
    pub fn set_palette(&mut self, palette_json: &str) -> Result<(), &'static str> {
        self.palette = TwinPalette::from_json(palette_json)?;
        for chunk in &self.chunks {
            self.dirty_chunks.insert(chunk.chunk_id);
        }
        Ok(())
    }

    /// Pushes raw G-code bytes for `[start_byte, start_byte + chunk.len())`
    /// into the rolling `<= 240,000`-record window.
    pub fn push_window(&mut self, start_byte: u64, chunk: &[u8]) -> Result<(), &'static str> {
        let contiguous = self.kernel.is_some() && start_byte == self.window_end_byte;
        if !contiguous {
            // Re-seed from the latest checkpoint <= start_byte.
            let cp = self.plan.checkpoint_at_byte(start_byte).copied();
            let (seed_byte, seed_state) = match cp {
                Some(c) if c.byte_offset <= start_byte => (c.byte_offset, c.state),
                _ => (start_byte, Default::default()),
            };
            let effective_start = if seed_byte == start_byte {
                seed_byte
            } else {
                start_byte
            };
            self.window.clear();
            self.window_start_byte = effective_start;
            self.window_end_byte = effective_start;
            if effective_start > 0 {
                self.window_truncated = true;
            }
            self.kernel = Some(LineKernel::from_checkpoint(effective_start, seed_state));
        }

        let mut kernel = self.kernel.take().unwrap_or_default();
        let object_ids = &self.object_ids;
        let window = &mut self.window;
        let next_seq = &mut self.next_move_seq;
        let cum_dist = &mut self.cum_path_dist_mm;
        let window_truncated = &mut self.window_truncated;

        let mut push_move = |mv: MoveRecord| {
            let dx = f64::from(mv.end[0] - mv.start[0]);
            let dy = f64::from(mv.end[1] - mv.start[1]);
            let dz = f64::from(mv.end[2] - mv.start[2]);
            let seg_len = (dx * dx + dy * dy + dz * dz).sqrt();
            let start_d = *cum_dist;
            *cum_dist += seg_len;
            let seq = *next_seq;
            *next_seq += 1;
            let obj_u8 = if mv.active_object_id < MAX_OBJECTS as u16 {
                mv.active_object_id as u8
            } else {
                UNASSIGNED_OBJECT_ID
            };
            if window.len() >= MAX_WINDOW_RECORDS {
                window.pop_front();
                *window_truncated = true;
            }
            window.push_back(WindowMove {
                seq,
                start_byte: mv.start_byte,
                end_byte: mv.end_byte,
                start: mv.start,
                end: mv.end,
                start_dist_mm: start_d,
                end_dist_mm: *cum_dist,
                layer_1based: mv.layer_1based.max(1),
                logical_tool: mv.logical_tool,
                active_object_id: obj_u8,
                width_mm: mv.width_mm,
                height_mm: mv.height_mm,
                is_extrusion: mv.is_extrusion && mv.delta_e_mm > 0.0,
            });
        };

        kernel.push(chunk, |state, event| match event {
            KernelEvent::Move(mv) => push_move(mv),
            KernelEvent::ExcludeObjectStart { name } => {
                state.active_object_id = object_ids
                    .get(name)
                    .copied()
                    .map(u16::from)
                    .unwrap_or(NO_OBJECT_ID);
            }
            KernelEvent::ExcludeObjectEnd => {
                state.active_object_id = NO_OBJECT_ID;
            }
            _ => {}
        });

        let end_after = start_byte.saturating_add(chunk.len() as u64);
        let at_eof =
            chunk.is_empty() || (self.plan.file_size > 0 && end_after >= self.plan.file_size);
        if at_eof {
            kernel.finish(|state, event| match event {
                KernelEvent::Move(mv) => push_move(mv),
                KernelEvent::ExcludeObjectStart { name } => {
                    state.active_object_id = object_ids
                        .get(name)
                        .copied()
                        .map(u16::from)
                        .unwrap_or(NO_OBJECT_ID);
                }
                KernelEvent::ExcludeObjectEnd => {
                    state.active_object_id = NO_OBJECT_ID;
                }
                _ => {}
            });
        }

        self.window_end_byte = end_after;
        if let Some(first) = self.window.front() {
            self.window_start_byte = first.start_byte;
        }
        self.kernel = Some(kernel);
        Ok(())
    }

    /// Advances the twin from one `LiveTwinCursor` JSON sample. Returns either
    /// `NeedBytes { startByte, len }` (`256 KiB..=1 MiB`) or
    /// `Ready { delta, dirtyChunks, evictedChunks }`.
    pub fn advance(&mut self, cursor_json: &str) -> Result<String, &'static str> {
        let cursor: Cursor = serde_json::from_str(cursor_json).map_err(|_| "invalid_request")?;
        let file_size = self.plan.file_size.max(self.plan.bytes_processed);

        // Determine whether we need more raw G-code bytes from the host.
        if let Some(file_pos) = cursor.file_position {
            let clamped_pos = if file_size > 0 {
                file_pos.min(file_size)
            } else {
                file_pos
            };
            if let Some((start_byte, len)) = self.needed_window_slice(clamped_pos, file_size) {
                return Ok(
                    serde_json::to_string(&AdvanceReplyDto::NeedBytes { start_byte, len })
                        .expect("NeedBytes serializes"),
                );
            }
        } else if self.kernel.is_none() && file_size > 0 {
            let len = file_size.min(u64::from(MAX_PULL_BYTES)) as u32;
            if len > 0 {
                return Ok(serde_json::to_string(&AdvanceReplyDto::NeedBytes {
                    start_byte: 0,
                    len,
                })
                .expect("NeedBytes serializes"));
            }
        }

        let eventtime = cursor
            .eventtime
            .filter(|t| t.is_finite())
            .unwrap_or(self.last_eventtime);
        self.last_eventtime = eventtime;

        let active_head = cursor
            .active_physical_head
            .map(i32::from)
            .unwrap_or(self.last_physical_head);
        let head_changed = self.last_physical_head >= 0
            && active_head >= 0
            && active_head != self.last_physical_head;
        self.last_physical_head = active_head;

        let gcode_xyz = cursor.live_xyz_mm.map(|live| {
            let origin = cursor.homing_origin_xyz_mm.unwrap_or([0.0; 3]);
            [
                live[0] - origin[0],
                live[1] - origin[1],
                live[2] - origin[2],
            ]
        });

        let state_lower = cursor.print_state.to_ascii_lowercase();
        let terminal_or_paused = match state_lower.as_str() {
            "paused" => Some("paused"),
            "error" | "cancelled" | "canceled" => Some("error"),
            "complete" => Some("complete"),
            _ => None,
        };

        let mut arc_points: Vec<[f64; 4]> = Vec::new();
        let state_str: &'static str;

        if let Some(fixed_state) = terminal_or_paused {
            if fixed_state == "complete" {
                // Commit any remaining moves in window up to EOF.
                if let Some(last_seq) = self.window.back().map(|m| m.seq) {
                    self.commit_moves_through(last_seq);
                }
            }
            if let Some(pos) = gcode_xyz.or(self.last_matched_xyz) {
                arc_points.push([pos[0], pos[1], pos[2], self.last_matched_dist_mm]);
            }
            state_str = fixed_state;
        } else if let Some(xyz) = gcode_xyz {
            let file_pos = cursor.file_position.unwrap_or(self.window_end_byte);
            let is_dock_or_macro = self.is_toolchange_or_macro(xyz, file_pos, head_changed);
            if is_dock_or_macro {
                // First-class Toolchange / Macro state: animate freely without flagging desync.
                if let Some(prev) = self.last_matched_xyz {
                    arc_points.push([prev[0], prev[1], prev[2], self.last_matched_dist_mm]);
                }
                let step = self
                    .last_matched_xyz
                    .map(|p| {
                        let dx = xyz[0] - p[0];
                        let dy = xyz[1] - p[1];
                        let dz = xyz[2] - p[2];
                        (dx * dx + dy * dy + dz * dz).sqrt()
                    })
                    .unwrap_or(0.0);
                arc_points.push([xyz[0], xyz[1], xyz[2], self.last_matched_dist_mm + step]);
                self.last_matched_xyz = Some(xyz);
                state_str = "toolchange";
            } else if let Some(matched) = self.locate_in_window(xyz, file_pos) {
                self.consecutive_misses = 0;
                self.collect_arc_points(
                    matched.seq,
                    matched.proj_xyz,
                    matched.proj_dist,
                    &mut arc_points,
                );
                self.commit_moves_through(matched.seq);
                self.last_matched_seq = Some(matched.seq);
                self.last_matched_byte = matched.end_byte;
                self.last_matched_dist_mm = matched.proj_dist;
                self.last_matched_xyz = Some(matched.proj_xyz);
                self.last_live_layer = matched.layer_1based;
                state_str = "printing";
            } else {
                self.consecutive_misses = self.consecutive_misses.saturating_add(1);
                if self.consecutive_misses >= DESYNC_MISS_THRESHOLD {
                    // Relax last_matched_byte and attempt Z-band re-acquisition around file_position.
                    self.last_matched_byte = 0;
                    if let Some(reacq) = self.locate_relaxed(xyz, file_pos) {
                        self.consecutive_misses = 0;
                        self.collect_arc_points(
                            reacq.seq,
                            reacq.proj_xyz,
                            reacq.proj_dist,
                            &mut arc_points,
                        );
                        self.commit_moves_through(reacq.seq);
                        self.last_matched_seq = Some(reacq.seq);
                        self.last_matched_byte = reacq.end_byte;
                        self.last_matched_dist_mm = reacq.proj_dist;
                        self.last_matched_xyz = Some(reacq.proj_xyz);
                        self.last_live_layer = reacq.layer_1based;
                        state_str = "printing";
                    } else {
                        arc_points.push([xyz[0], xyz[1], xyz[2], self.last_matched_dist_mm]);
                        self.last_matched_xyz = Some(xyz);
                        state_str = "desync";
                    }
                } else {
                    arc_points.push([xyz[0], xyz[1], xyz[2], self.last_matched_dist_mm]);
                    self.last_matched_xyz = Some(xyz);
                    state_str = "printing";
                }
            }
        } else if let Some(file_pos) = cursor.file_position {
            // Telemetry has file_position without motion_report.live_position: snap by byte offset.
            if let Some(mv) = self.move_at_byte(file_pos) {
                let xyz = [
                    f64::from(mv.end[0]),
                    f64::from(mv.end[1]),
                    f64::from(mv.end[2]),
                ];
                self.collect_arc_points(mv.seq, xyz, mv.end_dist_mm, &mut arc_points);
                self.commit_moves_through(mv.seq);
                self.last_matched_seq = Some(mv.seq);
                self.last_matched_byte = mv.end_byte;
                self.last_matched_dist_mm = mv.end_dist_mm;
                self.last_matched_xyz = Some(xyz);
                self.last_live_layer = mv.layer_1based;
            }
            state_str = "printing";
        } else {
            state_str = "printing";
        }

        let dirty_chunks: Vec<u32> = std::mem::take(&mut self.dirty_chunks).into_iter().collect();
        let evicted_chunks = std::mem::take(&mut self.evicted_chunks);

        Ok(serde_json::to_string(&AdvanceReplyDto::Ready {
            delta: FrameDeltaDto {
                eventtime,
                live_layer: self.last_live_layer.max(1),
                active_physical_head: active_head,
                state: state_str,
                arc_points,
            },
            dirty_chunks,
            evicted_chunks,
        })
        .expect("Ready serializes"))
    }

    fn needed_window_slice(&self, file_pos: u64, file_size: u64) -> Option<(u64, u32)> {
        if file_size == 0 {
            return None;
        }
        // Case 1: Empty window or backward jump before window_start_byte.
        if self.kernel.is_none() || file_pos < self.window_start_byte {
            let anchor_target = file_pos.saturating_sub(CORRIDOR_LOOKBACK_BYTES);
            let start_byte = self
                .plan
                .checkpoint_at_byte(anchor_target)
                .map(|cp| cp.byte_offset)
                .unwrap_or(0)
                .min(file_pos);
            let remaining = file_size.saturating_sub(start_byte);
            if remaining == 0 {
                return None;
            }
            let desired = file_pos
                .saturating_sub(start_byte)
                .saturating_add(u64::from(MIN_PULL_BYTES));
            let len = desired
                .clamp(u64::from(MIN_PULL_BYTES), u64::from(MAX_PULL_BYTES))
                .min(remaining) as u32;
            return (len > 0).then_some((start_byte, len));
        }

        // Case 2: file_pos advanced past window_end_byte.
        if file_pos > self.window_end_byte && self.window_end_byte < file_size {
            let gap = file_pos.saturating_sub(self.window_end_byte);
            // If jumping far ahead (> 4 MiB), anchor to a nearby checkpoint rather than scanning megabytes of thumbnails.
            if gap > 4 * u64::from(MAX_PULL_BYTES) {
                let anchor_target = file_pos.saturating_sub(CORRIDOR_LOOKBACK_BYTES);
                if let Some(cp) = self.plan.checkpoint_at_byte(anchor_target)
                    && cp.byte_offset > self.window_end_byte
                {
                    let start_byte = cp.byte_offset;
                    let remaining = file_size.saturating_sub(start_byte);
                    let desired = file_pos
                        .saturating_sub(start_byte)
                        .saturating_add(u64::from(MIN_PULL_BYTES));
                    let len = desired
                        .clamp(u64::from(MIN_PULL_BYTES), u64::from(MAX_PULL_BYTES))
                        .min(remaining) as u32;
                    return (len > 0).then_some((start_byte, len));
                }
            }
            let start_byte = self.window_end_byte;
            let remaining = file_size.saturating_sub(start_byte);
            let desired = gap.saturating_add(u64::from(MIN_PULL_BYTES));
            let len = desired
                .clamp(u64::from(MIN_PULL_BYTES), u64::from(MAX_PULL_BYTES))
                .min(remaining) as u32;
            return (len > 0).then_some((start_byte, len));
        }

        None
    }

    fn is_toolchange_or_macro(&self, xyz: [f64; 3], file_pos: u64, head_changed: bool) -> bool {
        if head_changed {
            return true;
        }
        // Check if nozzle moved far outside the print's extrusion XY bounds (e.g. U1 rear toolchanger dock at Y > 270 mm).
        if let Some([min_x, min_y, max_x, max_y]) = self.plan.xy_bounds_mm {
            let margin = 12.0;
            if xyz[0] < f64::from(min_x) - margin
                || xyz[0] > f64::from(max_x) + margin
                || xyz[1] < f64::from(min_y) - margin
                || xyz[1] > f64::from(max_y) + margin
            {
                return true;
            }
        }
        // Check proximity to a planned tool change byte offset that has not yet
        // resumed printing past it.
        let near_tc = self.plan.tool_changes.iter().any(|tc| {
            file_pos >= tc.byte_offset.saturating_sub(64)
                && file_pos <= tc.byte_offset.saturating_add(256)
                && self.last_matched_byte <= tc.byte_offset.saturating_add(64)
        });
        if near_tc && self.locate_in_window(xyz, file_pos).is_none() {
            return true;
        }
        false
    }

    fn z_band_mm(&self, file_pos: u64) -> f64 {
        let lh = self
            .plan
            .checkpoint_at_byte(file_pos)
            .map(|cp| f64::from(cp.state.height_mm))
            .filter(|h| h.is_finite() && *h > 0.02 && *h <= 2.0)
            .unwrap_or(0.2);
        (2.0 * lh).max(1.0)
    }

    fn locate_in_window(&self, xyz: [f64; 3], file_pos: u64) -> Option<MatchedMove> {
        let z_band = self.z_band_mm(file_pos);
        let corridor_start = self
            .last_matched_byte
            .max(file_pos.saturating_sub(CORRIDOR_LOOKBACK_BYTES));

        // Pass 1: Klipper lookahead corridor `[corridor_start, file_pos]`.
        if let Some(m) = self.search_moves(xyz, z_band, Some((corridor_start, file_pos)), false) {
            return Some(m);
        }
        // Pass 2: Backward expansion across the entire loaded 240,000-move window within Z-band.
        self.search_moves(xyz, z_band, None, false)
    }

    fn locate_relaxed(&self, xyz: [f64; 3], file_pos: u64) -> Option<MatchedMove> {
        let z_band = self.z_band_mm(file_pos) * 1.5;
        let lo = file_pos.saturating_sub(256 * 1024);
        let hi = file_pos.saturating_add(65_536);
        self.search_moves(xyz, z_band, Some((lo, hi)), true)
            .or_else(|| self.search_moves(xyz, z_band, None, true))
    }

    fn search_moves(
        &self,
        xyz: [f64; 3],
        z_band: f64,
        byte_range: Option<(u64, u64)>,
        allow_wider_xy: bool,
    ) -> Option<MatchedMove> {
        let max_xy_err = if allow_wider_xy {
            MAX_XY_ERROR_MM * 2.0
        } else {
            MAX_XY_ERROR_MM
        };
        let straight = self
            .last_matched_xyz
            .map(|p| (xyz[0] - p[0]).hypot(xyz[1] - p[1]))
            .unwrap_or(0.0);
        let last_d = self.last_matched_dist_mm;
        let mut best: Option<(f64, MatchedMove)> = None;

        for mv in &self.window {
            if let Some((lo, hi)) = byte_range
                && (mv.end_byte < lo || mv.start_byte > hi)
            {
                continue;
            }
            let seg_z = 0.5 * (f64::from(mv.start[2]) + f64::from(mv.end[2]));
            if (seg_z - xyz[2]).abs() > z_band {
                continue;
            }
            let (xy_err, t, proj_xy) = project_xy_segment(
                [xyz[0], xyz[1]],
                [f64::from(mv.start[0]), f64::from(mv.start[1])],
                [f64::from(mv.end[0]), f64::from(mv.end[1])],
            );
            if xy_err > max_xy_err {
                continue;
            }
            let proj_z = f64::from(mv.start[2]) + t * f64::from(mv.end[2] - mv.start[2]);
            let proj_dist = mv.start_dist_mm + t * (mv.end_dist_mm - mv.start_dist_mm);
            let score = xy_err + FORWARD_PROGRESS_WEIGHT * (proj_dist - last_d - straight).abs();
            // Slight preference for non-backward progress when tied.
            let backward_penalty = if proj_dist + 0.05 < last_d { 0.02 } else { 0.0 };
            let total_score = score + backward_penalty;
            let better = match &best {
                Some((best_score, _)) => total_score < *best_score,
                None => true,
            };
            if better {
                best = Some((
                    total_score,
                    MatchedMove {
                        seq: mv.seq,
                        end_byte: mv.end_byte,
                        proj_xyz: [proj_xy[0], proj_xy[1], proj_z],
                        proj_dist,
                        layer_1based: mv.layer_1based,
                    },
                ));
            }
        }
        best.map(|(_, m)| m)
    }

    fn move_at_byte(&self, file_pos: u64) -> Option<WindowMove> {
        let mut candidate: Option<WindowMove> = None;
        for mv in &self.window {
            if mv.start_byte <= file_pos {
                candidate = Some(*mv);
            } else {
                break;
            }
        }
        candidate
    }

    fn collect_arc_points(
        &self,
        target_seq: u64,
        target_xyz: [f64; 3],
        target_dist: f64,
        out: &mut Vec<[f64; 4]>,
    ) {
        if let Some(prev_xyz) = self.last_matched_xyz {
            out.push([
                prev_xyz[0],
                prev_xyz[1],
                prev_xyz[2],
                self.last_matched_dist_mm,
            ]);
        }
        let start_seq = self.last_matched_seq.unwrap_or(0);
        if target_seq > start_seq {
            let mut added = 0usize;
            for mv in &self.window {
                if mv.seq <= start_seq {
                    continue;
                }
                if mv.seq >= target_seq {
                    break;
                }
                if added < 64 {
                    out.push([
                        f64::from(mv.end[0]),
                        f64::from(mv.end[1]),
                        f64::from(mv.end[2]),
                        mv.end_dist_mm,
                    ]);
                    added += 1;
                }
            }
        }
        out.push([target_xyz[0], target_xyz[1], target_xyz[2], target_dist]);
    }

    fn commit_moves_through(&mut self, up_to_seq: u64) {
        if up_to_seq <= self.committed_seq {
            return;
        }
        let mut pending_moves: Vec<WindowMove> = Vec::new();
        for mv in &self.window {
            if mv.seq <= self.committed_seq {
                continue;
            }
            if mv.seq > up_to_seq {
                break;
            }
            if mv.is_extrusion {
                pending_moves.push(*mv);
            }
        }
        self.committed_seq = up_to_seq;

        for mv in pending_moves {
            self.append_ribbon_segment(RibbonSegment {
                p0: mv.start,
                p1: mv.end,
                width_mm: mv.width_mm.clamp(0.15, 2.0),
                height_mm: mv.height_mm.clamp(0.05, 1.2),
                logical_tool: mv.logical_tool,
                object_id: mv.active_object_id,
                layer_1based: mv.layer_1based,
            });
        }
    }

    fn append_ribbon_segment(&mut self, seg: RibbonSegment) {
        let dx = seg.p1[0] - seg.p0[0];
        let dy = seg.p1[1] - seg.p0[1];
        let dz = seg.p1[2] - seg.p0[2];
        if dx * dx + dy * dy + dz * dz < 1e-6 {
            return;
        }

        // Try collinearity merge (0.05 mm perpendicular tolerance) with the last segment in the active chunk.
        if let Some(chunk) = self.chunks.back_mut()
            && let Some(prev) = chunk.segments.last_mut()
            && can_merge_collinear(*prev, seg, COLLINEAR_EPSILON_MM)
        {
            prev.p1 = seg.p1;
            self.dirty_chunks.insert(chunk.chunk_id);
            return;
        }

        // Allocate a new chunk if needed.
        let need_new = self
            .chunks
            .back()
            .is_none_or(|c| c.segments.len() >= MAX_RIBBON_CHUNK_SEGMENTS);
        if need_new {
            let id = self.next_chunk_id;
            self.next_chunk_id = self.next_chunk_id.saturating_add(1);
            self.chunks.push_back(RibbonChunk {
                chunk_id: id,
                segments: Vec::with_capacity(256),
                min_layer: seg.layer_1based,
                max_layer: seg.layer_1based,
            });
        }

        let chunk = self.chunks.back_mut().unwrap();
        chunk.min_layer = chunk.min_layer.min(seg.layer_1based);
        chunk.max_layer = chunk.max_layer.max(seg.layer_1based);
        chunk.segments.push(seg);
        let chunk_id = chunk.chunk_id;
        self.dirty_chunks.insert(chunk_id);
        self.total_active_segments += 1;

        // Enforce <= 120,000 active ribbon segments by evicting oldest chunks.
        while self.total_active_segments > MAX_ACTIVE_RIBBON_SEGMENTS && self.chunks.len() > 1 {
            if let Some(evicted) = self.chunks.pop_front() {
                self.total_active_segments = self
                    .total_active_segments
                    .saturating_sub(evicted.segments.len());
                self.dirty_chunks.remove(&evicted.chunk_id);
                self.evicted_chunks.push(evicted.chunk_id);
                self.ever_evicted_chunks = true;
            }
        }
    }

    /// Time Machine layer cutoff query.
    /// - Returns `{"kind":"preWindow","zMm":...}` when `target_layer` precedes
    ///   either the rolling window or earliest retained GPU ribbon chunk.
    /// - Otherwise returns `{"kind":"inWindow","chunkId":...,"indexCount":...,"tipXyzMm":[...]}`.
    pub fn layer_cutoff(&self, target_layer: u32) -> String {
        let target = target_layer.max(1);
        let earliest_chunk_layer = self.chunks.front().map(|c| c.min_layer);
        let earliest_window_layer = self.window.front().map(|m| m.layer_1based);

        let pre_chunk =
            self.ever_evicted_chunks && earliest_chunk_layer.is_some_and(|l| target < l);
        let pre_window = self.window_truncated && earliest_window_layer.is_some_and(|l| target < l);

        if pre_chunk || pre_window {
            let z_mm = self
                .plan
                .layer_z_mm
                .get(target.saturating_sub(1) as usize)
                .copied()
                .unwrap_or(0.0);
            return serde_json::to_string(&LayerCutoffDto::PreWindow { z_mm })
                .expect("PreWindow serializes");
        }

        let mut cutoff_chunk_id: u32 = 0;
        let mut cutoff_index_count: u32 = 0;
        let mut tip_xyz_mm = [0.0_f32; 3];

        for chunk in &self.chunks {
            if chunk.min_layer > target {
                break;
            }
            let count = chunk
                .segments
                .iter()
                .take_while(|s| s.layer_1based <= target)
                .count();
            if count > 0 {
                cutoff_chunk_id = chunk.chunk_id;
                cutoff_index_count = (count * RIBBON_INDICES_PER_SEGMENT) as u32;
                tip_xyz_mm = chunk.segments[count - 1].p1;
            }
        }

        serde_json::to_string(&LayerCutoffDto::InWindow {
            chunk_id: cutoff_chunk_id,
            index_count: cutoff_index_count,
            tip_xyz_mm,
        })
        .expect("InWindow serializes")
    }

    /// Packs one immutable ribbon chunk into an `OXTW` v1 `kind = 2` (`ribbon_chunk`) packet.
    pub fn prepare_ribbon_chunk(&self, chunk_id: u32) -> Result<Vec<u8>, &'static str> {
        let chunk = self
            .chunks
            .iter()
            .find(|c| c.chunk_id == chunk_id)
            .ok_or("not_found")?;
        Ok(pack_ribbon_chunk_oxtw(
            chunk.chunk_id,
            &chunk.segments,
            &self.palette,
        ))
    }

    /// Double-sided Möller-Trumbore ray-prism intersection in G-code Z-up mm.
    /// Returns the nearest hit `object_id` (`0..=127`), or `-1` on miss.
    pub fn pick_prism(&self, ray_origin: [f32; 3], ray_dir: [f32; 3]) -> i32 {
        if !ray_origin.iter().all(|v| v.is_finite()) || !ray_dir.iter().all(|v| v.is_finite()) {
            return -1;
        }
        let dir_len =
            (ray_dir[0] * ray_dir[0] + ray_dir[1] * ray_dir[1] + ray_dir[2] * ray_dir[2]).sqrt();
        if dir_len < 1e-6 {
            return -1;
        }
        let dir = [
            ray_dir[0] / dir_len,
            ray_dir[1] / dir_len,
            ray_dir[2] / dir_len,
        ];

        let mut best_t = f32::INFINITY;
        let mut best_obj: i32 = -1;
        for tri in &self.prism_tris {
            if let Some(t) = ray_triangle_double_sided(ray_origin, dir, tri.a, tri.b, tri.c)
                && t < best_t
            {
                best_t = t;
                best_obj = i32::from(tri.object_id);
            }
        }
        best_obj
    }
}

#[derive(Debug, Clone, Copy)]
struct MatchedMove {
    seq: u64,
    end_byte: u64,
    proj_xyz: [f64; 3],
    proj_dist: f64,
    layer_1based: u32,
}

/// Projects point `p` onto 2D segment `a -> b`, returning `(distance, t, closest_xy)`.
fn project_xy_segment(p: [f64; 2], a: [f64; 2], b: [f64; 2]) -> (f64, f64, [f64; 2]) {
    let abx = b[0] - a[0];
    let aby = b[1] - a[1];
    let len_sq = abx * abx + aby * aby;
    let t = if len_sq <= 1e-12 {
        0.0
    } else {
        (((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / len_sq).clamp(0.0, 1.0)
    };
    let cx = a[0] + t * abx;
    let cy = a[1] + t * aby;
    ((p[0] - cx).hypot(p[1] - cy), t, [cx, cy])
}

/// Whether `prev` and `next` are contiguous, share attributes, and the shared
/// joint deviates by `<= epsilon_mm` from the merged chord `prev.p0 -> next.p1`.
pub(crate) fn can_merge_collinear(
    prev: RibbonSegment,
    next: RibbonSegment,
    epsilon_mm: f32,
) -> bool {
    if prev.layer_1based != next.layer_1based
        || prev.logical_tool != next.logical_tool
        || prev.object_id != next.object_id
        || (prev.width_mm - next.width_mm).abs() > 0.02
        || (prev.height_mm - next.height_mm).abs() > 0.02
    {
        return false;
    }
    let gap_sq = dist_sq3(prev.p1, next.p0);
    if gap_sq > 1e-4 {
        return false;
    }
    let chord = sub3(next.p1, prev.p0);
    let chord_len_sq = dot3(chord, chord);
    if chord_len_sq < 1e-6 {
        return false;
    }
    let v = sub3(prev.p1, prev.p0);
    let t = dot3(v, chord) / chord_len_sq;
    if !(0.0..=1.0).contains(&t) {
        return false;
    }
    let proj = [
        prev.p0[0] + t * chord[0],
        prev.p0[1] + t * chord[1],
        prev.p0[2] + t * chord[2],
    ];
    dist_sq3(prev.p1, proj) <= epsilon_mm * epsilon_mm
}

/// Packs ribbon segments into an `OXTW` v1 `kind = 2` (`ribbon_chunk`) packet
/// using 3-face open-end beveled tent cross-sections (`12` verts, `18` `u16`
/// indices per segment) with CPU linear-space directional shading re-encoded to
/// sRGB `UBYTE4` (`a = 0`).
pub(crate) fn pack_ribbon_chunk_oxtw(
    chunk_id: u32,
    segments: &[RibbonSegment],
    palette: &TwinPalette,
) -> Vec<u8> {
    let seg_count = segments.len().min(MAX_RIBBON_CHUNK_SEGMENTS);
    let vertex_count = (seg_count * RIBBON_VERTS_PER_SEGMENT) as u32;
    let index_count = (seg_count * RIBBON_INDICES_PER_SEGMENT) as u32;
    let idx_bytes = (index_count as usize) * 2;
    let idx_padded = align4(idx_bytes);
    let obj_padded = align4(seg_count);
    let total_bytes = HEADER_BYTES
        + (vertex_count as usize) * RIBBON_VERTEX_STRIDE
        + idx_padded
        + obj_padded
        + seg_count * 4;

    let mut out = Vec::with_capacity(total_bytes);
    write_oxtw_header(
        &mut out,
        OxtwHeader {
            kind: KIND_RIBBON_CHUNK,
            chunk_id,
            vertex_count,
            index_count,
            segment_count: seg_count as u32,
            origin_mm: [0.0; 3],
            quant_scale: 1.0,
        },
    );

    // Directional light vector L = normalize(0.4, 0.8, 0.45) in G-code Z-up space.
    let light = normalize3([0.4, 0.8, 0.45]);

    // Emit vertices (12 unshared verts per segment).
    for seg in &segments[..seg_count] {
        let base_rgb = palette.linear_rgb_for_logical_tool(seg.logical_tool);
        let dx = seg.p1[0] - seg.p0[0];
        let dy = seg.p1[1] - seg.p0[1];
        let xy_len = (dx * dx + dy * dy).sqrt();
        let (fx, fy) = if xy_len > 1e-5 {
            (dx / xy_len, dy / xy_len)
        } else {
            (1.0, 0.0)
        };
        // Right vector R = (fy, -fx, 0) so R x F = +Z.
        let rx = fy;
        let ry = -fx;

        let ht = 0.3 * seg.width_mm;
        let hb = 0.5 * seg.width_mm;
        let h = seg.height_mm;

        let tl0 = [seg.p0[0] - rx * ht, seg.p0[1] - ry * ht, seg.p0[2]];
        let tr0 = [seg.p0[0] + rx * ht, seg.p0[1] + ry * ht, seg.p0[2]];
        let tl1 = [seg.p1[0] - rx * ht, seg.p1[1] - ry * ht, seg.p1[2]];
        let tr1 = [seg.p1[0] + rx * ht, seg.p1[1] + ry * ht, seg.p1[2]];

        let bl0 = [seg.p0[0] - rx * hb, seg.p0[1] - ry * hb, seg.p0[2] - h];
        let br0 = [seg.p0[0] + rx * hb, seg.p0[1] + ry * hb, seg.p0[2] - h];
        let bl1 = [seg.p1[0] - rx * hb, seg.p1[1] - ry * hb, seg.p1[2] - h];
        let br1 = [seg.p1[0] + rx * hb, seg.p1[1] + ry * hb, seg.p1[2] - h];

        let n_top = [0.0, 0.0, 1.0];
        let bevel_r = hb - ht;
        let n_left = normalize3([-rx * h, -ry * h, bevel_r]);
        let n_right = normalize3([rx * h, ry * h, bevel_r]);

        let c_top = shade_to_srgb_u8(base_rgb, n_top, light);
        let c_left = shade_to_srgb_u8(base_rgb, n_left, light);
        let c_right = shade_to_srgb_u8(base_rgb, n_right, light);

        // Top quad: TL0, TR0, TR1, TL1
        for p in [tl0, tr0, tr1, tl1] {
            write_ribbon_vert(&mut out, p, c_top);
        }
        // Left beveled wall: BL0, TL0, TL1, BL1
        for p in [bl0, tl0, tl1, bl1] {
            write_ribbon_vert(&mut out, p, c_left);
        }
        // Right beveled wall: TR0, BR0, BR1, TR1
        for p in [tr0, br0, br1, tr1] {
            write_ribbon_vert(&mut out, p, c_right);
        }
    }

    // Emit u16 indices (18 per segment = 3 quads * 6 indices, CCW outward).
    for s in 0..seg_count {
        let b = (s * RIBBON_VERTS_PER_SEGMENT) as u16;
        for q in 0..3u16 {
            let qb = b + q * 4;
            for idx in [qb, qb + 1, qb + 2, qb, qb + 2, qb + 3] {
                out.extend_from_slice(&idx.to_le_bytes());
            }
        }
    }
    out.resize(out.len() + (idx_padded - idx_bytes), 0);

    // Tail 1: segment_object_ids: [u8; segment_count] padded to 4-byte boundary.
    for seg in &segments[..seg_count] {
        out.push(seg.object_id);
    }
    out.resize(out.len() + (obj_padded - seg_count), 0);

    // Tail 2: segment_layers: [u32; segment_count] (4-byte aligned).
    for seg in &segments[..seg_count] {
        out.extend_from_slice(&seg.layer_1based.to_le_bytes());
    }

    out
}

#[inline]
fn write_ribbon_vert(out: &mut Vec<u8>, p: [f32; 3], rgba: [u8; 4]) {
    out.extend_from_slice(&p[0].to_le_bytes());
    out.extend_from_slice(&p[1].to_le_bytes());
    out.extend_from_slice(&p[2].to_le_bytes());
    out.extend_from_slice(&rgba);
}

#[inline]
fn shade_to_srgb_u8(base_linear: [f32; 3], normal: [f32; 3], light: [f32; 3]) -> [u8; 4] {
    let ndotl = dot3(normal, light).max(0.0);
    let shade = 0.35 + 0.65 * ndotl;
    [
        linear_to_srgb_u8(base_linear[0] * shade),
        linear_to_srgb_u8(base_linear[1] * shade),
        linear_to_srgb_u8(base_linear[2] * shade),
        0, // a = 0 selects straight vertex sRGB in unmodified Filament opaque.mat
    ]
}

fn srgb_u8_to_linear_floored(srgb: [u8; 3]) -> [f32; 3] {
    let mut lin = [
        srgb_to_linear(f32::from(srgb[0]) / 255.0),
        srgb_to_linear(f32::from(srgb[1]) / 255.0),
        srgb_to_linear(f32::from(srgb[2]) / 255.0),
    ];
    let lum = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
    if lum < DARK_FILAMENT_LUMINANCE_FLOOR {
        let lift = DARK_FILAMENT_LUMINANCE_FLOOR - lum;
        lin[0] = (lin[0] + lift).min(1.0);
        lin[1] = (lin[1] + lift).min(1.0);
        lin[2] = (lin[2] + lift).min(1.0);
    }
    lin
}

#[inline]
fn srgb_to_linear(c: f32) -> f32 {
    let c = c.clamp(0.0, 1.0);
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

#[inline]
fn linear_to_srgb_u8(l: f32) -> u8 {
    let l = l.clamp(0.0, 1.0);
    let s = if l <= 0.0031308 {
        l * 12.92
    } else {
        1.055 * l.powf(1.0 / 2.4) - 0.055
    };
    (s.clamp(0.0, 1.0) * 255.0).round() as u8
}

fn parse_hex_rgb(raw: &str) -> Option<[u8; 3]> {
    let hex = raw.trim().strip_prefix('#').unwrap_or(raw.trim());
    if hex.len() != 6 && hex.len() != 8 {
        return None;
    }
    let r = u8::from_str_radix(&hex[0..2], 16).ok()?;
    let g = u8::from_str_radix(&hex[2..4], 16).ok()?;
    let b = u8::from_str_radix(&hex[4..6], 16).ok()?;
    Some([r, g, b])
}

/// Double-sided Möller-Trumbore ray-triangle intersection returning hit distance `t >= 0`.
fn ray_triangle_double_sided(
    origin: [f32; 3],
    dir: [f32; 3],
    a: [f32; 3],
    b: [f32; 3],
    c: [f32; 3],
) -> Option<f32> {
    let e1 = sub3(b, a);
    let e2 = sub3(c, a);
    let pvec = cross3(dir, e2);
    let det = dot3(e1, pvec);
    if det.abs() < 1e-7 {
        return None;
    }
    let inv_det = 1.0 / det;
    let tvec = sub3(origin, a);
    let u = dot3(tvec, pvec) * inv_det;
    if !(0.0..=1.0).contains(&u) {
        return None;
    }
    let qvec = cross3(tvec, e1);
    let v = dot3(dir, qvec) * inv_det;
    if v < 0.0 || u + v > 1.0 {
        return None;
    }
    let t = dot3(e2, qvec) * inv_det;
    (t >= 0.0).then_some(t)
}

#[inline]
fn sub3(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
#[inline]
fn dot3(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
#[inline]
fn cross3(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
#[inline]
fn dist_sq3(a: [f32; 3], b: [f32; 3]) -> f32 {
    let d = sub3(a, b);
    dot3(d, d)
}
#[inline]
fn normalize3(v: [f32; 3]) -> [f32; 3] {
    let len = dot3(v, v).sqrt();
    if len > 1e-6 {
        [v[0] / len, v[1] / len, v[2] / len]
    } else {
        [0.0, 0.0, 1.0]
    }
}
