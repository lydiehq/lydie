//! Toggles as Notion has them: a container that folds and whose first block is its line.

use plume_model::{Fragment, Node, NodeRange, ResolvedPos, Result, Value};
use plume_state::{EditorState, Selection, Transaction};
use plume_transform::{Mappable, lift_target};

use super::{NO_ATTRS, caret_at};
use crate::names::{Names, NodeRole};
use crate::util::{missing, with_attr};

type Made = Result<Option<Transaction>>;

/// The toggle whose line holds the caret.
fn toggle_of_line(names: &Names, pos: &ResolvedPos) -> Result<Option<(Node, i64)>> {
    if !pos.parent().is_textblock() || pos.depth() < 2 {
        return Ok(None);
    }
    let depth = pos.depth() - 1;
    let node = pos.node(depth)?;
    if !names.is_toggle(node) || pos.index(depth)? != 0 {
        return Ok(None);
    }
    Ok(Some((node.clone(), pos.before(depth)?)))
}

/// What Enter leaves beside a toggle: another toggle, or a paragraph beside a toggle heading.
fn sibling(names: &Names, toggle: &Node, content: Fragment) -> Result<Node> {
    let line = toggle.first_child().ok_or_else(|| missing("a toggle's line"))?;
    let paragraph = names.needed(NodeRole::Paragraph)?.create(&NO_ATTRS, Some(content), None)?;
    if names.is(line, NodeRole::Heading) {
        return Ok(paragraph);
    }
    let fold = names.fold_of(toggle).ok_or_else(|| missing("a fold"))?;
    let own = names.toggle.as_ref().map(|own| own.attributes.clone()).unwrap_or_default();
    let closed = names.fold_value(toggle.node_type(), false, Some(toggle))?;
    let attrs = with_attr(&own, &fold.attribute, closed);
    toggle.node_type().create(&attrs, Some(paragraph.into()), None)
}

/// Enter in a toggle's line: an empty toggle becomes text; at the start of the line the toggle moves
/// down below an empty one; a closed toggle starts the next toggle with the text after the caret, an
/// open one goes on inside.
pub fn toggle_enter(names: &Names, state: &EditorState) -> Made {
    let selection = state.selection();
    let from = selection.from_pos();
    if !selection.is_empty() || from.parent().node_type().spec().get("code").truthy() {
        return Ok(None);
    }
    let Some((toggle, pos)) = toggle_of_line(names, from)? else { return Ok(None) };
    let line = from.parent();
    let mut tr = state.tr();
    if line.content().size() == 0 && toggle.child_count() == 1 {
        let paragraph = names.needed(NodeRole::Paragraph)?.create(&NO_ATTRS, None, None)?;
        tr.replace_with(pos, pos + toggle.node_size(), paragraph)?;
        caret_at(&mut tr, pos + 1)?;
        return Ok(Some(tr));
    }
    if line.content().size() > 0 && from.parent_offset() == 0 {
        let empty = sibling(names, &toggle, Fragment::empty())?;
        let place = state.doc().resolve(pos)?;
        let index = place.parent_index();
        if !place.parent().can_replace_with(index, index, empty.node_type(), None)? {
            return Ok(None);
        }
        let caret = from.pos() + empty.node_size();
        tr.insert(pos, empty)?;
        caret_at(&mut tr, caret)?;
        return Ok(Some(tr));
    }
    if !names.is_closed(&toggle) {
        return Ok(None);
    }
    let rest = line.content().cut(from.parent_offset(), line.content().size())?;
    let next = sibling(names, &toggle, rest)?;
    tr.delete(from.pos(), from.end(from.depth())?)?;
    let at = tr.mapping.map(pos + toggle.node_size(), 1);
    tr.insert(at, next)?;
    if let Some(caret) = Selection::find_from(&tr.doc.resolve(at)?, 1, true)? {
        let start = caret.from_pos().start(caret.from_pos().depth())?;
        caret_at(&mut tr, start)?;
    }
    Ok(Some(tr))
}

/// Backspace at the start of a toggle's line: no longer a toggle, its blocks stay where they are.
pub fn toggle_backspace(names: &Names, state: &EditorState) -> Made {
    let selection = state.selection();
    if !selection.is_empty() || selection.from_pos().parent_offset() != 0 {
        return Ok(None);
    }
    let toggle = toggle_of_line(names, selection.from_pos())?;
    let Some((toggle, pos)) = toggle else { return Ok(None) };
    let mut tr = state.tr();
    tr.replace_with(pos, pos + toggle.node_size(), toggle.content().clone())?;
    caret_at(&mut tr, pos + 1)?;
    Ok(Some(tr))
}

