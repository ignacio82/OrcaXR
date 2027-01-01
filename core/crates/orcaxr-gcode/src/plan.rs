//! Single-pass bounded-memory `LivePrintPlan` (Phase A: `<= 1,088 KiB` sub-tables).
//!
//! Streams raw G-code bytes through [`LineKernel`] and [`SliceTally`] (dropped in
//! [`LivePrintPlanBuilder::finish`] so its `384 KiB` trailer buffer is never retained),
//! building bounded tables for:
//! - Checkpoints (`<= 4,096` entries × `<= 128 B = 512 KiB`) for `M73`/filament ETA and
//!   Wave 4 windowed byte-seek recovery.
//! - Tool changes (`<= 12,288` entries × `32 B = 384 KiB`) for Upcoming Tool Changes.
//! - Objects & layer heights (`<= 128` objects, `<= 4,096` layers, `<= 192 KiB`).
//! - 20-bucket 5% `progress_segments` for multi-color Android Live Updates.
use crate::{
    artifact::SliceTally,
    line_kernel::{
        KernelEvent, KinematicState, LineKernel, MoveRecord, NO_OBJECT_ID, ROLE_INFILL,
        ROLE_INNER_WALL, ROLE_PRIME_TOWER, ROLE_UNKNOWN, is_outer_visible_role,
    },
    twin::{RibbonSegment, TwinPalette, can_merge_collinear, pack_ribbon_chunk_oxtw},
    twin_layout::{
        GHOST_LOGICAL_TOOL_MASK, GHOST_OBJECT_ID_SHIFT, GHOST_PRIME_TOWER_FLAG,
        GHOST_STRIP_BREAK_FLAG, GHOST_VERTEX_STRIDE, HEADER_BYTES, KIND_EXCLUDE_PRISMS,
        KIND_GHOST_LINES, MAGIC, MAX_GHOST_VERTICES, MAX_PRISM_VERTICES, MAX_RIBBON_CHUNK_SEGMENTS,
        PRISM_VERTEX_STRIDE, UNASSIGNED_OBJECT_ID, VERSION, align4,
    },
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Hard Phase A table caps (`<= 1,088 KiB` total).
pub const MAX_CHECKPOINTS: usize = 4_096;
pub const MAX_TOOL_CHANGES: usize = 12_288;
pub const MAX_OBJECTS: usize = 128;
pub const MAX_LAYERS: usize = 4_096;
pub const SUB_LAYER_ANCHOR_STEP_BYTES: u64 = 256 * 1024;
const INITIAL_GHOST_QUANT_SCALE: f32 = 100.0;
const MIN_GHOST_QUANT_SCALE: f32 = 1.0 / 32_767.0;

/// Anchored `i16` ghost polyline vertex (`8 B`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(C)]
pub struct GhostVertex {
    pub pos_i16: [i16; 3],
    pub tool_flags: u16,
}

/// One triangle of an extruded `[0, max_z]` `EXCLUDE_OBJECT` prism in G-code Z-up mm.
#[derive(Debug, Clone, Copy)]
pub struct ExcludePrismTriangle {
    pub a: [f32; 3],
    pub b: [f32; 3],
    pub c: [f32; 3],
    pub object_id: u8,
}

/// One checkpoint anchor (`<= 128 B`) enabling O(log N) ETA lookup and Wave 4 seeks.
#[derive(Debug, Clone, Copy)]
pub struct LiveCheckpoint {
    pub byte_offset: u64,
    pub is_layer_anchor: bool,
    pub state: KinematicState,
}

/// One tool-change record (`32 B`) for the next-8 Upcoming Tool Changes list.
#[derive(Debug, Clone, Copy)]
pub struct ToolChangeEntry {
    pub byte_offset: u64,
    pub layer_1based: u32,
    pub logical_tool: u8,
    pub m73_remaining_s: Option<u32>,
    pub cum_filament_mm: f64,
}

/// One `EXCLUDE_OBJECT_DEFINE` object summary.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanObject {
    pub id: u8,
    pub name: String,
    pub min_z: f32,
    pub max_z: f32,
    pub polygon: Vec<[f32; 2]>,
}

