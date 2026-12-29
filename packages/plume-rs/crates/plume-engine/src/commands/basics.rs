use plume_model::{Attrs, MarkType, Marks, Node, NodeType, Object, Result, Value};
use plume_state::{EditorState, Selection, Transaction};
use plume_transform::Mappable;

use super::{Dispatch, caret_at};
use crate::util::{attr, missing, strict_eq};

/// TipTap's keepMarks on Return: the new line types with the marks the caret had, but a link's.
pub fn keeping_marks(
    state: &EditorState,
    dispatch: Dispatch,
    link: Option<MarkType>,
    command: impl FnOnce(&EditorState, Dispatch) -> Result<bool>,
) -> Result<bool> {
    let selection = state.selection();
    let marks = match state.stored_marks() {
        Some(stored) => Some(stored.clone()),
        None if selection.to_pos().parent_offset() != 0 => Some(selection.from_pos().marks()),
        None => None,
    };
    let Some(marks) = marks else { return command(state, dispatch) };
    let Some(dispatch) = dispatch else { return command(state, None) };
    let kept = marks.iter().filter(|mark| {
        let own = mark.mark_type();
        Some(own) != link && !matches!(own.spec().get("inclusive"), Value::Bool(false))
    });
    let kept: Marks = kept.cloned().collect::<Vec<_>>().into();
    command(
        state,
        Some(&mut |mut tr| {
            tr.ensure_marks(&kept)?;
            dispatch(tr)
        }),
    )
}

/// prosemirror-commands' splitBlock, but for a selection whose deletion leaves no line to split: the last items
/// of a list, say, with a divider after it. A line then takes its place, or the nearest after it that can hold
/// one.
pub fn split_block_or_line(state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let selection = state.selection();
    let split = |dispatch| super::pm(state, dispatch, &plume_commands::split_block);
    if selection.is_empty() || selection.selected_node().is_some() {
        return split(dispatch);
    }
    let mut tr = state.tr();
    tr.delete_selection()?;
    if tr.selection()?.from_pos().parent().inline_content() {
        return split(dispatch);
    }
    let line = state.schema().top_node_type().content_match().default_type();
    let Some(line) = line.filter(|line| line.is_textblock()) else { return Ok(false) };
    let at = tr.doc.resolve(tr.mapping.map(selection.from(), 1))?;
    for depth in (0..=at.depth()).rev() {
        let inside = depth == at.depth();
        let index = if inside { at.index(depth)? } else { at.index_after(depth)? };
        if !at.node(depth)?.can_replace_with(index, index, line, None)? {
            continue;
        }
        let pos = if inside { at.pos() } else { at.after(depth + 1)? };
        tr.insert(pos, line.create(&Value::Null, None, None)?)?;
        caret_at(&mut tr, pos + 1)?;
        tr.scroll_into_view();
        if let Some(dispatch) = dispatch {
            dispatch(tr)?;
        }
        return Ok(true);
    }
    Ok(false)
}

/// prosemirror-schema-list's splitListItem, whose releases differ in which of the two items keeps the attributes:
/// the one with the words, or with the first of them. The other gets its own, so a task's tick is never on a new
/// line.
pub fn split_item(
    item_type: NodeType,
    attributes: &Value,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let split = |dispatch: Dispatch| {
        super::pm(state, dispatch, &|state, run| {
            plume_commands::split_list_item(state, run, &[item_type], attributes)
        })
    };
    let Some(own) = attributes.as_object() else { return split(dispatch) };
    let Some(dispatch) = dispatch else { return split(None) };
    split(Some(&mut |mut tr| {
        tick_first_words(item_type, own, state, &mut tr)?;
        dispatch(tr)
    }))
}

fn tick_first_words(
    item_type: NodeType,
    attributes: &Object,
    state: &EditorState,
    tr: &mut Transaction,
) -> Result<()> {
    let from = state.selection().from_pos();
    if from.depth() < 2 {
        return Ok(());
    }
    let old = from.node(-1)?;
    let now = tr.selection()?.from_pos().clone();
    if now.depth() < 2 || now.node(-1)?.node_type() != item_type {
        return Ok(());
    }
    let item = now.node(-1)?;
    let at = now.before(-1)?;
    let before = tr.doc.resolve(at)?.node_before()?;
    // An empty item that left its list was not divided.
    let Some(before) = before.filter(|before| before.node_type() == item_type) else {
        return Ok(());
    };
    if old.content().size() == 0
        || (from.parent().content().size() == 0 && from.index_after(-1)? == old.child_count())
    {
        return Ok(());
    }
    let mut own = (**old.attrs()).clone();
    for (name, value) in attributes.iter() {
        own.set(name.clone(), value.clone());
    }
    let own: Attrs = own.into();
    let is_at_start = before.text_content()?.is_empty()
        && before.child_count() == 1
        && !item.text_content()?.is_empty();
    let (first, second) = if is_at_start { (&own, old.attrs()) } else { (old.attrs(), &own) };
    if !has_attrs(before.attrs(), first) {
        let attrs = Value::Object(first.clone());
        tr.set_node_markup(at - before.node_size(), None, &attrs, Some(before.marks()))?;
    }
    if !has_attrs(item.attrs(), second) {
        tr.set_node_markup(at, None, &Value::Object(second.clone()), Some(item.marks()))?;
    }
    Ok(())
}

