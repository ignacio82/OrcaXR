use super::*;
use orcaxr_project::facets::PaintValue;
use orcaxr_project::model::{Assignments, RefinementChannel};

#[derive(Clone, Copy)]
pub(super) enum Root<'a> {
    Leaf(u8),
    Node(&'a orcaxr_project::facets::Node),
    Tree(&'a Value),
}
#[derive(Clone, Copy)]
pub(super) struct Entry<'a> {
    pub triangle: u64,
    pub channel: usize,
    pub root: Root<'a>,
}
pub(super) struct Paint<'a> {
    pub entries: Vec<Entry<'a>>,
}
pub(super) const NAMES: [&[u16]; 4] = [
    &[112, 97, 105, 110, 116, 95, 99, 111, 108, 111, 114],
    &[
        112, 97, 105, 110, 116, 95, 102, 117, 122, 122, 121, 95, 115, 107, 105, 110,
    ],
    &[112, 97, 105, 110, 116, 95, 115, 101, 97, 109],
    &[
        112, 97, 105, 110, 116, 95, 115, 117, 112, 112, 111, 114, 116, 115,
    ],
];
pub(super) fn state(
    channel: usize,
    value: facets::Paint<'_>,
    slots: &BTreeMap<&[u16], usize>,
) -> Option<u8> {
    match (channel, value) {
        (0, facets::Paint::Text(v)) => slots.get(v).copied().filter(|n| *n <= 64).map(|n| n as u8),
        (1, facets::Paint::Bool(true)) => Some(1),
        (2, facets::Paint::Text(v)) if eq(v, "prefer") => Some(1),
        (2, facets::Paint::Text(v)) if eq(v, "avoid") => Some(2),
        (3, facets::Paint::Text(v)) if eq(v, "enforce") => Some(1),
        (3, facets::Paint::Text(v)) if eq(v, "block") => Some(2),
        _ => None,
    }
}
fn paint_of(pv: &PaintValue) -> facets::Paint<'_> {
    match pv {
        PaintValue::Text(v) => facets::Paint::Text(v.as_ref()),
        PaintValue::Bool(v) => facets::Paint::Bool(*v),
    }
}