/// Finished, immutable, bounded-memory print plan shared via `Arc<LivePrintPlan>`.
#[derive(Debug, Clone)]
pub struct LivePrintPlan {
    pub file_size: u64,
    pub bytes_processed: u64,
    pub total_layers: u32,
    pub total_filament_mm: f64,
    pub per_tool_filament_mm: [f64; 16],
    pub per_tool_filament_g: Option<[f64; 16]>,
    pub layer_z_mm: Vec<f32>,
    pub progress_segments: [i8; 20],
    pub checkpoints: Vec<LiveCheckpoint>,
    pub tool_changes: Vec<ToolChangeEntry>,
    pub objects: Vec<PlanObject>,
    pub warnings: Vec<String>,
    /// Phase B anchored `i16` outer-visible ghost outline (`<= 120,000 × 8 B = 937.5 KiB`).
    pub ghost_origin_mm: [f32; 3],
    pub ghost_quant_scale: f32,
    pub ghost_verts: Vec<GhostVertex>,
    /// `[min_x, min_y, max_x, max_y]` extrusion XY bounds in mm (for fallback bed centering).
    pub xy_bounds_mm: Option<[f32; 4]>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PlanSummaryDto<'a> {
    total_layers: u32,
    total_filament_mm: f64,
    per_tool_filament_mm: [f64; 16],
    per_tool_filament_g: Option<[f64; 16]>,
    layer_z_mm: &'a [f32],
    progress_segments: [i8; 20],
    objects: &'a [PlanObject],
    warnings: &'a [String],
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToolMapEntryDto {
    logical_slot: u16,
    physical_head: u16,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpcomingToolChangeDto {
    physical_head: u16,
    layer: u32,
    eta_s: Option<f64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LiveQueryDto {
    eta_s: Option<f64>,
    eta_source: &'static str,
    upcoming_tool_changes: Vec<UpcomingToolChangeDto>,
}

/// Streaming builder producing [`LivePrintPlan`] in one raw-byte pass.
pub struct LivePrintPlanBuilder {
    file_size: u64,
    kernel: LineKernel,
    tally: SliceTally,
    checkpoints: Vec<LiveCheckpoint>,
    last_checkpoint_byte: u64,
    tool_changes: Vec<ToolChangeEntry>,
    objects: Vec<PlanObject>,
    object_ids: HashMap<String, u8>,
    per_tool_filament_mm: [f64; 16],
    bucket_e: [[f64; 16]; 20],
    layer_z_mm: Vec<f32>,
    warnings: Vec<String>,
    warned_high_tool: bool,
    sub_layer_thinned: bool,
    layer_stride: u32,
    // Phase B anchored i16 ghost polylines (bounded <= 120,000 × 8 B via try_reserve_exact).
    ghost_origin_mm: Option<[f32; 3]>,
    ghost_quant_scale: f32,
    ghost_verts: Vec<GhostVertex>,
    ghost_last_end: Option<[f32; 3]>,
    ghost_last_meta: u16,
    ghost_stride: u32,
    ghost_seen_moves: u64,
    saw_explicit_role: bool,
    xy_bounds_mm: Option<[f32; 4]>,
}

impl LivePrintPlanBuilder {
    pub fn new(file_size: u64) -> Self {
        let mut checkpoints = Vec::with_capacity(64);
        checkpoints.push(LiveCheckpoint {
            byte_offset: 0,
            is_layer_anchor: true,
            state: KinematicState::default(),
        });
        Self {
            file_size,
            kernel: LineKernel::new(),
            tally: SliceTally::new(),
            checkpoints,
            last_checkpoint_byte: 0,
            tool_changes: Vec::new(),
            objects: Vec::new(),
            object_ids: HashMap::new(),
            per_tool_filament_mm: [0.0; 16],
            bucket_e: [[0.0; 16]; 20],
            layer_z_mm: Vec::new(),
            warnings: Vec::new(),
            warned_high_tool: false,
            sub_layer_thinned: false,
            layer_stride: 1,
            ghost_origin_mm: None,
            ghost_quant_scale: INITIAL_GHOST_QUANT_SCALE,
            ghost_verts: Vec::new(),
            ghost_last_end: None,
            ghost_last_meta: 0,
            ghost_stride: 1,
            ghost_seen_moves: 0,
            saw_explicit_role: false,
            xy_bounds_mm: None,
        }
    }

    pub fn push(&mut self, chunk: &[u8]) {
        self.tally.push(chunk);
        let mut kernel = std::mem::take(&mut self.kernel);
        kernel.push(chunk, |state, event| match event {
            KernelEvent::Move(mv) => self.on_move(mv, state),
            KernelEvent::LayerChange {
                byte_offset,
                layer_1based,
                z_mm,
            } => self.on_layer_change(byte_offset, layer_1based, z_mm, state),
            KernelEvent::ToolChange {
                byte_offset,
                layer_1based,
                logical_tool,
                m73_remaining_s,
                cum_filament_mm,
            } => self.on_tool_change(
                byte_offset,
                layer_1based,
                logical_tool,
                m73_remaining_s,
                cum_filament_mm,
            ),
            KernelEvent::ExcludeObjectDefine { name, polygon } => {
                self.on_object_define(name, polygon);
            }
            KernelEvent::ExcludeObjectStart { name } => {
                state.active_object_id = self
                    .object_ids
                    .get(name)
                    .copied()
                    .map(u16::from)
                    .unwrap_or(NO_OBJECT_ID);
            }
            KernelEvent::ExcludeObjectEnd => {
                state.active_object_id = NO_OBJECT_ID;
            }
        });
        self.kernel = kernel;
    }

    pub fn finish(mut self) -> LivePrintPlan {
        let mut kernel = std::mem::take(&mut self.kernel);
        kernel.finish(|state, event| match event {
            KernelEvent::Move(mv) => self.on_move(mv, state),
            KernelEvent::LayerChange {
                byte_offset,
                layer_1based,
                z_mm,
            } => self.on_layer_change(byte_offset, layer_1based, z_mm, state),
            KernelEvent::ToolChange {
                byte_offset,
                layer_1based,
                logical_tool,
                m73_remaining_s,
                cum_filament_mm,
            } => self.on_tool_change(
                byte_offset,
                layer_1based,
                logical_tool,
                m73_remaining_s,
                cum_filament_mm,
            ),
            KernelEvent::ExcludeObjectDefine { name, polygon } => {
                self.on_object_define(name, polygon);
            }
            KernelEvent::ExcludeObjectStart { name } => {
                state.active_object_id = self
                    .object_ids
                    .get(name)
                    .copied()
                    .map(u16::from)
                    .unwrap_or(NO_OBJECT_ID);
            }
            KernelEvent::ExcludeObjectEnd => {
                state.active_object_id = NO_OBJECT_ID;
            }
        });
        let bytes_processed = kernel.bytes_read();
        let total_filament_mm = kernel.state.cum_filament_mm;
        let total_layers = if !self.layer_z_mm.is_empty() {
            self.layer_z_mm.len() as u32
        } else {
            kernel.state.layer_1based.max(1)
        };

        // Extract `per_tool_filament_g` from SliceTally and immediately drop SliceTally
        // (releasing its 384 KiB trailer buffer before retaining LivePrintPlan).
        let per_tool_filament_g = self.extract_per_tool_weights_g();
        drop(self.tally);

        // Finalize object Z bounds (defaulting unextruded objects to [0.0, 0.0]).
        for obj in &mut self.objects {
            if obj.min_z > obj.max_z {
                obj.min_z = 0.0;
                obj.max_z = 0.0;
            }
        }

        let progress_segments = compute_progress_segments(
            self.file_size,
            bytes_processed,
            &self.bucket_e,
            &self.per_tool_filament_mm,
        );

        self.ghost_verts.shrink_to_fit();

        LivePrintPlan {
            file_size: self.file_size,
            bytes_processed,
            total_layers,
            total_filament_mm,
            per_tool_filament_mm: self.per_tool_filament_mm,
            per_tool_filament_g,
            layer_z_mm: self.layer_z_mm,
            progress_segments,
            checkpoints: self.checkpoints,
            tool_changes: self.tool_changes,
            objects: self.objects,
            warnings: self.warnings,
            ghost_origin_mm: self.ghost_origin_mm.unwrap_or([0.0; 3]),
            ghost_quant_scale: self.ghost_quant_scale,
            ghost_verts: self.ghost_verts,
            xy_bounds_mm: self.xy_bounds_mm,
        }
    }

    fn extract_per_tool_weights_g(&self) -> Option<[f64; 16]> {
        let summary = self.tally.summary()?;
        let mut weights = [0.0_f64; 16];
        let mut any = false;
        for entry in summary.per_tool {
            let idx = entry.tool_index as usize;
            if idx < 16
                && let Some(g) = entry.weight_g
                && g.is_finite()
                && g > 0.0
            {
                weights[idx] = g;
                any = true;
            }
        }
        any.then_some(weights)
    }

    fn on_move(&mut self, mv: MoveRecord, state: &KinematicState) {
        if let Some(m73_s) = state.m73_remaining_s
            && let Some(last) = self.checkpoints.last_mut()
            && last.state.layer_1based == state.layer_1based
            && last.state.m73_remaining_s.is_none()
        {
            last.state.m73_remaining_s = Some(m73_s);
        }
        if mv.is_extrusion && mv.delta_e_mm > 0.0 {
            let tool = usize::from(mv.logical_tool);
            if tool < 16 {
                self.per_tool_filament_mm[tool] += mv.delta_e_mm;
                if self.file_size > 0 && mv.start_byte < self.file_size {
                    let bucket = ((u128::from(mv.start_byte) * 20) / u128::from(self.file_size))
                        .min(19) as usize;
                    self.bucket_e[bucket][tool] += mv.delta_e_mm;
                }
            } else if !self.warned_high_tool {
                self.warned_high_tool = true;
                self.warnings
                    .push("Tools T16–T63 are omitted from the 16-head summary arrays.".to_owned());
            }

            if mv.active_object_id != NO_OBJECT_ID
                && let Some(obj) = self.objects.get_mut(usize::from(mv.active_object_id))
            {
                let z = mv.end[2];
                if z < obj.min_z {
                    obj.min_z = z;
                }
                if z > obj.max_z {
                    obj.max_z = z;
                }
            }

            // Record initial layer Z if layer_z_mm is shorter than layer_1based.
            let layer_idx = mv.layer_1based.saturating_sub(1) as usize;
            if layer_idx < MAX_LAYERS {
                if self.layer_z_mm.len() <= layer_idx {
                    self.layer_z_mm.resize(layer_idx + 1, mv.end[2]);
                } else {
                    self.layer_z_mm[layer_idx] = mv.end[2];
                }
            }

            // Track XY extrusion bounds and Phase B outer-visible ghost polylines.
            self.record_xy_bounds(mv.start);
            self.record_xy_bounds(mv.end);
            if mv.role_id != ROLE_UNKNOWN {
                self.saw_explicit_role = true;
            }
            let outer_visible = is_outer_visible_role(mv.role_id)
                || (!self.saw_explicit_role && mv.role_id == ROLE_UNKNOWN);
            if outer_visible {
                self.record_ghost_move(mv);
            }
        }

        // Sub-layer anchor roughly every 256 KiB of G-code.
        if !self.sub_layer_thinned
            && mv.start_byte.saturating_sub(self.last_checkpoint_byte)
                >= SUB_LAYER_ANCHOR_STEP_BYTES
        {
            self.push_checkpoint(LiveCheckpoint {
                byte_offset: mv.start_byte,
                is_layer_anchor: false,
                state: *state,
            });
        }
    }

    fn on_layer_change(
        &mut self,
        byte_offset: u64,
        layer_1based: u32,
        z_mm: f32,
        state: &KinematicState,
    ) {
        let idx = layer_1based.saturating_sub(1) as usize;
        if idx < MAX_LAYERS {
            if self.layer_z_mm.len() <= idx {
                self.layer_z_mm.resize(idx + 1, z_mm);
            } else {
                self.layer_z_mm[idx] = z_mm;
            }
        }
        if layer_1based == 1 || (layer_1based.saturating_sub(1)).is_multiple_of(self.layer_stride) {
            self.push_checkpoint(LiveCheckpoint {
                byte_offset,
                is_layer_anchor: true,
                state: *state,
            });
        }
    }

    fn on_tool_change(
        &mut self,
        byte_offset: u64,
        layer_1based: u32,
        logical_tool: u8,
        m73_remaining_s: Option<u32>,
        cum_filament_mm: f64,
    ) {
        if logical_tool >= 16 && !self.warned_high_tool {
            self.warned_high_tool = true;
            self.warnings
                .push("Tools T16–T63 are omitted from the 16-head summary arrays.".to_owned());
        }
        if self.tool_changes.len() < MAX_TOOL_CHANGES {
            self.tool_changes.push(ToolChangeEntry {
                byte_offset,
                layer_1based,
                logical_tool,
                m73_remaining_s,
                cum_filament_mm,
            });
        }
    }

    fn on_object_define(&mut self, name: &str, polygon: Vec<[f32; 2]>) {
        if name.is_empty()
            || self.objects.len() >= MAX_OBJECTS
            || self.object_ids.contains_key(name)
        {
            return;
        }
        let id = self.objects.len() as u8;
        self.object_ids.insert(name.to_owned(), id);
        self.objects.push(PlanObject {
            id,
            name: name.to_owned(),
            min_z: f32::INFINITY,
            max_z: f32::NEG_INFINITY,
            polygon,
        });
    }

    fn push_checkpoint(&mut self, cp: LiveCheckpoint) {
        if self.checkpoints.len() >= MAX_CHECKPOINTS {
            self.thin_checkpoints();
        }
        if self.checkpoints.len() < MAX_CHECKPOINTS {
            self.last_checkpoint_byte = cp.byte_offset;
            self.checkpoints.push(cp);
        }
    }

    /// Thin sub-layer anchors first on overflow; if still full, thin layer anchors
    /// by power-of-2 stride so `checkpoints.len() <= MAX_CHECKPOINTS` holds strictly.
    fn thin_checkpoints(&mut self) {
        if !self.sub_layer_thinned {
            self.sub_layer_thinned = true;
            self.checkpoints.retain(|cp| cp.is_layer_anchor);
            if self.checkpoints.len() < MAX_CHECKPOINTS {
                return;
            }
        }
        self.layer_stride = self.layer_stride.saturating_mul(2).max(2);
        let mut kept = Vec::with_capacity(self.checkpoints.len() / 2 + 1);
        for (i, cp) in self.checkpoints.iter().enumerate() {
            if i == 0 || i % 2 == 0 {
                kept.push(*cp);
            }
        }
        self.checkpoints = kept;
    }

    fn record_xy_bounds(&mut self, p: [f32; 3]) {
        if !p[0].is_finite() || !p[1].is_finite() {
            return;
        }
        match &mut self.xy_bounds_mm {
            Some(b) => {
                b[0] = b[0].min(p[0]);
                b[1] = b[1].min(p[1]);
                b[2] = b[2].max(p[0]);
                b[3] = b[3].max(p[1]);
            }
            None => {
                self.xy_bounds_mm = Some([p[0], p[1], p[0], p[1]]);
            }
        }
    }

    fn record_ghost_move(&mut self, mv: MoveRecord) {
        if !mv.start.iter().all(|v| v.is_finite()) || !mv.end.iter().all(|v| v.is_finite()) {
            return;
        }
        let idx = self.ghost_seen_moves;
        self.ghost_seen_moves += 1;
        if self.ghost_stride > 1 && !idx.is_multiple_of(u64::from(self.ghost_stride)) {
            self.ghost_last_end = None;
            return;
        }

        let origin = *self.ghost_origin_mm.get_or_insert(mv.start);
        self.ensure_ghost_scale_fits(origin, mv.start);
        self.ensure_ghost_scale_fits(origin, mv.end);

        let obj_u8 = if mv.active_object_id < MAX_OBJECTS as u16 {
            mv.active_object_id as u8
        } else {
            UNASSIGNED_OBJECT_ID
        };
        let prime_flag = if mv.role_id == ROLE_PRIME_TOWER {
            GHOST_PRIME_TOWER_FLAG
        } else {
            0
        };
        let base_meta = (u16::from(mv.logical_tool) & GHOST_LOGICAL_TOOL_MASK)
            | prime_flag
            | (u16::from(obj_u8) << GHOST_OBJECT_ID_SHIFT);

        let contiguous = self.ghost_last_meta == base_meta
            && self.ghost_last_end.is_some_and(|prev| {
                let dx = prev[0] - mv.start[0];
                let dy = prev[1] - mv.start[1];
                let dz = prev[2] - mv.start[2];
                dx * dx + dy * dy + dz * dz <= 1e-4
            });

        if !contiguous {
            let start_pos = quantize_ghost_point(origin, self.ghost_quant_scale, mv.start);
            self.push_ghost_vertex(GhostVertex {
                pos_i16: start_pos,
                tool_flags: base_meta | GHOST_STRIP_BREAK_FLAG,
            });
        }
        let end_pos = quantize_ghost_point(origin, self.ghost_quant_scale, mv.end);
        self.push_ghost_vertex(GhostVertex {
            pos_i16: end_pos,
            tool_flags: base_meta,
        });
        self.ghost_last_end = Some(mv.end);
        self.ghost_last_meta = base_meta;
    }

    fn ensure_ghost_scale_fits(&mut self, origin: [f32; 3], pt: [f32; 3]) {
        loop {
            let fits =
                (0..3).all(|i| ((pt[i] - origin[i]) * self.ghost_quant_scale).abs() <= 32_767.0);
            if fits || self.ghost_quant_scale <= MIN_GHOST_QUANT_SCALE {
                break;
            }
            self.ghost_quant_scale = (self.ghost_quant_scale * 0.5).max(MIN_GHOST_QUANT_SCALE);
            for v in &mut self.ghost_verts {
                v.pos_i16[0] >>= 1;
                v.pos_i16[1] >>= 1;
                v.pos_i16[2] >>= 1;
            }
        }
    }

    fn push_ghost_vertex(&mut self, vert: GhostVertex) {
        if self.ghost_verts.len() >= MAX_GHOST_VERTICES {
            self.thin_ghost_verts();
        }
        if self.ghost_verts.len() >= MAX_GHOST_VERTICES {
            return;
        }
        if self.ghost_verts.len() == self.ghost_verts.capacity() {
            let grow = if self.ghost_verts.capacity() == 0 {
                4_096
            } else {
                self.ghost_verts
                    .capacity()
                    .min(MAX_GHOST_VERTICES - self.ghost_verts.len())
            };
            if self.ghost_verts.try_reserve_exact(grow).is_err() {
                return;
            }
        }
        self.ghost_verts.push(vert);
    }

    fn thin_ghost_verts(&mut self) {
        self.ghost_stride = self.ghost_stride.saturating_mul(2).max(2);
        let new_len_est = self.ghost_verts.len() / 2 + 1;
        let mut kept = Vec::new();
        if kept.try_reserve_exact(new_len_est).is_err() {
            return;
        }
        let mut carry_break = true;
        for (i, &v) in self.ghost_verts.iter().enumerate() {
            if (v.tool_flags & GHOST_STRIP_BREAK_FLAG) != 0 {
                carry_break = true;
            }
            if i % 2 == 0 {
                let mut adjusted = v;
                if carry_break {
                    adjusted.tool_flags |= GHOST_STRIP_BREAK_FLAG;
                    carry_break = false;
                }
                kept.push(adjusted);
            }
        }
        self.ghost_verts = kept;
        self.ghost_last_end = None;
    }
}

#[inline]
fn quantize_ghost_point(origin: [f32; 3], scale: f32, pt: [f32; 3]) -> [i16; 3] {
    [
        ((pt[0] - origin[0]) * scale)
            .round()
            .clamp(-32_767.0, 32_767.0) as i16,
        ((pt[1] - origin[1]) * scale)
            .round()
            .clamp(-32_767.0, 32_767.0) as i16,
        ((pt[2] - origin[2]) * scale)
            .round()
            .clamp(-32_767.0, 32_767.0) as i16,
    ]
}

/// Header fields for an `OXTW` v1 packet.
pub(crate) struct OxtwHeader {
    pub kind: u16,
    pub chunk_id: u32,
    pub vertex_count: u32,
    pub index_count: u32,
    pub segment_count: u32,
    pub origin_mm: [f32; 3],
    pub quant_scale: f32,
}

/// Writes the fixed 40-byte little-endian `OXTW` v1 header into `out`.
pub(crate) fn write_oxtw_header(out: &mut Vec<u8>, h: OxtwHeader) {
    out.extend_from_slice(&MAGIC);
    out.extend_from_slice(&VERSION.to_le_bytes());
    out.extend_from_slice(&h.kind.to_le_bytes());
    out.extend_from_slice(&h.chunk_id.to_le_bytes());
    out.extend_from_slice(&h.vertex_count.to_le_bytes());
    out.extend_from_slice(&h.index_count.to_le_bytes());
    out.extend_from_slice(&h.segment_count.to_le_bytes());
    for c in h.origin_mm {
        out.extend_from_slice(&c.to_le_bytes());
    }
    out.extend_from_slice(&h.quant_scale.to_le_bytes());
    debug_assert_eq!(out.len(), HEADER_BYTES);
}

fn compute_progress_segments(
    file_size: u64,
    bytes_processed: u64,
    bucket_e: &[[f64; 16]; 20],
    total_e: &[f64; 16],
) -> [i8; 20] {
    let mut out = [-1i8; 20];
    if file_size == 0 || bytes_processed > file_size {
        return out;
    }
    for b in 0..20 {
        let sum: f64 = bucket_e[b].iter().sum();
        if sum <= 0.0 || !sum.is_finite() {
            continue;
        }
        let mut best_tool: Option<usize> = None;
        let mut best_score = -1.0_f64;
        for t in 0..16 {
            let e = bucket_e[b][t];
            if e <= 0.0 || e / sum < 0.05 {
                continue;
            }
            let score = if total_e[t] > 0.0 {
                e / total_e[t]
            } else {
                0.0
            };
            if score > best_score {
                best_score = score;
                best_tool = Some(t);
            }
        }
        if best_tool.is_none() {
            // Fallback to max raw `bucket_e[b][t]` if no tool meets 5% share.
            let mut max_raw = 0.0_f64;
            for (t, &e_val) in bucket_e[b].iter().enumerate() {
                if e_val > max_raw {
                    max_raw = e_val;
                    best_tool = Some(t);
                }
            }
        }
        if let Some(t) = best_tool {
            out[b] = t as i8;
        }
    }
    out
}

impl LivePrintPlan {
    pub fn summary_json(&self) -> String {
        serde_json::to_string(&PlanSummaryDto {
            total_layers: self.total_layers,
            total_filament_mm: self.total_filament_mm,
            per_tool_filament_mm: self.per_tool_filament_mm,
            per_tool_filament_g: self.per_tool_filament_g,
            layer_z_mm: &self.layer_z_mm,
            progress_segments: self.progress_segments,
            objects: &self.objects,
            warnings: &self.warnings,
        })
        .expect("LivePrintPlan summary serializes")
    }

    /// Evaluates live remaining ETA (`M73` -> filament -> progress -> none) and
    /// the next-8 upcoming tool changes mapped to 0-based `PhysicalHeadIndex`.
    pub fn query_live(
        &self,
        file_position: u64,
        print_duration_s: f64,
        progress: f64,
        speed_factor: f64,
        active_tool_map_json: &str,
    ) -> Result<String, &'static str> {
        let map_entries: Vec<ToolMapEntryDto> = if active_tool_map_json.trim().is_empty() {
            Vec::new()
        } else {
            serde_json::from_str(active_tool_map_json).map_err(|_| "invalid_request")?
        };
        let resolve_head = |logical: u8| -> u16 {
            map_entries
                .iter()
                .find(|e| e.logical_slot == u16::from(logical))
                .map(|e| e.physical_head)
                .unwrap_or(u16::from(logical))
        };

        let clamped_speed = if speed_factor.is_finite() && speed_factor > 0.0 {
            speed_factor.max(0.1)
        } else {
            1.0
        };

        // Locate latest checkpoint at or before `file_position`.
        let cp = self.checkpoint_at_byte(file_position);
        let current_m73_s = cp.and_then(|c| c.state.m73_remaining_s);
        let current_e = cp.map(|c| c.state.cum_filament_mm).unwrap_or(0.0);

        // Ordered ETA fallback chain: M73 -> filament -> progress -> none.
        let (eta_s, eta_source) = if let Some(m73_s) = current_m73_s {
            (Some(f64::from(m73_s) / clamped_speed), "m73")
        } else if current_e > 0.0
            && self.total_filament_mm > current_e
            && print_duration_s.is_finite()
            && print_duration_s > 0.0
        {
            (
                Some(print_duration_s * (self.total_filament_mm - current_e) / current_e),
                "filament",
            )
        } else if progress.is_finite()
            && progress > 0.0
            && progress < 1.0
            && print_duration_s.is_finite()
            && print_duration_s > 0.0
        {
            (
                Some(print_duration_s * (1.0 - progress) / progress),
                "progress",
            )
        } else {
            (None, "none")
        };

        // Next 8 upcoming tool changes strictly after `file_position`.
        let first_idx = self
            .tool_changes
            .partition_point(|tc| tc.byte_offset <= file_position);
        let mut upcoming = Vec::with_capacity(8);
        for tc in self.tool_changes[first_idx..].iter().take(8) {
            let tc_eta = match (current_m73_s, tc.m73_remaining_s) {
                (Some(cur), Some(target)) => {
                    let delta = f64::from(cur.saturating_sub(target));
                    Some(delta / clamped_speed)
                }
                _ if current_e > 0.0 && print_duration_s.is_finite() && print_duration_s > 0.0 => {
                    let delta_e = (tc.cum_filament_mm - current_e).max(0.0);
                    Some((delta_e / current_e) * print_duration_s)
                }
                _ => None,
            };
            upcoming.push(UpcomingToolChangeDto {
                physical_head: resolve_head(tc.logical_tool),
                layer: tc.layer_1based,
                eta_s: tc_eta,
            });
        }

        Ok(serde_json::to_string(&LiveQueryDto {
            eta_s,
            eta_source,
            upcoming_tool_changes: upcoming,
        })
        .expect("LiveQueryDto serializes"))
    }

    /// Estimates the 1-based layer where `used_mm` of filament was consumed
    /// (for History post-mortem inspection), or `-1` when unknown.
    pub fn layer_at_filament_mm(&self, used_mm: f64) -> i32 {
        if !used_mm.is_finite()
            || used_mm <= 0.0
            || self.total_filament_mm <= 0.0
            || self.checkpoints.is_empty()
        {
            return -1;
        }
        let idx = self
            .checkpoints
            .partition_point(|cp| cp.state.cum_filament_mm < used_mm);
        let cp = if idx == 0 {
            &self.checkpoints[0]
        } else if idx >= self.checkpoints.len() {
            self.checkpoints.last().unwrap()
        } else {
            // Choose the closer checkpoint by filament distance.
            let prev = &self.checkpoints[idx - 1];
            let next = &self.checkpoints[idx];
            if (used_mm - prev.state.cum_filament_mm) <= (next.state.cum_filament_mm - used_mm) {
                prev
            } else {
                next
            }
        };
        i32::try_from(cp.state.layer_1based.max(1)).unwrap_or(-1)
    }

    pub fn checkpoint_at_byte(&self, byte_offset: u64) -> Option<&LiveCheckpoint> {
        if self.checkpoints.is_empty() {
            return None;
        }
        let idx = self
            .checkpoints
            .partition_point(|cp| cp.byte_offset <= byte_offset);
        if idx == 0 {
            Some(&self.checkpoints[0])
        } else {
            Some(&self.checkpoints[idx - 1])
        }
    }

    /// Packs Phase B anchored `i16` outer-visible ghost polylines into an
    /// `OXTW` v1 `kind = 1` (`ghost_lines`) packet.
    ///
    /// When `max_verts == 0` or `max_verts as usize >= self.ghost_verts.len()`,
    /// all stored vertices are emitted; otherwise uniform power-of-2 stride
    /// thinning reduces the vertex count to `<= max_verts`.
    pub fn prepare_ghost_packet(&self, max_verts: u32) -> Vec<u8> {
        let total = self.ghost_verts.len();
        let stride: usize = if max_verts == 0 || (max_verts as usize) >= total {
            1
        } else {
            let cap = (max_verts as usize).max(2);
            let mut s = 1usize;
            while total.div_ceil(s) > cap {
                s = s.saturating_mul(2);
                if s >= total {
                    break;
                }
            }
            s
        };

        let mut verts: Vec<GhostVertex> = Vec::new();
        if stride == 1 {
            verts.extend_from_slice(&self.ghost_verts);
        } else {
            let mut carry_break = true;
            for (i, &v) in self.ghost_verts.iter().enumerate() {
                if (v.tool_flags & GHOST_STRIP_BREAK_FLAG) != 0 {
                    carry_break = true;
                }
                if i % stride == 0 {
                    let mut out_v = v;
                    if carry_break {
                        out_v.tool_flags |= GHOST_STRIP_BREAK_FLAG;
                        carry_break = false;
                    }
                    verts.push(out_v);
                }
            }
        }

        let mut indices: Vec<u32> = Vec::new();
        for (i, vert) in verts.iter().enumerate().skip(1) {
            if (vert.tool_flags & GHOST_STRIP_BREAK_FLAG) == 0 {
                indices.push((i - 1) as u32);
                indices.push(i as u32);
            }
        }

        let vertex_count = verts.len() as u32;
        let index_count = indices.len() as u32;
        let segment_count = index_count / 2;
        let total_bytes = HEADER_BYTES + verts.len() * GHOST_VERTEX_STRIDE + indices.len() * 4;
        let mut out = Vec::with_capacity(total_bytes);
        write_oxtw_header(
            &mut out,
            OxtwHeader {
                kind: KIND_GHOST_LINES,
                chunk_id: 0,
                vertex_count,
                index_count,
                segment_count,
                origin_mm: self.ghost_origin_mm,
                quant_scale: self.ghost_quant_scale,
            },
        );
        for v in &verts {
            out.extend_from_slice(&v.pos_i16[0].to_le_bytes());
            out.extend_from_slice(&v.pos_i16[1].to_le_bytes());
            out.extend_from_slice(&v.pos_i16[2].to_le_bytes());
            out.extend_from_slice(&v.tool_flags.to_le_bytes());
        }
        for idx in &indices {
            out.extend_from_slice(&idx.to_le_bytes());
        }
        out
    }

    /// Builds extruded `[0, max_z]` prism triangles in G-code Z-up mm for all
    /// `EXCLUDE_OBJECT` polygons (used by both `prepare_exclude_prisms_packet`
    /// and `TwinSession::pick_prism`).
    pub fn build_exclude_prism_triangles(&self) -> Vec<ExcludePrismTriangle> {
        let mut tris = Vec::new();
        for obj in &self.objects {
            if obj.polygon.len() < 3 {
                continue;
            }
            let z_top = if obj.max_z.is_finite() && obj.max_z > 0.05 {
                obj.max_z
            } else if let Some(&last_z) = self.layer_z_mm.last() {
                last_z.max(1.0)
            } else {
                1.0
            };
            let pts = &obj.polygon[..obj.polygon.len().min(MAX_PRISM_VERTICES)];
            let n = pts.len();
            if n < 3 {
                continue;
            }
            // Centroid for top/bottom fan caps.
            let mut cx = 0.0_f32;
            let mut cy = 0.0_f32;
            for p in pts {
                cx += p[0];
                cy += p[1];
            }
            cx /= n as f32;
            cy /= n as f32;
            let c_bot = [cx, cy, 0.0];
            let c_top = [cx, cy, z_top];

            for i in 0..n {
                let j = (i + 1) % n;
                let p0 = pts[i];
                let p1 = pts[j];
                let b0 = [p0[0], p0[1], 0.0];
                let b1 = [p1[0], p1[1], 0.0];
                let t0 = [p0[0], p0[1], z_top];
                let t1 = [p1[0], p1[1], z_top];

                // Side quad (2 triangles).
                tris.push(ExcludePrismTriangle {
                    a: b0,
                    b: b1,
                    c: t1,
                    object_id: obj.id,
                });
                tris.push(ExcludePrismTriangle {
                    a: b0,
                    b: t1,
                    c: t0,
                    object_id: obj.id,
                });
                // Top cap fan triangle.
                tris.push(ExcludePrismTriangle {
                    a: c_top,
                    b: t0,
                    c: t1,
                    object_id: obj.id,
                });
                // Bottom cap fan triangle.
                tris.push(ExcludePrismTriangle {
                    a: c_bot,
                    b: b1,
                    c: b0,
                    object_id: obj.id,
                });
            }
        }
        tris
    }

    /// Packs extruded `[0, max_z]` `EXCLUDE_OBJECT` prisms into an `OXTW` v1
    /// `kind = 3` (`exclude_prisms`) packet.
    pub fn prepare_exclude_prisms_packet(&self) -> Vec<u8> {
        let mut verts: Vec<[f32; 3]> = Vec::new();
        let mut indices: Vec<u16> = Vec::new();
        let mut tri_obj_ids: Vec<u8> = Vec::new();

        for obj in &self.objects {
            if obj.polygon.len() < 3 {
                continue;
            }
            let z_top = if obj.max_z.is_finite() && obj.max_z > 0.05 {
                obj.max_z
            } else if let Some(&last_z) = self.layer_z_mm.last() {
                last_z.max(1.0)
            } else {
                1.0
            };
            let pts = &obj.polygon[..obj.polygon.len().min(MAX_PRISM_VERTICES)];
            let n = pts.len();
            if n < 3 {
                continue;
            }
            // Need 2*n + 2 vertices for this prism; guard u16 index ceiling.
            let needed = 2 * n + 2;
            if verts.len() + needed > u16::MAX as usize {
                break;
            }
            let base = verts.len() as u16;
            let mut cx = 0.0_f32;
            let mut cy = 0.0_f32;
            for p in pts {
                cx += p[0];
                cy += p[1];
                verts.push([p[0], p[1], 0.0]);
            }
            for p in pts {
                verts.push([p[0], p[1], z_top]);
            }
            cx /= n as f32;
            cy /= n as f32;
            let c_bot_idx = base + (2 * n) as u16;
            let c_top_idx = c_bot_idx + 1;
            verts.push([cx, cy, 0.0]);
            verts.push([cx, cy, z_top]);

            for i in 0..n {
                let j = (i + 1) % n;
                let b0 = base + i as u16;
                let b1 = base + j as u16;
                let t0 = base + (n + i) as u16;
                let t1 = base + (n + j) as u16;
                // Side quad.
                indices.extend_from_slice(&[b0, b1, t1, b0, t1, t0]);
                tri_obj_ids.push(obj.id);
                tri_obj_ids.push(obj.id);
                // Top cap.
                indices.extend_from_slice(&[c_top_idx, t0, t1]);
                tri_obj_ids.push(obj.id);
                // Bottom cap.
                indices.extend_from_slice(&[c_bot_idx, b1, b0]);
                tri_obj_ids.push(obj.id);
            }
        }

        let vertex_count = verts.len() as u32;
        let index_count = indices.len() as u32;
        let tri_count = tri_obj_ids.len() as u32;
        let idx_bytes = indices.len() * 2;
        let idx_padded = align4(idx_bytes);
        let total_bytes =
            HEADER_BYTES + verts.len() * PRISM_VERTEX_STRIDE + idx_padded + tri_obj_ids.len();
        let mut out = Vec::with_capacity(total_bytes);
        write_oxtw_header(
            &mut out,
            OxtwHeader {
                kind: KIND_EXCLUDE_PRISMS,
                chunk_id: 0,
                vertex_count,
                index_count,
                segment_count: tri_count,
                origin_mm: [0.0; 3],
                quant_scale: 1.0,
            },
        );
        for v in &verts {
            out.extend_from_slice(&v[0].to_le_bytes());
            out.extend_from_slice(&v[1].to_le_bytes());
            out.extend_from_slice(&v[2].to_le_bytes());
        }
        for idx in &indices {
            out.extend_from_slice(&idx.to_le_bytes());
        }
        out.resize(out.len() + (idx_padded - idx_bytes), 0);
        out.extend_from_slice(&tri_obj_ids);
        out
    }
}

// --- Wave 5: Streaming Offline Ribbon Exporter (`TwinExporter`) -----------------------------

/// Default cap for offline growth-video export segments.
pub const DEFAULT_EXPORT_MAX_SEGMENTS: usize = 120_000;
/// Hard staging cap (`<= 8 MiB`) enforced via `try_reserve_exact`.
pub const MAX_EXPORT_STAGING_BYTES: usize = 8 * 1024 * 1024;
const INITIAL_EXPORT_EPSILON_MM: f32 = 0.05;
const MAX_EXPORT_EPSILON_MM: f32 = 1.0;

#[derive(Debug, Clone, Copy)]
struct ExportSegment {
    seg: RibbonSegment,
    /// `0` = outer/top/bottom/bridge/support/prime/unknown, `1` = inner wall, `2` = infill.
    priority: u8,
}

#[inline]
fn role_export_priority(role_id: u16) -> u8 {
    match role_id {
        ROLE_INFILL => 2,
        ROLE_INNER_WALL => 1,
        _ => 0,
    }
}

/// Pure streaming offline ribbon exporter decoupling growth-video generation
/// from live-telemetry `TwinSession` and `LivePrintPlan`'s summary cap.
///
/// Streams raw G-code bytes through [`LineKernel`] into a bounded staging
/// vector (`<= 8 MiB` via `try_reserve_exact`) emitting `<= max_segments`
/// (`<= 120,000`) beveled `OXTW` v1 `kind = 2` (`ribbon_chunk`) packets.
///
/// Simplification policy when buffered segments exceed `max_segments`:
/// 1. Double collinearity merge tolerance `epsilon` (`0.05 mm -> 1.0 mm`) and
///    compact buffered segments in place.
/// 2. At `epsilon == 1.0 mm`, deterministically drop hidden infill (`priority 2`),
///    then inner walls (`priority 1`).
/// 3. Finally apply power-of-2 stride thinning on remaining paths so 100% of
///    the print completes within `<= max_segments` without geometric distortion.
pub struct TwinExporter {
    kernel: LineKernel,
    palette: TwinPalette,
    max_segments: usize,
    segments: Vec<ExportSegment>,
    epsilon_mm: f32,
    dropped_infill: bool,
    dropped_inner: bool,
    stride_shift: u32,
    stride_counter: u64,
    finished: bool,
    chunk_count: u32,
}

impl TwinExporter {
    pub fn new(palette_json: &str, max_segments: u32) -> Result<Self, &'static str> {
        let palette = if palette_json.trim().is_empty() {
            TwinPalette::default()
        } else {
            TwinPalette::from_json(palette_json)?
        };
        let requested = if max_segments == 0 {
            DEFAULT_EXPORT_MAX_SEGMENTS
        } else {
            (max_segments as usize).min(DEFAULT_EXPORT_MAX_SEGMENTS)
        };
        let byte_cap_segments =
            (MAX_EXPORT_STAGING_BYTES / std::mem::size_of::<ExportSegment>()).max(1);
        let cap = requested.clamp(1, byte_cap_segments);
        let mut segments = Vec::new();
        // Reserve initial small working slice cleanly with fallible allocation.
        let initial_reserve = cap.min(4_096);
        segments
            .try_reserve_exact(initial_reserve)
            .map_err(|_| "resource_limit")?;
        Ok(Self {
            kernel: LineKernel::new(),
            palette,
            max_segments: cap,
            segments,
            epsilon_mm: INITIAL_EXPORT_EPSILON_MM,
            dropped_infill: false,
            dropped_inner: false,
            stride_shift: 0,
            stride_counter: 0,
            finished: false,
            chunk_count: 0,
        })
    }

    pub fn push(&mut self, chunk: &[u8]) -> Result<(), &'static str> {
        if self.finished {
            return Err("invalid_state");
        }
        let mut alloc_err: Option<&'static str> = None;
        let max_segments = self.max_segments;
        let segments = &mut self.segments;
        let epsilon_mm = &mut self.epsilon_mm;
        let dropped_infill = &mut self.dropped_infill;
        let dropped_inner = &mut self.dropped_inner;
        let stride_shift = &mut self.stride_shift;
        let stride_counter = &mut self.stride_counter;

        self.kernel.push(chunk, |_state, event| {
            if alloc_err.is_some() {
                return;
            }
            if let KernelEvent::Move(mv) = event
                && let Err(e) = ingest_export_move(
                    mv,
                    max_segments,
                    segments,
                    epsilon_mm,
                    dropped_infill,
                    dropped_inner,
                    stride_shift,
                    stride_counter,
                )
            {
                alloc_err = Some(e);
            }
        });
        if let Some(e) = alloc_err {
            return Err(e);
        }
        Ok(())
    }

