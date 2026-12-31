//! Commands that set, toggle and insert, for whatever nodes and marks a definition names.

use plume_commands::{self as commands, Outcome, ToggleMarkOptions};
use plume_model::{
    Fragment, LeafText, MarkType, Node, NodeType, Object, ResolvedPos, Result, Value, is_space,
};
use plume_state::{EditorState, Selection, Transaction};
use plume_transform::{MarkSelector, Step};

use super::basics::{
    block_type_applies, caret_after_block, caret_in_line_at, has_attrs, mark_applies,
};
use super::blocks::covers;
use super::clear::or_after_clearing;
use super::{Dispatch, NO_ATTRS, caret_at, change, pm};
use crate::definition::values::parse_reference;
use crate::grid::takes_block;
use crate::names::{Names, NodeRole};
use crate::util::{attr_named, merged, missing, nullish};

/// Attributes as a definition gives them; none is not the same as an empty set.
pub type Given = Option<Object>;

pub fn value_of(attrs: &Given) -> Value {
    attrs.as_ref().map_or(Value::Null, |attrs| std::sync::Arc::new(attrs.clone()).into())
}

/// TipTap's toggle: a selection only partly marked gets the mark all over, spaces included.
pub fn switch_mark(mark_type: MarkType, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    if dispatch.is_none()
        && let Some(applies) = mark_applies(state, mark_type)?
    {
        return Ok(applies);
    }
    let options = ToggleMarkOptions {
        remove_when_present: false,
        include_whitespace: true,
        ..ToggleMarkOptions::default()
    };
    pm(state, dispatch, &|state, run| {
        let outcome = commands::toggle_mark(state, run, mark_type, &NO_ATTRS, options)?;
        if matches!(outcome, Outcome::Done(_))
            && !state.selection().is_empty()
            && !is_missing(state, mark_type)?
        {
            return Ok(Outcome::Done(Box::new(without_mark(state, mark_type)?)));
        }
        // A formula takes no mark, and its step would be a change that changes nothing.
        match outcome {
            Outcome::Done(made) if made.doc_changed() && made.doc == *state.doc() => {
                let mut tr = state.tr();
                tr.scroll_into_view();
                Ok(Outcome::Done(Box::new(tr)))
            }
            outcome => Ok(outcome),
        }
    })
}

/// Whether something selected could have the mark and has not. A formula takes none, so it would be
/// missing one for ever.
fn is_missing(state: &EditorState, mark_type: MarkType) -> Result<bool> {
    let mut missing = false;
    for range in state.selection().ranges() {
        let (from, to) = (range.from.pos(), range.to.pos());
        state.doc().try_nodes_between(from, to, |node, pos, parent, _| {
            let takes = parent.is_some_and(|parent| parent.node_type().allows_mark_type(mark_type));
            let is_formula = node.is_inline() && !node.is_atom();
            if missing || is_formula || !takes || mark_type.is_in_set(node.marks()).is_some() {
                return Ok(!missing);
            }
            let blank = node.is_text() && {
                let (start, end) = ((from - pos).max(0), (to - pos).min(node.node_size()));
                let text = node.text_between(start, end, None, LeafText::Spec)?;
                text.iter().all(|unit| is_space(*unit))
            };
            missing = !blank;
            Ok(true)
        })?;
    }
    Ok(missing)
}

/// Off everything selected, a formula too: `remove_mark` leaves the one it has.
fn without_mark(state: &EditorState, mark_type: MarkType) -> Result<Transaction> {
    let mut tr = state.tr();
    for range in state.selection().ranges() {
        let (from, to) = (range.from.pos(), range.to.pos());
        tr.remove_mark(from, to, MarkSelector::Type(mark_type))?;
        let mut formulas = Vec::new();
        tr.doc.nodes_between(from, to, |node, pos, _, _| {
            if node.is_inline() && !node.is_atom() {
                let mark = mark_type.is_in_set(node.marks()).cloned();
                formulas.extend(mark.map(|mark| (pos, pos + node.node_size(), mark)));
            }
            true
        })?;
        for (from, to, mark) in formulas {
            tr.step(Step::RemoveMark { from, to, mark })?;
        }
    }
    tr.scroll_into_view();
    Ok(tr)
}

pub fn set_block(
    node_type: NodeType,
    attrs: &Given,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let attrs = value_of(attrs);
    if dispatch.is_none()
        && let Some(applies) = block_type_applies(state, node_type, &attrs)?
    {
        return Ok(applies);
    }
    pm(state, dispatch, &|state, run| commands::set_block_type(state, run, node_type, &attrs))
}

