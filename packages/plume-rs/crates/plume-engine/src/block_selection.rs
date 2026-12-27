//! Whole sibling blocks, from the anchor block to the head block (positions before each).

use std::any::Any;
use std::sync::Arc;

use plume_model::{Fragment, Node, ResolvedPos, Result, Slice, Value};
use plume_state::{Bookmark, CustomBookmark, CustomSelection, EditorState, Selection, Transaction};
use plume_transform::Mappable;

use crate::commands::Dispatch;
use crate::names::{Cx, Names, NodeRole};
use crate::util::missing;

pub struct Blocks {
    cx: Cx,
    pub anchor: i64,
    pub head: i64,
}

fn size_at(doc: &Node, pos: i64) -> Result<i64> {
    Ok(doc.node_at(pos)?.ok_or_else(|| missing("a block"))?.node_size())
}

fn block_selection(cx: &Cx, doc: &Node, anchor: i64, head: i64) -> Result<Selection> {
    let from = doc.resolve(anchor.min(head))?;
    let last = anchor.max(head);
    let to = doc.resolve(last + size_at(doc, last)?)?;
    let kind = Arc::new(Blocks { cx: cx.clone(), anchor, head });
    let (start, end) = if head < anchor { (to, from) } else { (from, to) };
    Ok(Selection::custom(start, end, Vec::new(), kind))
}

/// `new BlockSelection`
pub fn select_blocks(cx: &Cx, doc: &Node, anchor: i64, head: i64) -> Result<Selection> {
    block_selection(cx, doc, anchor, head)
}

/// The sibling blocks from `from` to `to`, the anchor at the end when `backward`.
pub fn select_range(cx: &Cx, doc: &Node, from: i64, to: i64, backward: bool) -> Result<Selection> {
    let before = doc.resolve(to)?.node_before()?.ok_or_else(|| missing("a block"))?;
    let last = to - before.node_size();
    if backward {
        block_selection(cx, doc, last, from)
    } else {
        block_selection(cx, doc, from, last)
    }
}

/// The sibling blocks that cover `a` to `b`: the block itself when both are in one, the container
/// when they are in different ones. A list item's first line stands for the item.
pub fn select_around(cx: &Cx, doc: &Node, a: i64, b: i64) -> Result<Option<Selection>> {
    let Some(mut range) = blocks_between(cx, doc, a, b)? else { return Ok(None) };
    while size_at(doc, range.0)? == range.1 - range.0 {
        let block = doc.resolve(range.0)?;
        if block.depth() == 0 || block.parent_index() != 0 || !cx.is_item(block.parent()) {
            break;
        }
        range = (block.before(block.depth())?, block.after(block.depth())?);
    }
    select_range(cx, doc, range.0, range.1, a > b).map(Some)
}

/// The blocks between two mapped positions, or a caret near where they were.
fn resolved(cx: &Cx, doc: &Node, from: i64, to: i64, backward: bool) -> Result<Selection> {
    let size = doc.content().size();
    if from < to && to <= size {
        let start = doc.resolve(from)?;
        let block = start.node_after()?.is_some_and(|node| node.is_block());
        if block && start.same_parent(&doc.resolve(to)?) {
            return select_range(cx, doc, from, to, backward);
        }
    }
    Selection::near(&doc.resolve(from.min(size))?, 1)
}

impl CustomSelection for Blocks {
    fn id(&self) -> &'static str {
        "plumeBlocks"
    }

    fn as_any(&self) -> &dyn Any {
        self
    }

    fn eq(&self, _own: &Selection, other: &Selection) -> bool {
        as_blocks(other).is_some_and(|other| (other.anchor, other.head) == (self.anchor, self.head))
    }

    fn map(&self, own: &Selection, doc: &Node, mapping: &dyn Mappable) -> Result<Selection> {
        let (from, to) = (mapping.map(own.from(), 1), mapping.map(own.to(), -1));
        resolved(&self.cx, doc, from, to, self.head < self.anchor)
    }

    fn to_json(&self, _own: &Selection) -> Value {
        Value::object([
            ("type", self.id().into()),
            ("anchor", self.anchor.into()),
            ("head", self.head.into()),
        ])
    }

    fn bookmark(&self, own: &Selection) -> Result<Bookmark> {
        let backward = self.head < self.anchor;
        let (from, to) = (own.from(), own.to());
        Ok(Bookmark::Custom(Arc::new(BlockBookmark { cx: self.cx.clone(), from, to, backward })))
    }
}

struct BlockBookmark {
    cx: Cx,
    from: i64,
    to: i64,
    backward: bool,
}

