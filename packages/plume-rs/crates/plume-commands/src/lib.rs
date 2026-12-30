//! A port of prosemirror-commands 1.7.2 and of the commands of prosemirror-schema-list 1.6.0.
//! Copyright (C) 2015-2017 by Marijn Haverbeke and others, MIT (`LICENSE-prosemirror`). It must do
//! exactly what the JavaScript does, so the code follows it function by function. Not here: the
//! keymaps, and asking a view whether the caret is at the edge of a line.

mod list;

pub use list::{
    lift_list_item, sink_list_item, split_list_item, split_list_item_keep_marks, wrap_in_list,
    wrap_range_in_list,
};
use plume_model::{
    ContentMatch, Error, Fragment, MarkType, Marks, Node, NodeType, ResolvedPos, Result, Slice,
    Value, is_space,
};
pub use plume_state::{Command, Outcome};
use plume_state::{EditorState, Selection, SelectionRange, Transaction};
use plume_transform::{
    BlockAttrs, Mappable, MarkSelector, ReplaceAroundStep, Step, Wrapper, can_join, can_split,
    find_wrapping, join_point, lift_target, replace_step,
};

/// The end most commands have: a transaction, made only when it is wanted, that scrolls.
pub(crate) fn done(
    state: &EditorState,
    run: bool,
    change: impl FnOnce(&mut Transaction) -> Result<()>,
) -> Result<Outcome> {
    if !run {
        return Ok(Outcome::Applies);
    }
    let mut tr = state.tr();
    change(&mut tr)?;
    tr.scroll_into_view();
    Ok(Outcome::Done(Box::new(tr)))
}

fn missing_node() -> Error {
    Error::missing("a node")
}

pub fn delete_selection(state: &EditorState, run: bool) -> Result<Outcome> {
    if state.selection().is_empty() {
        return Ok(Outcome::Refused);
    }
    done(state, run, Transaction::delete_selection)
}

fn at_block_start(state: &EditorState) -> Option<&ResolvedPos> {
    state.selection().cursor().filter(|cursor| cursor.parent_offset() <= 0)
}

fn at_block_end(state: &EditorState) -> Option<&ResolvedPos> {
    let at_end = |pos: &&ResolvedPos| pos.parent_offset() >= pos.parent().content().size();
    state.selection().cursor().filter(at_end)
}

/// The size of a replace step's slice, when it takes away more than that.
fn deletes(step: &Step) -> bool {
    match step {
        Step::Replace(step) => step.slice.size() < step.to - step.from,
        Step::ReplaceAround(step) => step.slice.size() < step.to - step.from,
        _ => false,
    }
}

pub fn join_backward(state: &EditorState, run: bool) -> Result<Outcome> {
    let Some(cursor) = at_block_start(state) else { return Ok(Outcome::Refused) };
    let Some(cut) = find_cut_before(cursor)? else {
        // Nothing before this: lift it.
        return lift_range(state, cursor, cursor, run);
    };
    let before = cut.node_before()?.ok_or_else(missing_node)?;
    let joined = delete_barrier(state, &cut, run, -1)?;
    if joined.applies() {
        return Ok(joined);
    }

    // An empty block below something that can be selected goes.
    let selects_text = textblock_at(&before, Side::End, false);
    if cursor.parent().content().size() == 0 && (selects_text || Selection::is_selectable(&before))
    {
        let mut depth = cursor.depth();
        loop {
            let (from, to) = (cursor.before(depth)?, cursor.after(depth)?);
            if let Some(step) = replace_step(state.doc(), from, to, &Slice::empty())?
                && deletes(&step)
            {
                return done(state, run, |tr| {
                    tr.step(step)?;
                    let selection = if selects_text {
                        let pos = tr.doc.resolve(tr.mapping.map(cut.pos(), -1))?;
                        let found = Selection::find_from(&pos, -1, false)?;
                        found.ok_or_else(|| Error::missing("a selection"))?
                    } else {
                        Selection::node_at(&tr.doc, cut.pos() - before.node_size())?
                    };
                    tr.set_selection(selection)
                });
            }
            if depth == 1 || cursor.node(depth - 1)?.child_count() > 1 {
                break;
            }
            depth -= 1;
        }
    }

    if before.is_atom() && cut.depth() == cursor.depth() - 1 {
        return done(state, run, |tr| tr.delete(cut.pos() - before.node_size(), cut.pos()));
    }
    Ok(Outcome::Refused)
}

