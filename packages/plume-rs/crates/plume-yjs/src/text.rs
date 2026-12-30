//! Text with formatting (`YText`): marks are items of their own, on where a format begins and off where it
//! ends.

use std::sync::Arc;

use plume_model::{Error, Object, Result, Str, Value};

use crate::content::Content;
use crate::doc::{Doc, Id, Ref, TypeId};
use crate::item::NewItem;
use crate::list::New;
use crate::ordered::OrderedMap;

#[derive(Clone, Debug)]
pub enum Insert {
    Text(Str),
    Embed(Value),
    Type(TypeId),
}

#[derive(Clone, Debug)]
pub enum DeltaOp {
    Insert(Insert, Option<Object>),
    Retain(u64, Option<Object>),
    Delete(u64),
}

/// A piece of a text and its formatting.
#[derive(Clone, Debug)]
pub struct Delta {
    pub insert: Insert,
    pub attributes: Option<Object>,
}

/// One thing in a type's list.
#[derive(Clone, Debug)]
pub enum Held {
    Type(TypeId),
    Text(Vec<u16>),
    Format(Str, Value),
    Other,
}

/// A change to a text that is not in the document yet.
#[derive(Debug)]
pub(crate) enum Pending {
    Delta(Vec<DeltaOp>),
    Insert(u64, Insert, Option<Object>),
    Delete(u64, u64),
    Format(u64, u64, Object),
    Set(Str, New),
    Unset(Str),
}

pub(crate) type Attributes = OrderedMap<Str, Value>;

/// `===`: an object is only itself.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Undefined, Value::Undefined) | (Value::Null, Value::Null) => true,
        (Value::Bool(a), Value::Bool(b)) => a == b,
        (Value::Number(a), Value::Number(b)) => a == b,
        (Value::Str(a), Value::Str(b)) => a == b,
        (Value::Array(a), Value::Array(b)) => Arc::ptr_eq(a, b),
        (Value::Object(a), Value::Object(b)) => Arc::ptr_eq(a, b),
        _ => false,
    }
}

/// `equalAttrs`: the same, or objects that hold the same.
pub(crate) fn alike(a: &Value, b: &Value) -> bool {
    if same(a, b) {
        return true;
    }
    match (a, b) {
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len()
                && a.iter().all(|(key, value)| b.get(key).is_some_and(|other| same(value, other)))
        }
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b.iter()).all(|(a, b)| same(a, b))
        }
        // Their keys are names on one side and numbers on the other.
        (Value::Array(a), Value::Object(b)) | (Value::Object(b), Value::Array(a)) => {
            a.len() == b.len()
                && b.iter().all(|(key, value)| {
                    let at = key.to_string_lossy().parse::<usize>().ok();
                    at.and_then(|at| a.get(at)).is_some_and(|other| same(value, other))
                })
        }
        _ => false,
    }
}

/// `attributes.get(key) ?? null`
pub(crate) fn held(attributes: &Attributes, key: &Str) -> Value {
    match attributes.get(key) {
        None | Some(Value::Undefined) => Value::Null,
        Some(value) => value.clone(),
    }
}

pub(crate) fn update(attributes: &mut Attributes, key: &Str, value: &Value) {
    if matches!(value, Value::Null) {
        attributes.remove(key);
    } else {
        attributes.set(key.clone(), value.clone());
    }
}

struct Position {
    left: Option<Ref>,
    right: Option<Ref>,
    index: u64,
    attributes: Attributes,
}

impl Doc {
    fn format_of(&self, at: Ref) -> Option<(&Str, &Value)> {
        match &self.item(at).content {
            Content::Format { key, value } => Some((key, value)),
            _ => None,
        }
    }

    fn forward(&self, position: &mut Position) -> Result<()> {
        let at = position.right.ok_or_else(|| Error::missing("more text"))?;
        let own = self.item(at);
        if !own.deleted {
            match self.format_of(at) {
                Some((key, value)) => update(&mut position.attributes, key, value),
                None => position.index += self.s(at).len,
            }
        }
        position.left = Some(at);
        position.right = own.right;
        Ok(())
    }

