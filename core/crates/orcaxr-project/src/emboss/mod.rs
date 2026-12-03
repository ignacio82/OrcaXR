//! Text embossing over a live session (`embossExchange.ts` over `emboss.ts`):
//! a recipe and the host's glyph outlines (already flattened to contours in
//! font units, keyed by code point) laid out, triangulated and extruded
//! (`mesh::extrude`), then staged as a new text part or a re-cut of one.
//!
//! A host without a font stack of its own reads the operator's font file
//! with [`font`] (the browser's TrueType reader) and cuts a recipe with it
//! ([`prepare_text`], `embossFontExchange.ts`).
pub mod font;
use crate::assets::{AssetPayload, AssetRepository};
use crate::commands::staged::{CaptureError, CapturedCommand, StagedWork};
use crate::commands::{PartPlacement, Recipe, StagedAsset};
use crate::drawn::{self, stable, units};
use crate::ids::AssetId;
use crate::js_math::{self, convert};
use crate::mesh::extrude::{ExtrudeOptions, ExtrudeRefusal, Extruded, extrude, extrude_grouped};
use crate::model::{Decode, EmbossTextConfiguration, ProjectState, VolumeRole};
use crate::picking;
use orcaxr_contracts::canonical::Value;
use orcaxr_contracts::project_intent_types as wire;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

pub use crate::drawn::{Error, MAX_PAGE};

/// The asset ID a preview is encoded under until staging names it.
const PREVIEW_ASSET_ID: &str = "import:emboss:preview";

struct Glyph {
    advance: f64,
    contours: Vec<Vec<[f64; 2]>>,
}

/// One recipe's mesh, encoded but not yet named, or why there is none.
pub struct PreparedEmboss {
    outcome: Result<Prepared, wire::EmbossRefusal>,
}

struct Prepared {
    configuration: Arc<EmbossTextConfiguration>,
    triangles: u64,
    vertices: u64,
    missing: Vec<u64>,
    open_edges: u64,
    coincident_edges: u64,
    preview: AssetPayload,
    digest: Vec<u16>,
}

fn refused(code: wire::EmbossRefusalCode, message: impl AsRef<str>) -> wire::EmbossRefusal {
    wire::EmbossRefusal {
        code,
        message: units(message.as_ref()),
    }
}

/// The recipe as the model records it, optional faces only when given.
fn configuration(wire: &wire::EmbossConfiguration) -> EmbossTextConfiguration {
    let text = |units: &[u16]| Value::String(units.to_vec());
    let key = |name: &str| units(name);
    let font = &wire.font;
    let mut fields: BTreeMap<Vec<u16>, Value> = BTreeMap::new();
    fields.insert(key("text"), text(&wire.text));
    fields.insert(key("styleName"), text(&wire.style_name));
    fields.insert(key("fontDescriptor"), text(&wire.font_descriptor));
    fields.insert(key("fontDescriptorType"), text(&wire.font_descriptor_type));
    let align = |name: &str| Value::String(units(name));
    let font_fields: BTreeMap<Vec<u16>, Value> = [
        ("charGapMm", Value::Number(font.char_gap_mm)),
        ("lineGapMm", Value::Number(font.line_gap_mm)),
        ("lineHeightMm", Value::Number(font.line_height_mm)),
        ("boldnessMm", Value::Number(font.boldness_mm)),
        ("skew", Value::Number(font.skew)),
        ("perGlyph", Value::Bool(font.per_glyph)),
        (
            "horizontal",
            align(match font.horizontal {
                wire::EmbossHorizontalAlign::Left => "left",
                wire::EmbossHorizontalAlign::Center => "center",
                wire::EmbossHorizontalAlign::Right => "right",
            }),
        ),
        (
            "vertical",
            align(match font.vertical {
                wire::EmbossVerticalAlign::Top => "top",
                wire::EmbossVerticalAlign::Center => "center",
                wire::EmbossVerticalAlign::Bottom => "bottom",
            }),
        ),
        ("collection", Value::Number(font.collection)),
    ]
    .into_iter()
    .map(|(k, v)| (key(k), v))
    .collect();
    fields.insert(key("font"), Value::Object(font_fields));
    fields.insert(
        key("projection"),
        Value::Object(
            [
                ("depthMm", Value::Number(wire.projection.depth_mm)),
                ("useSurface", Value::Bool(wire.projection.use_surface)),
            ]
            .into_iter()
            .map(|(k, v)| (key(k), v))
            .collect(),
        ),
    );
    for (name, value) in [
        ("family", &wire.family),
        ("faceName", &wire.face_name),
        ("style", &wire.style),
        ("weight", &wire.weight),
    ] {
        if let wire::OptionalText::Value(units) = value {
            fields.insert(key(name), text(units));
        }
    }
    EmbossTextConfiguration::from_value(Value::Object(fields))
        .expect("a wire recipe has the model's shape")
}

