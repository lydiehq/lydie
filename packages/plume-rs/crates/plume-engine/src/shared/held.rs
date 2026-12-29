//! packages/plume/src/held-selection.ts, with packages/plume-yjs/src/tree.ts: selected blocks, cells or one node,
//! by the elements they are stored in.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use plume_model::{Node, ResolvedPos, Result};
use plume_state::Selection;
use plume_yjs::{Id, Since, TypeId, TypeKind};

use super::Binding;
use crate::block_selection::{as_blocks, select_range};
use crate::grid::{as_cells, head_of_own, select_cells};
use crate::names::Cx;
use crate::safely::safely;
use crate::util::missing;

#[derive(Clone, Debug)]
struct Block {
    element: TypeId,
    node: Node,
    /// All that were beside it, and what they were in.
    siblings: Arc<Shown>,
    parent: Node,
    /// Its first and last letter: a moved line is written into another's place, and leaves neither.
    letters: Vec<Id>,
    /// The line shown in a container that holds none.
    is_shown: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    Blocks,
    Cells,
    Node,
}

#[derive(Clone, Debug)]
struct Level {
    parent: TypeId,
    before: Vec<TypeId>,
}

#[derive(Clone, Debug)]
pub struct Held {
    kind: Kind,
    blocks: Vec<Block>,
    /// Of cells: which are the anchor's and the head's.
    ends: [Option<usize>; 2],
    backward: bool,
    /// What they are in, the innermost first, with what is before them there.
    around: Vec<Level>,
    /// Where they began, for when nothing else is known of them.
    from: i64,
}

impl Held {
    fn unknown(kind: Kind, from: i64) -> Held {
        let ends = [Some(0), Some(0)];
        Held { kind, blocks: Vec::new(), ends, backward: false, around: Vec::new(), from }
    }
}

/// What was selected when an object had to be, on a page with no line for a caret.
#[derive(Default)]
pub(super) struct StandIns(Vec<(Selection, Held)>);

impl StandIns {
    fn held(&self, selection: &Selection) -> Option<&Held> {
        self.0.iter().find(|(own, _)| own.ptr_eq(selection)).map(|(_, held)| held)
    }

    fn set(&mut self, selection: &Selection, held: Held) {
        // One is looked for right after the change that made it.
        if self.0.len() == 4 {
            self.0.remove(0);
        }
        self.0.push((selection.clone(), held));
    }
}

/// A caret, or on a page with no line the object that stands in for one.
struct Caret {
    selection: Selection,
    stands_in: bool,
}

fn caret_from(pos: &ResolvedPos) -> Result<Option<Selection>> {
    match Selection::find_from(pos, 1, true)? {
        Some(caret) => Ok(Some(caret)),
        None => Selection::find_from(pos, -1, true),
    }
}

fn caret_near(doc: &Node, pos: i64) -> Result<Caret> {
    if let Some(selection) = caret_from(&doc.resolve(pos.min(doc.content().size()))?)? {
        return Ok(Caret { selection, stands_in: false });
    }
    Ok(Caret { selection: Selection::at_start(doc)?, stands_in: true })
}

/// Where the words of a line start in the lines that say all of them since a change: those that say no more, and
/// those that end in them.
#[derive(Default)]
struct Brought {
    whole: Vec<i64>,
    joined: Vec<i64>,
}

/// Whether a line says now what another said before. Lines that change places are written so, each in the other's
/// words.
pub(super) fn says_anothers(page: &Node, was: &Node, now: &Node) -> bool {
    if now.ptr_eq(was) || now.content().size() == 0 || now.content() == was.content() {
        return false;
    }
    let mut is_anothers = false;
    page.descendants(|node, _, _, _| {
        if is_anothers {
            return false;
        }
        is_anothers = node.is_textblock() && node.content() == now.content();
        !node.is_textblock()
    });
    is_anothers
}

struct Place {
    pos: i64,
    parent: Node,
    index: usize,
}

/// By the index of a node in its parent, where text has no element.
#[derive(Debug)]
struct Shown {
    children: Vec<TypeId>,
    elements: Vec<Option<TypeId>>,
    places: HashMap<TypeId, usize>,
}

