//! Selections that stay where they are while others write.

use std::cell::RefCell;
use std::collections::HashMap;

use plume_model::{Attrs, Node, Result, Value};
use plume_state::{Selection, Transaction};
use plume_yjs::{Id, RelativePosition, TypeId};

use super::held::Held;
use super::{Binding, place_in};
use crate::names::Cx;
use crate::util::strict_eq;

type Known = RefCell<HashMap<(usize, usize), Option<i64>>>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    Text,
    Node,
    All,
    /// Of the engine's own: it comes back as text.
    Other,
}

#[derive(Clone, Debug)]
pub struct RelativeSelection {
    kind: Kind,
    pub anchor: RelativePosition,
    pub head: RelativePosition,
    /// The letter after each, at the start of a line (`first_letter`).
    letters: (Option<Id>, Option<Id>),
    /// Where they were in the document of then.
    at: (i64, i64),
    /// The blocks or cells that are selected, or the node.
    held: Option<Held>,
}

impl Binding {
    /// y-prosemirror's walk to a position starts at the fragment's first child, which on a long page costs
    /// more than all else a keystroke does. This one starts in the innermost node it is in, where the
    /// walk arrives with the same rest.
    fn to_relative(&self, doc: &Node, pos: i64) -> Result<RelativePosition> {
        #[cfg(test)]
        super::tests::planted()?;
        let place = doc.resolve(pos)?;
        let top = if place.depth() > 0 { self.type_at(doc, place.index(0)?) } else { None };
        let size = |id| self.mapping.size(id);
        let Some(mut top) = top else { return self.doc.from_editor(pos, self.root, &size) };
        let mut depth = 1;
        while depth < place.depth() {
            let inner = self.element_at(top, place.node(depth)?, place.index(depth)?);
            let Some(inner) = inner else { break };
            top = inner;
            depth += 1;
        }
        let local = pos - place.before(depth)? - 1;
        if local > 0 {
            return self.doc.from_editor(local, top, &size);
        }
        match self.doc.first_type(top) {
            Some(first) if self.is_xml_text(first) => self.doc.relative_position(first, 0, -1),
            Some(first) => self.doc.position_before(first),
            None => self.doc.position_at_start(top),
        }
    }

    pub fn to_absolute(&mut self, doc: &Node, place: &RelativePosition) -> Result<Option<i64>> {
        #[cfg(test)]
        super::tests::planted()?;
        // What the position is in, the innermost first.
        let mut around = Vec::new();
        let mut at = self.doc.absolute_position(place, true)?.map(|(id, _)| id);
        while let Some(id) = at.filter(|id| *id != self.root) {
            if self.is_element(id) {
                around.push(id);
            }
            at = self.doc.parent(id);
        }
        let node_of = |id: TypeId| self.mapping.node(id).filter(|_| !self.doc.is_gone(id));
        let top = at.and_then(|_| around.pop());
        let node = top.and_then(node_of);
        let index = node.zip(top).and_then(|(node, top)| self.index_of(doc, top, node));
        let size = |id| self.mapping.size(id);
        let (Some(index), Some(mut top), Some(mut node)) = (index, top, node) else {
            return self.doc.to_editor(place, self.root, &size);
        };
        let mut start = doc.content().offset_of(index)? + 1;
        while let Some(next) = around.pop() {
            let Some(child) = node_of(next) else { break };
            let Some(at) = place_in(node, child) else { break };
            start += node.content().offset_of(at)? + 1;
            (top, node) = (next, child);
        }
        Ok(self.doc.to_editor(place, top, &size)?.map(|inner| start + inner))
    }

    pub fn relative_selection(
        &self,
        doc: &Node,
        selection: &Selection,
    ) -> Result<RelativeSelection> {
        let at = (selection.anchor(), selection.head());
        let (kind, anchor, head);
        let mut letters = (None, None);
        let mut held = None;
        if selection.is_text() {
            kind = Kind::Text;
            anchor = self.to_relative(doc, at.0)?;
            head = if at.0 == at.1 { anchor.clone() } else { self.to_relative(doc, at.1)? };
            letters = (self.first_letter(&anchor)?, self.first_letter(&head)?);
        } else {
            kind = if selection.is_all() {
                Kind::All
            } else if selection.selected_node().is_some() {
                Kind::Node
            } else {
                Kind::Other
            };
            held = self.hold(doc, selection);
            let size = |id| self.mapping.size(id);
            anchor = self.doc.from_editor(at.0, self.root, &size)?;
            head = self.doc.from_editor(at.1, self.root, &size)?;
        }
        Ok(RelativeSelection { kind, anchor, head, letters, at, held })
    }

    /// The letter after a position at the start of a line. A line moved past another is written as new text in
    /// the old places, so that the line is still there does not say that its words are.
    fn first_letter(&self, place: &RelativePosition) -> Result<Option<Id>> {
        let Some(of) = place.of.filter(|_| place.item.is_none()) else { return Ok(None) };
        let text = self.doc.type_with(of)?.filter(|text| self.is_xml_text(*text));
        text.map_or(Ok(None), |text| Ok(self.doc.relative_position(text, 0, 0)?.item))
    }

