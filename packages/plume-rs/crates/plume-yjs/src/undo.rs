//! `UndoManager`: takes back what one origin did, whatever others did since.

use std::collections::HashSet;

use plume_model::{Error, Result};

use crate::content::Content;
use crate::delete_set::DeleteSet;
use crate::doc::{Doc, Id, Ref, TypeId};
use crate::item::NewItem;
use crate::transaction::Origin;

#[derive(Debug)]
pub struct StackItem<M> {
    insertions: DeleteSet,
    deletions: DeleteSet,
    /// What the caller keeps with it, a selection say.
    pub meta: Option<M>,
}

type Filter = Box<dyn Fn(&Doc, Option<TypeId>) -> bool + Send>;

pub struct UndoManager<M> {
    pub scope: Vec<TypeId>,
    /// Every type is in scope.
    pub whole: bool,
    pub tracked: Vec<Origin>,
    /// The origin of what an undo changes.
    own: Origin,
    /// Whether an undo may delete an item, by the type it holds if it does.
    pub may_delete: Filter,
    /// Changes closer to each other than so many milliseconds are one step.
    pub capture_timeout: f64,
    pub ignore_remote_map_changes: bool,
    pub undo_stack: Vec<StackItem<M>>,
    pub redo_stack: Vec<StackItem<M>>,
    undoing: bool,
    redoing: bool,
    /// The one being taken back.
    pub current: Option<StackItem<M>>,
    /// When the last change was. Zero: the next one starts a step.
    pub last_change: f64,
}

impl<M> UndoManager<M> {
    pub fn new(scope: Vec<TypeId>, own: Origin, tracked: Vec<Origin>) -> UndoManager<M> {
        UndoManager {
            scope,
            whole: false,
            tracked: [tracked, vec![own]].concat(),
            own,
            may_delete: Box::new(|_, _| true),
            capture_timeout: 500.0,
            ignore_remote_map_changes: false,
            undo_stack: Vec::new(),
            redo_stack: Vec::new(),
            undoing: false,
            redoing: false,
            current: None,
            last_change: 0.0,
        }
    }

    pub fn is_busy(&self) -> bool {
        self.undoing || self.redoing
    }

    pub fn stop_capturing(&mut self) {
        self.last_change = 0.0;
    }

    fn has(&self, doc: &Doc, at: Ref) -> bool {
        self.whole || self.scope.iter().any(|scope| doc.is_parent_of(*scope, at))
    }

    /// To be called for every transaction before it is finished, with the time in milliseconds. The
    /// step it started, for the caller to keep something with; none when it went into the last one.
    pub fn after_transaction(
        &mut self,
        doc: &mut Doc,
        tx: usize,
        now: f64,
    ) -> Result<Option<&mut StackItem<M>>> {
        let parents = doc.changed_parents(tx);
        if doc.is_beside_history(tx)
            || !(self.whole || self.scope.iter().any(|scope| parents.contains(scope)))
            || !self.tracked.contains(&doc.origin(tx))
        {
            return Ok(None);
        }
        let (undoing, redoing) = (self.undoing, self.redoing);
        if undoing {
            self.stop_capturing();
        } else if !redoing {
            self.clear_redo(doc)?;
        }
        let transaction = &doc.transactions[tx];
        let mut insertions = DeleteSet::default();
        for (client, end) in transaction.after.iter() {
            let start = transaction.before.get(client).copied().unwrap_or(0);
            if *end > start {
                insertions.add(*client, start, end - start);
            }
        }
        let deletions = transaction.delete_set.clone();
        let stack = if undoing { &mut self.redo_stack } else { &mut self.undo_stack };
        let goes_on = self.last_change > 0.0
            && now - self.last_change < self.capture_timeout
            && !undoing
            && !redoing;
        let mut added = false;
        match stack.last_mut().filter(|_| goes_on) {
            Some(last) => {
                let two =
                    |own: &mut DeleteSet, more| DeleteSet::merge(&[std::mem::take(own), more]);
                last.deletions = two(&mut last.deletions, deletions.clone());
                last.insertions = two(&mut last.insertions, insertions);
            }
            None => {
                stack.push(StackItem { insertions, deletions: deletions.clone(), meta: None });
                added = true;
            }
        }
        if !undoing && !redoing {
            self.last_change = now;
        }
        self.keep_deleted(doc, tx, &deletions, true)?;
        let stack = if undoing { &mut self.redo_stack } else { &mut self.undo_stack };
        Ok(stack.last_mut().filter(|_| added))
    }

