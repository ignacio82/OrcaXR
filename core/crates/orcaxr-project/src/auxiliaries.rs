//! Canonical `.3mf` `Auxiliaries/` attachment listing, validation, and export.
//!
//! Files live in [`ProjectState::extension_blobs`] with
//! `namespace = "urn:orcaxr:preserved-3mf-entry"`,
//! `relationships = ["orcaxr:preserve-package-entry"]`, and relative package
//! paths `"Auxiliaries/<subpath>"` (never a leading `/`). Empty folders are
//! stored in [`ProjectState::extension_data`] under
//! [`AUXILIARY_FOLDERS_KEY`] as a canonical UTF-16 sorted array so empty
//! directories survive Undo/Redo and project save/reopen.

use crate::assets::{AssetPayload, AssetRepository};
use crate::ids::{AssetId, ExtensionBlobId, ecmascript_whitespace, is_stable_entity_id};
use crate::js_math::case::lower;
use crate::model::{
    AssetOrigin, AssetProvenance, Encode, ExtensionBlob, ExtraFields, JsonObject, Number,
    ProjectState, SourceAssetDescriptor, SourceAssetKind, Text,
};
use orcaxr_contracts::canonical::Value;
use orcaxr_contracts::project_intent_types as wire;
use std::collections::BTreeSet;
use std::sync::Arc;

/// Canonical 3MF extension namespace used by preserved ZIP package members.
pub const AUXILIARY_NAMESPACE: &str = "urn:orcaxr:preserved-3mf-entry";

/// Canonical relationship tag attached to auxiliary `ExtensionBlob` entries.
pub const AUXILIARY_RELATIONSHIP: &str = "orcaxr:preserve-package-entry";

/// `ProjectState::extension_data` field persisting empty `Auxiliaries/` folders.
pub const AUXILIARY_FOLDERS_KEY: &str =
    "https://orcaxr.martinez.fyi/3mf/project/1/auxiliary-folders";

/// Maximum combined auxiliary files and folders permitted per project.
pub const MAX_AUXILIARY_ENTRIES: usize = 256;

/// Maximum combined byte length across all `Auxiliaries/` files per project (64 MiB).
pub const MAX_AUXILIARY_TOTAL_BYTES: u64 = 64 * 1024 * 1024;

