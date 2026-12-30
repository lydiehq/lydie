//! Plume's engine: a document edited through view intents, by a definition that is data. It must do
//! exactly what `packages/plume/src` does, so the code follows it function by function.

// Names are JavaScript's: `to_pos` and `to_point` find what they need on the way.
#![allow(clippy::wrong_self_convention)]

mod addresses;
mod block_selection;
mod changes;
mod commands;
mod copy_of;
mod decorations;
pub mod definition;
mod empty_line;
#[cfg(feature = "faults")]
pub mod faults;
mod find;
mod format;
mod fragment;
mod grapheme;
mod grid;
mod host;
pub mod html;
mod keys;
mod line_change;
mod lines;
mod model;
pub mod names;
mod patch;
mod quote;
mod rules;
mod safely;
mod session;
mod shared;
mod text;
pub mod types;
mod util;

pub use host::Host;
pub use patch::{edit_natively, marks_at};
pub use safely::take_caught;
pub use session::{Session, SessionConfig};
pub use shared::mark_name;
