//! Deterministic standard 3MF model projection from an admitted frozen project.
//! Owns immutable mesh leases, not a live session or completed package. Missing
//! or malformed geometry yields explicit omissions; resource/cancel/metadata
//! failures never become a successful partial projection. Host capture, complete
//! envelope/metadata/ZIP assembly and publication remain separate responsibilities.
mod attributes;
mod layout;
pub mod metadata;
mod paint;
pub mod settings;
mod write;
use super::{facets, xml};
use attributes::{Attributes, Facets, Namespaces};
use orcaxr_contracts::canonical::Value;
use orcaxr_project::{
    assets::AssetLease,
    mesh::{self, Mesh},
    model::*,
    validation::ValidatedProject,
};
use paint::Paint;
use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
    sync::Arc,
};
const NS: &str = "https://orcaxr.martinez.fyi/3mf/project/1";
pub const PATH: &str = "3D/3dmodel.model";
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    ResourceLimit,
    MissingPrintableArea,
    AssetMetadata,
    DuplicateAsset,
    UnexpectedAsset,
    DrawingPath,
    DrawingCollision,
    Attribute,
    FacetIndex,
    DuplicateAttribute,
    Cancelled,
    Mesh(mesh::Error),
    Xml(xml::Error),
    Paint(facets::Error),
}
impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "bbs_model_{self:?}")
    }
}
impl std::error::Error for Error {}
impl From<xml::Error> for Error {
    fn from(e: xml::Error) -> Self {
        Self::Xml(e)
    }
}
impl From<facets::Error> for Error {
    fn from(e: facets::Error) -> Self {
        Self::Paint(e)
    }
}
#[derive(Clone, Copy, Debug, Default)]
pub struct Limits {
    pub mesh: mesh::Limits,
    /// Combined visited graph records, declared/supplied assets and extensions.
    pub records: usize,
    /// Combined relevant UTF-16 input units, counted before copying/scanning.
    pub text_units: usize,
    pub paint_entries: usize,
    pub paint_nodes: usize,
    /// Output geometry visits, including repeated use of one shared source mesh.
    pub vertices: usize,
    pub triangles: usize,
    pub output_bytes: usize,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MeshOmission {
    Missing,
    Invalid(mesh::Error),
}
/// Indices are zero-based in canonical sorted-plate/object projection order.
/// These core-model warnings describe omitted standard data, not full-package
/// metadata warnings. Canonical-envelope preservation remains mandatory.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Warning {
    MeshOmitted {
        object: usize,
        volume: usize,
        reason: MeshOmission,
    },
    MaterialLimit {
        count: usize,
    },
    UnavailableColor {
        object: usize,
        volume: usize,
    },
    RefinedColor {
        object: usize,
        volume: usize,
        triangle: u64,
    },
    Brim {
        object: usize,
        volume: usize,
    },
    UnavailableAssignment {
        object: usize,
        volume: Option<usize>,
    },
}
struct Budget {
    remaining: Limits,
}
impl Budget {
    fn charge(remaining: &mut usize, n: usize) -> Result<(), Error> {
        *remaining = remaining.checked_sub(n).ok_or(Error::ResourceLimit)?;
        Ok(())
    }
    fn record(&mut self) -> Result<(), Error> {
        Self::charge(&mut self.remaining.records, 1)
    }
    fn text(&mut self, v: &[u16]) -> Result<(), Error> {
        Self::charge(&mut self.remaining.text_units, v.len())
    }
    fn entry(&mut self) -> Result<(), Error> {
        Self::charge(&mut self.remaining.paint_entries, 1)
    }
}
fn check(cancelled: &mut impl FnMut() -> bool) -> Result<(), Error> {
    if cancelled() {
        Err(Error::Cancelled)
    } else {
        Ok(())
    }
}
pub(super) struct PhysicalExportEntry<'a> {
    pub filament: &'a PhysicalFilament,
    pub inert: bool,
}

pub(super) struct PhysicalExportLayout<'a> {
    pub is_single_extruder_mm: bool,
    pub is_multi_head_toolchanger: bool,
    pub base_nozzle_len: usize,
    pub entries: Vec<PhysicalExportEntry<'a>>,
    pub slot_by_id: BTreeMap<&'a [u16], usize>,
}

pub(super) fn truthy_config_flag(v: Option<&Value>) -> bool {
    match v {
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => *n == 1.0,
        Some(Value::String(s)) => eq(s, "1") || eq(s, "true"),
        _ => false,
    }
}