pub(crate) fn utf16(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

pub(crate) fn text(msg: &str) -> Text {
    Text::from_utf8(msg)
}

pub(crate) fn path_lower(units: &[u16]) -> Vec<u16> {
    lower(units)
}

pub(crate) fn is_under_auxiliaries(path: &[u16]) -> bool {
    let prefix = utf16("Auxiliaries/");
    path.len() > prefix.len() && path.starts_with(&prefix)
}

pub(crate) fn path_same_or_descendant(candidate: &[u16], prefix: &[u16]) -> bool {
    candidate == prefix
        || (candidate.len() > prefix.len()
            && candidate.starts_with(prefix)
            && candidate[prefix.len()] == u16::from(b'/'))
}

pub(crate) fn basename(path: &[u16]) -> Vec<u16> {
    match path.iter().rposition(|&c| c == u16::from(b'/')) {
        Some(pos) => path[pos + 1..].to_vec(),
        None => path.to_vec(),
    }
}

/// Validates and normalizes an auxiliary path relative to `Auxiliaries/`.
///
/// Rejects leading `/`, trailing `/`, `.` or `..` traversal, empty segments,
/// backslashes, NUL or control characters, and lone UTF-16 surrogates.
pub fn normalize_auxiliary_path(units: &[u16]) -> Result<Vec<u16>, Text> {
    let start = units
        .iter()
        .position(|&c| !ecmascript_whitespace(c))
        .unwrap_or(units.len());
    let end = units
        .iter()
        .rposition(|&c| !ecmascript_whitespace(c))
        .map_or(start, |i| i + 1);
    let trimmed = &units[start..end.max(start)];
    if trimmed.is_empty() {
        return Err(text("Auxiliary path must not be empty"));
    }
    if trimmed[0] == u16::from(b'/') {
        return Err(text(
            "Auxiliary path must be relative without a leading slash",
        ));
    }
    if *trimmed.last().unwrap() == u16::from(b'/') {
        return Err(text("Auxiliary path must not end with a slash"));
    }
    for &unit in trimmed {
        if unit == 0 || unit < 0x20 || unit == 0x7f {
            return Err(text("Auxiliary path contains forbidden control characters"));
        }
        if unit == u16::from(b'\\') {
            return Err(text("Auxiliary path must use '/' separators"));
        }
    }
    if String::from_utf16(trimmed).is_err() {
        return Err(text("Auxiliary path contains unpaired UTF-16 surrogates"));
    }
    let segments: Vec<&[u16]> = trimmed.split(|&c| c == u16::from(b'/')).collect();
    if segments.len() < 2 {
        return Err(text("Auxiliary path must be inside Auxiliaries/"));
    }
    if segments[0] != utf16("Auxiliaries").as_slice() {
        return Err(text("Auxiliary path must begin with Auxiliaries/"));
    }
    for &seg in &segments {
        if seg.is_empty() {
            return Err(text("Auxiliary path must not contain empty segments"));
        }
        if seg == [u16::from(b'.')] || seg == [u16::from(b'.'), u16::from(b'.')] {
            return Err(text("Auxiliary path must not contain '.' or '..' segments"));
        }
    }
    Ok(trimmed.to_vec())
}

/// Immediate parent folders inside `Auxiliaries/` (excluding `"Auxiliaries"` itself), nearest-root first.
pub(crate) fn ancestor_folders(path: &[u16]) -> Vec<Vec<u16>> {
    let mut out = Vec::new();
    let root_len = "Auxiliaries".len();
    for (idx, &unit) in path.iter().enumerate() {
        if unit == u16::from(b'/') && idx > root_len {
            out.push(path[..idx].to_vec());
        }
    }
    out
}

/// Reads explicit empty/tracked `Auxiliaries/` folders from [`ProjectState::extension_data`].
pub fn read_folders(state: &ProjectState) -> Vec<Vec<u16>> {
    let key = utf16(AUXILIARY_FOLDERS_KEY);
    let Some(Value::Object(fields)) = state.extension_data.as_ref().map(JsonObject::value) else {
        return Vec::new();
    };
    let Some(Value::Array(items)) = fields.get(&key) else {
        return Vec::new();
    };
    let mut out = BTreeSet::new();
    for item in items {
        if let Value::String(units) = item
            && let Ok(normalized) = normalize_auxiliary_path(units)
        {
            out.insert(normalized);
        }
    }
    out.into_iter().collect()
}

/// Persists explicit `Auxiliaries/` folders into [`ProjectState::extension_data`].
pub fn write_folders(state: &mut ProjectState, folders: Vec<Vec<u16>>) -> Result<(), Text> {
    let key = utf16(AUXILIARY_FOLDERS_KEY);
    let mut fields = match state.extension_data.as_ref().map(JsonObject::value) {
        Some(Value::Object(existing)) => existing.clone(),
        _ => Default::default(),
    };
    if folders.is_empty() {
        fields.remove(&key);
    } else {
        let mut unique: Vec<Vec<u16>> = folders;
        unique.sort_unstable();
        unique.dedup();
        fields.insert(
            key,
            Value::Array(unique.into_iter().map(Value::String).collect()),
        );
    }
    state.extension_data = if fields.is_empty() {
        None
    } else {
        Some(
            JsonObject::new(Value::Object(fields))
                .map_err(|_| text("Non-serializable auxiliary folder extension data"))?,
        )
    };
    Ok(())
}

/// Infers an OPC/MIME media type from optional explicit override or file extension.
pub fn infer_media_type(path: &[u16], explicit: Option<&[u16]>) -> Result<Text, Text> {
    if let Some(units) = explicit {
        let start = units
            .iter()
            .position(|&c| !ecmascript_whitespace(c))
            .unwrap_or(units.len());
        let end = units
            .iter()
            .rposition(|&c| !ecmascript_whitespace(c))
            .map_or(start, |i| i + 1);
        let trimmed = &units[start..end.max(start)];
        if !trimmed.is_empty() {
            if String::from_utf16(trimmed).is_err() {
                return Err(text("Auxiliary mediaType contains invalid UTF-16"));
            }
            return Ok(Text::new(trimmed.to_vec()));
        }
    }
    let name = basename(path);
    let ext = match name.iter().rposition(|&c| c == u16::from(b'.')) {
        Some(pos) if pos + 1 < name.len() => String::from_utf16(&lower(&name[pos + 1..])).ok(),
        _ => None,
    };
    let mime = match ext.as_deref() {
        Some("pdf") => "application/pdf",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("txt" | "md" | "csv" | "log") => "text/plain",
        Some("json") => "application/json",
        Some("step" | "stp") => "application/step",
        Some("stl") => "model/stl",
        Some("3mf") => "application/vnd.ms-package.3dmanufacturing-3dmodel+xml",
        _ => "application/octet-stream",
    };
    Ok(text(mime))
}

fn descriptor_for<'a>(
    state: &'a ProjectState,
    asset_id: &AssetId,
) -> Option<&'a SourceAssetDescriptor> {
    state
        .source_assets
        .iter()
        .find(|d| d.id == *asset_id)
        .map(|v| &**v)
}

