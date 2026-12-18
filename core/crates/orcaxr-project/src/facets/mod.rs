//! Sparse facet paint and bounded subdivision trees. Canonical storage keeps
//! only subdivided source facets; dense roots are an explicitly budgeted,
//! temporary editing representation. This is computation, not a project codec.
pub mod overlay;
pub mod paint_facets;
pub mod paint_stroke;
pub mod paint_tool;
pub mod palette;
pub mod region;
pub mod region_exchange;
pub mod stroke;
mod validation;
pub use validation::{
    Issue, ValidationOptions, validate_refinement, validate_refinement_encoding,
    validate_refinement_with_lookup,
};

use orcaxr_contracts::canonical::{Value, write_string};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{self, Write};
use std::sync::Arc;

pub const ENCODING_VERSION: u32 = 2;
pub const MAX_DEPTH: usize = 64;
pub const MIN_NODE_BUDGET: f64 = 1_000_000.0;
pub const NODES_PER_TRIANGLE: f64 = 32.0;

/// The reference's per-channel expansion budget. Import owners apply separate
/// package-wide encoded-byte, refinement-node and annotation budgets.
pub fn node_budget(triangle_count: f64) -> f64 {
    if triangle_count.is_nan() {
        return f64::NAN;
    }
    MIN_NODE_BUDGET.max(triangle_count.trunc().max(0.0) * NODES_PER_TRIANGLE)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Channel {
    Color,
    Support,
    Seam,
    FuzzySkin,
    Brim,
}
impl Channel {
    pub const ALL: [Self; 5] = [
        Self::Color,
        Self::Support,
        Self::Seam,
        Self::FuzzySkin,
        Self::Brim,
    ];
    pub fn name(self) -> &'static str {
        match self {
            Self::Color => "color",
            Self::Support => "support",
            Self::Seam => "seam",
            Self::FuzzySkin => "fuzzySkin",
            Self::Brim => "brim",
        }
    }
    fn accepts_raw(self, value: &Value, filaments: Option<&BTreeSet<Vec<u16>>>) -> bool {
        match (self, value) {
            (Self::Color, Value::String(text)) => filaments.is_none_or(|ids| ids.contains(text)),
            (Self::Support, Value::String(text)) => {
                text_eq(text, "enforce") || text_eq(text, "block")
            }
            (Self::Seam, Value::String(text)) => text_eq(text, "prefer") || text_eq(text, "avoid"),
            (Self::FuzzySkin, Value::Bool(true)) | (Self::Brim, Value::Bool(_)) => true,
            _ => false,
        }
    }
    fn accepts(self, value: &PaintValue, filaments: Option<&BTreeSet<Vec<u16>>>) -> bool {
        match (self, value) {
            (Self::Color, PaintValue::Text(text)) => {
                filaments.is_none_or(|ids| ids.contains(text.as_ref()))
            }
            (Self::Support, PaintValue::Text(text)) => {
                text_eq(text, "enforce") || text_eq(text, "block")
            }
            (Self::Seam, PaintValue::Text(text)) => {
                text_eq(text, "prefer") || text_eq(text, "avoid")
            }
            (Self::FuzzySkin, PaintValue::Bool(true)) | (Self::Brim, PaintValue::Bool(_)) => true,
            _ => false,
        }
    }
}

/// All five persisted paint channels use only text or boolean values. Text is
/// immutable UTF-16; cloning an assignment never copies a filament identifier.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub enum PaintValue {
    Text(Arc<[u16]>),
    Bool(bool),
}
impl PaintValue {
    pub fn text(value: impl Into<Arc<[u16]>>) -> Self {
        Self::Text(value.into())
    }
    pub fn to_value(&self) -> Value {
        match self {
            Self::Text(v) => Value::String(v.to_vec()),
            Self::Bool(v) => Value::Bool(*v),
        }
    }
    pub fn from_value(value: &Value) -> Option<Self> {
        match value {
            Value::String(v) => Some(Self::Text(v.as_slice().into())),
            Value::Bool(v) => Some(Self::Bool(*v)),
            _ => None,
        }
    }
    pub fn write_json(&self, mut out: &mut dyn Write) -> io::Result<()> {
        match self {
            Self::Text(v) => write_string(v, &mut out),
            Self::Bool(true) => out.write_all(b"true"),
            Self::Bool(false) => out.write_all(b"false"),
        }
    }
    pub fn matches_value(&self, value: &Value) -> bool {
        match (self, value) {
            (Self::Text(a), Value::String(b)) => a.as_ref() == b.as_slice(),
            (Self::Bool(a), Value::Bool(b)) => a == b,
            _ => false,
        }
    }
    pub(crate) fn canonical_key(&self) -> Vec<u16> {
        let mut bytes = Vec::new();
        self.to_value()
            .write_canonical(&mut bytes)
            .expect("finite paint scalar");
        String::from_utf8(bytes)
            .expect("canonical UTF-8")
            .encode_utf16()
            .collect()
    }
}