pub fn join_textblock_backward(state: &EditorState, run: bool) -> Result<Outcome> {
    let Some(cursor) = at_block_start(state) else { return Ok(Outcome::Refused) };
    match find_cut_before(cursor)? {
        Some(cut) => join_textblocks_around(state, &cut, run),
        None => Ok(Outcome::Refused),
    }
}

pub fn join_textblock_forward(state: &EditorState, run: bool) -> Result<Outcome> {
    let Some(cursor) = at_block_end(state) else { return Ok(Outcome::Refused) };
    match find_cut_after(cursor)? {
        Some(cut) => join_textblocks_around(state, &cut, run),
        None => Ok(Outcome::Refused),
    }
}

/// How far a textblock at the edge of `node` is from it, or none past an isolating node.
fn textblock_distance(node: &Node, next: fn(&Node) -> Option<&Node>) -> Option<i64> {
    let (mut at, mut distance) = (node, 1);
    while !at.is_textblock() {
        if at.node_type().is_isolating() {
            return None;
        }
        at = next(at)?;
        distance += 1;
    }
    Some(distance)
}

fn join_textblocks_around(state: &EditorState, cut: &ResolvedPos, run: bool) -> Result<Outcome> {
    let before = cut.node_before()?.ok_or_else(missing_node)?;
    let Some(back) = textblock_distance(&before, Node::last_child) else {
        return Ok(Outcome::Refused);
    };
    let after = cut.node_after()?.ok_or_else(missing_node)?;
    let Some(forward) = textblock_distance(&after, Node::first_child) else {
        return Ok(Outcome::Refused);
    };
    let (before_pos, after_pos) = (cut.pos() - back, cut.pos() + forward);
    let step = match replace_step(state.doc(), before_pos, after_pos, &Slice::empty())? {
        Some(Step::Replace(step))
            if step.from == before_pos && step.slice.size() < after_pos - before_pos =>
        {
            Step::Replace(step)
        }
        Some(Step::ReplaceAround(step)) if step.from == before_pos => Step::ReplaceAround(step),
        _ => return Ok(Outcome::Refused),
    };
    done(state, run, |tr| {
        tr.step(step)?;
        tr.set_selection(Selection::text_at(&tr.doc, before_pos, before_pos)?)
    })
}

#[derive(Clone, Copy, PartialEq)]
enum Side {
    Start,
    End,
}

/// Whether there is a textblock at that side of the node; with `only`, and nothing else.
fn textblock_at(node: &Node, side: Side, only: bool) -> bool {
    let mut scan = Some(node);
    while let Some(node) = scan {
        if node.is_textblock() {
            return true;
        }
        if only && node.child_count() != 1 {
            return false;
        }
        scan = if side == Side::Start { node.first_child() } else { node.last_child() };
    }
    false
}

pub fn select_node_backward(state: &EditorState, run: bool) -> Result<Outcome> {
    let head = state.selection().head_pos();
    if !state.selection().is_empty() {
        return Ok(Outcome::Refused);
    }
    let cut = if !head.parent().is_textblock() {
        Some(head.clone())
    } else if head.parent_offset() > 0 {
        return Ok(Outcome::Refused);
    } else {
        find_cut_before(head)?
    };
    let Some(cut) = cut else { return Ok(Outcome::Refused) };
    match cut.node_before()? {
        Some(node) if Selection::is_selectable(&node) => {
            select_node(state, cut.pos() - node.node_size(), run)
        }
        _ => Ok(Outcome::Refused),
    }
}

fn select_node(state: &EditorState, pos: i64, run: bool) -> Result<Outcome> {
    done(state, run, |tr| tr.set_selection(Selection::node_at(state.doc(), pos)?))
}

fn find_cut_before(pos: &ResolvedPos) -> Result<Option<ResolvedPos>> {
    if !pos.parent().node_type().is_isolating() {
        for i in (0..pos.depth()).rev() {
            if pos.index(i)? > 0 {
                return pos.doc().resolve(pos.before(i + 1)?).map(Some);
            }
            if pos.node(i)?.node_type().is_isolating() {
                break;
            }
        }
    }
    Ok(None)
}

