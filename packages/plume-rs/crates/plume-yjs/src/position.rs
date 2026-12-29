//! Places in a document that stay where they are while others write.

use plume_model::{Error, Object, Result, Str, Value};

use crate::content::{Content, TypeKind};
use crate::doc::{Doc, Id, Ref, TypeId};
use crate::encoding::{Decoder, Encoder};

#[derive(Clone, Debug, PartialEq)]
pub struct RelativePosition {
    /// What it is in, when that is all there is to go by: a type or a root's name.
    pub of: Option<Id>,
    pub root: Option<Str>,
    pub item: Option<Id>,
    /// Below zero it stays with what is before it.
    pub assoc: i64,
}

fn id_json(id: Id) -> Value {
    Value::object([("client", (id.client as f64).into()), ("clock", (id.clock as f64).into())])
}

fn id_from(value: &Value) -> Option<Id> {
    let number =
        |name: &str| value.get(name).as_int().and_then(|number| u64::try_from(number).ok());
    Some(Id { client: number("client")?, clock: number("clock")? })
}

impl RelativePosition {
    pub fn to_json(&self) -> Value {
        let mut json = Object::new();
        if let Some(id) = self.of {
            json.set("type".into(), id_json(id));
        }
        if let Some(root) = self.root.as_ref().filter(|root| !root.is_empty()) {
            json.set("tname".into(), root.clone().into());
        }
        if let Some(id) = self.item {
            json.set("item".into(), id_json(id));
        }
        json.set("assoc".into(), (self.assoc as f64).into());
        Value::Object(json.into())
    }

    /// As `JSON.stringify` has the object itself, which is what y-prosemirror puts in a presence.
    pub fn to_presence(&self) -> Value {
        Value::object([
            ("type", self.of.map(id_json).into()),
            ("tname", self.root.clone().into()),
            ("item", self.item.map(id_json).into()),
            ("assoc", (self.assoc as f64).into()),
        ])
    }

    /// What another client says is one. Anything it lacks is none.
    pub fn from_json(json: &Value) -> RelativePosition {
        RelativePosition {
            of: id_from(json.get("type")),
            root: json.get("tname").as_str().cloned(),
            item: id_from(json.get("item")),
            assoc: json.get("assoc").as_int().unwrap_or(0),
        }
    }

    pub fn encode(&self) -> Result<Vec<u8>> {
        let mut to = Encoder::default();
        let id = |to: &mut Encoder, kind: u8, id: Id| {
            to.byte(kind);
            to.var_uint(id.client);
            to.var_uint(id.clock);
        };
        match (self.item, &self.root, self.of) {
            (Some(item), ..) => id(&mut to, 0, item),
            (_, Some(root), _) => {
                to.byte(1);
                to.string(root);
            }
            (.., Some(of)) => id(&mut to, 2, of),
            _ => return Err(Error::missing("a place")),
        }
        to.var_int(self.assoc as f64);
        Ok(to.out)
    }

    pub fn decode(bytes: &[u8]) -> Result<RelativePosition> {
        let mut from = Decoder::new(bytes);
        let mut found = RelativePosition { of: None, root: None, item: None, assoc: 0 };
        let id = |from: &mut Decoder| -> Result<Option<Id>> {
            Ok(Some(Id { client: from.var_uint()?, clock: from.var_uint()? }))
        };
        match from.var_uint()? {
            0 => found.item = id(&mut from)?,
            1 => found.root = Some(from.string()?),
            2 => found.of = id(&mut from)?,
            _ => {}
        }
        if !from.is_at_end() {
            found.assoc = from.var_int()? as i64;
        }
        Ok(found)
    }
}

/// The size in ProseMirror's positions of the node an element is mapped to.
pub type Sizes<'a> = &'a dyn Fn(TypeId) -> Option<i64>;

impl Doc {
    fn relative(&self, id: TypeId, item: Option<Id>, assoc: i64) -> Result<RelativePosition> {
        let of = self.id_of(id);
        let root = if of.is_none() { Some(self.root_name(id)?.clone()) } else { None };
        Ok(RelativePosition { of, root, item, assoc })
    }

    /// `createRelativePositionFromTypeIndex`
    pub fn relative_position(
        &self,
        id: TypeId,
        index: i64,
        assoc: i64,
    ) -> Result<RelativePosition> {
        let mut index = index;
        if assoc < 0 {
            if index == 0 {
                return self.relative(id, None, assoc);
            }
            index -= 1;
        }
        let mut next = self.t(id).start;
        while let Some(at) = next {
            let own = self.s(at);
            if self.counts(at) {
                if own.len as i64 > index {
                    let clock = own.id.clock + index as u64;
                    return self.relative(id, Some(Id { clock, ..own.id }), assoc);
                }
                index -= own.len as i64;
            }
            next = self.item(at).right;
            if next.is_none() && assoc < 0 {
                return self.relative(id, Some(own.last_id()), assoc);
            }
        }
        self.relative(id, None, assoc)
    }