fn asset_byte_length(state: &ProjectState, assets: &AssetRepository, asset_id: &AssetId) -> u64 {
    if let Some(lease) = assets.peek(asset_id) {
        return lease.bytes().len() as u64;
    }
    descriptor_for(state, asset_id)
        .map(|d| d.byte_length.get().max(0.0) as u64)
        .unwrap_or(0)
}

/// Lists all auxiliary files and folders (explicit + implicit parents) sorted in canonical UTF-16 order.
pub fn list_auxiliaries(
    state: &ProjectState,
    assets: &AssetRepository,
) -> wire::AuxiliariesListReply {
    let mut folder_paths = BTreeSet::new();
    for folder in read_folders(state) {
        for ancestor in ancestor_folders(&folder) {
            folder_paths.insert(ancestor);
        }
        folder_paths.insert(folder);
    }
    let mut entries = Vec::new();
    let mut total_bytes = 0u64;
    let mut file_count = 0u64;
    for blob in state.extension_blobs.iter() {
        let path_units = blob.path.units();
        if !is_under_auxiliaries(path_units) {
            continue;
        }
        for ancestor in ancestor_folders(path_units) {
            folder_paths.insert(ancestor);
        }
        let desc = descriptor_for(state, &blob.asset_id);
        let bytes = asset_byte_length(state, assets, &blob.asset_id);
        total_bytes = total_bytes.saturating_add(bytes);
        file_count = file_count.saturating_add(1);
        entries.push(wire::AuxiliaryEntryView {
            kind: wire::AuxiliaryEntryKind::File,
            path: path_units.to_vec(),
            name: basename(path_units),
            media_type: desc
                .map(|d| wire::OptionalText::Value(d.media_type.units().to_vec()))
                .unwrap_or(wire::OptionalText::Absent(wire::Empty {})),
            asset_id: wire::OptionalId::Value(blob.asset_id.as_utf16().to_vec()),
            byte_length: bytes,
            digest: desc
                .map(|d| wire::OptionalText::Value(d.digest.units().to_vec()))
                .unwrap_or(wire::OptionalText::Absent(wire::Empty {})),
        });
    }
    for folder in folder_paths {
        entries.push(wire::AuxiliaryEntryView {
            kind: wire::AuxiliaryEntryKind::Folder,
            name: basename(&folder),
            path: folder,
            media_type: wire::OptionalText::Absent(wire::Empty {}),
            asset_id: wire::OptionalId::Absent(wire::Empty {}),
            byte_length: 0,
            digest: wire::OptionalText::Absent(wire::Empty {}),
        });
    }
    entries.sort_by(|a, b| {
        a.path.cmp(&b.path).then_with(|| {
            let kind_rank = |k: wire::AuxiliaryEntryKind| match k {
                wire::AuxiliaryEntryKind::Folder => 0u8,
                wire::AuxiliaryEntryKind::File => 1u8,
            };
            kind_rank(a.kind).cmp(&kind_rank(b.kind))
        })
    });
    wire::AuxiliariesListReply {
        entries,
        total_bytes,
        file_count,
    }
}

