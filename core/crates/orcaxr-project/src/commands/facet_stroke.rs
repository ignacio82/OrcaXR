//! Facet paint strokes sent as intents (`FacetStrokeRequestCommand` in
//! `annotations/FacetAnnotationStrokeCommand.ts`): the first apply prepares the
//! before/after annotations against the current state exactly as the browser's
//! `prepareFacetAnnotationStroke`; later applies and reverts swap them, refusing
//! if the volume's topology or annotations moved underneath.
use super::*;
use crate::facets::{
    Channel, FacetChannel, PaintValue, ValidationOptions,
    stroke::{
        StrokeOperation, TriangleRange, apply_stroke, normalize_assignments, normalize_ranges,
    },
};
use std::collections::BTreeSet;

#[derive(Clone)]
struct Guard {
    revision: u64,
    hash: Vec<u16>,
    volume: VolumeId,
    topology: f64,
    triangles: f64,
}
#[derive(Clone)]
pub(super) struct FacetStroke {
    guard: Guard,
    channel: Channel,
    operation: StrokeOperation,
    label: Text,
    prepared: Option<(Arc<FacetAnnotations>, Arc<FacetAnnotations>)>,
    applied_once: bool,
}
enum Prepared {
    Noop,
    Stroke(Arc<FacetAnnotations>, Arc<FacetAnnotations>),
}

fn u(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}
fn stale<E>(reason: &str) -> CommandError<E> {
    CommandError::domain(format!("Facet annotation result is stale ({reason})"))
}
fn invalid<E>(issues: usize) -> CommandError<E> {
    let plural = if issues == 1 { "" } else { "s" };
    CommandError::domain(format!(
        "Invalid facet annotations ({issues} issue{plural})"
    ))
}
fn channel_name(channel: Channel) -> &'static str {
    channel.name()
}
fn number_key(v: f64) -> u64 {
    if v == 0.0 {
        0
    } else if v.is_nan() {
        f64::NAN.to_bits()
    } else {
        v.to_bits()
    }
}
fn set_channel_assignments(
    annotations: &mut FacetAnnotations,
    channel: Channel,
    entries: &[crate::facets::Assignment],
) {
    match channel {
        Channel::Color => annotations.color = Assignments::from_facet_assignments(entries),
        Channel::Support => annotations.support = Assignments::from_facet_assignments(entries),
        Channel::Seam => annotations.seam = Assignments::from_facet_assignments(entries),
        Channel::FuzzySkin => annotations.fuzzy_skin = Assignments::from_facet_assignments(entries),
        Channel::Brim => annotations.brim = Assignments::from_facet_assignments(entries),
    }
}
fn decode_channel_assignments<T>(entries: &Assignments<T>) -> Vec<crate::facets::Assignment> {
    let mut out = Vec::with_capacity(entries.len());
    entries.for_each_triangle_entry(|_, pv, tris| {
        let triangles = tris
            .filter_map(|t| crate::facets::Triangle::new(t).ok())
            .collect();
        out.push(crate::facets::Assignment {
            value: pv.clone(),
            triangles,
        });
    });
    out
}
fn count_channel_issues<T>(
    channel: Channel,
    entries: &Assignments<T>,
    count: f64,
    filaments: &BTreeSet<Vec<u16>>,
) -> (usize, BTreeSet<u64>) {
    let mut issues = 0;
    let mut seen = BTreeSet::new();
    entries.for_each_triangle_entry(|_, pv, tris| {
        if !valid_value(channel, pv, filaments) {
            issues += 1;
        }
        for t in tris {
            if t.fract() != 0.0 || t < 0.0 || t >= count {
                issues += 1;
                continue;
            }
            if !seen.insert(number_key(t)) {
                issues += 1;
            }
        }
    });
    (issues, seen)
}
fn refinement_issues_for(
    channel: Channel,
    candidate: &RefinementChannel,
    seen: &BTreeSet<u64>,
    count: f64,
    filaments: &BTreeSet<Vec<u16>>,
    require_split: bool,
) -> usize {
    let path = format!("refinement.{}", channel.name());
    let options = ValidationOptions {
        triangle_count: count,
        filament_ids: Some(filaments),
        path: &path,
        require_split,
    };
    match candidate {
        RefinementChannel::Compact(enc) => crate::facets::validate_refinement_encoding(
            channel,
            enc,
            |k| seen.contains(&k),
            &options,
        )
        .len(),
        RefinementChannel::Raw(raw) => crate::facets::validate_refinement_with_lookup(
            channel,
            raw,
            |k| seen.contains(&k),
            &options,
        )
        .len(),
    }
}
/// `validChannelValue`.
fn valid_value(channel: Channel, value: &PaintValue, filaments: &BTreeSet<Vec<u16>>) -> bool {
    match (channel, value) {
        (Channel::Color, PaintValue::Text(id)) => filaments.contains(id.as_ref()),
        (Channel::Support, PaintValue::Text(t)) => {
            t.iter().copied().eq("enforce".encode_utf16())
                || t.iter().copied().eq("block".encode_utf16())
        }
        (Channel::Seam, PaintValue::Text(t)) => {
            t.iter().copied().eq("prefer".encode_utf16())
                || t.iter().copied().eq("avoid".encode_utf16())
        }
        (Channel::FuzzySkin, PaintValue::Bool(true)) | (Channel::Brim, PaintValue::Bool(_)) => true,
        _ => false,
    }
}

