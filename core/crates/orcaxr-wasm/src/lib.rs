use wasm_bindgen::prelude::*;
#[cfg(feature = "project")]
mod archive;
#[cfg(feature = "cad")]
mod cad;
#[cfg(feature = "project")]
mod catalog;
#[cfg(feature = "project")]
mod editor;
#[cfg(feature = "project")]
mod filaments;
#[cfg(feature = "project")]
mod library;
#[cfg(feature = "project")]
mod model;
#[cfg(feature = "project")]
mod placement;
#[cfg(feature = "printer")]
mod printer;
#[cfg(feature = "project")]
mod project;

/// A refusal code, as every binding of this module throws it.
#[cfg(any(feature = "printer", feature = "cad"))]
pub(crate) fn error(code: &str) -> JsValue {
    JsValue::from_str(code)
}

#[wasm_bindgen]
pub fn core_info() -> String {
    orcaxr_contracts::core_info()
}

#[wasm_bindgen]
pub fn evaluate(request: &str) -> String {
    orcaxr_contracts::evaluate(request)
}

#[cfg(feature = "gcode")]
fn gcode_error(error: orcaxr_gcode::SessionError) -> JsValue {
    JsValue::from_str(error.code())
}
#[cfg(feature = "gcode")]
fn gcode_index(value: f64) -> Result<usize, JsValue> {
    if !value.is_finite() || value.fract() != 0.0 || !(0.0..=u32::MAX as f64).contains(&value) {
        Err(JsValue::from_str("invalid_range"))
    } else {
        Ok(value as usize)
    }
}

/// Own in a task worker. wasm-bindgen copies each input chunk and each output
/// packet; callers transfer the resulting owned buffer, never a borrowed view.
#[cfg(feature = "gcode")]
#[wasm_bindgen]
pub struct GcodeSession {
    inner: orcaxr_gcode::Session,
}
#[cfg(feature = "gcode")]
#[wasm_bindgen]
impl GcodeSession {
    #[wasm_bindgen(constructor)]
    pub fn new(version: f64, source_units: f64, options: &str) -> Result<GcodeSession, JsValue> {
        if version != orcaxr_gcode::layout::VERSION as f64 {
            return Err(JsValue::from_str("unsupported_protocol"));
        }
        Ok(Self {
            inner: orcaxr_gcode::Session::new(
                gcode_index(source_units)?,
                options,
                Default::default(),
            )
            .map_err(gcode_error)?,
        })
    }
    pub fn append(&mut self, offset: f64, units: &[u16]) -> Result<(), JsValue> {
        self.inner
            .append(gcode_index(offset)?, units)
            .map_err(gcode_error)
    }
    pub fn seal(&mut self) -> Result<String, JsValue> {
        self.inner.seal().map_err(gcode_error)
    }
    pub fn page(&self, start: f64, count: f64) -> Result<String, JsValue> {
        self.inner
            .page(gcode_index(start)?, gcode_index(count)?)
            .map_err(gcode_error)
    }
    pub fn window(&mut self, first: f64, last: f64) -> Result<Vec<u8>, JsValue> {
        self.inner
            .window(gcode_index(first)?, gcode_index(last)?)
            .map_err(gcode_error)
    }
    pub fn whole(&mut self) -> Result<Vec<u8>, JsValue> {
        self.inner.whole().map_err(gcode_error)
    }
    pub fn view(&mut self, request: &str) -> Result<Vec<u8>, JsValue> {
        self.inner.view(request).map_err(gcode_error)
    }
    /// Readable source lines with the browser viewer's clamping; JSON text is
    /// UTF-16 code units. Non-finite or nonpositive counts return no lines.
    #[wasm_bindgen(js_name = textWindow)]
    pub fn text_window(&mut self, from: f64, count: f64) -> Result<String, JsValue> {
        self.inner.text_window(from, count).map_err(gcode_error)
    }
    /// Case-insensitive line search over the sealed source, bounded by `limit`.
    #[wasm_bindgen(js_name = textSearch)]
    pub fn text_search(&mut self, query: &[u16], limit: f64) -> Result<String, JsValue> {
        if query.len() > orcaxr_gcode::layout::MAX_QUERY_UNITS {
            return Err(JsValue::from_str("resource_limit"));
        }
        self.inner
            .text_search(query, gcode_index(limit)?)
            .map_err(gcode_error)
    }
    /// The totals the sealed artifact states and the preview panel's wording
    /// of them, as JSON `{summary, text}`.
    pub fn summary(&self) -> Result<String, JsValue> {
        self.inner.summary().map_err(gcode_error)
    }
    /// Opt-in Wave Overhangs confirmation scan over the sealed source.
    #[wasm_bindgen(js_name = waveScan)]
    pub fn wave_scan(&self) -> Result<String, JsValue> {
        self.inner.wave_scan().map_err(gcode_error)
    }
    /// File → Export Toolpaths as OBJ… of the sealed source: the browser's
    /// `exportToolpathsToObj` file, whole (the browser holds it whole too).
    #[wasm_bindgen(js_name = toolpathObj)]
    pub fn toolpath_obj(&self) -> Result<Vec<u8>, JsValue> {
        let mut out = Vec::new();
        self.inner.toolpath_obj(&mut out).map_err(gcode_error)?;
        Ok(out)
    }
}

