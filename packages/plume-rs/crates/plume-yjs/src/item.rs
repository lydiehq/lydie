//! Items: how they are split, put among others, deleted, collected and joined.

use std::collections::HashSet;

use plume_model::{Error, Result, Str};

use crate::content::Content;
use crate::doc::{Body, Doc, Id, Item, Parent, Ref, Struct, TypeId};

/// An item to be made between two others.
pub(crate) struct NewItem {
    pub left: Option<Ref>,
    pub right: Option<Ref>,
    pub parent: TypeId,
    pub parent_sub: Option<Str>,
    pub content: Content,
}

impl Item {
    pub fn new(content: Content) -> Item {
        Item {
            origin: None,
            right_origin: None,
            left: None,
            right: None,
            parent: Parent::None,
            parent_sub: None,
            redone: None,
            countable: content.is_countable(),
            content,
            deleted: false,
            keep: false,
            marker: false,
            holds_type: false,
        }
    }

    pub fn nothing() -> Item {
        Item { deleted: true, ..Item::new(Content::Deleted(0)) }
    }

    pub fn parent_type(&self) -> Result<TypeId> {
        match self.parent {
            Parent::Type(parent) => Ok(parent),
            _ => Err(Error::missing("an item's parent")),
        }
    }
}

impl Doc {
    /// Makes an item with the next id of this replica and puts it in.
    pub(crate) fn insert(&mut self, tx: usize, new: NewItem) -> Result<Ref> {
        let made = self.make(new);
        self.integrate(tx, made, 0)?;
        Ok(made)
    }

    /// The item alone, not yet in its place.
    pub(crate) fn make(&mut self, new: NewItem) -> Ref {
        let NewItem { left, right, parent, parent_sub, content } = new;
        let item = Item {
            origin: left.map(|left| self.s(left).last_id()),
            right_origin: right.map(|right| self.s(right).id),
            left,
            right,
            parent: Parent::Type(parent),
            parent_sub,
            ..Item::new(content)
        };
        let len = item.content.len();
        self.add_struct(Struct { id: self.next_id(), len, body: Body::Item(Box::new(item)) })
    }

    /// Splits an item in two at `diff`. The right one is not in the client's list yet.
    pub(crate) fn split_item(&mut self, tx: usize, left: Ref, diff: u64) -> Result<Ref> {
        let own = self.s_mut(left);
        let (id, len) = (own.id, own.len);
        let at = |clock| Id { client: id.client, clock };
        let Body::Item(item) = &mut own.body else { return Err(Error::missing("an item")) };
        let split = Item {
            origin: Some(at(id.clock + diff - 1)),
            right_origin: item.right_origin,
            left: Some(left),
            right: item.right,
            parent: item.parent.clone(),
            parent_sub: item.parent_sub.clone(),
            redone: item.redone.map(|redone| Id { clock: redone.clock + diff, ..redone }),
            deleted: item.deleted,
            keep: item.keep,
            ..Item::new(item.content.splice(diff)?)
        };
        own.len = diff;
        let next = split.right;
        let sub = split.parent_sub.clone().filter(|_| next.is_none());
        let parent = split.parent.clone();
        let made =
            Struct { id: at(id.clock + diff), len: len - diff, body: Body::Item(Box::new(split)) };
        let made = self.add_struct(made);
        self.item_mut(left).right = Some(made);
        if let Some(next) = next {
            self.item_mut(next).left = Some(made);
        }
        self.transactions[tx].merge_structs.push(made);
        if let (Some(sub), Parent::Type(parent)) = (sub, parent) {
            self.names_mut(parent).set(sub, made);
        }
        Ok(made)
    }

    /// The index of the struct that begins at `clock`, split off if need be.
    pub(crate) fn clean_start_index(
        &mut self,
        tx: usize,
        client: u64,
        clock: u64,
    ) -> Result<usize> {
        let index = self.index_at(client, clock)?;
        let at = self.of(client)[index];
        let own = self.s(at);
        if own.id.clock < clock && own.item().is_some() {
            let made = self.split_item(tx, at, clock - self.s(at).id.clock)?;
            self.of_mut(client).insert(index + 1, made);
            return Ok(index + 1);
        }
        Ok(index)
    }

    pub(crate) fn clean_start(&mut self, tx: usize, id: Id) -> Result<Ref> {
        let index = self.clean_start_index(tx, id.client, id.clock)?;
        Ok(self.of(id.client)[index])
    }