    /// The type and the index a relative position is at now; none when what it goes by is not here.
    /// `follow`: to what an undo put back in place of it.
    pub fn absolute_position(
        &mut self,
        position: &RelativePosition,
        follow: bool,
    ) -> Result<Option<(TypeId, i64)>> {
        let find = |doc: &Doc, id: Id| -> Result<Option<(Ref, u64)>> {
            if doc.state_of(id.client) <= id.clock {
                return Ok(None);
            }
            if follow {
                return doc.follow_redone(id).map(Some);
            }
            let at = doc.struct_at(id)?;
            Ok(Some((at, id.clock - doc.s(at).id.clock)))
        };
        if let Some(id) = position.item {
            let Some((at, diff)) = find(self, id)? else { return Ok(None) };
            if self.s(at).item().is_none() {
                return Ok(None);
            }
            let parent = self.item(at).parent_type()?;
            let mut index = 0;
            if !self.is_gone(parent) {
                if self.counts(at) {
                    index = diff as i64 + i64::from(position.assoc < 0);
                }
                let mut next = self.item(at).left;
                while let Some(left) = next {
                    index += if self.counts(left) { self.s(left).len as i64 } else { 0 };
                    next = self.item(left).left;
                }
            }
            return Ok(Some((parent, index)));
        }
        let of = match (&position.root, position.of) {
            (Some(root), _) => self.get(root, TypeKind::Unknown)?,
            (None, Some(id)) => {
                let Some((at, _)) = find(self, id)? else { return Ok(None) };
                match self.s(at).item().map(|item| &item.content) {
                    Some(Content::Type(id)) => *id,
                    _ => return Ok(None),
                }
            }
            (None, None) => return Err(Error::missing("a place")),
        };
        Ok(Some((of, if position.assoc >= 0 { self.t(of).len } else { 0 })))
    }

    /// The first item that is there, and the one after an item (`_first`, `next`).
    fn first(&self, id: TypeId) -> Option<Ref> {
        self.there(self.t(id).start)
    }

    fn after(&self, at: Ref) -> Option<Ref> {
        self.there(self.item(at).right)
    }

    fn there(&self, from: Option<Ref>) -> Option<Ref> {
        let mut next = from;
        while let Some(at) = next.filter(|at| self.item(*at).deleted) {
            next = self.item(at).right;
        }
        next
    }

    fn type_in(&self, at: Ref) -> Option<TypeId> {
        if let Content::Type(id) = self.item(at).content { Some(id) } else { None }
    }

    /// The first child, if it is a type.
    pub fn first_type(&self, id: TypeId) -> Option<TypeId> {
        self.type_in(self.first(id)?)
    }

    pub fn has_first(&self, id: TypeId) -> bool {
        self.first(id).is_some()
    }

    /// y-prosemirror's `createRelativePosition`: before a type in its parent.
    pub fn position_before(&self, id: TypeId) -> Result<RelativePosition> {
        let parent = self.parent(id).ok_or_else(|| Error::missing("a parent"))?;
        self.relative(parent, self.id_of(id), 0)
    }

    /// y-prosemirror's position in an element that holds nothing.
    pub fn position_in(&self, id: TypeId) -> Result<RelativePosition> {
        self.relative(id, None, 0)
    }

    /// Before what someone else writes in an empty type, as a caret in a text is.
    pub fn position_at_start(&self, id: TypeId) -> Result<RelativePosition> {
        self.relative(id, None, -1)
    }

