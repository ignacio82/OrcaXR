//! Placement planning (`placementExchange.ts` over `transformOperations.ts`):
//! the instance transforms the workspace's mirror, reset, centre,
//! scale-to-fit, lay-flat and drop-to-bed edits submit, planned from an
//! acknowledged state and its assets. A plan's changes are one
//! `setInstanceTransforms` intent; drop to bed also reports each instance's
//! lowest point and move. Each refusal carries the browser's code and message,
//! in the browser's order. Bounds walk the browser's way — instances in order,
//! then their model volumes — over the shared mesh arithmetic.
use crate::assets::{AssetRepository, AssetSnapshot};
use crate::ids::InstanceId;
use crate::js_math::{convert::number_to_string, hypot};
use crate::mesh::{Bounds, Error as MeshError, Limits, Mesh};
use crate::model::{Encode, ProjectState, Transform, VolumeRole, find_instance};
use orcaxr_contracts::project_intent_types as wire;
use std::collections::BTreeMap;

pub mod arrange;
pub mod bed;
pub mod fields;
pub mod gizmo;
pub mod short_tower;
mod short_tower_hooks_generated;
pub mod wipe_tower;

pub type Vec3 = [f64; 3];
pub type Quaternion = [f64; 4];

/// One instance's planned transform.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Pose {
    pub translation: Vec3,
    pub rotation: Quaternion,
    pub scale: Vec3,
}
impl Pose {
    fn of(transform: &Transform) -> Self {
        Self {
            translation: transform.translation_mm.map(|v| v.get()),
            rotation: transform.rotation.map(|v| v.get()),
            scale: transform.scale.map(|v| v.get()),
        }
    }
}

/// A refusal: the browser's code and message.
#[derive(Debug, Clone, PartialEq)]
pub struct Refusal {
    pub code: wire::PlacementRefusalCode,
    pub message: String,
}
fn refuse(code: wire::PlacementRefusalCode, message: impl Into<String>) -> Refusal {
    Refusal {
        code,
        message: message.into(),
    }
}