pub fn join_forward(state: &EditorState, run: bool) -> Result<Outcome> {
    let Some(cursor) = at_block_end(state) else { return Ok(Outcome::Refused) };
    let Some(cut) = find_cut_after(cursor)? else { return Ok(Outcome::Refused) };
    let after = cut.node_after()?.ok_or_else(missing_node)?;
    let joined = delete_barrier(state, &cut, run, 1)?;
    if joined.applies() {
        return Ok(joined);
    }

    // An empty block above something that can be selected goes.
    let selects_text = textblock_at(&after, Side::Start, false);
    if cursor.parent().content().size() == 0 && (selects_text || Selection::is_selectable(&after)) {
        let (from, to) = (cursor.before(cursor.depth())?, cursor.after(cursor.depth())?);
        if let Some(step) = replace_step(state.doc(), from, to, &Slice::empty())?
            && deletes(&step)
        {
            return done(state, run, |tr| {
                tr.step(step)?;
                let pos = tr.mapping.map(cut.pos(), 1);
                let selection = if selects_text {
                    let found = Selection::find_from(&tr.doc.resolve(pos)?, 1, false)?;
                    found.ok_or_else(|| Error::missing("a selection"))?
                } else {
                    Selection::node_at(&tr.doc, pos)?
                };
                tr.set_selection(selection)
            });
        }
    }

    if after.is_atom() && cut.depth() == cursor.depth() - 1 {
        return done(state, run, |tr| tr.delete(cut.pos(), cut.pos() + after.node_size()));
    }
    Ok(Outcome::Refused)
}

pub fn select_node_forward(state: &EditorState, run: bool) -> Result<Outcome> {
    let head = state.selection().head_pos();
    if !state.selection().is_empty() {
        return Ok(Outcome::Refused);
    }
    let cut = if !head.parent().is_textblock() {
        Some(head.clone())
    } else if head.parent_offset() < head.parent().content().size() {
        return Ok(Outcome::Refused);
    } else {
        find_cut_after(head)?
    };
    let Some(cut) = cut else { return Ok(Outcome::Refused) };
    if !cut.node_after()?.is_some_and(|node| Selection::is_selectable(&node)) {
        return Ok(Outcome::Refused);
    }
    select_node(state, cut.pos(), run)
}

fn find_cut_after(pos: &ResolvedPos) -> Result<Option<ResolvedPos>> {
    if !pos.parent().node_type().is_isolating() {
        for i in (0..pos.depth()).rev() {
            let parent = pos.node(i)?;
            if pos.index(i)? + 1 < parent.child_count() {
                return pos.doc().resolve(pos.after(i + 1)?).map(Some);
            }
            if parent.node_type().is_isolating() {
                break;
            }
        }
    }
    Ok(None)
}

pub fn join_up(state: &EditorState, run: bool) -> Result<Outcome> {
    let selection = state.selection();
    let point = if let Some(node) = selection.selected_node() {
        if node.is_textblock() || !can_join(state.doc(), selection.from())? {
            return Ok(Outcome::Refused);
        }
        selection.from()
    } else {
        match join_point(state.doc(), selection.from(), -1)? {
            Some(point) => point,
            None => return Ok(Outcome::Refused),
        }
    };
    done(state, run, |tr| {
        tr.join(point, 1)?;
        if selection.selected_node().is_some() {
            let before = state.doc().resolve(point)?.node_before()?.ok_or_else(missing_node)?;
            tr.set_selection(Selection::node_at(&tr.doc, point - before.node_size())?)?;
        }
        Ok(())
    })
}

pub fn join_down(state: &EditorState, run: bool) -> Result<Outcome> {
    let selection = state.selection();
    let point = if let Some(node) = selection.selected_node() {
        if node.is_textblock() || !can_join(state.doc(), selection.to())? {
            return Ok(Outcome::Refused);
        }
        selection.to()
    } else {
        match join_point(state.doc(), selection.to(), 1)? {
            Some(point) => point,
            None => return Ok(Outcome::Refused),
        }
    };
    done(state, run, |tr| tr.join(point, 1))
}

fn lift_range(
    state: &EditorState,
    from: &ResolvedPos,
    to: &ResolvedPos,
    run: bool,
) -> Result<Outcome> {
    let Some(range) = from.block_range(to) else { return Ok(Outcome::Refused) };
    match lift_target(&range)? {
        Some(target) => done(state, run, |tr| tr.lift(&range, target)),
        None => Ok(Outcome::Refused),
    }
}

pub fn lift(state: &EditorState, run: bool) -> Result<Outcome> {
    lift_range(state, state.selection().from_pos(), state.selection().to_pos(), run)
}

fn in_code(state: &EditorState) -> bool {
    let (head, anchor) = (state.selection().head_pos(), state.selection().anchor_pos());
    head.parent().node_type().spec().get("code").truthy() && head.same_parent(anchor)
}

pub fn newline_in_code(state: &EditorState, run: bool) -> Result<Outcome> {
    if !in_code(state) {
        return Ok(Outcome::Refused);
    }
    done(state, run, |tr| tr.insert_text("\n"))
}