    fn keep_deleted(&self, doc: &mut Doc, tx: usize, set: &DeleteSet, keep: bool) -> Result<()> {
        doc.each_deleted(tx, set, &mut |doc, at| {
            if doc.s(at).item().is_some() && self.has(doc, at) {
                doc.keep(at, keep);
            }
            Ok(())
        })
    }

    fn clear_redo(&mut self, doc: &mut Doc) -> Result<()> {
        if self.redo_stack.is_empty() {
            return Ok(());
        }
        doc.transact_as(true, |doc, tx| {
            for item in std::mem::take(&mut self.redo_stack) {
                self.keep_deleted(doc, tx, &item.deletions, false)?;
            }
            Ok(())
        })
    }

    /// Takes back the last step that still changes something. When the document is observed the caller
    /// then goes through its transactions, and ends with `undone`.
    pub fn undo(&mut self, doc: &mut Doc) -> Result<()> {
        self.undoing = true;
        self.pop(doc, true)
    }

    pub fn redo(&mut self, doc: &mut Doc) -> Result<()> {
        self.redoing = true;
        self.pop(doc, false)
    }

    /// What was taken back, if anything was.
    pub fn undone(&mut self) -> Option<StackItem<M>> {
        (self.undoing, self.redoing) = (false, false);
        self.current.take()
    }

    fn pop(&mut self, doc: &mut Doc, undo: bool) -> Result<()> {
        doc.transact_from(self.own, true, |doc, tx| {
            while self.current.is_none() {
                let stack = if undo { &mut self.undo_stack } else { &mut self.redo_stack };
                let Some(item) = stack.pop() else { break };
                if self.take_back(doc, tx, &item)? {
                    self.current = Some(item);
                }
            }
            for id in doc.changed_types(tx) {
                if doc.changed_names(tx, id).1
                    && let Some(markers) = &mut doc.t_mut(id).markers
                {
                    markers.clear();
                }
            }
            Ok(())
        })
    }

    fn take_back(&mut self, doc: &mut Doc, tx: usize, step: &StackItem<M>) -> Result<bool> {
        let mut to_delete = Vec::new();
        doc.each_deleted(tx, &step.insertions, &mut |doc, at| {
            let mut at = at;
            if doc.s(at).item().is_some_and(|item| item.redone.is_some()) {
                let (found, diff) = doc.follow_redone(doc.s(at).id)?;
                at = found;
                if diff > 0 {
                    let id = doc.s(at).id;
                    at = doc.clean_start(tx, Id { clock: id.clock + diff, ..id })?;
                }
            }
            if !doc.s(at).is_deleted() && self.has(doc, at) {
                to_delete.push(at);
            }
            Ok(())
        })?;
        let mut to_redo: Vec<Ref> = Vec::new();
        doc.each_deleted(tx, &step.deletions, &mut |doc, at| {
            let id = doc.s(at).id;
            if doc.s(at).item().is_some()
                && self.has(doc, at)
                && !step.insertions.is_deleted(id.client, id.clock)
            {
                to_redo.push(at);
            }
            Ok(())
        })?;
        let known: HashSet<Ref> = to_redo.iter().copied().collect();
        let mut performed = false;
        for at in to_redo {
            performed |= self.redo_item(doc, tx, at, &known, &step.insertions)?.is_some();
        }
        // In reverse, so that children are deleted before what holds them, and the filter sees them gone.
        for at in to_delete.into_iter().rev() {
            let held = match doc.item(at).content {
                Content::Type(id) => Some(id),
                _ => None,
            };
            if (self.may_delete)(doc, held) {
                doc.delete(tx, at);
                performed = true;
            }
        }
        Ok(performed)
    }

