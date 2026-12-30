//! A page kept in Yjs: the document's nodes and marks in a `Y.XmlFragment`, the way y-prosemirror has
//! them. It must write the very bytes `packages/plume-yjs` writes, so the code follows it function by
//! function. What the session does with it is in `session/shared.rs`.

mod awareness;
pub mod base64;
mod convert;
mod held;
mod kept;
mod late;
mod place;
mod prepend;
mod reconcile;
pub mod sha256;
#[cfg(test)]
mod tests;
mod unsupported;

use std::collections::{HashMap, HashSet};

use plume_model::{Node, NodeType, Result, Schema, Str};
use plume_yjs::{Doc, Origin, TypeId, TypeKind, UndoManager};

use crate::empty_line::empty_line_of;
use crate::names::{Names, NodeRole};

pub use awareness::Awareness;
pub use convert::mark_name;
pub use place::RelativeSelection;

/// Whether two top-level blocks are one node, as a block and its copy may be until one changes.
fn is_twin(doc: &Node, node: &Node) -> bool {
    doc.children().filter(|own| own.ptr_eq(node)).nth(1).is_some()
}

/// Where a node is in its parent, when it is there once.
fn place_in(parent: &Node, node: &Node) -> Option<usize> {
    let mut found = parent.children().enumerate().filter(|(_, own)| own.ptr_eq(node));
    let (index, _) = found.next()?;
    found.next().is_none().then_some(index)
}

#[derive(Clone)]
pub struct Down {
    pub element: TypeId,
    pub node: Node,
    pub index: usize,
    pub is_projected: bool,
}

/// An element in the page, with all it is in, the outermost first, as they were before a change.
#[derive(Clone)]
pub struct Place {
    pub top: TypeId,
    pub steps: Vec<Down>,
}

/// What came from the embedder.
pub const REMOTE: Origin = Origin(1);
/// What was written for a transaction of the session's, which undo takes back.
pub const BINDING: Origin = Origin(2);
pub const UNDO: Origin = Origin(3);
/// Content that does not fit, taken out.
const SYNC: Origin = Origin(4);
/// What someone typed in a line that was written again, carried over to the new one.
const LATE: Origin = Origin(5);

pub const MISSING: &str = "updates the page builds on are missing";
const NOT_SHOWN: &str = "the page could not be shown";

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

    pub fn follow(&mut self, id: TypeId, node: Node) {
        self.set(id, Mapped::Node(node));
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
    /// Tables and rows, which get no line.
    of_cells: Vec<NodeType>,
    pub mapping: Mapping,
    /// Content the schema has no place for is left out and locks the page, where y-prosemirror deletes it
    /// for everyone.
    guard: bool,
    /// Whether the schema has a place for all the page holds.
    pub fits: bool,
    /// What it has none for; none while updates the page builds on are missing.
    misfit: Option<String>,
    /// Elements that held nothing unsupported since they last changed.
    supported: HashSet<TypeId>,
    /// What the schema lacks for a top-level element, as of its last change.
    verdicts: HashMap<TypeId, Option<String>>,
    /// Empty containers shown without a line while updates were missing (`filler_of`).
    bare: HashSet<TypeId>,
    stand_ins: held::StandIns,
    late: late::LateLetters,
    pub undo: UndoManager<RelativeSelection>,
    pub awareness: Awareness,
    pub has_content: bool,
}

impl Binding {
    pub fn of(doc: Doc, field: Str, names: &Names, guard: bool, now: i64) -> Result<Binding> {
        let of_cells = [names.node(NodeRole::Table), names.node(NodeRole::TableRow)];
        let binding = Binding::new(doc, field, names.schema, guard, now)?;
        Ok(Binding { of_cells: of_cells.into_iter().flatten().collect(), ..binding })
    }

