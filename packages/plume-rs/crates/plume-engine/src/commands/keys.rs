//! Keys that need no view: lists, quotes, code blocks, tabs, block shortcuts.

use plume_commands as commands;
use plume_model::{
    Fragment, LeafText, Mark, MarkType, Node, NodeType, ResolvedPos, Result, Str, Value,
};
use plume_state::{EditorState, Selection, Transaction};
use plume_transform::{Mappable, Mapping, join_point, lift_target};

use super::behaviours::hidden_in;
use super::clear::state_after;
use super::insert::href_of;
use super::pages::request;
use super::turn_into::{Into_, turn_into};
use super::{Dispatch, NO_ATTRS, caret_at, caught, change, depth_of, pm};
use crate::block_selection::{Range, block_range, blocks_between, select_range, slice_of};
use crate::copy_of::copies_of;
use crate::grid::cell_allows;
use crate::names::{Cx, Names, NodeRole};
use crate::util::{attr, missing, with_attr};

const TAB: u16 = 9;

/// Runs `next` after what `tr` already holds, adding its steps and selection to `tr`.
fn then(
    state: &EditorState,
    tr: &mut Transaction,
    next: impl FnOnce(&EditorState, Dispatch) -> Result<bool>,
) -> Result<bool> {
    let (applied, more) = caught(&state_after(state, tr)?, next)?;
    if let Some(more) = more {
        for step in &more.steps {
            tr.step(step.clone())?;
        }
        if more.selection_set() {
            let selection = more.selection()?.map(&tr.doc, &Mapping::new(Vec::new()))?;
            tr.set_selection(selection)?;
        }
    }
    Ok(applied)
}

/// TipTap's clearNodes for a caret: the block out of what wraps it, as a paragraph.
fn clear_nodes(names: &Names, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let Some(paragraph) = names.node(NodeRole::Paragraph) else { return Ok(false) };
    let from = state.selection().from_pos();
    let mut tr = state.tr();
    if let Some(range) = from.block_range(from)
        && let Some(target) = lift_target(&range)?
    {
        tr.lift(&range, target)?;
    }
    let selection = tr.selection()?;
    let pos = selection.from_pos().before(selection.from_pos().depth())?;
    if tr.doc.node_at(pos)?.is_some_and(|block| block.node_type() != paragraph) {
        tr.set_node_markup(pos, Some(paragraph), &NO_ATTRS, None)?;
    }
    if let Some(dispatch) = dispatch {
        dispatch(tr)?;
    }
    Ok(true)
}

/// A code block that is empty, or the first block of the document, becomes a paragraph.
pub fn code_block_backspace(
    names: &Names,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let anchor = state.selection().anchor_pos();
    if !state.selection().is_empty() || !names.is(anchor.parent(), NodeRole::CodeBlock) {
        return Ok(false);
    }
    if anchor.pos() != 1 && !anchor.parent().text_content()?.is_empty() {
        return Ok(false);
    }
    clear_nodes(names, state, dispatch)
}

/// An empty heading (or other textblock) at the start of the document becomes a paragraph.
pub fn clear_first_block(names: &Names, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let anchor = state.selection().anchor_pos();
    let (pos, parent) = (anchor.pos(), anchor.parent());
    if !state.selection().is_empty()
        || !parent.is_textblock()
        || !parent.text_content()?.is_empty()
        || names.is(parent, NodeRole::Paragraph)
    {
        return Ok(false);
    }
    let outer = if pos > 0 { state.doc().resolve(pos - 1)? } else { anchor.clone() };
    let isolating = outer.parent().node_type().spec().get("isolating").truthy();
    let at_start = if isolating && outer.parent().child_count() == 1 {
        anchor.parent_offset() == 0
    } else {
        Selection::at_start(state.doc())?.from() == pos
    };
    Ok(at_start && clear_nodes(names, state, dispatch)?)
}