/// One instance dropped to the bed.
#[derive(Debug, Clone, PartialEq)]
pub struct Drop {
    pub instance: InstanceId,
    pub min_z_before_mm: f64,
    pub delta_z_mm: f64,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Plan {
    pub changes: Vec<(InstanceId, Pose)>,
    pub drops: Vec<Drop>,
}

type Code = wire::PlacementRefusalCode;

/// Answer one request against an acknowledged state and its assets.
pub fn plan(
    state: &ProjectState,
    assets: &AssetRepository,
    request: &wire::PlacementRequest,
) -> Result<Plan, Refusal> {
    let assets = assets.capture_internal();
    let ids = |list: &[Vec<u16>]| -> Vec<Vec<u16>> { list.to_vec() };
    let changes = match request {
        wire::PlacementRequest::Mirror(m) => {
            let axis = match m.axis {
                wire::PlacementAxis::X => 0,
                wire::PlacementAxis::Y => 1,
                wire::PlacementAxis::Z => 2,
            };
            each_instance(state, &ids(&m.instance_ids), |mut pose| {
                pose.scale[axis] = -pose.scale[axis];
                pose
            })?
        }
        wire::PlacementRequest::ResetRotation(s) => {
            each_instance(state, &s.instance_ids, |pose| Pose {
                rotation: [0.0, 0.0, 0.0, 1.0],
                ..pose
            })?
        }
        wire::PlacementRequest::ResetScale(s) => {
            each_instance(state, &s.instance_ids, |pose| Pose {
                scale: [1.0; 3],
                ..pose
            })?
        }
        wire::PlacementRequest::ResetTransform(s) => {
            each_instance(state, &s.instance_ids, |pose| Pose {
                rotation: [0.0, 0.0, 0.0, 1.0],
                scale: [1.0; 3],
                ..pose
            })?
        }
        wire::PlacementRequest::CenterOnPlate(c) => {
            center(state, &assets, &c.instance_ids, Area::of(&c.area_mm))?
        }
        wire::PlacementRequest::ScaleToFit(s) => scale_to_fit(
            state,
            &assets,
            &s.instance_ids,
            Volume {
                min: [0, 1, 2].map(|k| s.volume_mm.min_mm[k]),
                max: [0, 1, 2].map(|k| s.volume_mm.max_mm[k]),
            },
        )?,
        wire::PlacementRequest::LayOnFace(l) => lay_on_face(
            state,
            &assets,
            &l.instance_id,
            [l.local_normal[0], l.local_normal[1], l.local_normal[2]],
        )?,
        wire::PlacementRequest::LayOnFacet(l) => {
            lay_on_facet(state, &assets, &l.instance_id, &l.volume_id, l.triangle)?
        }
        wire::PlacementRequest::DropToBed(s) => {
            return drop_to_bed(state, &assets, &s.instance_ids);
        }
        wire::PlacementRequest::AutoOrient(s) => auto_orient(state, &assets, &s.instance_ids)?,
    };
    Ok(Plan {
        changes,
        drops: Vec::new(),
    })
}

/// A plan in the wire's encoding, or the refusal.
pub fn reply(
    state: &ProjectState,
    assets: &AssetRepository,
    request: &wire::PlacementRequest,
) -> wire::PlacementReply {
    match plan(state, assets, request) {
        Ok(plan) => wire::PlacementReply::Plan(wire::PlacementPlan {
            changes: plan
                .changes
                .iter()
                .map(|(id, pose)| wire::InstanceTransform {
                    instance_id: id.as_utf16().to_vec(),
                    transform: wire::Transform {
                        translation_mm: pose.translation.to_vec(),
                        rotation: pose.rotation.to_vec(),
                        scale: pose.scale.to_vec(),
                    },
                })
                .collect(),
            drops: plan
                .drops
                .iter()
                .map(|drop| wire::PlacementDrop {
                    instance_id: drop.instance.as_utf16().to_vec(),
                    min_z_before_mm: drop.min_z_before_mm,
                    delta_z_mm: drop.delta_z_mm,
                })
                .collect(),
        }),
        Err(refusal) => wire::PlacementReply::Refused(wire::PlacementRefusal {
            code: refusal.code,
            message: refusal.message.encode_utf16().collect(),
        }),
    }
}

fn text(units: &[u16]) -> String {
    String::from_utf16_lossy(units)
}

fn instance_id(units: &[u16]) -> Option<InstanceId> {
    InstanceId::try_from_utf16(units.to_vec()).ok()
}

/// `eachInstance`: the first occurrence of each ID, in order.
fn each_instance(
    state: &ProjectState,
    ids: &[Vec<u16>],
    map: impl Fn(Pose) -> Pose,
) -> Result<Vec<(InstanceId, Pose)>, Refusal> {
    if ids.is_empty() {
        return Err(refuse(Code::EmptySelection, "Nothing is selected"));
    }
    let mut seen: Vec<&[u16]> = Vec::new();
    let mut changes = Vec::new();
    for id in ids {
        if seen.contains(&id.as_slice()) {
            continue;
        }
        seen.push(id);
        let found = instance_id(id).and_then(|id| find_instance(state, &id).map(|f| (id, f)));
        let Some((id, (_, _, instance))) = found else {
            return Err(refuse(
                Code::UnknownInstance,
                format!("Unknown instance {}", text(id)),
            ));
        };
        changes.push((id, map(Pose::of(&instance.transform))));
    }
    Ok(changes)
}

fn unique(ids: &[Vec<u16>]) -> Vec<Vec<u16>> {
    let mut out: Vec<Vec<u16>> = Vec::new();
    for id in ids {
        if !out.contains(id) {
            out.push(id.clone());
        }
    }
    out
}

/// `computeCanonicalInstanceBounds` over volumes of the given roles, with one
/// instance's transform optionally replaced (lay-on-face's probe).
pub(crate) fn bounds_with(
    state: &ProjectState,
    assets: &AssetSnapshot,
    ids: &[Vec<u16>],
    probe: Option<(&InstanceId, &Transform)>,
    roles: &[VolumeRole],
) -> Result<Bounds, Refusal> {
    if ids.is_empty() {
        return Err(refuse(
            Code::EmptySelection,
            "Canonical bounds require at least one instance",
        ));
    }
    let mut seen: Vec<&[u16]> = Vec::new();
    let mut meshes: BTreeMap<Vec<u16>, Mesh> = BTreeMap::new();
    let mut result = Bounds::empty();
    for id in ids {
        if seen.contains(&id.as_slice()) {
            return Err(refuse(
                Code::DuplicateInstance,
                format!("Canonical bounds contain duplicate instance {}", text(id)),
            ));
        }
        seen.push(id);
        let found =
            instance_id(id).and_then(|parsed| find_instance(state, &parsed).map(|f| (parsed, f)));
        let Some((parsed, (_, object, instance))) = found else {
            return Err(refuse(
                Code::UnknownInstance,
                format!("Unknown instance {}", text(id)),
            ));
        };
        let instance_transform = match probe {
            Some((target, transform)) if *target == parsed => transform,
            _ => &instance.transform,
        };
        for volume in object.volumes.iter() {
            if !roles.contains(&volume.role) {
                continue;
            }
            let asset = volume.source.asset_id.as_utf16().to_vec();
            let missing = || {
                refuse(
                    Code::MissingAsset,
                    format!(
                        "Volume {} references missing asset {}",
                        text(volume.id.as_utf16()),
                        text(&asset)
                    ),
                )
            };
            let descriptor = state
                .source_assets
                .iter()
                .find(|d| d.id == volume.source.asset_id)
                .ok_or_else(missing)?;
            let lease = assets.peek(&volume.source.asset_id).ok_or_else(missing)?;
            if !descriptor
                .matches_value(lease.descriptor())
                .unwrap_or(false)
            {
                return Err(refuse(
                    Code::AssetMetadata,
                    format!("Asset repository metadata differs for {}", text(&asset)),
                ));
            }
            if !meshes.contains_key(&asset) {
                let unlimited = Limits {
                    asset_bytes: usize::MAX,
                    vertices: usize::MAX,
                    indices: usize::MAX,
                };
                let mesh = Mesh::open(lease, unlimited, || false).map_err(|_| missing())?;
                meshes.insert(asset.clone(), mesh);
            }
            meshes[&asset]
                .accumulate_bounds(&mut result, &volume.transform, instance_transform, || false)
                .map_err(|error| match error {
                    MeshError::Transform => refuse(
                        Code::InvalidRotation,
                        "A canonical transform quaternion must be non-zero",
                    ),
                    _ => refuse(
                        Code::NonFiniteVertex,
                        "Canonical bounds contain a non-finite transformed vertex",
                    ),
                })?;
        }
    }
    result.finish().map_err(|_| {
        refuse(
            Code::NoGeometry,
            "Selected instances contain no bounded mesh geometry",
        )
    })
}

/// Model-volume bounds, as every placement edit measures them.
fn bounds(
    state: &ProjectState,
    assets: &AssetSnapshot,
    ids: &[Vec<u16>],
    probe: Option<(&InstanceId, &Transform)>,
) -> Result<Bounds, Refusal> {
    bounds_with(state, assets, ids, probe, &[VolumeRole::Model])
}

/// A printable area in printer millimetres (`AabbXY`, `WorkspaceBed.areaMm`):
/// a printer may offset it from the bed corner.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Area {
    pub x_min: f64,
    pub y_min: f64,
    pub x_max: f64,
    pub y_max: f64,
}
impl Area {
    pub fn of(wire: &wire::PlacementArea) -> Self {
        Self {
            x_min: wire.x_min,
            y_min: wire.y_min,
            x_max: wire.x_max,
            y_max: wire.y_max,
        }
    }
    /// `validArea`: finite corners and a positive width and depth.
    pub fn valid(&self) -> bool {
        [self.x_min, self.y_min, self.x_max, self.y_max]
            .iter()
            .all(|v| v.is_finite())
            && self.x_max > self.x_min
            && self.y_max > self.y_min
    }
}