/// Standalone streaming UTF-8 causal 2.5D heightmap & 3-bucket macro verifier
/// for Short Prime Tower (No Sparse Layers). Callers push <= 64 KiB UTF-8 chunks.
#[cfg(feature = "gcode")]
#[wasm_bindgen]
pub struct ShortTowerVerifier {
    inner: Option<orcaxr_gcode::short_tower_verify::ShortTowerVerifier>,
}
#[cfg(feature = "gcode")]
#[wasm_bindgen]
impl ShortTowerVerifier {
    #[wasm_bindgen(constructor)]
    pub fn new(envelope_json: &str) -> Result<ShortTowerVerifier, JsValue> {
        let inner = orcaxr_gcode::short_tower_verify::ShortTowerVerifier::from_json(
            envelope_json,
            None,
            Default::default(),
        )
        .map_err(|e| JsValue::from_str(&e))?;
        Ok(Self { inner: Some(inner) })
    }
    #[wasm_bindgen(js_name = pushUtf8)]
    pub fn push_utf8(&mut self, bytes: &[u8]) -> Result<(), JsValue> {
        let Some(verifier) = self.inner.as_mut() else {
            return Err(JsValue::from_str("closed"));
        };
        verifier.push_utf8(bytes);
        Ok(())
    }
    pub fn finish(&mut self) -> Result<String, JsValue> {
        let Some(verifier) = self.inner.take() else {
            return Err(JsValue::from_str("closed"));
        };
        Ok(verifier.finish_json())
    }
}

#[cfg(feature = "gcode")]
enum LivePlanState {
    Building(Box<orcaxr_gcode::plan::LivePrintPlanBuilder>),
    Ready(std::sync::Arc<orcaxr_gcode::plan::LivePrintPlan>),
    Closed,
}

/// Streaming single-pass G-code plan builder and query owner for live print telemetry.
#[cfg(feature = "gcode")]
#[wasm_bindgen]
pub struct LivePrintPlan {
    state: LivePlanState,
}

#[cfg(feature = "gcode")]
#[wasm_bindgen]
impl LivePrintPlan {
    #[wasm_bindgen(constructor)]
    pub fn new(file_size: f64) -> Result<LivePrintPlan, JsValue> {
        let size = if file_size.is_finite() && file_size >= 0.0 {
            file_size as u64
        } else {
            0
        };
        Ok(Self {
            state: LivePlanState::Building(Box::new(
                orcaxr_gcode::plan::LivePrintPlanBuilder::new(size),
            )),
        })
    }

    pub fn push(&mut self, bytes: &[u8]) -> Result<(), JsValue> {
        match &mut self.state {
            LivePlanState::Building(builder) => {
                builder.push(bytes);
                Ok(())
            }
            LivePlanState::Ready(_) => Err(JsValue::from_str("invalid_state")),
            LivePlanState::Closed => Err(JsValue::from_str("closed")),
        }
    }