/// `assertEmbossConfiguration`.
fn check(configuration: &EmbossTextConfiguration) -> Result<(), wire::EmbossRefusal> {
    use wire::EmbossRefusalCode as Code;
    if configuration.text.units().is_empty() {
        return Err(refused(
            Code::InvalidConfiguration,
            "Embossed text cannot be empty",
        ));
    }
    let font = &configuration.font;
    for (field, value) in [
        ("lineHeightMm", font.line_height_mm),
        ("charGapMm", font.char_gap_mm),
        ("lineGapMm", font.line_gap_mm),
        ("boldnessMm", font.boldness_mm),
        ("skew", font.skew),
    ] {
        if !value.get().is_finite() {
            return Err(refused(
                Code::InvalidConfiguration,
                format!("{field} must be finite"),
            ));
        }
    }
    if font.line_height_mm.get() <= 0.0 {
        return Err(refused(
            Code::InvalidConfiguration,
            "Line height must be greater than zero",
        ));
    }
    if font.boldness_mm.get() < -2.0 || font.boldness_mm.get() > 2.0 {
        return Err(refused(
            Code::InvalidConfiguration,
            "Emboss boldness must be between -2 and 2 mm",
        ));
    }
    if !convert::is_safe_integer(font.collection.get()) || font.collection.get() < 0.0 {
        return Err(refused(
            Code::InvalidConfiguration,
            "Font collection index must be a non-negative integer",
        ));
    }
    let depth = configuration.projection.depth_mm.get();
    if !depth.is_finite() || depth <= 0.0 {
        return Err(refused(
            Code::InvalidConfiguration,
            "Emboss depth must be greater than zero",
        ));
    }
    Ok(())
}

/// The UTF-16 code points of `text`, a lone surrogate standing for itself.
fn code_points(text: &[u16]) -> Vec<u64> {
    char::decode_utf16(text.iter().copied())
        .map(|unit| match unit {
            Ok(c) => u64::from(u32::from(c)),
            Err(error) => u64::from(error.unpaired_surrogate()),
        })
        .collect()
}

