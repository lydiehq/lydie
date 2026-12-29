//! Decorations kept in document positions, mapped through every transaction, and cut into the
//! pieces each block holds. Only the entries a change can have moved within their blocks are cut
//! again, so a block without a changed decoration keeps its list.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use plume_model::{Attrs, Result, Str};
use plume_transform::{Mappable, Mapping, StepMap};

use crate::types::{Decorated, Decoration, Key};
use crate::util::no_attrs;

/// On a transaction that puts in again what it did not change, as an undo on a shared page does with all of a list:
/// what is drawn over that stays where it is.
pub const REREAD: &str = "reread";

/// What a host sets, in ProseMirror positions. `from == to` is a caret.
#[derive(Clone, Debug)]
pub struct DecorationSpec {
    pub id: Str,
    pub kind: Str,
    pub from: i64,
    pub to: i64,
    pub attrs: Option<Attrs>,
}

/// A piece of a range in one block.
pub struct Piece {
    pub key: Key,
    pub from: i64,
    pub to: i64,
}

struct Entry {
    group: Str,
    spec: DecorationSpec,
    from: i64,
    to: i64,
    /// Blocks that hold a piece of it.
    keys: Vec<Key>,
    dead: bool,
    pending: bool,
}

type Id = u64;

#[derive(Default)]
pub struct Decorations {
    entries: HashMap<Id, Entry>,
    next: Id,
    groups: Vec<(Str, Vec<Id>)>,
    pieces: HashMap<Key, Vec<(Id, Decoration)>>,
    lists: HashMap<Key, Arc<Vec<Decoration>>>,
    /// Added, dropped, or moved otherwise than the text around, since the last sync.
    pending: Vec<Id>,
}

pub type Cut<'a> = dyn FnMut(i64, i64) -> Result<Vec<Piece>> + 'a;

impl Decorations {
    pub fn idle(&self) -> bool {
        self.groups.is_empty() && self.pending.is_empty()
    }

    pub fn list(&self, key: Key) -> Decorated {
        if self.lists.is_empty() { None } else { self.lists.get(&key).cloned() }
    }

    pub fn group(&self, group: &str) -> Option<Vec<DecorationSpec>> {
        let (_, ids) = self.groups.iter().find(|(own, _)| own.is(group))?;
        let entries = ids.iter().filter_map(|id| self.entries.get(id));
        Some(entries.map(|e| DecorationSpec { from: e.from, to: e.to, ..e.spec.clone() }).collect())
    }

    pub fn set(&mut self, group: &Str, specs: Vec<DecorationSpec>) {
        let at = self.groups.iter().position(|(own, _)| own == group);
        for id in at.map(|at| std::mem::take(&mut self.groups[at].1)).unwrap_or_default() {
            self.drop_entry(id);
        }
        let mut ids = Vec::with_capacity(specs.len());
        for spec in specs {
            let (from, to) = (spec.from.min(spec.to), spec.from.max(spec.to));
            let group = group.clone();
            let entry =
                Entry { group, spec, from, to, keys: Vec::new(), dead: false, pending: true };
            self.entries.insert(self.next, entry);
            self.pending.push(self.next);
            ids.push(self.next);
            self.next += 1;
        }
        match at {
            Some(at) if ids.is_empty() => {
                self.groups.remove(at);
            }
            Some(at) => self.groups[at].1 = ids,
            None if ids.is_empty() => {}
            None => self.groups.push((group.clone(), ids)),
        }
    }

    fn drop_entry(&mut self, id: Id) {
        if let Some(entry) = self.entries.get_mut(&id) {
            entry.dead = true;
            if !std::mem::replace(&mut entry.pending, true) {
                self.pending.push(id);
            }
        }
    }

    /// Text typed at either edge stays outside a range; a caret stays before it.
    pub fn map(&mut self, mapping: &Mapping) {
        mapping.maps().iter().for_each(|map| self.map_through(map));
    }

    fn map_through(&mut self, map: &StepMap) {
        let (mut first, mut last) = (i64::MAX, i64::MIN);
        map.for_each(|from, to, _, _| (first, last) = (first.min(from), last.max(to)));
        if first > last {
            return;
        }
        let mut dropped = Vec::new();
        for (_, ids) in &mut self.groups {
            ids.retain(|id| {
                let Some(entry) = self.entries.get_mut(id) else { return false };
                let near = entry.from <= last && entry.to >= first;
                if entry.from == entry.to {
                    entry.from = map.map(entry.from, -1);
                    entry.to = entry.from;
                } else {
                    let (from, to) = (map.map(entry.from, 1), map.map(entry.to, -1));
                    if from >= to {
                        dropped.push(*id);
                        return false;
                    }
                    (entry.from, entry.to) = (from, to);
                }
                // Its line may be put in again as it was, and it is not in it any more.
                if near && !std::mem::replace(&mut entry.pending, true) {
                    self.pending.push(*id);
                }
                true
            });
        }
        self.groups.retain(|(_, ids)| !ids.is_empty());
        for id in dropped {
            self.drop_entry(id);
        }
    }