/// TipTap's setNode: the block's own attributes, then those given; out of its wrappers first where
/// the type cannot be set inside them.
pub fn set_block_clearing(
    node_type: NodeType,
    attrs: &Given,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let selection = state.selection();
    let (anchor, head) = (selection.anchor_pos(), selection.head_pos());
    let none = Object::new();
    let own = if anchor.same_parent(head) { anchor.parent().attrs() } else { &none };
    let attrs = value_of(&Some(merged(own, &value_of(attrs))));
    or_after_clearing(state, dispatch, &|state, dispatch| {
        pm(state, dispatch, &|state, run| commands::set_block_type(state, run, node_type, &attrs))
    })
}

pub fn toggle_block(
    names: &Names,
    node_type: NodeType,
    attrs: &Given,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let parent = state.selection().from_pos().parent();
    let active = parent.node_type() == node_type
        && attrs.as_ref().is_none_or(|attrs| has_attrs(parent.attrs(), attrs));
    if !active {
        return set_block(node_type, attrs, state, dispatch);
    }
    match names.node(NodeRole::Paragraph) {
        Some(paragraph) => set_block(paragraph, &None, state, dispatch),
        None => Ok(false),
    }
}

pub fn switch_block(
    names: &Names,
    node_type: NodeType,
    attrs: &Given,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    if !covers(state, node_type, attrs.as_ref().unwrap_or(&Object::new()))? {
        return set_block_clearing(node_type, attrs, state, dispatch);
    }
    match names.node(NodeRole::Paragraph) {
        Some(paragraph) => set_block_clearing(paragraph, &None, state, dispatch),
        None => Ok(false),
    }
}

pub fn toggle_list(
    names: &Names,
    list: NodeType,
    item: NodeType,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let selection = state.selection();
    let from = selection.from_pos();
    for depth in (1..=from.depth()).rev() {
        let node = from.node(depth)?;
        if !names.is_list(node) {
            continue;
        }
        if node.node_type() == list {
            return pm(state, dispatch, &|state, run| {
                commands::lift_list_item(state, run, &[item])
            });
        }
        return change(state, dispatch, |tr| {
            let items = node
                .children()
                .map(|child| item.create(&NO_ATTRS, Some(child.content().clone()), None));
            let items = items.collect::<Result<Vec<Node>>>()?;
            let pos = from.before(depth)?;
            let made = list.create(&NO_ATTRS, Some(items.into()), None)?;
            tr.replace_with(pos, pos + node.node_size(), made)?;
            // The new list has the same shape, so every position inside it still holds.
            let same = selection.placed_in(&tr.doc)?;
            tr.set_selection(same)
        });
    }
    or_after_clearing(state, dispatch, &|state, dispatch| {
        pm(state, dispatch, &|state, run| commands::wrap_in_list(state, run, list, &NO_ATTRS))
    })
}

fn wrap(
    node_type: NodeType,
    attrs: &Given,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let attrs = value_of(attrs);
    pm(state, dispatch, &|state, run| commands::wrap_in(state, run, node_type, &attrs))
}

pub fn wrap_in(
    node_type: NodeType,
    attrs: &Given,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    wrap(node_type, attrs, state, dispatch)
}

pub fn toggle_wrap(node_type: NodeType, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    if super::depth_of(state, Some(node_type))?.is_some() {
        return pm(state, dispatch, &commands::lift);
    }
    wrap(node_type, &None, state, dispatch)
}

/// Whether the selection is in a node of the type with these attributes.
fn within(state: &EditorState, node_type: NodeType, attrs: &Given) -> Result<bool> {
    let selection = state.selection();
    let from = selection.from_pos();
    for depth in (1..=from.shared_depth(selection.to())).rev() {
        let node = from.node(depth)?;
        let same = |attrs: &Object| has_attrs(node.attrs(), attrs);
        if node.node_type() == node_type && attrs.as_ref().is_none_or(same) {
            return Ok(true);
        }
    }
    Ok(false)
}

/// TipTap's toggleWrap: out of a container with the given attributes, else into a new one.
pub fn toggle_wrap_with(
    node_type: NodeType,
    attrs: &Given,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    if within(state, node_type, attrs)? {
        return pm(state, dispatch, &commands::lift);
    }
    wrap(node_type, attrs, state, dispatch)
}

pub fn lift_from(node_type: NodeType, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    Ok(within(state, node_type, &None)? && pm(state, dispatch, &commands::lift)?)
}