impl CustomBookmark for BlockBookmark {
    fn map(&self, mapping: &dyn Mappable) -> Bookmark {
        Bookmark::Custom(Arc::new(BlockBookmark {
            cx: self.cx.clone(),
            from: mapping.map(self.from, 1),
            to: mapping.map(self.to, -1),
            backward: self.backward,
        }))
    }

    fn resolve(&self, doc: &Node) -> Result<Selection> {
        resolved(&self.cx, doc, self.from, self.to, self.backward)
    }
}

pub fn as_blocks(selection: &Selection) -> Option<&Blocks> {
    selection.as_custom()?.as_any().downcast_ref()
}

pub type Range = (i64, i64);

/// Rows, cells and columns are not blocks of their own: a range among them stands for the block they
/// are in. So does a nested list alone, which is its item's.
fn liftable(names: &Names, pos: &ResolvedPos, depth: i64) -> Result<bool> {
    if depth == 0 {
        return Ok(false);
    }
    let parent = pos.node(depth)?;
    let role = parent.node_type().spec().get("tableRole");
    if role.truthy() || names.is_table_part(parent) || names.is(parent, NodeRole::ColumnList) {
        return Ok(true);
    }
    let own = if depth < pos.depth() { Some(pos.node(depth + 1)?) } else { None };
    Ok(own.is_some_and(|own| names.is_list(own)) && !names.is_list(parent))
}

/// The sibling blocks that cover the document from `a` to `b`.
fn blocks_between(names: &Names, doc: &Node, a: i64, b: i64) -> Result<Option<Range>> {
    let (from, to) = (doc.resolve(a.min(b))?, doc.resolve(a.max(b))?);
    let Some(range) = from.block_range(&to) else { return Ok(None) };
    let mut depth = range.depth;
    while liftable(names, &from, depth)? {
        depth -= 1;
    }
    if depth == range.depth {
        return Ok(Some((range.start()?, range.end()?)));
    }
    Ok(Some((from.before(depth + 1)?, to.after(depth + 1)?)))
}

/// One level out: the block that holds the range.
fn lifted(names: &Names, doc: &Node, range: Range) -> Result<Option<Range>> {
    let from = doc.resolve(range.0)?;
    if from.depth() == 0 {
        return Ok(None);
    }
    blocks_between(names, doc, from.before(from.depth())?, from.after(from.depth())?)
}

fn block_at(doc: &Node, pos: i64) -> Result<Range> {
    Ok((pos, pos + size_at(doc, pos)?))
}

/// The positions before the anchor block and the head block. A block selected as a node counts, an
/// image or another object does not.
fn ends_of(selection: &Selection) -> Option<Range> {
    if let Some(blocks) = as_blocks(selection) {
        return Some((blocks.anchor, blocks.head));
    }
    let node = selection.selected_node()?;
    (node.is_block() && !node.is_atom()).then(|| (selection.from(), selection.from()))
}

/// The selection reaches from its anchor block to the block at `pos`.
pub fn extend_blocks(cx: &Cx, pos: i64, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let doc = state.doc();
    let Some((anchor, _)) = ends_of(state.selection()) else { return Ok(false) };
    let anchor = block_at(doc, anchor)?;
    let backward = pos < anchor.0;
    let (from, to) = if backward { (pos, anchor.1) } else { (anchor.0, pos) };
    let Some(range) = blocks_between(cx, doc, from, to)? else { return Ok(false) };
    if let Some(dispatch) = dispatch {
        let mut tr = state.tr();
        tr.set_selection(select_range(cx, doc, range.0, range.1, backward)?)?;
        dispatch(tr)?;
    }
    Ok(true)
}

/// Escape: the top-level block the selection is in. With blocks already selected the key is the
/// host's.
pub fn select_block(cx: &Cx, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let selection = state.selection();
    if as_blocks(selection).is_some() {
        return Ok(false);
    }
    let doc = state.doc();
    let (from, to) = (selection.from_pos(), selection.to_pos());
    let made = if from.depth() == 0 && to.depth() == 0 {
        let around = select_around(cx, doc, selection.from(), selection.to() - 1)?;
        let Some(blocks) = around else { return Ok(false) };
        blocks
    } else {
        let anchor = from.before(1)?;
        let head = if to.depth() == 0 {
            to.pos() - to.node_before()?.map_or(0, |node| node.node_size())
        } else {
            to.before(1)?
        };
        if dispatch.is_none() {
            return Ok(true);
        }
        select_blocks(cx, doc, anchor, head)?
    };
    if let Some(dispatch) = dispatch {
        let mut tr = state.tr();
        tr.set_selection(made)?;
        dispatch(tr)?;
    }
    Ok(true)
}

