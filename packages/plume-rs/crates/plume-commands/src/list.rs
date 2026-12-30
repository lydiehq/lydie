use plume_model::{Error, Fragment, Node, NodeRange, NodeType, Result, Slice, Value};
use plume_state::{EditorState, Selection, Transaction};
use plume_transform::{
    Mappable, ReplaceAroundStep, Wrapper, can_join, can_split, find_wrapping_around, lift_target,
};

use crate::{Outcome, done, keep_marks};

fn missing_node() -> Error {
    Error::missing("a node")
}

pub fn wrap_in_list(
    state: &EditorState,
    run: bool,
    list_type: NodeType,
    attrs: &Value,
) -> Result<Outcome> {
    let selection = state.selection();
    let Some(range) = selection.from_pos().block_range(selection.to_pos()) else {
        return Ok(Outcome::Refused);
    };
    if !run {
        let wraps = wrap_range_in_list(None, &range, list_type, attrs)?;
        return Ok(if wraps { Outcome::Applies } else { Outcome::Refused });
    }
    let mut tr = state.tr();
    if !wrap_range_in_list(Some(&mut tr), &range, list_type, attrs)? {
        return Ok(Outcome::Refused);
    }
    tr.scroll_into_view();
    Ok(Outcome::Done(Box::new(tr)))
}

/// Says whether the range can be wrapped in the list, and does it when given a transaction.
pub fn wrap_range_in_list(
    tr: Option<&mut Transaction>,
    range: &NodeRange,
    list_type: NodeType,
    attrs: &Value,
) -> Result<bool> {
    let mut range = range.clone();
    let mut outer_range = range.clone();
    let mut do_join = false;
    let doc = range.from.doc().clone();
    // At the top of an item of a list.
    if range.depth >= 2
        && range.from.node(range.depth - 1)?.node_type().compatible_content(list_type)
        && range.start_index()? == 0
    {
        if range.from.index(range.depth - 1)? == 0 {
            return Ok(false);
        }
        let insert = doc.resolve(range.start()? - 2)?;
        outer_range = NodeRange::new(insert.clone(), insert, range.depth);
        if range.end_index()? < range.parent()?.child_count() {
            let end = doc.resolve(range.to.end(range.depth)?)?;
            range = NodeRange::new(range.from.clone(), end, range.depth);
        }
        do_join = true;
    }
    let Some(wrap) = find_wrapping_around(&outer_range, list_type, attrs, &range)? else {
        return Ok(false);
    };
    if let Some(tr) = tr {
        do_wrap_in_list(tr, &range, &wrap, do_join, list_type)?;
    }
    Ok(true)
}

fn do_wrap_in_list(
    tr: &mut Transaction,
    range: &NodeRange,
    wrappers: &[Wrapper],
    join_before: bool,
    list_type: NodeType,
) -> Result<()> {
    let mut content = Fragment::empty();
    for Wrapper { node_type, attrs } in wrappers.iter().rev() {
        content = node_type.create(attrs, Some(content), None)?.into();
    }
    let (start, end) = (range.start()?, range.end()?);
    let depth = wrappers.len() as i64;
    let joined = if join_before { 2 } else { 0 };
    tr.step(ReplaceAroundStep {
        from: start - joined,
        to: end,
        gap_from: start,
        gap_to: end,
        slice: Slice::new(content, 0, 0),
        insert: depth,
        structure: true,
    })?;

    let found = wrappers.iter().rposition(|wrapper| wrapper.node_type == list_type);
    let split_depth = depth - found.map_or(0, |found| found as i64 + 1);
    let mut split_pos = start + depth - joined;
    let parent = range.parent()?;
    let start_index = range.start_index()?;
    for i in start_index..range.end_index()? {
        if i > start_index && split_depth != 0 && can_split(&tr.doc, split_pos, split_depth, None)?
        {
            tr.split(split_pos, split_depth, None)?;
            split_pos += 2 * split_depth;
        }
        split_pos += parent.child(i)?.node_size();
    }
    Ok(())
}

