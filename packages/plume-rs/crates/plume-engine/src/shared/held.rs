//! packages/plume/src/held-selection.ts, with packages/plume-yjs/src/tree.ts: selected blocks, cells or one node,
//! by the elements they are stored in.

use std::collections::HashMap;
use std::rc::Rc;

use plume_model::{Node, ResolvedPos, Result};
use plume_state::Selection;
use plume_yjs::{Id, TypeId, TypeKind};

use super::Binding;
use crate::block_selection::{as_blocks, select_range};
use crate::grid::{as_cells, select_cells};
use crate::names::Cx;
use crate::safely::safely;
use crate::util::missing;

#[derive(Clone, Debug)]
struct Block {
    element: TypeId,
    node: Node,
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

struct Place {
    pos: i64,
    parent: Node,
    index: usize,
}

struct Shown {
    children: Vec<TypeId>,
    places: HashMap<TypeId, usize>,
}

/// The elements the children of a node are of, by what the node is stored in; none when that cannot be told. What
/// a page that does not fit has, and the schema does not know, is not shown.
struct ShownBy<'a> {
    binding: &'a Binding,
    read: HashMap<TypeId, Option<Rc<Shown>>>,
}

impl ShownBy<'_> {
    fn of(&mut self, holder: TypeId, node: &Node) -> Option<Rc<Shown>> {
        let ShownBy { binding, read } = self;
        let shown = read.entry(holder).or_insert_with(|| {
            let is_known = |id: &TypeId| match binding.doc.kind(*id) {
                TypeKind::XmlElement(name) => binding.schema.node_type_units(name).is_ok(),
                _ => false,
            };
            let children = binding.children(holder).into_iter().flatten();
            let children: Vec<TypeId> = children.filter(is_known).collect();
            let is_each = children.len() <= node.child_count()
                && children.iter().zip(node.children()).all(|(id, own)| binding.has_name(*id, own));
            let places = children.iter().enumerate().map(|(index, id)| (*id, index)).collect();
            is_each.then(|| Rc::new(Shown { children, places }))
        });
        shown.clone()
    }
}

impl Binding {
    fn shown_by(&self) -> ShownBy<'_> {
        ShownBy { binding: self, read: HashMap::new() }
    }

    /// None for a selection in text.
    pub(super) fn hold(&self, doc: &Node, selection: &Selection) -> Option<Held> {
        if let Some(before) = self.stand_ins.held(selection) {
            return Some(before.clone());
        }
        let from = selection.from_pos();
        let kind = if as_cells(selection).is_some() {
            Kind::Cells
        } else if as_blocks(selection).is_some() {
            Kind::Blocks
        } else if selection.selected_node().is_some() && !from.parent().inline_content() {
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
                        let Some(child) = shown.children.get(index) else { return Ok(None) };
                        let before = shown.children[..index].to_vec();
                        levels.insert(0, Level { parent: holder, before });
                        holder = *child;
                    }
                    let Some(shown) = shown_in.of(holder, pos.parent()) else { return Ok(None) };
                    let before = shown.children[..index.min(shown.children.len())].to_vec();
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
            let element = if is_shown { Some(&holder) } else { shown.children.get(index) };
            let Some(element) = element.copied() else { return Ok(None) };
            let node = pos.node_after()?.ok_or_else(|| missing("a block"))?;
            let letters = self.letters(element)?;
            blocks.push(Block { element, node, letters, is_shown });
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
        // Its words were written into another's place, when someone moved it.
        let children = place.parent.children().enumerate();
        let mut same = children.filter(|(_, child)| **child == block.node).map(|(index, _)| index);
        let (Some(index), None) = (same.next(), same.next()) else { return Ok(Some(place)) };
        let content = place.parent.content();
        let pos = place.pos - content.offset_of(place.index)? + content.offset_of(index)?;
        Ok(Some(Place { pos, index, parent: place.parent.clone() }))
    }

    /// After any change from elsewhere, what is selected is the same blocks or cells as before, fewer if some are
    /// gone, or a caret; never another block. Only on a page with no line is there no place for a caret: its first
    /// object is selected until there is one.
    pub(super) fn select_held(&mut self, cx: &Cx, doc: &Node, held: &Held) -> Result<Selection> {
        let found = self.what_is_left(cx, doc, held).and_then(|left| match left {
            Some(selection) => Ok(Caret { selection, stands_in: false }),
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
        let Some(first) = places.iter().flatten().next() else { return Ok(None) };
        let left = places.iter().flatten();
        let left = left.filter(|own| held.kind == Kind::Cells || own.parent.ptr_eq(&first.parent));
        let mut left: Vec<i64> = left.map(|own| own.pos).collect();
        left.sort_unstable();
        let (start, last) = (left[0], left[left.len() - 1]);
        match held.kind {
            Kind::Node => Selection::node_at(doc, first.pos).map(Some),
            Kind::Cells => {
                let [anchor, head] = held.ends.map(|end| Some(places.get(end?)?.as_ref()?.pos));
                let (one, other) =
                    if held.ends[0] > held.ends[1] { (last, start) } else { (start, last) };
                let (anchor, head) = (anchor.unwrap_or(one), head.unwrap_or(other));
                select_cells(cx, doc.resolve(anchor)?, doc.resolve(head)?).map(Some)
            }
            Kind::Blocks => {
                let size = doc.node_at(last)?.ok_or_else(|| missing("a block"))?.node_size();
                select_range(cx, doc, start, last + size, held.backward).map(Some)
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
}