/// Exports the bytes of one auxiliary file by relative `"Auxiliaries/..."` path.
pub fn export_auxiliary(
    state: &ProjectState,
    assets: &AssetRepository,
    request: &wire::AuxiliaryExportRequest,
) -> Result<Vec<u8>, Text> {
    let path = normalize_auxiliary_path(&request.path)?;
    let blob = state
        .extension_blobs
        .iter()
        .find(|b| b.path.units() == path.as_slice())
        .ok_or_else(|| text("Auxiliary file does not exist"))?;
    let lease = assets
        .peek(&blob.asset_id)
        .ok_or_else(|| text("Auxiliary asset bytes are unavailable"))?;
    Ok(lease.bytes().to_vec())
}

/// Checks whether inserting/placing a folder or file at `candidate_path` collides with any
/// existing OPC package member case-insensitively or violates file/folder hierarchy.
/// `ignoring_prefix` (if `Some((prefix, is_folder))`) excludes entries being replaced or moved.
pub(crate) fn check_path_collision(
    state: &ProjectState,
    candidate: &[u16],
    candidate_is_folder: bool,
    ignoring: Option<(&[u16], bool)>,
) -> Result<(), Text> {
    let cand_lower = path_lower(candidate);
    let cand_ancestors: Vec<Vec<u16>> = ancestor_folders(candidate)
        .into_iter()
        .map(|a| path_lower(&a))
        .collect();
    let is_ignored = |units: &[u16], existing_is_folder: bool| -> bool {
        let Some((ign_path, ign_folder)) = ignoring else {
            return false;
        };
        if ign_folder {
            path_same_or_descendant(units, ign_path)
        } else {
            !existing_is_folder && units == ign_path
        }
    };

    for blob in state.extension_blobs.iter() {
        let units = blob.path.units();
        if is_ignored(units, false) {
            continue;
        }
        let lower_blob = path_lower(units);
        if lower_blob == cand_lower {
            return Err(text(
                "An auxiliary or package file already exists at that path (case-insensitive OPC conflict)",
            ));
        }
        if candidate_is_folder && path_same_or_descendant(&lower_blob, &cand_lower) {
            return Err(text("A file already conflicts with that folder path"));
        }
        if cand_ancestors.iter().any(|anc| anc == &lower_blob) {
            return Err(text("An existing file blocks a parent folder of that path"));
        }
    }

    let mut all_folders = BTreeSet::new();
    for folder in read_folders(state) {
        if !is_ignored(&folder, true) {
            all_folders.insert(folder);
        }
    }
    for blob in state.extension_blobs.iter() {
        let units = blob.path.units();
        if !is_under_auxiliaries(units) || is_ignored(units, false) {
            continue;
        }
        for anc in ancestor_folders(units) {
            all_folders.insert(anc);
        }
    }

    for folder in all_folders {
        let lower_folder = path_lower(&folder);
        if !candidate_is_folder && lower_folder == cand_lower {
            return Err(text("A folder already exists at that path"));
        }
        if candidate_is_folder && lower_folder == cand_lower {
            return Err(text("That folder already exists"));
        }
        if !candidate_is_folder && path_same_or_descendant(&lower_folder, &cand_lower) {
            return Err(text("A folder already uses that prefix"));
        }
    }
    Ok(())
}

