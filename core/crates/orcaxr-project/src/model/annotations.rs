//! Compact, shared storage for sparse facet assignments and refinement trees.
//!
//! Canonical projects with hundreds of thousands of painted triangles and
//! subdivided facets previously stored every refinement node as an untyped
//! `BTreeMap<Vec<u16>, Value>` (~1.6 KiB per leaf) and every assigned triangle
//! as a 32-byte `Value::Number`. That blew past 1.2–1.8 GiB on real multi-color
//! 3MFs and exhausted Android Scudo's per-size-class region limit (`SIGABRT`).
//!
//! Valid canonical assignments and refinement channels now live in compact,
//! `Arc`-shared typed containers (`Vec<u32>` triangle lists and `Arc<Encoding>`
//! trees with 32-byte `Node`s), while any malformed or unknown-field payload
//! falls back to verbatim `Value` so lossless round-trip and diagnostic parity
//! remain bit-for-bit identical.
use super::codec::check_finite;
use super::equality::equal_json;
use super::{Decode, Encode, PathPart, ShapeError, ShapeErrorCode};
use crate::facets::{Assignment, Encoding, PaintValue, Triangle, write_triangle_number};
use orcaxr_contracts::canonical::{Value, write_string};
use std::collections::BTreeMap;
use std::fmt;
use std::io::{self, Write};
use std::marker::PhantomData;
use std::sync::Arc;

#[derive(Debug, Clone)]
pub enum TriangleIndices {
    U32(Vec<u32>),
    F64(Vec<f64>),
}
impl PartialEq for TriangleIndices {
    fn eq(&self, other: &Self) -> bool {
        self.len() == other.len() && self.iter_f64().zip(other.iter_f64()).all(|(a, b)| a == b)
    }
}
pub enum TriangleIndicesIter<'a> {
    U32(std::slice::Iter<'a, u32>),
    F64(std::slice::Iter<'a, f64>),
}
impl Iterator for TriangleIndicesIter<'_> {
    type Item = f64;
    fn next(&mut self) -> Option<f64> {
        match self {
            Self::U32(it) => it.next().map(|&n| f64::from(n)),
            Self::F64(it) => it.next().copied(),
        }
    }
    fn size_hint(&self) -> (usize, Option<usize>) {
        match self {
            Self::U32(it) => it.size_hint(),
            Self::F64(it) => it.size_hint(),
        }
    }
}
impl ExactSizeIterator for TriangleIndicesIter<'_> {}