    pub fn finish(&mut self) -> Result<u32, &'static str> {
        if self.finished {
            return Ok(self.chunk_count);
        }
        let mut alloc_err: Option<&'static str> = None;
        let max_segments = self.max_segments;
        let segments = &mut self.segments;
        let epsilon_mm = &mut self.epsilon_mm;
        let dropped_infill = &mut self.dropped_infill;
        let dropped_inner = &mut self.dropped_inner;
        let stride_shift = &mut self.stride_shift;
        let stride_counter = &mut self.stride_counter;

        self.kernel.finish(|_state, event| {
            if alloc_err.is_some() {
                return;
            }
            if let KernelEvent::Move(mv) = event
                && let Err(e) = ingest_export_move(
                    mv,
                    max_segments,
                    segments,
                    epsilon_mm,
                    dropped_infill,
                    dropped_inner,
                    stride_shift,
                    stride_counter,
                )
            {
                alloc_err = Some(e);
            }
        });
        if let Some(e) = alloc_err {
            return Err(e);
        }
        self.finished = true;
        self.chunk_count = self.segments.len().div_ceil(MAX_RIBBON_CHUNK_SEGMENTS) as u32;
        Ok(self.chunk_count)
    }

    /// Packs `chunk_index` into an `OXTW` v1 `kind = 2` (`ribbon_chunk`) packet,
    /// returning `None` at EOF (`chunk_index >= chunk_count`).
    pub fn prepare_chunk(&self, chunk_index: u32) -> Option<Vec<u8>> {
        if !self.finished || chunk_index >= self.chunk_count {
            return None;
        }
        let start = (chunk_index as usize) * MAX_RIBBON_CHUNK_SEGMENTS;
        if start >= self.segments.len() {
            return None;
        }
        let end = (start + MAX_RIBBON_CHUNK_SEGMENTS).min(self.segments.len());
        let mut ribbon: Vec<RibbonSegment> = Vec::with_capacity(end - start);
        for item in &self.segments[start..end] {
            ribbon.push(item.seg);
        }
        Some(pack_ribbon_chunk_oxtw(chunk_index, &ribbon, &self.palette))
    }

    pub fn segment_count(&self) -> usize {
        self.segments.len()
    }

    pub fn chunk_count(&self) -> u32 {
        self.chunk_count
    }

    pub fn epsilon_mm(&self) -> f32 {
        self.epsilon_mm
    }
}

