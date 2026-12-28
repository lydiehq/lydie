//! What y-prosemirror does to a document besides reading and writing it.

use plume_model::Result;

use crate::content::Content;
use crate::doc::{Doc, TypeId};
use crate::text::DeltaOp;
use crate::transaction::Origin;

impl Doc {
    /// Deletes a type, itself and all in it.
    pub fn delete_type(&mut self, id: TypeId, origin: Origin) -> Result<()> {
        let Some(at) = self.t(id).item else { return Ok(()) };
        self.transact_from(origin, true, |doc, tx| {
            doc.delete(tx, at);
            Ok(())
        })
    }

    /// The text right after this one, if this replica made it: two that would be one.
    pub fn text_to_merge(&self, id: TypeId) -> Option<TypeId> {
        let next = self.item(self.t(id).item?).right?;
        let Content::Type(text) = self.s(next).item()?.content else { return None };
        let own = self.s(next).id.client == self.client_id;
        (self.kind(text).is_text() && !self.item(next).deleted && own).then_some(text)
    }

    /// Moves the content of the text after this one into it.
    pub fn merge_next_text(&mut self, id: TypeId) -> Result<()> {
        let Some(next) = self.text_to_merge(id) else { return Ok(()) };
        let mut delta = vec![DeltaOp::Retain(self.text_len(id), None)];
        let held = self.delta(next).into_iter();
        delta.extend(held.map(|piece| DeltaOp::Insert(piece.insert, piece.attributes)));
        self.apply_delta(id, delta)?;
        self.delete_type(next, Origin::NONE)
    }
}