impl TriangleIndices {
    pub fn len(&self) -> usize {
        match self {
            Self::U32(v) => v.len(),
            Self::F64(v) => v.len(),
        }
    }
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
    pub fn iter_f64(&self) -> TriangleIndicesIter<'_> {
        match self {
            Self::U32(v) => TriangleIndicesIter::U32(v.iter()),
            Self::F64(v) => TriangleIndicesIter::F64(v.iter()),
        }
    }
    pub fn from_triangles(triangles: &[Triangle]) -> Self {
        let fits_u32 = triangles.iter().all(|t| t.number() <= f64::from(u32::MAX));
        if fits_u32 {
            Self::U32(triangles.iter().map(|t| t.number() as u32).collect())
        } else {
            Self::F64(triangles.iter().map(|t| t.number()).collect())
        }
    }
    pub fn from_f64_iter(iter: impl IntoIterator<Item = f64>) -> Self {
        let iter = iter.into_iter();
        let (lower, _) = iter.size_hint();
        let mut u32s = Vec::with_capacity(lower);
        let mut f64s: Option<Vec<f64>> = None;
        for n in iter {
            if let Some(ref mut vec) = f64s {
                vec.push(n);
            } else if n >= 0.0 && n <= f64::from(u32::MAX) && n.fract() == 0.0 {
                u32s.push(n as u32);
            } else {
                let mut vec = Vec::with_capacity(u32s.len() + 1);
                vec.extend(u32s.iter().map(|&x| f64::from(x)));
                vec.push(n);
                u32s = Vec::new();
                f64s = Some(vec);
            }
        }
        match f64s {
            Some(vec) => Self::F64(vec),
            None => Self::U32(u32s),
        }
    }
    pub fn write_json(&self, out: &mut dyn Write) -> io::Result<()> {
        out.write_all(b"[")?;
        match self {
            Self::U32(v) => {
                for (i, &n) in v.iter().enumerate() {
                    if i > 0 {
                        out.write_all(b",")?;
                    }
                    write!(out, "{n}")?;
                }
            }
            Self::F64(v) => {
                for (i, &n) in v.iter().enumerate() {
                    if i > 0 {
                        out.write_all(b",")?;
                    }
                    write_triangle_number(n, out)?;
                }
            }
        }
        out.write_all(b"]")
    }
    pub fn matches_value(&self, value: &Value) -> bool {
        let Value::Array(items) = value else {
            return false;
        };
        if items.len() != self.len() {
            return false;
        }
        self.iter_f64()
            .zip(items)
            .all(|(a, b)| matches!(b, Value::Number(n) if a == *n))
    }
    pub fn to_value(&self) -> Value {
        Value::Array(self.iter_f64().map(Value::Number).collect())
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct CompactAssignment {
    pub value: PaintValue,
    pub triangles: TriangleIndices,
}
impl CompactAssignment {
    pub fn write_json(&self, out: &mut dyn Write) -> io::Result<()> {
        out.write_all(br#"{"triangles":"#)?;
        self.triangles.write_json(out)?;
        out.write_all(br#","value":"#)?;
        self.value.write_json(out)?;
        out.write_all(b"}")
    }
    pub fn matches_value(&self, value: &Value) -> bool {
        let Value::Object(fields) = value else {
            return false;
        };
        if fields.len() != 2 {
            return false;
        }
        let Some(raw_value) = field_ascii(fields, "value") else {
            return false;
        };
        let Some(raw_triangles) = field_ascii(fields, "triangles") else {
            return false;
        };
        self.value.matches_value(raw_value) && self.triangles.matches_value(raw_triangles)
    }
    pub fn to_value(&self) -> Value {
        Value::Object(BTreeMap::from([
            (
                "triangles".encode_utf16().collect(),
                self.triangles.to_value(),
            ),
            ("value".encode_utf16().collect(), self.value.to_value()),
        ]))
    }
}

#[derive(Debug, Clone)]
enum AssignmentsRepr {
    Compact(Vec<CompactAssignment>),
    Raw(Value),
}

/// Sparse assignment payloads retain their original grouping/order and unknown
/// fields. Canonical payloads without unknown fields are stored in a compact
/// `Arc`-shared representation (4 bytes per triangle index); payloads with
/// unknown extra fields keep their exact `Value` verbatim.
#[derive(Debug, Clone)]
pub struct Assignments<T> {
    repr: Arc<AssignmentsRepr>,
    kind: PhantomData<T>,
}
impl<T> PartialEq for Assignments<T> {
    fn eq(&self, other: &Self) -> bool {
        if Arc::ptr_eq(&self.repr, &other.repr) {
            return true;
        }
        match (self.repr.as_ref(), other.repr.as_ref()) {
            (AssignmentsRepr::Compact(a), AssignmentsRepr::Compact(b)) => a == b,
            (AssignmentsRepr::Raw(a), AssignmentsRepr::Raw(b)) => equal_json(a, b),
            (AssignmentsRepr::Compact(a), AssignmentsRepr::Raw(b))
            | (AssignmentsRepr::Raw(b), AssignmentsRepr::Compact(a)) => {
                compact_assignments_match(a, b)
            }
        }
    }
}
fn compact_assignments_match(entries: &[CompactAssignment], value: &Value) -> bool {
    let Value::Array(raw) = value else {
        return false;
    };
    raw.len() == entries.len()
        && entries
            .iter()
            .zip(raw)
            .all(|(entry, item)| entry.matches_value(item))
}

impl<T> Assignments<T> {
    pub fn empty() -> Self {
        Self {
            repr: Arc::new(AssignmentsRepr::Compact(Vec::new())),
            kind: PhantomData,
        }
    }
    pub fn from_compact(entries: Vec<CompactAssignment>) -> Self {
        Self {
            repr: Arc::new(AssignmentsRepr::Compact(entries)),
            kind: PhantomData,
        }
    }
    pub fn from_facet_assignments(entries: &[Assignment]) -> Self {
        let compact = entries
            .iter()
            .map(|a| CompactAssignment {
                value: a.value.clone(),
                triangles: TriangleIndices::from_triangles(&a.triangles),
            })
            .collect();
        Self::from_compact(compact)
    }
    pub fn compact(&self) -> Option<&[CompactAssignment]> {
        match self.repr.as_ref() {
            AssignmentsRepr::Compact(entries) => Some(entries),
            AssignmentsRepr::Raw(_) => None,
        }
    }
    pub fn raw(&self) -> Option<&Value> {
        match self.repr.as_ref() {
            AssignmentsRepr::Raw(v) => Some(v),
            AssignmentsRepr::Compact(_) => None,
        }
    }
    pub fn is_empty(&self) -> bool {
        match self.repr.as_ref() {
            AssignmentsRepr::Compact(entries) => entries.is_empty(),
            AssignmentsRepr::Raw(Value::Array(entries)) => entries.is_empty(),
            AssignmentsRepr::Raw(_) => true,
        }
    }
    pub fn len(&self) -> usize {
        match self.repr.as_ref() {
            AssignmentsRepr::Compact(entries) => entries.len(),
            AssignmentsRepr::Raw(Value::Array(entries)) => entries.len(),
            AssignmentsRepr::Raw(_) => 0,
        }
    }
    pub fn triangle_count(&self) -> usize {
        match self.repr.as_ref() {
            AssignmentsRepr::Compact(entries) => entries.iter().map(|e| e.triangles.len()).sum(),
            AssignmentsRepr::Raw(Value::Array(entries)) => entries
                .iter()
                .map(|entry| match entry {
                    Value::Object(fields) => match field_ascii(fields, "triangles") {
                        Some(Value::Array(t)) => t.len(),
                        _ => 0,
                    },
                    _ => 0,
                })
                .sum(),
            AssignmentsRepr::Raw(_) => 0,
        }
    }
    pub fn same_allocation(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.repr, &other.repr)
    }
    /// Visits each `(value_as_paint_value, triangle_iterator)` pair across both
    /// compact and raw representations without expanding compact data to `Value`.
    pub fn visit_entries(
        &self,
        mut visitor: impl FnMut(usize, &PaintValue, &[u32], Option<&[f64]>),
    ) {
        match self.repr.as_ref() {
            AssignmentsRepr::Compact(entries) => {
                for (i, entry) in entries.iter().enumerate() {
                    match &entry.triangles {
                        TriangleIndices::U32(tris) => visitor(i, &entry.value, tris, None),
                        TriangleIndices::F64(tris) => visitor(i, &entry.value, &[], Some(tris)),
                    }
                }
            }
            AssignmentsRepr::Raw(Value::Array(entries)) => {
                for (i, entry) in entries.iter().enumerate() {
                    let Value::Object(fields) = entry else {
                        continue;
                    };
                    let Some(pv) = field_ascii(fields, "value").and_then(PaintValue::from_value)
                    else {
                        continue;
                    };
                    let tris: Vec<f64> = match field_ascii(fields, "triangles") {
                        Some(Value::Array(ts)) => ts
                            .iter()
                            .filter_map(|t| match t {
                                Value::Number(n) => Some(*n),
                                _ => None,
                            })
                            .collect(),
                        _ => Vec::new(),
                    };
                    visitor(i, &pv, &[], Some(&tris));
                }
            }
            AssignmentsRepr::Raw(_) => {}
        }
    }
    /// Visits each entry's value and its triangle count/values without allocating `Vec<f64>`.
    pub fn for_each_triangle_entry(
        &self,
        mut visitor: impl FnMut(usize, &PaintValue, &mut dyn Iterator<Item = f64>),
    ) {
        match self.repr.as_ref() {
            AssignmentsRepr::Compact(entries) => {
                for (i, entry) in entries.iter().enumerate() {
                    let mut it = entry.triangles.iter_f64();
                    visitor(i, &entry.value, &mut it);
                }
            }
            AssignmentsRepr::Raw(Value::Array(entries)) => {
                for (i, entry) in entries.iter().enumerate() {
                    let Value::Object(fields) = entry else {
                        continue;
                    };
                    let Some(pv) = field_ascii(fields, "value").and_then(PaintValue::from_value)
                    else {
                        continue;
                    };
                    let mut it = match field_ascii(fields, "triangles") {
                        Some(Value::Array(ts)) => ts.as_slice(),
                        _ => &[],
                    }
                    .iter()
                    .filter_map(|t| match t {
                        Value::Number(n) => Some(*n),
                        _ => None,
                    });
                    visitor(i, &pv, &mut it);
                }
            }
            AssignmentsRepr::Raw(_) => {}
        }
    }
    /// Visits each entry's text value (for string-valued channels like `color`).
    pub fn for_each_text_value(&self, mut visitor: impl FnMut(usize, &[u16], bool)) {
        match self.repr.as_ref() {
            AssignmentsRepr::Compact(entries) => {
                for (i, entry) in entries.iter().enumerate() {
                    if let PaintValue::Text(v) = &entry.value {
                        visitor(i, v, !entry.triangles.is_empty());
                    }
                }
            }
            AssignmentsRepr::Raw(Value::Array(entries)) => {
                for (i, entry) in entries.iter().enumerate() {
                    if let Value::Object(fields) = entry
                        && let Some(Value::String(v)) = field_ascii(fields, "value")
                    {
                        let non_empty = matches!(
                            field_ascii(fields, "triangles"),
                            Some(Value::Array(t)) if !t.is_empty()
                        );
                        visitor(i, v, non_empty);
                    }
                }
            }
            AssignmentsRepr::Raw(_) => {}
        }
    }
}

impl<T: Decode> Decode for Assignments<T> {
    fn from_value(value: Value) -> Result<Self, ShapeError> {
        let Value::Array(entries) = &value else {
            return Err(ShapeError::new(ShapeErrorCode::ExpectedArray));
        };
        let mut all_compact = true;
        for (i, entry) in entries.iter().enumerate() {
            let result = (|| {
                let Value::Object(fields) = entry else {
                    return Err(ShapeError::new(ShapeErrorCode::ExpectedObject));
                };
                if fields.len() != 2 {
                    all_compact = false;
                }
                let val = field_ascii(fields, "value").ok_or_else(|| {
                    ShapeError::new(ShapeErrorCode::MissingField).at(PathPart::Field("value"))
                })?;
                T::from_value(val.clone()).map_err(|e| e.at(PathPart::Field("value")))?;
                if PaintValue::from_value(val).is_none() {
                    all_compact = false;
                }
                let triangles = field_ascii(fields, "triangles").ok_or_else(|| {
                    ShapeError::new(ShapeErrorCode::MissingField).at(PathPart::Field("triangles"))
                })?;
                let Value::Array(triangles) = triangles else {
                    return Err(ShapeError::new(ShapeErrorCode::ExpectedArray)
                        .at(PathPart::Field("triangles")));
                };
                for (j, triangle) in triangles.iter().enumerate() {
                    match triangle {
                        Value::Number(n) if n.is_finite() => {}
                        Value::Number(_) => {
                            return Err(ShapeError::new(ShapeErrorCode::NonFiniteNumber)
                                .at(PathPart::Index(j))
                                .at(PathPart::Field("triangles")));
                        }
                        _ => {
                            return Err(ShapeError::new(ShapeErrorCode::ExpectedNumber)
                                .at(PathPart::Index(j))
                                .at(PathPart::Field("triangles")));
                        }
                    }
                }
                Ok(())
            })();
            result.map_err(|e: ShapeError| e.at(PathPart::Index(i)))?;
        }
        if all_compact {
            let Value::Array(entries) = value else {
                unreachable!()
            };
            let mut compact = Vec::with_capacity(entries.len());
            for entry in entries {
                let Value::Object(mut fields) = entry else {
                    unreachable!()
                };
                let val = fields
                    .remove(&"value".encode_utf16().collect::<Vec<_>>())
                    .unwrap();
                let pv = PaintValue::from_value(&val).unwrap();
                let Value::Array(tris) = fields
                    .remove(&"triangles".encode_utf16().collect::<Vec<_>>())
                    .unwrap()
                else {
                    unreachable!()
                };
                let triangles = TriangleIndices::from_f64_iter(tris.into_iter().map(|t| match t {
                    Value::Number(n) => n,
                    _ => unreachable!(),
                }));
                compact.push(CompactAssignment {
                    value: pv,
                    triangles,
                });
            }
            Ok(Self {
                repr: Arc::new(AssignmentsRepr::Compact(compact)),
                kind: PhantomData,
            })
        } else {
            check_finite(&value)?;
            Ok(Self {
                repr: Arc::new(AssignmentsRepr::Raw(value)),
                kind: PhantomData,
            })
        }
    }
}

impl<T> Encode for Assignments<T> {
    fn matches_value(&self, value: &Value) -> io::Result<bool> {
        Ok(match self.repr.as_ref() {
            AssignmentsRepr::Compact(entries) => compact_assignments_match(entries, value),
            AssignmentsRepr::Raw(raw) => equal_json(raw, value),
        })
    }
    fn write_json(&self, mut out: &mut dyn Write) -> io::Result<()> {
        match self.repr.as_ref() {
            AssignmentsRepr::Compact(entries) => {
                out.write_all(b"[")?;
                for (i, entry) in entries.iter().enumerate() {
                    if i > 0 {
                        out.write_all(b",")?;
                    }
                    entry.write_json(out)?;
                }
                out.write_all(b"]")
            }
            AssignmentsRepr::Raw(raw) => raw.write_canonical(&mut out),
        }
    }
    fn to_value(&self) -> io::Result<Value> {
        Ok(match self.repr.as_ref() {
            AssignmentsRepr::Compact(entries) => {
                Value::Array(entries.iter().map(CompactAssignment::to_value).collect())
            }
            AssignmentsRepr::Raw(raw) => raw.clone(),
        })
    }
}

/// One channel inside `FacetAnnotations.refinement`.
#[derive(Debug, Clone)]
pub enum RefinementChannel {
    /// Compact strictly canonical `Encoding` (~32 bytes per node vs ~1.6 KiB in JSON `Value`).
    Compact(Arc<Encoding>),
    /// Verbatim `Value` fallback for malformed, non-canonical, or unknown-field channel payloads.
    Raw(Arc<Value>),
}
impl PartialEq for RefinementChannel {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Compact(a), Self::Compact(b)) => Arc::ptr_eq(a, b) || a == b,
            (Self::Raw(a), Self::Raw(b)) => Arc::ptr_eq(a, b) || equal_json(a, b),
            (Self::Compact(a), Self::Raw(b)) | (Self::Raw(b), Self::Compact(a)) => {
                a.matches_value(b)
            }
        }
    }
}
impl RefinementChannel {
    pub fn compact(&self) -> Option<&Arc<Encoding>> {
        match self {
            Self::Compact(e) => Some(e),
            Self::Raw(_) => None,
        }
    }
    pub fn raw(&self) -> Option<&Arc<Value>> {
        match self {
            Self::Raw(v) => Some(v),
            Self::Compact(_) => None,
        }
    }
    pub fn same_allocation(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Compact(a), Self::Compact(b)) => Arc::ptr_eq(a, b),
            (Self::Raw(a), Self::Raw(b)) => Arc::ptr_eq(a, b),
            _ => false,
        }
    }
    pub fn write_json(&self, mut out: &mut dyn Write) -> io::Result<()> {
        match self {
            Self::Compact(e) => e.write_json(out),
            Self::Raw(v) => v.write_canonical(&mut out),
        }
    }
    pub fn matches_value(&self, value: &Value) -> bool {
        match self {
            Self::Compact(e) => e.matches_value(value),
            Self::Raw(v) => equal_json(v, value),
        }
    }
    pub fn to_value(&self) -> Value {
        match self {
            Self::Compact(e) => e.to_value(),
            Self::Raw(v) => v.as_ref().clone(),
        }
    }
}

