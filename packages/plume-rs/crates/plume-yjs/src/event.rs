//! What a transaction changed, as an observer is told it. A transaction goes by its number, between
//! `next_transaction` and `finish_transaction`.

use plume_model::{Object, Result, Str, Value};

use crate::content::Content;
use crate::delete_set::DeleteSet;
use crate::doc::{Doc, Ref, TypeId};
use crate::list::Out;
use crate::ordered::OrderedMap;
use crate::text::{Attributes, Insert, alike, held, update};
use crate::transaction::Origin;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    Add,
    Update,
    Delete,
}

/// What happened to a name, and what was under it before.
#[derive(Clone, Debug)]
pub struct KeyChange {
    pub action: Action,
    pub old: Option<Out>,
}

/// One step of what changed in a list.
#[derive(Clone, Debug)]
pub enum Change {
    Insert(Vec<Out>),
    Retain(u64),
    Delete(u64),
    /// In a text, with the formats.
    Text(Insert, Option<Object>),
    Format(u64, Object),
}

/// One step of the way from a type down to another.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Step {
    Name(Str),
    Index(u64),
}

impl Doc {
    pub fn origin(&self, tx: usize) -> Origin {
        self.transactions[tx].origin
    }

    pub fn is_local(&self, tx: usize) -> bool {
        self.transactions[tx].local
    }

    pub fn is_beside_history(&self, tx: usize) -> bool {
        self.transactions[tx].beside_history
    }

    pub fn changed_types(&self, tx: usize) -> Vec<TypeId> {
        self.transactions[tx].changed.iter().map(|(id, _)| *id).collect()
    }

    /// The types something changed in or below.
    pub fn changed_parents(&self, tx: usize) -> Vec<TypeId> {
        self.transactions[tx].changed_parents.iter().map(|(id, _)| *id).collect()
    }

    /// The names that changed in a type, and whether its list did.
    pub fn changed_names(&self, tx: usize, id: TypeId) -> (Vec<Str>, bool) {
        let subs = self.transactions[tx].changed.get(&id).map_or(&[][..], Vec::as_slice);
        (subs.iter().flatten().cloned().collect(), subs.contains(&None))
    }

    /// The targets of the events a deep observer of `id` gets, those nearest to it first. None when it
    /// gets no call.
    pub fn deep_events(&self, tx: usize, id: TypeId) -> Vec<TypeId> {
        if self.is_gone(id) {
            return Vec::new();
        }
        let found = self.transactions[tx].changed_parents.get(&id).cloned().unwrap_or_default();
        let mut found: Vec<TypeId> = found.into_iter().filter(|own| !self.is_gone(*own)).collect();
        found.sort_by_cached_key(|own| self.path(id, *own).len());
        found
    }

    /// The types in what a transaction deleted.
    pub fn deleted_types(&mut self, tx: usize) -> Result<Vec<TypeId>> {
        let set = self.transactions[tx].delete_set.clone();
        let mut found = Vec::new();
        self.each_deleted(tx, &set, &mut |doc, at| {
            if let Some(Content::Type(id)) = doc.s(at).item().map(|item| &item.content) {
                found.push(*id);
            }
            Ok(())
        })?;
        Ok(found)
    }

    /// `iterateDeletedStructs`
    pub(crate) fn each_deleted(
        &mut self,
        tx: usize,
        set: &DeleteSet,
        each: &mut dyn FnMut(&mut Doc, Ref) -> Result<()>,
    ) -> Result<()> {
        for (client, items) in set.clients.iter() {
            let state = self.state_of(*client);
            for deleted in items.iter().take_while(|deleted| deleted.clock < state) {
                self.each_struct(tx, *client, deleted.clock, deleted.len, each)?;
            }
        }
        Ok(())
    }