#[allow(clippy::too_many_arguments)]
fn ingest_export_move(
    mv: MoveRecord,
    max_segments: usize,
    segments: &mut Vec<ExportSegment>,
    epsilon_mm: &mut f32,
    dropped_infill: &mut bool,
    dropped_inner: &mut bool,
    stride_shift: &mut u32,
    stride_counter: &mut u64,
) -> Result<(), &'static str> {
    if !mv.is_extrusion {
        return Ok(());
    }
    let dx = mv.end[0] - mv.start[0];
    let dy = mv.end[1] - mv.start[1];
    let dz = mv.end[2] - mv.start[2];
    if dx * dx + dy * dy + dz * dz < 1e-6 {
        return Ok(());
    }
    let priority = role_export_priority(mv.role_id);
    if *dropped_infill && priority >= 2 {
        return Ok(());
    }
    if *dropped_inner && priority >= 1 {
        return Ok(());
    }
    if *stride_shift > 0 {
        let mask = (1u64 << (*stride_shift).min(30)) - 1;
        let idx = *stride_counter;
        *stride_counter = stride_counter.wrapping_add(1);
        if (idx & mask) != 0 {
            return Ok(());
        }
    }

    let obj_id = if mv.active_object_id == NO_OBJECT_ID || mv.active_object_id > 127 {
        UNASSIGNED_OBJECT_ID
    } else {
        mv.active_object_id as u8
    };
    let next_seg = RibbonSegment {
        p0: mv.start,
        p1: mv.end,
        width_mm: mv.width_mm.clamp(0.15, 2.5),
        height_mm: mv.height_mm.clamp(0.05, 1.2),
        logical_tool: mv.logical_tool,
        object_id: obj_id,
        layer_1based: mv.layer_1based.max(1),
    };

    if let Some(last) = segments.last_mut()
        && last.priority == priority
        && can_merge_collinear(last.seg, next_seg, *epsilon_mm)
    {
        last.seg.p1 = next_seg.p1;
        return Ok(());
    }

    if segments.len() >= max_segments {
        compact_export_segments(
            segments,
            max_segments,
            epsilon_mm,
            dropped_infill,
            dropped_inner,
            stride_shift,
        );
        // Re-check incoming priority/merge after compaction.
        if (*dropped_infill && priority >= 2) || (*dropped_inner && priority >= 1) {
            return Ok(());
        }
        if let Some(last) = segments.last_mut()
            && last.priority == priority
            && can_merge_collinear(last.seg, next_seg, *epsilon_mm)
        {
            last.seg.p1 = next_seg.p1;
            return Ok(());
        }
    }

    if segments.len() < max_segments {
        if segments.len() == segments.capacity() {
            let target_cap = (segments.capacity().max(1024) * 2).min(max_segments);
            let add = target_cap.saturating_sub(segments.len());
            if add > 0 {
                segments
                    .try_reserve_exact(add)
                    .map_err(|_| "resource_limit")?;
            }
        }
        segments.push(ExportSegment {
            seg: next_seg,
            priority,
        });
    }
    Ok(())
}

