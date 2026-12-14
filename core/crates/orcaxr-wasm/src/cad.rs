use crate::error;
use orcaxr_cad::{EvalOptions, EvaluatedModel, evaluate_recipe_json};
use serde_json::json;
use std::collections::{BTreeMap, VecDeque};
use wasm_bindgen::prelude::*;

const MAX_DRAFTS: usize = 4;
const MAX_CACHE_BYTES: usize = 32 * 1024 * 1024;

struct CachedDraft {
    draft_id: String,
    recipe_json: String,
    params_override: Option<BTreeMap<String, f64>>,
    model: EvaluatedModel,
    estimated_bytes: usize,
}

fn estimate_model_bytes(model: &EvaluatedModel) -> usize {
    model
        .bodies
        .iter()
        .map(|b| {
            b.mesh.positions.len() * 4 + b.mesh.indices.len() * 4 + b.mesh.face_node_ids.len() * 4
        })
        .sum()
}

/// Worker-local parametric CAD session (`core-cad` WASM artifact).
/// Holds at most 4 baked drafts totaling <= 32 MiB; cleared on project open/reset.
#[wasm_bindgen]
pub struct CadDraftSession {
    drafts: VecDeque<CachedDraft>,
    total_bytes: usize,
}

#[wasm_bindgen]
impl CadDraftSession {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            drafts: VecDeque::new(),
            total_bytes: 0,
        }
    }

    #[wasm_bindgen(js_name = evalParametricDraft)]
    pub fn eval_parametric_draft(
        &mut self,
        draft_id: &str,
        recipe_json: &str,
        params_json: &str,
        section_z_mm: f64,
    ) -> Result<String, JsValue> {
        if draft_id.is_empty() || draft_id.len() > 128 {
            return Err(error("invalid_draft_id"));
        }
        let overrides = parse_params_json(params_json)?;
        let options = EvalOptions {
            param_overrides: overrides.clone(),
            section_z_mm: section_z_mm.is_finite().then_some(section_z_mm),
            ..EvalOptions::default()
        };
        let model = evaluate_recipe_json(recipe_json, &options).map_err(|e| {
            JsValue::from_str(&serde_json::to_string(&e).unwrap_or_else(|_| e.message.clone()))
        })?;

        let est = estimate_model_bytes(&model);
        if est > MAX_CACHE_BYTES {
            return Err(error("budget_exceeded"));
        }

        // Remove previous entry with same draft_id if present
        self.remove_draft(draft_id);

        // Enforce 4-draft and 32 MiB LRU caps
        while self.drafts.len() >= MAX_DRAFTS || self.total_bytes + est > MAX_CACHE_BYTES {
            if let Some(evicted) = self.drafts.pop_front() {
                self.total_bytes = self.total_bytes.saturating_sub(evicted.estimated_bytes);
            } else {
                break;
            }
        }

        let summary = build_summary_json(draft_id, &model);
        self.total_bytes += est;
        self.drafts.push_back(CachedDraft {
            draft_id: draft_id.to_string(),
            recipe_json: recipe_json.to_string(),
            params_override: overrides,
            model,
            estimated_bytes: est,
        });
        Ok(summary)
    }

    #[wasm_bindgen(js_name = inspectParametricDraft)]
    pub fn inspect_parametric_draft(
        &mut self,
        draft_id: &str,
        section_z_mm: f64,
    ) -> Result<String, JsValue> {
        let Some(pos) = self.drafts.iter().position(|d| d.draft_id == draft_id) else {
            return Err(error("draft_expired"));
        };
        if section_z_mm.is_finite() {
            let recipe_json = self.drafts[pos].recipe_json.clone();
            let overrides = self.drafts[pos].params_override.clone();
            let options = EvalOptions {
                param_overrides: overrides,
                section_z_mm: Some(section_z_mm),
                ..EvalOptions::default()
            };
            let evaluated = evaluate_recipe_json(&recipe_json, &options).map_err(|e| {
                JsValue::from_str(&serde_json::to_string(&e).unwrap_or_else(|_| e.message.clone()))
            })?;
            return Ok(build_summary_json(draft_id, &evaluated));
        }
        Ok(build_summary_json(draft_id, &self.drafts[pos].model))
    }

    #[wasm_bindgen(js_name = bodyPositions)]
    pub fn body_positions(&self, draft_id: &str, body_index: u32) -> Result<Vec<f32>, JsValue> {
        let body = self.find_body(draft_id, body_index)?;
        Ok(body.mesh.positions.clone())
    }

    #[wasm_bindgen(js_name = bodyIndices)]
    pub fn body_indices(&self, draft_id: &str, body_index: u32) -> Result<Vec<u32>, JsValue> {
        let body = self.find_body(draft_id, body_index)?;
        Ok(body.mesh.indices.clone())
    }

    #[wasm_bindgen(js_name = bodyFaceNodeIds)]
    pub fn body_face_node_ids(&self, draft_id: &str, body_index: u32) -> Result<Vec<u32>, JsValue> {
        let body = self.find_body(draft_id, body_index)?;
        Ok(body.mesh.face_node_ids.clone())
    }

    #[wasm_bindgen(js_name = clearDrafts)]
    pub fn clear_drafts(&mut self) {
        self.drafts.clear();
        self.total_bytes = 0;
    }

    #[wasm_bindgen(js_name = cacheStats)]
    pub fn cache_stats(&self) -> String {
        json!({
            "draftCount": self.drafts.len(),
            "maxDrafts": MAX_DRAFTS,
            "cacheBytes": self.total_bytes,
            "maxCacheBytes": MAX_CACHE_BYTES,
        })
        .to_string()
    }
}

impl Default for CadDraftSession {
    fn default() -> Self {
        Self::new()
    }
}

impl CadDraftSession {
    fn remove_draft(&mut self, draft_id: &str) {
        if let Some(pos) = self.drafts.iter().position(|d| d.draft_id == draft_id)
            && let Some(removed) = self.drafts.remove(pos)
        {
            self.total_bytes = self.total_bytes.saturating_sub(removed.estimated_bytes);
        }
    }

    fn find_body(
        &self,
        draft_id: &str,
        body_index: u32,
    ) -> Result<&orcaxr_cad::EvaluatedBody, JsValue> {
        let entry = self
            .drafts
            .iter()
            .find(|d| d.draft_id == draft_id)
            .ok_or_else(|| error("draft_expired"))?;
        entry
            .model
            .bodies
            .get(body_index as usize)
            .ok_or_else(|| error("invalid_body_index"))
    }
}

fn parse_params_json(params_json: &str) -> Result<Option<BTreeMap<String, f64>>, JsValue> {
    let trimmed = params_json.trim();
    if trimmed.is_empty() || trimmed == "null" || trimmed == "{}" {
        return Ok(None);
    }
    let map: BTreeMap<String, f64> =
        serde_json::from_str(trimmed).map_err(|_| error("invalid_params"))?;
    Ok(Some(map))
}

fn build_summary_json(draft_id: &str, model: &EvaluatedModel) -> String {
    json!({
        "draftId": draft_id,
        "recipeHash": model.recipe_hash,
        "resolvedParams": model.resolved_params,
        "nodeIdTable": model.node_id_table,
        "inspection": model.inspection,
        "evalStepsUsed": model.eval_steps_used,
        "sectionSvg": model.section_svg,
    })
    .to_string()
}