impl FacetStroke {
    pub(super) fn new(v: wire::FacetStroke) -> Result<Self, PreparationError> {
        let channel = match v.channel {
            wire::FacetChannelName::Color => Channel::Color,
            wire::FacetChannelName::Support => Channel::Support,
            wire::FacetChannelName::Seam => Channel::Seam,
            wire::FacetChannelName::FuzzySkin => Channel::FuzzySkin,
            wire::FacetChannelName::Brim => Channel::Brim,
        };
        let ranges = |ranges: Vec<wire::TriangleRangeInput>| -> Vec<TriangleRange> {
            ranges
                .into_iter()
                .map(|r| TriangleRange {
                    start: r.start as f64,
                    end_exclusive: r.end_exclusive as f64,
                })
                .collect()
        };
        let (operation, mode) = match v.operation {
            wire::FacetStrokeOperationInput::Paint(p) => {
                let value = match p.value {
                    wire::PaintValueInput::Text(t) => PaintValue::text(t),
                    wire::PaintValueInput::Flag(b) => PaintValue::Bool(b),
                };
                (StrokeOperation::Paint(ranges(p.ranges), value), "Paint")
            }
            wire::FacetStrokeOperationInput::Erase(e) => {
                (StrokeOperation::Erase(ranges(e.ranges)), "Erase")
            }
            wire::FacetStrokeOperationInput::Reset(_) => (StrokeOperation::Reset, "Reset"),
        };
        let label = match v.label {
            wire::OptionalText::Value(label) => Text::new(label),
            wire::OptionalText::Absent(_) => {
                Text::from_utf8(&format!("{mode} {} facets", channel_name(channel)))
            }
        };
        Ok(Self {
            guard: Guard {
                revision: v.guard.revision,
                hash: v.guard.hash,
                volume: id(v.guard.volume_id)?,
                topology: v.guard.topology_revision as f64,
                triangles: v.guard.triangle_count as f64,
            },
            channel,
            operation,
            label,
            prepared: None,
            applied_once: false,
        })
    }
    pub(super) fn label(&self) -> Text {
        self.label.clone()
    }
    fn current(&self, snapshot: &crate::store::ProjectSnapshot) -> bool {
        snapshot.revision() == self.guard.revision
            && self
                .guard
                .hash
                .iter()
                .copied()
                .eq(snapshot.hash().encode_utf16())
    }
    fn find<'a>(
        &self,
        state: &'a ProjectState,
    ) -> Option<(usize, usize, usize, &'a ProjectVolume)> {
        state.plates.iter().enumerate().find_map(|(p, plate)| {
            plate.objects.iter().enumerate().find_map(|(o, object)| {
                object
                    .volumes
                    .iter()
                    .position(|v| v.id == self.guard.volume)
                    .map(|v| (p, o, v, object.volumes[v].as_ref()))
            })
        })
    }
    fn topology_moved(&self, volume: &ProjectVolume) -> bool {
        volume.source.topology_revision.get() != self.guard.topology
            || volume.source.triangle_count.get() != self.guard.triangles
            || volume.annotations.topology_revision.get() != self.guard.topology
    }
    /// `validateFacetAnnotations`: the number of issues the browser reports.
    fn issues(&self, annotations: &FacetAnnotations, filaments: &BTreeSet<Vec<u16>>) -> usize {
        let count = self.guard.triangles;
        let mut issues = 0;
        if annotations.topology_revision.get() != self.guard.topology {
            issues += 1;
        }
        let (c_i, c_seen) =
            count_channel_issues(Channel::Color, &annotations.color, count, filaments);
        let (s_i, s_seen) =
            count_channel_issues(Channel::Support, &annotations.support, count, filaments);
        let (se_i, se_seen) =
            count_channel_issues(Channel::Seam, &annotations.seam, count, filaments);
        let (f_i, f_seen) = count_channel_issues(
            Channel::FuzzySkin,
            &annotations.fuzzy_skin,
            count,
            filaments,
        );
        let (b_i, b_seen) =
            count_channel_issues(Channel::Brim, &annotations.brim, count, filaments);
        issues += c_i + s_i + se_i + f_i + b_i;
        if let Some(refinement) = &annotations.refinement {
            let channels = refinement.channels();
            if channels.is_empty() {
                issues += 1;
            }
            issues += channels
                .keys()
                .filter(|k| {
                    !Channel::ALL
                        .iter()
                        .any(|c| k.iter().copied().eq(c.name().encode_utf16()))
                })
                .count();
            for (channel, seen) in [
                (Channel::Color, &c_seen),
                (Channel::Support, &s_seen),
                (Channel::Seam, &se_seen),
                (Channel::FuzzySkin, &f_seen),
                (Channel::Brim, &b_seen),
            ] {
                if let Some(candidate) = refinement.get(channel.name()) {
                    issues +=
                        refinement_issues_for(channel, candidate, seen, count, filaments, true);
                }
            }
        }
        issues
    }
    /// `prepareFacetAnnotationStroke`.
    fn prepare<E>(&self, state: &ProjectState, current: bool) -> Result<Prepared, CommandError<E>> {
        if !current {
            return Err(stale("project"));
        }
        let (_, _, _, volume) = self.find(state).ok_or_else(|| stale("project"))?;
        if self.topology_moved(volume) {
            return Err(stale("topology"));
        }
        if volume.role != VolumeRole::Model {
            return Err(invalid(1));
        }
        let filaments: BTreeSet<Vec<u16>> = state
            .filaments
            .physical
            .iter()
            .map(|f| f.id.as_utf16().to_vec())
            .chain(
                state
                    .filaments
                    .mixed
                    .iter()
                    .map(|f| f.id.as_utf16().to_vec()),
            )
            .collect();
        let before = volume.annotations.clone();
        let issues = self.issues(&before, &filaments);
        if issues > 0 {
            return Err(invalid(issues));
        }
        let count = self.guard.triangles;
        let current_assignments = match self.channel {
            Channel::Color => decode_channel_assignments(&before.color),
            Channel::Support => decode_channel_assignments(&before.support),
            Channel::Seam => decode_channel_assignments(&before.seam),
            Channel::FuzzySkin => decode_channel_assignments(&before.fuzzy_skin),
            Channel::Brim => decode_channel_assignments(&before.brim),
        };
        let normalized = normalize_assignments(&current_assignments).map_err(|_| invalid(1))?;
        let stored_ref = before
            .refinement
            .as_ref()
            .and_then(|r| r.get(self.channel.name()));
        let encoding_opt: Option<std::borrow::Cow<'_, crate::facets::Encoding>> = match stored_ref {
            None => None,
            Some(RefinementChannel::Compact(enc)) => Some(std::borrow::Cow::Borrowed(enc.as_ref())),
            Some(RefinementChannel::Raw(raw)) => {
                let raw_assign = match self.channel {
                    Channel::Color => before.color.to_value(),
                    Channel::Support => before.support.to_value(),
                    Channel::Seam => before.seam.to_value(),
                    Channel::FuzzySkin => before.fuzzy_skin.to_value(),
                    Channel::Brim => before.brim.to_value(),
                }
                .map_err(|_| CommandError::Encoding)?;
                let decoded = FacetChannel::decode(
                    self.channel,
                    &raw_assign,
                    Some(raw.as_ref()),
                    &ValidationOptions::new(count, ""),
                )
                .map_err(|issues| invalid(issues.len()))?;
                decoded.encoding().cloned().map(std::borrow::Cow::Owned)
            }
        };
        let mut after = (*before).clone();
        let ranges = |ranges: &[TriangleRange]| normalize_ranges(ranges, count).map_err(invalid);
        let stroked = |normalized: &[crate::facets::Assignment]| -> Result<Vec<crate::facets::Assignment>, CommandError<E>> {
            match &self.operation {
                StrokeOperation::Reset => Ok(Vec::new()),
                StrokeOperation::Erase(r) => apply_stroke(normalized, &ranges(r)?, None).map_err(|_| invalid(1)),
                StrokeOperation::Paint(r, value) => {
                    apply_stroke(normalized, &ranges(r)?, Some(value)).map_err(|_| invalid(1))
                }
            }
        };
        match (encoding_opt.as_deref(), &self.operation) {
            (Some(_), StrokeOperation::Reset) => {
                set_channel_assignments(&mut after, self.channel, &[]);
                set_refinement(&mut after, self.channel, None);
            }
            (Some(encoding), StrokeOperation::Erase(r) | StrokeOperation::Paint(r, _)) => {
                let covered = ranges(r)?;
                let next = encoding.without_roots(|t| {
                    covered
                        .iter()
                        .any(|c| t.number() >= c.start && t.number() < c.end_exclusive)
                });
                set_channel_assignments(&mut after, self.channel, &stroked(&normalized)?);
                let next =
                    (!next.splits().is_empty()).then(|| RefinementChannel::Compact(Arc::new(next)));
                set_refinement(&mut after, self.channel, next);
            }
            (None, _) => {
                let next = stroked(&normalized)?;
                if next == normalized {
                    return Ok(Prepared::Noop);
                }
                set_channel_assignments(&mut after, self.channel, &next);
            }
        }
        if *before == after {
            return Ok(Prepared::Noop);
        }
        let issues = self.issues(&after, &filaments);
        if issues > 0 {
            return Err(invalid(issues));
        }
        Ok(Prepared::Stroke(before, Arc::new(after)))
    }
    pub(super) fn is_noop<P: TimestampPolicy>(
        &self,
        context: &CommandContext<'_, P>,
    ) -> Result<bool, CommandError<P::Error>> {
        if self.prepared.is_some() {
            return Ok(false);
        }
        let snapshot = context.snapshot();
        Ok(matches!(
            self.prepare(snapshot.state(), self.current(&snapshot))?,
            Prepared::Noop
        ))
    }
    /// `FacetAnnotationStrokeCommand.replace`.
    fn replace<P: TimestampPolicy>(
        &self,
        context: &mut CommandContext<'_, P>,
        expected: &FacetAnnotations,
        replacement: &Arc<FacetAnnotations>,
        mismatch: &str,
        reason: Text,
    ) -> Result<(), CommandError<P::Error>> {
        let mut state = context.snapshot().state().clone();
        let (p, o, v, volume) = self.find(&state).ok_or_else(|| stale("topology"))?;
        if self.topology_moved(volume) {
            return Err(stale("topology"));
        }
        if volume.annotations.as_ref() != expected {
            return Err(stale(mismatch));
        }
        let replacement = replacement.clone();
        update_object(&mut state, (p, o), |object| {
            let mut volumes = object.volumes.to_vec();
            Arc::make_mut(&mut volumes[v]).annotations = replacement;
            object.volumes = volumes.into();
        });
        context.replace(state, reason, PROJECT)
    }
    pub(super) fn apply<P: TimestampPolicy>(
        &mut self,
        context: &mut CommandContext<'_, P>,
        reason: Text,
    ) -> Result<(), CommandError<P::Error>> {
        if self.prepared.is_none() {
            let snapshot = context.snapshot();
            match self.prepare(snapshot.state(), self.current(&snapshot))? {
                Prepared::Stroke(before, after) => self.prepared = Some((before, after)),
                Prepared::Noop => return Err(stale("annotations")),
            }
        }
        let (before, after) = self.prepared.clone().expect("prepared");
        if !self.applied_once && !self.current(&context.snapshot()) {
            return Err(stale("project"));
        }
        let mismatch = if self.applied_once {
            "annotations"
        } else {
            "project"
        };
        self.replace(context, &before, &after, mismatch, reason)?;
        self.applied_once = true;
        Ok(())
    }
    pub(super) fn revert<P: TimestampPolicy>(
        &self,
        context: &mut CommandContext<'_, P>,
        reason: Text,
    ) -> Result<(), CommandError<P::Error>> {
        let (before, after) = self.prepared.clone().ok_or_else(|| {
            CommandError::domain("FacetStrokeRequestCommand has not been applied")
        })?;
        // The browser's `replace` publishes undo under the command type too.
        let _ = reason;
        self.replace(
            context,
            &after,
            &before,
            "annotations",
            Text::from_utf8("facet-annotation-stroke"),
        )
    }
    pub(super) fn estimate(&self) -> std::io::Result<u64> {
        match &self.prepared {
            Some((before, after)) => Ok(duplicate::canonical_length(before.as_ref())?
                + duplicate::canonical_length(after.as_ref())?),
            None => Ok(1),
        }
    }
}

