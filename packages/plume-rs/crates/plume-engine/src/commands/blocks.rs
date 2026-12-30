//! TipTap's block toggles, as the web's `/` menu, toolbar and keys have always run them.

use plume_commands as commands;
use plume_model::{Fragment, Node, NodeType, Object, Result, Value};
use plume_state::{EditorState, Selection, Transaction};
use plume_transform::can_join;

use super::basics::{caret_after_block, has_attrs};
use super::clear::or_after_clearing;
use super::{Dispatch, NO_ATTRS, pm};
use crate::grid::takes_block;
use crate::names::Names;

/// TipTap's isNodeActive: whether nodes of the type hold the caret, or cover the whole selection.
pub fn covers(state: &EditorState, node_type: NodeType, attrs: &Object) -> Result<bool> {
    let matches = |node: &Node| node.node_type() == node_type && has_attrs(node.attrs(), attrs);
    let selection = state.selection();
    let (from, to) = (selection.from(), selection.to());
    if selection.is_empty() {
        let place = selection.from_pos();
        for depth in (1..=place.depth()).rev() {
            if matches(place.node(depth)?) {
                return Ok(true);
            }
        }
        return Ok(false);
    }
    let mut covered = 0;
    state.doc().nodes_between(from, to, |node, pos, _, _| {
        if matches(node) {
            covered += to.min(pos + node.node_size()) - from.max(pos);
        }
        !node.is_textblock()
    })?;
    Ok(covered >= to - from)
}

pub fn toggle_quote(node_type: NodeType, state: &EditorState, dispatch: Dispatch) -> Result<bool> {
    if covers(state, node_type, &Object::new())? {
        return pm(state, dispatch, &commands::lift);
    }
    pm(state, dispatch, &|state, run| commands::wrap_in(state, run, node_type, &NO_ATTRS))
}

struct Around {
    node: Node,
    depth: i64,
    pos: i64,
}

/// The innermost list around the selection, or of a type.
fn list_around(
    names: &Names,
    selection: &Selection,
    node_type: Option<NodeType>,
) -> Result<Option<Around>> {
    let from = selection.from_pos();
    for depth in (1..=from.depth()).rev() {
        let node = from.node(depth)?;
        if node_type.map_or_else(|| names.is_list(node), |own| node.node_type() == own) {
            return Ok(Some(Around { node: node.clone(), depth, pos: from.before(depth)? }));
        }
    }
    Ok(None)
}

/// A list made beside one of its kind becomes part of it.
fn join_neighbours(names: &Names, tr: &mut Transaction, node_type: NodeType) -> Result<()> {
    let same = |node: Option<Node>| node.is_some_and(|node| node.node_type() == node_type);
    if let Some(made) = list_around(names, &tr.selection()?, Some(node_type))?
        && same(tr.doc.resolve(made.pos)?.node_before()?)
        && can_join(&tr.doc, made.pos)?
    {
        tr.join(made.pos, 1)?;
    }
    if let Some(joined) = list_around(names, &tr.selection()?, Some(node_type))? {
        let end = joined.pos + joined.node.node_size();
        if same(tr.doc.resolve(end)?.node_after()?) && can_join(&tr.doc, end)? {
            tr.join(end, 1)?;
        }
    }
    Ok(())
}

/// The items of a list as items of another type, the lists nested in them too. An item whose blocks
/// the type does not hold together becomes several; none when one of them fits in none.
fn convert_items(
    names: &Names,
    source: &Node,
    list: NodeType,
    item: NodeType,
) -> Result<Option<Vec<Node>>> {
    let mut items = Vec::new();
    let fits = |blocks: &[Node]| item.valid_content(&Fragment::from(blocks.to_vec()));
    for child in source.children() {
        let mut held: Vec<Node> = Vec::new();
        for block in child.children() {
            let nested = if names.is_list(block) {
                let Some(nested) = convert_items(names, block, list, item)? else {
                    return Ok(None);
                };
                Some(nested)
            } else {
                None
            };
            let next = match &nested {
                Some(nested) => {
                    let attrs = block.attrs().clone().into();
                    list.create(&attrs, Some(nested.clone().into()), None)?
                }
                None => block.clone(),
            };
            held.push(next.clone());
            if fits(&held) {
                continue;
            }
            held.pop();
            if !held.is_empty() {
                items.push(item.create(&NO_ATTRS, Some(held.into()), None)?);
            }
            held = Vec::new();
            if let Some(nested) = nested {
                items.extend(nested);
            } else if fits(std::slice::from_ref(&next)) {
                held.push(next);
            } else {
                return Ok(None);
            }
        }
        if !held.is_empty() {
            items.push(item.create(&NO_ATTRS, Some(held.into()), None)?);
        }
    }
    Ok(Some(items))
}