    fn split_at(&mut self, tx: usize, at: Ref, after: u64) -> Result<()> {
        let id = self.s(at).id;
        self.clean_start(tx, Id { clock: id.clock + after, ..id }).map(|_| ())
    }

    fn position(&mut self, tx: usize, parent: TypeId, index: u64, mark: bool) -> Result<Position> {
        let marker = if mark { self.find_marker(parent, index) } else { None };
        let attributes = Attributes::default();
        let (mut position, mut count) = match marker {
            Some(marker) => {
                let left = self.item(marker.at).left;
                let found = marker.index.max(0) as u64;
                let position = Position { left, right: Some(marker.at), index: found, attributes };
                (position, index as i64 - marker.index)
            }
            None => {
                let right = self.t(parent).start;
                (Position { left: None, right, index: 0, attributes }, index as i64)
            }
        };
        while let Some(at) = position.right.filter(|_| count > 0) {
            if !self.item(at).deleted && self.format_of(at).is_none() {
                if count < self.s(at).len as i64 {
                    self.split_at(tx, at, count as u64)?;
                }
                count -= self.s(at).len as i64;
            }
            self.forward(&mut position)?;
        }
        Ok(position)
    }

    fn put(
        &mut self,
        tx: usize,
        parent: TypeId,
        at: &mut Position,
        content: Content,
    ) -> Result<()> {
        let (left, right) = (at.left, at.right);
        let made = self.insert(tx, NewItem { left, right, parent, parent_sub: None, content })?;
        at.right = Some(made);
        self.forward(at)
    }

    /// Ends the formats that were begun, unless they end here already.
    fn insert_negated(
        &mut self,
        tx: usize,
        parent: TypeId,
        position: &mut Position,
        mut negated: Attributes,
    ) -> Result<()> {
        while let Some(at) = position.right {
            if !self.item(at).deleted {
                let Some((key, value)) = self.format_of(at) else { break };
                // `equalAttrs(undefined, value)` is false for any there is.
                if !negated.get(key).is_some_and(|own| alike(own, value)) {
                    break;
                }
                let key = key.clone();
                negated.remove(&key);
            }
            self.forward(position)?;
        }
        for (key, value) in negated.iter() {
            let content = Content::Format { key: key.clone(), value: value.clone() };
            self.put(tx, parent, position, content)?;
        }
        Ok(())
    }

    /// Past what already says what is to be said.
    fn minimize(&self, position: &mut Position, attributes: &Object) -> Result<()> {
        while let Some(at) = position.right {
            let known = self.item(at).deleted
                || self.format_of(at).is_some_and(|(key, value)| {
                    let own = attributes.get(key).filter(|own| !own.is_undefined());
                    alike(own.unwrap_or(&Value::Null), value)
                });
            if !known {
                break;
            }
            self.forward(position)?;
        }
        Ok(())
    }

    fn insert_attributes(
        &mut self,
        tx: usize,
        parent: TypeId,
        position: &mut Position,
        attributes: &Object,
    ) -> Result<Attributes> {
        let mut negated = Attributes::default();
        for (key, value) in attributes.iter() {
            let current = held(&position.attributes, key);
            if !alike(&current, value) {
                negated.set(key.clone(), current);
                let content = Content::Format { key: key.clone(), value: value.clone() };
                self.put(tx, parent, position, content)?;
            }
        }
        Ok(negated)
    }

    fn insert_text(
        &mut self,
        tx: usize,
        parent: TypeId,
        position: &mut Position,
        insert: Insert,
        mut attributes: Object,
    ) -> Result<()> {
        for (key, _) in position.attributes.iter() {
            if attributes.get(key).is_none_or(Value::is_undefined) {
                attributes.set(key.clone(), Value::Null);
            }
        }
        self.minimize(position, &attributes)?;
        let negated = self.insert_attributes(tx, parent, position, &attributes)?;
        let content = match insert {
            Insert::Text(text) => Content::String(text.to_vec()),
            Insert::Embed(value) => Content::Embed(value),
            Insert::Type(id) => Content::Type(id),
        };
        let index = position.index;
        self.move_markers(parent, index, content.len() as i64);
        self.put(tx, parent, position, content)?;
        self.insert_negated(tx, parent, position, negated)
    }

