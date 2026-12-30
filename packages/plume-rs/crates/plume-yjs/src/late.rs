//! What a caller needs to carry on what someone wrote in a text that was deleted meanwhile.

use plume_model::{Result, Str};

use crate::content::{Content, TypeKind};
use crate::doc::{Doc, Id, TypeId};

/// An item that came from elsewhere.
#[derive(Clone, Debug)]
pub struct Arrival {
    pub id: Id,
    pub parent: TypeId,
    pub has_left: bool,
    pub what: Arrived,
}

#[derive(Clone, Debug)]
pub enum Arrived {
    Text(TypeId),
    Letters(Str),
}

impl Doc {
    /// The texts and letters a transaction brought from elsewhere, also those that are deleted already.
    pub fn arrivals(&self, tx: usize) -> Result<Vec<Arrival>> {
        let transaction = &self.transactions[tx];
        let mut found = Vec::new();
        for (client, end) in transaction.after.iter().filter(|_| !transaction.local) {
            let from = transaction.before.get(client).copied().unwrap_or(0);
            if from >= *end {
                continue;
            }
            for at in &self.of(*client)[self.index_at(*client, from)?..] {
                let Some(item) = self.s(*at).item() else { continue };
                let what = match &item.content {
                    Content::Type(id) if *self.kind(*id) == TypeKind::XmlText => Arrived::Text(*id),
                    Content::String(text) => Arrived::Letters(text.as_slice().into()),
                    _ => continue,
                };
                let parent = item.parent_type()?;
                let has_left = item.left.is_some();
                found.push(Arrival { id: self.s(*at).id, parent, has_left, what });
            }
        }
        Ok(found)
    }

    /// Keeps a type that is deleted from being collected, and with it whatever still arrives in it.
    pub fn keep_type(&mut self, id: TypeId) {
        if let Some(at) = self.t(id).item {
            self.keep(at, true);
        }
    }

    /// Letters side by side that one client wrote, by the first of each and how many.
    pub fn runs(&self, id: TypeId) -> Vec<(Id, u64)> {
        let mut runs = Vec::new();
        let mut next = self.t(id).start;
        while let Some(at) = next {
            if self.counts(at) {
                runs.push((self.s(at).id, self.s(at).len));
            }
            next = self.item(at).right;
        }
        runs
    }

    pub fn len_at(&self, id: Id) -> Result<u64> {
        Ok(self.s(self.struct_at(id)?).len)
    }

    /// The letter the item with this id was put in after.
    pub fn origin_at(&self, id: Id) -> Result<Option<Id>> {
        Ok(self.item(self.struct_at(id)?).origin)
    }

    /// The last letter of the item before the one with this id, also when that is deleted.
    pub fn letter_before(&self, id: Id) -> Result<Option<Id>> {
        Ok(self.item(self.struct_at(id)?).left.map(|left| self.s(left).last_id()))
    }

    /// What stands for a deleted letter since an undo put it back.
    pub fn redone(&self, id: Id) -> Result<Option<Id>> {
        let (at, diff) = self.follow_redone(id)?;
        let own = self.s(at);
        let now = Id { client: own.id.client, clock: own.id.clock + diff };
        Ok((now != id && !own.is_deleted()).then_some(now))
    }
}
