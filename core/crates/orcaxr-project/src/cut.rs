//! Planar mesh cutting (`PlanarCutRequest` / `PlanarCutReply` / `PlanarCutStage`):
//! slices a model volume along an arbitrary 3D plane, caps cross-section loops,
//! optionally generates alignment connectors (`Plug`, `Dowel`, `Snap`), and
//! stages the result as a single-volume replacement, a multi-part object, or
//! separate objects on the plate.

use crate::assets::{AssetPayload, AssetRepository};
use crate::commands::staged::{CaptureError, CapturedCommand, StagedWork};
use crate::commands::{StagedAsset, TopologyGuard};
use crate::ids::{AssetId, EntityId, InstanceId, ObjectId, PlateId, VolumeId};
use crate::js_math;
use crate::mesh::{Coordinates, EncodeOptions, Limits, decode_indexed, encode};
use crate::model::{
    Assignments, Decode, Encode, ExtraFields, FacetAnnotations, List, MeshSourceRef, Number,
    ProjectInstance, ProjectObject, ProjectState, ProjectVolume, SourceAssetDescriptor, Text,
    VolumeRole,
};
use crate::placement::{multiply_quaternions, quaternion_between, rotate_vector};
use crate::session::LocalGuard;
use orcaxr_contracts::canonical::Value;
use orcaxr_contracts::project_intent_types as wire;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

/// A planar cut prepared on the state its session guard captured.
pub struct PlanarCut {
    pub(crate) session_guard: Option<LocalGuard>,
    outcome: Result<Prepared, wire::PlanarCutRefusal>,
}

struct CutHalf {
    payload: AssetPayload,
    digest: Vec<u16>,
    triangles: u64,
    vertices: u64,
    suffix: &'static str,
}

struct Prepared {
    plate_id: PlateId,
    object_id: ObjectId,
    guard: TopologyGuard,
    source_asset: AssetId,
    source_transform: wire::Transform,
    parts: Vec<CutHalf>,
    contour_loops: u64,
    clears_paint: bool,
}

/// Why a prepared planar cut does not stage.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StageError {
    Invalid,
    Limit,
}

fn refusal(code: wire::PlanarCutRefusalCode, message: &str) -> wire::PlanarCutRefusal {
    wire::PlanarCutRefusal {
        code,
        message: message.encode_utf16().collect(),
    }
}

fn stable<K>(units: &[u16]) -> Option<EntityId<K>> {
    EntityId::try_from_utf16(units.to_vec()).ok()
}

/// Prepare a planar cut on `state` and `assets`.
pub fn prepare(
    state: &ProjectState,
    assets: &AssetRepository,
    request: &wire::PlanarCutRequest,
) -> PlanarCut {
    PlanarCut {
        session_guard: None,
        outcome: prepared(state, assets, request),
    }
}

pub(crate) fn collect_painted_triangles(annotations: &FacetAnnotations) -> HashSet<u64> {
    let mut out = HashSet::new();
    fn add_from<T>(assign: &Assignments<T>, set: &mut HashSet<u64>) {
        if let Value::Array(entries) = assign.value() {
            for entry in entries {
                if let Value::Object(fields) = entry
                    && let Some(Value::Array(tris)) =
                        fields.get(&"triangles".encode_utf16().collect::<Vec<_>>())
                {
                    for tri in tris {
                        if let Value::Number(n) = tri
                            && *n >= 0.0
                        {
                            set.insert(*n as u64);
                        }
                    }
                }
            }
        }
    }
    add_from(&annotations.color, &mut out);
    add_from(&annotations.support, &mut out);
    add_from(&annotations.seam, &mut out);
    add_from(&annotations.fuzzy_skin, &mut out);
    add_from(&annotations.brim, &mut out);
    out
}