/// A build volume's lowest and highest corners (`PrintVolumeMm`,
/// `WorkspaceBed.volumeMm`), in printer millimetres.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Volume {
    pub min: Vec3,
    pub max: Vec3,
}

/// `centerInstancesOnPlate`: on the midpoint of the area's corners.
fn center(
    state: &ProjectState,
    assets: &AssetSnapshot,
    ids: &[Vec<u16>],
    area: Area,
) -> Result<Vec<(InstanceId, Pose)>, Refusal> {
    if ids.is_empty() {
        return Err(refuse(Code::EmptySelection, "Nothing is selected"));
    }
    if !area.valid() {
        return Err(refuse(
            Code::InvalidBed,
            "Centring needs a positive printable area",
        ));
    }
    let b = bounds(state, assets, &unique(ids), None)?;
    let delta_x = (area.x_min + area.x_max) / 2.0 - (b.min[0] + b.max[0]) / 2.0;
    let delta_y = (area.y_min + area.y_max) / 2.0 - (b.min[1] + b.max[1]) / 2.0;
    each_instance(state, ids, |pose| Pose {
        translation: [
            pose.translation[0] + delta_x,
            pose.translation[1] + delta_y,
            pose.translation[2],
        ],
        ..pose
    })
}

/// `Math.min` over three values: NaN if any is NaN.
fn js_min3(a: f64, b: f64, c: f64) -> f64 {
    if a.is_nan() || b.is_nan() || c.is_nan() {
        return f64::NAN;
    }
    a.min(b).min(c)
}

