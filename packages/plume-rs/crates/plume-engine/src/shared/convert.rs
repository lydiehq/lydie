//! Nodes from Yjs types and types from nodes.

use std::collections::HashSet;
use std::sync::Arc;

use plume_model::{Error, Fragment, Mark, Node, Object, Result, Str, Value};
use plume_yjs::{Any, DeltaOp, Encoder, Insert, New, Out, TypeId, TypeKind};

use super::{Binding, Mapped, SYNC, base64, sha256};
use crate::util::other;

/// The key a mark goes by in a text: its name, and with a hash of the whole mark where several of the
/// type can be on the same text.
pub fn mark_name(mark: &Mark) -> Str {
    let mark_type = mark.mark_type();
    if mark_type.excludes(mark_type) {
        return mark_type.name().clone();
    }
    let mut to = Encoder::default();
    to.any(&Any::from(&mark.to_json()));
    let mut folded = [0; 6];
    for (i, byte) in sha256::digest(&to.out).into_iter().enumerate() {
        folded[i % 6] ^= byte;
    }
    let hash = format!("--{}", base64::encode(&folded));
    mark_type.name().iter().copied().chain(hash.encode_utf16()).collect()
}

/// The name in such a key: `/(.*)(--[a-zA-Z0-9+/=]{8})$/`, where the dot stops at a line's end.
pub(super) fn plain_name(key: &Str) -> Str {
    let Some(at) = key.len().checked_sub(10) else { return key.clone() };
    let is_hash = |unit: &u16| {
        u8::try_from(*unit).is_ok_and(|unit| unit.is_ascii_alphanumeric() || b"+/=".contains(&unit))
    };
    if key[at..at + 2] != [45, 45] || !key[at + 2..].iter().all(is_hash) {
        return key.clone();
    }
    let ends_line = |unit: &u16| matches!(unit, 0x0a | 0x0d | 0x2028 | 0x2029);
    let from = key[..at].iter().rposition(ends_line).map_or(0, |line| line + 1);
    Str::from(&key[from..at])
}

/// Text nodes side by side share one type.
pub(super) fn normalized(content: &Fragment) -> Vec<Mapped> {
    let mut all: Vec<Mapped> = Vec::with_capacity(content.child_count());
    for node in content.children() {
        match all.last_mut() {
            Some(Mapped::Texts(texts)) if node.is_text() => texts.push(node.clone()),
            _ if node.is_text() => all.push(Mapped::Texts(vec![node.clone()])),
            _ => all.push(Mapped::Node(node.clone())),
        }
    }
    all
}

pub(super) fn attributes_of(marks: &[Mark]) -> Object {
    let mut all = Object::new();
    for mark in marks.iter().filter(|mark| !mark.mark_type().name().is("ychange")) {
        all.set(mark_name(mark), Value::Object(mark.attrs().clone()));
    }
    all
}

fn value_of(out: &Out) -> Value {
    match out {
        Out::Any(value) => value.to_value(),
        Out::Json(value) => value.clone(),
        Out::Doc(guid) => guid.clone().into(),
        // No attribute of a node's is a type or bytes.
        Out::Type(_) | Out::Binary(_) | Out::Unit(_) => Value::Object(Arc::default()),
    }
}

impl Binding {
    /// The children of a type, none for what is no type.
    pub(super) fn children(&self, id: TypeId) -> Vec<Option<TypeId>> {
        let all = self.doc.list(id).into_iter();
        all.map(|own| if let Out::Type(id) = own { Some(id) } else { None }).collect()
    }

    pub(super) fn attributes(&self, id: TypeId) -> Object {
        let all = self.doc.map(id);
        Object::from_entries(all.iter().map(|(key, own)| (key.clone(), value_of(own))).collect())
    }

    /// The document the fragment holds now.
    pub fn document(&mut self) -> Result<Node> {
        let content = self.content()?;
        let top = self.schema.top_node_type();
        let doc = match top.create_and_fill(&Value::Null, Some(content.clone()), None)? {
            Some(doc) => doc,
            None => top.create(&Value::Null, Some(content), None)?,
        };
        self.judge();
        Ok(doc)
    }

    pub fn content(&mut self) -> Result<Fragment> {
        let types = self.children(self.root);
        if self.guard {
            for own in &types {
                match own.filter(|own| self.is_element(*own)) {
                    Some(id) => self.check(id),
                    None => self.unfit(),
                }
            }
        }
        let mut nodes = Vec::with_capacity(types.len());
        for own in types.into_iter().flatten() {
            if self.is_element(own) {
                nodes.extend(self.node_from(own)?);
            }
        }
        let content = Fragment::from_nodes(nodes);
        let top = self.schema.top_node_type();
        if !self.guard || content.child_count() == 0 || top.valid_content(&content) {
            return Ok(content);
        }
        self.unfit();
        let fits = |node: &&Node| top.content_match().match_type(node.node_type()).is_some();
        Ok(Fragment::from_nodes(content.children().filter(fits).cloned().collect()))
    }

    /// Whether a top-level element holds something the schema has no place for.
    pub fn check(&mut self, id: TypeId) {
        if self.supported.contains(&id) {
            return;
        }
        let mut known = std::mem::take(&mut self.supported);
        if self.unsupported_in(id, &mut known).is_some() {
            self.unfit();
        }
        self.supported = known;
    }

    pub fn checks(&self) -> bool {
        self.guard
    }

