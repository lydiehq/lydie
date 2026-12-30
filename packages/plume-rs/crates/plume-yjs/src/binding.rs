//! What y-prosemirror does to a document besides reading and writing it.

use plume_model::Result;

use crate::doc::{Doc, TypeId};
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
}
