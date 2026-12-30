//! Changes that belong together, and what is tidied up after them.

use plume_model::{Result, Str};

use crate::content::Content;
use crate::delete_set::DeleteSet;
use crate::doc::{Doc, Ref, TypeId};
use crate::encoding::Encoder;
use crate::ordered::OrderedMap;

/// Who a change comes from, by a number of the caller's own.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Origin(pub u32);

impl Origin {
    pub const NONE: Origin = Origin(0);
}

#[derive(Debug)]
pub(crate) struct Transaction {
    pub origin: Origin,
    /// Not for an undo to take back (the binding's `addToHistory`).
    pub beside_history: bool,
    /// The types a change was in, each with those that changed below it (`changedParentTypes`).
    pub changed_parents: OrderedMap<TypeId, Vec<TypeId>>,
    pub delete_set: DeleteSet,
    /// Each client's next clock before and after.
    pub before: OrderedMap<u64, u64>,
    pub after: OrderedMap<u64, u64>,
    /// The types that changed, and in each the names that did, none for its list.
    pub changed: OrderedMap<TypeId, Vec<Option<Str>>>,
    /// Structs that may be joined to their neighbours.
    pub merge_structs: Vec<Ref>,
    pub local: bool,
    pub needs_cleanup: bool,
}

impl Doc {
    /// Runs changes as one. Inside another they are part of that.
    pub fn transact<T>(&mut self, run: impl FnOnce(&mut Doc) -> Result<T>) -> Result<T> {
        self.transact_as(true, |doc, _| run(doc))
    }

    /// `transact` with an origin. Inside another it is that one's.
    pub fn transact_by<T>(
        &mut self,
        origin: Origin,
        run: impl FnOnce(&mut Doc) -> Result<T>,
    ) -> Result<T> {
        self.transact_from(origin, true, |doc, _| run(doc))
    }

    /// Keeps the changes made in the transaction going on out of an undo manager.
    pub fn keep_from_history(&mut self) {
        if let Some(current) = self.current {
            self.transactions[current].beside_history = true;
        }
    }

    pub(crate) fn transact_as<T>(
        &mut self,
        local: bool,
        run: impl FnOnce(&mut Doc, usize) -> Result<T>,
    ) -> Result<T> {
        self.transact_from(Origin::NONE, local, run)
    }

    pub(crate) fn transact_from<T>(
        &mut self,
        origin: Origin,
        local: bool,
        run: impl FnOnce(&mut Doc, usize) -> Result<T>,
    ) -> Result<T> {
        if let Some(current) = self.current {
            return run(self, current);
        }
        let current = self.begin(origin, local);
        let result = run(self, current);
        self.end()?;
        result
    }

    /// `transact` in two halves, for a caller that cannot put what it does in a closure: false inside
    /// another, which then is not this one's to end.
    pub fn start(&mut self, origin: Origin) -> bool {
        let free = self.current.is_none();
        if free {
            self.begin(origin, true);
        }
        free
    }

    fn begin(&mut self, origin: Origin, local: bool) -> usize {
        let current = self.transactions.len();
        self.transactions.push(Transaction {
            origin,
            beside_history: false,
            changed_parents: OrderedMap::default(),
            delete_set: DeleteSet::default(),
            before: self.state_vector(),
            after: OrderedMap::default(),
            changed: OrderedMap::default(),
            merge_structs: Vec::new(),
            local,
            needs_cleanup: false,
        });
        self.current = Some(current);
        current
    }

    pub fn end(&mut self) -> Result<()> {
        let current = self.current.take();
        if current == Some(0) && !self.observed {
            let mut done = Ok(());
            while let Some(tx) = self.next_transaction() {
                done = done.and(self.finish_transaction(tx));
            }
            done?;
        }
        Ok(())
    }

    /// From here on a transaction is only cleaned up when asked: after each `transact` that is not
    /// inside another, `next_transaction` gives what changed, and `finish_transaction` goes on, until
    /// there is none. Changes made in between are transactions of their own that come after.
    pub fn observe(&mut self) {
        self.observed = true;
    }

    /// Whether a transaction is going on or waits to be finished.
    pub fn is_busy(&self) -> bool {
        !self.transactions.is_empty()
    }