/// Three Returns at the end of a code block leave it.
pub fn code_block_exit(names: &Names, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let from = state.selection().from_pos();
    let parent = from.parent();
    if !state.selection().is_empty()
        || !names.is(parent, NodeRole::CodeBlock)
        || from.parent_offset() != parent.content().size()
        || !parent.text_content()?.ends_with(&[10, 10])
    {
        return Ok(false);
    }
    let mut tr = state.tr();
    tr.delete(from.pos() - 2, from.pos())?;
    if !then(state, &mut tr, |state, dispatch| pm(state, dispatch, &commands::exit_code))? {
        return Ok(false);
    }
    if let Some(dispatch) = dispatch {
        dispatch(tr)?;
    }
    Ok(true)
}

/// ArrowDown at the end of a code or math block leaves it: onto the block after, or a new line when
/// it is the last block in its container.
pub fn code_block_arrow_down(state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let from = state.selection().from_pos();
    let parent = from.parent();
    if !state.selection().is_empty()
        || !parent.is_textblock()
        || !parent.node_type().spec().get("code").truthy()
        || from.parent_offset() != parent.content().size()
    {
        return Ok(false);
    }
    let after = from.after(from.depth())?;
    if state.doc().node_at(after)?.is_some() {
        return change(state, dispatch, |tr| {
            tr.set_selection(Selection::near(&state.doc().resolve(after)?, 1)?)
        });
    }
    pm(state, dispatch, &commands::exit_code)
}

/// An arrow that would put the caret in a closed toggle's hidden blocks: down (right) past the
/// toggle, up (left) to the end of its line. Left and right (`edge`) count only at the block's start
/// or end.
pub fn arrow_past_folds(
    names: &Names,
    dir: i64,
    edge: bool,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let Some(from) = state.selection().cursor() else { return Ok(false) };
    let doc = state.doc();
    if !from.parent().is_textblock() {
        return Ok(false);
    }
    let end = if dir > 0 { from.parent().content().size() } else { 0 };
    if edge && from.parent_offset() != end {
        return Ok(false);
    }
    let depth = from.depth();
    let beyond = doc.resolve(if dir > 0 { from.after(depth)? } else { from.before(depth)? })?;
    let Some(next) = Selection::find_from(&beyond, dir, true)? else { return Ok(false) };
    let Some(toggle) = hidden_in(names, next.from_pos())? else { return Ok(false) };
    let size = doc.node_at(toggle)?.ok_or_else(|| missing("a toggle"))?.node_size();
    let caret = if dir > 0 {
        Selection::find_from(&doc.resolve(toggle + size)?, 1, true)?
    } else {
        let line = Selection::find_from(&doc.resolve(toggle + 1)?, 1, true)?;
        line.map(|line| {
            let end = line.from_pos().end(line.from_pos().depth())?;
            Selection::text_at(doc, end, end)
        })
        .transpose()?
    };
    // Nothing past the toggle: the caret stays, and the key is still taken.
    let Some(caret) = caret else { return Ok(true) };
    change(state, dispatch, |tr| tr.set_selection(caret))
}

pub fn code_block_arrow_up(names: &Names, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let from = state.selection().from_pos();
    if !state.selection().is_empty()
        || !names.is(from.parent(), NodeRole::CodeBlock)
        || from.parent_offset() != 0
    {
        return Ok(false);
    }
    let before = from.before(from.depth())?;
    let Some(paragraph) = names.node(NodeRole::Paragraph).filter(|_| before == 0) else {
        return Ok(false);
    };
    change(state, dispatch, |tr| {
        tr.insert(before, paragraph.create(&NO_ATTRS, None, None)?)?;
        caret_at(tr, before + 1)
    })
}