/// The pinned tolerance: a hundredth of a millimetre on every side.
const FIT_TOLERANCE_MM: f64 = 0.02;

/// `scaleInstancesToFitPrintVolume`: centred on the midpoint of the
/// volume's corners and resting on its floor.
fn scale_to_fit(
    state: &ProjectState,
    assets: &AssetSnapshot,
    ids: &[Vec<u16>],
    Volume { min, max }: Volume,
) -> Result<Vec<(InstanceId, Pose)>, Refusal> {
    if ids.is_empty() {
        return Err(refuse(Code::EmptySelection, "Nothing is selected"));
    }
    let span = [0, 1, 2].map(|k| max[k] - min[k]);
    if !min.iter().chain(&max).all(|corner| corner.is_finite())
        || !span.iter().all(|side| side.is_finite() && *side > 0.0)
    {
        return Err(refuse(
            Code::InvalidBed,
            "Scaling to fit needs a positive printable volume",
        ));
    }
    let unique = unique(ids);
    let b = bounds(state, assets, &unique, None)?;
    let size = [0, 1, 2].map(|k| b.max[k] - b.min[k] + FIT_TOLERANCE_MM);
    if !size
        .iter()
        .all(|extent| extent.is_finite() && *extent > 0.0)
    {
        return Err(refuse(
            Code::DegenerateSelection,
            "The selection has no measurable size",
        ));
    }
    let factor = js_min3(span[0] / size[0], span[1] / size[1], span[2] / size[2]);
    if !factor.is_finite() || factor <= 0.0 {
        return Err(refuse(
            Code::DegenerateSelection,
            "The selection cannot be scaled to this volume",
        ));
    }
    if factor == 1.0 {
        return Ok(Vec::new());
    }
    let centre = [0, 1, 2].map(|k| (b.min[k] + b.max[k]) / 2.0);
    let scaled_min_z = centre[2] - ((b.max[2] - b.min[2]) * factor) / 2.0;
    let delta = [
        (min[0] + max[0]) / 2.0 - centre[0],
        (min[1] + max[1]) / 2.0 - centre[1],
        min[2] - scaled_min_z,
    ];
    each_instance(state, &unique, |pose| Pose {
        translation: [0, 1, 2]
            .map(|k| centre[k] + (pose.translation[k] - centre[k]) * factor + delta[k]),
        scale: pose.scale.map(|s| s * factor),
        ..pose
    })
}

/// `rotateVector`.
pub fn rotate_vector([vx, vy, vz]: Vec3, [x, y, z, w]: Quaternion) -> Vec3 {
    let tx = 2.0 * (y * vz - z * vy);
    let ty = 2.0 * (z * vx - x * vz);
    let tz = 2.0 * (x * vy - y * vx);
    [
        vx + w * tx + (y * tz - z * ty),
        vy + w * ty + (z * tx - x * tz),
        vz + w * tz + (x * ty - y * tx),
    ]
}

/// `multiplyQuaternions`.
pub fn multiply_quaternions(
    [lx, ly, lz, lw]: Quaternion,
    [rx, ry, rz, rw]: Quaternion,
) -> Quaternion {
    [
        lw * rx + lx * rw + ly * rz - lz * ry,
        lw * ry - lx * rz + ly * rw + lz * rx,
        lw * rz + lx * ry - ly * rx + lz * rw,
        lw * rw - lx * rx - ly * ry - lz * rz,
    ]
}

/// `quaternionBetween`: the shortest arc from one unit vector to another.
pub fn quaternion_between(from: Vec3, to: Vec3) -> Quaternion {
    let dot = from[0] * to[0] + from[1] * to[1] + from[2] * to[2];
    if dot >= 1.0 - 1e-9 {
        return [0.0, 0.0, 0.0, 1.0];
    }
    if dot <= -1.0 + 1e-9 {
        // Opposite vectors: any perpendicular axis gives a deterministic 180° turn.
        let axis = if from[0].abs() < 0.9 {
            [1.0, 0.0, 0.0]
        } else {
            [0.0, 1.0, 0.0]
        };
        let perpendicular = [
            from[1] * axis[2] - from[2] * axis[1],
            from[2] * axis[0] - from[0] * axis[2],
            from[0] * axis[1] - from[1] * axis[0],
        ];
        let length = hypot(&perpendicular);
        return [
            perpendicular[0] / length,
            perpendicular[1] / length,
            perpendicular[2] / length,
            0.0,
        ];
    }
    let cross = [
        from[1] * to[2] - from[2] * to[1],
        from[2] * to[0] - from[0] * to[2],
        from[0] * to[1] - from[1] * to[0],
    ];
    let w = 1.0 + dot;
    let length = hypot(&[cross[0], cross[1], cross[2], w]);
    [
        cross[0] / length,
        cross[1] / length,
        cross[2] / length,
        w / length,
    ]
}

