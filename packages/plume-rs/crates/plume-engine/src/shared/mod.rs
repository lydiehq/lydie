//! A page kept in Yjs: the document's nodes and marks in a `Y.XmlFragment`, the way y-prosemirror has
//! them. It must write the very bytes `packages/plume-yjs` writes, so the code follows it function by
//! function. What the session does with it is in `session/shared.rs`.

mod awareness;
pub mod base64;
mod convert;
mod place;
mod prepend;
mod reconcile;
pub mod sha256;
#[cfg(test)]
mod tests;
mod unsupported;

use std::collections::{HashMap, HashSet};

use plume_model::{Node, Result, Schema, Str};
use plume_yjs::{Doc, Origin, TypeId, TypeKind, UndoManager};

pub use awareness::Awareness;
pub use convert::mark_name;
pub use place::RelativeSelection;

/// What came from the embedder.
pub const REMOTE: Origin = Origin(1);
/// What was written for a transaction of the session's, which undo takes back.
pub const BINDING: Origin = Origin(2);
pub const UNDO: Origin = Origin(3);
/// Content that does not fit, taken out.
const SYNC: Origin = Origin(4);

/// What a page is read-only for when reading it wrote to it.
pub const CHANGED: &str = "reading the page changed it";

/// What a Yjs type stands for: a node, or text nodes side by side.
#[derive(Clone, Debug)]
pub enum Mapped {
    Node(Node),
    Texts(Vec<Node>),
}

/// y-prosemirror's mapping from types to nodes, which also finds the type a node came from.
#[derive(Default)]
pub struct Mapping {
    nodes: HashMap<TypeId, Mapped>,
    /// By a node's address. It can be another node's by now: `type_of` looks both ways.
    types: HashMap<usize, TypeId>,
    /// The nodes that were made from their types, not the other way round.
    projected: HashMap<TypeId, Node>,
}

impl Mapping {
    pub fn get(&self, id: TypeId) -> Option<&Mapped> {
        self.nodes.get(&id)
    }

    pub fn node(&self, id: TypeId) -> Option<&Node> {
        match self.get(id)? {
            Mapped::Node(node) => Some(node),
            Mapped::Texts(_) => None,
        }
    }

    fn set(&mut self, id: TypeId, mapped: Mapped) {
        let address = if let Mapped::Node(node) = &mapped { Some(node.id()) } else { None };
        self.forget(id);
        if let Some(address) = address {
            self.types.insert(address, id);
        }
        self.nodes.insert(id, mapped);
    }

    /// The type a node is mapped from, while the mapping still says so.
    fn type_of(&self, node: &Node) -> Option<TypeId> {
        let id = *self.types.get(&node.id())?;
        self.node(id).is_some_and(|own| own.ptr_eq(node)).then_some(id)
    }

    fn forget(&mut self, id: TypeId) {
        if let Some(Mapped::Node(node)) = self.nodes.remove(&id)
            && self.types.get(&node.id()) == Some(&id)
        {
            self.types.remove(&node.id());
        }
    }

    pub fn delete(&mut self, id: TypeId) {
        self.forget(id);
        self.projected.remove(&id);
    }

    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    fn size(&self, id: TypeId) -> Option<i64> {
        self.node(id).map(Node::node_size)
    }
}

pub struct Binding {
    pub doc: Doc,
    pub root: TypeId,
    /// The root's name.
    field: Str,
    schema: Schema,
    pub mapping: Mapping,
    /// Content the schema has no place for is reported in `reason`, where y-prosemirror deletes it for
    /// everyone.
    guard: bool,
    /// Why the page can only be read.
    pub reason: Option<String>,
    /// The page is being opened: a write is one that reading it made.
    pub opening: bool,
    keeps_texts: bool,
    /// Top-level elements that held nothing unsupported since they last changed.
    supported: HashSet<TypeId>,
    pub undo: UndoManager<RelativeSelection>,
    pub awareness: Awareness,
    pub has_content: bool,
}

impl Binding {
    pub fn new(doc: Doc, field: Str, schema: Schema, guard: bool, now: i64) -> Result<Binding> {
        let mut doc = doc;
        let root = doc.get(&field, TypeKind::XmlFragment)?;
        let mut undo = UndoManager::new(vec![root], UNDO, vec![BINDING]);
        // Text and paragraphs others wrote in stay, though what holds them is taken back.
        undo.may_delete = Box::new(|doc, held| {
            let Some(id) = held else { return true };
            let kind = doc.kind(id);
            let kept = matches!(kind, TypeKind::XmlElement(name) if name.is("paragraph"));
            !(kept || kind.is_text()) || doc.text_len(id) == 0
        });
        Ok(Binding {
            awareness: Awareness::new(doc.client_id, now),
            doc,
            root,
            field,
            schema,
            mapping: Mapping::default(),
            guard,
            reason: None,
            opening: true,
            keeps_texts: false,
            supported: HashSet::new(),
            undo,
            has_content: false,
        })
    }

    /// Runs changes to the document as one transaction, or as part of the one going on.
    pub fn transact<T>(
        &mut self,
        origin: Origin,
        run: impl FnOnce(&mut Binding) -> Result<T>,
    ) -> Result<T> {
        if !self.doc.start(origin) {
            return run(self);
        }
        let result = run(self);
        self.doc.end()?;
        result
    }

    pub fn field(&self) -> &Str {
        &self.field
    }

    fn unsupported(&mut self, reason: &str) {
        // Joining this replica's texts is a write too.
        self.keeps_texts = true;
        self.reason.get_or_insert_with(|| reason.into());
    }

    fn is_element(&self, id: TypeId) -> bool {
        matches!(self.doc.kind(id), TypeKind::XmlElement(_))
    }

    fn is_xml_text(&self, id: TypeId) -> bool {
        *self.doc.kind(id) == TypeKind::XmlText
    }

    /// The top-level element a top-level node was made from or written to.
    pub fn type_of(&self, node: &Node) -> Option<TypeId> {
        let id = self.mapping.type_of(node)?;
        let there =
            self.is_element(id) && !self.doc.is_gone(id) && self.doc.parent(id) == Some(self.root);
        there.then_some(id)
    }

    /// The top-level elements a transaction changed inside; none when it changed the fragment's own
    /// children, or anything that is not an element.
    pub fn changed_elements(&self, targets: &[TypeId]) -> Option<Vec<TypeId>> {
        let mut found = Vec::new();
        for target in targets {
            if *target == self.root {
                return None;
            }
            let mut target = *target;
            while let Some(parent) = self.doc.parent(target).filter(|parent| *parent != self.root) {
                target = parent;
            }
            if !self.is_element(target)
                || self.doc.id_of(target).is_none()
                || self.doc.is_gone(target)
            {
                return None;
            }
            if !found.contains(&target) {
                found.push(target);
            }
        }
        Some(found)
    }

    /// What a transaction changed is read again.
    pub fn forget_changed(&mut self, tx: usize) -> Result<()> {
        for id in self.doc.deleted_types(tx)?.into_iter().chain(self.doc.changed_types(tx)) {
            self.mapping.delete(id);
        }
        for id in self.doc.changed_parents(tx) {
            self.mapping.delete(id);
            self.supported.remove(&id);
        }
        Ok(())
    }
}
