//! Selections that stay where they are while others write.

use plume_model::{Node, Result};
use plume_state::{Selection, Transaction};
use plume_yjs::{Id, RelativePosition, Since, TypeId};

use super::held::{Held, says_anothers};
use super::{Binding, place_in};
use crate::names::Cx;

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
    /// The page `at` is in, for text.
    page: Option<Node>,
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

    /// Where the mapping has lost the line, to an error, it is found by where it stands.
    fn place_at(&self, doc: &Node, pos: i64) -> Result<RelativePosition> {
        let place = self.to_relative(doc, pos)?;
        let at = doc.resolve(pos)?;
        let parent = at.parent();
        if !parent.is_textblock() || parent.content().size() == 0 {
            return Ok(place);
        }
        let known = self.line_of(&place)?.and_then(|line| self.mapping.node(line));
        if known.is_some_and(|known| known.ptr_eq(parent)) {
            return Ok(place);
        }
        let Some(own) = self.line_at(doc, pos)? else { return Ok(place) };
        Ok(self.place_in_line(own, parent, at.parent_offset())?.unwrap_or(place))
    }

    /// A position in a line by the words and objects in it, without what is noted of them. None for a line that says
    /// something else.
    fn place_in_line(
        &self,
        line: TypeId,
        node: &Node,
        offset: i64,
    ) -> Result<Option<RelativePosition>> {
        let mut objects = node.children().filter(|child| !child.is_text());
        let children = self.children(line);
        let length = |child: &Option<TypeId>| {
            child.filter(|own| self.is_xml_text(*own)).map(|own| self.doc.len(own) as i64)
        };
        let size: i64 = children.iter().filter_map(length).sum();
        let texts = node.children().filter_map(Node::text);
        if size != texts.map(|text| text.len() as i64).sum::<i64>() {
            return Ok(None);
        }
        let mut left = offset;
        for child in &children {
            match (child, length(child)) {
                (Some(text), Some(length)) => {
                    if left <= length {
                        return self.doc.relative_position(*text, left, -1).map(Some);
                    }
                    left -= length;
                }
                _ => left -= objects.next().map_or(1, Node::node_size),
            }
            if left < 0 {
                return Ok(None);
            }
        }
        Ok(None)
    }

    /// The line a position is in, also when it is gone. None once what it was beside is collected.
    fn line_of(&self, place: &RelativePosition) -> Result<Option<TypeId>> {
        let line = match (place.item, place.of) {
            (Some(item), _) => self.doc.holder_of(item)?,
            (None, Some(of)) if self.doc.state_of(of.client) > of.clock => {
                self.doc.type_with(of)?
            }
            _ => None,
        };
        let line = match line {
            Some(text) if self.is_xml_text(text) => self.doc.parent(text),
            line => line,
        };
        Ok(line.filter(|line| self.is_element(*line)))
    }

    pub fn relative_selection(
        &self,
        doc: &Node,
        selection: &Selection,
    ) -> Result<RelativeSelection> {
        let at = (selection.anchor(), selection.head());
        let (kind, anchor, head);
        let mut letters = (None, None);
        let (mut held, mut page) = (None, None);
        if selection.is_text() {
            kind = Kind::Text;
            page = Some(doc.clone());
            anchor = self.place_at(doc, at.0)?;
            head = if at.0 == at.1 { anchor.clone() } else { self.place_at(doc, at.1)? };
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
        Ok(RelativeSelection { kind, anchor, head, letters, at, held, page })
    }

    /// The letter after a position at the start of a line. A line moved past another is written as new text in
    /// the old places, so that the line is still there does not say that its words are.
    fn first_letter(&self, place: &RelativePosition) -> Result<Option<Id>> {
        let Some(of) = place.of.filter(|_| place.item.is_none()) else { return Ok(None) };
        let text = self.doc.type_with(of)?.filter(|text| self.is_xml_text(*text));
        text.map_or(Ok(None), |text| Ok(self.doc.relative_position(text, 0, 0)?.item))
    }

    /// Whatever shows the page again selects by this (the rule is `select_held`'s). `since`: what there was
    /// as the change began, but for an undo.
    pub fn restore_selection(
        &mut self,
        tr: &mut Transaction,
        selection: &RelativeSelection,
        since: Option<&Since>,
        cx: &Cx,
    ) -> Result<()> {
        if !self.restore_held(tr, selection, cx)? {
            self.restore_ends(tr, selection, since)?;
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
        let at = self.to_absolute(&tr.doc, &selection.anchor)?;
        // Text beside blocks is on the page and not shown: a position may be past what is.
        let near = match at.filter(|at| *at <= tr.doc.content().size()) {
            Some(at) => at,
            None => tr.selection()?.from(),
        };
        let found = self.select_held(cx, &tr.doc, held, near)?;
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
        since: Option<&Since>,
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
        let recover = |place: &RelativePosition, letter, at, found| {
            let (Some(since), Some(page)) = (since, &selection.page) else { return Ok(found) };
            let was = page.resolve(at)?;
            if !was.parent().is_textblock() {
                return Ok(found);
            }
            if let Some(at) = found
                && self.is_there(&doc, place.item.or(letter).or(place.of), found)?
                && !says_anothers(page, was.parent(), doc.resolve(at)?.parent())
            {
                return Ok(found);
            }
            let Some(line) = self.line_of(place)? else { return Ok(found) };
            let offset = was.parent_offset();
            let now = self.caret_where_line_was(&doc, since, line, was.parent(), offset)?;
            Ok(now.or(found))
        };
        let anchor = recover(&selection.anchor, selection.letters.0, selection.at.0, anchor)?;
        let head = recover(&selection.head, selection.letters.1, selection.at.1, head)?;
        if let (Some(anchor), Some(head)) = (anchor.or(head), head.or(anchor)) {
            let (anchor, head) = (doc.resolve(anchor)?, doc.resolve(head)?);
            tr.set_selection(Selection::between(&anchor, &head, 0)?)?;
        }
        Ok(())
    }

    /// Whether what the position is beside is still in the page, in a line: then it is right as it is.
    fn is_there(&self, page: &Node, beside: Option<Id>, at: Option<i64>) -> Result<bool> {
        let Some(at) = at else { return Ok(false) };
        let is_line = page.resolve(at)?.parent().is_textblock();
        beside.filter(|_| is_line).map_or(Ok(false), |id| self.doc.has_item(id))
    }
}