/// The kinds of items, each with its lists.
fn item_kinds(names: &Names) -> Vec<(NodeType, &'static [NodeRole])> {
    let kinds: [(NodeRole, &'static [NodeRole]); 2] = [
        (NodeRole::ListItem, &[NodeRole::BulletList, NodeRole::OrderedList]),
        (NodeRole::TaskItem, &[NodeRole::TaskList]),
    ];
    let filled = kinds.into_iter();
    filled.filter_map(|(item, lists)| Some((names.node(item)?, lists))).collect()
}

/// TipTap's list keymap: Backspace at the start of a block right after a list joins it to the list's
/// last line; at the start of an item's first line the item is lifted.
pub fn list_backspace(names: &Names, state: &EditorState, mut dispatch: Dispatch) -> Result<bool> {
    let selection = state.selection();
    if !selection.is_empty() {
        return Ok(false);
    }
    let anchor = selection.anchor_pos();
    for (item, lists) in item_kinds(names) {
        let active = depth_of(state, Some(item))?.is_some();
        let previous = state.doc().resolve((anchor.pos() - 2).max(0))?;
        if !active && lists.iter().any(|role| names.is(previous.parent(), *role)) {
            let (start, end) = (anchor.before(anchor.depth())?, anchor.after(anchor.depth())?);
            let list = state.doc().resolve(start - 1)?;
            let mut last = None;
            list.parent().descendants(|node, pos, _, _| {
                if node.node_type() == item {
                    last = Some(pos);
                }
                true
            });
            let Some(last) = last else { continue };
            let target = state.doc().resolve(list.start(list.depth())? + last + 1)?;
            let target = target.end(target.depth())?;
            let mut tr = state.tr();
            tr.delete(start, end)?;
            tr.insert(target, anchor.parent().clone())?;
            caret_at(&mut tr, target + 1)?;
            then(state, &mut tr, |state, dispatch| {
                pm(state, dispatch, &commands::join_textblock_backward)
            })?;
            if let Some(dispatch) = dispatch {
                dispatch(tr)?;
            }
            return Ok(true);
        }
        if !active || anchor.parent_offset() != 0 {
            continue;
        }
        let depth = anchor.depth() - 1;
        if anchor.node(depth)?.node_type() != item || anchor.index(depth)? != 0 {
            continue;
        }
        let lift = |state: &EditorState, run| commands::lift_list_item(state, run, &[item]);
        if pm(state, super::again(&mut dispatch), &lift)? {
            return Ok(true);
        }
    }
    Ok(false)
}

fn item_depth(pos: &ResolvedPos, item: NodeType) -> Result<Option<i64>> {
    for depth in (1..=pos.depth()).rev() {
        if pos.node(depth)?.node_type() == item {
            return Ok(Some(depth));
        }
    }
    Ok(None)
}

/// TipTap's Delete at the end of an item whose nested list has an item with blocks of its own (a
/// branch): the nested list's items move up into this list, after this item.
pub fn hoist_branching_list(
    names: &Names,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let selection = state.selection();
    let from = selection.from_pos();
    if !selection.is_empty()
        || !from.parent().is_textblock()
        || from.parent_offset() != from.parent().content().size()
    {
        return Ok(false);
    }
    for (item, lists) in item_kinds(names) {
        let Some(depth) = item_depth(from, item)? else { continue };
        let Some(nested) = from.node(depth)?.maybe_child(from.index(depth)? + 1) else { continue };
        let branches = |child: &Node| child.node_type() == item && child.child_count() > 1;
        if !lists.iter().any(|role| names.is(nested, *role)) || !nested.children().any(branches) {
            continue;
        }
        let nested_pos = from.after(from.depth())?;
        if !state.doc().node_at(nested_pos)?.is_some_and(|node| node.ptr_eq(nested)) {
            continue;
        }
        return change(state, dispatch, |tr| {
            tr.delete(nested_pos, nested_pos + nested.node_size())?;
            let after = tr.mapping.map(from.after(depth)?, 1);
            tr.insert(after, nested.content().clone())?;
            let mapped = selection.map(&tr.doc, &tr.mapping)?;
            tr.set_selection(mapped)
        });
    }
    Ok(false)
}

/// TipTap's list keymap for Delete at the end of an item: the next item's line joins this one (a
/// nested list's first item when it is deeper, the outer list's next line when it is higher).
pub fn list_delete(names: &Names, state: &EditorState, mut dispatch: Dispatch) -> Result<bool> {
    let selection = state.selection();
    if !selection.is_empty() {
        return Ok(false);
    }
    let from = selection.from_pos();
    for (item, _) in item_kinds(names) {
        let Some(depth) = item_depth(from, item)? else { continue };
        if from.pos() + 1 != from.end(depth)? {
            continue;
        }
        let at = from.pos() + 3;
        let next = if at > state.doc().content().size() {
            None
        } else {
            item_depth(&state.doc().resolve(at)?, item)?
        };
        if next.is_some_and(|next| next > depth) {
            let mut tr = state.tr();
            caret_at(&mut tr, from.pos() + 4)?;
            let lifted =
                then(state, &mut tr, |state, dispatch| pm(state, dispatch, &commands::lift))?;
            let joined = lifted
                && then(state, &mut tr, |state, dispatch| {
                    pm(state, dispatch, &commands::join_backward)
                })?;
            if !joined {
                continue;
            }
            if let Some(dispatch) = dispatch {
                dispatch(tr)?;
            }
            return Ok(true);
        }
        if next.is_some_and(|next| next < depth) {
            return pm(state, dispatch, &commands::join_textblock_forward);
        }
        // JavaScript takes whatever this throws for a no.
        if let Ok(Some(tr)) = join_item_forward(state) {
            if let Some(dispatch) = super::again(&mut dispatch) {
                dispatch(tr)?;
            }
            return Ok(true);
        }
    }
    Ok(false)
}

/// TipTap's joinItemForward.
fn join_item_forward(state: &EditorState) -> Result<Option<Transaction>> {
    let point = join_point(state.doc(), state.selection().from(), 1)?;
    let Some(point) = point else { return Ok(None) };
    let place = state.doc().resolve(point)?;
    let isolating = |node: &Node| node.node_type().spec().get("isolating").truthy();
    match (place.node_before()?, place.node_after()?) {
        (Some(before), Some(after)) if !isolating(&before) && !isolating(&after) => {
            let mut tr = state.tr();
            tr.join(point, 2)?;
            Ok(Some(tr))
        }
        _ => Ok(None),
    }
}

/// TipTap's blockquote Backspace: a quote's later block leaves it, and a line after a quote joins the
/// quote's last line.
pub fn quote_backspace(names: &Names, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let from = state.selection().from_pos();
    let depth = from.depth() - 1;
    if !state.selection().is_empty() || from.parent_offset() != 0 || depth < 0 {
        return Ok(false);
    }
    let parent = from.node(depth)?;
    let Some(before) = from.index(depth)?.checked_sub(1) else { return Ok(false) };
    if names.is(parent, NodeRole::Quote) {
        return pm(state, dispatch, &commands::lift);
    }
    let previous = parent.child(before)?;
    if !names.is(previous, NodeRole::Quote)
        || !previous.last_child().is_some_and(Node::is_textblock)
    {
        return Ok(false);
    }
    change(state, dispatch, |tr| {
        let target = from.before(from.depth())? - 2;
        tr.replace(target, from.after(from.depth())?, &slice_of(from.parent().content().clone()))?;
        caret_at(tr, target)
    })
}

fn item_type(names: &Names, state: &EditorState) -> Result<Option<NodeType>> {
    for role in [NodeRole::TaskItem, NodeRole::ListItem] {
        if let Some(item) = names.node(role)
            && depth_of(state, Some(item))?.is_some()
        {
            return Ok(Some(item));
        }
    }
    Ok(None)
}

fn in_table(names: &Names, state: &EditorState) -> Result<bool> {
    let from = state.selection().from_pos();
    for depth in 1..=from.depth() {
        if names.is_table(from.node(depth)?) {
            return Ok(true);
        }
    }
    Ok(false)
}

fn nest(item: NodeType, outdent: bool, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    pm(state, dispatch, &|state, run| {
        if outdent {
            commands::lift_list_item(state, run, &[item])
        } else {
            commands::sink_list_item(state, run, &[item])
        }
    })
}

/// `nest` as if this were selected: what it did, for a transaction of the state's own.
fn nested(
    state: &EditorState,
    selection: Selection,
    item: NodeType,
    outdent: bool,
) -> Result<Option<Transaction>> {
    let mut there = state.tr();
    there.set_selection(selection)?;
    let there = state_after(state, &there)?;
    let (_, made) = caught(&there, |state, dispatch| nest(item, outdent, state, dispatch))?;
    let Some(made) = made else { return Ok(None) };
    let mut tr = state.tr();
    for step in &made.steps {
        tr.step(step.clone())?;
    }
    Ok(Some(tr))
}

/// Tab on a selected node never types over it: a list item moves and stays selected, an inline node
/// gets the tab after it, any other block stays as it is.
fn tab_on_selected_node(
    names: &Names,
    node: &Node,
    outdent: bool,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let (from, to) = (state.selection().from(), state.selection().to());
    if node.is_inline() {
        if outdent {
            return Ok(false);
        }
        return change(state, dispatch, |tr| {
            tr.insert_text_at(vec![TAB], to, to)?;
            caret_at(tr, to + 1)
        });
    }
    let item = node.node_type();
    if !names.is_item(node) {
        return Ok(!outdent);
    }
    let inside = Selection::near(&state.doc().resolve(from + 1)?, 1)?;
    let Some(mut tr) = nested(state, inside, item, outdent)? else { return Ok(!outdent) };
    let caret = tr.doc.resolve(tr.mapping.map(from + 1, 1))?;
    if let Some(depth) = item_depth(&caret, item)? {
        let selected = Selection::node_at(&tr.doc, caret.before(depth)?)?;
        tr.set_selection(selected)?;
    }
    if let Some(dispatch) = dispatch {
        dispatch(tr)?;
    }
    Ok(true)
}

/// Tab and Shift-Tab on selected blocks: list items nest or lift, and the blocks stay selected;
/// nothing ever types over them.
pub fn tab_on_blocks(
    cx: &Cx,
    outdent: bool,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let Some((from, to)) = block_range(state) else { return Ok(false) };
    let doc = state.doc();
    // Tab on a selected table goes into its first cell.
    // Lifting items out from under others can leave a selection that starts where no block does.
    let Some(single) = doc.node_at(from)? else { return Ok(true) };
    if !outdent && cx.is_table(&single) && from + single.node_size() == to {
        return change(state, dispatch, |tr| {
            tr.set_selection(Selection::near(&doc.resolve(from + 1)?, 1)?)
        });
    }
    let mut there = state.tr();
    there.set_selection(Selection::near(&doc.resolve(from + 1)?, 1)?)?;
    // With nothing to nest or lift the key is still taken.
    let Some(item) = item_type(cx, &state_after(state, &there)?)? else { return Ok(true) };
    let inside = Selection::between(&doc.resolve(from + 1)?, &doc.resolve(to - 1)?, 0)?;
    let Some(mut tr) = nested(state, inside, item, outdent)? else { return Ok(true) };
    let Some(dispatch) = dispatch else { return Ok(true) };
    let from = tr.mapping.map(from + 1, 1);
    let to = tr.mapping.map(to - 1, -1);
    let (first, last) = (tr.doc.resolve(from)?, tr.doc.resolve(to)?);
    let depth = first.shared_depth(to);
    let (mut start, mut end) = (from, to);
    if depth > 0 {
        start = first.before(item_depth(&first, item)?.unwrap_or(depth).max(1))?;
        end = last.after(item_depth(&last, item)?.unwrap_or(depth).max(1))?;
    }
    // Items of two depths come out as blocks of different parents: what holds them all.
    if !are_siblings(&tr.doc, start, end)? {
        let held = blocks_between(cx, &tr.doc, from, to)?;
        (start, end) = held.unwrap_or((0, tr.doc.content().size()));
    }
    let blocks = select_range(cx, &tr.doc, start, end, false)?;
    tr.set_selection(blocks)?;
    dispatch(tr)?;
    Ok(true)
}

fn are_siblings(doc: &Node, from: i64, to: i64) -> Result<bool> {
    let start = doc.resolve(from)?;
    let is_block = start.node_after()?.is_some_and(|node| node.is_block());
    Ok(from < to && is_block && start.same_parent(&doc.resolve(to)?))
}

/// Tab at the start of a list item nests it, elsewhere types a tab.
pub fn indent(names: &Names, state: &EditorState, mut dispatch: Dispatch) -> Result<bool> {
    let selection = state.selection();
    if let Some(node) = selection.selected_node() {
        return tab_on_selected_node(names, node, false, state, dispatch);
    }
    if let Some(item) = item_type(names, state)?
        && selection.from_pos().parent_offset() == 0
        && nest(item, false, state, super::again(&mut dispatch))?
    {
        return Ok(true);
    }
    if in_table(names, state)? {
        return Ok(false);
    }
    change(state, dispatch, |tr| tr.insert_text(vec![TAB]))
}

/// Shift-Tab lifts the item, or removes the tab before the caret; with nothing to outdent it is left
/// to the platform.
pub fn outdent(names: &Names, state: &EditorState, mut dispatch: Dispatch) -> Result<bool> {
    let selection = state.selection();
    if let Some(node) = selection.selected_node() {
        return tab_on_selected_node(names, node, true, state, dispatch);
    }
    if let Some(item) = item_type(names, state)?
        && selection.from_pos().parent_offset() == 0
        && nest(item, true, state, super::again(&mut dispatch))?
    {
        return Ok(true);
    }
    if in_table(names, state)? {
        return Ok(false);
    }
    let pos = selection.from();
    if pos > 0 && state.doc().text_between(pos - 1, pos, None, LeafText::Spec)? == [TAB] {
        return change(state, dispatch, |tr| tr.delete(pos - 1, pos));
    }
    Ok(false)
}

/// The blocks a block command acts on; a list item's first line stands for the whole item.
fn block_range_of(names: &Names, state: &EditorState) -> Result<Option<Range>> {
    if let Some(selected) = block_range(state) {
        return Ok(Some(selected));
    }
    let selection = state.selection();
    if selection.selected_node().is_some_and(Node::is_block) {
        return Ok(Some((selection.from(), selection.to())));
    }
    let range = selection.from_pos().block_range(selection.to_pos());
    let Some(range) = range else { return Ok(None) };
    if range.depth > 0 && names.is_item(range.parent()?) && range.start_index()? == 0 {
        return Ok(Some((range.from.before(range.depth)?, range.to.after(range.depth)?)));
    }
    Ok(Some((range.start()?, range.end()?)))
}

/// The selection after its blocks moved by `shift`, of the kind it was.
fn reselect(
    cx: &Cx,
    state: &EditorState,
    doc: &Node,
    range: Range,
    shift: i64,
) -> Result<Selection> {
    let selection = state.selection();
    if block_range(state).is_some() {
        return select_range(cx, doc, range.0 + shift, range.1 + shift, false);
    }
    if selection.selected_node().is_some() {
        return Selection::node_at(doc, selection.from() + shift);
    }
    let anchor = doc.resolve(selection.anchor() + shift)?;
    Selection::between(&anchor, &doc.resolve(selection.head() + shift)?, 0)
}

pub fn duplicate_block(cx: &Cx, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let Some(range) = block_range_of(cx, state)? else { return Ok(false) };
    let end = state.doc().resolve(range.1)?;
    let content = state.doc().slice(range.0, range.1)?.content;
    let index = end.parent_index();
    if !cell_allows(cx, end.parent(), index, index, &content)? {
        return Ok(false);
    }
    change(state, dispatch, |tr| {
        tr.insert(range.1, copies_of(&content)?)?;
        let copy = reselect(cx, state, &tr.doc, range, range.1 - range.0)?;
        tr.set_selection(copy)
    })
}

pub fn move_block(cx: &Cx, down: bool, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let Some((from, to)) = block_range_of(cx, state)? else { return Ok(false) };
    let place = state.doc().resolve(from)?;
    // None where the range ends in what holds the block it begins with: nothing is below it then.
    let end_index = state.doc().resolve(to)?.index(place.depth()).ok();
    let moved = state.doc().slice(from, to)?.content;
    let index = if down { end_index } else { place.parent_index().checked_sub(1) };
    // At the edge nothing moves, but the key is still taken.
    let Some(neighbour) = index.and_then(|index| place.parent().maybe_child(index)) else {
        return Ok(true);
    };
    if dispatch.is_none() {
        return Ok(true);
    }
    let size = neighbour.node_size();
    let neighbour = Fragment::from(neighbour.clone());
    let order = if down { neighbour.append(&moved) } else { moved.append(&neighbour) };
    let start = place.parent_index();
    let end = end_index.unwrap_or(0);
    let (first, last) = if down { (start, end + 1) } else { (start - 1, end) };
    // Nor where the parent cannot have them in that order, as an item begins with its line.
    if !place.parent().can_replace(first, last, &order)? {
        return Ok(true);
    }
    change(state, dispatch, |tr| {
        if down {
            tr.replace_with(from, to + size, order)?;
        } else {
            tr.replace_with(from - size, to, order)?;
        }
        let shift = if down { size } else { -size };
        let same = reselect(cx, state, &tr.doc, (from, to), shift)?;
        tr.set_selection(same)
    })
}

/// Asks the host to follow an inline node: the selected one, or one beside the caret.
pub fn open_node(
    node_type: NodeType,
    selected: bool,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let selection = state.selection();
    let from = selection.from_pos();
    let of_type = |node: &Node| node.node_type() == node_type;
    let link = if selected {
        selection.selected_node().cloned().filter(of_type)
    } else if selection.is_empty() {
        let after = from.node_after()?.filter(of_type);
        if after.is_some() { after } else { from.node_before()?.filter(of_type) }
    } else {
        None
    };
    let Some(link) = link else { return Ok(false) };
    change(state, dispatch, |tr| {
        let asked = Value::object([
            ("type", "openLink".into()),
            ("node", node_type.name().clone().into()),
            ("attrs", link.attrs().clone().into()),
        ]);
        request(tr, &[asked]);
        Ok(())
    })
}

/// Turns an attribute of the nearest node of the type around the selection from true to false.
pub fn flip_around(
    node_type: NodeType,
    attribute: &Str,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let Some(depth) = depth_of(state, Some(node_type))? else { return Ok(false) };
    let from = state.selection().from_pos();
    let attrs = from.node(depth)?.attrs();
    let flipped = with_attr(attrs, attribute, !attr(attrs, attribute).truthy());
    change(state, dispatch, |tr| tr.set_node_markup(from.before(depth)?, None, &flipped, None))
}

/// Folds or opens the nearest container around the selection that folds.
pub fn toggle_fold_around(names: &Names, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let from = state.selection().from_pos();
    for depth in (1..=from.depth()).rev() {
        let node = from.node(depth)?;
        if names.is_foldable(node) {
            let attrs = names.folded(node, names.is_closed(node))?;
            return change(state, dispatch, |tr| {
                tr.set_node_markup(from.before(depth)?, None, &attrs, None)
            });
        }
    }
    Ok(false)
}

/// Mod-k: the host's link editor for the selection, or for the link around the caret, which becomes
/// the selection. With neither, the key is left to the host.
pub fn edit_link(link: MarkType, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let selection = state.selection();
    let ask = |tr: &mut Transaction, href: Value| {
        let asked = Value::object([
            ("type", "host".into()),
            ("name", "editLink".into()),
            ("payload", Value::object([("href", href)])),
        ]);
        request(tr, &[asked]);
    };
    if !selection.is_empty() {
        let mut href = Value::Null;
        state.doc().nodes_between(selection.from(), selection.to(), |node, _, _, _| {
            if matches!(href, Value::Null)
                && let Some(mark) = link.is_in_set(node.marks())
            {
                let own = href_of(mark);
                href = if own.is_undefined() { Value::Null } else { own };
            }
            true
        })?;
        return change(state, dispatch, |tr| {
            ask(tr, href);
            Ok(())
        });
    }
    let from = selection.from_pos();
    let marks = state.stored_marks().cloned().unwrap_or_else(|| from.marks());
    let Some(mark) = link.is_in_set(&marks) else { return Ok(false) };
    let Some((start, end)) = mark_range(from, link)? else { return Ok(false) };
    change(state, dispatch, |tr| {
        tr.set_selection(Selection::text_at(state.doc(), start, end)?)?;
        ask(tr, href_of(mark));
        Ok(())
    })
}

/// TipTap's getMarkRange: the text around `pos` that carries the mark.
fn mark_range(pos: &ResolvedPos, mark_type: MarkType) -> Result<Option<Range>> {
    let parent = pos.parent();
    let has = |node: &Option<Node>| {
        node.as_ref().and_then(|node| mark_type.is_in_set(node.marks()).cloned())
    };
    let mut found = parent.child_after(pos.parent_offset())?;
    if has(&found.0).is_none() {
        found = parent.child_before(pos.parent_offset())?;
    }
    let (node, mut first, offset) = found;
    let mark: Option<Mark> = has(&node);
    let (Some(node), Some(mark)) = (node, mark) else { return Ok(None) };
    let mut from = pos.start(pos.depth())? + offset;
    let mut to = from + node.node_size();
    let mut last = first + 1;
    while first > 0 && mark.is_in_set(parent.child(first - 1)?.marks()) {
        first -= 1;
        from -= parent.child(first)?.node_size();
    }
    while let Some(next) = parent.maybe_child(last).filter(|next| mark.is_in_set(next.marks())) {
        to += next.node_size();
        last += 1;
    }
    Ok(Some((from, to)))
}

pub fn toggle_all_folds(names: &Names, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let mut folds = Vec::new();
    state.doc().descendants(|node, pos, _, _| {
        if names.is_foldable(node) {
            folds.push((pos, node.clone()));
        }
        true
    });
    if folds.is_empty() {
        return Ok(false);
    }
    let open = folds.iter().all(|(_, node)| names.is_closed(node));
    change(state, dispatch, |tr| {
        for (pos, node) in &folds {
            tr.set_node_markup(*pos, None, &names.folded(node, open)?, None)?;
        }
        Ok(())
    })
}

/// The block made a toggle, or the toggle or other folding container around it undone.
pub fn toggle_toggle(names: &Names, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let from = state.selection().from_pos();
    for depth in (1..=from.depth()).rev() {
        let node = from.node(depth)?;
        if !names.is_foldable(node) {
            continue;
        }
        if !names.is_toggle(node) {
            return pm(state, dispatch, &commands::lift);
        }
        let pos = from.before(depth)?;
        return change(state, dispatch, |tr| {
            tr.replace_with(pos, pos + node.node_size(), node.content().clone())
        });
    }
    let Some(tr) = turn_into(names, Into_::Toggle, None, state)? else { return Ok(false) };
    if let Some(dispatch) = dispatch {
        dispatch(tr)?;
    }
    Ok(true)
}

/// Notion's "Text": out of every list, as a paragraph.
pub fn turn_into_text(names: &Names, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let mut tr = state.tr();
    for _ in 0..state.selection().from_pos().depth() {
        let mut lifted = false;
        for role in [NodeRole::TaskItem, NodeRole::ListItem] {
            let Some(item) = names.node(role) else { continue };
            if then(state, &mut tr, |state, dispatch| nest(item, true, state, dispatch))? {
                lifted = true;
                break;
            }
        }
        if !lifted {
            break;
        }
    }
    let Some(paragraph) = names.node(NodeRole::Paragraph) else { return Ok(false) };
    let changed = then(state, &mut tr, |state, dispatch| {
        pm(state, dispatch, &|state, run| {
            commands::set_block_type(state, run, paragraph, &NO_ATTRS)
        })
    })?;
    if !changed && !tr.doc_changed() {
        return Ok(false);
    }
    if let Some(dispatch) = dispatch {
        dispatch(tr)?;
    }
    Ok(true)
}

/// First press: the block's text. A second press (or an empty block) is left to select all.
pub fn select_block_text(state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let selection = state.selection();
    let from = selection.from_pos();
    if selection.selected_node().is_some()
        || !from.same_parent(selection.to_pos())
        || !from.parent().is_textblock()
    {
        return Ok(false);
    }
    let (start, end) = (from.start(from.depth())?, from.end(from.depth())?);
    if start == end || (selection.from() == start && selection.to() == end) {
        return Ok(false);
    }
    change(state, dispatch, |tr| tr.set_selection(Selection::text_at(state.doc(), start, end)?))
}
