use manifold_rust::cancel::CancelToken;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

/// Authoritative resource ceilings enforced across Web WASM and Android JNI.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvaluationBudget {
    pub max_recipe_bytes: usize,
    pub max_nodes: usize,
    pub max_output_bodies: usize,
    pub max_boolean_depth: usize,
    pub max_pattern_instances: usize,
    pub max_curve_segments: u32,
    pub max_eval_steps: u64,
    pub max_intermediate_triangles: usize,
    pub max_boolean_operand_triangles: usize,
    pub max_pattern_total_triangles: usize,
    pub max_output_triangles: usize,
    pub max_svg_bytes: usize,
    pub deadline_ms: u64,
}

impl Default for EvaluationBudget {
    fn default() -> Self {
        Self {
            max_recipe_bytes: 64 * 1024,
            max_nodes: 256,
            max_output_bodies: 16,
            max_boolean_depth: 16,
            max_pattern_instances: 256,
            max_curve_segments: 128,
            max_eval_steps: 50_000,
            max_intermediate_triangles: 250_000,
            max_boolean_operand_triangles: 60_000,
            max_pattern_total_triangles: 120_000,
            max_output_triangles: 150_000,
            max_svg_bytes: 64 * 1024,
            deadline_ms: 10_000,
        }
    }
}

/// Shared cooperative cancellation handle bridged directly into `manifold-rust`'s `CancelToken`.
#[derive(Clone, Debug)]
pub struct CancelHandle {
    flag: Arc<AtomicBool>,
    manifold_token: CancelToken,
}

impl Default for CancelHandle {
    fn default() -> Self {
        Self::new()
    }
}

impl CancelHandle {
    pub fn new() -> Self {
        Self {
            flag: Arc::new(AtomicBool::new(false)),
            manifold_token: CancelToken::new(),
        }
    }

    pub fn cancel(&self) {
        self.flag.store(true, Ordering::Relaxed);
        self.manifold_token.cancel();
    }

    #[inline]
    pub fn is_cancelled(&self) -> bool {
        self.flag.load(Ordering::Relaxed) || self.manifold_token.is_cancelled()
    }

    #[inline]
    pub fn manifold_token(&self) -> &CancelToken {
        &self.manifold_token
    }
}

/// Runtime step tracker enforcing `max_eval_steps` and cooperative cancellation every <= 4096 ops.
pub struct BudgetTracker {
    pub budget: EvaluationBudget,
    steps: AtomicU64,
    cancel: Option<CancelHandle>,
}

impl BudgetTracker {
    pub fn new(budget: EvaluationBudget, cancel: Option<CancelHandle>) -> Self {
        Self {
            budget,
            steps: AtomicU64::new(0),
            cancel,
        }
    }

    #[inline]
    pub fn steps_used(&self) -> u64 {
        self.steps.load(Ordering::Relaxed)
    }

    #[inline]
    pub fn manifold_token(&self) -> Option<&CancelToken> {
        self.cancel.as_ref().map(|c| c.manifold_token())
    }

    #[inline]
    pub fn tick(&self, cost: u64, node_id: Option<&str>) -> Result<(), CadError> {
        if let Some(c) = &self.cancel
            && c.is_cancelled()
        {
            return Err(CadError::new(
                DiagnosticCode::Cancelled,
                "Parametric CAD evaluation was cancelled",
                node_id,
            ));
        }
        let next = self.steps.fetch_add(cost.max(1), Ordering::Relaxed) + cost.max(1);
        if next > self.budget.max_eval_steps {
            return Err(CadError::new(
                DiagnosticCode::BudgetExceeded,
                format!(
                    "Evaluation step budget exceeded ({next} > {})",
                    self.budget.max_eval_steps
                ),
                node_id,
            ));
        }
        Ok(())
    }

    #[inline]
    pub fn check_cancelled(&self, node_id: Option<&str>) -> Result<(), CadError> {
        if let Some(c) = &self.cancel
            && c.is_cancelled()
        {
            return Err(CadError::new(
                DiagnosticCode::Cancelled,
                "Parametric CAD evaluation was cancelled",
                node_id,
            ));
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiagnosticCode {
    BudgetExceeded,
    InvalidRecipe,
    ExpressionError,
    NonManifoldOutput,
    EmptyGeometry,
    Cancelled,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CadError {
    pub code: DiagnosticCode,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub node_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub witness_mm: Option<[f64; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
}

impl CadError {
    pub fn new(code: DiagnosticCode, message: impl Into<String>, node_id: Option<&str>) -> Self {
        Self {
            code,
            message: message.into(),
            node_id: node_id.map(ToOwned::to_owned),
            witness_mm: None,
            hint: None,
        }
    }

    pub fn with_hint(mut self, hint: impl Into<String>) -> Self {
        self.hint = Some(hint.into());
        self
    }

    pub fn with_witness(mut self, witness_mm: [f64; 3]) -> Self {
        self.witness_mm = Some(witness_mm);
        self
    }
}

impl std::fmt::Display for CadError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if let Some(node) = &self.node_id {
            write!(f, "[{:?} @ {node}] {}", self.code, self.message)
        } else {
            write!(f, "[{:?}] {}", self.code, self.message)
        }
    }
}

impl std::error::Error for CadError {}