pub fn line_break(names: &Names, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    let parent = state.selection().from_pos().parent().node_type();
    let Some(node_type) = names.node(NodeRole::LineBreak) else { return Ok(false) };
    if parent.spec().get("code").truthy() {
        return Ok(false);
    }
    change(state, dispatch, |tr| {
        tr.replace_selection_with(&node_type.create(&NO_ATTRS, None, None)?, true)
    })
}

pub fn insert_node(
    names: &Names,
    node: &Node,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    if !takes_block(names, state.selection().from_pos(), node.node_type())? {
        return Ok(false);
    }
    change(state, dispatch, |tr| tr.replace_selection_with(node, true))
}

/// A link to a page or an embed of one, from the text between its brackets or its attributes.
pub fn insert_reference(
    names: &Names,
    node_type: NodeType,
    whole: bool,
    args: &Value,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let text = args.as_str();
    let Some(target) = text.or(args.get("target").as_str()) else { return Ok(false) };
    // `target` alone may be the whole text between the brackets.
    let alone = ["heading", "blockId", "alias"].iter().all(|name| args.get(name).is_undefined());
    let attrs = if text.is_some() || (whole && alone) {
        parse_reference(target).attrs()
    } else {
        args.clone()
    };
    let node = node_type.create(&attrs, None, None)?;
    if node_type.is_inline() {
        return insert_node(names, &node, state, dispatch);
    }
    if !takes_block(names, state.selection().from_pos(), node_type)? {
        return Ok(false);
    }
    // Left selected, it would be what the next one replaces.
    change(state, dispatch, |tr| {
        tr.replace_selection_with(&node, true)?;
        let mut end = tr.doc.content().size();
        if let Some(last) = tr.steps.last() {
            last.get_map().for_each(|_, _, _, new_to| end = new_to);
        }
        caret_in_line_at(tr, end)
    })
}

/// Where blocks go without taking the place of any text: the empty line `at` is in, or after the
/// innermost block around it that may have them beside it, so out of a cell that may not.
fn place_for(at: &ResolvedPos, nodes: &Fragment) -> Result<Option<(i64, i64)>> {
    let line = at.doc().node_type().content_match().default_type();
    let index = at.parent_index();
    if !at.parent().inline_content() && at.parent().can_replace(index, index, nodes)? {
        return Ok(Some((at.pos(), at.pos())));
    }
    for depth in (1..=at.depth()).rev() {
        let node = at.node(depth)?;
        let parent = at.node(depth - 1)?;
        let index = at.index(depth - 1)?;
        let empty = Some(node.node_type()) == line && node.child_count() == 0;
        if empty && parent.can_replace(index, index + 1, nodes)? {
            return Ok(Some((at.before(depth)?, at.after(depth)?)));
        }
        if parent.can_replace(index + 1, index + 1, nodes)? {
            return Ok(Some((at.after(depth)?, at.after(depth)?)));
        }
    }
    Ok(None)
}

/// Several at once, as one step to undo. Each target is a name as it is, not read as a reference.
pub fn insert_references(
    node_type: NodeType,
    targets: &Value,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let named = targets.as_array().unwrap_or_default().iter();
    let named = named.filter(|target| target.as_str().is_some_and(|target| !target.is_empty()));
    let nodes = named
        .map(|target| node_type.create(&Value::object([("target", target.clone())]), None, None));
    let nodes: Fragment = nodes.collect::<Result<Vec<Node>>>()?.into();
    if nodes.child_count() == 0 {
        return Ok(false);
    }
    let Some((from, to)) = place_for(state.selection().to_pos(), &nodes)? else {
        return Ok(false);
    };
    change(state, dispatch, |tr| {
        let end = from + nodes.size();
        tr.replace_with(from, to, nodes)?;
        caret_in_line_at(tr, end)?;
        tr.scroll_into_view();
        Ok(())
    })
}

/// The caret goes into the block after the one put in, or a new line made there.
pub fn insert_block(
    names: &Names,
    node_type: NodeType,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let selection = state.selection();
    if !takes_block(names, selection.from_pos(), node_type)? {
        return Ok(false);
    }
    change(state, dispatch, |tr| {
        let node = node_type.create(&NO_ATTRS, None, None)?;
        if selection.selected_node().is_some() {
            tr.insert(selection.to(), node)?;
        } else {
            tr.replace_selection_with(&node, true)?;
        }
        caret_after_block(tr)
    })
}