/// Code and math keep their own text: they are never joined with a line.
fn is_line(names: &Names, node: &Node) -> bool {
    names.is(node, NodeRole::Paragraph) || names.is(node, NodeRole::Heading)
}

fn can_join_lines(names: &Names, line: &Node, next: &Node) -> Result<bool> {
    let count = line.child_count();
    Ok(is_line(names, line)
        && is_line(names, next)
        && line.can_replace(count, count, next.content())?)
}

/// The end of what `node` (at `pos`) shows: its last textblock, a closed toggle's line, or the node
/// itself when that is all there is to see.
fn visible_end(names: &Names, doc: &Node, node: &Node, pos: i64) -> Result<Selection> {
    let caret = |pos| Selection::text_at(doc, pos, pos);
    if node.is_textblock() {
        return caret(pos + node.node_size() - 1);
    }
    if names.is_closed(node) {
        let line = node.first_child().filter(|line| line.is_textblock() && names.is_toggle(node));
        return line
            .map_or_else(|| Selection::node_at(doc, pos), |line| caret(pos + line.node_size()));
    }
    let Some(last) = node.last_child().filter(|_| !node.is_atom()) else {
        return Selection::node_at(doc, pos);
    };
    if names.is_table(node) {
        let found = Selection::find_from(&doc.resolve(pos + node.node_size() - 1)?, -1, true)?;
        return found.map_or_else(|| Selection::node_at(doc, pos), Ok);
    }
    visible_end(names, doc, last, pos + node.node_size() - 1 - last.node_size())
}

fn is_isolating(node: &Node) -> bool {
    node.node_type().spec().get("isolating").truthy()
}

fn cut_before(pos: &ResolvedPos) -> Result<Option<ResolvedPos>> {
    if is_isolating(pos.parent()) {
        return Ok(None);
    }
    for depth in (0..pos.depth()).rev() {
        if pos.index(depth)? > 0 {
            return pos.doc().resolve(pos.before(depth + 1)?).map(Some);
        }
        if is_isolating(pos.node(depth)?) {
            return Ok(None);
        }
    }
    Ok(None)
}

fn lift_first_block(tr: &mut Transaction, container_pos: i64) -> Result<bool> {
    let container = tr.doc.node_at(container_pos)?;
    let Some(size) = container.as_ref().and_then(Node::first_child).map(Node::node_size) else {
        return Ok(false);
    };
    let start = tr.doc.resolve(container_pos + 1)?;
    let range = start.block_range(&tr.doc.resolve(container_pos + 1 + size)?);
    let Some(range) = range else { return Ok(false) };
    let Some(target) = lift_target(&range)? else { return Ok(false) };
    tr.lift(&range, target)?;
    Ok(true)
}

/// Backspace at the start of a block right after a container that folds: text joins the line shown
/// above it, never two containers into one.
pub fn backspace_after_fold(names: &Names, state: &EditorState) -> Made {
    let Some(from) = state.selection().cursor() else { return Ok(None) };
    if !from.parent().is_textblock() || from.parent_offset() != 0 {
        return Ok(None);
    }
    let Some(cut) = cut_before(from)? else { return Ok(None) };
    let Some(before) = cut.node_before()?.filter(|node| names.may_fold(Some(node))) else {
        return Ok(None);
    };
    let mut tr = state.tr();
    if cut.depth() < from.depth() - 1 {
        let container = from.node(cut.depth() + 1)?;
        if !names.may_fold(Some(container)) && !names.is(container, NodeRole::Quote) {
            return Ok(None);
        }
        return Ok(lift_first_block(&mut tr, cut.pos())?.then_some(tr));
    }
    let block = from.parent();
    let start = from.before(from.depth())?;
    let end = visible_end(names, state.doc(), &before, cut.pos() - before.node_size())?;
    if end.is_text() && can_join_lines(names, end.from_pos().parent(), block)? {
        tr.delete(start, start + block.node_size())?;
        tr.insert(end.from(), block.content().clone())?;
        caret_at(&mut tr, end.from())?;
        return Ok(Some(tr));
    }
    if block.content().size() == 0 {
        tr.delete(start, start + block.node_size())?;
    }
    let mapped = end.map(&tr.doc, &tr.mapping)?;
    tr.set_selection(mapped)?;
    Ok(Some(tr))
}