/// `buildEmbossedMesh`: lines laid out downward, aligned, then extruded.
fn build(
    configuration: &EmbossTextConfiguration,
    units_per_em: f64,
    glyphs: &HashMap<u64, Glyph>,
    surface_triangles: Option<&[[[f64; 3]; 3]]>,
) -> Result<(Extruded, Vec<u64>), wire::EmbossRefusal> {
    use wire::EmbossRefusalCode as Code;
    check(configuration)?;
    if !units_per_em.is_finite() || units_per_em <= 0.0 {
        return Err(refused(
            Code::UnsupportedFont,
            "The font declares no usable units per em",
        ));
    }
    let font = &configuration.font;
    if (configuration.projection.use_surface || font.per_glyph)
        && surface_triangles.is_none_or(|tris| tris.is_empty())
    {
        return Err(refused(
            Code::InvalidConfiguration,
            "Surface emboss requires a target model mesh",
        ));
    }
    let (line_height, char_gap, line_gap, skew) = (
        font.line_height_mm.get(),
        font.char_gap_mm.get(),
        font.line_gap_mm.get(),
        font.skew.get(),
    );
    let scale = line_height / units_per_em;
    let mut missing = Vec::new();
    let mut seen_missing = HashSet::new();
    let lines: Vec<&[u16]> = configuration.text.units().split(|&u| u == 0x0a).collect();
    type GlyphContours = Vec<Vec<[f64; 2]>>;
    let mut placed: Vec<(Vec<GlyphContours>, f64)> = Vec::new();
    for line in &lines {
        let mut line_glyphs = Vec::new();
        let mut pen = 0.0f64;
        for code_point in code_points(line) {
            let Some(glyph) = glyphs.get(&code_point) else {
                if seen_missing.insert(code_point) {
                    missing.push(code_point);
                }
                continue;
            };
            let mut glyph_contours = Vec::new();
            for contour in &glyph.contours {
                let points: Vec<[f64; 2]> = contour
                    .iter()
                    .map(|&[x, y]| {
                        let scaled_y = y * scale;
                        // Upstream stores skew as a ratio along X by height.
                        [pen + x * scale + scaled_y * skew, scaled_y]
                    })
                    .collect();
                if points.len() >= 3 {
                    glyph_contours.push(points);
                }
            }
            if !glyph_contours.is_empty() {
                line_glyphs.push(glyph_contours);
            }
            pen += glyph.advance * scale + char_gap;
        }
        placed.push((line_glyphs, js_math::max(0.0, pen - char_gap)));
    }
    let line_step = line_height + line_gap;
    let count = lines.len() as f64;
    let total_height = count * line_height + js_math::max(0.0, count - 1.0) * line_gap;
    let widest = placed
        .iter()
        .fold(0.0, |widest, (_, width)| js_math::max(widest, *width));
    let mut all = Vec::new();
    let mut glyph_groups = Vec::new();
    for (line_index, (line_glyphs, width)) in placed.iter().enumerate() {
        use crate::model::{EmbossHorizontalAlign as H, EmbossVerticalAlign as Vt};
        let dx = match font.horizontal {
            H::Left => 0.0,
            H::Right => widest - width,
            H::Center => (widest - width) / 2.0,
        };
        let origin_x = if font.horizontal == H::Left {
            0.0
        } else {
            -widest / 2.0 + dx
        };
        let top = match font.vertical {
            Vt::Top => 0.0,
            Vt::Bottom => total_height,
            Vt::Center => total_height / 2.0,
        };
        let baseline = top - line_index as f64 * line_step - line_height;
        for glyph_contours in line_glyphs {
            let mut moved_glyph = Vec::with_capacity(glyph_contours.len());
            for contour in glyph_contours {
                let moved: Vec<[f64; 2]> = contour
                    .iter()
                    .map(|&[x, y]| [x + origin_x, y + baseline])
                    .collect();
                all.push(moved.clone());
                moved_glyph.push(moved);
            }
            glyph_groups.push(moved_glyph);
        }
    }
    let depth = configuration.projection.depth_mm.get();
    let mesh = if font.boldness_mm.get() == 0.0
        && !font.per_glyph
        && !configuration.projection.use_surface
    {
        extrude(&all, depth)
    } else {
        extrude_grouped(
            &glyph_groups,
            &ExtrudeOptions {
                depth_mm: depth,
                boldness_mm: font.boldness_mm.get(),
                per_glyph: font.per_glyph,
                use_surface: configuration.projection.use_surface,
                surface_triangles,
            },
        )
        .map_err(|err| match err {
            ExtrudeRefusal::NoSurfaceHit => refused(
                Code::InvalidConfiguration,
                "Embossed text does not intersect the target surface",
            ),
        })?
    };
    if mesh.indices.is_empty() {
        return Err(refused(
            Code::NoGlyphs,
            if missing.is_empty() {
                "This text produced no outline to emboss"
            } else {
                "The chosen font has no glyph for any character in this text"
            },
        ));
    }
    Ok((mesh, missing))
}

/// `prepareEmbossWire`.
pub fn prepare(request: &wire::EmbossRequest) -> PreparedEmboss {
    PreparedEmboss {
        outcome: prepared(request),
    }
}

fn prepared(request: &wire::EmbossRequest) -> Result<Prepared, wire::EmbossRefusal> {
    let configuration = configuration(&request.configuration);
    // A later outline for a code point wins, as the browser's map keeps it.
    let mut glyphs = HashMap::new();
    for glyph in &request.font.glyphs {
        glyphs.insert(
            glyph.code_point,
            Glyph {
                advance: glyph.advance,
                contours: glyph
                    .contours
                    .iter()
                    .map(|contour| contour.iter().map(|p| [p[0], p[1]]).collect())
                    .collect(),
            },
        );
    }
    cut(configuration, request.font.units_per_em, &glyphs, None)
}

/// `prepareEmbossTextWire`: a recipe cut with a font the host read. The
/// recipe is checked first; then every character's outline is read in the
/// order the cut looks it up, the first that cannot be read refusing the cut.
pub fn prepare_text(font: &font::Font, request: &wire::EmbossTextRequest) -> PreparedEmboss {
    PreparedEmboss {
        outcome: prepared_text(font, request),
    }
}

/// Cut a recipe against the target object's `VolumeRole::Model` surface mesh
/// in the session when `useSurface` or `perGlyph` is active.
pub fn prepare_session_text(
    state: &ProjectState,
    assets: &AssetRepository,
    font: &font::Font,
    request: &wire::EmbossSessionTextRequest,
) -> PreparedEmboss {
    PreparedEmboss {
        outcome: prepared_session_text(state, assets, font, request),
    }
}