    /// `createNodeFromYElement`: none for what does not fit, which is reported, or without the guard
    /// deleted for everyone.
    pub fn node_from(&mut self, id: TypeId) -> Result<Option<Node>> {
        #[cfg(test)]
        super::tests::planted()?;
        #[cfg(feature = "faults")]
        crate::faults::meet("reads")?;
        let cached = self.mapping.node(id).cloned();
        if let (Some(cached), Some(own)) = (&cached, self.mapping.projected.get(&id))
            && own.ptr_eq(cached)
        {
            return Ok(Some(cached.clone()));
        }
        let mut children = Vec::new();
        let mut skipped = false;
        for child in self.children(id).into_iter().flatten() {
            if self.is_element(child) {
                let node = self.node_from(child)?;
                let held = self.mapping.node(child);
                skipped |= !node.as_ref().zip(held).is_some_and(|(node, held)| node.ptr_eq(held));
                children.extend(node);
            } else if self.is_xml_text(child) {
                match self.texts_from(child) {
                    Ok(texts) => children.extend(texts),
                    Err(_) => {
                        skipped = true;
                        self.refuse(child)?;
                    }
                }
            }
        }
        children.extend(self.fill(id)?);
        let made = self.make_node(id, children);
        let mut node = match made {
            Ok(node) => node,
            Err(_) => {
                self.mapping.delete(id);
                self.refuse(id)?;
                return Ok(None);
            }
        };
        if let Some(cached) = cached.filter(|cached| *cached == node) {
            node = cached;
        }
        // What had content skipped is looked at again the next time.
        if skipped && self.guard {
            self.mapping.delete(id);
            return Ok(Some(node));
        }
        self.project(id, node.clone());
        Ok(Some(node))
    }

    fn make_node(&self, id: TypeId, children: Vec<Node>) -> Result<Node> {
        let TypeKind::XmlElement(name) = self.doc.kind(id) else {
            return Err(Error::missing("an element"));
        };
        let node_type = self.schema.node_type_units(name)?;
        let attributes = Value::Object(self.attributes(id).into());
        node_type.create_checked(&attributes, Some(Fragment::from_nodes(children)), None)
    }

    fn refuse(&mut self, id: TypeId) -> Result<()> {
        if !self.guard {
            return self.doc.delete_type(id, SYNC);
        }
        self.unfit();
        Ok(())
    }

    /// `unsupported_in`, or what the conversion says of the rest.
    pub(super) fn misfit_in(&self, id: TypeId) -> Option<String> {
        self.unsupported_in(id, &mut HashSet::new()).or_else(|| {
            let mut reason = None;
            self.try_node(id, &mut reason);
            reason
        })
    }

    /// `node_from` without a trace: the first error goes to `reason`.
    fn try_node(&self, id: TypeId, reason: &mut Option<String>) -> Option<Node> {
        let mut children = Vec::new();
        for child in self.children(id).into_iter().flatten() {
            if self.is_element(child) {
                children.extend(self.try_node(child, reason));
            } else if self.is_xml_text(child) {
                let texts = self.texts_from(child);
                children.extend(told(texts, reason).into_iter().flatten());
            }
        }
        children.extend(told(self.filler_of(id), reason).into_iter().flatten());
        told(self.make_node(id, children), reason)
    }

    /// The node an element now stands for, made from it.
    pub fn project(&mut self, id: TypeId, node: Node) {
        self.mapping.set(id, Mapped::Node(node.clone()));
        self.mapping.projected.insert(id, node);
    }

    fn texts_from(&self, id: TypeId) -> Result<Vec<Node>> {
        let pieces = self.doc.delta(id).into_iter().map(|piece| {
            let Insert::Text(text) = piece.insert else {
                return Err(other("Cannot project a Yjs text embed"));
            };
            let mut marks = Vec::new();
            for (key, attrs) in piece.attributes.iter().flat_map(|own| own.iter()) {
                let mark_type = self.schema.mark_type_units(&plain_name(key));
                marks.push(mark_type.ok_or_else(|| Error::missing("a mark"))?.create(attrs)?);
            }
            self.schema.text(text, Some(&marks))
        });
        pieces.collect()
    }

    /// `createTypeFromTextOrElementNode`
    pub(super) fn type_from(&mut self, mapped: &Mapped) -> Result<TypeId> {
        let made = match mapped {
            Mapped::Texts(texts) => {
                let made = self.doc.create(TypeKind::XmlText);
                self.doc.apply_delta(made, inserts(texts))?;
                made
            }
            Mapped::Node(node) => {
                let kind = TypeKind::XmlElement(node.node_type().name().clone());
                let made = self.doc.create(kind);
                for (key, value) in node.attrs().iter() {
                    if !matches!(value, Value::Null) && !key.is("ychange") {
                        self.doc.map_set(made, key, New::Any(value.into()))?;
                    }
                }
                self.insert(made, 0, &normalized(node.content()))?;
                made
            }
        };
        self.mapping.set(made, mapped.clone());
        Ok(made)
    }

    pub(super) fn insert(&mut self, id: TypeId, index: usize, children: &[Mapped]) -> Result<()> {
        let mut made = Vec::with_capacity(children.len());
        for child in children {
            made.push(New::Type(self.type_from(child)?));
        }
        self.doc.list_insert(id, index as u64, made)
    }
}

fn told<T>(made: Result<T>, reason: &mut Option<String>) -> Option<T> {
    made.map_err(|error| reason.get_or_insert_with(|| error.message().into())).ok()
}

pub(super) fn inserts(texts: &[Node]) -> Vec<DeltaOp> {
    let insert = |node: &Node| {
        let text = Insert::Text(node.text().cloned().unwrap_or_else(|| "".into()));
        DeltaOp::Insert(text, Some(attributes_of(node.marks())))
    };
    texts.iter().map(insert).collect()
}