/// Without attributes the new item has the old one's; undefined stands for not given.
pub fn split_list_item(
    state: &EditorState,
    run: bool,
    item_types: &[NodeType],
    item_attrs: &Value,
) -> Result<Outcome> {
    let selection = state.selection();
    let (from, to) = (selection.from_pos(), selection.to_pos());
    if selection.selected_node().is_some_and(Node::is_block)
        || from.depth() < 2
        || !from.same_parent(to)
    {
        return Ok(Outcome::Refused);
    }
    let grand_parent = from.node(-1)?;
    if !item_types.contains(&grand_parent.node_type()) {
        return Ok(Outcome::Refused);
    }
    if from.parent().content().size() == 0 && grand_parent.child_count() == from.index_after(-1)? {
        // An empty block at the end of an item of a nested list splits the outer item; otherwise
        // the next command lifts it.
        if from.depth() == 3
            || !item_types.contains(&from.node(-3)?.node_type())
            || from.index(-2)? + 1 != from.node(-2)?.child_count()
        {
            return Ok(Outcome::Refused);
        }
        return done(state, run, |tr| split_outer_item(tr, state));
    }
    let next_type = if to.pos() == from.end(from.depth())? {
        grand_parent.content_match_at(0)?.default_type()
    } else {
        None
    };
    let mut tr = state.tr();
    tr.delete(from.pos(), to.pos())?;
    let types = next_type.map(|next_type| {
        let item = item_attrs
            .truthy()
            .then(|| Wrapper { node_type: grand_parent.node_type(), attrs: item_attrs.clone() });
        [item, Some(Wrapper::new(next_type))]
    });
    let types = types.as_ref().map(|types| &types[..]);
    if !can_split(&tr.doc, from.pos(), 2, types)? {
        return Ok(Outcome::Refused);
    }
    if !run {
        return Ok(Outcome::Applies);
    }
    tr.split(from.pos(), 2, types)?;
    tr.scroll_into_view();
    Ok(Outcome::Done(Box::new(tr)))
}

fn split_outer_item(tr: &mut Transaction, state: &EditorState) -> Result<()> {
    let from = state.selection().from_pos();
    let depth_before = if from.index(-1)? > 0 {
        1
    } else if from.index(-2)? > 0 {
        2
    } else {
        3
    };
    // Empty versions of what is between the outer item and the caret's block.
    let mut wrap = Fragment::empty();
    let mut d = from.depth() - depth_before;
    while d >= from.depth() - 3 {
        wrap = from.node(d)?.copy(wrap).into();
        d -= 1;
    }
    let depth_after = if from.index_after(-1)? < from.node(-2)?.child_count() {
        1
    } else if from.index_after(-2)? < from.node(-3)?.child_count() {
        2
    } else {
        3
    };
    let item = from.node(-3)?.node_type().create_and_fill(&Value::Null, None, None)?;
    if let Some(item) = item {
        wrap = wrap.append(&item.into());
    }
    let start = from.before(from.depth() - (depth_before - 1))?;
    let end = from.after(-depth_after)?;
    tr.replace(start, end, &Slice::new(wrap, 4 - depth_before, 0))?;
    let mut selected = None;
    let size = tr.doc.content().size();
    tr.doc.nodes_between(start, size, |node, pos, _, _| {
        if selected.is_some() {
            return false;
        }
        if node.is_textblock() && node.content().size() == 0 {
            selected = Some(pos + 1);
        }
        true
    })?;
    if let Some(selected) = selected {
        tr.set_selection(Selection::near(&tr.doc.resolve(selected)?, 1)?)?;
    }
    Ok(())
}

pub fn split_list_item_keep_marks(
    state: &EditorState,
    run: bool,
    item_types: &[NodeType],
    item_attrs: &Value,
) -> Result<Outcome> {
    keep_marks(state, split_list_item(state, run, item_types, item_attrs)?)
}

/// The items the selection is in.
fn item_range(state: &EditorState, item_types: &[NodeType]) -> Option<NodeRange> {
    let selection = state.selection();
    selection.from_pos().block_range_where(selection.to_pos(), |node| {
        node.first_child().is_some_and(|first| item_types.contains(&first.node_type()))
    })
}

pub fn lift_list_item(state: &EditorState, run: bool, item_types: &[NodeType]) -> Result<Outcome> {
    let Some(range) = item_range(state, item_types) else { return Ok(Outcome::Refused) };
    if !run {
        return Ok(Outcome::Applies);
    }
    let above = state.selection().from_pos().node(range.depth - 1)?;
    let mut tr = state.tr();
    let lifted = if item_types.contains(&above.node_type()) {
        lift_to_outer_list(&mut tr, range)?
    } else {
        lift_out_of_list(&mut tr, &range)?
    };
    if !lifted {
        return Ok(Outcome::Refused);
    }
    tr.scroll_into_view();
    Ok(Outcome::Done(Box::new(tr)))
}