/// TipTap's insertTable: a header row when asked, and the caret in the first cell.
pub fn insert_table(
    names: &Names,
    args: &Value,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let or = |name: &str, other: &str| {
        let own = args.get(name);
        if nullish(own) { args.get(other).clone() } else { own.clone() }
    };
    let count = |value: &Value| value.as_int().filter(|count| *count > 0).unwrap_or(3);
    let (rows, columns) = (count(args.get("rows")), count(&or("columns", "cols")));
    let header = !matches!(or("header", "withHeaderRow"), Value::Bool(false));
    let (Some(table), Some(row), Some(cell)) = (
        names.node(NodeRole::Table),
        names.node(NodeRole::TableRow),
        names.node(NodeRole::TableCell),
    ) else {
        return Ok(false);
    };
    if !takes_block(names, state.selection().from_pos(), table)? {
        return Ok(false);
    }
    change(state, dispatch, |tr| {
        let line = |node_type: NodeType| {
            // A node each: keys go by which node it is.
            let cells = (0..columns).map(|_| {
                let cell = node_type.create_and_fill(&NO_ATTRS, None, None)?;
                cell.ok_or_else(|| missing("an empty cell"))
            });
            let cells = cells.collect::<Result<Vec<Node>>>()?;
            row.create_checked(&NO_ATTRS, Some(cells.into()), None)
        };
        let lines = (0..rows).map(|index| {
            let head = names.node(NodeRole::TableHeader).filter(|_| header && index == 0);
            line(head.unwrap_or(cell))
        });
        let lines: Fragment = lines.collect::<Result<Vec<Node>>>()?.into();
        let made = table.create_checked(&NO_ATTRS, Some(lines), None)?;
        tr.replace_selection_with(&made, true)?;
        // In the place of selected cells the others are emptied too, and those before it move it.
        let mut offset = state.selection().from().min(tr.doc.content().size());
        tr.doc.descendants(|node, pos, _, _| {
            if node.ptr_eq(&made) {
                offset = pos + 1;
            }
            true
        });
        let caret = Selection::near(&tr.doc.resolve(offset)?, 1)?;
        tr.set_selection(caret)
    })
}

/// Two to `max` columns after the top-level block, or in place of an empty line.
pub fn insert_columns(
    names: &Names,
    count: &Value,
    max: i64,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let (Some(column), Some(list), Some(paragraph)) = (
        names.node(NodeRole::Column),
        names.node(NodeRole::ColumnList),
        names.node(NodeRole::Paragraph),
    ) else {
        return Ok(false);
    };
    let count = if let Value::Number(count) = count { (count + 0.5).floor() } else { 2.0 };
    let total = count.max(2.0).min(max as f64).max(0.0) as usize;
    let one = |_| {
        let line = paragraph.create(&NO_ATTRS, None, None)?;
        column.create(&NO_ATTRS, Some(line.into()), None)
    };
    let columns = (0..total).map(one).collect::<Result<Vec<Node>>>()?;
    let row = list.create(&NO_ATTRS, Some(columns.into()), None)?;
    let selection = state.selection();
    let place = selection.from_pos();
    let from = if place.depth() == 0 { selection.from() } else { place.before(1)? };
    let Some(block) = state.doc().node_at(from)? else { return Ok(false) };
    change(state, dispatch, |tr| {
        let end = from + block.node_size();
        let empty = block.node_type() == paragraph && block.content().size() == 0;
        let at = if empty { from } else { end };
        if empty {
            tr.replace_with(from, end, row)?;
        } else {
            tr.insert(at, row)?;
        }
        caret_at(tr, at + 3)?;
        tr.scroll_into_view();
        Ok(())
    })
}

/// The link on the selection, or none.
pub fn set_link(
    link: MarkType,
    href: &Value,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let selection = state.selection();
    let (from, to) = (selection.from(), selection.to());
    if selection.is_empty() {
        return Ok(false);
    }
    let href = href.as_str().filter(|href| !href.is_empty());
    let mut tr = state.tr();
    tr.remove_mark(from, to, MarkSelector::Type(link))?;
    if let Some(href) = href {
        let link = link.create(&Value::object([("href", href.clone().into())]))?;
        tr.add_mark(from, to, &link)?;
    } else if !state.doc().range_has_mark_type(from, to, link)? {
        return Ok(false);
    }
    if let Some(dispatch) = dispatch {
        dispatch(tr)?;
    }
    Ok(true)
}

pub fn href_of(mark: &plume_model::Mark) -> Value {
    attr_named(mark.attrs(), "href").clone()
}
