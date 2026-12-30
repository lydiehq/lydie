//! The list in a type: arrays, and the children of elements and fragments.

use std::sync::Arc;

use plume_model::{Error, ErrorKind, Result, Str, Value};

use crate::any::Any;
use crate::content::Content;
use crate::doc::{Doc, Id, Ref, TypeId};
use crate::item::NewItem;
use crate::text::Pending;

const MOST_MARKERS: usize = 80;

/// Where an index was found the last time, to go on from. What an insertion names as its neighbours can
/// depend on it, so it does what Yjs's does.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Marker {
    pub at: Ref,
    pub index: i64,
    stamp: u64,
}

/// What is put in a list.
#[derive(Clone, Debug)]
pub enum New {
    Any(Any),
    Type(TypeId),
}

/// What is in a list or under a name.
#[derive(Clone, Debug)]
pub enum Out {
    Any(Any),
    Json(Value),
    /// One unit of text.
    Unit(u16),
    Type(TypeId),
    Binary(Arc<[u8]>),
    /// A subdocument's id.
    Doc(Str),
}

pub(crate) fn too_long() -> Error {
    Error::new(ErrorKind::Other, "Length exceeded!")
}

fn unexpected() -> Error {
    Error::new(ErrorKind::Other, "Unexpected content type in insert operation")
}

impl Content {
    fn get(&self, index: usize) -> Option<Out> {
        Some(match self {
            Content::Any(items) => Out::Any(items.get(index)?.clone()),
            Content::Json(items) => Out::Json(items.get(index)?.clone()),
            Content::String(text) => Out::Unit(*text.get(index)?),
            Content::Type(id) => Out::Type(*id),
            Content::Embed(value) => Out::Json(value.clone()),
            Content::Binary(bytes) => Out::Binary(bytes.clone()),
            Content::Doc { guid, .. } => Out::Doc(guid.clone()),
            _ => return None,
        })
    }

    pub(crate) fn all(&self) -> Vec<Out> {
        (0..self.len() as usize).filter_map(|index| self.get(index)).collect()
    }

    pub(crate) fn last(&self) -> Option<Out> {
        self.get((self.len() as usize).checked_sub(1)?)
    }
}

impl Doc {
    /// Whether the item is there to be counted.
    pub(crate) fn counts(&self, at: Ref) -> bool {
        let own = self.item(at);
        !own.deleted && own.countable
    }

    fn mark(&mut self, marker: Option<usize>, parent: TypeId, at: Ref, index: i64) -> Marker {
        let stamp = self.next_stamp();
        let made = Marker { at, index, stamp };
        let markers = self.t_mut(parent).markers.get_or_insert_default();
        let full = markers.len() >= MOST_MARKERS;
        let oldest = || {
            (0..markers.len())
                .reduce(|a, b| if markers[a].stamp < markers[b].stamp { a } else { b })
        };
        let slot = marker.or_else(|| full.then(oldest).flatten());
        let old = match slot {
            Some(slot) => Some(std::mem::replace(&mut markers[slot], made).at),
            None => {
                markers.push(made);
                None
            }
        };
        if let Some(old) = old {
            self.unmark(old);
        }
        self.item_mut(at).marker = true;
        made
    }

    fn unmark(&mut self, at: Ref) {
        if self.s(at).item().is_some() {
            self.item_mut(at).marker = false;
        }
    }

    /// The marker nearest to an index, moved to the item there.
    pub(crate) fn find_marker(&mut self, parent: TypeId, index: u64) -> Option<Marker> {
        let own = self.t(parent);
        let (start, len) = (own.start?, own.len);
        let markers = own.markers.as_ref().filter(|_| index != 0)?;
        let index = index as i64;
        let away = |marker: &Marker| (index - marker.index).abs();
        let nearest = (0..markers.len())
            .reduce(|a, b| if away(&markers[a]) < away(&markers[b]) { a } else { b });
        let (mut at, mut found) = (start, 0);
        if let Some(nearest) = nearest {
            (at, found) = (markers[nearest].at, markers[nearest].index);
            let stamp = self.next_stamp();
            if let Some(markers) = &mut self.t_mut(parent).markers {
                markers[nearest].stamp = stamp;
            }
        }
        while found < index
            && let Some(right) = self.item(at).right
        {
            if self.counts(at) {
                let len = self.s(at).len as i64;
                if index < found + len {
                    break;
                }
                found += len;
            }
            at = right;
        }
        while found > index
            && let Some(left) = self.item(at).left
        {
            at = left;
            if self.counts(at) {
                found -= self.s(at).len as i64;
            }
        }
        // To where what was written together begins, or it could not be joined.
        while let Some(left) = self.item(at).left {
            let (own, theirs) = (self.s(at).id, self.s(left));
            if theirs.id.client != own.client || theirs.end() != own.clock {
                break;
            }
            at = left;
            if self.counts(at) {
                found -= self.s(at).len as i64;
            }
        }
        let near = nearest.filter(|nearest| {
            let markers = self.t(parent).markers.as_ref();
            let known = markers.map_or(0, |markers| markers[*nearest].index);
            ((known - found).abs() as f64) < len as f64 / MOST_MARKERS as f64
        });
        Some(self.mark(near, parent, at, found))
    }

