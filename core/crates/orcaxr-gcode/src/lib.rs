//! Bounded, UI-independent G-code computation. The TypeScript parser remains
//! the production/reference implementation until cross-host qualification.
#[cfg(feature = "full")]
mod arc;
pub mod artifact;
#[cfg(feature = "full")]
mod cancellation;
#[cfg(feature = "full")]
pub mod document;
#[cfg(feature = "full")]
pub mod inspection;
#[cfg(feature = "full")]
pub mod layout;
#[cfg(feature = "full")]
mod lexer;
#[cfg(feature = "full")]
pub mod line_kernel;
#[cfg(feature = "full")]
mod model;
#[cfg(feature = "full")]
mod packet;
#[cfg(feature = "full")]
mod parser;
#[cfg(feature = "full")]
mod path;
#[cfg(feature = "full")]
pub mod plan;
#[cfg(feature = "full")]
pub mod preview;
#[cfg(feature = "full")]
pub mod request_types;
#[cfg(feature = "full")]
mod session;
#[cfg(feature = "full")]
pub mod short_tower_verify;
#[cfg(feature = "full")]
mod text;
#[cfg(feature = "full")]
pub mod toolpath_obj;
#[cfg(feature = "full")]
pub mod twin;
#[cfg(feature = "full")]
pub mod twin_layout;
pub mod utf8;
#[cfg(feature = "full")]
pub mod view_layout;
#[cfg(feature = "full")]
mod view_packet;
#[cfg(feature = "full")]
mod view_request;
#[cfg(feature = "full")]
pub mod wave_scan;

#[cfg(feature = "full")]
pub use cancellation::Cancellation;
#[cfg(feature = "full")]
pub use model::*;
#[cfg(feature = "full")]
pub use packet::{pack, pack_with_cancellation};
#[cfg(feature = "full")]
pub use parser::{
    index, index_with_cancellation, parse, parse_window, parse_window_with_cancellation,
    parse_with_cancellation,
};
#[cfg(feature = "full")]
pub use session::{Session, SessionError};
#[cfg(feature = "full")]
pub use text::Text;
pub use utf8::{Utf8Decoder, decode_utf8};

/// Explicit float assignments preserve the pinned processor's operation order.
#[cfg(feature = "full")]
#[inline]
fn f(value: f64) -> f64 {
    (value as f32) as f64
}

#[cfg(feature = "full")]
fn finite_f32(value: f64) -> bool {
    value.is_finite() && (value as f32).is_finite()
}

#[cfg(feature = "full")]
fn number(value: f64) -> String {
    ryu_js::Buffer::new().format(value).to_owned()
}