    fn new(doc: Doc, field: Str, schema: Schema, guard: bool, now: i64) -> Result<Binding> {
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
            of_cells: Vec::new(),
            mapping: Mapping::default(),
            guard,
            fits: true,
            misfit: None,
            supported: HashSet::new(),
            verdicts: HashMap::new(),
            bare: HashSet::new(),
            stand_ins: held::StandIns::default(),
            late: late::LateLetters::default(),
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

    /// Before anything can be written: what is wrong is said once the change is over (`judge`).
    pub fn unfit(&mut self) {
        self.fits = false;
        self.misfit = None;
    }

    /// What is shown is behind the page: until it is shown nothing can be written.
    pub fn lock(&mut self) {
        self.fits = false;
        self.misfit = (!self.doc.has_gap()).then(|| NOT_SHOWN.into());
    }

    /// What was found of the page's blocks may be from before a change that failed.
    pub fn forget_verdicts(&mut self) {
        self.supported.clear();
        self.verdicts.clear();
    }

    pub fn would_fit(&mut self) -> bool {
        self.find_misfit().is_none()
    }

    /// Asks again, of a page that did not fit. Reads the fragment, and changes nothing.
    pub fn judge(&mut self) {
        if self.fits {
            return;
        }
        let reason = self.find_misfit();
        self.fits = reason.is_none();
        self.misfit = reason.filter(|_| !self.doc.has_gap());
    }

    fn find_misfit(&mut self) -> Option<String> {
        let mut at = Some(self.schema.top_node_type().content_match());
        let types = self.children(self.root);
        for own in &types {
            let Some(id) = own.filter(|own| self.is_element(*own)) else {
                return Some("the page has text outside any block".into());
            };
            let known = self.verdicts.get(&id).cloned();
            let verdict = known.unwrap_or_else(|| self.misfit_in(id));
            // What is empty now may only be waiting (`filler_of`).
            if !self.doc.has_gap() {
                self.verdicts.insert(id, verdict.clone());
            }
            if verdict.is_some() {
                return verdict;
            }
            let TypeKind::XmlElement(name) = self.doc.kind(id) else { continue };
            let node_type = self.schema.node_type_units(name).ok();
            at = at.zip(node_type).and_then(|(at, node_type)| at.match_type(node_type));
        }
        let fits = types.is_empty() || at.is_some_and(|at| at.valid_end());
        (!fits).then(|| "the page's blocks do not fit the schema".into())
    }

    /// The same for a program.
    pub fn code(&self) -> Option<&'static str> {
        if self.fits {
            None
        } else if self.misfit.is_none() {
            Some("updates-missing")
        } else {
            Some("does-not-fit")
        }
    }

    pub fn is_open(&self) -> bool {
        self.fits
    }

    /// Why the page can only be read.
    pub fn reason(&self) -> Option<&str> {
        self.misfit.as_deref()
    }

    fn is_element(&self, id: TypeId) -> bool {
        matches!(self.doc.kind(id), TypeKind::XmlElement(_))
    }

    fn is_xml_text(&self, id: TypeId) -> bool {
        *self.doc.kind(id) == TypeKind::XmlText
    }

    /// The top-level element the top-level node at `index` was made from or written to.
    pub fn type_at(&self, doc: &Node, index: usize) -> Option<TypeId> {
        let node = doc.maybe_child(index)?;
        let id = if is_twin(doc, node) {
            let types = self.top_types(doc)?;
            types.get(index).copied().flatten()?
        } else {
            self.mapping.type_of(node)?
        };
        let there = self.is_element(id)
            && self.mapping.node(id).is_some_and(|own| own.ptr_eq(node))
            && !self.doc.is_gone(id)
            && self.doc.parent(id) == Some(self.root);
        there.then_some(id)
    }

    /// Where in `doc` the node of a top-level element is.
    pub fn index_of(&self, doc: &Node, id: TypeId, node: &Node) -> Option<usize> {
        if is_twin(doc, node) {
            return self.top_types(doc)?.iter().position(|own| *own == Some(id));
        }
        doc.children().position(|own| own.ptr_eq(node))
    }

    /// The page's own children, while there are as many as the document has.
    fn top_types(&self, doc: &Node) -> Option<Vec<Option<TypeId>>> {
        let types = self.children(self.root);
        (types.len() == doc.child_count()).then_some(types)
    }

    /// What an element without children is shown with. Not while updates are missing: its line may be among
    /// them.
    fn filler_of(&self, id: TypeId) -> Result<Vec<Node>> {
        let TypeKind::XmlElement(name) = self.doc.kind(id) else { return Ok(Vec::new()) };
        let Ok(node_type) = self.schema.node_type_units(name) else { return Ok(Vec::new()) };
        if !self.guard
            || self.doc.len(id) != 0
            || self.of_cells.contains(&node_type)
            || self.doc.has_gap()
        {
            return Ok(Vec::new());
        }
        empty_line_of(node_type)
    }