fn prepared(
    state: &ProjectState,
    assets: &AssetRepository,
    request: &wire::PlanarCutRequest,
) -> Result<Prepared, wire::PlanarCutRefusal> {
    use wire::PlanarCutRefusalCode as Code;

    if !request.keep_upper && !request.keep_lower {
        return Err(refusal(
            Code::EmptyResult,
            "At least one half of the cut must be kept",
        ));
    }
    if !request.z_mm.is_finite() || request.normal.len() != 3 {
        return Err(refusal(
            Code::InvalidPlane,
            "Cut plane must have a finite height and 3D normal",
        ));
    }
    let raw_normal = [request.normal[0], request.normal[1], request.normal[2]];
    let normal_len = js_math::hypot(&raw_normal);
    if !normal_len.is_finite() || normal_len < 1e-9 {
        return Err(refusal(
            Code::InvalidPlane,
            "Cut plane normal must be non-zero",
        ));
    }
    let plane_normal = raw_normal.map(|v| v / normal_len);
    let plane_origin = [0.0, 0.0, request.z_mm];

    for conn in &request.connectors {
        if !conn.depth_mm.is_finite()
            || conn.depth_mm <= 0.0
            || !conn.size_mm.is_finite()
            || conn.size_mm <= 0.0
            || !conn.tolerance_mm.is_finite()
            || conn.tolerance_mm < 0.0
            || !conn.offset_x_mm.is_finite()
            || !conn.offset_y_mm.is_finite()
        {
            return Err(refusal(
                Code::InvalidConnector,
                "Cut connector dimensions and offsets must be positive and finite",
            ));
        }
    }

    let Some((plate, object, volume)) = state.plates.iter().find_map(|plate| {
        plate.objects.iter().find_map(|object| {
            object
                .volumes
                .iter()
                .find(|v| v.id.as_utf16() == request.volume_id.as_slice())
                .map(|v| (plate, object, v))
        })
    }) else {
        return Err(refusal(Code::UnknownVolume, "Unknown volume"));
    };

    let Some(instance) = object.instances.first() else {
        return Err(refusal(
            Code::InvalidTransform,
            "Object has no instances on plate",
        ));
    };

    let source = &volume.source.asset_id;
    let lease = assets
        .peek(source)
        .ok_or_else(|| refusal(Code::MissingAsset, "Cut source mesh asset is missing"))?;
    let descriptor = SourceAssetDescriptor::from_value(lease.descriptor().clone())
        .map_err(|_| refusal(Code::AssetMetadata, "Cut source descriptor is invalid"))?;
    let declared = state.source_assets.iter().find(|d| d.id == *source);
    if !declared
        .and_then(|d| d.matches_value(lease.descriptor()).ok())
        .unwrap_or(false)
    {
        return Err(refusal(
            Code::AssetMetadata,
            "Cut source asset differs from its canonical descriptor",
        ));
    }

    let decoded = decode_indexed(&lease).map_err(|m| refusal(Code::InvalidMesh, &m))?;
    if decoded.positions.is_empty() || decoded.indices.len() < 3 {
        return Err(refusal(Code::InvalidMesh, "Cut source mesh is empty"));
    }

    let vol_scale = volume.transform.scale.map(|n| n.get());
    let vol_rot = volume.transform.rotation.map(|n| n.get());
    let vol_trans = volume.transform.translation_mm.map(|n| n.get());
    let inst_scale = instance.transform.scale.map(|n| n.get());
    let inst_rot = instance.transform.rotation.map(|n| n.get());
    let inst_trans = instance.transform.translation_mm.map(|n| n.get());

    let vol_rot_len = js_math::hypot(&vol_rot);
    let inst_rot_len = js_math::hypot(&inst_rot);
    if vol_rot_len < 1e-9
        || inst_rot_len < 1e-9
        || vol_scale.iter().any(|s| s.abs() < 1e-9)
        || inst_scale.iter().any(|s| s.abs() < 1e-9)
    {
        return Err(refusal(
            Code::InvalidTransform,
            "Model transform has zero scale or rotation",
        ));
    }
    let vol_q = vol_rot.map(|v| v / vol_rot_len);
    let inst_q = inst_rot.map(|v| v / inst_rot_len);
    let vol_q_inv = [-vol_q[0], -vol_q[1], -vol_q[2], vol_q[3]];
    let inst_q_inv = [-inst_q[0], -inst_q[1], -inst_q[2], inst_q[3]];

    let to_world = |local: [f64; 3]| -> [f64; 3] {
        let vs = [
            local[0] * vol_scale[0],
            local[1] * vol_scale[1],
            local[2] * vol_scale[2],
        ];
        let vr = rotate_vector(vs, vol_q);
        let vt = [
            vr[0] + vol_trans[0],
            vr[1] + vol_trans[1],
            vr[2] + vol_trans[2],
        ];
        let is = [
            vt[0] * inst_scale[0],
            vt[1] * inst_scale[1],
            vt[2] * inst_scale[2],
        ];
        let ir = rotate_vector(is, inst_q);
        [
            ir[0] + inst_trans[0],
            ir[1] + inst_trans[1],
            ir[2] + inst_trans[2],
        ]
    };

    let to_local = |world: [f64; 3]| -> [f64; 3] {
        let it = [
            world[0] - inst_trans[0],
            world[1] - inst_trans[1],
            world[2] - inst_trans[2],
        ];
        let ir = rotate_vector(it, inst_q_inv);
        let is = [
            ir[0] / inst_scale[0],
            ir[1] / inst_scale[1],
            ir[2] / inst_scale[2],
        ];
        let vt = [
            is[0] - vol_trans[0],
            is[1] - vol_trans[1],
            is[2] - vol_trans[2],
        ];
        let vr = rotate_vector(vt, vol_q_inv);
        [
            vr[0] / vol_scale[0],
            vr[1] / vol_scale[1],
            vr[2] / vol_scale[2],
        ]
    };

    let local_positions: Vec<[f64; 3]> = decoded.positions.clone();
    let world_positions: Vec<[f64; 3]> = local_positions.iter().map(|&p| to_world(p)).collect();
    let signed_dists: Vec<f64> = world_positions
        .iter()
        .map(|w| {
            (w[0] - plane_origin[0]) * plane_normal[0]
                + (w[1] - plane_origin[1]) * plane_normal[1]
                + (w[2] - plane_origin[2]) * plane_normal[2]
        })
        .collect();

    let mut min_d = f64::INFINITY;
    let mut max_d = f64::NEG_INFINITY;
    for &d in &signed_dists {
        if d < min_d {
            min_d = d;
        }
        if d > max_d {
            max_d = d;
        }
    }
    if min_d >= -1e-4 || max_d <= 1e-4 {
        return Err(refusal(
            Code::PlaneMissesVolume,
            "The cut plane does not intersect the selected volume",
        ));
    }

    let painted = collect_painted_triangles(&volume.annotations);
    let has_paint = !painted.is_empty() || volume.annotations.refinement.is_some();

    let tri_count = decoded.indices.len() / 3;
    let mut upper_builder = MeshBuilder::default();
    let mut lower_builder = MeshBuilder::default();
    let mut segments_world: Vec<([f64; 3], [f64; 3])> = Vec::new();
    let mut bisected_paint = false;

    for t in 0..tri_count {
        let i0 = decoded.indices[t * 3] as usize;
        let i1 = decoded.indices[t * 3 + 1] as usize;
        let i2 = decoded.indices[t * 3 + 2] as usize;
        let p = [
            local_positions[i0],
            local_positions[i1],
            local_positions[i2],
        ];
        let w = [
            world_positions[i0],
            world_positions[i1],
            world_positions[i2],
        ];
        let d = [signed_dists[i0], signed_dists[i1], signed_dists[i2]];

        let tri_min = d[0].min(d[1]).min(d[2]);
        let tri_max = d[0].max(d[1]).max(d[2]);
        if has_paint
            && tri_min < -1e-6
            && tri_max > 1e-6
            && (painted.contains(&(t as u64)) || volume.annotations.refinement.is_some())
        {
            bisected_paint = true;
        }

        let upper_poly = clip_triangle(&p, &d, true);
        upper_builder.add_polygon(&upper_poly);

        let lower_poly = clip_triangle(&p, &d, false);
        lower_builder.add_polygon(&lower_poly);

        if let Some((s, e)) = intersect_triangle_plane(&w, &d) {
            segments_world.push((s, e));
        }
    }

    if bisected_paint && !request.confirm_clear_paint {
        return Err(refusal(
            Code::PaintConfirmationRequired,
            "Cutting bisects painted facets; confirm clearing affected paint regions",
        ));
    }

    // Build orthonormal basis (u_axis, v_axis, plane_normal) on the cut plane.
    let ref_axis = if plane_normal[0].abs() < 0.9 {
        [1.0, 0.0, 0.0]
    } else {
        [0.0, 1.0, 0.0]
    };
    let u_raw = cross3(ref_axis, plane_normal);
    let u_len = js_math::hypot(&u_raw);
    let u_axis = u_raw.map(|v| v / u_len);
    let v_axis = cross3(plane_normal, u_axis);

    let loops = chain_loops(&segments_world);
    let contour_loops = loops.len().max(usize::from(!segments_world.is_empty())) as u64;

    let mut cut_center_world = plane_origin;
    if !segments_world.is_empty() {
        let mut sum = [0.0, 0.0, 0.0];
        for (s, _) in &segments_world {
            sum[0] += s[0];
            sum[1] += s[1];
            sum[2] += s[2];
        }
        let n = segments_world.len() as f64;
        cut_center_world = sum.map(|v| v / n);
    }

    for loop_pts in &loops {
        let cap_tris = triangulate_loop_3d(loop_pts, plane_origin, u_axis, v_axis);
        for (a, b, c) in cap_tris {
            let la = to_local(a);
            let lb = to_local(b);
            let lc = to_local(c);
            lower_builder.add_triangle(la, lb, lc);
            upper_builder.add_triangle(la, lc, lb);
        }
    }

    for conn in &request.connectors {
        add_connector_geometry(
            conn,
            cut_center_world,
            plane_normal,
            u_axis,
            v_axis,
            &to_local,
            &mut lower_builder,
            &mut upper_builder,
        );
    }

    if (request.keep_upper && upper_builder.triangle_count() == 0)
        || (request.keep_lower && lower_builder.triangle_count() == 0)
    {
        return Err(refusal(
            Code::EmptyResult,
            "The cut produced an empty mesh half",
        ));
    }

    let local_normal_vec = {
        let n_inst = rotate_vector(plane_normal, inst_q_inv);
        let n_vol = rotate_vector(n_inst, vol_q_inv);
        let len = js_math::hypot(&n_vol);
        if len > 1e-9 {
            n_vol.map(|v| v / len)
        } else {
            [0.0, 0.0, 1.0]
        }
    };

    if request.place_lower_on_cut {
        lower_builder.orient_cut_face_down(local_normal_vec);
    }
    if request.place_upper_on_cut {
        upper_builder.orient_cut_face_down(local_normal_vec.map(|v| -v));
    }

    let mut parts = Vec::new();
    if request.keep_lower {
        parts.push(lower_builder.encode_half(source, &descriptor, "_lower")?);
    }
    if request.keep_upper {
        parts.push(upper_builder.encode_half(source, &descriptor, "_upper")?);
    }

    let guard = TopologyGuard {
        volume_id: volume.id.as_utf16().to_vec(),
        asset_id: source.as_utf16().to_vec(),
        asset_digest: descriptor.digest.units().to_vec(),
        topology_revision: volume.source.topology_revision.get(),
        triangle_count: volume.source.triangle_count.get(),
    };

    let source_transform = wire::Transform {
        translation_mm: volume
            .transform
            .translation_mm
            .iter()
            .map(|v| v.get())
            .collect(),
        rotation: volume.transform.rotation.iter().map(|v| v.get()).collect(),
        scale: volume.transform.scale.iter().map(|v| v.get()).collect(),
    };

    Ok(Prepared {
        plate_id: plate.id.clone(),
        object_id: object.id.clone(),
        guard,
        source_asset: source.clone(),
        source_transform,
        parts,
        contour_loops,
        clears_paint: bisected_paint,
    })
}

