//! Undoable canonical commands for `.3mf` `Auxiliaries/` attachments and folders.

use super::topology::{put, references};
use super::*;
use crate::assets::AssetLease;
use crate::auxiliaries::{
    allocate_extension_blob_id, ancestor_folders, build_staged_auxiliary_payload, check_budgets,
    check_path_collision, is_under_auxiliaries, make_extension_blob, normalize_auxiliary_path,
    path_same_or_descendant, read_folders, utf16, write_folders,
};
use crate::ids::ExtensionBlobId;
use crate::model::{Decode, ExtensionBlob, JsonObject, List, SourceAssetDescriptor};
use std::io;

#[derive(Clone)]
pub struct DeletedAuxiliaries {
    blobs: List<Arc<ExtensionBlob>>,
    extension_data: Option<JsonObject>,
    removed_assets: Vec<(usize, Arc<SourceAssetDescriptor>, AssetLease)>,
}

#[derive(Clone)]
pub struct PreviousImport {
    blobs: List<Arc<ExtensionBlob>>,
    added_asset: bool,
    removed_asset: Option<(usize, Arc<SourceAssetDescriptor>, AssetLease)>,
}

#[derive(Clone)]
pub enum AuxiliaryCommand {
    CreateFolder {
        path: Vec<u16>,
        previous_extension: Option<Option<JsonObject>>,
    },
    Rename {
        path: Vec<u16>,
        new_path: Vec<u16>,
        previous: Option<(List<Arc<ExtensionBlob>>, Option<JsonObject>)>,
    },
    Delete {
        path: Vec<u16>,
        previous: Option<DeletedAuxiliaries>,
    },
    Import {
        path: Vec<u16>,
        blob_id: Option<ExtensionBlobId>,
        asset: StagedAsset,
        descriptor: SourceAssetDescriptor,
        previous: Option<PreviousImport>,
    },
}

fn aux_domain<E>(err: Text) -> CommandError<E> {
    CommandError::Domain(err)
}

fn replace_prefix(full: &[u16], old_prefix: &[u16], new_prefix: &[u16]) -> Option<Vec<u16>> {
    if full == old_prefix {
        Some(new_prefix.to_vec())
    } else if full.len() > old_prefix.len()
        && full.starts_with(old_prefix)
        && full[old_prefix.len()] == u16::from(b'/')
    {
        let mut out = Vec::with_capacity(new_prefix.len() + (full.len() - old_prefix.len()));
        out.extend_from_slice(new_prefix);
        out.extend_from_slice(&full[old_prefix.len()..]);
        Some(out)
    } else {
        None
    }
}

impl AuxiliaryCommand {
    pub(super) fn create_folder(v: wire::CreateAuxiliaryFolder) -> Result<(Text, Self), PreparationError> {
        let path = normalize_auxiliary_path(&v.path).map_err(PreparationError::Domain)?;
        let label = Text::from_utf8("Create auxiliary folder");
        Ok((
            label,
            Self::CreateFolder {
                path,
                previous_extension: None,
            },
        ))
    }

    pub(super) fn rename(v: wire::RenameAuxiliary) -> Result<(Text, Self), PreparationError> {
        let path = normalize_auxiliary_path(&v.path).map_err(PreparationError::Domain)?;
        let new_path = normalize_auxiliary_path(&v.new_path).map_err(PreparationError::Domain)?;
        if new_path != path && path_same_or_descendant(&new_path, &path) {
            return Err(PreparationError::Domain(Text::from_utf8(
                "Cannot move an auxiliary folder into itself",
            )));
        }
        let label = Text::from_utf8("Rename auxiliary");
        Ok((
            label,
            Self::Rename {
                path,
                new_path,
                previous: None,
            },
        ))
    }

    pub(super) fn delete(v: wire::DeleteAuxiliary) -> Result<(Text, Self), PreparationError> {
        let path = normalize_auxiliary_path(&v.path).map_err(PreparationError::Domain)?;
        let label = Text::from_utf8("Delete auxiliary");
        Ok((
            label,
            Self::Delete {
                path,
                previous: None,
            },
        ))
    }