/// Delete at the end of such a container's last line (or a closed toggle's line), or before a toggle.
pub fn delete_at_fold_edge(names: &Names, state: &EditorState) -> Made {
    let Some(from) = state.selection().cursor() else { return Ok(None) };
    if !from.parent().is_textblock() || from.pos() != from.end(from.depth())? {
        return Ok(None);
    }
    let mut hidden = false;
    let mut cut = None;
    for depth in (0..from.depth()).rev() {
        let parent = from.node(depth)?;
        let index = from.index(depth)?;
        if index + 1 < parent.child_count() {
            // What follows a closed toggle's line is hidden: look past the toggle.
            if names.is_toggle(parent) && names.is_closed(parent) && index == 0 {
                hidden = true;
            } else {
                cut = Some(from.doc().resolve(from.after(depth + 1)?)?);
                break;
            }
        }
        if is_isolating(parent) {
            break;
        }
    }
    let mut tr = state.tr();
    let after = cut.as_ref().map(ResolvedPos::node_after).transpose()?.flatten();
    let (Some(cut), Some(after)) = (cut, after) else { return Ok(hidden.then_some(tr)) };
    let block = from.parent();
    if !hidden && !names.may_fold(cut.node_before()?.as_ref()) {
        // ProseMirror would lift a toggle's line out and make the next block its line.
        if !names.is_toggle(&after) || block.content().size() == 0 {
            return Ok(None);
        }
    }
    let end = cut.pos() + after.node_size();
    if names.is_toggle(&after) {
        tr.replace_with(cut.pos(), end, after.content().clone())?;
        return Ok(Some(tr));
    }
    if after.is_textblock()
        && (can_join_lines(names, block, &after)? || after.content().size() == 0)
    {
        tr.delete(cut.pos(), end)?;
        tr.insert(from.pos(), after.content().clone())?;
        caret_at(&mut tr, from.pos())?;
        return Ok(Some(tr));
    }
    if (names.may_fold(Some(&after)) || names.is(&after, NodeRole::Quote))
        && lift_first_block(&mut tr, cut.pos())?
    {
        return Ok(Some(tr));
    }
    let selected = Selection::node_at(&tr.doc, cut.pos())?;
    tr.set_selection(selected)?;
    Ok(Some(tr))
}

/// The sibling blocks the selection stands for, or none where Tab keeps another meaning.
fn selected_blocks(names: &Names, state: &EditorState) -> Result<Option<NodeRange>> {
    let selection = state.selection();
    let (from, to) = (selection.from_pos(), selection.to_pos());
    if let Some(node) = selection.selected_node() {
        if node.is_inline() {
            return Ok(None);
        }
    } else if selection.is_text() {
        if from.parent().ptr_eq(to.parent()) && !is_line(names, from.parent()) {
            return Ok(None);
        }
    } else {
        return Ok(None);
    }
    for depth in 1..=from.depth() {
        let node = from.node(depth)?;
        if names.is_table(node) || names.is_row(node) || names.is_cell(node) {
            return Ok(None);
        }
    }
    let Some(mut range) = from.block_range(to) else { return Ok(None) };
    // Blocks whose first child is their line: a caret on that line stands for the whole block.
    let owns_line = |node: &Node| {
        names.is_toggle(node) || names.is_item(node) || names.is(node, NodeRole::Quote)
    };
    while range.depth > 0 && range.start_index()? == 0 && owns_line(range.parent()?) {
        range = NodeRange::new(range.from.clone(), range.to.clone(), range.depth - 1);
    }
    let parent = range.parent()?;
    if names.is(parent, NodeRole::ColumnList) {
        return Ok(None);
    }
    for index in range.start_index()?..range.end_index()? {
        if names.is(parent.child(index)?, NodeRole::ColumnList) {
            return Ok(None);
        }
    }
    Ok(Some(range))
}

fn shifted(state: &EditorState, tr: &mut Transaction, shift: i64) -> Result<()> {
    let selection = state.selection();
    let moved = if selection.selected_node().is_some() {
        Selection::node_at(&tr.doc, selection.from() + shift)?
    } else {
        Selection::text_at(&tr.doc, selection.anchor() + shift, selection.head() + shift)?
    };
    tr.set_selection(moved)
}