    fn format_text(
        &mut self,
        tx: usize,
        parent: TypeId,
        position: &mut Position,
        len: u64,
        attributes: &Object,
    ) -> Result<()> {
        let mut rest = len as i64;
        self.minimize(position, attributes)?;
        let mut negated = self.insert_attributes(tx, parent, position, attributes)?;
        while let Some(at) = position.right {
            let is_format = self.format_of(at).is_some();
            let deleted = self.item(at).deleted;
            if rest <= 0 && (negated.is_empty() || !(deleted || is_format)) {
                break;
            }
            if !deleted {
                if let Some((key, value)) = self.format_of(at) {
                    let (key, value) = (key.clone(), value.clone());
                    match attributes.get(&key).filter(|own| !own.is_undefined()) {
                        Some(own) => {
                            if alike(own, &value) {
                                negated.remove(&key);
                            } else if rest == 0 {
                                break;
                            } else {
                                negated.set(key, value);
                            }
                            self.delete(tx, at);
                        }
                        None => position.attributes.set(key, value),
                    }
                } else {
                    if rest < self.s(at).len as i64 {
                        self.split_at(tx, at, rest as u64)?;
                    }
                    rest -= self.s(at).len as i64;
                }
            }
            self.forward(position)?;
        }
        if rest > 0 {
            // Quill has a line end at the end of every text.
            let lines = Content::String(vec![u16::from(b'\n'); rest as usize]);
            self.put(tx, parent, position, lines)?;
        }
        self.insert_negated(tx, parent, position, negated)
    }

    /// Takes away formats between two pieces of text that say nothing, `start` to what is there next.
    fn clean_up_gap(
        &mut self,
        tx: usize,
        start: Ref,
        current: Option<Ref>,
        before: &Attributes,
        now: &mut Attributes,
    ) -> usize {
        let mut gone = 0;
        let mut end = Some(start);
        let mut last: OrderedMap<Str, Ref> = OrderedMap::default();
        while let Some(at) = end.filter(|at| !self.counts(*at)) {
            if let Some((key, _)) = self.format_of(at).filter(|_| !self.item(at).deleted) {
                last.set(key.clone(), at);
            }
            end = self.item(at).right;
        }
        let mut reached = false;
        let mut next = Some(start);
        while let Some(at) = next.filter(|_| next != end) {
            reached |= current == Some(at);
            let format = self.format_of(at).filter(|_| !self.item(at).deleted);
            if let Some((key, value)) = format.map(|(key, value)| (key.clone(), value.clone())) {
                let first = held(before, &key);
                if last.get(&key) != Some(&at) || same(&first, &value) {
                    self.delete(tx, at);
                    gone += 1;
                    if !reached && same(&held(now, &key), &value) && !same(&first, &value) {
                        update(now, &key, &first);
                    }
                }
                if !reached && !self.item(at).deleted {
                    update(now, &key, &value);
                }
            }
            next = self.item(at).right;
        }
        gone
    }

    /// The same around a deleted item, without knowing what is before.
    pub(crate) fn clean_up_gap_alone(&mut self, tx: usize, at: Ref) {
        let mut at = at;
        while let Some(right) = self.item(at).right.filter(|right| !self.counts(*right)) {
            at = right;
        }
        let mut known: Vec<Str> = Vec::new();
        let mut next = Some(at);
        while let Some(at) = next.filter(|at| !self.counts(*at)) {
            if let Some((key, _)) = self.format_of(at).filter(|_| !self.item(at).deleted) {
                if known.contains(key) {
                    self.delete(tx, at);
                } else {
                    known.push(key.clone());
                }
            }
            next = self.item(at).left;
        }
    }

