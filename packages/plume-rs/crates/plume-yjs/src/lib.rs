//! Yjs 13.6.33: documents that merge, and its update format (V1). It must give the very bytes the
//! JavaScript gives, so the code follows it function by function; objects are numbers here
//! (`TypeId`, and structs inside), as they point at each other both ways.

mod any;
mod content;
mod delete_set;
mod doc;
mod encoding;
mod item;
mod list;
mod map;
mod merge;
mod ordered;
mod text;
mod transaction;
mod update;

pub use any::Any;
pub use content::TypeKind;
pub use delete_set::{DeleteItem, DeleteSet};
pub use doc::{Doc, Id, TypeId};
pub use encoding::{Decoder, Encoder};
pub use list::{New, Out};
pub use merge::{diff_update, encode_state_vector_from_update, merge_updates};
pub use ordered::OrderedMap;
pub use text::{Delta, DeltaOp, Insert};
pub use update::{decode_state_vector, encode_state_vector_of};