    /// Puts a deleted item back as a new one: which one stands for it then, or none.
    fn redo_item(
        &self,
        doc: &mut Doc,
        tx: usize,
        at: Ref,
        known: &HashSet<Ref>,
        to_delete: &DeleteSet,
    ) -> Result<Option<Ref>> {
        if let Some(redone) = doc.item(at).redone {
            return doc.clean_start(tx, redone).map(Some);
        }
        let own_parent = doc.item(at).parent_type()?;
        let mut parent_item = doc.t(own_parent).item;
        if let Some(mut parent) = parent_item.filter(|parent| doc.s(*parent).is_deleted()) {
            if doc.item(parent).redone.is_none()
                && (!known.contains(&parent)
                    || self.redo_item(doc, tx, parent, known, to_delete)?.is_none())
            {
                return Ok(None);
            }
            while let Some(redone) = doc.item(parent).redone {
                parent = doc.clean_start(tx, redone)?;
            }
            parent_item = Some(parent);
        }
        let parent = match parent_item {
            None => own_parent,
            Some(item) => match doc.item(item).content {
                Content::Type(id) => id,
                _ => return Err(Error::missing("a type")),
            },
        };
        let held_by = |doc: &Doc, at: Ref| {
            doc.item(at).parent_type().ok().and_then(|parent| doc.t(parent).item)
        };
        let sub = doc.item(at).parent_sub.clone();
        let (left, right) = match &sub {
            None => {
                let mut beside = [None, None];
                for (side, start) in [(0, doc.item(at).left), (1, Some(at))] {
                    let mut next = start;
                    while let Some(own) = next {
                        let mut trace = Some(own);
                        while let Some(now) = trace.filter(|now| held_by(doc, *now) != parent_item)
                        {
                            trace = match doc.item(now).redone {
                                Some(redone) => Some(doc.clean_start(tx, redone)?),
                                None => None,
                            };
                        }
                        if trace.is_some() {
                            next = trace;
                            break;
                        }
                        next = if side == 0 { doc.item(own).left } else { doc.item(own).right };
                    }
                    beside[side] = next;
                }
                (beside[0], beside[1])
            }
            Some(name) => {
                let mut left = None;
                if doc.item(at).right.is_some() && !self.ignore_remote_map_changes {
                    let mut now = at;
                    while let Some(right) = doc.item(now).right {
                        let id = doc.s(right).id;
                        let by = |stack: &[StackItem<M>]| {
                            stack.iter().any(|own| own.deletions.is_deleted(id.client, id.clock))
                        };
                        if doc.item(right).redone.is_none()
                            && !to_delete.is_deleted(id.client, id.clock)
                            && !by(&self.undo_stack)
                            && !by(&self.redo_stack)
                        {
                            break;
                        }
                        now = right;
                        while let Some(redone) = doc.item(now).redone {
                            now = doc.clean_start(tx, redone)?;
                        }
                    }
                    if doc.item(now).right.is_some() {
                        return Ok(None);
                    }
                    left = Some(now);
                } else if let Some(last) = doc.names(parent).get(name) {
                    left = Some(*last);
                }
                if left.is_some_and(|left| held_by(doc, left) != parent_item) {
                    left = doc.names(parent).get(name).copied();
                }
                (left, None)
            }
        };
        let content = doc.copy_content(at);
        let next = doc.next_id();
        doc.item_mut(at).redone = Some(next);
        let new = NewItem { left, right, parent, parent_sub: sub, content };
        doc.insert_kept(tx, new).map(Some)
    }
}

impl Doc {
    /// `isParentOf`
    pub(crate) fn is_parent_of(&self, parent: TypeId, at: Ref) -> bool {
        let mut next = Some(at);
        while let Some(at) = next {
            let Ok(own) = self.item(at).parent_type() else { return false };
            if own == parent {
                return true;
            }
            next = self.t(own).item;
        }
        false
    }

    /// Whether a type is somewhere in another.
    pub fn is_within(&self, id: TypeId, parent: TypeId) -> bool {
        self.t(id).item.is_some_and(|at| self.is_parent_of(parent, at))
    }

    /// `keepItem`, up to the root.
    pub(crate) fn keep(&mut self, at: Ref, keep: bool) {
        let mut next = Some(at);
        while let Some(at) = next.filter(|at| self.item(*at).keep != keep) {
            self.item_mut(at).keep = keep;
            next = self.item(at).parent_type().ok().and_then(|parent| self.t(parent).item);
        }
    }

    /// The struct that stands for an id now that undos put things back, and how far in it.
    pub(crate) fn follow_redone(&self, id: Id) -> Result<(Ref, u64)> {
        let mut id = id;
        loop {
            let at = self.struct_at(id)?;
            let diff = id.clock - self.s(at).id.clock;
            match self.s(at).item().and_then(|item| item.redone) {
                Some(redone) => id = Id { clock: redone.clock + diff, ..redone },
                None => return Ok((at, diff)),
            }
        }
    }

    /// What an item holds, for another: of a type a new empty one.
    fn copy_content(&mut self, at: Ref) -> Content {
        match &self.item(at).content {
            Content::Type(id) => {
                let kind = self.kind(*id).clone();
                Content::Type(self.create(kind))
            }
            content => content.clone(),
        }
    }

    fn insert_kept(&mut self, tx: usize, new: NewItem) -> Result<Ref> {
        let made = self.make(new);
        self.keep(made, true);
        self.integrate(tx, made, 0)?;
        Ok(made)
    }
}
