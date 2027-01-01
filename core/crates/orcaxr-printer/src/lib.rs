//! Printer workflow policy shared by every host (`web/src/printer`): what a
//! Moonraker printer's replies and events mean, independent of how a host
//! moves them. This crate performs no I/O; hosts own transports, clocks and
//! credentials, and feed it the text they received.
pub mod alerts;
pub mod camera;
pub mod console;
pub mod control;
pub mod credentials;
pub mod demo;
pub mod diagnostics;
pub mod directory;
pub mod history;
pub mod moonraker;
pub mod preparation;
pub mod reply;
pub mod session;
pub mod slicer;
pub mod status;
pub mod storage;
pub mod summary;
pub mod tools;
pub mod transport;
pub mod workflow;