pub(crate) fn count_distinct_entries(state: &ProjectState) -> (usize, u64) {
    let mut folders = BTreeSet::new();
    for f in read_folders(state) {
        for anc in ancestor_folders(&f) {
            folders.insert(anc);
        }
        folders.insert(f);
    }
    let mut files = 0usize;
    let mut bytes = 0u64;
    for blob in state.extension_blobs.iter() {
        let units = blob.path.units();
        if !is_under_auxiliaries(units) {
            continue;
        }
        files += 1;
        for anc in ancestor_folders(units) {
            folders.insert(anc);
        }
        if let Some(desc) = descriptor_for(state, &blob.asset_id) {
            bytes = bytes.saturating_add(desc.byte_length.get().max(0.0) as u64);
        }
    }
    (files + folders.len(), bytes)
}

pub(crate) fn check_budgets(
    state: &ProjectState,
    replacing_file: Option<&[u16]>,
    new_file_bytes: u64,
    additional_entries: usize,
) -> Result<(), Text> {
    if new_file_bytes > MAX_AUXILIARY_TOTAL_BYTES {
        return Err(text("Auxiliary file exceeds 64 MiB limit"));
    }
    let (existing_entries, mut existing_bytes) = count_distinct_entries(state);
    if let Some(rep) = replacing_file
        && let Some(blob) = state.extension_blobs.iter().find(|b| b.path.units() == rep)
        && let Some(desc) = descriptor_for(state, &blob.asset_id)
    {
        existing_bytes = existing_bytes.saturating_sub(desc.byte_length.get().max(0.0) as u64);
    }
    if existing_entries.saturating_add(additional_entries) > MAX_AUXILIARY_ENTRIES {
        return Err(text("Project exceeds 256 auxiliary entry limit"));
    }
    if existing_bytes.saturating_add(new_file_bytes) > MAX_AUXILIARY_TOTAL_BYTES {
        return Err(text("Project exceeds 64 MiB auxiliary payload budget"));
    }
    Ok(())
}

pub(crate) fn fnv1a64_bytes(bytes: &[u8]) -> u64 {
    let mut hash = 0xcbf29ce484222325u64;
    for &b in bytes {
        hash = (hash ^ u64::from(b)).wrapping_mul(0x100000001b3);
    }
    hash
}

pub(crate) fn allocate_extension_blob_id(
    state: &ProjectState,
    path: &[u16],
) -> Result<ExtensionBlobId, Text> {
    let mut occupied: BTreeSet<Vec<u16>> = BTreeSet::new();
    occupied.extend(
        state
            .extension_blobs
            .iter()
            .map(|b| b.id.as_utf16().to_vec()),
    );
    let mut raw = Vec::with_capacity(path.len() * 2);
    for &u in path {
        raw.extend_from_slice(&u.to_le_bytes());
    }
    let hash = fnv1a64_bytes(&raw);
    for suffix in 0usize..1024 {
        let candidate = if suffix == 0 {
            format!("import:auxblob:{hash:016x}")
        } else {
            format!("import:auxblob:{hash:016x}-{suffix}")
        };
        let units = utf16(&candidate);
        if !occupied.contains(&units) {
            return ExtensionBlobId::try_from_utf16(units)
                .map_err(|_| text("Could not allocate auxiliary blob ID"));
        }
    }
    Err(text("Exhausted auxiliary blob ID space"))
}