#[allow(clippy::too_many_arguments)]
fn collect_channel<'a, T>(
    channel: usize,
    name: &str,
    assignments: &'a Assignments<T>,
    refinement: Option<&'a orcaxr_project::model::RefinementMap>,
    slots: &BTreeMap<&[u16], usize>,
    object: usize,
    volume: usize,
    flags: &mut [bool; 3],
    warnings: &mut Vec<Warning>,
    entries: &mut Vec<Entry<'a>>,
    unavailable: &mut bool,
    budget: &mut Budget,
    cancelled: &mut impl FnMut() -> bool,
) -> Result<(), Error> {
    let encoding = refinement.and_then(|r| r.get(name));
    if let Some(flag) = match channel {
        0 => Some(2),
        2 => Some(1),
        3 => Some(0),
        _ => None,
    } {
        flags[flag] |= !assignments.is_empty() || encoding.is_some();
    }
    let mut assign_err: Option<Error> = None;
    assignments.for_each_triangle_entry(|_, pv, triangles| {
        if assign_err.is_some() {
            return;
        }
        if let Err(e) = check(cancelled).and_then(|_| budget.record()) {
            assign_err = Some(e);
            return;
        }
        let assigned = paint_of(pv);
        if let facets::Paint::Text(v) = assigned
            && let Err(e) = budget.text(v)
        {
            assign_err = Some(e);
            return;
        }
        let mapped = state(channel, assigned, slots);
        if channel == 0 && mapped.is_none() {
            *unavailable = true;
        }
        for triangle in triangles {
            if let Err(e) = check(cancelled).and_then(|_| budget.entry()) {
                assign_err = Some(e);
                return;
            }
            if let Some(mapped) = mapped {
                entries.push(Entry {
                    triangle: triangle as u64,
                    channel,
                    root: Root::Leaf(mapped),
                });
            }
        }
    });
    if let Some(e) = assign_err {
        return Err(e);
    }

    match encoding {
        None => {}
        Some(RefinementChannel::Compact(enc)) => {
            for split in enc.splits() {
                check(cancelled)?;
                budget.entry()?;
                let triangle = split.triangle.number() as u64;
                let mut supported = true;
                let mut text_error = None;
                let nodes = facets::visit_assigned(
                    facets::Tree::Computed(&split.node),
                    budget.remaining.paint_nodes,
                    |v| {
                        if text_error.is_some() {
                            return;
                        }
                        if let facets::Paint::Text(units) = v
                            && let Err(e) = budget.text(units)
                        {
                            text_error = Some(e);
                            return;
                        }
                        supported &= state(channel, v, slots).is_some();
                    },
                    &mut *cancelled,
                )?;
                if let Some(e) = text_error {
                    return Err(e);
                }
                Budget::charge(&mut budget.remaining.paint_nodes, nodes)?;
                if supported {
                    entries.push(Entry {
                        triangle,
                        channel,
                        root: Root::Node(&split.node),
                    });
                } else if channel == 0 {
                    warnings.push(Warning::RefinedColor {
                        object,
                        volume,
                        triangle,
                    });
                }
            }
        }
        Some(RefinementChannel::Raw(raw)) => {
            for split in array(field(raw.as_ref(), "splits"))? {
                check(cancelled)?;
                budget.entry()?;
                let Some(Value::Number(triangle)) = field(split, "triangle") else {
                    return Err(Error::Attribute);
                };
                let root = field(split, "node").ok_or(Error::Attribute)?;
                let mut supported = true;
                let mut text_error = None;
                let nodes = facets::visit_assigned(
                    facets::Tree::Persisted(root),
                    budget.remaining.paint_nodes,
                    |v| {
                        if text_error.is_some() {
                            return;
                        }
                        if let facets::Paint::Text(units) = v
                            && let Err(e) = budget.text(units)
                        {
                            text_error = Some(e);
                            return;
                        }
                        supported &= state(channel, v, slots).is_some();
                    },
                    &mut *cancelled,
                )?;
                if let Some(e) = text_error {
                    return Err(e);
                }
                Budget::charge(&mut budget.remaining.paint_nodes, nodes)?;
                if supported {
                    entries.push(Entry {
                        triangle: *triangle as u64,
                        channel,
                        root: Root::Tree(root),
                    });
                } else if channel == 0 {
                    warnings.push(Warning::RefinedColor {
                        object,
                        volume,
                        triangle: *triangle as u64,
                    });
                }
            }
        }
    }
    Ok(())
}

impl<'a> Paint<'a> {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        annotations: &'a FacetAnnotations,
        slots: &BTreeMap<&[u16], usize>,
        object: usize,
        volume: usize,
        flags: &mut [bool; 3],
        warnings: &mut Vec<Warning>,
        budget: &mut Budget,
        cancelled: &mut impl FnMut() -> bool,
    ) -> Result<Self, Error> {
        let refinement = annotations.refinement.as_ref();
        let mut entries = Vec::new();
        let mut unavailable = false;
        collect_channel(
            0,
            "color",
            &annotations.color,
            refinement,
            slots,
            object,
            volume,
            flags,
            warnings,
            &mut entries,
            &mut unavailable,
            budget,
            cancelled,
        )?;
        collect_channel(
            1,
            "fuzzySkin",
            &annotations.fuzzy_skin,
            refinement,
            slots,
            object,
            volume,
            flags,
            warnings,
            &mut entries,
            &mut unavailable,
            budget,
            cancelled,
        )?;
        collect_channel(
            2,
            "seam",
            &annotations.seam,
            refinement,
            slots,
            object,
            volume,
            flags,
            warnings,
            &mut entries,
            &mut unavailable,
            budget,
            cancelled,
        )?;
        collect_channel(
            3,
            "support",
            &annotations.support,
            refinement,
            slots,
            object,
            volume,
            flags,
            warnings,
            &mut entries,
            &mut unavailable,
            budget,
            cancelled,
        )?;
        if unavailable {
            warnings.push(Warning::UnavailableColor { object, volume });
        }
        if !annotations.brim.is_empty() || refinement.and_then(|r| r.get("brim")).is_some() {
            warnings.push(Warning::Brim { object, volume });
        }
        entries.sort_unstable_by_key(|e| (e.triangle, e.channel));
        Ok(Self { entries })
    }
}
