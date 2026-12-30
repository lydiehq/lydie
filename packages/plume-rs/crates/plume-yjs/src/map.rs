//! What a type holds by name: a map's entries, an element's attributes.

use plume_model::{Result, Str};

use crate::any::Any;
use crate::content::Content;
use crate::doc::{Doc, TypeId};
use crate::item::NewItem;
use crate::list::{New, Out};
use crate::ordered::OrderedMap;
use crate::text::Pending;

impl Doc {
    pub fn map_set(&mut self, parent: TypeId, name: &Str, value: New) -> Result<()> {
        let own = self.t_mut(parent);
        if let Some(prelim) = &mut own.prelim {
            if own.kind.is_text() {
                prelim.text.push(Pending::Set(name.clone(), value));
            } else {
                prelim.attrs.set(name.clone(), value);
            }
            return Ok(());
        }
        self.transact_as(true, |doc, tx| {
            let left = doc.names(parent).get(name).copied();
            let content = match value {
                New::Any(Any::Buffer(bytes)) => Content::Binary(bytes),
                New::Any(value) => Content::Any(vec![value]),
                New::Type(id) => Content::Type(id),
            };
            let parent_sub = Some(name.clone());
            doc.insert(tx, NewItem { left, right: None, parent, parent_sub, content }).map(|_| ())
        })
    }

    pub fn map_delete(&mut self, parent: TypeId, name: &Str) -> Result<()> {
        let own = self.t_mut(parent);
        if let Some(prelim) = &mut own.prelim {
            if own.kind.is_text() {
                prelim.text.push(Pending::Unset(name.clone()));
            } else {
                prelim.attrs.remove(name);
            }
            return Ok(());
        }
        self.transact_as(true, |doc, tx| {
            if let Some(at) = doc.names(parent).get(name).copied() {
                doc.delete(tx, at);
            }
            Ok(())
        })
    }

    pub fn map_get(&self, parent: TypeId, name: &Str) -> Option<Out> {
        let at = *self.names(parent).get(name)?;
        let item = self.item(at);
        if item.deleted { None } else { item.content.last() }
    }

    /// The entries in the order their names first came. An object of them has its numbers first.
    pub fn map(&self, parent: TypeId) -> OrderedMap<Str, Out> {
        let mut all = OrderedMap::default();
        for (name, at) in self.names(parent).iter() {
            let item = self.item(*at);
            if !item.deleted {
                let value = item.content.last().unwrap_or(Out::Any(Any::Undefined));
                all.set(name.clone(), value);
            }
        }
        all
    }
}