pub fn switch_list(
    names: &Names,
    list: NodeType,
    item: NodeType,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let selection = state.selection();
    let range = selection.from_pos().block_range(selection.to_pos());
    let Some(range) = range else { return Ok(false) };
    let around = list_around(names, selection, None)?;
    let near = around.filter(|around| range.depth >= 1 && range.depth - around.depth <= 1);
    let Some(around) = near else {
        let wrap = |state: &EditorState, dispatch: Dispatch| {
            pm(state, dispatch, &|state, run| commands::wrap_in_list(state, run, list, &NO_ATTRS))
        };
        return match dispatch {
            Some(dispatch) => or_after_clearing(
                state,
                Some(&mut |mut tr| {
                    join_neighbours(names, &mut tr, list)?;
                    dispatch(tr)
                }),
                &wrap,
            ),
            None => or_after_clearing(state, None, &wrap),
        };
    };
    if around.node.node_type() == list {
        return pm(state, dispatch, &|state, run| commands::lift_list_item(state, run, &[item]));
    }
    let mut tr = state.tr();
    let dispatch = if list.valid_content(around.node.content()) {
        let Some(dispatch) = dispatch else { return Ok(true) };
        tr.set_node_markup(around.pos, Some(list), &NO_ATTRS, None)?;
        dispatch
    } else {
        let Some(items) = convert_items(names, &around.node, list, item)? else {
            return Ok(false);
        };
        let Some(dispatch) = dispatch else { return Ok(true) };
        let next = list.create(&NO_ATTRS, Some(items.into()), None)?;
        tr.replace_with(around.pos, around.pos + around.node.node_size(), next)?;
        // The new list has the same shape, so every position inside it still holds.
        if selection.is_text() {
            let same = Selection::text_at(&tr.doc, selection.anchor(), selection.head())?;
            tr.set_selection(same)?;
        } else if selection.selected_node().is_some() {
            let same = Selection::node_at(&tr.doc, selection.from())?;
            tr.set_selection(same)?;
        }
        dispatch
    };
    join_neighbours(names, &mut tr, list)?;
    dispatch(tr)?;
    Ok(true)
}

/// TipTap's setHorizontalRule: at the start of a line the node goes above it, in an empty line in its
/// place, and the caret goes into the block after it.
pub fn insert_at_line(
    names: &Names,
    node_type: NodeType,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let selection = state.selection();
    let place = selection.from_pos();
    let selected = selection.selected_node().is_some();
    if selected {
        let index = place.parent_index();
        if !place.parent().can_replace_with(index, index + 1, node_type, None)? {
            return Ok(false);
        }
    } else {
        let mut takes = false;
        for depth in (0..=place.depth()).rev() {
            let state = place.node(depth)?.content_match_at(place.index(depth)?)?;
            if state.match_type(node_type).is_some() {
                takes = true;
                break;
            }
        }
        if !takes || !takes_block(names, place, node_type)? {
            return Ok(false);
        }
    }
    let Some(dispatch) = dispatch else { return Ok(true) };
    let mut from = if selected { selection.to() } else { selection.from() };
    let mut to = selection.to();
    let at = state.doc().resolve(from)?;
    if at.parent().is_textblock() {
        let empty = at.parent().child_count() == 0;
        if empty && from == to && !at.parent().node_type().spec().get("code").truthy() {
            from -= 1;
            to += 1;
        } else if !empty && at.parent_offset() == 0 {
            from -= 1;
        }
    }
    let mut tr = state.tr();
    tr.replace_with(from, to, node_type.create(&Value::Null, None, None)?)?;
    caret_after_block(&mut tr)?;
    tr.scroll_into_view();
    dispatch(tr)?;
    Ok(true)
}
