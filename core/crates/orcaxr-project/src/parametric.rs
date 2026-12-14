//! Kernel-agnostic parametric provenance and conflict detection for canonical
//! `ProjectObject`s (`orcaxr-project`).
//!
//! Zero dependency on `orcaxr-cad`: stores and verifies inline `<= 64 KiB` JSON
//! recipes inside `ProjectObject::extension_data[PARAMETRIC_BINDING_KEY]` and
//! per-volume `bodyTag`s inside `ProjectVolume::extension_data[PARAMETRIC_BODY_TAG_KEY]`.
//! Volatile `VolumeId`s are deliberately omitted from `bakedVolumes` so
//! `DuplicateObject`, `PasteObject`, and `ConvertInstanceToObject` work untouched.

use crate::cut::collect_painted_triangles;
use crate::model::{Encode, JsonObject, ProjectObject, ProjectState, ProjectVolume};
use orcaxr_contracts::canonical::Value;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub const PARAMETRIC_BINDING_KEY: &str =
    "https://orcaxr.martinez.fyi/3mf/project/1/parametric-binding";
pub const PARAMETRIC_BODY_TAG_KEY: &str =
    "https://orcaxr.martinez.fyi/3mf/project/1/parametric-body-tag";
pub const MAX_PARAMETRIC_BINDING_JSON_BYTES: usize = 72 * 1024;