    /// Takes away formatting that says nothing: how many items of it.
    pub fn clean_up_text_formatting(&mut self, id: TypeId) -> Result<usize> {
        self.transact_as(true, |doc, tx| Ok(doc.clean_up_text(tx, id)))
    }

    pub(crate) fn clean_up_text(&mut self, tx: usize, parent: TypeId) -> usize {
        let mut gone = 0;
        let mut start = self.t(parent).start;
        let mut next = start;
        let mut before = Attributes::default();
        let mut now = Attributes::default();
        while let Some(at) = next {
            if !self.item(at).deleted {
                if let Some((key, value)) = self.format_of(at) {
                    let (key, value) = (key.clone(), value.clone());
                    update(&mut now, &key, &value);
                } else {
                    if let Some(start) = start {
                        gone += self.clean_up_gap(tx, start, Some(at), &before, &mut now);
                    }
                    before = now.clone();
                    start = Some(at);
                }
            }
            next = self.item(at).right;
        }
        gone
    }

    fn delete_text(&mut self, tx: usize, position: &mut Position, len: u64) -> Result<()> {
        let mut rest = len as i64;
        let before = position.attributes.clone();
        let start = position.right;
        while let Some(at) = position.right.filter(|_| rest > 0) {
            let own = self.item(at);
            let is_text =
                matches!(own.content, Content::Type(_) | Content::Embed(_) | Content::String(_));
            if !own.deleted && is_text {
                if rest < self.s(at).len as i64 {
                    self.split_at(tx, at, rest as u64)?;
                }
                rest -= self.s(at).len as i64;
                self.delete(tx, at);
            }
            self.forward(position)?;
        }
        if let Some(start) = start {
            self.clean_up_gap(tx, start, position.right, &before, &mut position.attributes);
        }
        let near = position.left.or(position.right).ok_or_else(|| Error::missing("any text"))?;
        let parent = self.item(near).parent_type()?;
        self.move_markers(parent, position.index, rest - len as i64);
        Ok(())
    }

    pub(crate) fn later(&mut self, id: TypeId, change: Pending) -> Option<Pending> {
        match &mut self.t_mut(id).prelim {
            Some(prelim) => {
                prelim.text.push(change);
                None
            }
            None => Some(change),
        }
    }

    /// Without attributes the text takes those around it.
    pub fn text_insert(
        &mut self,
        id: TypeId,
        index: u64,
        insert: Insert,
        attributes: Option<Object>,
    ) -> Result<()> {
        if matches!(&insert, Insert::Text(text) if text.is_empty()) {
            return Ok(());
        }
        let change = Pending::Insert(index, insert, attributes);
        let Some(Pending::Insert(index, insert, attributes)) = self.later(id, change) else {
            return Ok(());
        };
        self.transact_as(true, |doc, tx| {
            let mut position = doc.position(tx, id, index, attributes.is_none())?;
            let attributes = match (attributes, &insert) {
                (Some(attributes), _) => attributes,
                (None, Insert::Text(_)) => {
                    let around = position.attributes.iter();
                    let around = around.map(|(key, value)| (key.clone(), value.clone()));
                    Object::from_entries(around.collect())
                }
                (None, _) => Object::new(),
            };
            doc.insert_text(tx, id, &mut position, insert, attributes)
        })
    }

    pub fn text_delete(&mut self, id: TypeId, index: u64, len: u64) -> Result<()> {
        if len == 0 || self.later(id, Pending::Delete(index, len)).is_none() {
            return Ok(());
        }
        self.transact_as(true, |doc, tx| {
            let mut position = doc.position(tx, id, index, true)?;
            doc.delete_text(tx, &mut position, len)
        })
    }

