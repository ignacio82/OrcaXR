//! Easy-Release Support Interface planner, material taxonomy, thermal rules,
//! and stateless drift evaluation (`supports::interface`).
pub mod interface;

pub use interface::{
    MANAGED_INTERFACE_KEYS, MANAGED_PROJECT_KEYS, MaterialFamily, classify_hardware,
    evaluate_support_interface, object_has_support_interface_configured,
    plan_apply_support_interface, plan_clear_support_interface, support_interface_wire,
};