    /// The next transaction whose changes can be looked at, by its number.
    pub fn next_transaction(&mut self) -> Option<usize> {
        let tx = self.finished;
        if tx < self.transactions.len() {
            self.tell_changes(tx);
            return Some(tx);
        }
        self.finished = 0;
        self.transactions.clear();
        let dead = std::mem::take(&mut self.dead);
        for at in &dead {
            self.s_mut(*at).body = crate::doc::Body::Gc;
        }
        self.free.extend(dead);
        None
    }

    fn tell_changes(&mut self, tx: usize) {
        self.transactions[tx].delete_set.sort_and_merge();
        self.transactions[tx].after = self.state_vector();
        let changed: Vec<TypeId> =
            self.transactions[tx].changed.iter().map(|(id, _)| *id).collect();
        let local = self.transactions[tx].local;
        for id in changed {
            if self.is_gone(id) {
                continue;
            }
            self.tell_parents(tx, id);
            if local {
                continue;
            }
            let own = self.t_mut(id);
            if let Some(markers) = &mut own.markers {
                markers.clear();
            }
            if own.kind.is_text() && own.has_formatting {
                self.transactions[tx].needs_cleanup = true;
            }
        }
    }

    /// `callTypeObservers`
    fn tell_parents(&mut self, tx: usize, target: TypeId) {
        let mut own = Some(target);
        while let Some(id) = own {
            self.transactions[tx].changed_parents.or_insert(id, Vec::new).push(target);
            own = self.parent(id);
        }
    }

    pub fn finish_transaction(&mut self, tx: usize) -> Result<()> {
        self.finished = tx + 1;
        let local = self.transactions[tx].local;
        let tidied = match self.transactions[tx].needs_cleanup {
            true => self.clean_up_formatting(tx),
            false => Ok(()),
        };
        let set = self.transactions[tx].delete_set.clone();
        if self.gc {
            self.collect_deleted(&set)?;
        }
        self.merge_deleted(&set)?;
        let after: Vec<(u64, u64)> =
            self.transactions[tx].after.iter().map(|(client, clock)| (*client, *clock)).collect();
        for (client, clock) in &after {
            let before = self.transactions[tx].before.get(client).copied().unwrap_or(0);
            if before == *clock {
                continue;
            }
            let first = self.index_at(*client, before)?.max(1);
            let mut at = self.of(*client).len() as i64 - 1;
            while at >= first as i64 {
                at -= 1 + self.merge_with_lefts(*client, at as usize) as i64;
            }
        }
        for at in std::mem::take(&mut self.transactions[tx].merge_structs).into_iter().rev() {
            let id = self.s(at).id;
            let index = self.index_at(id.client, id.clock)?;
            if index + 1 < self.of(id.client).len()
                && self.merge_with_lefts(id.client, index + 1) > 1
            {
                continue;
            }
            if index > 0 {
                self.merge_with_lefts(id.client, index);
            }
        }
        let own = self.client_id;
        let transaction = &self.transactions[tx];
        if !local && transaction.after.get(&own) != transaction.before.get(&own) {
            self.change_client();
        }
        if self.updates.is_some()
            && let Some(update) = self.update_of(tx)?
        {
            self.updates.get_or_insert_default().push((update, local));
        }
        tidied
    }

    fn update_of(&mut self, tx: usize) -> Result<Option<Vec<u8>>> {
        let own = &mut self.transactions[tx];
        let news = own.after.iter().any(|(client, clock)| own.before.get(client) != Some(clock));
        if own.delete_set.clients.is_empty() && !news {
            return Ok(None);
        }
        own.delete_set.sort_and_merge();
        let mut to = Encoder::default();
        let own = &self.transactions[tx];
        self.write_structs_since(&mut to, &own.before)?;
        own.delete_set.write(&mut to);
        Ok(Some(to.out))
    }

    /// Joins the struct at `pos` and those before it for as long as they go together: how many it
    /// swallowed.
    fn merge_with_lefts(&mut self, client: u64, pos: usize) -> usize {
        let mut at = pos;
        while at > 0 {
            let (left, right) = (self.of(client)[at - 1], self.of(client)[at]);
            if self.s(left).is_deleted() != self.s(right).is_deleted() || !self.merge(left, right) {
                break;
            }
            if let Some(item) = self.s(right).item()
                && let (Some(sub), Ok(parent)) = (item.parent_sub.clone(), item.parent_type())
                && self.names(parent).get(&sub) == Some(&right)
            {
                self.names_mut(parent).set(sub, left);
            }
            self.let_go(right);
            at -= 1;
        }
        self.of_mut(client).drain(at + 1..=pos);
        pos - at
    }