impl PlanarCut {
    pub fn reply(&self) -> wire::PlanarCutReply {
        match &self.outcome {
            Err(refusal) => wire::PlanarCutReply::Refused(refusal.clone()),
            Ok(prepared) => wire::PlanarCutReply::Prepared(wire::PlanarCutPreview {
                parts: prepared
                    .parts
                    .iter()
                    .enumerate()
                    .map(|(idx, part)| wire::VolumeSplitPart {
                        triangle_count: part.triangles,
                        vertex_count: part.vertices,
                        geometry: idx as u64,
                        transform: prepared.source_transform.clone(),
                    })
                    .collect(),
                geometries: prepared
                    .parts
                    .iter()
                    .map(|part| wire::VolumeSplitGeometry {
                        digest: part.digest.clone(),
                        byte_length: part.payload.bytes.len() as u64,
                    })
                    .collect(),
                contour_loop_count: prepared.contour_loops,
                clears_paint: prepared.clears_paint,
            }),
        }
    }

    pub fn work(
        &self,
        state: &ProjectState,
        assets: &AssetRepository,
        request: &wire::PlanarCutStage,
        max_units: u64,
    ) -> Result<StagedWork, StageError> {
        let prepared = self.outcome.as_ref().map_err(|_| StageError::Invalid)?;
        let expected = prepared.parts.len();
        if request.volume_ids.len() != expected || request.asset_ids.len() != expected {
            return Err(StageError::Invalid);
        }

        let volume_ids: Vec<VolumeId> = request
            .volume_ids
            .iter()
            .map(|id| stable(id))
            .collect::<Option<_>>()
            .ok_or(StageError::Invalid)?;
        let asset_ids: Vec<AssetId> = request
            .asset_ids
            .iter()
            .map(|id| stable(id))
            .collect::<Option<_>>()
            .ok_or(StageError::Invalid)?;

        let distinct_assets: HashSet<&[u16]> =
            asset_ids.iter().map(|id: &AssetId| id.as_utf16()).collect();
        let distinct_volumes: HashSet<&[u16]> = volume_ids
            .iter()
            .map(|id: &VolumeId| id.as_utf16())
            .collect();
        if asset_ids.contains(&prepared.source_asset)
            || distinct_assets.len() != asset_ids.len()
            || distinct_volumes.len() != volume_ids.len()
            || distinct_volumes
                .iter()
                .any(|id| distinct_assets.contains(id))
        {
            return Err(StageError::Invalid);
        }

        let staged_assets: Vec<StagedAsset> = prepared
            .parts
            .iter()
            .zip(&asset_ids)
            .map(|(part, id)| {
                if let Some(existing_desc) = state.source_assets.iter().find(|d| {
                    d.id != prepared.source_asset && d.digest.units() == part.digest.as_slice()
                }) && let Some(lease) = assets.peek(&existing_desc.id)
                {
                    return StagedAsset::from_lease(lease).ok();
                }
                StagedAsset::new(renamed(&part.payload, id)).ok()
            })
            .collect::<Option<_>>()
            .ok_or(StageError::Invalid)?;

        let captured_err = |error| match error {
            CaptureError::Limit => StageError::Limit,
            _ => StageError::Invalid,
        };

        let first_cmd = CapturedCommand::replace_volume_mesh(
            prepared.guard.clone(),
            staged_assets[0].clone(),
            max_units,
        )
        .map_err(captured_err)?;

        if expected == 1 {
            return Ok(StagedWork::single(first_cmd));
        }

        let source_object = state
            .plates
            .iter()
            .flat_map(|p| p.objects.iter())
            .find(|o| o.id == prepared.object_id)
            .ok_or(StageError::Invalid)?;
        let source_volume = source_object
            .volumes
            .iter()
            .find(|v| v.id.as_utf16() == prepared.guard.volume_id.as_slice())
            .ok_or(StageError::Invalid)?;

        let base_name = String::from_utf16_lossy(source_volume.name.units());
        let second_name = Text::from_utf8(&format!("{}{}", base_name, prepared.parts[1].suffix));
        let second_volume = Arc::new(ProjectVolume {
            id: volume_ids[1].clone(),
            name: second_name,
            role: VolumeRole::Model,
            source: MeshSourceRef {
                asset_id: staged_assets[1].id().clone(),
                topology_revision: Number::new(0.0).map_err(|_| StageError::Invalid)?,
                triangle_count: Number::new(prepared.parts[1].triangles as f64)
                    .map_err(|_| StageError::Invalid)?,
                extra: ExtraFields::default(),
            },
            transform: source_volume.transform.clone(),
            config: source_volume.config.clone(),
            filament_id: source_volume.filament_id.clone(),
            annotations: Arc::new(FacetAnnotations {
                topology_revision: Number::new(0.0).map_err(|_| StageError::Invalid)?,
                color: Assignments::from_value(Value::Array(Vec::new()))
                    .map_err(|_| StageError::Invalid)?,
                support: Assignments::from_value(Value::Array(Vec::new()))
                    .map_err(|_| StageError::Invalid)?,
                seam: Assignments::from_value(Value::Array(Vec::new()))
                    .map_err(|_| StageError::Invalid)?,
                fuzzy_skin: Assignments::from_value(Value::Array(Vec::new()))
                    .map_err(|_| StageError::Invalid)?,
                brim: Assignments::from_value(Value::Array(Vec::new()))
                    .map_err(|_| StageError::Invalid)?,
                refinement: None,
                extra: ExtraFields::default(),
            }),
            emboss_text: None,
            emboss_svg: None,
            extension_data: None,
            extra: ExtraFields::default(),
        });

        match &request.objects {
            wire::OptionalSeparatedObjects::Absent(_) => {
                let second_cmd = CapturedCommand::add_volume(
                    prepared.object_id.clone(),
                    second_volume,
                    staged_assets[1].clone(),
                    max_units,
                )
                .map_err(captured_err)?;
                StagedWork::transaction(
                    Text::from_utf8("Cut to parts"),
                    vec![first_cmd, second_cmd],
                    max_units,
                )
                .map_err(captured_err)
            }
            wire::OptionalSeparatedObjects::Value(separated) => {
                let sep = separated.last().ok_or(StageError::Invalid)?;
                let new_object_id: ObjectId = stable(&sep.object_id).ok_or(StageError::Invalid)?;
                if new_object_id == prepared.object_id
                    || sep.instance_ids.len() != source_object.instances.len()
                {
                    return Err(StageError::Invalid);
                }
                let new_instances: Vec<Arc<ProjectInstance>> = source_object
                    .instances
                    .iter()
                    .zip(&sep.instance_ids)
                    .map(|(inst, raw_id)| {
                        let id: InstanceId = stable(raw_id)?;
                        Some(Arc::new(ProjectInstance {
                            id,
                            name: inst.name.clone(),
                            transform: inst.transform.clone(),
                            printable: inst.printable,
                            extension_data: inst.extension_data.clone(),
                            extra: inst.extra.clone(),
                        }))
                    })
                    .collect::<Option<_>>()
                    .ok_or(StageError::Invalid)?;
                let obj_base_name = String::from_utf16_lossy(source_object.name.units());
                let new_object = Arc::new(ProjectObject {
                    id: new_object_id,
                    name: Text::from_utf8(&format!(
                        "{}{}",
                        obj_base_name, prepared.parts[1].suffix
                    )),
                    config: source_object.config.clone(),
                    filament_id: source_object.filament_id.clone(),
                    volumes: List::from(vec![second_volume]),
                    instances: List::from(new_instances),
                    layer_ranges: List::default(),
                    brim_ears: None,
                    layer_height_profile: None,
                    extension_data: None,
                    extra: ExtraFields::default(),
                });
                let second_cmd = CapturedCommand::add_object_with_asset(
                    prepared.plate_id.clone(),
                    new_object,
                    staged_assets[1].clone(),
                    max_units,
                )
                .map_err(captured_err)?;
                StagedWork::transaction(
                    Text::from_utf8("Cut to objects"),
                    vec![first_cmd, second_cmd],
                    max_units,
                )
                .map_err(captured_err)
            }
        }
    }
}