/// Finite nonnegative ECMAScript integer. Keeping binary64 avoids introducing a
/// new safe-integer/32-bit persisted limit. Dense materialization is separately
/// checked against an explicit host budget and addressable allocation length.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Triangle(f64);
impl Triangle {
    pub fn new(value: f64) -> Result<Self, FacetError> {
        if !value.is_finite() || value < 0.0 || value.fract() != 0.0 {
            return Err(FacetError::InvalidTriangle);
        }
        Ok(Self(if value == 0.0 { 0.0 } else { value }))
    }
    pub fn number(self) -> f64 {
        self.0
    }
}
impl Eq for Triangle {}
impl Ord for Triangle {
    fn cmp(&self, rhs: &Self) -> std::cmp::Ordering {
        self.0.total_cmp(&rhs.0)
    }
}
impl PartialOrd for Triangle {
    fn partial_cmp(&self, rhs: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(rhs))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum State {
    Unpainted,
    Assigned(PaintValue),
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NodeKind {
    Leaf(State),
    Split {
        split_sides: u8,
        special_side: u8,
        children: Box<[Node]>,
    },
}
/// Private construction keeps every tree acyclic and at most 64 split levels.
/// Access is read-only; shared mutable/cyclic JavaScript nodes have no analogue.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Node {
    kind: NodeKind,
    depth: u8,
}
impl Node {
    pub fn leaf(state: State) -> Self {
        Self {
            kind: NodeKind::Leaf(state),
            depth: 0,
        }
    }
    pub fn split(
        split_sides: u8,
        special_side: u8,
        children: Vec<Self>,
    ) -> Result<Self, FacetError> {
        if !(1..=3).contains(&split_sides)
            || special_side > 2
            || (split_sides == 3 && special_side != 0)
            || children.len() != usize::from(split_sides) + 1
        {
            return Err(FacetError::InvalidTopology);
        }
        let depth = 1usize
            + children
                .iter()
                .map(|v| usize::from(v.depth))
                .max()
                .unwrap_or(0);
        if depth > MAX_DEPTH {
            return Err(FacetError::DepthLimit);
        }
        Ok(Self {
            kind: NodeKind::Split {
                split_sides,
                special_side,
                children: children.into_boxed_slice(),
            },
            depth: depth as u8,
        })
    }
    pub fn kind(&self) -> &NodeKind {
        &self.kind
    }
    pub fn write_json(&self, out: &mut dyn Write) -> io::Result<()> {
        match &self.kind {
            NodeKind::Leaf(State::Unpainted) => {
                out.write_all(br#"{"kind":"leaf","state":{"kind":"unpainted"}}"#)
            }
            NodeKind::Leaf(State::Assigned(value)) => {
                out.write_all(br#"{"kind":"leaf","state":{"kind":"assigned","value":"#)?;
                value.write_json(out)?;
                out.write_all(b"}}")
            }
            NodeKind::Split {
                split_sides,
                special_side,
                children,
            } => {
                out.write_all(br#"{"children":["#)?;
                for (i, child) in children.iter().enumerate() {
                    if i > 0 {
                        out.write_all(b",")?;
                    }
                    child.write_json(out)?;
                }
                write!(
                    out,
                    r#"],"kind":"split","specialSide":{special_side},"splitSides":{split_sides}}}"#
                )
            }
        }
    }
    pub fn matches_value(&self, value: &Value) -> bool {
        let Value::Object(fields) = value else {
            return false;
        };
        match &self.kind {
            NodeKind::Leaf(state) => {
                if fields.len() != 2 || !is_text(field(value, "kind"), "leaf") {
                    return false;
                }
                let Some(Value::Object(state_fields)) = field(value, "state") else {
                    return false;
                };
                match state {
                    State::Unpainted => {
                        state_fields.len() == 1
                            && is_text(field(field(value, "state").unwrap(), "kind"), "unpainted")
                    }
                    State::Assigned(v) => {
                        state_fields.len() == 2
                            && is_text(field(field(value, "state").unwrap(), "kind"), "assigned")
                            && field(field(value, "state").unwrap(), "value")
                                .is_some_and(|raw| v.matches_value(raw))
                    }
                }
            }
            NodeKind::Split {
                split_sides,
                special_side,
                children,
            } => {
                if fields.len() != 4
                    || !is_text(field(value, "kind"), "split")
                    || number(field(value, "splitSides")) != Some(f64::from(*split_sides))
                    || number(field(value, "specialSide")) != Some(f64::from(*special_side))
                {
                    return false;
                }
                let Some(raw_children) = array(field(value, "children")) else {
                    return false;
                };
                raw_children.len() == children.len()
                    && children
                        .iter()
                        .zip(raw_children)
                        .all(|(c, raw)| c.matches_value(raw))
            }
        }
    }
    pub fn visit_assigned_values(&self, visitor: &mut impl FnMut(&PaintValue)) {
        match &self.kind {
            NodeKind::Leaf(State::Assigned(value)) => visitor(value),
            NodeKind::Leaf(State::Unpainted) => {}
            NodeKind::Split { children, .. } => {
                for child in children.iter() {
                    child.visit_assigned_values(visitor);
                }
            }
        }
    }
    pub fn has_matching_text(&self, predicate: &impl Fn(&[u16]) -> bool) -> bool {
        match &self.kind {
            NodeKind::Leaf(State::Assigned(PaintValue::Text(v))) => predicate(v),
            NodeKind::Leaf(_) => false,
            NodeKind::Split { children, .. } => {
                children.iter().any(|c| c.has_matching_text(predicate))
            }
        }
    }
    pub(crate) fn remap_text(&self, map: &mut dyn FnMut(&[u16]) -> Option<Vec<u16>>) -> Self {
        match &self.kind {
            NodeKind::Leaf(State::Unpainted) => Self::leaf(State::Unpainted),
            NodeKind::Leaf(State::Assigned(PaintValue::Text(raw_id))) => {
                let mapped = match map(raw_id) {
                    Some(next) => PaintValue::text(next),
                    None => PaintValue::Text(Arc::clone(raw_id)),
                };
                Self::leaf(State::Assigned(mapped))
            }
            NodeKind::Leaf(State::Assigned(other)) => Self::leaf(State::Assigned(other.clone())),
            NodeKind::Split {
                split_sides,
                special_side,
                children,
            } => {
                let mapped_children: Vec<Self> =
                    children.iter().map(|c| c.remap_text(map)).collect();
                if let NodeKind::Leaf(first) = &mapped_children[0].kind
                    && mapped_children
                        .iter()
                        .all(|c| matches!(&c.kind, NodeKind::Leaf(state) if state == first))
                {
                    return Self::leaf(first.clone());
                }
                Self::split(*split_sides, *special_side, mapped_children)
                    .expect("remapping preserves topology")
            }
        }
    }
    pub fn to_value(&self) -> Value {
        match &self.kind {
            NodeKind::Leaf(state) => {
                object([("kind", string("leaf")), ("state", state_value(state))])
            }
            NodeKind::Split {
                split_sides,
                special_side,
                children,
            } => object([
                ("kind", string("split")),
                ("splitSides", Value::Number(f64::from(*split_sides))),
                ("specialSide", Value::Number(f64::from(*special_side))),
                (
                    "children",
                    Value::Array(children.iter().map(Self::to_value).collect()),
                ),
            ]),
        }
    }
    /// A selector node from JSON with exactly its fields: kinds, topology and
    /// scalar paint values. Whether a value suits its channel is the
    /// validators' concern, as in the browser's refined commit.
    pub fn from_value(value: &Value) -> Option<Self> {
        let Value::Object(fields) = value else {
            return None;
        };
        if is_text(field(value, "kind"), "leaf") {
            let state = field(value, "state")?;
            let Value::Object(state_fields) = state else {
                return None;
            };
            if fields.len() != 2 {
                return None;
            }
            let state = if is_text(field(state, "kind"), "unpainted") && state_fields.len() == 1 {
                State::Unpainted
            } else if is_text(field(state, "kind"), "assigned") && state_fields.len() == 2 {
                State::Assigned(PaintValue::from_value(field(state, "value")?)?)
            } else {
                return None;
            };
            return Some(Self::leaf(state));
        }
        if !is_text(field(value, "kind"), "split") || fields.len() != 4 {
            return None;
        }
        let sides = number(field(value, "splitSides"))?;
        let special = number(field(value, "specialSide"))?;
        if !(0.0..=3.0).contains(&sides)
            || sides.fract() != 0.0
            || !(0.0..=2.0).contains(&special)
            || special.fract() != 0.0
        {
            return None;
        }
        let children = array(field(value, "children"))?
            .iter()
            .map(Self::from_value)
            .collect::<Option<Vec<_>>>()?;
        Self::split(sides as u8, special as u8, children).ok()
    }
    fn from_validated(value: &Value) -> Self {
        if is_text(field(value, "kind"), "leaf") {
            let state = field(value, "state").expect("validated state");
            Self::leaf(if is_text(field(state, "kind"), "unpainted") {
                State::Unpainted
            } else {
                State::Assigned(
                    PaintValue::from_value(field(state, "value").expect("validated value"))
                        .expect("validated paint scalar"),
                )
            })
        } else {
            Self::split(
                number(field(value, "splitSides")).unwrap() as u8,
                number(field(value, "specialSide")).unwrap() as u8,
                array(field(value, "children"))
                    .unwrap()
                    .iter()
                    .map(Self::from_validated)
                    .collect(),
            )
            .expect("validated topology")
        }
    }
    fn normalize(self) -> Self {
        let NodeKind::Split {
            split_sides,
            special_side,
            children,
        } = self.kind
        else {
            return self;
        };
        let children: Vec<_> = children.into_iter().map(Self::normalize).collect();
        if let NodeKind::Leaf(first) = &children[0].kind
            && children
                .iter()
                .all(|v| matches!(&v.kind, NodeKind::Leaf(state) if state == first))
        {
            return Self::leaf(first.clone());
        }
        Self::split(split_sides, special_side, children)
            .expect("normalization cannot deepen a tree")
    }
    fn map(&self, remap: &mut impl FnMut(&PaintValue) -> PaintValue) -> Self {
        match &self.kind {
            NodeKind::Leaf(State::Unpainted) => Self::leaf(State::Unpainted),
            NodeKind::Leaf(State::Assigned(value)) => Self::leaf(State::Assigned(remap(value))),
            NodeKind::Split {
                split_sides,
                special_side,
                children,
            } => Self::split(
                *split_sides,
                *special_side,
                children.iter().map(|v| v.map(remap)).collect(),
            )
            .expect("mapping preserves topology"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Assignment {
    pub value: PaintValue,
    pub triangles: Vec<Triangle>,
}
impl Assignment {
    pub fn to_value(&self) -> Value {
        object([
            ("value", self.value.to_value()),
            (
                "triangles",
                Value::Array(self.triangles.iter().map(|v| Value::Number(v.0)).collect()),
            ),
        ])
    }
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Split {
    pub triangle: Triangle,
    pub node: Node,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Encoding {
    triangle_count: Triangle,
    splits: Vec<Split>,
}
impl Encoding {
    pub fn from_splits(triangle_count: Triangle, splits: Vec<Split>) -> Self {
        Self {
            triangle_count,
            splits,
        }
    }
    pub fn triangle_count(&self) -> Triangle {
        self.triangle_count
    }
    pub fn splits(&self) -> &[Split] {
        &self.splits
    }
    pub fn split_at(&self, triangle: Triangle) -> Option<&Node> {
        self.splits
            .binary_search_by_key(&triangle, |v| v.triangle)
            .ok()
            .map(|i| &self.splits[i].node)
    }
    pub fn write_json(&self, out: &mut dyn Write) -> io::Result<()> {
        out.write_all(br#"{"splits":["#)?;
        for (i, split) in self.splits.iter().enumerate() {
            if i > 0 {
                out.write_all(b",")?;
            }
            out.write_all(br#"{"node":"#)?;
            split.node.write_json(out)?;
            out.write_all(br#","triangle":"#)?;
            write_triangle_number(split.triangle.0, out)?;
            out.write_all(b"}")?;
        }
        out.write_all(br#"],"triangleCount":"#)?;
        write_triangle_number(self.triangle_count.0, out)?;
        write!(out, r#","version":{ENCODING_VERSION}}}"#)
    }
    pub fn matches_value(&self, value: &Value) -> bool {
        let Value::Object(fields) = value else {
            return false;
        };
        if fields.len() != 3
            || number(field(value, "version")) != Some(f64::from(ENCODING_VERSION))
            || number(field(value, "triangleCount")) != Some(self.triangle_count.0)
        {
            return false;
        }
        let Some(raw_splits) = array(field(value, "splits")) else {
            return false;
        };
        if raw_splits.len() != self.splits.len() {
            return false;
        }
        self.splits.iter().zip(raw_splits).all(|(split, raw)| {
            matches!(raw, Value::Object(sf) if sf.len() == 2)
                && number(field(raw, "triangle")) == Some(split.triangle.0)
                && field(raw, "node").is_some_and(|n| split.node.matches_value(n))
        })
    }
    /// Decodes a strictly canonical encoding JSON value into a compact `Encoding`.
    /// Returns `None` if the value has any unknown fields, wrong version, empty splits,
    /// unsorted/out-of-range split triangles, leaf root, or invalid node topology, so
    /// the caller can preserve the raw `Value` verbatim for exact diagnostics/round-trip.
    pub fn try_from_strict_value(value: &Value) -> Option<Self> {
        let Value::Object(fields) = value else {
            return None;
        };
        if fields.len() != 3 {
            return None;
        }
        if number(field(value, "version")) != Some(f64::from(ENCODING_VERSION)) {
            return None;
        }
        let tc_raw = number(field(value, "triangleCount"))?;
        let triangle_count = Triangle::new(tc_raw).ok()?;
        let raw_splits = array(field(value, "splits"))?;
        if raw_splits.is_empty() {
            return None;
        }
        let mut splits = Vec::with_capacity(raw_splits.len());
        let mut previous = -1.0f64;
        for entry in raw_splits {
            let Value::Object(sf) = entry else {
                return None;
            };
            if sf.len() != 2 {
                return None;
            }
            let tri_raw = number(field(entry, "triangle"))?;
            let triangle = Triangle::new(tri_raw).ok()?;
            if tri_raw >= tc_raw || tri_raw <= previous {
                return None;
            }
            previous = tri_raw;
            let node = Node::from_value(field(entry, "node")?)?;
            if !matches!(node.kind(), NodeKind::Split { .. }) {
                return None;
            }
            splits.push(Split { triangle, node });
        }
        Some(Self {
            triangle_count,
            splits,
        })
    }
    pub fn visit_assigned_values(&self, mut visitor: impl FnMut(&PaintValue)) {
        for split in &self.splits {
            split.node.visit_assigned_values(&mut visitor);
        }
    }
    pub fn has_matching_text(&self, predicate: &impl Fn(&[u16]) -> bool) -> bool {
        self.splits
            .iter()
            .any(|split| split.node.has_matching_text(predicate))
    }
    pub fn is_collapsible(&self) -> bool {
        fn collapsible_node(node: &Node) -> bool {
            let NodeKind::Split { children, .. } = &node.kind else {
                return false;
            };
            if let NodeKind::Leaf(first) = &children[0].kind
                && children
                    .iter()
                    .all(|v| matches!(&v.kind, NodeKind::Leaf(state) if state == first))
            {
                return true;
            }
            children.iter().any(collapsible_node)
        }
        self.splits.iter().any(|s| collapsible_node(&s.node))
    }
    pub fn to_value(&self) -> Value {
        object([
            ("version", Value::Number(f64::from(ENCODING_VERSION))),
            ("triangleCount", Value::Number(self.triangle_count.0)),
            (
                "splits",
                Value::Array(
                    self.splits
                        .iter()
                        .map(|v| {
                            object([
                                ("triangle", Value::Number(v.triangle.0)),
                                ("node", v.node.to_value()),
                            ])
                        })
                        .collect(),
                ),
            ),
        ])
    }
    pub fn visit_assigned(&self, mut visitor: impl FnMut(&PaintValue, &str)) {
        fn walk(node: &Node, path: &str, visitor: &mut impl FnMut(&PaintValue, &str)) {
            match &node.kind {
                NodeKind::Leaf(State::Assigned(value)) => {
                    visitor(value, &format!("{path}.state.value"))
                }
                NodeKind::Leaf(State::Unpainted) => {}
                NodeKind::Split { children, .. } => {
                    for (i, child) in children.iter().enumerate() {
                        walk(child, &format!("{path}.children[{i}]"), visitor);
                    }
                }
            }
        }
        for (i, split) in self.splits.iter().enumerate() {
            walk(&split.node, &format!("splits[{i}].node"), &mut visitor);
        }
    }
    pub fn assigned_leaf_count(&self) -> usize {
        fn count(node: &Node) -> usize {
            match &node.kind {
                NodeKind::Leaf(State::Assigned(_)) => 1,
                NodeKind::Leaf(State::Unpainted) => 0,
                NodeKind::Split { children, .. } => children.iter().map(count).sum(),
            }
        }
        self.splits.iter().map(|v| count(&v.node)).sum()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FacetError {
    InvalidTriangle,
    InvalidTopology,
    InvalidValue,
    DepthLimit,
    NodeLimit,
    DenseLimit,
    MaterializationLimit,
    AllocationFailed,
}
impl std::fmt::Display for FacetError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::InvalidTriangle => "invalid facet index or count",
            Self::InvalidTopology => "invalid facet split topology",
            Self::InvalidValue => "invalid facet channel value",
            Self::DepthLimit => "facet split depth exceeds limit",
            Self::NodeLimit => "facet node expansion exceeds limit",
            Self::DenseLimit => "dense facet roots exceed the host budget",
            Self::MaterializationLimit => {
                "facet annotation materialization exceeds the host budget"
            }
            Self::AllocationFailed => "cannot allocate dense facet roots",
        })
    }
}
impl std::error::Error for FacetError {}

/// A validated computation view of one channel. It does not own mesh bytes or
/// replace the complete persisted annotations object (including unknown fields).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FacetChannel {
    channel: Channel,
    triangle_count: Triangle,
    assignments: Vec<Assignment>,
    encoding: Option<Encoding>,
}
impl FacetChannel {
    pub fn assignments(&self) -> &[Assignment] {
        &self.assignments
    }
    pub fn encoding(&self) -> Option<&Encoding> {
        self.encoding.as_ref()
    }
    pub fn triangle_count(&self) -> Triangle {
        self.triangle_count
    }
    /// Validates borrowed canonical values before constructing an owned view.
    /// No stateless JSON parser or its depth/size budgets is applied here.
    pub fn decode(
        channel: Channel,
        assignments: &Value,
        encoding: Option<&Value>,
        options: &ValidationOptions<'_>,
    ) -> Result<Self, Vec<Issue>> {
        let options = &ValidationOptions {
            require_split: true,
            ..*options
        };
        let mut issues = validation::validate_assignments(channel, assignments, options);
        if let Some(value) = encoding {
            issues.extend(validate_refinement(channel, value, assignments, options));
        }
        if Triangle::new(options.triangle_count).is_err() {
            issues.push(Issue::new(
                "invalid-triangle-count",
                options.path,
                "Triangle count must be a finite non-negative integer",
            ));
        }
        if !issues.is_empty() {
            return Err(issues);
        }
        let triangle_count = Triangle::new(options.triangle_count).unwrap();
        let assignments = array(Some(assignments))
            .unwrap()
            .iter()
            .map(|v| Assignment {
                value: PaintValue::from_value(field(v, "value").unwrap()).unwrap(),
                triangles: array(field(v, "triangles"))
                    .unwrap()
                    .iter()
                    .map(|v| Triangle::new(number(Some(v)).unwrap()).unwrap())
                    .collect(),
            })
            .collect();
        let encoding = encoding.map(|v| Encoding {
            triangle_count,
            splits: array(field(v, "splits"))
                .unwrap()
                .iter()
                .map(|split| Split {
                    triangle: Triangle::new(number(field(split, "triangle")).unwrap()).unwrap(),
                    node: Node::from_validated(field(split, "node").unwrap()),
                })
                .collect(),
        });
        Ok(Self {
            channel,
            triangle_count,
            assignments,
            encoding,
        })
    }
    pub fn to_value(&self) -> Value {
        let mut fields = BTreeMap::from([(
            "assignments".encode_utf16().collect(),
            Value::Array(self.assignments.iter().map(Assignment::to_value).collect()),
        )]);
        if let Some(encoding) = &self.encoding {
            fields.insert("encoding".encode_utf16().collect(), encoding.to_value());
        }
        Value::Object(fields)
    }
    /// Count the sparse records and tree nodes an annotation serializer must
    /// materialize. This matches the project importer's shared annotation-work
    /// budget without expanding every mesh triangle into a dense root array.
    pub fn checked_materialization_units(&self) -> Option<usize> {
        let assignments = self
            .assignments
            .iter()
            .try_fold(0usize, |total, assignment| {
                total
                    .checked_add(1)?
                    .checked_add(assignment.triangles.len())
            })?;
        self.encoding
            .as_ref()
            .map_or(Some(assignments), |encoding| {
                encoding
                    .splits
                    .iter()
                    .try_fold(assignments, |total, split| {
                        total.checked_add(node_units(&split.node)?)
                    })
            })
    }
    /// Consumes a temporary selector result and preserves every collapsed value.
    pub fn from_roots(
        channel: Channel,
        roots: Vec<Node>,
        filaments: Option<&BTreeSet<Vec<u16>>>,
    ) -> Result<Self, FacetError> {
        let triangle_count = Triangle::new(roots.len() as f64)?;
        validate_nodes(channel, roots.iter(), triangle_count.0, filaments)?;
        let mut groups = BTreeMap::new();
        let mut splits = Vec::new();
        for (i, root) in roots.into_iter().enumerate() {
            let triangle = Triangle(i as f64);
            match root.normalize() {
                Node {
                    kind: NodeKind::Leaf(State::Assigned(value)),
                    ..
                } => add_group(&mut groups, triangle, value),
                Node {
                    kind: NodeKind::Leaf(State::Unpainted),
                    ..
                } => {}
                node => splits.push(Split { triangle, node }),
            }
        }
        Ok(Self {
            channel,
            triangle_count,
            assignments: sorted_groups(groups),
            encoding: (!splits.is_empty()).then_some(Encoding {
                triangle_count,
                splits,
            }),
        })
    }
    /// Consume only explicitly decoded roots, in strictly increasing source
    /// triangle order. Missing facets stay unpainted without a dense root array.
    /// Uniform splits normalize into whole-facet assignments exactly as in the
    /// dense selector path. Import owners separately budget decoding/expansion.
    pub fn from_sparse_roots(
        channel: Channel,
        triangle_count: Triangle,
        roots: Vec<Split>,
        filaments: Option<&BTreeSet<Vec<u16>>>,
    ) -> Result<Self, FacetError> {
        Self::from_sparse_roots_with_budget(channel, triangle_count, roots, filaments, usize::MAX)
    }
    /// As `from_sparse_roots`, while refusing before sparse annotation records
    /// exceed the caller's materialization budget.
    pub fn from_sparse_roots_with_budget(
        channel: Channel,
        triangle_count: Triangle,
        roots: Vec<Split>,
        filaments: Option<&BTreeSet<Vec<u16>>>,
        maximum_materialization_units: usize,
    ) -> Result<Self, FacetError> {
        let mut previous = None;
        for root in &roots {
            if root.triangle >= triangle_count || previous.is_some_and(|p| root.triangle <= p) {
                return Err(FacetError::InvalidTriangle);
            }
            previous = Some(root.triangle);
        }
        validate_nodes(
            channel,
            roots.iter().map(|r| &r.node),
            triangle_count.0,
            filaments,
        )?;
        let mut groups = BTreeMap::new();
        let mut splits = Vec::new();
        let mut materialization_units = 0usize;
        for Split { triangle, node } in roots {
            match node.normalize() {
                Node {
                    kind: NodeKind::Leaf(State::Assigned(value)),
                    ..
                } => {
                    let new_group = !groups.contains_key(&value);
                    charge_materialization(
                        &mut materialization_units,
                        1 + usize::from(new_group),
                        maximum_materialization_units,
                    )?;
                    add_group(&mut groups, triangle, value);
                }
                Node {
                    kind: NodeKind::Leaf(State::Unpainted),
                    ..
                } => {}
                node => {
                    charge_materialization(
                        &mut materialization_units,
                        node_units(&node).ok_or(FacetError::MaterializationLimit)?,
                        maximum_materialization_units,
                    )?;
                    splits
                        .try_reserve(1)
                        .map_err(|_| FacetError::AllocationFailed)?;
                    splits.push(Split { triangle, node });
                }
            }
        }
        Ok(Self {
            channel,
            triangle_count,
            assignments: sorted_groups(groups),
            encoding: (!splits.is_empty()).then_some(Encoding {
                triangle_count,
                splits,
            }),
        })
    }
    /// The caller supplies the maximum temporary root count; a large declared
    /// mesh count alone never requests an unbounded native allocation.
    pub fn expand(&self, maximum_roots: usize) -> Result<Vec<Node>, FacetError> {
        let count = self.triangle_count.0;
        if count >= usize::MAX as f64 || count > maximum_roots as f64 {
            return Err(FacetError::DenseLimit);
        }
        let count = count as usize;
        if count > maximum_roots {
            return Err(FacetError::DenseLimit);
        }
        let mut roots = Vec::new();
        roots
            .try_reserve_exact(count)
            .map_err(|_| FacetError::AllocationFailed)?;
        roots.resize_with(count, || Node::leaf(State::Unpainted));
        for assignment in &self.assignments {
            for triangle in &assignment.triangles {
                roots[triangle.0 as usize] = Node::leaf(State::Assigned(assignment.value.clone()));
            }
        }
        if let Some(encoding) = &self.encoding {
            for split in &encoding.splits {
                roots[split.triangle.0 as usize] = split.node.clone();
            }
        }
        Ok(roots)
    }
    /// Maps both sparse halves atomically. A split that becomes uniform moves
    /// into the whole-facet assignments instead of silently losing its paint.
    pub fn remap(
        &self,
        mut remap: impl FnMut(&PaintValue) -> PaintValue,
        filaments: Option<&BTreeSet<Vec<u16>>>,
    ) -> Result<Self, FacetError> {
        let mut values = BTreeMap::new();
        for assignment in &self.assignments {
            let value = remap(&assignment.value);
            if !self.channel.accepts(&value, filaments) {
                return Err(FacetError::InvalidValue);
            }
            for triangle in &assignment.triangles {
                values.insert(*triangle, value.clone());
            }
        }
        let mut splits = Vec::new();
        if let Some(encoding) = &self.encoding {
            for split in &encoding.splits {
                let node = split.node.map(&mut remap);
                validate_nodes(
                    self.channel,
                    std::iter::once(&node),
                    self.triangle_count.0,
                    filaments,
                )?;
                match node.normalize() {
                    Node {
                        kind: NodeKind::Leaf(State::Assigned(value)),
                        ..
                    } => {
                        values.insert(split.triangle, value);
                    }
                    Node {
                        kind: NodeKind::Leaf(State::Unpainted),
                        ..
                    } => {
                        values.remove(&split.triangle);
                    }
                    node => splits.push(Split {
                        triangle: split.triangle,
                        node,
                    }),
                }
            }
        }
        let mut groups = BTreeMap::new();
        for (triangle, value) in values {
            add_group(&mut groups, triangle, value);
        }
        Ok(Self {
            channel: self.channel,
            triangle_count: self.triangle_count,
            assignments: sorted_groups(groups),
            encoding: (!splits.is_empty()).then_some(Encoding {
                triangle_count: self.triangle_count,
                splits,
            }),
        })
    }
    /// Whole-facet strokes discard refinement only on covered facets. The caller
    /// separately owns the stroke's replacement whole-facet assignments.
    pub fn without_splits(&self, triangles: &BTreeSet<Triangle>) -> Self {
        let mut result = self.clone();
        if let Some(encoding) = &mut result.encoding {
            encoding.splits.retain(|v| !triangles.contains(&v.triangle));
            if encoding.splits.is_empty() {
                result.encoding = None;
            }
        }
        result
    }
}

/// Outcome for `annotations.refinement["color"]` during streaming colour remap.
pub enum EncodingUpdate {
    /// No split leaf matched the remap; caller may keep the existing `Arc` untouched.
    Unchanged,
    /// All splits collapsed into whole-facet assignments; caller should remove `"color"`.
    Cleared,
    /// At least one split changed and one or more splits remain.
    Replaced(Value),
}

pub struct RemapColorResult {
    pub assignments: Value,
    pub encoding: EncodingUpdate,
}

/// Outcome for `annotations.refinement["color"]` during compact colour remap.
pub enum CompactEncodingUpdate {
    /// No split leaf matched the remap; caller may keep the existing `Arc` untouched.
    Unchanged,
    /// All splits collapsed into whole-facet assignments; caller should remove `"color"`.
    Cleared,
    /// At least one split changed and one or more splits remain.
    Replaced(crate::model::RefinementChannel),
}

pub struct RemapColorCompactResult {
    pub assignments: crate::model::Assignments<crate::model::Text>,
    pub encoding: CompactEncodingUpdate,
}

/// Zero-`Value`, zero-`BTreeMap` colour-channel remap operating directly on
/// compact `Assignments<Text>` and `RefinementChannel`. Falls back to
/// `remap_color_values` only for raw/non-canonical inputs.
pub fn remap_color_channel(
    assignments: &crate::model::Assignments<crate::model::Text>,
    encoding: Option<&crate::model::RefinementChannel>,
    options: &ValidationOptions<'_>,
    map: &mut dyn FnMut(&[u16]) -> Option<Vec<u16>>,
) -> Result<RemapColorCompactResult, FacetError> {
    if assignments.raw().is_some() || encoding.is_some_and(|e| e.raw().is_some()) {
        use crate::model::{Decode, Encode};
        let raw_assignments = assignments
            .to_value()
            .map_err(|_| FacetError::InvalidValue)?;
        let raw_encoding = encoding.map(crate::model::RefinementChannel::to_value);
        let res = remap_color_values(&raw_assignments, raw_encoding.as_ref(), options, map)?;
        let next_assignments = crate::model::Assignments::from_value(res.assignments)
            .map_err(|_| FacetError::InvalidValue)?;
        let next_encoding = match res.encoding {
            EncodingUpdate::Unchanged => CompactEncodingUpdate::Unchanged,
            EncodingUpdate::Cleared => CompactEncodingUpdate::Cleared,
            EncodingUpdate::Replaced(val) => {
                let channel = match Encoding::try_from_strict_value(&val) {
                    Some(enc) => crate::model::RefinementChannel::Compact(Arc::new(enc)),
                    None => crate::model::RefinementChannel::Raw(Arc::new(val)),
                };
                CompactEncodingUpdate::Replaced(channel)
            }
        };
        return Ok(RemapColorCompactResult {
            assignments: next_assignments,
            encoding: next_encoding,
        });
    }

    let opts = ValidationOptions {
        require_split: true,
        ..*options
    };
    let entries = assignments.compact().unwrap_or(&[]);
    let mut seen = BTreeSet::new();
    for entry in entries {
        match &entry.value {
            PaintValue::Text(id) => {
                if opts
                    .filament_ids
                    .is_some_and(|ids| !ids.contains(id.as_ref()))
                {
                    return Err(FacetError::InvalidValue);
                }
            }
            _ => return Err(FacetError::InvalidValue),
        }
        for t in entry.triangles.iter_f64() {
            if Triangle::new(t).is_err() || t >= opts.triangle_count {
                return Err(FacetError::InvalidValue);
            }
            let key = if t == 0.0 { 0 } else { t.to_bits() };
            if !seen.insert(key) {
                return Err(FacetError::InvalidValue);
            }
        }
    }
    if let Some(crate::model::RefinementChannel::Compact(enc)) = encoding {
        let issues =
            validate_refinement_encoding(Channel::Color, enc, |key| seen.contains(&key), &opts);
        if !issues.is_empty() {
            return Err(FacetError::InvalidValue);
        }
    }
    let triangle_count = Triangle::new(opts.triangle_count)?;

    let mut groups: BTreeMap<PaintValue, (Vec<Triangle>, bool)> = BTreeMap::new();
    for entry in entries {
        let PaintValue::Text(raw_id) = &entry.value else {
            return Err(FacetError::InvalidValue);
        };
        let mapped = match map(raw_id) {
            Some(next) => PaintValue::text(next),
            None => PaintValue::Text(Arc::clone(raw_id)),
        };
        match groups.entry(mapped) {
            std::collections::btree_map::Entry::Vacant(vacant) => {
                let mut vec = Vec::with_capacity(entry.triangles.len());
                for t in entry.triangles.iter_f64() {
                    vec.push(Triangle::new(t).unwrap());
                }
                vacant.insert((vec, false));
            }
            std::collections::btree_map::Entry::Occupied(mut occupied) => {
                let (vec, needs_sort) = occupied.get_mut();
                vec.reserve(entry.triangles.len());
                for t in entry.triangles.iter_f64() {
                    vec.push(Triangle::new(t).unwrap());
                }
                *needs_sort = true;
            }
        }
    }

    let encoding_update = match encoding {
        None => CompactEncodingUpdate::Unchanged,
        Some(crate::model::RefinementChannel::Compact(enc)) => {
            let mut any_leaf_matches = false;
            for split in enc.splits() {
                if node_compact_has_match(&split.node, map) {
                    any_leaf_matches = true;
                    break;
                }
            }
            if !any_leaf_matches {
                CompactEncodingUpdate::Unchanged
            } else {
                let mut new_splits = Vec::with_capacity(enc.splits().len());
                for split in enc.splits() {
                    let remapped = split.node.remap_text(map);
                    match remapped.kind() {
                        NodeKind::Leaf(State::Assigned(val)) => {
                            let (vec, needs_sort) = groups
                                .entry(val.clone())
                                .or_insert_with(|| (Vec::new(), false));
                            vec.push(split.triangle);
                            *needs_sort = true;
                        }
                        NodeKind::Leaf(State::Unpainted) => {}
                        NodeKind::Split { .. } => {
                            new_splits.push(Split {
                                triangle: split.triangle,
                                node: remapped,
                            });
                        }
                    }
                }
                if new_splits.is_empty() {
                    CompactEncodingUpdate::Cleared
                } else {
                    CompactEncodingUpdate::Replaced(crate::model::RefinementChannel::Compact(
                        Arc::new(Encoding::from_splits(triangle_count, new_splits)),
                    ))
                }
            }
        }
        Some(crate::model::RefinementChannel::Raw(_)) => unreachable!(),
    };

    let mut finalized: Vec<Assignment> = groups
        .into_iter()
        .filter_map(|(value, (mut triangles, needs_sort))| {
            if triangles.is_empty() {
                return None;
            }
            if needs_sort {
                triangles.sort();
                triangles.dedup();
            }
            Some(Assignment { value, triangles })
        })
        .collect();
    finalized.sort_by_cached_key(|assignment| assignment.value.canonical_key());

    Ok(RemapColorCompactResult {
        assignments: crate::model::Assignments::from_facet_assignments(&finalized),
        encoding: encoding_update,
    })
}

fn node_compact_has_match(node: &Node, map: &mut dyn FnMut(&[u16]) -> Option<Vec<u16>>) -> bool {
    match node.kind() {
        NodeKind::Leaf(State::Assigned(PaintValue::Text(raw_id))) => map(raw_id).is_some(),
        NodeKind::Leaf(_) => false,
        NodeKind::Split { children, .. } => children
            .iter()
            .any(|child| node_compact_has_match(child, map)),
    }
}

/// Single-pass, zero-clone colour-channel remap operating directly on borrowed
/// canonical `Value`s. Bit-for-bit equivalent to `FacetChannel::decode` +
/// `FacetChannel::remap` + `to_value`, without cloning `annotations.refinement`,
/// materializing intermediate `Node` trees, or building per-triangle `BTreeMap`s.
pub fn remap_color_values(
    assignments: &Value,
    encoding: Option<&Value>,
    options: &ValidationOptions<'_>,
    map: &mut dyn FnMut(&[u16]) -> Option<Vec<u16>>,
) -> Result<RemapColorResult, FacetError> {
    let opts = ValidationOptions {
        require_split: true,
        ..*options
    };
    let mut issues = validation::validate_assignments(Channel::Color, assignments, &opts);
    if let Some(value) = encoding {
        issues.extend(validate_refinement(
            Channel::Color,
            value,
            assignments,
            &opts,
        ));
    }
    let triangle_count = Triangle::new(opts.triangle_count)?;
    if !issues.is_empty() {
        return Err(FacetError::InvalidValue);
    }

    // Group whole-facet triangles by mapped PaintValue without per-triangle BTreeMap entries.
    let mut groups: BTreeMap<PaintValue, (Vec<Triangle>, bool)> = BTreeMap::new();
    for entry in array(Some(assignments)).unwrap() {
        let Some(Value::String(raw_id)) = field(entry, "value") else {
            return Err(FacetError::InvalidValue);
        };
        let mapped = match map(raw_id) {
            Some(next) => PaintValue::text(next),
            None => PaintValue::text(raw_id.as_slice()),
        };
        let tris = array(field(entry, "triangles")).unwrap();
        let entry_group = groups.entry(mapped);
        match entry_group {
            std::collections::btree_map::Entry::Vacant(vacant) => {
                let mut vec = Vec::with_capacity(tris.len());
                for t in tris {
                    vec.push(Triangle::new(number(Some(t)).unwrap()).unwrap());
                }
                vacant.insert((vec, false));
            }
            std::collections::btree_map::Entry::Occupied(mut occupied) => {
                let (vec, needs_sort) = occupied.get_mut();
                vec.reserve(tris.len());
                for t in tris {
                    vec.push(Triangle::new(number(Some(t)).unwrap()).unwrap());
                }
                *needs_sort = true;
            }
        }
    }

    // Check whether any leaf in `encoding` actually maps before allocating any split Values.
    let encoding_update = match encoding {
        None => EncodingUpdate::Unchanged,
        Some(enc_val) => {
            let splits_in = array(field(enc_val, "splits")).unwrap();
            let mut any_leaf_matches = false;
            for split in splits_in {
                if node_has_match(field(split, "node").unwrap(), map) {
                    any_leaf_matches = true;
                    break;
                }
            }
            if !any_leaf_matches {
                EncodingUpdate::Unchanged
            } else {
                let mut new_splits: Vec<Value> = Vec::with_capacity(splits_in.len());
                for split in splits_in {
                    let tri = Triangle::new(number(field(split, "triangle")).unwrap()).unwrap();
                    let node_val = field(split, "node").unwrap();
                    match remap_node_value(node_val, map) {
                        RemappedNode::Leaf(State::Assigned(val)) => {
                            let (vec, needs_sort) =
                                groups.entry(val).or_insert_with(|| (Vec::new(), false));
                            vec.push(tri);
                            *needs_sort = true;
                        }
                        RemappedNode::Leaf(State::Unpainted) => {}
                        RemappedNode::Split(remapped_node) => {
                            new_splits.push(object([
                                ("triangle", Value::Number(tri.0)),
                                ("node", remapped_node),
                            ]));
                        }
                    }
                }
                if new_splits.is_empty() {
                    EncodingUpdate::Cleared
                } else {
                    EncodingUpdate::Replaced(object([
                        ("version", Value::Number(f64::from(ENCODING_VERSION))),
                        ("triangleCount", Value::Number(triangle_count.0)),
                        ("splits", Value::Array(new_splits)),
                    ]))
                }
            }
        }
    };

    let mut finalized: Vec<Assignment> = groups
        .into_iter()
        .filter_map(|(value, (mut triangles, needs_sort))| {
            if triangles.is_empty() {
                return None;
            }
            if needs_sort {
                triangles.sort();
                triangles.dedup();
            }
            Some(Assignment { value, triangles })
        })
        .collect();
    finalized.sort_by_cached_key(|assignment| assignment.value.canonical_key());

    Ok(RemapColorResult {
        assignments: Value::Array(finalized.iter().map(Assignment::to_value).collect()),
        encoding: encoding_update,
    })
}

enum RemappedNode {
    Leaf(State),
    Split(Value),
}

fn node_has_match(value: &Value, map: &mut dyn FnMut(&[u16]) -> Option<Vec<u16>>) -> bool {
    if is_text(field(value, "kind"), "leaf") {
        let Some(state) = field(value, "state") else {
            return false;
        };
        if is_text(field(state, "kind"), "assigned")
            && let Some(Value::String(raw_id)) = field(state, "value")
        {
            return map(raw_id).is_some();
        }
        return false;
    }
    array(field(value, "children"))
        .unwrap_or(&[])
        .iter()
        .any(|child| node_has_match(child, map))
}

fn remap_node_value(
    value: &Value,
    map: &mut dyn FnMut(&[u16]) -> Option<Vec<u16>>,
) -> RemappedNode {
    if is_text(field(value, "kind"), "leaf") {
        let state = field(value, "state").expect("validated state");
        if is_text(field(state, "kind"), "unpainted") {
            return RemappedNode::Leaf(State::Unpainted);
        }
        let Some(Value::String(raw_id)) = field(state, "value") else {
            unreachable!("validated color leaf value")
        };
        let mapped = match map(raw_id) {
            Some(next) => PaintValue::text(next),
            None => PaintValue::text(raw_id.as_slice()),
        };
        return RemappedNode::Leaf(State::Assigned(mapped));
    }
    let split_sides = number(field(value, "splitSides")).unwrap();
    let special_side = number(field(value, "specialSide")).unwrap();
    let raw_children = array(field(value, "children")).unwrap();
    let mut children: Vec<RemappedNode> = Vec::with_capacity(raw_children.len());
    for child in raw_children {
        children.push(remap_node_value(child, map));
    }
    if let Some(RemappedNode::Leaf(first)) = children.first()
        && children
            .iter()
            .all(|c| matches!(c, RemappedNode::Leaf(state) if state == first))
    {
        return RemappedNode::Leaf(first.clone());
    }
    let child_values: Vec<Value> = children
        .into_iter()
        .map(|c| match c {
            RemappedNode::Leaf(state) => {
                object([("kind", string("leaf")), ("state", state_value(&state))])
            }
            RemappedNode::Split(val) => val,
        })
        .collect();
    RemappedNode::Split(object([
        ("kind", string("split")),
        ("splitSides", Value::Number(split_sides)),
        ("specialSide", Value::Number(special_side)),
        ("children", Value::Array(child_values)),
    ]))
}

fn validate_nodes<'a>(
    channel: Channel,
    roots: impl Iterator<Item = &'a Node>,
    count: f64,
    filaments: Option<&BTreeSet<Vec<u16>>>,
) -> Result<(), FacetError> {
    let budget = node_budget(count);
    let mut nodes = 0usize;
    fn walk(
        node: &Node,
        channel: Channel,
        filaments: Option<&BTreeSet<Vec<u16>>>,
        nodes: &mut usize,
        budget: f64,
    ) -> Result<(), FacetError> {
        *nodes += 1;
        if *nodes as f64 > budget {
            return Err(FacetError::NodeLimit);
        }
        match &node.kind {
            NodeKind::Leaf(State::Assigned(value)) if !channel.accepts(value, filaments) => {
                Err(FacetError::InvalidValue)
            }
            NodeKind::Split { children, .. } => {
                for child in children {
                    walk(child, channel, filaments, nodes, budget)?;
                }
                Ok(())
            }
            _ => Ok(()),
        }
    }
    for root in roots {
        walk(root, channel, filaments, &mut nodes, budget)?;
    }
    Ok(())
}
fn node_units(node: &Node) -> Option<usize> {
    match &node.kind {
        NodeKind::Leaf(_) => Some(1),
        NodeKind::Split { children, .. } => children
            .iter()
            .try_fold(1usize, |total, child| total.checked_add(node_units(child)?)),
    }
}
fn charge_materialization(
    used: &mut usize,
    units: usize,
    maximum: usize,
) -> Result<(), FacetError> {
    *used = used
        .checked_add(units)
        .filter(|next| *next <= maximum)
        .ok_or(FacetError::MaterializationLimit)?;
    Ok(())
}

/// `collapseFacetRefinementRoots`: dense per-facet roots into sparse
/// whole-facet assignments and the subdivided facets alone, without validating
/// values (the browser's refined commit validates the result afterwards).
pub fn collapse_roots(roots: Vec<Node>) -> (Vec<Assignment>, Option<Encoding>) {
    let triangle_count = Triangle(roots.len() as f64);
    let mut groups = BTreeMap::new();
    let mut splits = Vec::new();
    for (i, root) in roots.into_iter().enumerate() {
        let triangle = Triangle(i as f64);
        match root.normalize() {
            Node {
                kind: NodeKind::Leaf(State::Assigned(value)),
                ..
            } => add_group(&mut groups, triangle, value),
            Node {
                kind: NodeKind::Leaf(State::Unpainted),
                ..
            } => {}
            node => splits.push(Split { triangle, node }),
        }
    }
    (
        sorted_groups(groups),
        (!splits.is_empty()).then_some(Encoding {
            triangle_count,
            splits,
        }),
    )
}
fn add_group(groups: &mut BTreeMap<PaintValue, Assignment>, triangle: Triangle, value: PaintValue) {
    groups
        .entry(value.clone())
        .or_insert_with(|| Assignment {
            value,
            triangles: Vec::new(),
        })
        .triangles
        .push(triangle);
}
fn sorted_groups(groups: BTreeMap<PaintValue, Assignment>) -> Vec<Assignment> {
    let mut assignments: Vec<_> = groups.into_values().collect();
    // Serialize one key per distinct paint value, never per assigned triangle.
    assignments.sort_by_cached_key(|assignment| assignment.value.canonical_key());
    assignments
}

fn state_value(state: &State) -> Value {
    match state {
        State::Unpainted => object([("kind", string("unpainted"))]),
        State::Assigned(value) => {
            object([("kind", string("assigned")), ("value", value.to_value())])
        }
    }
}
fn string(value: &str) -> Value {
    Value::String(value.encode_utf16().collect())
}
fn object<const N: usize>(entries: [(&str, Value); N]) -> Value {
    Value::Object(
        entries
            .into_iter()
            .map(|(k, v)| (k.encode_utf16().collect(), v))
            .collect(),
    )
}
fn field<'a>(value: &'a Value, name: &str) -> Option<&'a Value> {
    if let Value::Object(fields) = value {
        // All internal field names are short ASCII constants. No allocation
        // is needed for each property of each refinement node.
        let mut units = [0u16; 32];
        assert!(name.is_ascii() && name.len() <= units.len());
        for (unit, byte) in units.iter_mut().zip(name.bytes()) {
            *unit = u16::from(byte);
        }
        fields.get(&units[..name.len()])
    } else {
        None
    }
}
fn number(value: Option<&Value>) -> Option<f64> {
    if let Some(Value::Number(v)) = value {
        Some(*v)
    } else {
        None
    }
}
fn array(value: Option<&Value>) -> Option<&[Value]> {
    if let Some(Value::Array(v)) = value {
        Some(v)
    } else {
        None
    }
}
pub(crate) fn write_triangle_number(value: f64, mut out: &mut dyn Write) -> io::Result<()> {
    if value == 0.0 {
        out.write_all(b"0")
    } else if value > 0.0 && value <= f64::from(u32::MAX) && value.fract() == 0.0 {
        write!(out, "{}", value as u32)
    } else {
        Value::Number(value).write_canonical(&mut out)
    }
}
fn text_eq(value: &[u16], text: &str) -> bool {
    value.iter().copied().eq(text.encode_utf16())
}
fn is_text(value: Option<&Value>, text: &str) -> bool {
    matches!(value, Some(Value::String(v)) if text_eq(v, text))
}