/// TipTap's deleteCurrentNode, in its Delete: an empty block goes as a whole.
pub fn delete_current_node(state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let anchor = state.selection().anchor_pos();
    let current = anchor.parent();
    if current.content().size() > 0 {
        return Ok(false);
    }
    for depth in (1..=anchor.depth()).rev() {
        if anchor.node(depth)?.node_type() == current.node_type() {
            return super::change(state, dispatch, |tr| {
                tr.delete(anchor.before(depth)?, anchor.after(depth)?)
            });
        }
    }
    Ok(false)
}

pub fn has_attrs(attrs: &Attrs, wanted: &Object) -> bool {
    wanted.iter().all(|(name, value)| strict_eq(attr(attrs, name), value))
}

/// The caret after the block the last step put in, in the block that follows or in a new line.
pub fn caret_after_block(tr: &mut Transaction) -> Result<()> {
    let mut end = tr.doc.content().size();
    let last = tr.steps.last().ok_or_else(|| missing("a step"))?;
    last.get_map().for_each(|_, _, _, new_to| end = new_to);
    let near = Selection::near(&tr.doc.resolve(end)?, -1)?;
    let to = near.to_pos();
    if to.parent().is_textblock() {
        return caret_at(tr, to.pos());
    }
    if let Some(after) = to.node_after()? {
        if after.is_textblock() {
            return caret_at(tr, to.pos() + 1);
        }
        let node = Selection::node_at(&tr.doc, to.pos())?;
        return tr.set_selection(node);
    }
    let line = to.parent().node_type().content_match().default_type();
    let Some(line) = line else { return Ok(()) };
    tr.insert(to.pos(), line.create(&Value::Null, None, None)?)?;
    caret_at(tr, to.pos() + 1)
}

/// The caret in the line at `end`, made when what is there is no line of text: never on an object,
/// which the next insertion would replace, nor in a list or a closed container.
pub fn caret_in_line_at(tr: &mut Transaction, end: i64) -> Result<()> {
    let place = tr.doc.resolve(end)?;
    let parent = place.parent();
    if parent.is_textblock() {
        return caret_at(tr, end);
    }
    let is_line =
        |node: &Node| node.is_textblock() && !node.node_type().spec().get("code").truthy();
    if !place.node_after()?.as_ref().is_some_and(is_line) {
        let line = parent.node_type().content_match().default_type();
        let Some(line) = line.filter(|line| line.is_textblock()) else { return Ok(()) };
        let index = place.parent_index();
        if !parent.can_replace_with(index, index, line, None)? {
            return Ok(());
        }
        tr.insert(end, line.create(&Value::Null, None, None)?)?;
    }
    caret_at(tr, end + 1)
}

fn in_one_textblock(state: &EditorState) -> bool {
    let selection = state.selection();
    let from = selection.from_pos();
    selection.ranges().len() == 1
        && from.depth() > 0
        && from.parent().is_textblock()
        && from.same_parent(selection.to_pos())
}

/// prosemirror-commands' `markApplies`, from the selection alone; none when that does not say.
pub fn mark_applies(state: &EditorState, mark_type: MarkType) -> Result<Option<bool>> {
    let selection = state.selection();
    if selection.is_empty() && selection.cursor().is_none() {
        return Ok(Some(false));
    }
    if !in_one_textblock(state) {
        return Ok(None);
    }
    let (from, to) = (selection.from_pos(), selection.to_pos());
    if from.parent().node_type().allows_mark_type(mark_type) {
        return Ok(Some(true));
    }
    let mut can = false;
    from.parent().nodes_between(from.parent_offset(), to.parent_offset(), |node, _, _, _| {
        if !can {
            can = node.inline_content() && node.node_type().allows_mark_type(mark_type);
        }
        !can
    })?;
    Ok(Some(can))
}

/// prosemirror-commands' `setBlockType` check, from the selection alone.
pub fn block_type_applies(
    state: &EditorState,
    node_type: NodeType,
    attrs: &Value,
) -> Result<Option<bool>> {
    if !in_one_textblock(state) {
        return Ok(None);
    }
    let from = state.selection().from_pos();
    let node = from.parent();
    if node.has_markup(node_type, attrs, None) {
        return Ok(Some(false));
    }
    if node.node_type() == node_type {
        return Ok(Some(true));
    }
    let depth = from.depth() - 1;
    let index = from.index(depth)?;
    from.node(depth)?.can_replace_with(index, index + 1, node_type, None).map(Some)
}