pub(crate) fn build_staged_auxiliary_payload(
    state: &ProjectState,
    assets: &AssetRepository,
    request: &wire::AuxiliaryStageRequest,
    bytes: Vec<u8>,
) -> Result<(Vec<u16>, Text, Option<ExtensionBlobId>, AssetPayload), Text> {
    if bytes.len() as u64 > MAX_AUXILIARY_TOTAL_BYTES {
        return Err(text("Auxiliary file exceeds 64 MiB limit"));
    }
    let path = normalize_auxiliary_path(&request.path)?;
    let existing_blob = state
        .extension_blobs
        .iter()
        .find(|b| b.path.units() == path.as_slice());
    let replacing = existing_blob.map(|b| b.path.units());
    check_path_collision(state, &path, false, replacing.map(|r| (r, false)))?;
    let new_ancestors = ancestor_folders(&path)
        .into_iter()
        .filter(|anc| {
            !read_folders(state).contains(anc)
                && !state.extension_blobs.iter().any(|b| {
                    is_under_auxiliaries(b.path.units())
                        && ancestor_folders(b.path.units()).contains(anc)
                })
        })
        .count();
    let additional_entries = if existing_blob.is_some() { 0 } else { 1 } + new_ancestors;
    check_budgets(state, replacing, bytes.len() as u64, additional_entries)?;

    let explicit_media = match &request.media_type {
        wire::OptionalText::Value(v) => Some(v.as_slice()),
        wire::OptionalText::Absent(_) => None,
    };
    let media_type = infer_media_type(&path, explicit_media)?;
    let digest_str = crate::assets::content_digest(&bytes);
    let digest_units = utf16(&digest_str);
    let label = match &request.label {
        wire::OptionalText::Value(v) if v.iter().any(|&c| !ecmascript_whitespace(c)) => {
            Text::new(v.clone())
        }
        _ => {
            let name = basename(&path);
            let mut msg = utf16("Import auxiliary ");
            msg.extend_from_slice(&name);
            Text::new(msg)
        }
    };

    let asset_id = match &request.asset_id {
        wire::OptionalId::Value(units) => {
            if !is_stable_entity_id(units) {
                return Err(text("Auxiliary asset ID must be a stable entity ID"));
            }
            AssetId::try_from_utf16(units.clone())
                .map_err(|_| text("Invalid auxiliary asset ID"))?
        }
        wire::OptionalId::Absent(_) => {
            if let Some(existing_id) = assets.find_id_by_digest(&digest_units) {
                existing_id.clone()
            } else {
                let mut occupied = BTreeSet::new();
                occupied.extend(state.source_assets.iter().map(|d| d.id.as_utf16().to_vec()));
                let digest_hex = digest_str
                    .strip_prefix("fnv1a64:")
                    .unwrap_or("0000000000000000");
                let mut chosen = None;
                for suffix in 0usize..1024 {
                    let candidate = if suffix == 0 {
                        format!("import:aux:{digest_hex}")
                    } else {
                        format!("import:aux:{digest_hex}-{suffix}")
                    };
                    let units = utf16(&candidate);
                    if !occupied.contains(&units)
                        && let Ok(parsed) = AssetId::try_from_utf16(units)
                        && !assets.has(&parsed)
                    {
                        chosen = Some(parsed);
                        break;
                    }
                }
                chosen.ok_or_else(|| text("Exhausted auxiliary asset ID space"))?
            }
        }
    };

    let descriptor = SourceAssetDescriptor {
        id: asset_id,
        kind: SourceAssetKind::Extension,
        digest: Text::new(digest_units),
        byte_length: Number::new(bytes.len() as f64)
            .map_err(|_| text("Auxiliary byte length is not finite"))?,
        media_type,
        source_filename: Some(Text::new(basename(&path))),
        provenance: Some(Arc::new(AssetProvenance {
            source: AssetOrigin::Import,
            uri: None,
            imported_at: None,
            extra: ExtraFields::default(),
        })),
        mesh: None,
        extra: ExtraFields::default(),
    };
    let descriptor_value = descriptor
        .to_value()
        .map_err(|_| text("Could not encode auxiliary asset descriptor"))?;
    let payload = AssetPayload {
        descriptor: descriptor_value,
        bytes,
    };
    let blob_id = existing_blob.map(|b| b.id.clone());
    Ok((path, label, blob_id, payload))
}