/// `layInstanceOnFace`.
fn lay_on_face(
    state: &ProjectState,
    assets: &AssetSnapshot,
    id: &[u16],
    local_normal: Vec3,
) -> Result<Vec<(InstanceId, Pose)>, Refusal> {
    let found =
        instance_id(id).and_then(|parsed| find_instance(state, &parsed).map(|f| (parsed, f)));
    let Some((parsed, (_, _, instance))) = found else {
        return Err(refuse(
            Code::UnknownInstance,
            format!("Unknown instance {}", text(id)),
        ));
    };
    let length = hypot(&local_normal);
    if !length.is_finite() || length < 1e-9 {
        return Err(refuse(
            Code::InvalidNormal,
            "The chosen facet has no usable normal",
        ));
    }
    let normal = local_normal.map(|v| v / length);
    let pose = Pose::of(&instance.transform);
    let world_normal = rotate_vector(normal, pose.rotation);
    let alignment = quaternion_between(world_normal, [0.0, 0.0, -1.0]);
    let rotation = multiply_quaternions(alignment, pose.rotation);
    let rotated = Pose { rotation, ..pose };
    let probe = transform_with(&instance.transform, &rotated).ok_or_else(|| {
        refuse(
            Code::InvalidRotation,
            "A canonical transform quaternion must be non-zero",
        )
    })?;
    let b = bounds(state, assets, &[id.to_vec()], Some((&parsed, &probe)))?;
    Ok(vec![(
        parsed,
        Pose {
            translation: [
                rotated.translation[0],
                rotated.translation[1],
                rotated.translation[2] - b.min[2],
            ],
            ..rotated
        },
    )])
}

/// A pose over a canonical transform, when every component is finite.
fn transform_with(base: &Transform, pose: &Pose) -> Option<Transform> {
    use crate::model::Number;
    let number = |v: f64| Number::new(v).ok();
    let mut transform = base.clone();
    for k in 0..3 {
        transform.translation_mm[k] = number(pose.translation[k])?;
        transform.scale[k] = number(pose.scale[k])?;
    }
    for k in 0..4 {
        transform.rotation[k] = number(pose.rotation[k])?;
    }
    Some(transform)
}

/// `layInstanceOnFacet`: the facet's normal as three's `Triangle.getNormal`
/// computes it, turned by the volume's rotation into the instance's space.
fn lay_on_facet(
    state: &ProjectState,
    assets: &AssetSnapshot,
    id: &[u16],
    volume_id: &[u16],
    triangle: u64,
) -> Result<Vec<(InstanceId, Pose)>, Refusal> {
    let found = instance_id(id).and_then(|parsed| find_instance(state, &parsed));
    let Some((_, object, _)) = found else {
        return Err(refuse(
            Code::UnknownInstance,
            format!("Unknown instance {}", text(id)),
        ));
    };
    let Some(volume) = object.volumes.iter().find(|v| v.id.as_utf16() == volume_id) else {
        return Err(refuse(
            Code::UnknownVolume,
            format!("Unknown volume {}", text(volume_id)),
        ));
    };
    let unreadable = || {
        refuse(
            Code::InvalidFacet,
            format!("Volume {} has no readable mesh", text(volume.id.as_utf16())),
        )
    };
    let lease = assets
        .peek(&volume.source.asset_id)
        .ok_or_else(unreadable)?;
    let decoded = crate::mesh::decode_indexed(&lease).map_err(|_| unreadable())?;
    let indices = &decoded.indices;
    if triangle.saturating_mul(3).saturating_add(2) >= indices.len() as u64 {
        return Err(refuse(
            Code::InvalidFacet,
            format!(
                "Facet {} is not part of volume {}",
                number_to_string(triangle as f64),
                text(volume.id.as_utf16())
            ),
        ));
    }
    let t = triangle as usize;
    let vertex = |corner: usize| decoded.positions[indices[t * 3 + corner] as usize];
    let (a, b, c) = (vertex(0), vertex(1), vertex(2));
    let cb = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
    let ab = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    let cross = [
        cb[1] * ab[2] - cb[2] * ab[1],
        cb[2] * ab[0] - cb[0] * ab[2],
        cb[0] * ab[1] - cb[1] * ab[0],
    ];
    let length_sq = cross[0] * cross[0] + cross[1] * cross[1] + cross[2] * cross[2];
    let inverse = if length_sq > 0.0 {
        1.0 / length_sq.sqrt()
    } else {
        0.0
    };
    let normal = cross.map(|v| v * inverse);
    lay_on_face(
        state,
        assets,
        id,
        rotate_vector(normal, volume.transform.rotation.map(|v| v.get())),
    )
}