fn renamed(payload: &AssetPayload, id: &AssetId) -> AssetPayload {
    let mut descriptor = payload.descriptor.clone();
    if let Value::Object(fields) = &mut descriptor {
        fields.insert(
            "id".encode_utf16().collect(),
            Value::String(id.as_utf16().to_vec()),
        );
    }
    AssetPayload {
        descriptor,
        bytes: payload.bytes.clone(),
    }
}

fn cross3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn lerp3(a: [f64; 3], b: [f64; 3], t: f64) -> [f64; 3] {
    [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ]
}

fn clip_triangle(pts: &[[f64; 3]; 3], dists: &[f64; 3], keep_positive: bool) -> Vec<[f64; 3]> {
    let signs = if keep_positive {
        *dists
    } else {
        dists.map(|d| -d)
    };
    let eps = 1e-7;
    let mut out = Vec::with_capacity(4);
    for i in 0..3 {
        let j = (i + 1) % 3;
        let p_cur = pts[i];
        let p_nxt = pts[j];
        let d_cur = signs[i];
        let d_nxt = signs[j];
        if d_cur >= -eps {
            out.push(p_cur);
        }
        if (d_cur > eps && d_nxt < -eps) || (d_cur < -eps && d_nxt > eps) {
            let t = d_cur / (d_cur - d_nxt);
            out.push(lerp3(p_cur, p_nxt, t.clamp(0.0, 1.0)));
        }
    }
    out
}