    /// Whatever shows the page again selects by this (the rule is `select_held`'s). `old`: what it was in, when
    /// its own positions still say something.
    pub fn restore_selection(
        &mut self,
        tr: &mut Transaction,
        selection: &RelativeSelection,
        old: Option<&Node>,
        cx: &Cx,
    ) -> Result<()> {
        if !self.restore_held(tr, selection, cx)? {
            self.restore_ends(tr, selection, old)?;
        }
        self.keep_to_text(tr, selection)
    }

    /// The page was read once more: a caret goes where the change takes it.
    pub fn restore_after(
        &mut self,
        tr: &mut Transaction,
        selection: &RelativeSelection,
        cx: &Cx,
    ) -> Result<()> {
        if self.restore_held(tr, selection, cx)? {
            Ok(())
        } else {
            self.keep_to_text(tr, selection)
        }
    }

    /// For blocks, cells and nodes: whether there were any.
    fn restore_held(
        &mut self,
        tr: &mut Transaction,
        selection: &RelativeSelection,
        cx: &Cx,
    ) -> Result<bool> {
        let Some(held) = &selection.held else { return Ok(false) };
        let found = self.select_held(cx, &tr.doc, held)?;
        tr.set_selection(found)?;
        Ok(true)
    }

    /// Where the line a caret was in is gone, ProseMirror may select the object that is next.
    fn keep_to_text(&mut self, tr: &mut Transaction, selection: &RelativeSelection) -> Result<()> {
        let now = tr.selection()?;
        if selection.kind != Kind::Text || now.is_text() {
            return Ok(());
        }
        let near = self.select_near(&tr.doc, now.from())?;
        tr.set_selection(near)
    }

    fn restore_ends(
        &mut self,
        tr: &mut Transaction,
        selection: &RelativeSelection,
        old: Option<&Node>,
    ) -> Result<()> {
        let doc = tr.doc.clone();
        if selection.kind == Kind::All {
            return tr.set_selection(Selection::all(&doc)?);
        }
        let place = |binding: &mut Binding, place: &RelativePosition| {
            if selection.kind == Kind::Text {
                return binding.to_absolute(&doc, place);
            }
            let mapping = &binding.mapping;
            binding.doc.to_editor(place, binding.root, &|id| mapping.size(id))
        };
        // Text the schema has no place for is in the page and not in the document: a position in it may be past
        // the document's end.
        let size = doc.content().size();
        if selection.kind != Kind::Text {
            for end in [&selection.anchor, &selection.head] {
                // Then the selection stays where the change itself left it.
                if self.to_absolute(&doc, end)?.is_some_and(|at| at > size) {
                    return Ok(());
                }
            }
        }
        let within = |at: Option<i64>| at.filter(|at| selection.kind != Kind::Text || *at <= size);
        let anchor = within(place(self, &selection.anchor)?);
        if selection.kind == Kind::Node {
            let Some(pos) = anchor else { return Ok(()) };
            let place = doc.resolve(pos)?;
            let selection = if place.node_after()?.is_some() {
                Selection::node(place)?
            } else {
                Selection::near(&place, 1)?
            };
            return tr.set_selection(selection);
        }
        let head = within(place(self, &selection.head)?);
        let recover = |place: &RelativePosition, letter, at, found| match old {
            Some(old) if !self.is_there(&doc, place.item.or(letter).or(place.of), found)? => {
                recovered(&doc, old, at, found)
            }
            _ => Ok(found),
        };
        let anchor = recover(&selection.anchor, selection.letters.0, selection.at.0, anchor)?;
        let head = recover(&selection.head, selection.letters.1, selection.at.1, head)?;
        if let (Some(anchor), Some(head)) = (anchor.or(head), head.or(anchor)) {
            let (anchor, head) = (doc.resolve(anchor)?, doc.resolve(head)?);
            tr.set_selection(Selection::between(&anchor, &head, 0)?)?;
        }
        Ok(())
    }

    /// Whether what the position is beside is still in the page, in a line: then it is right as it is. y-tiptap
    /// also looks for a line that says what the caret's did, and takes one further down for a line someone typed
    /// in.
    fn is_there(&self, page: &Node, beside: Option<Id>, at: Option<i64>) -> Result<bool> {
        let Some(at) = at else { return Ok(false) };
        let is_line = page.resolve(at)?.parent().is_textblock();
        beside.filter(|_| is_line).map_or(Ok(false), |id| self.doc.has_item(id))
    }
}

/// `recoverSelectionEndpoint`, for an end that is not there (`is_there`).
fn recovered(doc: &Node, old: &Node, at: i64, found: Option<i64>) -> Result<Option<i64>> {
    if at < 0 || at > old.content().size() {
        return Ok(found);
    }
    let misplaced = match found {
        None => true,
        Some(found) => (at > 1 && found <= 1) || is_misplaced(old, doc, at, found)?,
    };
    if !misplaced {
        return Ok(found);
    }
    Ok(moved_place(old, doc, at)?.or(found))
}