/// Tab on blocks right after a toggle moves them into it, at the end, and opens it.
pub fn indent_into_toggle(names: &Names, state: &EditorState) -> Made {
    let Some(range) = selected_blocks(names, state)? else { return Ok(None) };
    let parent = range.parent()?;
    let (start, end) = (range.start()?, range.end()?);
    let (start_index, end_index) = (range.start_index()?, range.end_index()?);
    let mut tr = state.tr();
    let moved = state.doc().slice(start, end)?.content;
    let toggle;
    let toggle_pos;
    let shift;
    if names.is_list(parent) {
        // A later item nests under the item above it; the first goes into a toggle before its list.
        if start_index > 0 || range.depth == 0 {
            return Ok(None);
        }
        let outer = range.from.node(range.depth - 1)?;
        let index = range.from.index(range.depth - 1)?;
        let previous = index.checked_sub(1).and_then(|index| outer.maybe_child(index));
        let Some(previous) = previous.filter(|node| names.is_toggle(node)) else {
            return Ok(None);
        };
        let list_pos = range.from.before(range.depth)?;
        toggle = previous.clone();
        toggle_pos = list_pos - toggle.node_size();
        if end_index == parent.child_count() {
            tr.delete(list_pos, list_pos + parent.node_size())?;
        } else {
            tr.delete(start, end)?;
        }
        let last = toggle.last_child().ok_or_else(|| missing("a toggle's line"))?;
        if last.node_type() == parent.node_type() {
            tr.insert(list_pos - 2, moved)?;
            shift = list_pos - 2 - start;
        } else {
            let attrs = parent.attrs().clone().into();
            let list = parent.node_type().create(&attrs, Some(moved), None)?;
            tr.insert(list_pos - 1, list)?;
            shift = list_pos - start;
        }
    } else {
        let previous = start_index.checked_sub(1).and_then(|index| parent.maybe_child(index));
        let Some(previous) = previous.filter(|node| names.is_toggle(node)) else {
            return Ok(None);
        };
        toggle = previous.clone();
        toggle_pos = start - toggle.node_size();
        tr.delete(start, end)?;
        tr.insert(start - 1, moved)?;
        shift = -1;
    }
    if names.is_closed(&toggle) {
        tr.set_node_markup(toggle_pos, None, &names.folded(&toggle, true)?, None)?;
    }
    shifted(state, &mut tr, shift)?;
    Ok(Some(tr))
}

/// Shift-Tab on blocks under a toggle's line moves them to just after the toggle.
pub fn outdent_from_toggle(names: &Names, state: &EditorState) -> Made {
    let Some(range) = selected_blocks(names, state)? else { return Ok(None) };
    let parent = range.parent()?;
    if !names.is_toggle(parent) || range.start_index()? == 0 {
        return Ok(None);
    }
    let (start, end) = (range.start()?, range.end()?);
    let after = range.from.before(range.depth)? + parent.node_size();
    let mut tr = state.tr();
    tr.insert(after, state.doc().slice(start, end)?.content)?;
    tr.delete(start, end)?;
    shifted(state, &mut tr, after - end)?;
    Ok(Some(tr))
}

/// The outermost closed container that hides a position, by its depth.
fn hidden_at(names: &Names, pos: &ResolvedPos) -> Result<Option<i64>> {
    for depth in 1..pos.depth() {
        let node = pos.node(depth)?;
        if names.is_closed(node) && (!names.is_toggle(node) || pos.index(depth)? > 0) {
            return Ok(Some(depth));
        }
    }
    Ok(None)
}

/// The caret in what a container closed by its marker hides has nowhere to be drawn: it goes to the
/// nearest text in view after the container, or before it when there is none. A toggle has a line to
/// go to.
pub fn caret_out_of(names: &Names, tr: &mut Transaction, pos: i64) -> Result<()> {
    let Some(node) = tr.doc.node_at(pos)?.filter(|node| !names.is_toggle(node)) else {
        return Ok(());
    };
    let end = pos + node.node_size();
    let selection = tr.selection()?;
    let (from, to) = (selection.from(), selection.to());
    if to <= pos || from >= end || (from <= pos && to >= end) {
        return Ok(());
    }
    let in_view = |start: i64, dir: i64| -> Result<Option<Selection>> {
        let mut found = Selection::find_from(&tr.doc.resolve(start)?, dir, true)?;
        while let Some(own) = &found {
            let head = own.head_pos();
            let Some(depth) = hidden_at(names, head)? else { break };
            let edge = if dir > 0 { head.after(depth)? } else { head.before(depth)? };
            found = Selection::find_from(&tr.doc.resolve(edge)?, dir, true)?;
        }
        Ok(found)
    };
    let outside = match in_view(end, 1)? {
        None => in_view(pos, -1)?,
        found => found,
    };
    match outside {
        Some(outside) => tr.set_selection(outside),
        None => Ok(()),
    }
}

/// Opens or closes the container that folds at `pos`.
pub fn set_fold(names: &Names, pos: Option<i64>, open: bool, state: &EditorState) -> Made {
    let Some(pos) = pos else { return Ok(None) };
    let node = state.doc().node_at(pos)?;
    let Some((node, fold)) = node.as_ref().and_then(|node| Some((node, names.fold_of(node)?)))
    else {
        return Ok(None);
    };
    let value: Value = names.fold_value(node.node_type(), open, Some(node))?.into();
    let mut tr = state.tr();
    tr.set_node_attribute(pos, fold.attribute.clone(), value)?;
    Ok(Some(tr))
}