/// Immutable `annotations.refinement` map keyed by UTF-16 channel name, shared via `Arc`.
#[derive(Clone)]
pub struct RefinementMap(Arc<BTreeMap<Vec<u16>, RefinementChannel>>);
impl PartialEq for RefinementMap {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0) || self.0.as_ref() == other.0.as_ref()
    }
}
impl fmt::Debug for RefinementMap {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("RefinementMap { .. }")
    }
}
impl RefinementMap {
    pub fn from_channels(channels: BTreeMap<Vec<u16>, RefinementChannel>) -> Self {
        Self(Arc::new(channels))
    }
    pub fn channels(&self) -> &BTreeMap<Vec<u16>, RefinementChannel> {
        &self.0
    }
    pub fn get(&self, name: &str) -> Option<&RefinementChannel> {
        let mut units = [0u16; 32];
        assert!(name.is_ascii() && name.len() <= units.len());
        for (unit, byte) in units.iter_mut().zip(name.bytes()) {
            *unit = u16::from(byte);
        }
        self.0.get(&units[..name.len()])
    }
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
    pub fn same_allocation(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }
}
impl Decode for RefinementMap {
    fn from_value(value: Value) -> Result<Self, ShapeError> {
        let Value::Object(fields) = value else {
            return Err(ShapeError::new(ShapeErrorCode::ExpectedObject));
        };
        let mut channels = BTreeMap::new();
        for (key, val) in fields {
            if let Some(encoding) = Encoding::try_from_strict_value(&val) {
                channels.insert(key, RefinementChannel::Compact(Arc::new(encoding)));
            } else {
                check_finite(&val)?;
                channels.insert(key, RefinementChannel::Raw(Arc::new(val)));
            }
        }
        Ok(Self(Arc::new(channels)))
    }
}
impl Encode for RefinementMap {
    fn matches_value(&self, value: &Value) -> io::Result<bool> {
        let Value::Object(fields) = value else {
            return Ok(false);
        };
        if fields.len() != self.0.len() {
            return Ok(false);
        }
        Ok(self
            .0
            .iter()
            .zip(fields.iter())
            .all(|((k1, v1), (k2, v2))| k1 == k2 && v1.matches_value(v2)))
    }
    fn write_json(&self, mut out: &mut dyn Write) -> io::Result<()> {
        out.write_all(b"{")?;
        for (i, (key, channel)) in self.0.iter().enumerate() {
            if i > 0 {
                out.write_all(b",")?;
            }
            write_string(key, &mut out)?;
            out.write_all(b":")?;
            channel.write_json(out)?;
        }
        out.write_all(b"}")
    }
    fn to_value(&self) -> io::Result<Value> {
        Ok(Value::Object(
            self.0
                .iter()
                .map(|(k, v)| (k.clone(), v.to_value()))
                .collect(),
        ))
    }
}

fn field_ascii<'a>(fields: &'a BTreeMap<Vec<u16>, Value>, name: &str) -> Option<&'a Value> {
    let mut units = [0u16; 32];
    assert!(name.is_ascii() && name.len() <= units.len());
    for (unit, byte) in units.iter_mut().zip(name.bytes()) {
        *unit = u16::from(byte);
    }
    fields.get(&units[..name.len()])
}