/// `dropInstancesToBed`.
fn drop_to_bed(
    state: &ProjectState,
    assets: &AssetSnapshot,
    ids: &[Vec<u16>],
) -> Result<Plan, Refusal> {
    if ids.is_empty() {
        return Err(refuse(Code::EmptySelection, "Nothing is selected"));
    }
    let mut seen: Vec<&[u16]> = Vec::new();
    let mut plan = Plan::default();
    for id in ids {
        if seen.contains(&id.as_slice()) {
            return Err(refuse(
                Code::DuplicateInstance,
                format!("Drop to bed contains duplicate instance {}", text(id)),
            ));
        }
        seen.push(id);
        let found =
            instance_id(id).and_then(|parsed| find_instance(state, &parsed).map(|f| (parsed, f)));
        let Some((parsed, (_, _, instance))) = found else {
            return Err(refuse(
                Code::UnknownInstance,
                format!("Unknown instance {}", text(id)),
            ));
        };
        let b = bounds(state, assets, std::slice::from_ref(id), None)?;
        let min_z = b.min[2];
        let delta = if min_z == 0.0 { 0.0 } else { -min_z };
        let pose = Pose::of(&instance.transform);
        plan.drops.push(Drop {
            instance: parsed.clone(),
            min_z_before_mm: min_z,
            delta_z_mm: delta,
        });
        plan.changes.push((
            parsed,
            Pose {
                translation: [
                    pose.translation[0],
                    pose.translation[1],
                    pose.translation[2] + delta,
                ],
                ..pose
            },
        ));
    }
    Ok(plan)
}

#[derive(Clone, Copy)]
pub(crate) struct AutoOrientTriangle {
    pub(crate) normal: Vec3,
    pub(crate) centroid: Vec3,
    pub(crate) vertices: [Vec3; 3],
    pub(crate) area: f64,
}

/// Clusters coplanar triangle normals within ~3.6° (`dot >= 0.998`), ranks the
/// top 24 area-weighted clusters, and appends any missing cardinal axes.
pub(crate) fn cluster_orientation_normals(triangles: &[AutoOrientTriangle]) -> Vec<Vec3> {
    let mut clusters: Vec<(Vec3, f64)> = Vec::new();
    for tri in triangles {
        let mut matched = false;
        for (sum_n, sum_area) in &mut clusters {
            let len = hypot(sum_n);
            if len > 1e-9 {
                let dir = sum_n.map(|v| v / len);
                let dot = dir[0] * tri.normal[0] + dir[1] * tri.normal[1] + dir[2] * tri.normal[2];
                if dot >= 0.998 {
                    sum_n[0] += tri.normal[0] * tri.area;
                    sum_n[1] += tri.normal[1] * tri.area;
                    sum_n[2] += tri.normal[2] * tri.area;
                    *sum_area += tri.area;
                    matched = true;
                    break;
                }
            }
        }
        if !matched {
            clusters.push((tri.normal.map(|v| v * tri.area), tri.area));
        }
    }
    clusters.sort_by(|a, b| b.1.total_cmp(&a.1));

    let mut candidates: Vec<Vec3> = Vec::new();
    for (sum_n, _) in clusters.into_iter().take(24) {
        let len = hypot(&sum_n);
        if len > 1e-9 {
            candidates.push(sum_n.map(|v| v / len));
        }
    }
    for axis in [
        [0.0, 0.0, -1.0],
        [0.0, 0.0, 1.0],
        [1.0, 0.0, 0.0],
        [-1.0, 0.0, 0.0],
        [0.0, 1.0, 0.0],
        [0.0, -1.0, 0.0],
    ] {
        let already = candidates
            .iter()
            .any(|c| c[0] * axis[0] + c[1] * axis[1] + c[2] * axis[2] >= 0.9999);
        if !already {
            candidates.push(axis);
        }
    }
    candidates
}