    /// The way from `from` down to a type in it.
    pub fn path(&self, from: TypeId, to: TypeId) -> Vec<Step> {
        let mut path = Vec::new();
        let mut own = to;
        while own != from
            && let Some(item) = self.t(own).item
            && let Ok(parent) = self.item(item).parent_type()
        {
            path.push(match &self.item(item).parent_sub {
                Some(name) => Step::Name(name.clone()),
                None => {
                    let mut index = 0;
                    let mut next = self.t(parent).start;
                    while let Some(at) = next.filter(|at| *at != item) {
                        index += if self.counts(at) { self.s(at).len } else { 0 };
                        next = self.item(at).right;
                    }
                    Step::Index(index)
                }
            });
            own = parent;
        }
        path.reverse();
        path
    }

    fn adds(&self, tx: usize, at: Ref) -> bool {
        let id = self.s(at).id;
        id.clock >= self.transactions[tx].before.get(&id.client).copied().unwrap_or(0)
    }

    fn deletes(&self, tx: usize, at: Ref) -> bool {
        let id = self.s(at).id;
        self.transactions[tx].delete_set.is_deleted(id.client, id.clock)
    }

    /// `event.keys`
    pub fn event_keys(&self, tx: usize, target: TypeId) -> OrderedMap<Str, KeyChange> {
        let mut keys = OrderedMap::default();
        for name in self.changed_names(tx, target).0 {
            let Some(at) = self.names(target).get(&name).copied() else { continue };
            let last = |at: Ref| self.item(at).content.last();
            let (added, deleted) = (self.adds(tx, at), self.deletes(tx, at));
            let change = if added {
                let mut before = self.item(at).left;
                while let Some(own) = before.filter(|own| self.adds(tx, *own)) {
                    before = self.item(own).left;
                }
                let before = before.filter(|own| self.deletes(tx, *own));
                match (deleted, before) {
                    (true, None) => continue,
                    (true, Some(own)) => KeyChange { action: Action::Delete, old: last(own) },
                    (false, Some(own)) => KeyChange { action: Action::Update, old: last(own) },
                    (false, None) => KeyChange { action: Action::Add, old: None },
                }
            } else if deleted {
                KeyChange { action: Action::Delete, old: last(at) }
            } else {
                continue;
            };
            keys.set(name, change);
        }
        keys
    }

    /// `event.delta`. In a text this takes away formats that say nothing, as Yjs's does.
    pub fn event_delta(&mut self, tx: usize, target: TypeId) -> Result<Vec<Change>> {
        if self.kind(target).is_text() {
            return self.transact_as(true, |doc, now| Ok(doc.text_delta(tx, now, target)));
        }
        let mut delta = Vec::new();
        if !self.changed_names(tx, target).1 {
            return Ok(delta);
        }
        let mut next = self.t(target).start;
        while let Some(at) = next {
            let item = self.item(at);
            let len = self.s(at).len;
            next = item.right;
            if item.deleted {
                if self.deletes(tx, at) && !self.adds(tx, at) {
                    match delta.last_mut() {
                        Some(Change::Delete(count)) => *count += len,
                        _ => delta.push(Change::Delete(len)),
                    }
                }
            } else if self.adds(tx, at) {
                let content = item.content.all();
                match delta.last_mut() {
                    Some(Change::Insert(held)) => held.extend(content),
                    _ => delta.push(Change::Insert(content)),
                }
            } else {
                match delta.last_mut() {
                    Some(Change::Retain(count)) => *count += len,
                    _ => delta.push(Change::Retain(len)),
                }
            }
        }
        if let Some(Change::Retain(_)) = delta.last() {
            delta.pop();
        }
        Ok(delta)
    }