/// The first textblock that can come at a place in a node and needs no attributes.
pub fn default_block_at(state: ContentMatch) -> Option<NodeType> {
    let types = state.edges().iter().map(|edge| edge.node_type);
    types.into_iter().find(|own| own.is_textblock() && !own.has_required_attrs())
}

pub fn exit_code(state: &EditorState, run: bool) -> Result<Outcome> {
    if !in_code(state) {
        return Ok(Outcome::Refused);
    }
    let head = state.selection().head_pos();
    let (above, after) = (head.node(-1)?, head.index_after(-1)?);
    let node_type = match default_block_at(above.content_match_at(after)?) {
        Some(own) if above.can_replace_with(after, after, own, None)? => own,
        _ => return Ok(Outcome::Refused),
    };
    done(state, run, |tr| {
        let pos = head.after(head.depth())?;
        let block = node_type.create_and_fill(&Value::Null, None, None)?;
        tr.replace_with(pos, pos, block.ok_or_else(missing_node)?)?;
        tr.set_selection(Selection::near(&tr.doc.resolve(pos)?, 1)?)
    })
}

pub fn create_paragraph_near(state: &EditorState, run: bool) -> Result<Outcome> {
    let selection = state.selection();
    let (from, to) = (selection.from_pos(), selection.to_pos());
    if selection.is_all() || from.parent().inline_content() || to.parent().inline_content() {
        return Ok(Outcome::Refused);
    }
    let place = to.parent().content_match_at(to.index_after(to.depth())?)?;
    let Some(node_type) = default_block_at(place) else { return Ok(Outcome::Refused) };
    done(state, run, |tr| {
        let before = from.parent_offset() == 0 && to.parent_index() < to.parent().child_count();
        let side = if before { from.pos() } else { to.pos() };
        let block = node_type.create_and_fill(&Value::Null, None, None)?;
        tr.insert(side, block.ok_or_else(missing_node)?)?;
        tr.set_selection(Selection::text_at(&tr.doc, side + 1, side + 1)?)
    })
}

pub fn lift_empty_block(state: &EditorState, run: bool) -> Result<Outcome> {
    let cursor = state.selection().cursor();
    let Some(cursor) = cursor.filter(|cursor| cursor.parent().content().size() == 0) else {
        return Ok(Outcome::Refused);
    };
    let depth = cursor.depth();
    if depth > 1 && cursor.after(depth)? != cursor.end(-1)? {
        let before = cursor.before(depth)?;
        if can_split(state.doc(), before, 1, None)? {
            return done(state, run, |tr| tr.split(before, 1, None));
        }
    }
    lift_range(state, cursor, cursor, run)
}

/// Picks the type of the second block of a split from the block, whether the split is at its end,
/// and where the split is.
pub type SplitNode<'a> = dyn Fn(&Node, bool, &ResolvedPos) -> Option<Wrapper> + 'a;

pub fn split_block_as(
    state: &EditorState,
    run: bool,
    split_node: Option<&SplitNode>,
) -> Result<Outcome> {
    let selection = state.selection();
    if selection.selected_node().is_some_and(Node::is_block) {
        let from = selection.from_pos();
        if from.parent_offset() == 0 || !can_split(state.doc(), from.pos(), 1, None)? {
            return Ok(Outcome::Refused);
        }
        return done(state, run, |tr| tr.split(from.pos(), 1, None));
    }
    if selection.from_pos().depth() == 0 {
        return Ok(Outcome::Refused);
    }
    let mut tr = state.tr();
    if !selection.is_empty() && (selection.is_text() || selection.is_all()) {
        tr.delete_selection()?;
    }
    let current = tr.selection()?;
    let from = current.from_pos();
    let map_from = tr.steps.len();
    let mut types: Vec<Option<Wrapper>> = Vec::new();
    let mut d = from.depth();
    let (default, at_end, at_start) = loop {
        if from.node(d)?.is_block() {
            let at_end = from.end(d)? == from.pos() + (from.depth() - d);
            let at_start = from.start(d)? == from.pos() - (from.depth() - d);
            let above = from.node(d - 1)?.content_match_at(from.index_after(d - 1)?)?;
            let default = default_block_at(above);
            let own = split_node.and_then(|split_node| split_node(from.parent(), at_end, from));
            let after = own.or_else(|| default.filter(|_| at_end).map(Wrapper::new));
            types.insert(0, after);
            break (default, at_end, at_start);
        }
        if d == 1 {
            return Ok(Outcome::Refused);
        }
        types.insert(0, None);
        d -= 1;
    };
    let split_depth = d;
    let depth = types.len() as i64;
    if !can_split(&tr.doc, from.pos(), depth, Some(&types))? {
        types[0] = default.map(Wrapper::new);
        if !can_split(&tr.doc, from.pos(), depth, Some(&types))? {
            return Ok(Outcome::Refused);
        }
    }
    tr.split(from.pos(), depth, Some(&types))?;
    if !at_end && at_start && Some(from.node(split_depth)?.node_type()) != default {
        let first = tr.mapping.slice_from(map_from).map(from.before(split_depth)?, 1);
        let index = tr.doc.resolve(first)?.parent_index();
        if let Some(default) = default
            && from.node(split_depth - 1)?.can_replace_with(index, index + 1, default, None)?
        {
            tr.set_node_markup(first, Some(default), &Value::Null, None)?;
        }
    }
    if !run {
        return Ok(Outcome::Applies);
    }
    tr.scroll_into_view();
    Ok(Outcome::Done(Box::new(tr)))
}