    /// Moves the markers for `len` put in at `index`, or taken out.
    pub(crate) fn move_markers(&mut self, parent: TypeId, index: u64, len: i64) {
        let index = index as i64;
        let Some(mut markers) = self.t_mut(parent).markers.take() else { return };
        for i in (0..markers.len()).rev() {
            let mut marker = markers[i];
            if len > 0 {
                self.unmark(marker.at);
                let mut at = Some(marker.at);
                while let Some(own) = at.filter(|own| !self.counts(*own)) {
                    at = self.item(own).left;
                    if let Some(own) = at.filter(|own| self.counts(*own)) {
                        marker.index -= self.s(own).len as i64;
                    }
                }
                let Some(own) = at.filter(|own| !self.item(*own).marker) else {
                    markers.remove(i);
                    continue;
                };
                marker.at = own;
                self.item_mut(own).marker = true;
            }
            if index < marker.index || (len > 0 && index == marker.index) {
                marker.index = index.max(marker.index + len);
            }
            markers[i] = marker;
        }
        self.t_mut(parent).markers = Some(markers);
    }

    fn insert_after(
        &mut self,
        tx: usize,
        parent: TypeId,
        after: Option<Ref>,
        content: Vec<New>,
    ) -> Result<()> {
        let mut left = after;
        let right = match after {
            Some(after) => self.item(after).right,
            None => self.t(parent).start,
        };
        let mut values: Vec<Any> = Vec::new();
        let put = |doc: &mut Doc, left: &mut Option<Ref>, content: Content| -> Result<()> {
            let new = NewItem { left: *left, right, parent, parent_sub: None, content };
            *left = Some(doc.insert(tx, new)?);
            Ok(())
        };
        for new in content {
            let made = match new {
                // What is before it of plain values is not put in either, as Yjs has it.
                New::Any(Any::Undefined) => return Err(unexpected()),
                New::Any(Any::BigInt(_)) => Err(unexpected()),
                New::Any(Any::Buffer(bytes)) => Ok(Content::Binary(bytes)),
                New::Any(value) => {
                    values.push(value);
                    continue;
                }
                New::Type(id) => Ok(Content::Type(id)),
            };
            if !values.is_empty() {
                put(self, &mut left, Content::Any(std::mem::take(&mut values)))?;
            }
            let made = made?;
            put(self, &mut left, made)?;
        }
        if !values.is_empty() {
            put(self, &mut left, Content::Any(values))?;
        }
        Ok(())
    }

    /// Puts items in a list, before the one at `index`.
    pub fn list_insert(&mut self, parent: TypeId, index: u64, content: Vec<New>) -> Result<()> {
        if let Some(prelim) = &mut self.t_mut(parent).prelim {
            let at = (index as usize).min(prelim.content.len());
            prelim.content.splice(at..at, content);
            return Ok(());
        }
        self.transact_as(true, |doc, tx| doc.insert_at(tx, parent, index, content))
    }

    pub(crate) fn insert_at(
        &mut self,
        tx: usize,
        parent: TypeId,
        index: u64,
        content: Vec<New>,
    ) -> Result<()> {
        if index as i64 > self.t(parent).len {
            return Err(too_long());
        }
        let count = content.len() as i64;
        if index == 0 {
            self.move_markers(parent, index, count);
            return self.insert_after(tx, parent, None, content);
        }
        let mut rest = index as i64;
        let mut next = self.t(parent).start;
        if let Some(marker) = self.find_marker(parent, index) {
            next = Some(marker.at);
            rest -= marker.index;
            if rest == 0 {
                // The one before that is there.
                next = self.item(marker.at).left;
                while let Some(own) = next.filter(|own| self.item(*own).deleted) {
                    next = self.item(own).left;
                }
                rest +=
                    next.filter(|own| self.counts(*own)).map_or(0, |own| self.s(own).len as i64);
            }
        }
        while let Some(at) = next {
            if self.counts(at) {
                let len = self.s(at).len as i64;
                if rest <= len {
                    if rest < len {
                        let id = self.s(at).id;
                        self.clean_start(tx, Id { clock: id.clock + rest as u64, ..id })?;
                    }
                    break;
                }
                rest -= len;
            }
            next = self.item(at).right;
        }
        self.move_markers(parent, index, count);
        self.insert_after(tx, parent, next, content)
    }

    /// Puts types or values after a child, or first.
    pub fn list_insert_after(
        &mut self,
        parent: TypeId,
        after: Option<TypeId>,
        content: Vec<New>,
    ) -> Result<()> {
        if let Some(prelim) = &mut self.t_mut(parent).prelim {
            let is_it =
                |own: &New| matches!((own, after), (New::Type(own), Some(it)) if *own == it);
            let at = match after {
                None => 0,
                Some(_) => {
                    let found = prelim.content.iter().position(is_it);
                    let message = "Reference item not found";
                    found.ok_or_else(|| Error::new(ErrorKind::Other, message))? + 1
                }
            };
            prelim.content.splice(at..at, content);
            return Ok(());
        }
        let after = after.and_then(|after| self.t(after).item);
        self.transact_as(true, |doc, tx| doc.insert_after(tx, parent, after, content))
    }