fn intersect_triangle_plane(pts: &[[f64; 3]; 3], dists: &[f64; 3]) -> Option<([f64; 3], [f64; 3])> {
    let eps = 1e-7;
    let mut crossings: Vec<([f64; 3], bool)> = Vec::new();
    for i in 0..3 {
        let j = (i + 1) % 3;
        let d_cur = dists[i];
        let d_nxt = dists[j];
        if (d_cur >= 0.0 && d_nxt < -eps) || (d_cur < -eps && d_nxt >= 0.0) {
            let t = d_cur / (d_cur - d_nxt);
            let pt = lerp3(pts[i], pts[j], t.clamp(0.0, 1.0));
            crossings.push((pt, d_cur >= 0.0));
        }
    }
    if crossings.len() == 2 {
        let (p0, pos_to_neg) = crossings[0];
        let (p1, _) = crossings[1];
        let dist = js_math::hypot(&[p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]]);
        if dist > 1e-6 {
            return Some(if pos_to_neg { (p0, p1) } else { (p1, p0) });
        }
    }
    None
}

fn quantize3(p: [f64; 3]) -> [i64; 3] {
    [
        (p[0] * 1000.0).round() as i64,
        (p[1] * 1000.0).round() as i64,
        (p[2] * 1000.0).round() as i64,
    ]
}