/// `commitFacetRefinement`'s request: dense per-facet roots for one channel of
/// one volume, as a selector produced them against a known project revision.
#[derive(Clone)]
pub struct FacetRefinement {
    pub revision: u64,
    pub hash: Vec<u16>,
    pub volume: VolumeId,
    pub topology_revision: f64,
    pub triangle_count: f64,
    pub channel: Channel,
    pub roots: Vec<crate::facets::Node>,
    pub label: Option<Text>,
}
impl FacetRefinement {
    /// The browser's checks against `snapshot`, refusing without publishing;
    /// `None` when the result changes nothing. Otherwise a stroke command that
    /// applies exactly the prepared annotations (`FacetAnnotationStrokeCommand`).
    pub(super) fn prepare(
        self,
        snapshot: &crate::store::ProjectSnapshot,
    ) -> Result<Option<(FacetStroke, Text)>, PreparationError> {
        let label = self.label.unwrap_or_else(|| {
            Text::from_utf8(&format!(
                "Paint refined {} facets",
                channel_name(self.channel)
            ))
        });
        let mut stroke = FacetStroke {
            guard: Guard {
                revision: self.revision,
                hash: self.hash,
                volume: self.volume,
                topology: self.topology_revision,
                triangles: self.triangle_count,
            },
            channel: self.channel,
            operation: StrokeOperation::Reset,
            label: label.clone(),
            prepared: None,
            applied_once: false,
        };
        let refuse = |error: CommandError<()>| match error {
            CommandError::Domain(text) => PreparationError::Domain(text),
            _ => PreparationError::InvalidIntent,
        };
        if !stroke.current(snapshot) {
            return Err(refuse(stale("project")));
        }
        let state = snapshot.state();
        let (_, _, _, volume) = stroke.find(state).ok_or_else(|| refuse(stale("project")))?;
        if stroke.topology_moved(volume) {
            return Err(refuse(stale("topology")));
        }
        if volume.role != VolumeRole::Model {
            return Err(refuse(invalid(1)));
        }
        let filaments: BTreeSet<Vec<u16>> = state
            .filaments
            .physical
            .iter()
            .map(|f| f.id.as_utf16().to_vec())
            .chain(
                state
                    .filaments
                    .mixed
                    .iter()
                    .map(|f| f.id.as_utf16().to_vec()),
            )
            .collect();
        let before = volume.annotations.clone();
        let issues = stroke.issues(&before, &filaments);
        if issues > 0 {
            return Err(refuse(invalid(issues)));
        }
        if self.roots.len() as f64 != stroke.guard.triangles {
            return Err(refuse(invalid(1)));
        }
        let (assignments, encoding) = crate::facets::collapse_roots(self.roots);
        if let Some(encoding) = &encoding {
            let assigned_keys: BTreeSet<u64> = assignments
                .iter()
                .flat_map(|a| a.triangles.iter().map(|t| number_key(t.number())))
                .collect();
            let path = format!("refinement.{}", channel_name(self.channel));
            let issues = crate::facets::validate_refinement_encoding(
                self.channel,
                encoding,
                |k| assigned_keys.contains(&k),
                &ValidationOptions {
                    triangle_count: stroke.guard.triangles,
                    filament_ids: Some(&filaments),
                    path: &path,
                    require_split: false,
                },
            );
            if !issues.is_empty() {
                return Err(refuse(invalid(issues.len())));
            }
        }
        let mut after = (*before).clone();
        set_channel_assignments(&mut after, self.channel, &assignments);
        set_refinement(
            &mut after,
            self.channel,
            encoding
                .filter(|e| !e.splits().is_empty())
                .map(|e| RefinementChannel::Compact(Arc::new(e))),
        );
        let issues = stroke.issues(&after, &filaments);
        if issues > 0 {
            return Err(refuse(invalid(issues)));
        }
        if *before == after {
            return Ok(None);
        }
        stroke.prepared = Some((before, Arc::new(after)));
        Ok(Some((stroke, label)))
    }
}

/// `setRefinementChannel`: an emptied refinement map is removed.
fn set_refinement(
    annotations: &mut FacetAnnotations,
    channel: Channel,
    encoding: Option<RefinementChannel>,
) {
    let mut refinement = annotations
        .refinement
        .as_ref()
        .map(|r| r.channels().clone())
        .unwrap_or_default();
    match encoding {
        Some(encoding) => {
            refinement.insert(u(channel.name()), encoding);
        }
        None => {
            refinement.remove(&u(channel.name()));
        }
    }
    annotations.refinement = if refinement.is_empty() {
        None
    } else {
        Some(RefinementMap::from_channels(refinement))
    };
}