    pub fn finish(&mut self) -> Result<String, JsValue> {
        let prev = std::mem::replace(&mut self.state, LivePlanState::Closed);
        match prev {
            LivePlanState::Building(builder) => {
                let plan = std::sync::Arc::new(builder.finish());
                let json = plan.summary_json();
                self.state = LivePlanState::Ready(plan);
                Ok(json)
            }
            LivePlanState::Ready(plan) => {
                let json = plan.summary_json();
                self.state = LivePlanState::Ready(plan);
                Ok(json)
            }
            LivePlanState::Closed => Err(JsValue::from_str("closed")),
        }
    }

    #[wasm_bindgen(js_name = queryLive)]
    pub fn query_live(
        &self,
        file_position: f64,
        print_duration_s: f64,
        progress: f64,
        speed_factor: f64,
        active_tool_map_json: &str,
    ) -> Result<String, JsValue> {
        let LivePlanState::Ready(plan) = &self.state else {
            return Err(JsValue::from_str("invalid_state"));
        };
        let pos = if file_position.is_finite() && file_position >= 0.0 {
            file_position as u64
        } else {
            0
        };
        plan.query_live(
            pos,
            print_duration_s,
            progress,
            speed_factor,
            active_tool_map_json,
        )
        .map_err(JsValue::from_str)
    }

    #[wasm_bindgen(js_name = layerAtFilamentMm)]
    pub fn layer_at_filament_mm(&self, filament_used_mm: f64) -> Result<i32, JsValue> {
        let LivePlanState::Ready(plan) = &self.state else {
            return Err(JsValue::from_str("invalid_state"));
        };
        Ok(plan.layer_at_filament_mm(filament_used_mm))
    }

    #[wasm_bindgen(js_name = prepareGhost)]
    pub fn prepare_ghost(&self, max_verts: u32) -> Result<Vec<u8>, JsValue> {
        let LivePlanState::Ready(plan) = &self.state else {
            return Err(JsValue::from_str("invalid_state"));
        };
        Ok(plan.prepare_ghost_packet(max_verts))
    }

    #[wasm_bindgen(js_name = prepareExcludePrisms)]
    pub fn prepare_exclude_prisms(&self) -> Result<Vec<u8>, JsValue> {
        let LivePlanState::Ready(plan) = &self.state else {
            return Err(JsValue::from_str("invalid_state"));
        };
        Ok(plan.prepare_exclude_prisms_packet())
    }

    pub fn close(&mut self) {
        self.state = LivePlanState::Closed;
    }
}

/// Windowed Live 3D Print Twin session bound to a shared `Arc<LivePrintPlan>`.
#[cfg(feature = "gcode")]
#[wasm_bindgen]
pub struct TwinSession {
    inner: Option<orcaxr_gcode::twin::TwinSession>,
}

#[cfg(feature = "gcode")]
#[wasm_bindgen]
impl TwinSession {
    #[wasm_bindgen(js_name = fromPlan)]
    pub fn from_plan(plan: &LivePrintPlan, palette_json: &str) -> Result<TwinSession, JsValue> {
        let LivePlanState::Ready(arc) = &plan.state else {
            return Err(JsValue::from_str("invalid_state"));
        };
        let session =
            orcaxr_gcode::twin::TwinSession::from_plan(std::sync::Arc::clone(arc), palette_json)
                .map_err(JsValue::from_str)?;
        Ok(Self {
            inner: Some(session),
        })
    }

    #[wasm_bindgen(js_name = setPalette)]
    pub fn set_palette(&mut self, palette_json: &str) -> Result<(), JsValue> {
        let s = self
            .inner
            .as_mut()
            .ok_or_else(|| JsValue::from_str("closed"))?;
        s.set_palette(palette_json).map_err(JsValue::from_str)
    }

    pub fn advance(&mut self, cursor_json: &str) -> Result<String, JsValue> {
        let s = self
            .inner
            .as_mut()
            .ok_or_else(|| JsValue::from_str("closed"))?;
        s.advance(cursor_json).map_err(JsValue::from_str)
    }