/// Analytically scores one candidate downward normal against `triangles`.
/// Lower scores are better (less overhang, more bed contact, lower CoM).
pub(crate) fn score_orientation_normal(
    triangles: &[AutoOrientTriangle],
    total_area: f64,
    cand: Vec3,
) -> f64 {
    let overhang_cos_threshold = std::f64::consts::FRAC_1_SQRT_2;
    let area_scale = total_area.sqrt();
    let mut max_proj = f64::NEG_INFINITY;
    for tri in triangles {
        for v in &tri.vertices {
            let proj = v[0] * cand[0] + v[1] * cand[1] + v[2] * cand[2];
            if proj > max_proj {
                max_proj = proj;
            }
        }
    }
    let mut contact_area = 0.0;
    let mut overhang_area = 0.0;
    let mut weighted_height = 0.0;
    for tri in triangles {
        let dot = tri.normal[0] * cand[0] + tri.normal[1] * cand[1] + tri.normal[2] * cand[2];
        let c_proj =
            tri.centroid[0] * cand[0] + tri.centroid[1] * cand[1] + tri.centroid[2] * cand[2];
        let z_height = max_proj - c_proj;
        weighted_height += z_height * tri.area;
        if dot >= 0.995 {
            let on_bed = tri.vertices.iter().all(|v| {
                let p = v[0] * cand[0] + v[1] * cand[1] + v[2] * cand[2];
                max_proj - p <= 0.15
            });
            if on_bed {
                contact_area += tri.area;
            } else if z_height > 0.2 {
                overhang_area += tri.area * dot;
            }
        } else if dot > overhang_cos_threshold && z_height > 0.2 {
            overhang_area += tri.area * dot;
        }
    }
    let com_height = weighted_height / total_area;
    2.0 * overhang_area - 1.5 * contact_area + 0.25 * com_height * area_scale
}

/// Computes the world-space rotation and XY-preserving `minZ = 0` translation
/// that lays `instance` onto `local_normal` (`rotate_vector(local_normal, rot) = -Z`).
pub(crate) fn candidate_pose_for_normal(
    base_transform: &Transform,
    local_normal: Vec3,
    object_local_points: &[Vec3],
) -> Option<(Quaternion, Vec3)> {
    let length = hypot(&local_normal);
    if !length.is_finite() || length < 1e-9 {
        return None;
    }
    let normal = local_normal.map(|v| v / length);
    let pose = Pose::of(base_transform);
    let world_normal = rotate_vector(normal, pose.rotation);
    let alignment = quaternion_between(world_normal, [0.0, 0.0, -1.0]);
    let rotation = multiply_quaternions(alignment, pose.rotation);
    let mut min_z = f64::INFINITY;
    for p in object_local_points {
        let r = rotate_vector(*p, rotation);
        let z = r[2] + pose.translation[2];
        if !z.is_finite() {
            return None;
        }
        if z < min_z {
            min_z = z;
        }
    }
    if !min_z.is_finite() {
        return None;
    }
    let translation = [
        pose.translation[0],
        pose.translation[1],
        pose.translation[2] - min_z,
    ];
    if !rotation.iter().all(|v| v.is_finite()) || !translation.iter().all(|v| v.is_finite()) {
        return None;
    }
    Some((rotation, translation))
}