    /// The struct that ends at `id`.
    pub(crate) fn clean_end(&mut self, tx: usize, id: Id) -> Result<Ref> {
        let index = self.index_at(id.client, id.clock)?;
        let at = self.of(id.client)[index];
        let own = self.s(at);
        if id.clock != own.end() - 1 && !matches!(own.body, Body::Gc) {
            let made = self.split_item(tx, at, id.clock - self.s(at).id.clock + 1)?;
            self.of_mut(id.client).insert(index + 1, made);
        }
        Ok(at)
    }

    /// The client whose structs this one builds on and that are not here; else its neighbours and its
    /// parent are found.
    pub(crate) fn missing_for(&mut self, tx: usize, at: Ref) -> Result<Option<u64>> {
        let own = self.s(at).id;
        let Some(item) = self.s(at).item() else { return Ok(None) };
        let (origin, right_origin, parent) = (item.origin, item.right_origin, item.parent.clone());
        let held = if let Parent::Item(id) = parent { Some(id) } else { None };
        for id in [origin, right_origin, held].into_iter().flatten() {
            if id.client != own.client && id.clock >= self.state_of(id.client) {
                return Ok(Some(id.client));
            }
        }
        if let Some(origin) = origin {
            let left = self.clean_end(tx, origin)?;
            let last = self.s(left).last_id();
            let item = self.item_mut(at);
            (item.left, item.origin) = (Some(left), Some(last));
        }
        if let Some(right_origin) = right_origin {
            let right = self.clean_start(tx, right_origin)?;
            let id = self.s(right).id;
            let item = self.item_mut(at);
            (item.right, item.right_origin) = (Some(right), Some(id));
        }
        let (left, right) = (self.item(at).left, self.item(at).right);
        let is_gone =
            |own: Option<Ref>| own.is_some_and(|own| matches!(self.s(own).body, Body::Gc));
        let (parent, sub) = if is_gone(left) || is_gone(right) {
            (Parent::None, self.item(at).parent_sub.clone())
        } else {
            match parent {
                Parent::None => {
                    let near = [left, right].into_iter().flatten();
                    let near = near.filter_map(|own| self.s(own).item()).next();
                    near.map_or((Parent::None, self.item(at).parent_sub.clone()), |near| {
                        (near.parent.clone(), near.parent_sub.clone())
                    })
                }
                Parent::Item(id) => {
                    let holder = self.struct_at(id)?;
                    let holder = self.s(holder).item().map(|item| &item.content);
                    let parent = match holder {
                        Some(Content::Type(parent)) => Parent::Type(*parent),
                        // What it was in is deleted, or was never a type.
                        _ => Parent::None,
                    };
                    (parent, self.item(at).parent_sub.clone())
                }
                parent => (parent, self.item(at).parent_sub.clone()),
            }
        };
        let item = self.item_mut(at);
        (item.parent, item.parent_sub) = (parent, sub);
        Ok(None)
    }

    /// Puts a struct in its place, without its first `offset`.
    pub(crate) fn integrate(&mut self, tx: usize, at: Ref, offset: u64) -> Result<()> {
        if offset > 0 {
            let own = self.s_mut(at);
            own.id.clock += offset;
            own.len -= offset;
        }
        let id = self.s(at).id;
        if self.s(at).item().is_none() {
            return self.append(at);
        }
        if offset > 0 {
            let left = self.clean_end(tx, Id { clock: id.clock - 1, ..id })?;
            let last = self.s(left).last_id();
            let item = self.item_mut(at);
            (item.left, item.origin) = (Some(left), Some(last));
            item.content = item.content.splice(offset)?;
        }
        let Parent::Type(parent) = self.item(at).parent else {
            self.s_mut(at).body = Body::Gc;
            return self.append(at);
        };
        self.place(at, parent)?;
        let (left, right) = (self.item(at).left, self.item(at).right);
        let sub = self.item(at).parent_sub.clone();
        if right.is_none()
            && let Some(sub) = &sub
        {
            self.names_mut(parent).set(sub.clone(), at);
            if let Some(left) = left {
                self.delete(tx, left);
            }
        }
        let len = self.s(at).len;
        let item = self.item(at);
        if sub.is_none() && item.countable && !item.deleted {
            self.t_mut(parent).len += len as i64;
        }
        self.append(at)?;
        self.integrate_content(tx, at, parent)?;
        self.changed(tx, parent, sub.clone());
        let holder = self.t(parent).item;
        let in_deleted = holder.is_some_and(|holder| self.s(holder).is_deleted());
        if in_deleted || (sub.is_some() && self.item(at).right.is_some()) {
            self.delete(tx, at);
        }
        Ok(())
    }

    fn first_of(&self, parent: TypeId, sub: Option<&Str>) -> Option<Ref> {
        let Some(sub) = sub else { return self.t(parent).start };
        let mut first = *self.names(parent).get(sub)?;
        while let Some(left) = self.item(first).left {
            first = left;
        }
        Some(first)
    }