pub(super) fn build_physical_export_layout<'a>(state: &'a ProjectState) -> PhysicalExportLayout<'a> {
    let is_single_extruder_mm =
        truthy_config_flag(field(state.config.value(), "single_extruder_multi_material"));
    let base_nozzle_len = match field(state.config.value(), "nozzle_diameter") {
        Some(Value::Array(items)) => items.len(),
        Some(Value::Null) | None => 0,
        Some(_) => 1,
    };
    let is_multi_head_toolchanger =
        !is_single_extruder_mm && (base_nozzle_len >= 2 || state.printer.tool_count.get() >= 2.0);
    let physical = &state.filaments.physical;
    let mut seen_tools = BTreeSet::new();
    let mut all_valid_tools = true;
    let mut max_tool: usize = 0;
    for f in physical.iter() {
        let t = f.tool_id.get();
        if !t.is_finite() || t.fract() != 0.0 || t < 0.0 || t >= 64.0 {
            all_valid_tools = false;
            break;
        }
        let tu = t as usize;
        if !seen_tools.insert(tu) {
            all_valid_tools = false;
            break;
        }
        max_tool = max_tool.max(tu);
    }
    let sparse = is_multi_head_toolchanger
        && !physical.is_empty()
        && all_valid_tools
        && max_tool + 1 > physical.len();

    let mut entries = Vec::new();
    let mut slot_by_id = BTreeMap::new();
    if !sparse {
        for (idx, f) in physical.iter().enumerate() {
            entries.push(PhysicalExportEntry {
                filament: f,
                inert: false,
            });
            slot_by_id.insert(f.id.as_utf16(), idx + 1);
        }
    } else {
        let fallback = physical
            .iter()
            .find(|f| f.enabled)
            .unwrap_or(&physical[0]);
        for slot in 0..=max_tool {
            if let Some(matched) = physical
                .iter()
                .find(|f| (f.tool_id.get() - slot as f64).abs() < 1e-9)
            {
                entries.push(PhysicalExportEntry {
                    filament: matched,
                    inert: false,
                });
                slot_by_id.insert(matched.id.as_utf16(), slot + 1);
            } else {
                entries.push(PhysicalExportEntry {
                    filament: fallback,
                    inert: true,
                });
            }
        }
    }
    PhysicalExportLayout {
        is_single_extruder_mm,
        is_multi_head_toolchanger,
        base_nozzle_len,
        entries,
        slot_by_id,
    }
}

