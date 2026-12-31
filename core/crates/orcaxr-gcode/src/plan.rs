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
    line_kernel::{KernelEvent, KinematicState, LineKernel, MoveRecord, NO_OBJECT_ID},
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Hard Phase A table caps (`<= 1,088 KiB` total).
pub const MAX_CHECKPOINTS: usize = 4_096;
pub const MAX_TOOL_CHANGES: usize = 12_288;
pub const MAX_OBJECTS: usize = 128;
pub const MAX_LAYERS: usize = 4_096;
pub const SUB_LAYER_ANCHOR_STEP_BYTES: u64 = 256 * 1024;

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
}