pub fn split_block(state: &EditorState, run: bool) -> Result<Outcome> {
    split_block_as(state, run, None)
}

/// The marks a split keeps for what is typed next.
pub(crate) fn kept_marks(state: &EditorState) -> Option<Marks> {
    let selection = state.selection();
    let marks = || (selection.to_pos().parent_offset() != 0).then(|| selection.from_pos().marks());
    state.stored_marks().cloned().or_else(marks)
}

pub(crate) fn keep_marks(state: &EditorState, outcome: Outcome) -> Result<Outcome> {
    outcome.and(|tr| kept_marks(state).map_or(Ok(()), |marks| tr.ensure_marks(&marks)))
}

pub fn split_block_keep_marks(state: &EditorState, run: bool) -> Result<Outcome> {
    keep_marks(state, split_block(state, run)?)
}

pub fn select_parent_node(state: &EditorState, run: bool) -> Result<Outcome> {
    let from = state.selection().from_pos();
    let same = from.shared_depth(state.selection().to());
    if same == 0 {
        return Ok(Outcome::Refused);
    }
    let pos = from.before(same)?;
    set_selection(state, run, || Selection::node_at(state.doc(), pos))
}

/// A transaction that only selects and does not scroll.
fn set_selection(
    state: &EditorState,
    run: bool,
    selection: impl FnOnce() -> Result<Selection>,
) -> Result<Outcome> {
    if !run {
        return Ok(Outcome::Applies);
    }
    let mut tr = state.tr();
    tr.set_selection(selection()?)?;
    Ok(Outcome::Done(Box::new(tr)))
}

pub fn select_all(state: &EditorState, run: bool) -> Result<Outcome> {
    set_selection(state, run, || Selection::all(state.doc()))
}

fn join_maybe_clear(state: &EditorState, pos: &ResolvedPos, run: bool) -> Result<Outcome> {
    let (Some(before), Some(after)) = (pos.node_before()?, pos.node_after()?) else {
        return Ok(Outcome::Refused);
    };
    if !before.node_type().compatible_content(after.node_type()) {
        return Ok(Outcome::Refused);
    }
    let (parent, index, empty) = (pos.parent(), pos.parent_index(), Fragment::empty());
    if before.content().size() == 0 && parent.can_replace(index - 1, index, &empty)? {
        return done(state, run, |tr| tr.delete(pos.pos() - before.node_size(), pos.pos()));
    }
    if !parent.can_replace(index, index + 1, &empty)?
        || !(after.is_textblock() || can_join(state.doc(), pos.pos())?)
    {
        return Ok(Outcome::Refused);
    }
    done(state, run, |tr| tr.join(pos.pos(), 1))
}