/// `autoOrientInstances`: selects the candidate bottom normal minimizing
/// overhanging area above 45°, maximizing flat bed contact area, and lowering
/// center-of-mass height, then lays each selected instance onto that normal.
fn auto_orient(
    state: &ProjectState,
    assets: &AssetSnapshot,
    ids: &[Vec<u16>],
) -> Result<Vec<(InstanceId, Pose)>, Refusal> {
    if ids.is_empty() {
        return Err(refuse(Code::EmptySelection, "Nothing is selected"));
    }
    let mut seen: Vec<&[u16]> = Vec::new();
    let mut changes = Vec::new();
    for id in ids {
        if seen.contains(&id.as_slice()) {
            return Err(refuse(
                Code::DuplicateInstance,
                format!("Auto-orient contains duplicate instance {}", text(id)),
            ));
        }
        seen.push(id);
        let found =
            instance_id(id).and_then(|parsed| find_instance(state, &parsed).map(|f| (parsed, f)));
        let Some((_, (_, object, instance))) = found else {
            return Err(refuse(
                Code::UnknownInstance,
                format!("Unknown instance {}", text(id)),
            ));
        };
        let inst_scale = instance.transform.scale.map(|n| n.get());
        let mut triangles = Vec::new();
        let mut total_area = 0.0;
        for volume in object.volumes.iter() {
            if volume.role != VolumeRole::Model {
                continue;
            }
            let asset = volume.source.asset_id.as_utf16().to_vec();
            let missing = || {
                refuse(
                    Code::MissingAsset,
                    format!(
                        "Volume {} references missing asset {}",
                        text(volume.id.as_utf16()),
                        text(&asset)
                    ),
                )
            };
            let descriptor = state
                .source_assets
                .iter()
                .find(|d| d.id == volume.source.asset_id)
                .ok_or_else(missing)?;
            let lease = assets.peek(&volume.source.asset_id).ok_or_else(missing)?;
            if !descriptor
                .matches_value(lease.descriptor())
                .unwrap_or(false)
            {
                return Err(refuse(
                    Code::AssetMetadata,
                    format!("Asset repository metadata differs for {}", text(&asset)),
                ));
            }
            let vol_scale = volume.transform.scale.map(|n| n.get());
            let vol_rot = volume.transform.rotation.map(|n| n.get());
            let vol_rot_len = hypot(&vol_rot);
            if !vol_rot_len.is_finite() || vol_rot_len == 0.0 {
                return Err(refuse(
                    Code::InvalidRotation,
                    "A canonical transform quaternion must be non-zero",
                ));
            }
            let vol_quat = vol_rot.map(|v| v / vol_rot_len);
            let vol_trans = volume.transform.translation_mm.map(|n| n.get());
            let transform_point = |p: [f64; 3]| -> Result<Vec3, Refusal> {
                let scaled = [
                    p[0] * vol_scale[0],
                    p[1] * vol_scale[1],
                    p[2] * vol_scale[2],
                ];
                let rotated = rotate_vector(scaled, vol_quat);
                let out = [
                    (rotated[0] + vol_trans[0]) * inst_scale[0],
                    (rotated[1] + vol_trans[1]) * inst_scale[1],
                    (rotated[2] + vol_trans[2]) * inst_scale[2],
                ];
                if !out.iter().all(|v| v.is_finite()) {
                    return Err(refuse(
                        Code::NonFiniteVertex,
                        "Canonical bounds contain a non-finite transformed vertex",
                    ));
                }
                Ok(out)
            };
            let decoded = crate::mesh::decode_indexed(&lease).map_err(|_| missing())?;
            let tri_count = decoded.indices.len() / 3;
            for t in 0..tri_count {
                let a = transform_point(decoded.positions[decoded.indices[t * 3] as usize])?;
                let b = transform_point(decoded.positions[decoded.indices[t * 3 + 1] as usize])?;
                let c = transform_point(decoded.positions[decoded.indices[t * 3 + 2] as usize])?;
                let cb = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
                let ab = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
                let cross = [
                    cb[1] * ab[2] - cb[2] * ab[1],
                    cb[2] * ab[0] - cb[0] * ab[2],
                    cb[0] * ab[1] - cb[1] * ab[0],
                ];
                let double_area = hypot(&cross);
                if !double_area.is_finite() || double_area <= 1e-9 {
                    continue;
                }
                let area = 0.5 * double_area;
                let normal = cross.map(|v| v / double_area);
                let centroid = [
                    (a[0] + b[0] + c[0]) / 3.0,
                    (a[1] + b[1] + c[1]) / 3.0,
                    (a[2] + b[2] + c[2]) / 3.0,
                ];
                total_area += area;
                triangles.push(AutoOrientTriangle {
                    normal,
                    centroid,
                    vertices: [a, b, c],
                    area,
                });
            }
        }
        if triangles.is_empty() || total_area <= 0.0 {
            return Err(refuse(
                Code::NoGeometry,
                "Selected instances contain no bounded mesh geometry",
            ));
        }

        let candidates = cluster_orientation_normals(&triangles);
        let mut best_normal = candidates[0];
        let mut best_score = f64::INFINITY;
        for cand in candidates {
            let score = score_orientation_normal(&triangles, total_area, cand);
            if score < best_score {
                best_score = score;
                best_normal = cand;
            }
        }
        changes.extend(lay_on_face(state, assets, id, best_normal)?);
    }
    Ok(changes)
}