    /// `filler_of`, for an element whose node is kept.
    fn fill(&mut self, id: TypeId) -> Result<Vec<Node>> {
        if let TypeKind::XmlElement(name) = self.doc.kind(id)
            && self.guard
            && self.doc.len(id) == 0
            && self.doc.has_gap()
            && self.schema.node_type_units(name).is_ok()
        {
            self.bare.insert(id);
        }
        self.filler_of(id)
    }

    /// Once no update is missing, what was shown bare is read again: the one that came may have been about
    /// another part of the page, and only what changed is read. Whether there was any.
    pub fn read_bare(&mut self) -> bool {
        if self.bare.is_empty() || self.doc.has_gap() {
            return false;
        }
        for id in std::mem::take(&mut self.bare) {
            let mut at = Some(id);
            while let Some(own) = at.filter(|own| self.is_element(*own)) {
                self.mapping.delete(own);
                at = self.doc.parent(own);
            }
        }
        true
    }

    /// The child of `parent` at `index` has this element, when the mapping has the two for each other.
    pub(super) fn element_at(&self, id: TypeId, parent: &Node, index: usize) -> Option<TypeId> {
        let node = parent.maybe_child(index)?;
        let own = self.mapping.type_of(node).filter(|own| self.is_element(*own))?;
        let there = !self.doc.is_gone(own)
            && self.doc.parent(own) == Some(id)
            && place_in(parent, node) == Some(index);
        there.then_some(own)
    }

    /// The innermost elements a transaction changed, with what each is in; none when it changed the
    /// fragment's own children, or anything that is not an element.
    pub fn changed_elements(&self, targets: &[TypeId], doc: &Node) -> Option<Vec<Place>> {
        let mut found: Vec<Vec<TypeId>> = Vec::new();
        for target in targets {
            let mut path = Vec::new();
            let mut target = *target;
            while target != self.root {
                if self.doc.id_of(target).is_none() || self.doc.is_gone(target) {
                    return None;
                }
                if self.is_element(target) {
                    path.push(target);
                } else if !path.is_empty() {
                    return None;
                }
                target = self.doc.parent(target)?;
            }
            path.reverse();
            let last = *path.last()?;
            if !found.iter().any(|own| own.last() == Some(&last)) {
                found.push(path);
            }
        }
        let changed: HashSet<TypeId> =
            found.iter().filter_map(|path| path.last().copied()).collect();
        // One in another that has changed too goes with that one.
        let innermost = |path: &&Vec<TypeId>| {
            !path[..path.len() - 1].iter().any(|element| changed.contains(element))
        };
        let places = found.iter().filter(innermost).map(|path| self.place_down(path, doc));
        let places: Vec<Place> = places.collect();
        // One that is read again from further out may have others in it.
        let last = |place: &Place| place.steps.last().map(|step| step.element);
        let read: Vec<TypeId> = places.iter().filter_map(last).collect();
        let mut kept: Vec<Place> = Vec::new();
        for (index, place) in places.iter().enumerate() {
            let inner = place.steps.split_last().map_or(&[][..], |(_, outer)| outer);
            let is_read = inner.iter().any(|step| read.contains(&step.element));
            let again = places[..index].iter().any(|other| last(other) == last(place));
            if !is_read && !again {
                kept.push(place.clone());
            }
        }
        Some(kept)
    }

    /// Down to the last element that the mapping and the page agree on.
    fn place_down(&self, path: &[TypeId], doc: &Node) -> Place {
        let mut steps: Vec<Down> = Vec::new();
        for element in path {
            let Some(node) = self.mapping.node(*element) else { break };
            let index = match steps.last() {
                Some(step) => place_in(&step.node, node),
                None => self.index_of(doc, *element, node),
            };
            let Some(index) = index else { break };
            let is_projected =
                self.mapping.projected.get(element).is_some_and(|own| own.ptr_eq(node));
            steps.push(Down { element: *element, node: node.clone(), index, is_projected });
        }
        Place { top: path[0], steps }
    }

    /// What a transaction changed is read again.
    pub fn forget_changed(&mut self, tx: usize) -> Result<()> {
        for id in self.doc.deleted_types(tx)?.into_iter().chain(self.doc.changed_types(tx)) {
            self.mapping.delete(id);
        }
        for id in self.doc.changed_parents(tx) {
            self.mapping.delete(id);
            self.supported.remove(&id);
            self.verdicts.remove(&id);
        }
        Ok(())
    }
}