    pub fn text_format(
        &mut self,
        id: TypeId,
        index: u64,
        len: u64,
        attributes: Object,
    ) -> Result<()> {
        if len == 0 {
            return Ok(());
        }
        let change = Pending::Format(index, len, attributes);
        let Some(Pending::Format(index, len, attributes)) = self.later(id, change) else {
            return Ok(());
        };
        self.transact_as(true, |doc, tx| {
            let mut position = doc.position(tx, id, index, false)?;
            if position.right.is_none() {
                return Ok(());
            }
            doc.format_text(tx, id, &mut position, len, &attributes)
        })
    }

    pub fn apply_delta(&mut self, id: TypeId, delta: Vec<DeltaOp>) -> Result<()> {
        let Some(Pending::Delta(delta)) = self.later(id, Pending::Delta(delta)) else {
            return Ok(());
        };
        self.transact_as(true, |doc, tx| {
            let right = doc.t(id).start;
            let attributes = Attributes::default();
            let mut position = Position { left: None, right, index: 0, attributes };
            for op in delta {
                match op {
                    DeltaOp::Insert(Insert::Text(text), _) if text.is_empty() => {}
                    DeltaOp::Insert(insert, attributes) => {
                        let attributes = attributes.unwrap_or_default();
                        doc.insert_text(tx, id, &mut position, insert, attributes)?;
                    }
                    DeltaOp::Retain(len, attributes) => {
                        let attributes = attributes.unwrap_or_default();
                        doc.format_text(tx, id, &mut position, len, &attributes)?;
                    }
                    DeltaOp::Delete(len) => doc.delete_text(tx, &mut position, len)?,
                }
            }
            Ok(())
        })
    }

    /// What is in a type's list that is not deleted, format marks too.
    pub fn held(&self, id: TypeId) -> Vec<Held> {
        let mut out = Vec::new();
        let mut next = self.t(id).start;
        while let Some(at) = next {
            let own = self.item(at);
            next = own.right;
            if !own.deleted {
                out.push(match &own.content {
                    Content::Type(id) => Held::Type(*id),
                    Content::String(text) => Held::Text(text.clone()),
                    Content::Format { key, value } => Held::Format(key.clone(), value.clone()),
                    _ => Held::Other,
                });
            }
        }
        out
    }

    pub fn text_len(&self, id: TypeId) -> u64 {
        self.t(id).len.max(0) as u64
    }

    /// The text alone.
    pub fn text(&self, id: TypeId) -> Vec<u16> {
        let mut out = Vec::new();
        let mut next = self.t(id).start;
        while let Some(at) = next {
            let own = self.item(at);
            if let Content::String(text) = &own.content
                && !own.deleted
            {
                out.extend_from_slice(text);
            }
            next = own.right;
        }
        out
    }

    pub fn delta(&self, id: TypeId) -> Vec<Delta> {
        fn pack(text: &mut Vec<u16>, attributes: &Attributes, out: &mut Vec<Delta>) {
            if !text.is_empty() {
                let insert = Insert::Text(std::mem::take(text).into());
                out.push(Delta { insert, attributes: object(attributes) });
            }
        }
        fn object(attributes: &Attributes) -> Option<Object> {
            let entries = attributes.iter().map(|(key, value)| (key.clone(), value.clone()));
            (!attributes.is_empty()).then(|| Object::from_entries(entries.collect()))
        }
        let mut out = Vec::new();
        let mut text = Vec::new();
        let mut attributes = Attributes::default();
        let mut next = self.t(id).start;
        while let Some(at) = next {
            let own = self.item(at);
            next = own.right;
            if own.deleted {
                continue;
            }
            let insert = match &own.content {
                Content::String(more) => {
                    text.extend_from_slice(more);
                    continue;
                }
                Content::Format { key, value } => {
                    pack(&mut text, &attributes, &mut out);
                    update(&mut attributes, key, value);
                    continue;
                }
                Content::Type(id) => Insert::Type(*id),
                Content::Embed(value) => Insert::Embed(value.clone()),
                _ => continue,
            };
            pack(&mut text, &attributes, &mut out);
            out.push(Delta { insert, attributes: object(&attributes) });
        }
        pack(&mut text, &attributes, &mut out);
        out
    }
}
