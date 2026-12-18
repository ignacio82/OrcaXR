use super::{
    Issue, Severity,
    graph::{Validator, integer, js_number, number_key},
};
use crate::{
    facets::{self, Channel, PaintValue},
    model::{FacetAnnotations, RefinementChannel, Text},
};
use orcaxr_contracts::canonical::Value;
use std::collections::BTreeSet;

/// `facetAnnotationsHaveAssignments`: any channel holds an assignment, or the
/// dense refinement holds a root.
pub(crate) fn has_assignments(a: &FacetAnnotations) -> bool {
    !a.color.is_empty()
        || !a.support.is_empty()
        || !a.seam.is_empty()
        || !a.fuzzy_skin.is_empty()
        || !a.brim.is_empty()
        || a.refinement.as_ref().is_some_and(|r| !r.is_empty())
}

fn validate_channel<T>(
    channel: Channel,
    payload: &crate::model::Assignments<T>,
    count: f64,
    path: &str,
    filament_ids: &BTreeSet<Vec<u16>>,
    v: &mut Validator<'_>,
) {
    let mut seen = BTreeSet::new();
    payload.for_each_triangle_entry(|i, pv, triangles| {
        if channel == Channel::Color {
            let PaintValue::Text(value) = pv else {
                unreachable!("typed color")
            };
            if !filament_ids.contains(value.as_ref()) {
                v.add(
                    "dangling-filament",
                    format!("{path}.annotations.color[{i}].value"),
                    "Unknown paint filament",
                );
            }
        }
        for (j, triangle) in triangles.enumerate() {
            let invalid = !integer(triangle) || triangle < 0.0 || triangle >= count;
            let duplicate = !seen.insert(number_key(triangle));
            // Valid indices require no diagnostic path/string allocation.
            if invalid || duplicate {
                let p = format!("{path}.annotations.{}[{i}].triangles[{j}]", channel.name());
                if invalid {
                    v.add(
                        "facet-index-out-of-range",
                        &p,
                        format!("Triangle must be in [0, {}]", js_number(count - 1.0)),
                    );
                }
                if duplicate {
                    v.add(
                        "duplicate-facet-assignment",
                        &p,
                        format!("Triangle {} is assigned twice", js_number(triangle)),
                    );
                }
            }
        }
    });
}

fn overlap_set<T>(
    payload: &crate::model::Assignments<T>,
    split_keys: &BTreeSet<u64>,
) -> BTreeSet<u64> {
    let mut assigned = BTreeSet::new();
    if split_keys.is_empty() {
        return assigned;
    }
    payload.for_each_triangle_entry(|_, _, triangles| {
        for t in triangles {
            let key = number_key(t);
            if split_keys.contains(&key) {
                assigned.insert(key);
            }
        }
    });
    assigned
}

fn validate_channel_refinement<T>(
    channel: Channel,
    candidate: &RefinementChannel,
    payload: &crate::model::Assignments<T>,
    count: f64,
    channel_path: &str,
    filament_ids: &BTreeSet<Vec<u16>>,
    v: &mut Validator<'_>,
) {
    let mut options = facets::ValidationOptions::new(count, channel_path);
    options.filament_ids = Some(filament_ids);
    let issues = match candidate {
        RefinementChannel::Compact(encoding) => {
            let split_keys: BTreeSet<u64> = encoding
                .splits()
                .iter()
                .map(|s| number_key(s.triangle.number()))
                .collect();
            let assigned = overlap_set(payload, &split_keys);
            facets::validate_refinement_encoding(
                channel,
                encoding,
                |key| assigned.contains(&key),
                &options,
            )
        }
        RefinementChannel::Raw(raw) => {
            let mut split_keys = BTreeSet::new();
            if let Value::Object(fields) = raw.as_ref()
                && let Some(Value::Array(splits)) =
                    fields.get(&"splits".encode_utf16().collect::<Vec<_>>())
            {
                let tri_key: Vec<u16> = "triangle".encode_utf16().collect();
                for split in splits {
                    if let Value::Object(sf) = split
                        && let Some(Value::Number(n)) = sf.get(&tri_key)
                    {
                        split_keys.insert(number_key(*n));
                    }
                }
            }
            let assigned = overlap_set(payload, &split_keys);
            facets::validate_refinement_with_lookup(
                channel,
                raw,
                |key| assigned.contains(&key),
                &options,
            )
        }
    };
    for issue in issues {
        v.add(issue.code, issue.path, issue.message);
    }
}

pub(super) fn validate(
    a: &FacetAnnotations,
    topology: f64,
    count: f64,
    path: &str,
    filament_ids: &BTreeSet<Vec<u16>>,
    v: &mut Validator<'_>,
) {
    if a.topology_revision.get() != topology {
        v.add(
            "stale-annotation-topology",
            format!("{path}.annotations.topologyRevision"),
            "Facet annotations target a different topology revision",
        );
    }
    validate_channel(Channel::Color, &a.color, count, path, filament_ids, v);
    validate_channel(Channel::Support, &a.support, count, path, filament_ids, v);
    validate_channel(Channel::Seam, &a.seam, count, path, filament_ids, v);
    validate_channel(
        Channel::FuzzySkin,
        &a.fuzzy_skin,
        count,
        path,
        filament_ids,
        v,
    );
    validate_channel(Channel::Brim, &a.brim, count, path, filament_ids, v);

    let Some(refinement) = &a.refinement else {
        return;
    };
    let channels = refinement.channels();
    let p = format!("{path}.annotations.refinement");
    if channels.is_empty() {
        v.add(
            "empty-facet-refinements",
            &p,
            "Empty facet refinements must be omitted",
        );
    }
    for name in channels.keys() {
        if !Channel::ALL
            .iter()
            .any(|c| name.iter().copied().eq(c.name().encode_utf16()))
        {
            let mut key_path = format!("{p}.").encode_utf16().collect::<Vec<_>>();
            key_path.extend_from_slice(name);
            let mut message = "Unknown facet refinement channel "
                .encode_utf16()
                .collect::<Vec<_>>();
            message.extend_from_slice(name);
            v.issues.push(Issue {
                code: "unknown-facet-refinement-channel",
                path: Text::new(key_path),
                message: Text::new(message),
                severity: Severity::Error,
            });
        }
    }
    for channel in Channel::ALL {
        let Some(candidate) = refinement.get(channel.name()) else {
            continue;
        };
        let channel_path = format!("{p}.{}", channel.name());
        match channel {
            Channel::Color => {
                validate_channel_refinement(
                    channel,
                    candidate,
                    &a.color,
                    count,
                    &channel_path,
                    filament_ids,
                    v,
                );
            }
            Channel::Support => {
                validate_channel_refinement(
                    channel,
                    candidate,
                    &a.support,
                    count,
                    &channel_path,
                    filament_ids,
                    v,
                );
            }
            Channel::Seam => {
                validate_channel_refinement(
                    channel,
                    candidate,
                    &a.seam,
                    count,
                    &channel_path,
                    filament_ids,
                    v,
                );
            }
            Channel::FuzzySkin => {
                validate_channel_refinement(
                    channel,
                    candidate,
                    &a.fuzzy_skin,
                    count,
                    &channel_path,
                    filament_ids,
                    v,
                );
            }
            Channel::Brim => {
                validate_channel_refinement(
                    channel,
                    candidate,
                    &a.brim,
                    count,
                    &channel_path,
                    filament_ids,
                    v,
                );
            }
        }
    }
}