    fn text_delta(&mut self, tx: usize, now: usize, target: TypeId) -> Vec<Change> {
        let mut run = Run::default();
        let mut old = Attributes::default();
        let mut next = self.t(target).start;
        while let Some(at) = next {
            let (added, deleted) = (self.adds(tx, at), self.deletes(tx, at));
            let len = self.s(at).len;
            let gone = self.item(at).deleted;
            let insert = match &self.item(at).content {
                Content::Type(id) => Some(Insert::Type(*id)),
                Content::Embed(value) => Some(Insert::Embed(value.clone())),
                Content::String(text) => Some(Insert::Text(text.clone().into())),
                Content::Format { key, value } => {
                    let (key, value) = (key.clone(), value.clone());
                    let current = held(&run.current, &key);
                    if added {
                        if !deleted {
                            if !alike(&current, &value) {
                                run.end_retain();
                                if alike(&value, &held(&old, &key)) {
                                    run.attributes.remove(&key);
                                } else {
                                    run.attributes.set(key.clone(), value.clone());
                                }
                            } else if !matches!(value, Value::Null) {
                                self.delete(now, at);
                            }
                        }
                    } else if deleted {
                        old.set(key.clone(), value.clone());
                        if !alike(&current, &value) {
                            run.end_retain();
                            run.attributes.set(key.clone(), current);
                        }
                    } else if !gone {
                        old.set(key.clone(), value.clone());
                        if let Some(own) = run.attributes.get(&key).cloned() {
                            if !alike(&own, &value) {
                                run.end_retain();
                                if matches!(value, Value::Null) {
                                    run.attributes.remove(&key);
                                } else {
                                    run.attributes.set(key.clone(), value.clone());
                                }
                            } else if !matches!(own, Value::Null) {
                                self.delete(now, at);
                            }
                        }
                    }
                    if !self.item(at).deleted {
                        if matches!(run.kind, Kind::Insert) {
                            run.end();
                        }
                        update(&mut run.current, &key, &value);
                    }
                    None
                }
                _ => None,
            };
            if let Some(insert) = insert {
                if added {
                    if !deleted {
                        run.insert(insert);
                    }
                } else if deleted {
                    run.go_on(Kind::Delete, len);
                } else if !gone {
                    run.go_on(Kind::Retain, len);
                }
            }
            next = self.item(at).right;
        }
        run.end();
        while let Some(Change::Retain(_)) = run.delta.last() {
            run.delta.pop();
        }
        run.delta
    }
}

#[derive(Default, PartialEq, Clone, Copy)]
enum Kind {
    #[default]
    None,
    Insert,
    Retain,
    Delete,
}

/// The step of a text's delta that is being put together.
#[derive(Default)]
struct Run {
    kind: Kind,
    text: Vec<u16>,
    count: u64,
    /// The formats where the walk is, and what a kept piece's changed to.
    current: Attributes,
    attributes: Attributes,
    delta: Vec<Change>,
}

fn object(attributes: &Attributes, nulls: bool) -> Object {
    let held = attributes.iter().filter(|(_, value)| nulls || !matches!(value, Value::Null));
    Object::from_entries(held.map(|(key, value)| (key.clone(), value.clone())).collect())
}

impl Run {
    fn end(&mut self) {
        let count = std::mem::take(&mut self.count);
        let text = std::mem::take(&mut self.text);
        match std::mem::take(&mut self.kind) {
            Kind::Delete if count > 0 => self.delta.push(Change::Delete(count)),
            Kind::Retain if count > 0 && self.attributes.is_empty() => {
                self.delta.push(Change::Retain(count));
            }
            Kind::Retain if count > 0 => {
                self.delta.push(Change::Format(count, object(&self.attributes, true)));
            }
            Kind::Insert if !text.is_empty() => self.put(Insert::Text(text.into())),
            _ => {}
        }
    }

    fn put(&mut self, insert: Insert) {
        let own = (!self.current.is_empty()).then(|| object(&self.current, false));
        self.delta.push(Change::Text(insert, own));
    }

    fn end_retain(&mut self) {
        if self.kind == Kind::Retain {
            self.end();
        }
    }

    fn go_on(&mut self, kind: Kind, len: u64) {
        if self.kind != kind {
            self.end();
            self.kind = kind;
        }
        self.count += len;
    }

    fn insert(&mut self, insert: Insert) {
        if let Insert::Text(text) = &insert {
            if self.kind != Kind::Insert {
                self.end();
                self.kind = Kind::Insert;
            }
            self.text.extend_from_slice(text);
        } else {
            self.end();
            // Yjs tells of no embed that is a number or an empty text.
            let told = match &insert {
                Insert::Embed(Value::Number(_) | Value::Bool(_)) => false,
                Insert::Embed(Value::Str(text)) => !text.is_empty(),
                _ => true,
            };
            if told {
                self.put(insert);
            }
        }
    }
}
