//! A port of prosemirror-model 1.25.13 without its DOM parser and serializer. Copyright (C)
//! 2015-2017 by Marijn Haverbeke and others, MIT (`LICENSE-prosemirror`). It must do exactly what
//! the JavaScript does, so the code follows it function by function.

mod children;
mod content;
mod diff;
mod error;
mod fragment;
pub mod json;
mod mark;
mod node;
mod replace;
mod resolvedpos;
mod schema;
#[cfg(feature = "testing")]
pub mod testing;
mod value;

pub use children::Iter as Children;
pub use content::{ContentMatch, MatchEdge, is_space};
pub use error::{Error, ErrorKind, Result};
pub use fragment::Fragment;
pub use mark::{Mark, Marks};
pub use node::{LeafText, Node};
pub use replace::Slice;
pub use resolvedpos::{NodeRange, ResolvedPos};
pub use schema::{Attrs, DebugFn, Hooks, LeafTextFn, MarkType, NodeType, Schema};
pub use value::{Object, Str, Value, compare_attrs, compare_deep, number_to_string};
