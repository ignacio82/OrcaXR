use crate::budget::{BudgetTracker, CadError, DiagnosticCode};
use crate::expr::eval_expr;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

/// Schema version 1 for OrcaXR Parametric Recipe JSON Operation Graphs.
pub const PARAMETRIC_RECIPE_SCHEMA_VERSION: u32 = 1;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ParametricRecipe {
    pub schema_version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default = "default_units")]
    pub units: String,
    #[serde(default = "default_up_axis")]
    pub up_axis: String,
    #[serde(default)]
    pub params: BTreeMap<String, ParamDef>,
    pub nodes: Vec<RecipeNode>,
    pub outputs: Vec<OutputSpec>,
}

fn default_units() -> String {
    "mm".to_string()
}

fn default_up_axis() -> String {
    "Z".to_string()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ParamDef {
    pub value: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ScalarExpr {
    Number(f64),
    Expr(String),
}

impl ScalarExpr {
    pub fn eval(&self, params: &BTreeMap<String, f64>, node_id: &str) -> Result<f64, CadError> {
        match self {
            ScalarExpr::Number(n) => {
                if !n.is_finite() {
                    return Err(CadError::new(
                        DiagnosticCode::ExpressionError,
                        "Non-finite scalar literal",
                        Some(node_id),
                    ));
                }
                Ok(*n)
            }
            ScalarExpr::Expr(s) => eval_expr(s, params, Some(node_id)),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Anchor {
    #[default]
    BottomCenter,
    Center,
    MinCorner,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JoinKind {
    #[default]
    Round,
    Miter,
    Bevel,
    Square,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BooleanMode {
    Union,
    Difference,
    Intersection,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OutputRole {
    #[default]
    Model,
    Modifier,
    NegativeVolume,
    SupportEnforcer,
    SupportBlocker,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OutputSpec {
    pub body_tag: String,
    pub node: String,
    #[serde(default)]
    pub role: OutputRole,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filament_role: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecipeNode {
    pub id: String,
    #[serde(flatten)]
    pub op: NodeOp,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum NodeOp {
    #[serde(rename = "rect_2d")]
    Rect2d {
        width: ScalarExpr,
        height: ScalarExpr,
        #[serde(default = "default_true")]
        center: bool,
    },
    #[serde(rename = "circle_2d")]
    Circle2d {
        radius: ScalarExpr,
        #[serde(default)]
        segments: Option<ScalarExpr>,
    },
    #[serde(rename = "polygon_2d")]
    Polygon2d { points: Vec<[ScalarExpr; 2]> },
    #[serde(rename = "offset_2d")]
    Offset2d {
        input: String,
        delta: ScalarExpr,
        #[serde(default)]
        join: JoinKind,
        #[serde(default)]
        segments: Option<ScalarExpr>,
    },
    #[serde(rename = "fillet_2d")]
    Fillet2d {
        input: String,
        radius: ScalarExpr,
        #[serde(default)]
        segments: Option<ScalarExpr>,
    },
    #[serde(rename = "boolean_2d")]
    Boolean2d {
        mode: BooleanMode,
        inputs: Vec<String>,
    },
    Box {
        size: [ScalarExpr; 3],
        #[serde(default)]
        anchor: Anchor,
    },
    Cylinder {
        height: ScalarExpr,
        radius: ScalarExpr,
        #[serde(default, rename = "topRadius")]
        top_radius: Option<ScalarExpr>,
        #[serde(default)]
        segments: Option<ScalarExpr>,
        #[serde(default)]
        anchor: Anchor,
    },
    Extrude {
        profile: String,
        height: ScalarExpr,
        #[serde(default, rename = "twistDeg")]
        twist_deg: Option<ScalarExpr>,
        #[serde(default, rename = "scaleTop")]
        scale_top: Option<[ScalarExpr; 2]>,
        #[serde(default)]
        divisions: Option<ScalarExpr>,
        #[serde(default)]
        anchor: Anchor,
    },
    Transform {
        input: String,
        #[serde(default)]
        translate: Option<[ScalarExpr; 3]>,
        #[serde(default, rename = "rotateDeg")]
        rotate_deg: Option<[ScalarExpr; 3]>,
        #[serde(default)]
        scale: Option<[ScalarExpr; 3]>,
    },
    Boolean {
        mode: BooleanMode,
        inputs: Vec<String>,
    },
    LinearPattern {
        input: String,
        count: ScalarExpr,
        step: [ScalarExpr; 3],
    },
    PolarPattern {
        input: String,
        count: ScalarExpr,
        #[serde(default, rename = "angleDeg")]
        angle_deg: Option<ScalarExpr>,
        #[serde(default)]
        radius: Option<ScalarExpr>,
    },
    Mirror {
        input: String,
        normal: [ScalarExpr; 3],
    },
}

fn default_true() -> bool {
    true
}

impl ParametricRecipe {
    /// Parse a raw JSON string enforcing `max_recipe_bytes` BEFORE deserialization.
    pub fn parse_json(json: &str, max_bytes: usize) -> Result<Self, CadError> {
        if json.len() > max_bytes {
            return Err(CadError::new(
                DiagnosticCode::BudgetExceeded,
                format!(
                    "Recipe JSON size ({} bytes) exceeds {max_bytes} byte limit",
                    json.len()
                ),
                None,
            ));
        }
        let recipe: Self = serde_json::from_str(json).map_err(|e| {
            CadError::new(
                DiagnosticCode::InvalidRecipe,
                format!("Invalid parametric recipe JSON: {e}"),
                None,
            )
        })?;
        Ok(recipe)
    }

    /// Deterministic SHA-256 hex digest of the canonical serialized recipe JSON.
    pub fn canonical_hash(&self) -> Result<String, CadError> {
        let bytes = serde_json::to_vec(self).map_err(|e| {
            CadError::new(
                DiagnosticCode::InvalidRecipe,
                format!("Failed to serialize recipe: {e}"),
                None,
            )
        })?;
        let digest = Sha256::digest(&bytes);
        let mut hex = String::with_capacity(64);
        for b in digest {
            use std::fmt::Write;
            let _ = write!(&mut hex, "{b:02x}");
        }
        Ok(hex)
    }

    /// Apply parameter overrides and validate ranges, returning resolved `(param -> f64)`.
    pub fn resolve_params(
        &self,
        overrides: Option<&BTreeMap<String, f64>>,
    ) -> Result<BTreeMap<String, f64>, CadError> {
        let mut resolved = BTreeMap::new();
        for (name, def) in &self.params {
            if !def.value.is_finite() {
                return Err(CadError::new(
                    DiagnosticCode::InvalidRecipe,
                    format!("Parameter `{name}` has non-finite default"),
                    None,
                ));
            }
            if let (Some(lo), Some(hi)) = (def.min, def.max)
                && lo > hi
            {
                return Err(CadError::new(
                    DiagnosticCode::InvalidRecipe,
                    format!("Parameter `{name}` min ({lo}) exceeds max ({hi})"),
                    None,
                ));
            }
            let val = overrides
                .and_then(|o| o.get(name).copied())
                .unwrap_or(def.value);
            if !val.is_finite() {
                return Err(CadError::new(
                    DiagnosticCode::ExpressionError,
                    format!("Parameter `{name}` override is not finite"),
                    None,
                ));
            }
            if let Some(lo) = def.min
                && val < lo
            {
                return Err(CadError::new(
                    DiagnosticCode::ExpressionError,
                    format!("Parameter `{name}` value {val} is below minimum {lo}"),
                    None,
                ));
            }
            if let Some(hi) = def.max
                && val > hi
            {
                return Err(CadError::new(
                    DiagnosticCode::ExpressionError,
                    format!("Parameter `{name}` value {val} exceeds maximum {hi}"),
                    None,
                ));
            }
            resolved.insert(name.clone(), val);
        }
        if let Some(extra) = overrides {
            for k in extra.keys() {
                if !self.params.contains_key(k) {
                    return Err(CadError::new(
                        DiagnosticCode::InvalidRecipe,
                        format!("Unknown parameter override `{k}`"),
                        None,
                    ));
                }
            }
        }
        Ok(resolved)
    }

    /// Structural, DAG, budget, and role validation before touching the geometry backend.
    pub fn validate(&self, tracker: &BudgetTracker) -> Result<(), CadError> {
        if self.schema_version != PARAMETRIC_RECIPE_SCHEMA_VERSION {
            return Err(CadError::new(
                DiagnosticCode::InvalidRecipe,
                format!(
                    "Unsupported parametric recipe schemaVersion {} (expected {PARAMETRIC_RECIPE_SCHEMA_VERSION})",
                    self.schema_version
                ),
                None,
            ));
        }
        if self.units != "mm" {
            return Err(CadError::new(
                DiagnosticCode::InvalidRecipe,
                format!(
                    "Unsupported units `{}` (only \"mm\" is supported)",
                    self.units
                ),
                None,
            ));
        }
        if self.up_axis != "Z" {
            return Err(CadError::new(
                DiagnosticCode::InvalidRecipe,
                format!(
                    "Unsupported upAxis `{}` (only \"Z\" is supported)",
                    self.up_axis
                ),
                None,
            ));
        }
        if self.nodes.is_empty() {
            return Err(CadError::new(
                DiagnosticCode::InvalidRecipe,
                "Recipe must declare at least one node",
                None,
            ));
        }
        if self.nodes.len() > tracker.budget.max_nodes {
            return Err(CadError::new(
                DiagnosticCode::BudgetExceeded,
                format!(
                    "Recipe node count ({}) exceeds max_nodes ({})",
                    self.nodes.len(),
                    tracker.budget.max_nodes
                ),
                None,
            ));
        }
        if self.outputs.is_empty() {
            return Err(CadError::new(
                DiagnosticCode::InvalidRecipe,
                "Recipe must declare at least one output body",
                None,
            ));
        }
        if self.outputs.len() > tracker.budget.max_output_bodies {
            return Err(CadError::new(
                DiagnosticCode::BudgetExceeded,
                format!(
                    "Recipe output body count ({}) exceeds max_output_bodies ({})",
                    self.outputs.len(),
                    tracker.budget.max_output_bodies
                ),
                None,
            ));
        }

        let mut seen_nodes: BTreeMap<&str, usize> = BTreeMap::new();
        let mut boolean_depth: BTreeMap<&str, usize> = BTreeMap::new();
        for (idx, node) in self.nodes.iter().enumerate() {
            if !is_valid_ident(&node.id) {
                return Err(CadError::new(
                    DiagnosticCode::InvalidRecipe,
                    format!("Invalid node id `{}`", node.id),
                    Some(&node.id),
                ));
            }
            if seen_nodes.contains_key(node.id.as_str()) {
                return Err(CadError::new(
                    DiagnosticCode::InvalidRecipe,
                    format!("Duplicate node id `{}`", node.id),
                    Some(&node.id),
                ));
            }
            // Enforce topological ordering (all referenced inputs must appear earlier in `nodes`)
            let mut max_in_depth = 0usize;
            for dep in node.op.input_node_ids() {
                if !seen_nodes.contains_key(dep) {
                    return Err(CadError::new(
                        DiagnosticCode::InvalidRecipe,
                        format!(
                            "Node `{}` references unknown or forward-declared input `{dep}` (nodes must be in DAG topological order)",
                            node.id
                        ),
                        Some(&node.id),
                    ));
                }
                if let Some(&d) = boolean_depth.get(dep) {
                    max_in_depth = max_in_depth.max(d);
                }
            }
            let cur_depth = if matches!(node.op, NodeOp::Boolean { .. } | NodeOp::Boolean2d { .. })
            {
                max_in_depth + 1
            } else {
                max_in_depth
            };
            if cur_depth > tracker.budget.max_boolean_depth {
                return Err(CadError::new(
                    DiagnosticCode::BudgetExceeded,
                    format!(
                        "Boolean nesting depth ({cur_depth}) exceeds max_boolean_depth ({})",
                        tracker.budget.max_boolean_depth
                    ),
                    Some(&node.id),
                ));
            }
            seen_nodes.insert(&node.id, idx);
            boolean_depth.insert(&node.id, cur_depth);
        }

        let mut seen_tags = std::collections::BTreeSet::new();
        for out in &self.outputs {
            if !is_valid_ident(&out.body_tag) {
                return Err(CadError::new(
                    DiagnosticCode::InvalidRecipe,
                    format!("Invalid output bodyTag `{}`", out.body_tag),
                    Some(&out.node),
                ));
            }
            if !seen_tags.insert(out.body_tag.as_str()) {
                return Err(CadError::new(
                    DiagnosticCode::InvalidRecipe,
                    format!("Duplicate output bodyTag `{}`", out.body_tag),
                    Some(&out.node),
                ));
            }
            if !seen_nodes.contains_key(out.node.as_str()) {
                return Err(CadError::new(
                    DiagnosticCode::InvalidRecipe,
                    format!(
                        "Output `{}` references unknown node `{}`",
                        out.body_tag, out.node
                    ),
                    Some(&out.node),
                ));
            }
            if out.role == OutputRole::NegativeVolume && out.filament_role.is_some() {
                return Err(CadError::new(
                    DiagnosticCode::InvalidRecipe,
                    format!(
                        "Output `{}` has role `negative_volume` and cannot declare `filamentRole`",
                        out.body_tag
                    ),
                    Some(&out.node),
                ));
            }
        }
        Ok(())
    }
}

impl NodeOp {
    pub fn input_node_ids(&self) -> Vec<&str> {
        match self {
            NodeOp::Rect2d { .. }
            | NodeOp::Circle2d { .. }
            | NodeOp::Polygon2d { .. }
            | NodeOp::Box { .. }
            | NodeOp::Cylinder { .. } => Vec::new(),
            NodeOp::Offset2d { input, .. }
            | NodeOp::Fillet2d { input, .. }
            | NodeOp::Transform { input, .. }
            | NodeOp::LinearPattern { input, .. }
            | NodeOp::PolarPattern { input, .. }
            | NodeOp::Mirror { input, .. } => vec![input.as_str()],
            NodeOp::Extrude { profile, .. } => vec![profile.as_str()],
            NodeOp::Boolean2d { inputs, .. } | NodeOp::Boolean { inputs, .. } => {
                inputs.iter().map(String::as_str).collect()
            }
        }
    }
}

fn is_valid_ident(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b'.')
}