fn delete_barrier(state: &EditorState, cut: &ResolvedPos, run: bool, dir: i64) -> Result<Outcome> {
    let before = cut.node_before()?.ok_or_else(missing_node)?;
    let after = cut.node_after()?.ok_or_else(missing_node)?;
    let isolated = before.node_type().is_isolating() || after.node_type().is_isolating();
    if !isolated {
        let joined = join_maybe_clear(state, cut, run)?;
        if joined.applies() {
            return Ok(joined);
        }
    }

    let (index, empty) = (cut.parent_index(), Fragment::empty());
    let can_del_after = !isolated && cut.parent().can_replace(index, index + 1, &empty)?;
    if can_del_after {
        let end_match = before.content_match_at(before.child_count())?;
        if let Some(conn) = end_match.find_wrapping(after.node_type()) {
            let first = conn.first().copied().unwrap_or(after.node_type());
            let next = end_match.match_type(first);
            if next.ok_or_else(|| Error::missing("a content match"))?.valid_end() {
                return done(state, run, |tr| move_into(tr, cut, &before, &after, &conn));
            }
        }
    }

    let sel_after = if after.node_type().is_isolating() || (dir > 0 && isolated) {
        None
    } else {
        Selection::find_from(cut, 1, false)?
    };
    let range = sel_after.and_then(|own| own.from_pos().block_range(own.to_pos()));
    if let Some(range) = range
        && let Some(target) = lift_target(&range)?
        && target >= cut.depth()
    {
        return done(state, run, |tr| tr.lift(&range, target));
    }

    if can_del_after
        && textblock_at(&after, Side::Start, true)
        && textblock_at(&before, Side::End, false)
    {
        let mut at = &before;
        let mut wrap = vec![at];
        while !at.is_textblock() {
            at = at.last_child().ok_or_else(missing_node)?;
            wrap.push(at);
        }
        let (mut after_text, mut after_depth) = (&after, 1);
        while !after_text.is_textblock() {
            after_text = after_text.first_child().ok_or_else(missing_node)?;
            after_depth += 1;
        }
        if at.can_replace(at.child_count(), at.child_count(), after_text.content())? {
            return done(state, run, |tr| {
                let depth = wrap.len() as i64;
                let end =
                    wrap.iter().rev().fold(Fragment::empty(), |end, node| node.copy(end).into());
                let after_end = cut.pos() + after.node_size();
                tr.step(ReplaceAroundStep {
                    from: cut.pos() - depth,
                    to: after_end,
                    gap_from: cut.pos() + after_depth,
                    gap_to: after_end - after_depth,
                    slice: Slice::new(end, depth, 0),
                    insert: 0,
                    structure: true,
                })
            });
        }
    }
    Ok(Outcome::Refused)
}

/// Moves the node after a cut to the end of the one before it, wrapped in what it needs there.
fn move_into(
    tr: &mut Transaction,
    cut: &ResolvedPos,
    before: &Node,
    after: &Node,
    conn: &[NodeType],
) -> Result<()> {
    let end = cut.pos() + after.node_size();
    let mut wrap = Fragment::empty();
    for node_type in conn.iter().rev() {
        wrap = node_type.create(&Value::Null, Some(wrap), None)?.into();
    }
    let depth = conn.len() as i64;
    tr.step(ReplaceAroundStep {
        from: cut.pos() - 1,
        to: end,
        gap_from: cut.pos(),
        gap_to: end,
        slice: Slice::new(before.copy(wrap).into(), 1, 0),
        insert: depth,
        structure: true,
    })?;
    let join_at = tr.doc.resolve(end + 2 * depth)?;
    if join_at.node_after()?.is_some_and(|node| node.node_type() == before.node_type())
        && can_join(&tr.doc, join_at.pos())?
    {
        tr.join(join_at.pos(), 1)?;
    }
    Ok(())
}

fn select_textblock_side(state: &EditorState, run: bool, side: Side) -> Result<Outcome> {
    let selection = state.selection();
    let pos = if side == Side::Start { selection.from_pos() } else { selection.to_pos() };
    let mut depth = pos.depth();
    while pos.node(depth)?.is_inline() {
        if depth == 0 {
            return Ok(Outcome::Refused);
        }
        depth -= 1;
    }
    if !pos.node(depth)?.is_textblock() {
        return Ok(Outcome::Refused);
    }
    let to = if side == Side::Start { pos.start(depth)? } else { pos.end(depth)? };
    set_selection(state, run, || Selection::text_at(state.doc(), to, to))
}

pub fn select_textblock_start(state: &EditorState, run: bool) -> Result<Outcome> {
    select_textblock_side(state, run, Side::Start)
}

pub fn select_textblock_end(state: &EditorState, run: bool) -> Result<Outcome> {
    select_textblock_side(state, run, Side::End)
}

pub fn wrap_in(
    state: &EditorState,
    run: bool,
    node_type: NodeType,
    attrs: &Value,
) -> Result<Outcome> {
    let selection = state.selection();
    let Some(range) = selection.from_pos().block_range(selection.to_pos()) else {
        return Ok(Outcome::Refused);
    };
    match find_wrapping(&range, node_type, attrs)? {
        Some(wrapping) => done(state, run, |tr| tr.wrap(&range, &wrapping)),
        None => Ok(Outcome::Refused),
    }
}