fn equal_attrs(a: &Attrs, b: &Attrs) -> bool {
    std::sync::Arc::ptr_eq(a, b)
        || (a.len() == b.len()
            && a.iter().all(|(key, own)| strict_eq(own, b.get(key).unwrap_or(&Value::Undefined))))
}

/// `isMisresolvedAfterStructuralChange`: a position that went into another block.
fn is_misplaced(old: &Node, new: &Node, at: i64, found: i64) -> Result<bool> {
    let (before, now) = (old.resolve(at)?, new.resolve(found)?);
    let (own, held) = (before.parent(), now.parent());
    if !own.is_textblock() {
        return Ok(false);
    }
    if !held.is_textblock()
        || own.text_content()? != held.text_content()?
        || (before.parent_offset() != 0 && now.parent_offset() == 0)
    {
        return Ok(true);
    }
    let at_start = before.parent_offset() == 0 && now.parent_offset() == 0;
    let suspicious = before.parent_offset() != now.parent_offset()
        || own.node_type() != held.node_type()
        || !equal_attrs(own.attrs(), held.attrs());
    if !at_start && !suspicious {
        return Ok(false);
    }
    Ok(moved_place(old, new, at)?.is_some_and(|expected| expected != found))
}

fn has_distinctive_attrs(node: &Node) -> bool {
    let specs = node.node_type().spec().get("attrs").as_object();
    node.attrs().iter().any(|(key, value)| {
        let spec = specs.and_then(|specs| specs.get(key)).and_then(Value::as_object);
        let default = spec.and_then(|spec| spec.iter().find(|(name, _)| name.is("default")));
        default.is_none_or(|(_, default)| !strict_eq(default, value))
    })
}

/// `findAbsolutePositionAfterStructuralChange`: the position in the block that moved, none when more
/// than one could be it.
pub(super) fn moved_place(old: &Node, new: &Node, at: i64) -> Result<Option<i64>> {
    moved_place_in(old, new, at, &RefCell::default())
}

/// `known`: what was found in a block for a level's, both by address. Up to four ways of looking may each come to
/// the same one.
fn moved_place_in(old: &Node, new: &Node, at: i64, known: &Known) -> Result<Option<i64>> {
    let (mut pos, mut target) = (0, 0);
    while let Some(child) = old.maybe_child(target).filter(|child| pos + child.node_size() <= at) {
        pos += child.node_size();
        target += 1;
    }
    let Some(own) = old.maybe_child(target) else { return Ok(None) };
    let before = old.resolve(at)?;
    let place = |start: i64, block: &Node| -> Result<Option<i64>> {
        if before.depth() == 0 {
            let end = start + block.node_size() - 1;
            return Ok(Some((start + 1).max((start + at - pos).min(end))));
        }
        if before.depth() > 1 {
            let level = before.node(1)?;
            let key = (level.id(), block.id());
            let found = known.borrow().get(&key).copied();
            let inner = match found {
                Some(inner) => inner,
                None => {
                    let at = before.pos() - before.start(1)?;
                    let inner = moved_place_in(level, block, at, known)?;
                    known.borrow_mut().insert(key, inner);
                    inner
                }
            };
            return Ok(inner.map(|inner| start + 1 + inner));
        }
        let within = before.parent_offset().min(block.content().size());
        Ok(block.is_textblock().then_some(start + 1 + within))
    };
    type Is<'a> = &'a dyn Fn(&Node) -> Result<bool>;
    let find = |is: Is, alone: bool| -> Result<Option<i64>> {
        let mut occurrence = 0;
        for child in old.children().take(target + 1) {
            occurrence += usize::from(is(child)?);
        }
        let (mut count, mut found, mut start) = (0, None, 0);
        for child in new.children() {
            if is(child)? {
                count += 1;
                if count == occurrence {
                    found = Some((start, child));
                }
            }
            start += child.node_size();
        }
        match found {
            Some((start, block)) if !alone || (occurrence, count) == (1, 1) => place(start, block),
            _ => Ok(None),
        }
    };
    let alike = |child: &Node| {
        child.node_type() == own.node_type() && equal_attrs(child.attrs(), own.attrs())
    };
    let text = own.text_content()?;
    let by_all = find(&|child| Ok(alike(child) && child.text_content()? == text), false)?;
    if by_all.is_some() {
        return Ok(by_all);
    }
    let same_type = |child: &Node| child.node_type() == own.node_type();
    let by_text = find(&|child| Ok(same_type(child) && child.text_content()? == text), false)?;
    if by_text.is_some() {
        return Ok(by_text);
    }
    if !own.is_textblock() || has_distinctive_attrs(own) {
        let by_attrs = find(&|child| Ok(alike(child)), true)?;
        if by_attrs.is_some() {
            return Ok(by_attrs);
        }
    }
    let grew = |child: &Node| {
        if !alike(child) || text.is_empty() {
            return Ok(false);
        }
        let other = child.text_content()?;
        Ok(!other.is_empty() && (text.starts_with(&other) || other.starts_with(&text)))
    };
    find(&grew, true)
}