    pub fn list_delete(&mut self, parent: TypeId, index: u64, len: u64) -> Result<()> {
        if let Some(prelim) = &mut self.t_mut(parent).prelim {
            let from = (index as usize).min(prelim.content.len());
            let to = (from + len as usize).min(prelim.content.len());
            prelim.content.drain(from..to);
            return Ok(());
        }
        self.transact_as(true, |doc, tx| doc.delete_at(tx, parent, index, len))
    }

    fn delete_at(&mut self, tx: usize, parent: TypeId, index: u64, len: u64) -> Result<()> {
        if len == 0 {
            return Ok(());
        }
        let mut before = index as i64;
        let mut rest = len as i64;
        let mut next = self.t(parent).start;
        if let Some(marker) = self.find_marker(parent, index) {
            next = Some(marker.at);
            before -= marker.index;
        }
        let split = |doc: &mut Doc, at: Ref, after: i64| {
            let id = doc.s(at).id;
            doc.clean_start(tx, Id { clock: id.clock + after as u64, ..id })
        };
        while let Some(at) = next.filter(|_| before > 0) {
            if self.counts(at) {
                if before < self.s(at).len as i64 {
                    split(self, at, before)?;
                }
                before -= self.s(at).len as i64;
            }
            next = self.item(at).right;
        }
        while let Some(at) = next.filter(|_| rest > 0) {
            if !self.item(at).deleted {
                if rest < self.s(at).len as i64 {
                    split(self, at, rest)?;
                }
                self.delete(tx, at);
                rest -= self.s(at).len as i64;
            }
            next = self.item(at).right;
        }
        if rest > 0 {
            return Err(too_long());
        }
        self.move_markers(parent, index, rest - len as i64);
        Ok(())
    }

    /// Everything in a list, a unit of text as one thing.
    pub fn list(&self, parent: TypeId) -> Vec<Out> {
        let mut out = Vec::new();
        let mut next = self.t(parent).start;
        while let Some(at) = next {
            let own = self.item(at);
            if self.counts(at) {
                out.extend((0..self.s(at).len as usize).filter_map(|i| own.content.get(i)));
            }
            next = own.right;
        }
        out
    }

    pub fn list_get(&mut self, parent: TypeId, index: u64) -> Option<Out> {
        let mut rest = index as i64;
        let mut next = self.t(parent).start;
        if let Some(marker) = self.find_marker(parent, index) {
            next = Some(marker.at);
            rest -= marker.index;
        }
        while let Some(at) = next {
            if self.counts(at) {
                let len = self.s(at).len as i64;
                if rest < len {
                    return self.item(at).content.get(usize::try_from(rest).ok()?);
                }
                rest -= len;
            }
            next = self.item(at).right;
        }
        None
    }

    /// The types in a list, in order.
    pub fn child_types(&self, parent: TypeId) -> Vec<TypeId> {
        let types = self.list(parent).into_iter();
        types.filter_map(|own| if let Out::Type(id) = own { Some(id) } else { None }).collect()
    }

    /// The first child that is there.
    pub fn first_child(&self, parent: TypeId) -> Option<TypeId> {
        let mut next = self.t(parent).start;
        while let Some(at) = next.filter(|at| self.item(*at).deleted) {
            next = self.item(at).right;
        }
        if let Content::Type(id) = self.item(next?).content { Some(id) } else { None }
    }

    /// The next child after a type in its list, or the one before.
    pub fn sibling(&self, id: TypeId, forward: bool) -> Option<TypeId> {
        let mut next = self.t(id).item;
        loop {
            let own = self.item(next?);
            next = if forward { own.right } else { own.left };
            if !self.item(next?).deleted {
                let Content::Type(id) = self.item(next?).content else { return None };
                return Some(id);
            }
        }
    }

    /// Puts what was written to a type before in the document, where the type now is.
    pub(crate) fn integrate_type(&mut self, id: TypeId, at: Ref) -> Result<()> {
        let own = self.t_mut(id);
        own.item = Some(at);
        let Some(prelim) = own.prelim.take() else { return Ok(()) };
        self.list_insert(id, 0, prelim.content)?;
        for (name, value) in prelim.attrs.iter() {
            self.map_set(id, name, value.clone())?;
        }
        for pending in prelim.text {
            let done = match pending {
                Pending::Delta(delta) => self.apply_delta(id, delta),
                Pending::Insert(index, text, attributes) => {
                    self.text_insert(id, index, text, attributes)
                }
                Pending::Set(name, value) => self.map_set(id, &name, value),
                Pending::Unset(name) => self.map_delete(id, &name),
                Pending::Delete(index, len) => self.text_delete(id, index, len),
                Pending::Format(index, len, attributes) => {
                    self.text_format(id, index, len, attributes)
                }
            };
            // Yjs swallows the error, and what was still to come.
            if done.is_err() {
                break;
            }
        }
        Ok(())
    }
}