    /// `absolutePositionToRelativePosition`: a position of ProseMirror's in the content of `id`.
    pub fn from_editor(&self, pos: i64, id: TypeId, size: Sizes) -> Result<RelativePosition> {
        let lost = || Error::missing("a type at this position");
        let mut pos = pos;
        if pos == 0 {
            return self.relative_position(id, 0, -1);
        }
        let mut now = self.first(id).and_then(|at| self.type_in(at));
        while let Some(own) = now.filter(|own| *own != id) {
            let item = self.t(own).item;
            let next = item.and_then(|at| self.after(at));
            let len = self.t(own).len;
            let mut found;
            if *self.kind(own) == TypeKind::XmlText {
                if len >= pos {
                    return self.relative_position(own, pos, -1);
                }
                pos -= len;
                if let Some(next) = next {
                    found = self.type_in(next);
                } else {
                    found = Some(own);
                    loop {
                        found = found.and_then(|own| self.parent(own));
                        pos -= 1;
                        let ends = found.and_then(|own| self.t(own).item);
                        if found == Some(id) || !ends.is_some_and(|at| self.after(at).is_none()) {
                            break;
                        }
                    }
                    found = self.beside(found, id);
                }
            } else {
                let whole = size(own).unwrap_or(0);
                let first = self.first(own);
                if first.is_some() && pos < whole {
                    found = first.and_then(|at| self.type_in(at));
                    pos -= 1;
                } else {
                    if pos > 0 && pos < whole && len == 0 {
                        return self.position_at_start(own);
                    }
                    pos -= whole;
                    if let Some(next) = next {
                        found = self.type_in(next);
                    } else {
                        if pos == 0 {
                            let of = if item.is_none() { Some(own) } else { self.parent(own) };
                            return self.position_in(of.ok_or_else(lost)?);
                        }
                        found = Some(own);
                        loop {
                            found = found.and_then(|own| self.parent(own));
                            let of = found.ok_or_else(lost)?;
                            pos -= 1;
                            let ends = self.t(of).item;
                            if of == id || !ends.is_some_and(|at| self.after(at).is_none()) {
                                break;
                            }
                        }
                        found = self.beside(found, id);
                    }
                }
            }
            let of = found.ok_or_else(lost)?;
            if pos == 0 && *self.kind(of) != TypeKind::XmlText && of != id {
                return self.position_before(of);
            }
            now = found;
        }
        self.relative_position(id, self.t(id).len, -1)
    }

    /// The type after `own`, but `root` is itself.
    fn beside(&self, own: Option<TypeId>, root: TypeId) -> Option<TypeId> {
        let id = own.filter(|own| *own != root);
        match id {
            Some(id) => self.after(self.t(id).item?).and_then(|at| self.type_in(at)),
            None => own,
        }
    }

    fn size_of(&self, id: TypeId, size: Sizes) -> Option<i64> {
        if *self.kind(id) == TypeKind::XmlText { Some(self.t(id).len) } else { size(id) }
    }

    /// `getYContentOffset`
    fn content_offset(&self, id: TypeId, index: i64, size: Sizes) -> Option<i64> {
        let mut offset = 0;
        let mut count = 0;
        let mut next = self.first(id);
        while let Some(at) = next.filter(|_| count < self.t(id).len && count < index) {
            next = self.item(at).right;
            if self.item(at).deleted {
                continue;
            }
            offset += self.size_of(self.type_in(at)?, size)?;
            count += 1;
        }
        Some(offset)
    }

    /// `getParentOffset`
    fn parent_offset(&self, parent: TypeId, id: TypeId, size: Sizes) -> Option<i64> {
        let mut offset = 0;
        let mut next = self.first(parent);
        while let Some(at) = next.filter(|at| self.type_in(*at) != Some(id)) {
            next = self.item(at).right;
            if !self.item(at).deleted {
                offset += self.size_of(self.type_in(at)?, size)?;
            }
        }
        Some(offset)
    }

    /// `relativePositionToAbsolutePosition`: where in the content of `root` it is now.
    pub fn to_editor(
        &mut self,
        position: &RelativePosition,
        root: TypeId,
        size: Sizes,
    ) -> Result<Option<i64>> {
        let Some((of, index)) = self.absolute_position(position, true)? else { return Ok(None) };
        if of != root && !self.is_within(of, root) {
            return Ok(None);
        }
        let is_text = *self.kind(of) == TypeKind::XmlText;
        let mut pos = 0;
        if is_text {
            pos = index;
        } else if !self.is_gone(of) {
            let Some(offset) = self.content_offset(of, index, size) else { return Ok(None) };
            pos = offset + 1;
        }
        let mut own = of;
        while own != root && self.t(own).item.is_some() {
            let Some(parent) = self.parent(own) else { return Ok(None) };
            if !self.is_gone(parent) {
                let Some(offset) = self.parent_offset(parent, own, size) else { return Ok(None) };
                pos += offset + 1;
            }
            own = parent;
        }
        // Yjs falls back to the start only where the text itself was deleted.
        if is_text && position.item.is_some() && self.is_gone(of) {
            return Ok(None);
        }
        // The root has no opening token in ProseMirror's positions.
        Ok(Some(pos - 1))
    }
}