pub fn set_block_type(
    state: &EditorState,
    run: bool,
    node_type: NodeType,
    attrs: &Value,
) -> Result<Outcome> {
    let doc = state.doc();
    let mut applicable = false;
    for SelectionRange { from, to } in state.selection().ranges() {
        doc.try_nodes_between(from.pos(), to.pos(), |node, pos, _, _| {
            if applicable {
                return Ok(false);
            }
            if node.is_textblock() && !node.has_markup(node_type, attrs, None) {
                applicable = if node.node_type() == node_type {
                    true
                } else {
                    let pos = doc.resolve(pos)?;
                    let index = pos.parent_index();
                    pos.parent().can_replace_with(index, index + 1, node_type, None)?
                };
            }
            Ok(true)
        })?;
        if applicable {
            break;
        }
    }
    if !applicable {
        return Ok(Outcome::Refused);
    }
    done(state, run, |tr| {
        for SelectionRange { from, to } in state.selection().ranges() {
            tr.set_block_type(from.pos(), to.pos(), node_type, BlockAttrs::Same(attrs))?;
        }
        Ok(())
    })
}

/// Whether an inline atom is wholly in a range.
fn is_atom_in(node: &Node, pos: i64, range: &SelectionRange) -> bool {
    node.is_atom()
        && node.is_inline()
        && pos >= range.from.pos()
        && pos + node.node_size() <= range.to.pos()
}

fn mark_applies(
    doc: &Node,
    ranges: &[SelectionRange],
    mark_type: MarkType,
    enter_atoms: bool,
) -> Result<bool> {
    for range in ranges {
        let allows =
            |node: &Node| node.inline_content() && node.node_type().allows_mark_type(mark_type);
        let mut can = range.from.depth() == 0 && allows(doc);
        doc.nodes_between(range.from.pos(), range.to.pos(), |node, pos, _, _| {
            if can || (!enter_atoms && is_atom_in(node, pos, range)) {
                return false;
            }
            can = allows(node);
            true
        })?;
        if can {
            return Ok(true);
        }
    }
    Ok(false)
}

fn remove_inline_atoms(ranges: &[SelectionRange]) -> Result<Vec<SelectionRange>> {
    let mut result = Vec::new();
    for range in ranges {
        let doc = range.from.doc();
        let mut rest = range.clone();
        doc.try_nodes_between(range.from.pos(), range.to.pos(), |node, pos, _, _| {
            if node.content().size() == 0 || !is_atom_in(node, pos, &rest) {
                return Ok(true);
            }
            if pos + 1 > rest.from.pos() {
                let to = doc.resolve(pos + 1)?;
                result.push(SelectionRange { from: rest.from.clone(), to });
            }
            rest.from = doc.resolve(pos + 1 + node.content().size())?;
            Ok(false)
        })?;
        if rest.from.pos() < rest.to.pos() {
            result.push(rest);
        }
    }
    Ok(result)
}

#[derive(Clone, Copy, Debug)]
pub struct ToggleMarkOptions {
    /// Remove the mark when any of the selection has it, not only when all of it does.
    pub remove_when_present: bool,
    pub enter_inline_atoms: bool,
    /// Also mark white space at the ends of the selection.
    pub include_whitespace: bool,
}

impl Default for ToggleMarkOptions {
    fn default() -> ToggleMarkOptions {
        ToggleMarkOptions {
            remove_when_present: true,
            enter_inline_atoms: true,
            include_whitespace: false,
        }
    }
}

/// Whether some text or node in a range could have the mark and does not; white space alone does
/// not count.
fn lacks_mark(doc: &Node, range: &SelectionRange, mark_type: MarkType) -> Result<bool> {
    let mut missing = false;
    doc.try_nodes_between(range.from.pos(), range.to.pos(), |node, pos, parent, _| {
        if missing {
            return Ok(false);
        }
        if mark_type.is_in_set(node.marks()).is_none()
            && parent.is_some_and(|parent| parent.node_type().allows_mark_type(mark_type))
        {
            let (from, to) = ((range.from.pos() - pos).max(0), range.to.pos() - pos);
            let blank = node.is_text() && {
                let to = to.min(node.node_size());
                let text = node.text_between(from, to, None, plume_model::LeafText::Spec)?;
                text.iter().all(|unit| is_space(*unit))
            };
            missing = !blank;
        }
        Ok(true)
    })?;
    Ok(missing)
}