fn prepared_text(
    font: &font::Font,
    request: &wire::EmbossTextRequest,
) -> Result<Prepared, wire::EmbossRefusal> {
    let configuration = configuration(&request.configuration);
    check(&configuration)?;
    let glyphs = read_glyphs(font, &configuration)?;
    cut(configuration, f64::from(font.units_per_em()), &glyphs, None)
}

fn prepared_session_text(
    state: &ProjectState,
    assets: &AssetRepository,
    font: &font::Font,
    request: &wire::EmbossSessionTextRequest,
) -> Result<Prepared, wire::EmbossRefusal> {
    let configuration = configuration(&request.configuration);
    check(&configuration)?;
    let surface_tris = if configuration.projection.use_surface || configuration.font.per_glyph {
        Some(collect_surface_triangles(state, assets, request)?)
    } else {
        None
    };
    let glyphs = read_glyphs(font, &configuration)?;
    cut(
        configuration,
        f64::from(font.units_per_em()),
        &glyphs,
        surface_tris.as_deref(),
    )
}

fn read_glyphs(
    font: &font::Font,
    configuration: &EmbossTextConfiguration,
) -> Result<HashMap<u64, Glyph>, wire::EmbossRefusal> {
    let mut glyphs = HashMap::new();
    for code_point in font::code_points(configuration.text.units()) {
        if let Some(outline) = font
            .outline(code_point)
            .map_err(|unreadable| unreadable.refusal())?
        {
            glyphs.insert(
                u64::from(code_point),
                Glyph {
                    advance: outline.advance,
                    contours: outline.contours,
                },
            );
        }
    }
    Ok(glyphs)
}

fn linear_det(m: &picking::Matrix) -> f64 {
    m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9])
        + m[8] * (m[1] * m[6] - m[2] * m[5])
}

fn collect_surface_triangles(
    state: &ProjectState,
    assets: &AssetRepository,
    request: &wire::EmbossSessionTextRequest,
) -> Result<Vec<[[f64; 3]; 3]>, wire::EmbossRefusal> {
    use wire::EmbossRefusalCode as Code;
    let exclude_id = match &request.exclude_volume_id {
        wire::OptionalId::Value(id) => Some(id.as_slice()),
        wire::OptionalId::Absent(_) => None,
    };
    let object = match &request.object_id {
        wire::OptionalId::Value(obj_id) => state
            .plates
            .iter()
            .flat_map(|plate| plate.objects.iter())
            .find(|obj| obj.id.as_utf16() == obj_id.as_slice()),
        wire::OptionalId::Absent(_) => exclude_id.and_then(|vid| {
            state
                .plates
                .iter()
                .flat_map(|plate| plate.objects.iter())
                .find(|obj| obj.volumes.iter().any(|v| v.id.as_utf16() == vid))
        }),
    }
    .ok_or_else(|| {
        refused(
            Code::InvalidConfiguration,
            "Surface emboss requires a target model mesh",
        )
    })?;

    let t_emboss = match &request.transform {
        wire::OptionalTransform::Value(t) => {
            let tr = drawn::transform(t).map_err(|_| {
                refused(
                    Code::InvalidConfiguration,
                    "Emboss transform must be finite",
                )
            })?;
            picking::compose(&tr)
        }
        wire::OptionalTransform::Absent(_) => {
            if let Some(vid) = exclude_id
                && let Some(vol) = object.volumes.iter().find(|v| v.id.as_utf16() == vid)
            {
                picking::compose(&vol.transform)
            } else {
                [
                    1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
                ]
            }
        }
    };
    let t_inv = picking::invert(&t_emboss);
    if t_inv == [0.0; 16] {
        return Err(refused(
            Code::InvalidConfiguration,
            "Emboss transform is singular",
        ));
    }

    let mut tris = Vec::new();
    for volume in object.volumes.iter() {
        if volume.role != VolumeRole::Model {
            continue;
        }
        if exclude_id == Some(volume.id.as_utf16()) {
            continue;
        }
        let lease = assets.peek(&volume.source.asset_id).ok_or_else(|| {
            refused(
                Code::InvalidConfiguration,
                "Surface emboss target volume has no stored mesh asset",
            )
        })?;
        let mesh = crate::mesh::decode_indexed(&lease)
            .map_err(|message| refused(Code::InvalidMesh, message))?;
        let matrix = picking::multiply(&t_inv, &picking::compose(&volume.transform));
        let flip = linear_det(&matrix) < 0.0;
        let transformed: Vec<[f64; 3]> = mesh
            .positions
            .iter()
            .map(|p| picking::apply(p, &matrix))
            .collect();
        for tri in mesh.indices.chunks_exact(3) {
            let a = transformed[tri[0] as usize];
            let b = transformed[tri[1] as usize];
            let c = transformed[tri[2] as usize];
            tris.push(if flip { [a, c, b] } else { [a, b, c] });
        }
    }
    if tris.is_empty() {
        return Err(refused(
            Code::InvalidConfiguration,
            "Surface emboss requires a target model mesh",
        ));
    }
    Ok(tris)
}

