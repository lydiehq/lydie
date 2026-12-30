//! A port of prosemirror-state 1.4.4. Copyright (C) 2015-2017 by Marijn Haverbeke and others, MIT
//! (`LICENSE-prosemirror`). It must do exactly what the JavaScript does, so the code follows it
//! function by function.

mod command;
mod plugin;
mod selection;
mod state;
mod transaction;

pub use command::{Command, Outcome};
pub use plugin::{FieldValue, Plugin, PluginKey, PluginSpec, StateField};
pub use selection::{Bookmark, CustomBookmark, CustomSelection, Selection, SelectionRange};
pub use state::{Clock, EditorState, StateConfig, system_clock};
pub use transaction::{Meta, Transaction};