fn chain_loops(segments: &[([f64; 3], [f64; 3])]) -> Vec<Vec<[f64; 3]>> {
    if segments.is_empty() {
        return Vec::new();
    }
    let mut used = vec![false; segments.len()];
    let mut start_map: HashMap<[i64; 3], Vec<usize>> = HashMap::new();
    for (idx, (s, _)) in segments.iter().enumerate() {
        start_map.entry(quantize3(*s)).or_default().push(idx);
    }
    let mut loops = Vec::new();
    for seed in 0..segments.len() {
        if used[seed] {
            continue;
        }
        used[seed] = true;
        let mut poly = vec![segments[seed].0];
        let mut current_end = segments[seed].1;
        let start_key = quantize3(segments[seed].0);
        for _ in 0..segments.len() {
            let end_key = quantize3(current_end);
            if end_key == start_key && poly.len() >= 3 {
                break;
            }
            let next_opt = start_map
                .get(&end_key)
                .and_then(|list| list.iter().copied().find(|&idx| !used[idx]))
                .or_else(|| {
                    segments
                        .iter()
                        .enumerate()
                        .filter(|(idx, _)| !used[*idx])
                        .map(|(idx, (s, _))| {
                            let d = js_math::hypot(&[
                                s[0] - current_end[0],
                                s[1] - current_end[1],
                                s[2] - current_end[2],
                            ]);
                            (idx, d)
                        })
                        .filter(|(_, d)| *d <= 0.05)
                        .min_by(|a, b| a.1.total_cmp(&b.1))
                        .map(|(idx, _)| idx)
                });
            if let Some(next_idx) = next_opt {
                used[next_idx] = true;
                poly.push(current_end);
                current_end = segments[next_idx].1;
            } else {
                poly.push(current_end);
                break;
            }
        }
        if poly.len() >= 3 {
            loops.push(poly);
        }
    }
    loops
}

fn triangulate_loop_3d(
    poly: &[[f64; 3]],
    origin: [f64; 3],
    u_axis: [f64; 3],
    v_axis: [f64; 3],
) -> Vec<([f64; 3], [f64; 3], [f64; 3])> {
    if poly.len() < 3 {
        return Vec::new();
    }
    let project = |p: [f64; 3]| -> [f64; 2] {
        let rel = [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]];
        [
            rel[0] * u_axis[0] + rel[1] * u_axis[1] + rel[2] * u_axis[2],
            rel[0] * v_axis[0] + rel[1] * v_axis[1] + rel[2] * v_axis[2],
        ]
    };
    let pts2d: Vec<[f64; 2]> = poly.iter().map(|&p| project(p)).collect();
    let mut area2 = 0.0;
    for i in 0..pts2d.len() {
        let j = (i + 1) % pts2d.len();
        area2 += pts2d[i][0] * pts2d[j][1] - pts2d[j][0] * pts2d[i][1];
    }
    let mut indices: Vec<usize> = (0..poly.len()).collect();
    if area2 < 0.0 {
        indices.reverse();
    }

    let mut tris = Vec::with_capacity(poly.len() - 2);
    let mut guard = poly.len() * 3;
    while indices.len() > 3 && guard > 0 {
        guard -= 1;
        let n = indices.len();
        let mut ear_found = false;
        for idx in 0..n {
            let prev = indices[(idx + n - 1) % n];
            let curr = indices[idx];
            let next = indices[(idx + 1) % n];
            let a = pts2d[prev];
            let b = pts2d[curr];
            let c = pts2d[next];
            let cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
            if cross <= 1e-9 {
                continue;
            }
            let mut inside = false;
            for &other in &indices {
                if other == prev || other == curr || other == next {
                    continue;
                }
                if point_in_triangle_2d(pts2d[other], a, b, c) {
                    inside = true;
                    break;
                }
            }
            if !inside {
                tris.push((poly[prev], poly[curr], poly[next]));
                indices.remove(idx);
                ear_found = true;
                break;
            }
        }
        if !ear_found {
            break;
        }
    }
    if indices.len() == 3 {
        tris.push((poly[indices[0]], poly[indices[1]], poly[indices[2]]));
    } else if indices.len() > 3 {
        let first = indices[0];
        for i in 1..indices.len() - 1 {
            tris.push((poly[first], poly[indices[i]], poly[indices[i + 1]]));
        }
    }
    tris
}