pub fn toggle_mark(
    state: &EditorState,
    run: bool,
    mark_type: MarkType,
    attrs: &Value,
    options: ToggleMarkOptions,
) -> Result<Outcome> {
    let selection = state.selection();
    let cursor = selection.cursor();
    if (selection.is_empty() && cursor.is_none())
        || !mark_applies(state.doc(), selection.ranges(), mark_type, options.enter_inline_atoms)?
    {
        return Ok(Outcome::Refused);
    }
    if !run {
        return Ok(Outcome::Applies);
    }
    let mut tr = state.tr();
    if let Some(cursor) = cursor {
        let marks = state.stored_marks().cloned().unwrap_or_else(|| cursor.marks());
        if mark_type.is_in_set(&marks).is_some() {
            tr.remove_stored_mark_type(mark_type)?;
        } else {
            tr.add_stored_mark(&mark_type.create(attrs)?)?;
        }
        return Ok(Outcome::Done(Box::new(tr)));
    }
    let ranges = if options.enter_inline_atoms {
        selection.ranges().to_vec()
    } else {
        remove_inline_atoms(selection.ranges())?
    };
    let mut add = options.remove_when_present;
    for range in &ranges {
        if options.remove_when_present {
            let (from, to) = (range.from.pos(), range.to.pos());
            if state.doc().range_has_mark_type(from, to, mark_type)? {
                add = false;
                break;
            }
        } else if lacks_mark(&tr.doc, range, mark_type)? {
            add = true;
            break;
        }
    }
    for SelectionRange { from: start, to: end } in &ranges {
        let (mut from, mut to) = (start.pos(), end.pos());
        if !add {
            tr.remove_mark(from, to, MarkSelector::Type(mark_type))?;
            continue;
        }
        if !options.include_whitespace {
            let (after, before) = (start.node_after()?, end.node_before()?);
            let units = |node: &Option<Node>| -> Vec<u16> {
                node.as_ref().and_then(Node::text).map(|text| text.to_vec()).unwrap_or_default()
            };
            let blank = |unit: &&u16| is_space(**unit);
            let space_start = units(&after).iter().take_while(blank).count() as i64;
            let space_end = units(&before).iter().rev().take_while(blank).count() as i64;
            if from + space_start < to {
                from += space_start;
                to -= space_end;
            }
        }
        tr.add_mark(from, to, &mark_type.create(attrs)?)?;
    }
    tr.scroll_into_view();
    Ok(Outcome::Done(Box::new(tr)))
}

/// Runs a command and joins the neighbouring nodes of one type that it brought together, where
/// `is_joinable` says so. A transaction that carries something is left as it is.
pub fn auto_join(
    state: &EditorState,
    run: bool,
    command: &Command,
    is_joinable: &dyn Fn(&Node, &Node) -> bool,
) -> Result<Outcome> {
    command(state, run)?.and(|tr| join_changed(tr, is_joinable))
}

fn join_changed(tr: &mut Transaction, is_joinable: &dyn Fn(&Node, &Node) -> bool) -> Result<()> {
    if !tr.is_generic() {
        return Ok(());
    }
    let mut ranges: Vec<i64> = Vec::new();
    for map in tr.mapping.maps() {
        for pos in &mut ranges {
            *pos = map.map(*pos, 1);
        }
        map.for_each(|_, _, from, to| ranges.extend([from, to]));
    }
    let mut joinable: Vec<i64> = Vec::new();
    for range in ranges.as_chunks::<2>().0 {
        let [from, to] = *range;
        let start = tr.doc.resolve(from)?;
        let depth = start.shared_depth(to);
        let parent = start.node(depth)?;
        let mut index = start.index_after(depth)?;
        let mut pos = start.after(depth + 1)?;
        while pos <= to {
            let Some(after) = parent.maybe_child(index) else { break };
            if index > 0 && !joinable.contains(&pos) {
                let before = parent.child(index - 1)?;
                if before.node_type() == after.node_type() && is_joinable(before, after) {
                    joinable.push(pos);
                }
            }
            pos += after.node_size();
            index += 1;
        }
    }
    joinable.sort_unstable();
    for pos in joinable.into_iter().rev() {
        if can_join(&tr.doc, pos)? {
            tr.join(pos, 1)?;
        }
    }
    Ok(())
}

/// The first of the commands that applies.
pub fn chain_commands(state: &EditorState, run: bool, commands: &[&Command]) -> Result<Outcome> {
    for command in commands {
        let outcome = command(state, run)?;
        if outcome.applies() {
            return Ok(outcome);
        }
    }
    Ok(Outcome::Refused)
}