    /// Finds the item's place among those put in at the same time elsewhere, and links it in.
    fn place(&mut self, at: Ref, parent: TypeId) -> Result<()> {
        let own = self.item(at);
        let (left, right, sub) = (own.left, own.right, own.parent_sub.clone());
        let beside = [left, right].into_iter().flatten();
        if beside.into_iter().any(|near| self.s(near).item().is_none()) {
            return Err(Error::missing("a neighbour"));
        }
        let moved = match left {
            None => right.is_none_or(|right| self.item(right).left.is_some()),
            Some(left) => self.item(left).right != right,
        };
        if moved {
            let (origin, right_origin) = (own.origin, own.right_origin);
            let client = self.s(at).id.client;
            let mut place = left;
            let mut other = match left {
                Some(left) => self.item(left).right,
                None => self.first_of(parent, sub.as_ref()),
            };
            let mut conflicting = HashSet::new();
            let mut before_origin = HashSet::new();
            while let Some(near) = other.filter(|_| other != right) {
                before_origin.insert(near);
                conflicting.insert(near);
                let item = self.item(near);
                if origin == item.origin {
                    if self.s(near).id.client < client {
                        place = Some(near);
                        conflicting.clear();
                    } else if right_origin == item.right_origin {
                        break;
                    }
                } else if let Some(theirs) = item.origin {
                    let theirs = self.struct_at(theirs)?;
                    if !before_origin.contains(&theirs) {
                        break;
                    }
                    if !conflicting.contains(&theirs) {
                        place = Some(near);
                        conflicting.clear();
                    }
                } else {
                    break;
                }
                other = item.right;
            }
            self.item_mut(at).left = place;
        }
        let next = match self.item(at).left {
            Some(left) => self.item_mut(left).right.replace(at),
            None => {
                let first = self.first_of(parent, sub.as_ref());
                if sub.is_none() {
                    self.t_mut(parent).start = Some(at);
                }
                first
            }
        };
        self.item_mut(at).right = next;
        if let Some(next) = next {
            self.item_mut(next).left = Some(at);
        }
        Ok(())
    }

    fn integrate_content(&mut self, tx: usize, at: Ref, parent: TypeId) -> Result<()> {
        let (id, len) = (self.s(at).id, self.s(at).len);
        match &mut self.item_mut(at).content {
            Content::Deleted(_) => {
                self.item_mut(at).deleted = true;
                self.transactions[tx].delete_set.add(id.client, id.clock, len);
            }
            Content::Format { .. } => {
                let parent = self.t_mut(parent);
                parent.markers = None;
                parent.has_formatting = true;
            }
            Content::Type(inner) => {
                let inner = *inner;
                self.item_mut(at).holds_type = true;
                self.integrate_type(inner, at)?;
            }
            _ => {}
        }
        Ok(())
    }

    /// Notes that a type changed, unless it is new itself.
    fn changed(&mut self, tx: usize, parent: TypeId, sub: Option<Str>) {
        let holder = self.t(parent).item.map(|holder| self.s(holder));
        let known = holder.is_none_or(|holder| {
            let before = self.transactions[tx].before.get(&holder.id.client).copied().unwrap_or(0);
            holder.id.clock < before && !holder.is_deleted()
        });
        if known {
            let subs = self.transactions[tx].changed.or_insert(parent, Vec::new);
            if !subs.contains(&sub) {
                subs.push(sub);
            }
        }
    }

    /// Deletes an item and what is in it. Not by calling itself: a page may be nested deeper than a
    /// stack is.
    pub(crate) fn delete(&mut self, tx: usize, at: Ref) {
        enum Work {
            Item(Ref),
            /// It may be joined to its neighbours now.
            Loose(Ref),
            /// What was in a type is gone.
            Emptied(TypeId),
        }
        let mut work = vec![Work::Item(at)];
        while let Some(next) = work.pop() {
            let at = match next {
                Work::Item(at) => at,
                Work::Loose(at) => {
                    self.transactions[tx].merge_structs.push(at);
                    continue;
                }
                Work::Emptied(inner) => {
                    self.transactions[tx].changed.remove(&inner);
                    continue;
                }
            };
            let (id, len) = (self.s(at).id, self.s(at).len);
            let Some(item) = self.s(at).item().filter(|item| !item.deleted) else { continue };
            let counted = item.countable && item.parent_sub.is_none();
            let sub = item.parent_sub.clone();
            let inner = if let Content::Type(inner) = item.content { Some(inner) } else { None };
            let Ok(parent) = item.parent_type() else { continue };
            if counted {
                self.t_mut(parent).len -= len as i64;
            }
            self.item_mut(at).deleted = true;
            self.transactions[tx].delete_set.add(id.client, id.clock, len);
            self.changed(tx, parent, sub);
            let Some(inner) = inner else { continue };
            work.push(Work::Emptied(inner));
            let first = work.len();
            for held in self.children_of(inner) {
                if !self.item(held).deleted {
                    work.push(Work::Item(held));
                    continue;
                }
                let id = self.s(held).id;
                let before = self.transactions[tx].before.get(&id.client).copied().unwrap_or(0);
                if id.clock < before {
                    work.push(Work::Loose(held));
                }
            }
            work[first..].reverse();
        }
    }