const FNV1A_OFFSET: u64 = 0xcbf29ce484222325;
const FNV1A_PRIME: u64 = 0x100000001b3;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BakedVolumeProvenance {
    pub body_tag: String,
    pub asset_id: String,
    pub asset_digest: String,
    pub topology_revision: u64,
    pub role: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParametricBinding {
    pub schema_version: u32,
    pub recipe_hash: String,
    pub recipe: serde_json::Value,
    pub baked_volumes: Vec<BakedVolumeProvenance>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParametricConflictReport {
    pub has_conflicts: bool,
    pub painted_channels: Vec<String>,
    pub painted_triangle_count: usize,
    pub has_refinement: bool,
    pub modified_body_tags: Vec<String>,
    pub missing_body_tags: Vec<String>,
    pub added_non_parametric_volumes: Vec<String>,
    /// Deterministic digest covering live volumes' provenance and facet annotations,
    /// re-checked on human approval of `conflict_policy: "request_override"`.
    pub paint_hash: String,
}

fn utf16_key(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

/// Read and parse `PARAMETRIC_BINDING_KEY` from `object.extension_data`, if present.
pub fn read_parametric_binding(object: &ProjectObject) -> Option<ParametricBinding> {
    let ext = object.extension_data.as_ref()?;
    let Value::Object(fields) = ext.value() else {
        return None;
    };
    let val = fields.get(&utf16_key(PARAMETRIC_BINDING_KEY))?;
    let mut bytes = Vec::new();
    val.write_canonical(&mut bytes).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Read `PARAMETRIC_BODY_TAG_KEY` from `volume.extension_data`, if present.
pub fn read_volume_body_tag(volume: &ProjectVolume) -> Option<String> {
    let ext = volume.extension_data.as_ref()?;
    let Value::Object(fields) = ext.value() else {
        return None;
    };
    let Value::String(units) = fields.get(&utf16_key(PARAMETRIC_BODY_TAG_KEY))? else {
        return None;
    };
    String::from_utf16(units).ok()
}

/// Build an updated `Option<JsonObject>` removing `key` from `ext` (returning `None` if empty).
pub fn remove_extension_key(ext: Option<&JsonObject>, key: &str) -> Option<JsonObject> {
    let ext = ext?;
    let Value::Object(fields) = ext.value() else {
        return Some(ext.clone());
    };
    let target = utf16_key(key);
    if !fields.contains_key(&target) {
        return Some(ext.clone());
    }
    let mut next = fields.clone();
    next.remove(&target);
    if next.is_empty() {
        None
    } else {
        JsonObject::new(Value::Object(next)).ok()
    }
}

/// Build an updated `Option<JsonObject>` inserting/replacing `key` with `value`.
pub fn set_extension_key(
    ext: Option<&JsonObject>,
    key: &str,
    value: Value,
) -> Result<JsonObject, &'static str> {
    let mut fields = match ext.map(JsonObject::value) {
        Some(Value::Object(map)) => map.clone(),
        _ => BTreeMap::new(),
    };
    fields.insert(utf16_key(key), value);
    JsonObject::new(Value::Object(fields)).map_err(|_| "Failed to construct extension_data object")
}

/// Strip `PARAMETRIC_BINDING_KEY` from an object and `PARAMETRIC_BODY_TAG_KEY` from all child volumes.
/// Preserves baked meshes, transforms, settings, filaments, and facet paint intact.
pub fn strip_parametric_binding(object: &mut ProjectObject) -> bool {
    let had_binding = read_parametric_binding(object).is_some();
    object.extension_data =
        remove_extension_key(object.extension_data.as_ref(), PARAMETRIC_BINDING_KEY);
    let mut volumes = object.volumes.to_vec();
    let mut changed_vol = false;
    for vol in &mut volumes {
        if read_volume_body_tag(vol).is_some() {
            let v = std::sync::Arc::make_mut(vol);
            v.extension_data =
                remove_extension_key(v.extension_data.as_ref(), PARAMETRIC_BODY_TAG_KEY);
            changed_vol = true;
        }
    }
    if changed_vol {
        object.volumes = volumes.into();
    }
    had_binding || changed_vol
}

fn asset_digest_for(state: &ProjectState, asset_id_units: &[u16]) -> Option<String> {
    state
        .source_assets
        .iter()
        .find(|a| a.id.as_utf16() == asset_id_units)
        .and_then(|a| String::from_utf16(a.digest.units()).ok())
}

fn has_non_empty_channel<T>(assign: &crate::model::Assignments<T>) -> bool {
    matches!(assign.value(), Value::Array(items) if !items.is_empty())
}

/// Inspects a parametric object for manual facet paint, facet refinement, external-slicer
/// mesh modifications, `tool_cut`/boolean topology changes, or user-added child volumes.
pub fn check_parametric_conflicts(
    state: &ProjectState,
    object: &ProjectObject,
) -> ParametricConflictReport {
    let mut painted_channels = BTreeSet::<String>::new();
    let mut painted_triangle_count = 0usize;
    let mut has_refinement = false;
    let mut modified_body_tags = BTreeSet::<String>::new();
    let mut missing_body_tags = BTreeSet::<String>::new();
    let mut added_non_parametric_volumes = Vec::<String>::new();

    let mut hash = FNV1A_OFFSET;
    let mut feed = |bytes: &[u8]| {
        for &b in bytes {
            hash ^= u64::from(b);
            hash = hash.wrapping_mul(FNV1A_PRIME);
        }
        hash ^= 0xff;
        hash = hash.wrapping_mul(FNV1A_PRIME);
    };

    let binding = read_parametric_binding(object);
    let expected_by_tag: BTreeMap<&str, &BakedVolumeProvenance> = binding
        .as_ref()
        .map(|b| {
            b.baked_volumes
                .iter()
                .map(|v| (v.body_tag.as_str(), v))
                .collect()
        })
        .unwrap_or_default();

    let mut seen_tags = BTreeSet::<String>::new();

    for vol in object.volumes.iter() {
        let vol_name = String::from_utf16_lossy(vol.name.units());
        let tag = read_volume_body_tag(vol);
        let asset_id = String::from_utf16_lossy(vol.source.asset_id.as_utf16());
        let asset_digest =
            asset_digest_for(state, vol.source.asset_id.as_utf16()).unwrap_or_default();
        let topo_rev = vol.source.topology_revision.get() as u64;

        feed(tag.as_deref().unwrap_or("").as_bytes());
        feed(asset_id.as_bytes());
        feed(asset_digest.as_bytes());
        feed(&topo_rev.to_le_bytes());

        // Check sparse facet annotations via shared `cut::collect_painted_triangles`
        let painted = collect_painted_triangles(&vol.annotations);
        painted_triangle_count += painted.len();
        if has_non_empty_channel(&vol.annotations.color) {
            painted_channels.insert("color".to_string());
        }
        if has_non_empty_channel(&vol.annotations.support) {
            painted_channels.insert("support".to_string());
        }
        if has_non_empty_channel(&vol.annotations.seam) {
            painted_channels.insert("seam".to_string());
        }
        if has_non_empty_channel(&vol.annotations.fuzzy_skin) {
            painted_channels.insert("fuzzySkin".to_string());
        }
        if has_non_empty_channel(&vol.annotations.brim) {
            painted_channels.insert("brim".to_string());
        }
        if vol.annotations.refinement.is_some() {
            has_refinement = true;
            painted_channels.insert("refinement".to_string());
        }
        let mut ann_bytes = Vec::new();
        if vol.annotations.write_json(&mut ann_bytes).is_ok() {
            feed(&ann_bytes);
        }

        match tag {
            Some(ref body_tag) => {
                seen_tags.insert(body_tag.clone());
                if let Some(expected) = expected_by_tag.get(body_tag.as_str()) {
                    if expected.asset_id != asset_id
                        || expected.asset_digest != asset_digest
                        || expected.topology_revision != topo_rev
                    {
                        modified_body_tags.insert(body_tag.clone());
                    }
                } else if binding.is_some() {
                    added_non_parametric_volumes.push(vol_name);
                }
            }
            None => {
                if binding.is_some() {
                    added_non_parametric_volumes.push(vol_name);
                }
            }
        }
    }

    for expected_tag in expected_by_tag.keys() {
        if !seen_tags.contains(*expected_tag) {
            missing_body_tags.insert((*expected_tag).to_string());
        }
    }

    let has_conflicts = !painted_channels.is_empty()
        || painted_triangle_count > 0
        || has_refinement
        || !modified_body_tags.is_empty()
        || !missing_body_tags.is_empty()
        || !added_non_parametric_volumes.is_empty();

    ParametricConflictReport {
        has_conflicts,
        painted_channels: painted_channels.into_iter().collect(),
        painted_triangle_count,
        has_refinement,
        modified_body_tags: modified_body_tags.into_iter().collect(),
        missing_body_tags: missing_body_tags.into_iter().collect(),
        added_non_parametric_volumes,
        paint_hash: format!("{hash:016x}"),
    }
}