    /// Cuts again what was added or dropped, what lies in `region` (the part of the document that changed), and what
    /// was drawn in the blocks that were there (`was`): a change may have moved that out of them. Returns the keys
    /// whose list changed.
    pub fn sync(
        &mut self,
        region: Option<(i64, i64)>,
        cut: &mut Cut,
        was: &[Key],
    ) -> Result<Vec<Key>> {
        let pending = std::mem::take(&mut self.pending);
        let mut held: HashSet<Id> = HashSet::new();
        let mut all = Vec::new();
        let drawn = was.iter().filter_map(|key| self.pieces.get(key)).flatten().map(|(id, _)| *id);
        for id in pending.into_iter().chain(drawn) {
            if held.insert(id) {
                all.push(id);
            }
        }
        if let Some((from, to)) = region {
            for id in self.groups.iter().flat_map(|(_, ids)| ids) {
                let near = |e: &Entry| e.from <= to && e.to >= from;
                if self.entries.get(id).is_some_and(near) && held.insert(*id) {
                    all.push(*id);
                }
            }
        }
        let mut dirty = Vec::new();
        let mut seen = HashSet::new();
        let mut touch = |key: Key| {
            if seen.insert(key) {
                dirty.push(key);
            }
        };
        for id in all {
            let Some(entry) = self.entries.get_mut(&id) else { continue };
            entry.pending = false;
            for key in std::mem::take(&mut entry.keys) {
                if let Some(held) = self.pieces.get_mut(&key) {
                    held.retain(|(own, _)| *own != id);
                }
                touch(key);
            }
            if entry.dead {
                self.entries.remove(&id);
                continue;
            }
            for Piece { key, from, to } in cut(entry.from, entry.to)? {
                let held = self.pieces.entry(key).or_default();
                let piece = Decoration {
                    id: entry.spec.id.clone(),
                    group: entry.group.clone(),
                    kind: entry.spec.kind.clone(),
                    attrs: entry.spec.attrs.clone().unwrap_or_else(|| no_attrs().clone()),
                    from,
                    to,
                };
                match held.iter_mut().find(|(own, _)| *own == id) {
                    Some((_, own)) => *own = piece,
                    None => held.push((id, piece)),
                }
                entry.keys.push(key);
                touch(key);
            }
        }
        let mut changed = Vec::new();
        for key in dirty {
            let next = self.pieces.get(&key).filter(|held| !held.is_empty()).map(|held| {
                let mut list: Vec<_> = held.iter().map(|(_, piece)| piece.clone()).collect();
                list.sort_by(order);
                list
            });
            if next.is_none() {
                self.pieces.remove(&key);
            }
            let same = match (self.lists.get(&key), &next) {
                (None, None) => true,
                (Some(old), Some(next)) => same_pieces(old, next),
                _ => false,
            };
            if same {
                continue;
            }
            match next {
                Some(next) => self.lists.insert(key, Arc::new(next)),
                None => self.lists.remove(&key),
            };
            changed.push(key);
        }
        Ok(changed)
    }
}

pub fn order(a: &Decoration, b: &Decoration) -> Ordering {
    (a.from, a.to).cmp(&(b.from, b.to)).then_with(|| (&a.group, &a.id).cmp(&(&b.group, &b.id)))
}

fn same_pieces(a: &[Decoration], b: &[Decoration]) -> bool {
    a.len() == b.len()
        && a.iter().zip(b).all(|(a, b)| {
            (a.from, a.to) == (b.from, b.to)
                && (&a.id, &a.group, &a.kind) == (&b.id, &b.group, &b.kind)
                && Arc::ptr_eq(&a.attrs, &b.attrs)
        })
}

/// Moves a block's pieces the way the engine maps them through an edit the view made itself: a
/// deletion, then an insertion, as the session applies it.
pub fn map_pieces(pieces: &[Decoration], from: i64, to: i64, length: i64) -> Vec<Decoration> {
    let map = |at: i64, assoc: i64| {
        let deleted = if at <= from {
            at
        } else if at >= to {
            at - (to - from)
        } else {
            from
        };
        match deleted.cmp(&from) {
            Ordering::Less => deleted,
            Ordering::Greater => deleted + length,
            Ordering::Equal => {
                if assoc < 0 {
                    from
                } else {
                    from + length
                }
            }
        }
    };
    let mut out = Vec::new();
    for piece in pieces {
        let (start, end) = if piece.from == piece.to {
            let at = map(piece.from, -1);
            (at, at)
        } else {
            (map(piece.from, 1), map(piece.to, -1))
        };
        if piece.from == piece.to || end > start {
            out.push(Decoration { from: start, to: end, ..piece.clone() });
        }
    }
    out.sort_by(order);
    out
}