/// Constructs an `ExtensionBlob` with canonical OPC auxiliary namespace and relationship metadata.
pub(crate) fn make_extension_blob(
    id: ExtensionBlobId,
    path: Vec<u16>,
    asset_id: AssetId,
) -> Arc<ExtensionBlob> {
    Arc::new(ExtensionBlob {
        id,
        namespace: text(AUXILIARY_NAMESPACE),
        path: Text::new(path),
        asset_id,
        relationships: Arc::from([text(AUXILIARY_RELATIONSHIP)]),
        extra: ExtraFields::default(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::history::{CommandBus, HistoryOptions};
    use crate::ids::{SeededRandom, UuidIdSource};
    use crate::model::{ProjectData, empty_project};
    use crate::selection::SelectionStore;
    use crate::session::ProjectSession;
    use crate::store::ProjectStore;
    use crate::validation::ValidatedProject;

    fn always_valid(units: &[u16]) -> Result<bool, std::convert::Infallible> {
        let _ = units;
        Ok(true)
    }

    fn validate_state(project: ProjectState) -> ValidatedProject {
        let mut policy = always_valid;
        ValidatedProject::new(ProjectData::new(project).unwrap(), &mut policy).unwrap()
    }

    fn test_state(seed: f64, name: &str) -> ProjectState {
        let mut ids = UuidIdSource::new(SeededRandom::new(seed));
        empty_project(
            &mut ids,
            Text::from_utf8("2026-01-01T00:00:00.000Z"),
            Some(Text::from_utf8(name)),
            None,
            None,
        )
    }

    type AlwaysValid = fn(&[u16]) -> Result<bool, std::convert::Infallible>;

    fn test_session() -> ProjectSession<AlwaysValid> {
        let project = test_state(1.0, "Aux Test");
        let validated = validate_state(project);
        let mut session = ProjectSession::new(
            validated,
            SelectionStore::default(),
            AssetRepository::new(),
            always_valid as AlwaysValid,
            HistoryOptions::default(),
            [1, 2, 3, 4],
        )
        .unwrap();
        session
            .configure_staging(crate::session::StagingLimits {
                max_resources: 4,
                max_commands: 16,
                max_units: 64_000_000,
                max_asset_bytes: MAX_AUXILIARY_TOTAL_BYTES,
            })
            .unwrap();
        session
    }

    #[test]
    fn rejects_traversal_leading_slash_and_opc_case_collisions() {
        for bad in [
            "",
            "/Auxiliaries/a.pdf",
            "Auxiliaries",
            "Auxiliaries/",
            "Auxiliaries//a.pdf",
            "Auxiliaries/../secret.pdf",
            "Auxiliaries/./a.pdf",
            "Auxiliaries\\a.pdf",
            "auxiliaries/a.pdf",
            "Metadata/plate_1.png",
        ] {
            assert!(
                normalize_auxiliary_path(&utf16(bad)).is_err(),
                "expected rejection for {bad}"
            );
        }
        assert!(
            normalize_auxiliary_path(&[u16::from(b'A'), 0xD800, u16::from(b'/'), u16::from(b'x')])
                .is_err()
        );

        let mut session = test_session();
        let bytes = b"%PDF-1.4\nhello\n".to_vec();
        let staged = session
            .stage_auxiliary(
                &wire::AuxiliaryStageRequest {
                    path: utf16("Auxiliaries/Docs/Guide.pdf"),
                    media_type: wire::OptionalText::Absent(wire::Empty {}),
                    asset_id: wire::OptionalId::Absent(wire::Empty {}),
                    label: wire::OptionalText::Absent(wire::Empty {}),
                },
                bytes,
            )
            .unwrap();
        assert!(staged > 0);
    }

    #[test]
    fn folder_import_rename_delete_undo_redo_and_budgets() {
        let state = test_state(2.0, "Aux Test 2");
        let validated = validate_state(state);
        let mut bus: CommandBus<crate::commands::PreparedCommand, AlwaysValid> = CommandBus::new(
            ProjectStore::new(validated),
            SelectionStore::default(),
            AssetRepository::new(),
            always_valid as AlwaysValid,
            HistoryOptions::default(),
        );

        // Create folder
        let cmd = crate::commands::prepare_decoded(wire::Command::CreateAuxiliaryFolder(
            wire::CreateAuxiliaryFolder {
                path: utf16("Auxiliaries/Manuals"),
            },
        ))
        .unwrap();
        bus.execute(cmd, true).result.unwrap();
        assert_eq!(
            read_folders(bus.snapshot().state()),
            vec![utf16("Auxiliaries/Manuals")]
        );

        // Stage + import binary attachment
        let payload = b"BOM\npart-a,4\n".to_vec();
        let staged = crate::commands::staged::CapturedCommand::import_auxiliary(
            bus.snapshot().state(),
            bus.assets(),
            &wire::AuxiliaryStageRequest {
                path: utf16("Auxiliaries/Manuals/bom.csv"),
                media_type: wire::OptionalText::Absent(wire::Empty {}),
                asset_id: wire::OptionalId::Absent(wire::Empty {}),
                label: wire::OptionalText::Absent(wire::Empty {}),
            },
            payload.clone(),
            65536,
        )
        .unwrap();
        bus.execute(staged.command, true).result.unwrap();
        let listed = list_auxiliaries(bus.snapshot().state(), bus.assets());
        assert_eq!(listed.file_count, 1);
        assert_eq!(listed.total_bytes, payload.len() as u64);
        assert_eq!(
            export_auxiliary(
                bus.snapshot().state(),
                bus.assets(),
                &wire::AuxiliaryExportRequest {
                    path: utf16("Auxiliaries/Manuals/bom.csv"),
                },
            )
            .unwrap(),
            payload
        );

        // OPC case collision must fail
        let collide = crate::commands::prepare_decoded(wire::Command::CreateAuxiliaryFolder(
            wire::CreateAuxiliaryFolder {
                path: utf16("Auxiliaries/manuals"),
            },
        ))
        .unwrap();
        assert!(bus.execute(collide, true).result.is_err());

        // Rename folder moves descendant blob & folder entry
        let rename = crate::commands::prepare_decoded(wire::Command::RenameAuxiliary(
            wire::RenameAuxiliary {
                path: utf16("Auxiliaries/Manuals"),
                new_path: utf16("Auxiliaries/Docs"),
            },
        ))
        .unwrap();
        bus.execute(rename, true).result.unwrap();
        assert!(
            export_auxiliary(
                bus.snapshot().state(),
                bus.assets(),
                &wire::AuxiliaryExportRequest {
                    path: utf16("Auxiliaries/Docs/bom.csv"),
                },
            )
            .is_ok()
        );

        // Delete folder removes blob + releases asset, then Undo restores asset bytes!
        let del = crate::commands::prepare_decoded(wire::Command::DeleteAuxiliary(
            wire::DeleteAuxiliary {
                path: utf16("Auxiliaries/Docs"),
            },
        ))
        .unwrap();
        bus.execute(del, true).result.unwrap();
        assert_eq!(
            list_auxiliaries(bus.snapshot().state(), bus.assets())
                .entries
                .len(),
            0
        );
        assert!(bus.snapshot().state().extension_blobs.is_empty());

        bus.undo().result.unwrap();
        assert_eq!(
            export_auxiliary(
                bus.snapshot().state(),
                bus.assets(),
                &wire::AuxiliaryExportRequest {
                    path: utf16("Auxiliaries/Docs/bom.csv"),
                },
            )
            .unwrap(),
            payload
        );
    }

    #[test]
    fn enforces_max_entries_and_max_bytes_budgets() {
        let mut state = test_state(3.0, "Budget Test");
        let folders: Vec<Vec<u16>> = (0..MAX_AUXILIARY_ENTRIES)
            .map(|i| utf16(&format!("Auxiliaries/F{i}")))
            .collect();
        write_folders(&mut state, folders).unwrap();
        assert!(check_budgets(&state, None, 0, 1).is_err());

        // Oversized single payload (> 64 MiB) rejected without cloning into repository
        let assets = AssetRepository::new();
        let big = vec![0u8; (MAX_AUXILIARY_TOTAL_BYTES as usize) + 1];
        assert!(
            build_staged_auxiliary_payload(
                &state,
                &assets,
                &wire::AuxiliaryStageRequest {
                    path: utf16("Auxiliaries/big.bin"),
                    media_type: wire::OptionalText::Absent(wire::Empty {}),
                    asset_id: wire::OptionalId::Absent(wire::Empty {}),
                    label: wire::OptionalText::Absent(wire::Empty {}),
                },
                big,
            )
            .is_err()
        );
    }
}