fn eq(units: &[u16], s: &str) -> bool {
    units.iter().copied().eq(s.encode_utf16())
}
fn field<'a>(v: &'a Value, name: &str) -> Option<&'a Value> {
    let Value::Object(fields) = v else {
        return None;
    };
    let mut key = [0; 128];
    if name.len() > key.len() {
        return None;
    }
    for (i, b) in name.bytes().enumerate() {
        key[i] = u16::from(b);
    }
    fields.get(&key[..name.len()])
}
fn array(v: Option<&Value>) -> Result<&[Value], Error> {
    match v {
        None => Ok(&[]),
        Some(Value::Array(v)) => Ok(v),
        _ => Err(Error::Attribute),
    }
}
fn text(v: Option<&Value>) -> Result<&[u16], Error> {
    match v {
        Some(Value::String(v)) => Ok(v),
        _ => Err(Error::Attribute),
    }
}
struct Material<'a> {
    name: &'a [u16],
    color: [u16; 9],
}
struct Volume<'a> {
    value: &'a ProjectVolume,
    id: usize,
    emit_leaf: bool,
    mesh: Option<Mesh>,
    attributes: Attributes<'a>,
    component: Attributes<'a>,
    facets: Facets<'a>,
    paint: Paint<'a>,
}
#[derive(Clone, Copy)]
enum PaintWarning {
    RefinedColor(u64),
    UnavailableColor,
    Brim,
}
struct SharedLeaf<'a> {
    id: usize,
    volume: &'a ProjectVolume,
    paint_warnings: Vec<PaintWarning>,
}
fn extension_field<'a>(volume: &'a ProjectVolume, key: &str) -> Option<&'a Value> {
    volume
        .extension_data
        .as_ref()
        .and_then(|data| field(data.value(), key))
}
fn shared_leaf_matches(cand: &ProjectVolume, volume: &ProjectVolume) -> bool {
    let cand_object = extension_field(cand, attributes::OBJECT);
    let vol_object = extension_field(volume, attributes::OBJECT);
    if cand_object != vol_object {
        return false;
    }
    let cand_facets = extension_field(cand, attributes::FACET);
    let vol_facets = extension_field(volume, attributes::FACET);
    if cand_facets != vol_facets {
        return false;
    }
    if cand_facets.is_some()
        && cand.source.triangle_count.get() != volume.source.triangle_count.get()
    {
        return false;
    }
    Arc::ptr_eq(&cand.annotations, &volume.annotations) || cand.annotations == volume.annotations
}
struct Instance<'a> {
    value: &'a ProjectInstance,
    attributes: Attributes<'a>,
}
struct Object<'a> {
    value: &'a ProjectObject,
    plate_index: usize,
    id: usize,
    origin: [f64; 2],
    attributes: Attributes<'a>,
    volumes: Vec<Volume<'a>>,
    instances: Vec<Instance<'a>>,
}
pub struct Authoring<'a> {
    state: &'a ProjectState,
    plates: Vec<&'a ProjectPlate>,
    objects: Vec<Object<'a>>,
    materials: Vec<Material<'a>>,
    slots: BTreeMap<&'a [u16], usize>,
    namespaces: Namespaces<'a>,
    material_id: usize,
    warnings: Vec<Warning>,
    limits: Limits,
    flags: [bool; 3],
}
impl<'a> Authoring<'a> {
    /// Prepare off session authority. Assets must come from the same immutable
    /// export/staging capture. Supplied leases are verified against the entire
    /// declared descriptor (including unknown fields). Descriptor equality and
    /// bounded sorts are synchronous; ingress/capture must bound their data too.
    /// The caller retains graph admission; preparation does not rehash geometry.
    pub fn new(
        project: &'a ValidatedProject,
        assets: impl IntoIterator<Item = AssetLease>,
        limits: Limits,
        mut cancelled: impl FnMut() -> bool,
    ) -> Result<Self, Error> {
        check(&mut cancelled)?;
        let state = project.state();
        let mut budget = Budget { remaining: limits };
        budget.text(state.name.units())?;
        let mut declarations = BTreeMap::new();
        for descriptor in state.source_assets.iter() {
            check(&mut cancelled)?;
            budget.record()?;
            budget.text(descriptor.id.as_utf16())?;
            declarations.insert(descriptor.id.as_utf16(), descriptor);
        }
        let mut supplied = BTreeMap::new();
        for asset in assets {
            check(&mut cancelled)?;
            budget.record()?;
            let descriptor = declarations
                .get(asset.id().as_utf16())
                .ok_or(Error::UnexpectedAsset)?;
            if !descriptor
                .matches_value(asset.descriptor())
                .map_err(|_| Error::AssetMetadata)?
            {
                return Err(Error::AssetMetadata);
            }
            if supplied.insert(descriptor.id.as_utf16(), asset).is_some() {
                return Err(Error::DuplicateAsset);
            }
        }
        let physical_layout = build_physical_export_layout(state);
        let mut materials = Vec::new();
        let mut slots = BTreeMap::new();
        for (idx, entry) in physical_layout.entries.iter().enumerate() {
            check(&mut cancelled)?;
            budget.record()?;
            let id = entry.filament.id.as_utf16();
            let name = entry.filament.name.units();
            let color = entry.filament.color.units();
            if !entry.inert {
                budget.text(id)?;
            }
            budget.text(name)?;
            budget.text(color)?;
            materials.push(Material {
                name,
                color: layout::color(color),
            });
            if !entry.inert {
                slots.insert(id, idx + 1);
            }
        }
        for f in state.filaments.mixed.iter() {
            check(&mut cancelled)?;
            budget.record()?;
            if !f.enabled {
                continue;
            }
            let id = f.id.as_utf16();
            let name = f.name.units();
            let color = f.display_color.units();
            budget.text(id)?;
            budget.text(name)?;
            budget.text(color)?;
            materials.push(Material {
                name,
                color: layout::color(color),
            });
            slots.insert(id, materials.len());
        }
        let mut warnings = Vec::new();
        if materials.len() > 64 {
            warnings.push(Warning::MaterialLimit {
                count: materials.len(),
            });
        }
        let mut plates = Vec::new();
        for plate in state.plates.iter() {
            budget.record()?;
            check(&mut cancelled)?;
            plates.push(plate.as_ref());
        }
        plates.sort_by(|a, b| a.order.get().partial_cmp(&b.order.get()).unwrap());
        let origins = layout::origins(state, &plates, &mut budget, &mut cancelled)?;
        let mut namespaces = Namespaces::default();
        let mut objects = Vec::new();
        let mut cache = BTreeMap::<&[u16], Result<Mesh, MeshOmission>>::new();
        // Deduplicate identical leaf mesh+paint `<object>`s across DIFFERENT
        // parent objects (e.g. multi-copy plates where N objects reference one
        // shared painted mesh). Each parent tracks its own `used_in_parent` set
        // so two volumes inside the SAME parent never collide on `<part id>`.
        let mut shared_leaves =
            BTreeMap::<(&[u16], &[u16], Option<usize>), Vec<SharedLeaf<'a>>>::new();
        let mut next = 1usize;
        let mut flags = [false; 3];
        for (plate_index, plate) in plates.iter().enumerate() {
            for object in plate.objects.iter() {
                check(&mut cancelled)?;
                budget.record()?;
                budget.text(object.id.as_utf16())?;
                budget.text(object.name.units())?;
                if let Some(id) = &object.filament_id {
                    budget.text(id.as_utf16())?;
                }
                let object_index = objects.len();
                let mut volumes = Vec::new();
                let mut instances = Vec::new();
                let mut used_in_parent = BTreeSet::<usize>::new();
                let attributes = attributes::read(
                    object.extension_data.as_ref(),
                    attributes::OBJECT,
                    &mut namespaces,
                    &mut budget,
                    &mut cancelled,
                )?;
                if object
                    .filament_id
                    .as_ref()
                    .is_some_and(|id| !slots.contains_key(id.as_utf16()))
                {
                    warnings.push(Warning::UnavailableAssignment {
                        object: object_index,
                        volume: None,
                    });
                }
                for (vi, volume) in object.volumes.iter().enumerate() {
                    check(&mut cancelled)?;
                    budget.record()?;
                    budget.text(volume.id.as_utf16())?;
                    budget.text(volume.name.units())?;
                    let asset_id = volume.source.asset_id.as_utf16();
                    budget.text(asset_id)?;
                    if let Some(id) = &volume.filament_id {
                        budget.text(id.as_utf16())?;
                    }
                    if !cache.contains_key(asset_id) {
                        let mesh = match supplied.get(asset_id) {
                            None => Err(MeshOmission::Missing),
                            Some(asset) => {
                                match Mesh::open(asset.clone(), limits.mesh, &mut cancelled) {
                                    Ok(mesh) => Ok(mesh),
                                    Err(
                                        e @ (mesh::Error::Limits
                                        | mesh::Error::Allocation
                                        | mesh::Error::Cancelled),
                                    ) => return Err(Error::Mesh(e)),
                                    Err(e) => Err(MeshOmission::Invalid(e)),
                                }
                            }
                        };
                        cache.insert(asset_id, mesh);
                    }
                    let resolved_slot = volume
                        .filament_id
                        .as_ref()
                        .or(object.filament_id.as_ref())
                        .and_then(|id| slots.get(id.as_utf16()).copied());
                    let leaf_key = (asset_id, volume.name.units(), resolved_slot);
                    let reused = match &cache[asset_id] {
                        Ok(mesh) => shared_leaves
                            .get(&leaf_key)
                            .and_then(|bucket| {
                                bucket.iter().find(|cand| {
                                    !used_in_parent.contains(&cand.id)
                                        && shared_leaf_matches(cand.volume, volume)
                                })
                            })
                            .map(|cand| (cand.id, cand.paint_warnings.clone(), mesh.clone())),
                        Err(_) => None,
                    };
                    if let Some((id, paint_warnings, mesh)) = reused {
                        used_in_parent.insert(id);
                        if volume
                            .filament_id
                            .as_ref()
                            .is_some_and(|id| !slots.contains_key(id.as_utf16()))
                        {
                            warnings.push(Warning::UnavailableAssignment {
                                object: object_index,
                                volume: Some(vi),
                            });
                        }
                        let component = attributes::read(
                            volume.extension_data.as_ref(),
                            attributes::COMPONENT,
                            &mut namespaces,
                            &mut budget,
                            &mut cancelled,
                        )?;
                        for w in paint_warnings {
                            warnings.push(match w {
                                PaintWarning::RefinedColor(triangle) => Warning::RefinedColor {
                                    object: object_index,
                                    volume: vi,
                                    triangle,
                                },
                                PaintWarning::UnavailableColor => Warning::UnavailableColor {
                                    object: object_index,
                                    volume: vi,
                                },
                                PaintWarning::Brim => Warning::Brim {
                                    object: object_index,
                                    volume: vi,
                                },
                            });
                        }
                        volumes.push(Volume {
                            value: volume,
                            id,
                            emit_leaf: false,
                            mesh: Some(mesh),
                            attributes: Vec::new(),
                            component,
                            facets: Vec::new(),
                            paint: Paint {
                                entries: Vec::new(),
                            },
                        });
                        continue;
                    }
                    let id = next;
                    next = next.checked_add(1).ok_or(Error::ResourceLimit)?;
                    let mesh = match &cache[asset_id] {
                        Ok(mesh) => {
                            Budget::charge(&mut budget.remaining.vertices, mesh.vertex_count())?;
                            Budget::charge(&mut budget.remaining.triangles, mesh.triangle_count())?;
                            Some(mesh.clone())
                        }
                        Err(reason) => {
                            warnings.push(Warning::MeshOmitted {
                                object: object_index,
                                volume: vi,
                                reason: *reason,
                            });
                            None
                        }
                    };
                    if volume
                        .filament_id
                        .as_ref()
                        .is_some_and(|id| !slots.contains_key(id.as_utf16()))
                    {
                        warnings.push(Warning::UnavailableAssignment {
                            object: object_index,
                            volume: Some(vi),
                        });
                    }
                    let attributes = attributes::read(
                        volume.extension_data.as_ref(),
                        attributes::OBJECT,
                        &mut namespaces,
                        &mut budget,
                        &mut cancelled,
                    )?;
                    let component = attributes::read(
                        volume.extension_data.as_ref(),
                        attributes::COMPONENT,
                        &mut namespaces,
                        &mut budget,
                        &mut cancelled,
                    )?;
                    let facet_extensions = attributes::facets(
                        volume.extension_data.as_ref(),
                        volume.source.triangle_count.get(),
                        &mut namespaces,
                        &mut budget,
                        &mut cancelled,
                    )?;
                    if let Some(mesh) = &mesh
                        && facet_extensions
                            .iter()
                            .any(|(triangle, _)| *triangle >= mesh.triangle_count() as u64)
                    {
                        return Err(Error::FacetIndex);
                    }
                    let warn_start = warnings.len();
                    let paint = Paint::new(
                        &volume.annotations,
                        &slots,
                        object_index,
                        vi,
                        &mut flags,
                        &mut warnings,
                        &mut budget,
                        &mut cancelled,
                    )?;
                    let emit_leaf = mesh.is_some();
                    if emit_leaf {
                        used_in_parent.insert(id);
                        let paint_warnings = warnings[warn_start..]
                            .iter()
                            .filter_map(|w| match *w {
                                Warning::RefinedColor { triangle, .. } => {
                                    Some(PaintWarning::RefinedColor(triangle))
                                }
                                Warning::UnavailableColor { .. } => {
                                    Some(PaintWarning::UnavailableColor)
                                }
                                Warning::Brim { .. } => Some(PaintWarning::Brim),
                                _ => None,
                            })
                            .collect();
                        shared_leaves.entry(leaf_key).or_default().push(SharedLeaf {
                            id,
                            volume,
                            paint_warnings,
                        });
                    }
                    volumes.push(Volume {
                        value: volume,
                        id,
                        emit_leaf,
                        mesh,
                        attributes,
                        component,
                        facets: facet_extensions,
                        paint,
                    });
                }
                for instance in object.instances.iter() {
                    check(&mut cancelled)?;
                    budget.record()?;
                    budget.text(instance.id.as_utf16())?;
                    instances.push(Instance {
                        value: instance,
                        attributes: attributes::read(
                            instance.extension_data.as_ref(),
                            attributes::BUILD,
                            &mut namespaces,
                            &mut budget,
                            &mut cancelled,
                        )?,
                    });
                }
                let id = next;
                next = next.checked_add(1).ok_or(Error::ResourceLimit)?;
                objects.push(Object {
                    value: object,
                    plate_index,
                    id,
                    origin: origins[plate_index],
                    attributes,
                    volumes,
                    instances,
                });
            }
        }
        if next as u64 > 9_007_199_254_740_991 {
            return Err(Error::ResourceLimit);
        }
        namespaces.finish();
        check(&mut cancelled)?;
        Ok(Self {
            state,
            plates,
            objects,
            materials,
            slots,
            namespaces,
            material_id: next,
            warnings,
            limits,
            flags,
        })
    }
    pub fn warnings(&self) -> &[Warning] {
        &self.warnings
    }
}