    /// The number of a struct nothing points at any more is free again. A type goes on pointing at the
    /// item it was in.
    pub(crate) fn let_go(&mut self, at: Ref) {
        if self.s(at).item().is_none_or(|item| !item.holds_type) {
            self.dead.push(at);
        }
    }

    /// The items in a type, and the last one of each of its names.
    fn children_of(&self, inner: TypeId) -> Vec<Ref> {
        let own = self.t(inner);
        let mut held = Vec::new();
        let mut next = own.start;
        while let Some(at) = next {
            held.push(at);
            next = self.item(at).right;
        }
        held.extend(self.names(inner).iter().map(|(_, at)| *at));
        held
    }

    /// Lets go of what a deleted item held. With `gone` nothing is left of the item but its length.
    pub(crate) fn collect(&mut self, at: Ref, gone: bool) -> Result<()> {
        let mut work = vec![(at, gone, false)];
        while let Some((at, gone, emptied)) = work.pop() {
            let Some(item) = self.s(at).item() else { continue };
            if !item.deleted {
                return Err(Error::missing("a deletion before the collection"));
            }
            if let (Content::Type(inner), false) = (&item.content, emptied) {
                let inner = *inner;
                work.push((at, gone, true));
                let from = work.len();
                let mut next = self.t(inner).start;
                while let Some(held) = next {
                    work.push((held, true, false));
                    next = self.item(held).right;
                }
                let lasts: Vec<Ref> = self.names(inner).iter().map(|(_, at)| *at).collect();
                for last in lasts {
                    let mut next = Some(last);
                    while let Some(held) = next {
                        work.push((held, true, false));
                        next = self.item(held).left;
                    }
                }
                work[from..].reverse();
                let own = self.t_mut(inner);
                own.start = None;
                own.map = Default::default();
                continue;
            }
            let (id, len) = (self.s(at).id, self.s(at).len);
            if gone {
                let index = self.index_at(id.client, id.clock)?;
                let made = self.add_struct(Struct { id, len, body: Body::Gc });
                self.of_mut(id.client)[index] = made;
                self.let_go(at);
            } else {
                self.item_mut(at).content = Content::Deleted(len);
            }
        }
        Ok(())
    }

    /// Joins `right` to `left`, which it follows, when they were written as one.
    pub(crate) fn merge(&mut self, left: Ref, right: Ref) -> bool {
        let more = self.s(right).len;
        match (&self.s(left).body, &self.s(right).body) {
            (Body::Gc, Body::Gc) => {
                self.s_mut(left).len += more;
                return true;
            }
            (Body::Item(a), Body::Item(b)) => {
                let follows = b.origin == Some(self.s(left).last_id())
                    && a.right == Some(right)
                    && a.right_origin == b.right_origin
                    && self.s(left).id.client == self.s(right).id.client
                    && self.s(left).end() == self.s(right).id.clock
                    && a.deleted == b.deleted
                    && a.redone.is_none()
                    && b.redone.is_none();
                if !follows {
                    return false;
                }
            }
            _ => return false,
        }
        let mut theirs = std::mem::replace(&mut self.item_mut(right).content, Content::Deleted(0));
        if !self.item_mut(left).content.merge(&mut theirs) {
            self.item_mut(right).content = theirs;
            return false;
        }
        let len = self.s(left).len;
        let (next, keep) = (self.item(right).right, self.item(right).keep);
        let own = self.item_mut(left);
        own.keep |= keep;
        own.right = next;
        let counted = !own.deleted && own.countable;
        if let Parent::Type(parent) = own.parent
            && let Some(markers) = &mut self.t_mut(parent).markers
        {
            for marker in markers.iter_mut().filter(|marker| marker.at == right) {
                marker.at = left;
                if counted {
                    marker.index -= len as i64;
                }
            }
        }
        if let Some(next) = next {
            self.item_mut(next).left = Some(left);
        }
        self.s_mut(left).len += more;
        true
    }
}