fn lift_to_outer_list(tr: &mut Transaction, mut range: NodeRange) -> Result<bool> {
    let (end, end_of_list) = (range.end()?, range.to.end(range.depth)?);
    let last = range.end_index()?.checked_sub(1).ok_or_else(missing_node)?;
    let item_type = range.parent()?.child(last)?.node_type();
    if end < end_of_list {
        // The items after the lifted ones become children of the last of these.
        let list = range.parent()?.copy(Fragment::empty());
        let item = item_type.create(&Value::Null, Some(list.into()), None)?;
        tr.step(ReplaceAroundStep {
            from: end - 1,
            to: end_of_list,
            gap_from: end,
            gap_to: end_of_list,
            slice: Slice::new(item.into(), 1, 0),
            insert: 1,
            structure: true,
        })?;
        let from = tr.doc.resolve(range.from.pos())?;
        range = NodeRange::new(from, tr.doc.resolve(end_of_list)?, range.depth);
    }
    let Some(target) = lift_target(&range)? else { return Ok(false) };
    tr.lift(&range, target)?;
    let after = tr.doc.resolve(tr.mapping.map(end, -1) - 1)?;
    if can_join(&tr.doc, after.pos())?
        && after.node_before()?.map(|node| node.node_type())
            == after.node_after()?.map(|node| node.node_type())
    {
        tr.join(after.pos(), 1)?;
    }
    Ok(true)
}

fn lift_out_of_list(tr: &mut Transaction, range: &NodeRange) -> Result<bool> {
    let list = range.parent()?;
    let (start_index, end_index) = (range.start_index()?, range.end_index()?);
    // The items become one big item.
    let mut pos = range.end()?;
    for i in (start_index + 1..end_index).rev() {
        pos -= list.child(i)?.node_size();
        tr.delete(pos - 1, pos + 1)?;
    }
    let start = tr.doc.resolve(range.start()?)?;
    let item = start.node_after()?.ok_or_else(missing_node)?;
    if tr.mapping.map(range.end()?, 1) != range.start()? + item.node_size() {
        return Ok(false);
    }
    let (at_start, at_end) = (start_index == 0, end_index == list.child_count());
    let (parent, index_before) = (start.node(-1)?, start.index(-1)?);
    let after = if at_end { Fragment::empty() } else { list.clone().into() };
    let content = item.content().append(&after);
    let from = index_before + usize::from(!at_start);
    if !parent.can_replace(from, index_before + 1, &content)? {
        return Ok(false);
    }
    let (start, end) = (start.pos(), start.pos() + item.node_size());
    // The list around goes; at a side where it has more items it is closed there.
    let side = |edge: bool| -> Fragment {
        if edge { Fragment::empty() } else { list.copy(Fragment::empty()).into() }
    };
    let inside = i64::from(!at_start);
    tr.step(ReplaceAroundStep {
        from: start - i64::from(at_start),
        to: end + i64::from(at_end),
        gap_from: start + 1,
        gap_to: end - 1,
        slice: Slice::new(side(at_start).append(&side(at_end)), inside, i64::from(!at_end)),
        insert: inside,
        structure: false,
    })?;
    Ok(true)
}

pub fn sink_list_item(state: &EditorState, run: bool, item_types: &[NodeType]) -> Result<Outcome> {
    let Some(range) = item_range(state, item_types) else { return Ok(Outcome::Refused) };
    let start_index = range.start_index()?;
    if start_index == 0 {
        return Ok(Outcome::Refused);
    }
    let parent = range.parent()?;
    let node_before = parent.child(start_index - 1)?;
    if !item_types.contains(&node_before.node_type()) {
        return Ok(Outcome::Refused);
    }
    done(state, run, |tr| {
        let last = node_before.last_child();
        let nested = last.filter(|last| last.node_type() == parent.node_type());
        let inner = match nested {
            Some(list) => {
                let item_type = list.last_child().ok_or_else(missing_node)?.node_type();
                item_type.create(&Value::Null, None, None)?.into()
            }
            None => Fragment::empty(),
        };
        let list = parent.node_type().create(&Value::Null, Some(inner), None)?;
        let item = node_before.node_type().create(&Value::Null, Some(list.into()), None)?;
        let open = if nested.is_some() { 3 } else { 1 };
        let (before, after) = (range.start()?, range.end()?);
        tr.step(ReplaceAroundStep {
            from: before - open,
            to: after,
            gap_from: before,
            gap_to: after,
            slice: Slice::new(item.into(), open, 0),
            insert: 1,
            structure: true,
        })
    })
}