fn compact_export_segments(
    segments: &mut Vec<ExportSegment>,
    max_segments: usize,
    epsilon_mm: &mut f32,
    dropped_infill: &mut bool,
    dropped_inner: &mut bool,
    stride_shift: &mut u32,
) {
    // 1. Double collinearity merge epsilon up to 1.0 mm, compacting in place.
    while segments.len() >= max_segments && *epsilon_mm < MAX_EXPORT_EPSILON_MM {
        *epsilon_mm = (*epsilon_mm * 2.0).min(MAX_EXPORT_EPSILON_MM);
        merge_collinear_in_place(segments, *epsilon_mm);
    }
    // 2. Priority drop hidden infill first, then inner walls.
    if segments.len() >= max_segments && !*dropped_infill {
        *dropped_infill = true;
        segments.retain(|item| item.priority < 2);
    }
    if segments.len() >= max_segments && !*dropped_inner {
        *dropped_inner = true;
        segments.retain(|item| item.priority < 1);
    }
    // 3. Deterministic power-of-2 stride thinning on remaining paths.
    while segments.len() >= max_segments && *stride_shift < 24 {
        *stride_shift += 1;
        let mut write = 0usize;
        for read in (0..segments.len()).step_by(2) {
            segments[write] = segments[read];
            write += 1;
        }
        segments.truncate(write);
        if write == 0 {
            break;
        }
    }
}

fn merge_collinear_in_place(segments: &mut Vec<ExportSegment>, epsilon_mm: f32) {
    if segments.len() <= 1 {
        return;
    }
    let mut write = 0usize;
    for read in 1..segments.len() {
        let candidate = segments[read];
        if segments[write].priority == candidate.priority
            && can_merge_collinear(segments[write].seg, candidate.seg, epsilon_mm)
        {
            segments[write].seg.p1 = candidate.seg.p1;
        } else {
            write += 1;
            segments[write] = candidate;
        }
    }
    segments.truncate(write + 1);
}