    pub(crate) fn import_staged(
        state: &ProjectState,
        assets: &crate::assets::AssetRepository,
        request: &wire::AuxiliaryStageRequest,
        bytes: Vec<u8>,
    ) -> Result<(Text, StagedAsset, Self), Text> {
        let (path, label, blob_id, payload) =
            build_staged_auxiliary_payload(state, assets, request, bytes)?;
        let descriptor = SourceAssetDescriptor::from_value(payload.descriptor.clone())
            .map_err(|_| Text::from_utf8("Invalid auxiliary asset descriptor"))?;
        let asset = StagedAsset::new(payload)
            .map_err(|_| Text::from_utf8("Invalid auxiliary staged asset payload"))?;
        Ok((
            label,
            asset.clone(),
            Self::Import {
                path,
                blob_id,
                asset,
                descriptor,
                previous: None,
            },
        ))
    }

    pub(super) fn reason(&self) -> &'static str {
        match self {
            Self::CreateFolder { .. } => "create-auxiliary-folder",
            Self::Rename { .. } => "rename-auxiliary",
            Self::Delete { .. } => "delete-auxiliary",
            Self::Import { .. } => "import-auxiliary",
        }
    }

    pub(super) fn is_noop<E>(&self, _state: &ProjectState) -> Result<bool, CommandError<E>> {
        Ok(false)
    }

    pub(super) fn estimate(&self) -> io::Result<u64> {
        Ok(match self {
            Self::CreateFolder { path, .. } => (path.len() as u64) * 2 + 128,
            Self::Rename { path, new_path, .. } => {
                ((path.len() + new_path.len()) as u64) * 2 + 256
            }
            Self::Delete { path, previous } => {
                let extra = previous.as_ref().map_or(0, |p| {
                    p.removed_assets
                        .iter()
                        .map(|(_, _, l)| l.bytes().len() as u64)
                        .sum()
                });
                (path.len() as u64) * 2 + extra + 256
            }
            Self::Import { path, asset, .. } => {
                (path.len() as u64) * 2 + (asset.lease().bytes().len() as u64) + 256
            }
        })
    }

    pub(super) fn apply<P: TimestampPolicy>(
        &mut self,
        context: &mut CommandContext<'_, P>,
        reason: Text,
    ) -> Result<(), CommandError<P::Error>> {
        match self {
            Self::CreateFolder {
                path,
                previous_extension,
            } => {
                let mut state = context.snapshot().state().clone();
                let prev_ext = state.extension_data.clone();
                check_path_collision(&state, path, true, None).map_err(aux_domain)?;
                let mut folders = read_folders(&state);
                let new_ancestors = ancestor_folders(path)
                    .into_iter()
                    .filter(|anc| {
                        !folders.contains(anc)
                            && !state.extension_blobs.iter().any(|b| {
                                is_under_auxiliaries(b.path.units())
                                    && ancestor_folders(b.path.units()).contains(anc)
                            })
                    })
                    .count();
                let additional = 1 + new_ancestors;
                check_budgets(&state, None, 0, additional).map_err(aux_domain)?;
                folders.push(path.clone());
                write_folders(&mut state, folders).map_err(aux_domain)?;
                context.replace(state, reason, PROJECT)?;
                *previous_extension = Some(prev_ext);
                Ok(())
            }
            Self::Rename {
                path,
                new_path,
                previous,
            } => {
                let mut state = context.snapshot().state().clone();
                let prev_blobs = state.extension_blobs.clone();
                let prev_ext = state.extension_data.clone();

                let exact_file_idx = state
                    .extension_blobs
                    .iter()
                    .position(|b| b.path.units() == path.as_slice());
                let folders = read_folders(&state);
                let has_folder = folders.contains(path)
                    || state.extension_blobs.iter().any(|b| {
                        let u = b.path.units();
                        is_under_auxiliaries(u) && path_same_or_descendant(u, path) && u != path.as_slice()
                    })
                    || folders
                        .iter()
                        .any(|f| f != path && path_same_or_descendant(f, path));

                if exact_file_idx.is_none() && !has_folder {
                    return Err(CommandError::Domain(text_parts(
                        "Unknown auxiliary entry ",
                        path,
                        "",
                    )));
                }
                if path == new_path {
                    return Err(CommandError::Domain(Text::from_utf8(
                        "Destination auxiliary path matches the existing path",
                    )));
                }
                let is_folder = exact_file_idx.is_none();
                check_path_collision(&state, new_path, is_folder, Some((path, is_folder)))
                    .map_err(aux_domain)?;

                let mut blobs = state.extension_blobs.to_vec();
                if let Some(idx) = exact_file_idx {
                    let mut blob = blobs[idx].as_ref().clone();
                    blob.path = Text::new(new_path.clone());
                    blobs[idx] = Arc::new(blob);
                } else {
                    for blob in &mut blobs {
                        if let Some(updated) = replace_prefix(blob.path.units(), path, new_path) {
                            check_path_collision(&state, &updated, false, Some((path, true)))
                                .map_err(aux_domain)?;
                            let mut next = blob.as_ref().clone();
                            next.path = Text::new(updated);
                            *blob = Arc::new(next);
                        }
                    }
                    let mut next_folders = Vec::with_capacity(folders.len());
                    for f in folders {
                        if let Some(updated) = replace_prefix(&f, path, new_path) {
                            check_path_collision(&state, &updated, true, Some((path, true)))
                                .map_err(aux_domain)?;
                            next_folders.push(updated);
                        } else {
                            next_folders.push(f);
                        }
                    }
                    write_folders(&mut state, next_folders).map_err(aux_domain)?;
                }
                state.extension_blobs = blobs.into();
                context.replace(state, reason, PROJECT)?;
                *previous = Some((prev_blobs, prev_ext));
                Ok(())
            }
            Self::Delete { path, previous } => {
                let mut state = context.snapshot().state().clone();
                let prev_blobs = state.extension_blobs.clone();
                let prev_ext = state.extension_data.clone();

                let folders = read_folders(&state);
                let mut matched = false;
                let mut candidate_orphan_assets = Vec::new();
                let mut next_blobs = Vec::with_capacity(prev_blobs.len());
                for blob in prev_blobs.iter() {
                    if path_same_or_descendant(blob.path.units(), path) {
                        matched = true;
                        candidate_orphan_assets.push(blob.asset_id.clone());
                    } else {
                        next_blobs.push(blob.clone());
                    }
                }
                let mut next_folders = Vec::with_capacity(folders.len());
                for folder in folders {
                    if path_same_or_descendant(&folder, path) {
                        matched = true;
                    } else {
                        next_folders.push(folder);
                    }
                }
                if !matched {
                    return Err(CommandError::Domain(text_parts(
                        "Unknown auxiliary entry ",
                        path,
                        "",
                    )));
                }
                state.extension_blobs = next_blobs.into();
                write_folders(&mut state, next_folders).map_err(aux_domain)?;

                candidate_orphan_assets.sort_by(|a, b| a.as_utf16().cmp(b.as_utf16()));
                candidate_orphan_assets.dedup();
                let mut removing_ids = Vec::new();
                for id in candidate_orphan_assets {
                    if !references(&state, &id) {
                        removing_ids.push(id);
                    }
                }
                let mut removed_assets = Vec::new();
                if !removing_ids.is_empty() {
                    let mut remaining = Vec::with_capacity(state.source_assets.len());
                    for (idx, desc) in state.source_assets.iter().enumerate() {
                        if removing_ids.contains(&desc.id) {
                            let Some(lease) = context.assets().peek(&desc.id) else {
                                return Err(CommandError::Domain(text_parts(
                                    "Missing asset payload for ",
                                    desc.id.as_utf16(),
                                    "",
                                )));
                            };
                            removed_assets.push((idx, desc.clone(), lease));
                        } else {
                            remaining.push(desc.clone());
                        }
                    }
                    state.source_assets = remaining.into();
                }

                let admitted = context.admit(state)?;
                context.replace_validated(admitted, reason, PROJECT)?;
                for (_, desc, _) in &removed_assets {
                    context.assets_mut().remove(&desc.id);
                }
                *previous = Some(DeletedAuxiliaries {
                    blobs: prev_blobs,
                    extension_data: prev_ext,
                    removed_assets,
                });
                Ok(())
            }
            Self::Import {
                path,
                blob_id,
                asset,
                descriptor,
                previous,
            } => {
                let mut state = context.snapshot().state().clone();
                let prev_blobs = state.extension_blobs.clone();
                let existing_idx = state
                    .extension_blobs
                    .iter()
                    .position(|b| b.path.units() == path.as_slice());
                let replacing = existing_idx.map(|i| state.extension_blobs[i].path.units());
                check_path_collision(
                    &state,
                    path,
                    false,
                    replacing.map(|r| (r, false)),
                )
                .map_err(aux_domain)?;
                let new_ancestors = ancestor_folders(path)
                    .into_iter()
                    .filter(|anc| {
                        !read_folders(&state).contains(anc)
                            && !state.extension_blobs.iter().any(|b| {
                                is_under_auxiliaries(b.path.units())
                                    && ancestor_folders(b.path.units()).contains(anc)
                            })
                    })
                    .count();
                let additional = if existing_idx.is_some() { 0 } else { 1 } + new_ancestors;
                check_budgets(
                    &state,
                    replacing,
                    asset.lease().bytes().len() as u64,
                    additional,
                )
                .map_err(aux_domain)?;

                let existing_desc = state
                    .source_assets
                    .iter()
                    .find(|d| d.id == descriptor.id);
                let mut added_asset = false;
                let mut install_lease = false;
                if let Some(desc) = existing_desc {
                    if desc.digest != descriptor.digest {
                        return Err(CommandError::Domain(text_parts(
                            "Immutable asset ",
                            descriptor.id.as_utf16(),
                            " cannot be replaced",
                        )));
                    }
                    if !context.assets().has(&descriptor.id) {
                        install_lease = true;
                    }
                } else {
                    if let Some(existing_lease) = context.assets().peek(&descriptor.id) {
                        if existing_lease.content_digest() != asset.lease().content_digest() {
                            return Err(CommandError::Domain(text_parts(
                                "Immutable asset ",
                                descriptor.id.as_utf16(),
                                " cannot be replaced",
                            )));
                        }
                    } else {
                        install_lease = true;
                    }
                    let mut source_assets = state.source_assets.to_vec();
                    source_assets.push(Arc::new(descriptor.clone()));
                    state.source_assets = source_assets.into();
                    added_asset = true;
                }

                let mut blobs = state.extension_blobs.to_vec();
                let mut removed_asset = None;
                if let Some(idx) = existing_idx {
                    let old_blob = blobs[idx].clone();
                    blobs[idx] = make_extension_blob(
                        old_blob.id.clone(),
                        path.clone(),
                        descriptor.id.clone(),
                    );
                    state.extension_blobs = blobs.into();
                    if old_blob.asset_id != descriptor.id && !references(&state, &old_blob.asset_id)
                    {
                        if let Some(pos) = state
                            .source_assets
                            .iter()
                            .position(|d| d.id == old_blob.asset_id)
                        {
                            if let Some(old_lease) = context.assets().peek(&old_blob.asset_id) {
                                let mut source_assets = state.source_assets.to_vec();
                                let old_desc = source_assets.remove(pos);
                                state.source_assets = source_assets.into();
                                removed_asset = Some((pos, old_desc, old_lease));
                            }
                        }
                    }
                } else {
                    let id = match blob_id {
                        Some(id)
                            if !state.extension_blobs.iter().any(|b| b.id == *id) =>
                        {
                            id.clone()
                        }
                        _ => allocate_extension_blob_id(&state, path).map_err(aux_domain)?,
                    };
                    blobs.push(make_extension_blob(
                        id,
                        path.clone(),
                        descriptor.id.clone(),
                    ));
                    state.extension_blobs = blobs.into();
                }

                let admitted = context.admit(state)?;
                if install_lease {
                    put(context, asset.lease())?;
                }
                context.replace_validated(admitted, reason, PROJECT)?;
                if let Some((_, old_desc, _)) = &removed_asset {
                    context.assets_mut().remove(&old_desc.id);
                }
                *previous = Some(PreviousImport {
                    blobs: prev_blobs,
                    added_asset,
                    removed_asset,
                });
                Ok(())
            }
        }
    }

    pub(super) fn revert<P: TimestampPolicy>(
        &self,
        context: &mut CommandContext<'_, P>,
        reason: Text,
    ) -> Result<(), CommandError<P::Error>> {
        match self {
            Self::CreateFolder {
                previous_extension, ..
            } => {
                let prev = previous_extension
                    .as_ref()
                    .ok_or_else(|| unapplied("CreateAuxiliaryFolderCommand"))?;
                let mut state = context.snapshot().state().clone();
                state.extension_data = prev.clone();
                context.replace(state, reason, PROJECT)
            }
            Self::Rename { previous, .. } => {
                let (blobs, ext) = previous
                    .as_ref()
                    .ok_or_else(|| unapplied("RenameAuxiliaryCommand"))?;
                let mut state = context.snapshot().state().clone();
                state.extension_blobs = blobs.clone();
                state.extension_data = ext.clone();
                context.replace(state, reason, PROJECT)
            }
            Self::Delete { previous, .. } => {
                let prev = previous
                    .as_ref()
                    .ok_or_else(|| unapplied("DeleteAuxiliaryCommand"))?;
                let mut state = context.snapshot().state().clone();
                state.extension_blobs = prev.blobs.clone();
                state.extension_data = prev.extension_data.clone();
                if !prev.removed_assets.is_empty() {
                    let mut source_assets = state.source_assets.to_vec();
                    let mut sorted = prev.removed_assets.clone();
                    sorted.sort_by_key(|(idx, _, _)| *idx);
                    for (idx, desc, _) in &sorted {
                        if !source_assets.iter().any(|d| d.id == desc.id) {
                            source_assets.insert((*idx).min(source_assets.len()), desc.clone());
                        }
                    }
                    state.source_assets = source_assets.into();
                }
                let admitted = context.admit(state)?;
                for (_, _, lease) in &prev.removed_assets {
                    if !context.assets().has(lease.id()) {
                        put(context, lease)?;
                    }
                }
                context.replace_validated(admitted, reason, PROJECT)
            }
            Self::Import {
                descriptor,
                previous,
                ..
            } => {
                let prev = previous
                    .as_ref()
                    .ok_or_else(|| unapplied("ImportAuxiliaryCommand"))?;
                let mut state = context.snapshot().state().clone();
                state.extension_blobs = prev.blobs.clone();
                if prev.added_asset
                    && let Some(pos) = state
                        .source_assets
                        .iter()
                        .position(|d| d.id == descriptor.id)
                {
                    let mut source_assets = state.source_assets.to_vec();
                    source_assets.remove(pos);
                    state.source_assets = source_assets.into();
                }
                if let Some((pos, old_desc, _)) = &prev.removed_asset
                    && !state
                        .source_assets
                        .iter()
                        .any(|d| d.id == old_desc.id)
                {
                    let mut source_assets = state.source_assets.to_vec();
                    source_assets.insert((*pos).min(source_assets.len()), old_desc.clone());
                    state.source_assets = source_assets.into();
                }
                let admitted = context.admit(state)?;
                if let Some((_, _, old_lease)) = &prev.removed_asset
                    && !context.assets().has(old_lease.id())
                {
                    put(context, old_lease)?;
                }
                context.replace_validated(admitted, reason, PROJECT)?;
                if prev.added_asset && !references(context.snapshot().state(), &descriptor.id) {
                    context.assets_mut().remove(&descriptor.id);
                }
                let _ = utf16("");
                Ok(())
            }
        }
    }
}