fn point_in_triangle_2d(p: [f64; 2], a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> bool {
    let c1 = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    let c2 = (c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0]);
    let c3 = (a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0]);
    c1 >= -1e-9 && c2 >= -1e-9 && c3 >= -1e-9
}

#[allow(clippy::too_many_arguments)]
fn add_connector_geometry(
    conn: &wire::CutConnectorSpec,
    cut_center_world: [f64; 3],
    plane_normal: [f64; 3],
    u_axis: [f64; 3],
    v_axis: [f64; 3],
    to_local: &impl Fn([f64; 3]) -> [f64; 3],
    lower: &mut MeshBuilder,
    upper: &mut MeshBuilder,
) {
    let base_center = [
        cut_center_world[0] + conn.offset_x_mm * u_axis[0] + conn.offset_y_mm * v_axis[0],
        cut_center_world[1] + conn.offset_x_mm * u_axis[1] + conn.offset_y_mm * v_axis[1],
        cut_center_world[2] + conn.offset_x_mm * u_axis[2] + conn.offset_y_mm * v_axis[2],
    ];

    let sides = match conn.shape {
        wire::CutConnectorShape::Triangle => 3,
        wire::CutConnectorShape::Square => 4,
        wire::CutConnectorShape::Hexagon => 6,
        wire::CutConnectorShape::Circle => 16,
    };
    let snap_scale = match conn.kind {
        wire::CutConnectorKind::Snap => 1.05,
        wire::CutConnectorKind::Plug | wire::CutConnectorKind::Dowel => 1.0,
    };

    let r_male = 0.5 * conn.size_mm;
    let h_male = conn.depth_mm;
    let r_female = 0.5 * conn.size_mm + conn.tolerance_mm;
    let h_female = conn.depth_mm + conn.tolerance_mm;

    let add_prism =
        |builder: &mut MeshBuilder, radius: f64, height: f64, dir_sign: f64, outward: bool| {
            let r_top = radius * snap_scale;
            let top_center = [
                base_center[0] + dir_sign * height * plane_normal[0],
                base_center[1] + dir_sign * height * plane_normal[1],
                base_center[2] + dir_sign * height * plane_normal[2],
            ];
            let mut ring_base = Vec::with_capacity(sides);
            let mut ring_top = Vec::with_capacity(sides);
            for i in 0..sides {
                let angle = (2.0 * std::f64::consts::PI * (i as f64)) / (sides as f64);
                let ca = js_math::cos(angle);
                let sa = js_math::sin(angle);
                let b_world = [
                    base_center[0] + radius * (ca * u_axis[0] + sa * v_axis[0]),
                    base_center[1] + radius * (ca * u_axis[1] + sa * v_axis[1]),
                    base_center[2] + radius * (ca * u_axis[2] + sa * v_axis[2]),
                ];
                let t_world = [
                    top_center[0] + r_top * (ca * u_axis[0] + sa * v_axis[0]),
                    top_center[1] + r_top * (ca * u_axis[1] + sa * v_axis[1]),
                    top_center[2] + r_top * (ca * u_axis[2] + sa * v_axis[2]),
                ];
                ring_base.push(to_local(b_world));
                ring_top.push(to_local(t_world));
            }
            let top_c_local = to_local(top_center);
            let flip = (dir_sign > 0.0) != outward;
            for i in 0..sides {
                let j = (i + 1) % sides;
                let b0 = ring_base[i];
                let b1 = ring_base[j];
                let t0 = ring_top[i];
                let t1 = ring_top[j];
                if flip {
                    builder.add_triangle(b0, t0, b1);
                    builder.add_triangle(b1, t0, t1);
                    builder.add_triangle(top_c_local, t1, t0);
                } else {
                    builder.add_triangle(b0, b1, t0);
                    builder.add_triangle(b1, t1, t0);
                    builder.add_triangle(top_c_local, t0, t1);
                }
            }
        };

    match conn.kind {
        wire::CutConnectorKind::Plug | wire::CutConnectorKind::Snap => {
            add_prism(lower, r_male, h_male, 1.0, true);
            add_prism(upper, r_female, h_female, 1.0, false);
        }
        wire::CutConnectorKind::Dowel => {
            add_prism(lower, r_female, h_female, -1.0, false);
            add_prism(upper, r_female, h_female, 1.0, false);
        }
    }
}