    #[wasm_bindgen(js_name = pushWindow)]
    pub fn push_window(&mut self, start_byte: f64, chunk: &[u8]) -> Result<(), JsValue> {
        let s = self
            .inner
            .as_mut()
            .ok_or_else(|| JsValue::from_str("closed"))?;
        let start = if start_byte.is_finite() && start_byte >= 0.0 {
            start_byte as u64
        } else {
            return Err(JsValue::from_str("invalid_request"));
        };
        s.push_window(start, chunk).map_err(JsValue::from_str)
    }

    #[wasm_bindgen(js_name = layerCutoff)]
    pub fn layer_cutoff(&self, target_layer: u32) -> Result<String, JsValue> {
        let s = self
            .inner
            .as_ref()
            .ok_or_else(|| JsValue::from_str("closed"))?;
        Ok(s.layer_cutoff(target_layer))
    }

    #[wasm_bindgen(js_name = prepareGhost)]
    pub fn prepare_ghost(&self, max_verts: u32) -> Result<Vec<u8>, JsValue> {
        let s = self
            .inner
            .as_ref()
            .ok_or_else(|| JsValue::from_str("closed"))?;
        Ok(s.plan().prepare_ghost_packet(max_verts))
    }

    #[wasm_bindgen(js_name = prepareExcludePrisms)]
    pub fn prepare_exclude_prisms(&self) -> Result<Vec<u8>, JsValue> {
        let s = self
            .inner
            .as_ref()
            .ok_or_else(|| JsValue::from_str("closed"))?;
        Ok(s.plan().prepare_exclude_prisms_packet())
    }

    #[wasm_bindgen(js_name = prepareRibbonChunk)]
    pub fn prepare_ribbon_chunk(&self, chunk_id: u32) -> Result<Vec<u8>, JsValue> {
        let s = self
            .inner
            .as_ref()
            .ok_or_else(|| JsValue::from_str("closed"))?;
        s.prepare_ribbon_chunk(chunk_id).map_err(JsValue::from_str)
    }

    #[wasm_bindgen(js_name = pickPrism)]
    pub fn pick_prism(&self, ray_origin: &[f32], ray_dir: &[f32]) -> Result<i32, JsValue> {
        let s = self
            .inner
            .as_ref()
            .ok_or_else(|| JsValue::from_str("closed"))?;
        if ray_origin.len() != 3 || ray_dir.len() != 3 {
            return Err(JsValue::from_str("invalid_request"));
        }
        Ok(s.pick_prism(
            [ray_origin[0], ray_origin[1], ray_origin[2]],
            [ray_dir[0], ray_dir[1], ray_dir[2]],
        ))
    }

    pub fn close(&mut self) {
        self.inner = None;
    }
}

/// Pure streaming offline ribbon exporter for growth-video generation (Wave 5).
#[cfg(feature = "gcode")]
#[wasm_bindgen]
pub struct TwinExporter {
    inner: Option<orcaxr_gcode::plan::TwinExporter>,
}

#[cfg(feature = "gcode")]
#[wasm_bindgen]
impl TwinExporter {
    #[wasm_bindgen(constructor)]
    pub fn new(palette_json: &str, max_segments: u32) -> Result<TwinExporter, JsValue> {
        let exporter = orcaxr_gcode::plan::TwinExporter::new(palette_json, max_segments)
            .map_err(JsValue::from_str)?;
        Ok(Self {
            inner: Some(exporter),
        })
    }

    pub fn push(&mut self, bytes: &[u8]) -> Result<(), JsValue> {
        let exp = self
            .inner
            .as_mut()
            .ok_or_else(|| JsValue::from_str("closed"))?;
        exp.push(bytes).map_err(JsValue::from_str)
    }

    pub fn finish(&mut self) -> Result<u32, JsValue> {
        let exp = self
            .inner
            .as_mut()
            .ok_or_else(|| JsValue::from_str("closed"))?;
        exp.finish().map_err(JsValue::from_str)
    }

    #[wasm_bindgen(js_name = takeChunk)]
    pub fn take_chunk(&mut self, chunk_index: u32) -> Result<Option<Vec<u8>>, JsValue> {
        let exp = self
            .inner
            .as_ref()
            .ok_or_else(|| JsValue::from_str("closed"))?;
        Ok(exp.prepare_chunk(chunk_index))
    }

    pub fn close(&mut self) {
        self.inner = None;
    }
}