fn scrolled(
    state: &EditorState,
    dispatch: Dispatch,
    make: impl FnOnce(&mut Transaction) -> Result<()>,
) -> Result<bool> {
    if let Some(dispatch) = dispatch {
        let mut tr = state.tr();
        make(&mut tr)?;
        tr.scroll_into_view();
        dispatch(tr)?;
    }
    Ok(true)
}

fn beside(doc: &Node, range: Range, down: bool) -> Result<Option<Node>> {
    let edge = doc.resolve(if down { range.1 } else { range.0 })?;
    if down { edge.node_after() } else { edge.node_before() }
}

/// The head moves one block on, growing the selection or, on the anchor's other side, shrinking it.
/// Past the first or last block of a container, the container itself becomes the selected block and
/// the head moves on from there.
pub fn extend(cx: &Cx, down: bool, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let doc = state.doc();
    let Some((anchor, head)) = ends_of(state.selection()) else { return Ok(false) };
    let mut anchor = block_at(doc, anchor)?;
    let mut head = block_at(doc, head)?;
    loop {
        if let Some(next) = beside(doc, head, down)? {
            let shrinking = if down { head.0 < anchor.0 } else { head.1 > anchor.1 };
            let range = match (shrinking, down) {
                (true, true) => (head.1, anchor.1),
                (true, false) => (anchor.0, head.0),
                (false, true) => (anchor.0, head.1 + next.node_size()),
                (false, false) => (head.0 - next.node_size(), anchor.1),
            };
            let made = select_range(cx, doc, range.0, range.1, shrinking == down)?;
            return scrolled(state, dispatch, |tr| tr.set_selection(made));
        }
        let Some(outer) = lifted(cx, doc, head)? else { return Ok(true) };
        (anchor, head) = (outer, outer);
    }
}

/// The block beside the head alone, out of containers at their edges.
pub fn move_selection(
    cx: &Cx,
    down: bool,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let Some(blocks) = as_blocks(state.selection()) else { return Ok(false) };
    let doc = state.doc();
    let mut head = block_at(doc, blocks.head)?;
    loop {
        let next = beside(doc, head, down)?;
        if next.is_none()
            && let Some(outer) = lifted(cx, doc, head)?
        {
            head = outer;
            continue;
        }
        let from = match &next {
            None => head.0,
            Some(_) if down => head.1,
            Some(next) => head.0 - next.node_size(),
        };
        let size = match &next {
            Some(next) => next.node_size(),
            None => size_at(doc, from)?,
        };
        return scrolled(state, dispatch, |tr| {
            tr.set_selection(select_range(cx, doc, from, from + size, false)?)
        });
    }
}

/// The caret at the end of the anchor block's text. Never a new line in place of the blocks.
pub fn enter(state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let Some(blocks) = as_blocks(state.selection()) else { return Ok(false) };
    let (from, to) = block_at(state.doc(), blocks.anchor)?;
    let caret = Selection::find_from(&state.doc().resolve(to)?, -1, true)?;
    match caret.filter(|caret| caret.from() > from) {
        Some(caret) => scrolled(state, dispatch, |tr| tr.set_selection(caret)),
        None => Ok(true),
    }
}

/// The blocks go, and a list all of whose items went.
pub fn remove(state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let selection = state.selection();
    if as_blocks(selection).is_none() {
        return Ok(false);
    }
    scrolled(state, dispatch, |tr| tr.delete_range(selection.from(), selection.to()))
}

/// Typing with blocks selected replaces them with a line of the text.
pub fn type_over_blocks(state: &EditorState, text: &[u16]) -> Result<Option<Transaction>> {
    let selection = state.selection();
    let schema = state.schema();
    let block = schema.top_node_type().content_match().default_type();
    let Some(block) = block.filter(|block| block.is_textblock()) else { return Ok(None) };
    if as_blocks(selection).is_none() {
        return Ok(None);
    }
    let text = if text.is_empty() { None } else { Some(Fragment::from(schema.text(text, None)?)) };
    let mut tr = state.tr();
    let line = block.create(&Value::Null, text, None)?;
    tr.replace_with(selection.from(), selection.to(), line)?;
    let caret = Selection::find_from(&tr.doc.resolve(selection.from())?, 1, true)?;
    if let Some(caret) = caret {
        let end = caret.from_pos().end(caret.from_pos().depth())?;
        let caret = Selection::text_at(&tr.doc, end, end)?;
        tr.set_selection(caret)?;
    }
    Ok(Some(tr))
}

/// The range of the selected blocks, if blocks are selected.
pub fn block_range(state: &EditorState) -> Option<Range> {
    let selection = state.selection();
    as_blocks(selection).map(|_| (selection.from(), selection.to()))
}

pub fn slice_of(content: impl Into<Fragment>) -> Slice {
    Slice::new(content.into(), 0, 0)
}