    fn collect_deleted(&mut self, set: &DeleteSet) -> Result<()> {
        for (client, items) in set.clients.iter() {
            for deleted in items.iter().rev() {
                let mut index = self.index_at(*client, deleted.clock)?;
                while let Some(at) = self.of(*client).get(index).copied() {
                    if self.s(at).id.clock >= deleted.clock + deleted.len {
                        break;
                    }
                    if self.s(at).item().is_some_and(|item| item.deleted && !item.keep) {
                        self.collect(at, false)?;
                    }
                    index += 1;
                }
            }
        }
        Ok(())
    }

    fn merge_deleted(&mut self, set: &DeleteSet) -> Result<()> {
        for (client, items) in set.clients.iter() {
            for deleted in items.iter().rev() {
                let last = self.index_at(*client, deleted.clock + deleted.len - 1)?;
                let mut at = (last + 1).min(self.of(*client).len() - 1);
                while at > 0 && self.s(self.of(*client)[at]).id.clock >= deleted.clock {
                    at = at.saturating_sub(1 + self.merge_with_lefts(*client, at));
                }
            }
        }
        Ok(())
    }

    /// Calls `each` with every struct from `clock` on for `len`, split at both ends.
    pub(crate) fn each_struct(
        &mut self,
        tx: usize,
        client: u64,
        clock: u64,
        len: u64,
        each: &mut dyn FnMut(&mut Doc, Ref) -> Result<()>,
    ) -> Result<()> {
        if len == 0 {
            return Ok(());
        }
        let end = clock + len;
        let mut index = self.clean_start_index(tx, client, clock)?;
        loop {
            let at = self.of(client)[index];
            index += 1;
            if end < self.s(at).end() {
                self.clean_start_index(tx, client, end)?;
            }
            each(self, at)?;
            let next = self.of(client).get(index);
            if next.is_none_or(|next| self.s(*next).id.clock >= end) {
                return Ok(());
            }
        }
    }

    /// yText's: formatting that several people changed at once says some things twice.
    fn clean_up_formatting(&mut self, tx: usize) -> Result<()> {
        let mut whole: Vec<TypeId> = Vec::new();
        let format_parent = |doc: &Doc, at: Ref| {
            let item = doc.s(at).item()?;
            let is_format = matches!(item.content, Content::Format { .. });
            Some((item.deleted, is_format, item.parent_type().ok()?))
        };
        let after: Vec<(u64, u64)> =
            self.transactions[tx].after.iter().map(|(client, clock)| (*client, *clock)).collect();
        for (client, clock) in after {
            let before = self.transactions[tx].before.get(&client).copied().unwrap_or(0);
            if clock == before {
                continue;
            }
            // The length is the clock after, as Yjs has it: past the end is no harm.
            self.each_struct(tx, client, before, clock, &mut |doc, at| {
                if let Some((false, true, parent)) = format_parent(doc, at)
                    && !whole.contains(&parent)
                {
                    whole.push(parent);
                }
                Ok(())
            })?;
        }
        self.transact_as(true, |doc, now| {
            let set = doc.transactions[tx].delete_set.clone();
            for (client, items) in set.clients.iter() {
                let state = doc.state_of(*client);
                for deleted in items.iter().take_while(|deleted| deleted.clock < state) {
                    doc.each_struct(tx, *client, deleted.clock, deleted.len, &mut |doc, at| {
                        let Some((_, is_format, parent)) = format_parent(doc, at) else {
                            return Ok(());
                        };
                        if !doc.t(parent).has_formatting || whole.contains(&parent) {
                            return Ok(());
                        }
                        if is_format {
                            whole.push(parent);
                        } else {
                            doc.clean_up_gap_alone(now, at);
                        }
                        Ok(())
                    })?;
                }
            }
            for parent in whole {
                doc.clean_up_text(now, parent);
            }
            Ok(())
        })
    }
}