/// The cut of a checked recipe with its glyphs, encoded under the preview ID.
fn cut(
    configuration: EmbossTextConfiguration,
    units_per_em: f64,
    glyphs: &HashMap<u64, Glyph>,
    surface_triangles: Option<&[[[f64; 3]; 3]]>,
) -> Result<Prepared, wire::EmbossRefusal> {
    let (mesh, missing) = build(&configuration, units_per_em, glyphs, surface_triangles)?;
    let first_line = configuration
        .text
        .units()
        .split(|&u| u == 0x0a)
        .next()
        .unwrap_or_default();
    let stem = &first_line[..first_line.len().min(40)];
    let filename: Vec<u16> = if stem.is_empty() {
        units("text")
    } else {
        stem.to_vec()
    }
    .into_iter()
    .chain(units(".emboss"))
    .collect();
    let encoded = drawn::encode_cut(PREVIEW_ASSET_ID, &mesh.positions, &mesh.indices, filename)
        .map_err(|message| refused(wire::EmbossRefusalCode::InvalidMesh, message))?;
    Ok(Prepared {
        configuration: Arc::new(configuration),
        triangles: (mesh.indices.len() / 3) as u64,
        vertices: (mesh.positions.len() / 3) as u64,
        missing,
        open_edges: mesh.open_edges,
        coincident_edges: mesh.coincident_edges,
        preview: encoded.payload,
        digest: encoded.digest,
    })
}

impl PreparedEmboss {
    /// `EmbossReply`: the cut's summary, or the refusal.
    pub fn reply(&self) -> wire::EmbossReply {
        match &self.outcome {
            Err(refusal) => wire::EmbossReply::Refused(refusal.clone()),
            Ok(p) => wire::EmbossReply::Prepared(wire::EmbossPreview {
                triangle_count: p.triangles,
                vertex_count: p.vertices,
                missing_code_points: p.missing.clone(),
                open_edge_count: p.open_edges,
                coincident_edge_count: p.coincident_edges,
                digest: p.digest.clone(),
                byte_length: p.preview.bytes.len() as u64,
            }),
        }
    }

    /// Bytes `start..start + count` of the cut's indexed-mesh payload.
    pub fn mesh(&self, start: u64, count: u64) -> Result<&[u8], Error> {
        let prepared = self.outcome.as_ref().map_err(|_| Error::Invalid)?;
        drawn::page(&prepared.preview.bytes, start, count)
    }

    /// A new text part of an object, or a re-cut of an existing one.
    pub fn work(&self, stage: &wire::EmbossStage, max_units: u64) -> Result<StagedWork, Error> {
        let prepared = self.outcome.as_ref().map_err(|_| Error::Invalid)?;
        let asset_id = match stage {
            wire::EmbossStage::Add(add) => &add.asset_id,
            wire::EmbossStage::Edit(edit) => &edit.asset_id,
        };
        let id: AssetId = stable(asset_id)?;
        let asset =
            StagedAsset::new(drawn::named(&prepared.preview, &id)).map_err(|_| Error::Invalid)?;
        let recipe = Recipe::Text(prepared.configuration.clone());
        let triangles = prepared.triangles as f64;
        let captured = match stage {
            wire::EmbossStage::Add(add) => {
                let placement = PartPlacement {
                    object: stable(&add.object_id)?,
                    volume: stable(&add.volume_id)?,
                    asset: id,
                    transform: drawn::transform(&add.transform)?,
                };
                CapturedCommand::add_drawn_part(
                    placement, asset, triangles, recipe, None, max_units,
                )
            }
            wire::EmbossStage::Edit(edit) => CapturedCommand::recut_part(
                stable(&edit.volume_id)?,
                asset,
                triangles,
                recipe,
                max_units,
            ),
        };
        captured
            .map(StagedWork::single)
            .map_err(|error| match error {
                CaptureError::Limit => Error::Limit,
                _ => Error::Invalid,
            })
    }
}