impl Shown {
    fn at(&self, index: usize) -> Option<TypeId> {
        self.elements.get(index).copied().flatten()
    }
}

/// The elements the children of a node are of, by what the node is stored in; none when that cannot be told. What
/// a page that does not fit has, and the schema does not know, is not shown.
struct ShownBy<'a> {
    binding: &'a Binding,
    read: HashMap<TypeId, Option<Arc<Shown>>>,
}

impl ShownBy<'_> {
    fn of(&mut self, holder: TypeId, node: &Node) -> Option<Arc<Shown>> {
        let ShownBy { binding, read } = self;
        let shown = read.entry(holder).or_insert_with(|| {
            let children = binding.known_children(holder);
            let nodes = node.children().enumerate().filter(|(_, own)| !own.is_text());
            let mut elements = vec![None; node.child_count()];
            let mut places = HashMap::new();
            for (id, (index, own)) in children.iter().zip(nodes) {
                if !binding.has_name(*id, own) {
                    return None;
                }
                elements[index] = Some(*id);
                places.insert(*id, index);
            }
            let is_each = places.len() == children.len();
            is_each.then(|| Arc::new(Shown { children, elements, places }))
        });
        shown.clone()
    }
}

impl Binding {
    fn shown_by(&self) -> ShownBy<'_> {
        ShownBy { binding: self, read: HashMap::new() }
    }

    /// The elements in a type that the schema knows.
    fn known_children(&self, holder: TypeId) -> Vec<TypeId> {
        let is_known = |id: &TypeId| match self.doc.kind(*id) {
            TypeKind::XmlElement(name) => self.schema.node_type_units(name).is_ok(),
            _ => false,
        };
        self.children(holder).into_iter().flatten().filter(is_known).collect()
    }

    /// None for a selection in text.
    pub(super) fn hold(&self, doc: &Node, selection: &Selection) -> Option<Held> {
        if let Some(before) = self.stand_ins.held(selection) {
            return Some(before.clone());
        }
        let kind = if as_cells(selection).is_some() {
            Kind::Cells
        } else if as_blocks(selection).is_some() {
            Kind::Blocks
        } else if selection.selected_node().is_some() {
            Kind::Node
        } else {
            return None;
        };
        let held = self.hold_blocks(doc, selection, kind);
        let held = safely("what is selected is not known", held).flatten();
        Some(held.unwrap_or_else(|| Held::unknown(kind, selection.from())))
    }

    fn hold_blocks(&self, doc: &Node, selection: &Selection, kind: Kind) -> Result<Option<Held>> {
        let from = selection.from_pos();
        let mut starts = Vec::new();
        let mut ends = [Some(0), Some(0)];
        let mut backward = false;
        if let Some(cells) = as_cells(selection) {
            starts.extend(selection.ranges().iter().map(|range| range.from.pos() - 1));
            starts.sort_unstable();
            let index_of = |pos| starts.iter().position(|start| *start == pos);
            ends = [index_of(cells.anchor.pos()), index_of(cells.head.pos())];
        } else if let Some(blocks) = as_blocks(selection) {
            backward = blocks.head < blocks.anchor;
            let (mut index, mut pos) = (from.parent_index(), selection.from());
            while pos < selection.to() {
                starts.push(pos);
                pos += from.parent().child(index)?.node_size();
                index += 1;
            }
        } else {
            starts.push(selection.from());
        }

        let mut shown_in = self.shown_by();
        let mut parents: HashMap<usize, TypeId> = HashMap::new();
        let mut blocks: Vec<Block> = Vec::new();
        let mut around = Vec::new();
        for start in starts {
            let pos = doc.resolve(start)?;
            let index = pos.parent_index();
            let holder = match parents.get(&pos.parent().id()) {
                Some(holder) => *holder,
                None => {
                    let mut holder = self.root;
                    let mut levels = Vec::new();
                    for depth in 0..pos.depth() {
                        let Some(shown) = shown_in.of(holder, pos.node(depth)?) else {
                            return Ok(None);
                        };
                        let index = pos.index(depth)?;
                        let Some(child) = shown.at(index) else { return Ok(None) };
                        let before = shown.children[..index].to_vec();
                        levels.insert(0, Level { parent: holder, before });
                        holder = child;
                    }
                    let Some(shown) = shown_in.of(holder, pos.parent()) else { return Ok(None) };
                    let is_before = |child: &&TypeId| shown.places[*child] < index;
                    let before = shown.children.iter().filter(is_before).copied().collect();
                    levels.insert(0, Level { parent: holder, before });
                    if blocks.is_empty() {
                        around = levels;
                    }
                    parents.insert(pos.parent().id(), holder);
                    holder
                }
            };
            let Some(shown) = shown_in.of(holder, pos.parent()) else { return Ok(None) };
            let is_shown = holder != self.root && shown.children.is_empty();
            let element = if is_shown { Some(holder) } else { shown.at(index) };
            let Some(element) = element else { return Ok(None) };
            let node = pos.node_after()?.ok_or_else(|| missing("a block"))?;
            let letters = self.letters(element)?;
            let (siblings, parent) = (shown, pos.parent().clone());
            blocks.push(Block { element, node, siblings, parent, letters, is_shown });
        }
        Ok(Some(Held { kind, blocks, ends, backward, around, from: selection.from() }))
    }

    fn texts(&self, element: TypeId, found: &mut Vec<TypeId>) {
        for child in self.children(element).into_iter().flatten() {
            if self.is_element(child) {
                self.texts(child, found);
            } else if self.is_xml_text(child) && self.doc.len(child) != 0 {
                found.push(child);
            }
        }
    }

    fn letters(&self, element: TypeId) -> Result<Vec<Id>> {
        let mut texts = Vec::new();
        self.texts(element, &mut texts);
        let (Some(first), Some(last)) = (texts.first(), texts.last()) else {
            return Ok(Vec::new());
        };
        let start = self.doc.relative_position(*first, 0, 0)?.item;
        let end = self.doc.relative_position(*last, self.doc.len(*last) as i64, -1)?.item;
        Ok([start, end].into_iter().flatten().collect())
    }

    fn place_of(
        &self,
        shown_in: &mut ShownBy,
        doc: &Node,
        element: TypeId,
    ) -> Result<Option<Place>> {
        let mut path = Vec::new();
        let mut at = element;
        while at != self.root {
            path.push(at);
            let parent = self.doc.parent(at).filter(|_| !self.doc.is_gone(at));
            let Some(parent) = parent else { return Ok(None) };
            at = parent;
        }
        let mut found = None;
        let (mut holder, mut parent, mut start) = (self.root, doc.clone(), 0);
        for each in path.into_iter().rev() {
            let shown = shown_in.of(holder, &parent);
            let index = shown.and_then(|shown| shown.places.get(&each).copied());
            let Some(index) = index else { return Ok(None) };
            let pos = start + parent.content().offset_of(index)?;
            let child = parent.child(index)?.clone();
            found = Some(Place { pos, parent, index });
            (holder, parent, start) = (each, child, pos + 1);
        }
        Ok(found)
    }

    fn find_held(
        &self,
        shown_in: &mut ShownBy,
        doc: &Node,
        block: &Block,
    ) -> Result<Option<Place>> {
        let place = self.place_of(shown_in, doc, self.doc.latest_type(block.element)?)?;
        let Some(place) = place else { return Ok(None) };
        if block.is_shown {
            let holder = place.parent.child(place.index)?.clone();
            let shown = holder.child_count() != 0;
            return Ok(shown.then(|| Place { pos: place.pos + 1, parent: holder, index: 0 }));
        }
        if block.letters.is_empty() {
            return Ok(Some(place));
        }
        for letter in &block.letters {
            if self.doc.has_item(*letter)? {
                return Ok(Some(place));
            }
        }
        if *place.parent.child(place.index)? == block.node {
            return Ok(Some(place));
        }
        // Its words were written into another's place, when someone moved it. One that said the same before is
        // another block.
        let mut others = HashSet::new();
        for (index, child) in block.parent.children().enumerate() {
            if *child == block.node
                && let Some(sibling) = block.siblings.at(index)
            {
                others.insert(self.doc.latest_type(sibling)?);
            }
        }
        let latest = self.doc.latest_type(block.element)?;
        let holder = self.doc.parent(latest).unwrap_or(self.root);
        let shown = shown_in.of(holder, &place.parent);
        let is_other = |index| {
            let own = shown.as_ref().and_then(|shown| shown.at(index));
            own.is_some_and(|own| others.contains(&own))
        };
        let children = place.parent.children().enumerate();
        let same = children.filter(|(index, child)| **child == block.node && !is_other(*index));
        let mut same = same.map(|(index, _)| index);
        let (Some(index), None) = (same.next(), same.next()) else { return Ok(Some(place)) };
        let content = place.parent.content();
        let pos = place.pos - content.offset_of(place.index)? + content.offset_of(index)?;
        Ok(Some(Place { pos, index, parent: place.parent.clone() }))
    }

    /// After any change from elsewhere, what is selected is the same blocks or cells as before, fewer if some are
    /// gone, or a caret; never another block. Of blocks someone added one between, those on the anchor's side of it
    /// stay. Only on a page with no line is there no place for a caret: its first object is selected until there is
    /// one. `near`: where the change left the selection, for the caret after an object in a line.
    pub(super) fn select_held(
        &mut self,
        cx: &Cx,
        doc: &Node,
        held: &Held,
        near: i64,
    ) -> Result<Selection> {
        let is_in_line = held.blocks.first().is_some_and(|own| own.parent.inline_content());
        let found = self.what_is_left(cx, doc, held).and_then(|left| match left {
            Some(selection) => Ok(Caret { selection, stands_in: false }),
            None if is_in_line => caret_near(doc, near),
            None => self.caret_where_held(doc, held),
        });
        if let Some(Caret { selection, stands_in }) =
            safely("what was selected is not found", found)
        {
            if stands_in {
                self.stand_ins.set(&selection, held.clone());
            }
            return Ok(selection);
        }
        self.select_near(doc, held.from)
    }

    /// The same for a caret: what it was in may be gone, and ProseMirror then selects the object that is next.
    pub(super) fn select_near(&mut self, doc: &Node, pos: i64) -> Result<Selection> {
        let Caret { selection, stands_in } = caret_near(doc, pos)?;
        if stands_in {
            self.stand_ins.set(&selection, Held::unknown(Kind::Node, pos));
        }
        Ok(selection)
    }

    fn what_is_left(&self, cx: &Cx, doc: &Node, held: &Held) -> Result<Option<Selection>> {
        let mut shown_in = self.shown_by();
        let places = held.blocks.iter().map(|block| self.find_held(&mut shown_in, doc, block));
        let places = places.collect::<Result<Vec<_>>>()?;
        let is_backward = match held.kind {
            Kind::Cells => held.ends[0] > held.ends[1],
            _ => held.backward,
        };
        let mut left = places.iter().flatten();
        let first = if is_backward { left.next_back() } else { left.next() };
        let Some(first) = first else { return Ok(None) };
        let left = places.iter().flatten();
        match held.kind {
            Kind::Node => Selection::node_at(doc, first.pos).map(Some),
            Kind::Cells => {
                let own: HashSet<i64> = left.map(|place| place.pos).collect();
                let [anchor, head] = held.ends.map(|end| Some(places.get(end?)?.as_ref()?.pos));
                let from = anchor.unwrap_or(first.pos);
                let select = |to| select_cells(cx, doc.resolve(from)?, doc.resolve(to)?);
                // Merged cells may reach further than the two at the ends.
                for to in [head, Some(head_of_own(doc, from, &own)?)].into_iter().flatten() {
                    let selection = select(to)?;
                    if selection.ranges().iter().all(|range| own.contains(&(range.from.pos() - 1)))
                    {
                        return Ok(Some(selection));
                    }
                }
                select(from).map(Some)
            }
            Kind::Blocks => {
                let own = left.filter(|place| place.parent.ptr_eq(&first.parent));
                let own: HashSet<usize> = own.map(|place| place.index).collect();
                let (mut from, mut to) = (first.index, first.index + 1);
                while from > 0 && own.contains(&(from - 1)) {
                    from -= 1;
                }
                while own.contains(&to) {
                    to += 1;
                }
                let content = first.parent.content();
                let start = first.pos - content.offset_of(first.index)?;
                let (begin, end) =
                    (start + content.offset_of(from)?, start + content.offset_of(to)?);
                select_range(cx, doc, begin, end, held.backward).map(Some)
            }
        }
    }

    /// A caret where they were, when none of them is left.
    fn caret_where_held(&self, doc: &Node, held: &Held) -> Result<Caret> {
        let mut shown_in = self.shown_by();
        for Level { parent, before } in &held.around {
            let (node, start) = if *parent == self.root {
                (doc.clone(), 0)
            } else {
                let Some(place) = self.place_of(&mut shown_in, doc, *parent)? else { continue };
                (place.parent.child(place.index)?.clone(), place.pos + 1)
            };
            let shown = shown_in.of(*parent, &node);
            let places = shown.as_ref().map(|shown| &shown.places);
            let mut now = before.iter().filter_map(|element| places?.get(element));
            let index = now.next_back().map_or(0, |now| now + 1);
            let offset = node.content().offset_of(index.min(node.child_count()))?;
            let pos = doc.resolve(start + offset)?;
            if let Some(selection) = caret_from(&pos)? {
                return Ok(Caret { selection, stands_in: false });
            }
        }
        caret_near(doc, held.from)
    }

    /// The element of the line a position is in, by where that stands on the page. What is after it may not be shown
    /// yet.
    pub(super) fn line_at(&self, doc: &Node, pos: i64) -> Result<Option<TypeId>> {
        let pos = doc.resolve(pos)?;
        if !pos.parent().is_textblock() {
            return Ok(None);
        }
        let mut holder = self.root;
        for depth in 0..pos.depth() {
            let (node, index) = (pos.node(depth)?, pos.index(depth)?);
            let children = self.known_children(holder);
            if children.len() <= index {
                return Ok(None);
            }
            let mut both = children.iter().zip(node.children()).take(index + 1);
            if !both.all(|(id, own)| self.has_name(*id, own)) {
                return Ok(None);
            }
            holder = children[index];
        }
        Ok(Some(holder))
    }

    /// The elements that are to go when a change did nothing but take some of a node's children away, by where they
    /// stand on the page as it was before; none for any other change. Of two that say the same `update_fragment` may
    /// take the other.
    pub(super) fn elements_gone(&self, before: &Node, after: &Node) -> Result<Vec<TypeId>> {
        let none = Vec::new();
        let (mut old, mut now) = (before.clone(), after.clone());
        let mut shown_in = self.shown_by();
        let mut path = Vec::new();
        while !old.is_textblock() {
            let change = old.content().change_to(now.content());
            let Some((start, old_end, new_end)) =
                change.filter(|(start, old_end, _)| start != old_end)
            else {
                return Ok(none);
            };
            if start == new_end {
                if now.child_count() == 0 {
                    return Ok(none);
                }
                let (mut holder, mut node) = (self.root, before.clone());
                for index in path {
                    let shown = shown_in.of(holder, &node);
                    let Some(shown) = shown.filter(|own| own.children.len() == node.child_count())
                    else {
                        return Ok(none);
                    };
                    (holder, node) = (shown.children[index], node.child(index)?.clone());
                }
                let shown = shown_in.of(holder, &node);
                let shown = shown.filter(|own| own.children.len() == node.child_count());
                return Ok(shown.map_or(none, |shown| shown.children[start..old_end].to_vec()));
            }
            if old_end != start + 1 || new_end != start + 1 {
                return Ok(none);
            }
            path.push(start);
            (old, now) = (old.child(start)?.clone(), now.child(start)?.clone());
        }
        Ok(none)
    }

    /// Whether the change brought it, or its last word.
    fn is_new(&self, element: TypeId, since: &Since) -> Result<bool> {
        let mut texts = Vec::new();
        self.texts(element, &mut texts);
        let last = match texts.last() {
            Some(last) => self.doc.relative_position(*last, self.doc.len(*last) as i64, -1)?.item,
            None => None,
        };
        Ok(last.or_else(|| self.doc.id_of(element)).is_some_and(|id| since.is_after(id)))
    }

    /// Whether the change did anything to its words.
    fn is_changed(&self, element: TypeId, since: &Since) -> bool {
        self.doc.id_of(element).is_some_and(|id| since.is_after(id))
            || self
                .children(element)
                .into_iter()
                .flatten()
                .any(|child| self.is_xml_text(child) && self.doc.is_touched(child, since))
    }

    /// Where a caret goes whose line is gone or says something else, or none for one that is right where it is.
    /// Another line that says the same is another line: only one that did not before the change is the caret's own,
    /// moved or made into something else.
    pub(super) fn caret_where_line_was(
        &self,
        doc: &Node,
        since: &Since,
        line: TypeId,
        was: &Node,
        offset: i64,
    ) -> Result<Option<i64>> {
        let mut shown_in = self.shown_by();
        let size = was.content().size();
        if size > 0 {
            let mut moved = Brought::default();
            self.lines_brought(&mut shown_in, (self.root, doc, 0), since, was, &mut moved)?;
            let own = if moved.whole.is_empty() { moved.joined } else { moved.whole };
            if let [start] = own[..] {
                return Ok(Some(start + offset));
            }
        }
        if !self.doc.is_gone(line) && self.doc.parent(line).is_some() {
            return Ok(None);
        }
        let mut gone = line;
        while gone != self.root {
            let Some(parent) = self.doc.parent(gone) else { return Ok(None) };
            let element = self.doc.element_before(gone, since);
            gone = parent;
            let holder = match parent == self.root {
                true => None,
                false => match self.place_of(&mut shown_in, doc, parent)? {
                    Some(place) => Some(place),
                    None => continue,
                },
            };
            let beside = match element {
                None => None,
                Some(element) => match self.place_of(&mut shown_in, doc, element)? {
                    Some(place) => Some(place),
                    None => continue,
                },
            };
            let pos = match (beside, holder) {
                (Some(place), _) => place.pos + place.parent.child(place.index)?.node_size(),
                (None, Some(place)) => place.pos + 1,
                (None, None) => 0,
            };
            let caret = caret_near(doc, pos)?.selection;
            let now = caret.from_pos().parent();
            // Made into something else, and typed in.
            let is_still = size > 0
                && now.inline_content()
                && now.content().size() >= offset
                && caret.from() >= pos
                && now.content().cut(0, offset)? == was.content().cut(0, offset)?;
            return Ok(Some(if is_still { caret.from() + offset } else { caret.from() }));
        }
        Ok(None)
    }

    /// Where the words of a line start in each line the change brought that says, or ends in, all of them.
    fn lines_brought(
        &self,
        shown_in: &mut ShownBy,
        (holder, node, start): (TypeId, &Node, i64),
        since: &Since,
        was: &Node,
        moved: &mut Brought,
    ) -> Result<()> {
        let Some(shown) = shown_in.of(holder, node) else { return Ok(()) };
        let mut inside = start + 1;
        for (index, child) in node.children().enumerate() {
            let at = inside;
            inside += child.node_size();
            let Some(element) = shown.at(index) else { continue };
            if !child.is_textblock() {
                self.lines_brought(shown_in, (element, child, at), since, was, moved)?;
                continue;
            }
            // At the end of another's too: two lines were made one.
            let past = child.content().size() - was.content().size();
            if past < 0 || child.content().cut(past, child.content().size())? != *was.content() {
                continue;
            }
            if past == 0 && self.is_changed(element, since) {
                moved.whole.push(at);
            } else if past > 0 && self.is_new(element, since)? {
                moved.joined.push(at + past);
            }
        }
        Ok(())
    }
}