#[derive(Default)]
struct MeshBuilder {
    vertices: Vec<[f64; 3]>,
    indices: Vec<u32>,
    welded: HashMap<[i64; 3], u32>,
}

impl MeshBuilder {
    fn vertex_count(&self) -> usize {
        self.vertices.len()
    }

    fn triangle_count(&self) -> usize {
        self.indices.len() / 3
    }

    fn push_vertex(&mut self, v: [f64; 3]) -> u32 {
        let key = [
            (v[0] * 1e5).round() as i64,
            (v[1] * 1e5).round() as i64,
            (v[2] * 1e5).round() as i64,
        ];
        *self.welded.entry(key).or_insert_with(|| {
            let idx = self.vertices.len() as u32;
            self.vertices.push(v);
            idx
        })
    }

    fn add_triangle(&mut self, a: [f64; 3], b: [f64; 3], c: [f64; 3]) {
        let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        if js_math::hypot(&cross3(ab, ac)) <= 1e-9 {
            return;
        }
        let i0 = self.push_vertex(a);
        let i1 = self.push_vertex(b);
        let i2 = self.push_vertex(c);
        if i0 != i1 && i1 != i2 && i2 != i0 {
            self.indices.extend_from_slice(&[i0, i1, i2]);
        }
    }

    fn add_polygon(&mut self, poly: &[[f64; 3]]) {
        if poly.len() < 3 {
            return;
        }
        for i in 1..poly.len() - 1 {
            self.add_triangle(poly[0], poly[i], poly[i + 1]);
        }
    }

    fn orient_cut_face_down(&mut self, cut_outward_normal: [f64; 3]) {
        if self.vertices.is_empty() {
            return;
        }
        let mut min_z_before = f64::INFINITY;
        let mut center = [0.0, 0.0, 0.0];
        for v in &self.vertices {
            if v[2] < min_z_before {
                min_z_before = v[2];
            }
            center[0] += v[0];
            center[1] += v[1];
            center[2] += v[2];
        }
        let count = self.vertices.len() as f64;
        center = center.map(|c| c / count);
        let q = quaternion_between(cut_outward_normal, [0.0, 0.0, -1.0]);
        let mut min_z_after = f64::INFINITY;
        for v in &mut self.vertices {
            let rel = [v[0] - center[0], v[1] - center[1], v[2] - center[2]];
            let rot = rotate_vector(rel, q);
            *v = [rot[0] + center[0], rot[1] + center[1], rot[2] + center[2]];
            if v[2] < min_z_after {
                min_z_after = v[2];
            }
        }
        let z_shift = min_z_before - min_z_after;
        if z_shift.is_finite() {
            for v in &mut self.vertices {
                v[2] += z_shift;
            }
        }
        let _ = multiply_quaternions(q, [0.0, 0.0, 0.0, 1.0]);
    }

    fn encode_half(
        &self,
        source_id: &AssetId,
        descriptor: &SourceAssetDescriptor,
        suffix: &'static str,
    ) -> Result<CutHalf, wire::PlanarCutRefusal> {
        use wire::PlanarCutRefusalCode as Code;
        let coords: Vec<f32> = self
            .vertices
            .iter()
            .flat_map(|v| [v[0] as f32, v[1] as f32, v[2] as f32])
            .collect();
        if coords.iter().any(|c| !c.is_finite()) {
            return Err(refusal(
                Code::InvalidMesh,
                "Cut mesh positions must fit finite float32",
            ));
        }
        let payload = encode(
            EncodeOptions {
                id: source_id.clone(),
                source_filename: descriptor.source_filename.clone(),
                provenance: descriptor.provenance.clone(),
                metadata_bytes: usize::MAX,
            },
            Coordinates::Float32(&coords),
            Some(&self.indices),
            Limits {
                asset_bytes: usize::MAX,
                vertices: usize::MAX,
                indices: usize::MAX,
            },
            || false,
        )
        .map_err(|_| refusal(Code::InvalidMesh, "Cut mesh payload is too large"))?;
        let digest = match &payload.descriptor {
            Value::Object(fields) => {
                match fields.get(&"digest".encode_utf16().collect::<Vec<_>>()) {
                    Some(Value::String(units)) => units.clone(),
                    _ => unreachable!("encoded descriptor has digest"),
                }
            }
            _ => unreachable!("encoded descriptor is object"),
        };
        Ok(CutHalf {
            payload,
            digest,
            triangles: self.triangle_count() as u64,
            vertices: self.vertex_count() as u64,
            suffix,
        })
    }
}
