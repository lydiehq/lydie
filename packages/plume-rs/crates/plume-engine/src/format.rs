//! What a toolbar shows.

use plume_model::{Attrs, MarkType, Marks, Node, NodeType, ResolvedPos, Result, Value};
use plume_state::EditorState;

use crate::block_selection::as_blocks;
use crate::commands::run;
use crate::definition::Preset;
use crate::grid::as_cells;
use crate::types::FormatState;
use crate::util::same_attrs;

type Can = Vec<(plume_model::Str, bool)>;

pub fn can_run(state: &EditorState, preset: &Preset, name: &[u16], args: &Value) -> Result<bool> {
    match preset.command(name) {
        Some(chain) => run(&preset.names, chain, args, state, None),
        None => Ok(false),
    }
}

/// What a tracked command's availability may depend on.
enum Part {
    Number(i64),
    Marks(Option<Marks>),
    Type(Option<NodeType>),
    Attrs(Option<Attrs>),
    Doc(Node),
}

impl Part {
    fn same(&self, other: &Part) -> bool {
        match (self, other) {
            (Part::Number(a), Part::Number(b)) => a == b,
            // JavaScript goes by which list it is.
            (Part::Marks(Some(a)), Part::Marks(Some(b))) => a.ptr_eq(b),
            (Part::Marks(a), Part::Marks(b)) => a.is_none() && b.is_none(),
            (Part::Type(a), Part::Type(b)) => a == b,
            (Part::Attrs(Some(a)), Part::Attrs(Some(b))) => same_attrs(a, b),
            (Part::Attrs(a), Part::Attrs(b)) => a.is_none() && b.is_none(),
            (Part::Doc(a), Part::Doc(b)) => a.ptr_eq(b),
            _ => false,
        }
    }
}

/// Whether the preset's tracked commands can run, kept while the selection stays in the same kind of
/// place, so a caret moving within or between alike blocks costs nothing.
#[derive(Default)]
pub struct Availability {
    context: Vec<Part>,
    can: Option<Can>,
}

impl Availability {
    /// `undo`: what there is to undo and redo where that is not the history's.
    pub fn get(
        &mut self,
        state: &EditorState,
        preset: &Preset,
        undo: Option<(bool, bool)>,
    ) -> Result<Can> {
        let context = context_of(state, undo)?;
        let same = context.len() == self.context.len()
            && context.iter().zip(&self.context).all(|(a, b)| a.same(b));
        if let Some(can) = self.can.as_ref().filter(|_| same) {
            return Ok(can.clone());
        }
        let mut can: Can = Vec::new();
        for name in &preset.track {
            if !can.iter().any(|(own, _)| own == name) {
                let own = match undo {
                    Some((undo, _)) if name.is("undo") => undo,
                    Some((_, redo)) if name.is("redo") => redo,
                    _ => can_run(state, preset, name, &Value::Undefined)?,
                };
                can.push((name.clone(), own));
            }
        }
        self.context = context;
        self.can = Some(can.clone());
        Ok(can)
    }

    /// Plain typing changes nothing a toolbar shows: the answer is kept across it.
    pub fn last(&self) -> Option<Can> {
        self.can.clone()
    }
}

fn context_of(state: &EditorState, undo: Option<(bool, bool)>) -> Result<Vec<Part>> {
    let selection = state.selection();
    let kind = if selection.is_text() {
        0
    } else if selection.selected_node().is_some() {
        1
    } else if selection.is_all() {
        2
    } else if as_blocks(selection).is_some() {
        3
    } else if as_cells(selection).is_some() {
        4
    } else {
        5
    };
    let (undo, redo) = undo.unwrap_or_else(|| undo_state(state));
    let mut context = vec![
        Part::Number(kind),
        Part::Marks(state.stored_marks().cloned()),
        Part::Number(undo.into()),
        Part::Number(redo.into()),
    ];
    if !selection.is_empty() {
        // What is inside a range counts too, and only the document itself says that it is the same.
        let (anchor, head) = (Part::Number(selection.anchor()), Part::Number(selection.head()));
        context.extend([anchor, head, Part::Doc(state.doc().clone())]);
    }
    around(selection.from_pos(), &mut context)?;
    if !selection.is_empty() {
        around(selection.to_pos(), &mut context)?;
    }
    Ok(context)
}

fn around(pos: &ResolvedPos, context: &mut Vec<Part>) -> Result<()> {
    let offset = pos.parent_offset();
    context.push(Part::Number(pos.depth()));
    context.push(Part::Number((offset == 0).into()));
    context.push(Part::Number((offset == pos.parent().content().size()).into()));
    for depth in 1..=pos.depth() {
        let outer = pos.node(depth - 1)?;
        let index = pos.index(depth - 1)?;
        let node = pos.node(depth)?;
        context.push(Part::Type(Some(node.node_type())));
        context.push(Part::Attrs(Some(node.attrs().clone())));
        context.push(Part::Number((index == 0).into()));
        context.push(Part::Number((index + 1 == outer.child_count()).into()));
        shape(index.checked_sub(1).and_then(|index| outer.maybe_child(index)), context);
        shape(outer.maybe_child(index + 1), context);
    }
    Ok(())
}

fn shape(node: Option<&Node>, context: &mut Vec<Part>) {
    context.push(Part::Type(node.map(Node::node_type)));
    context.push(Part::Attrs(node.map(|node| node.attrs().clone())));
    context.push(Part::Type(node.and_then(Node::last_child).map(Node::node_type)));
}

/// TipTap's isMarkActive: a mark shows as on only where toggling it would take it off, when it covers
/// the whole selection (marks that exclude it count as covering). Inside one block only that block
/// and the nodes around it are looked at.
fn mark_active(state: &EditorState, mark_type: MarkType) -> Result<bool> {
    let (mut total, mut matched, mut excluded) = (0, 0, 0);
    // Text without the mark ends the matter, but where two marks that exclude it could make up for that.
    let excludes = |other: &&MarkType| **other != mark_type && other.excludes(mark_type);
    let can_stop = state.schema().marks().iter().filter(excludes).count() < 2;
    let mut is_off = false;
    for range in state.selection().ranges() {
        let (start, end) = (&range.from, &range.to);
        let (from, to) = (start.pos(), end.pos());
        let mut visit = |node: &Node, pos: i64, is_around: bool| {
            if is_off {
                return false;
            }
            if node.inline_content() && !node.node_type().allows_mark_type(mark_type) {
                return false;
            }
            if !node.is_text() && node.marks().is_empty() {
                return true;
            }
            let length = to.min(pos + node.node_size()) - from.max(pos);
            total += length;
            let mut covered = 0;
            for mark in node.marks().iter() {
                if mark.mark_type() == mark_type {
                    matched += length;
                } else if mark.mark_type().excludes(mark_type) {
                    excluded += length;
                } else {
                    continue;
                }
                covered += length;
            }
            is_off = can_stop && !is_around && covered < length;
            !is_off
        };
        if start.depth() == 0 || !start.same_parent(end) || !start.parent().is_textblock() {
            state.doc().nodes_between(from, to, |node, pos, _, _| visit(node, pos, false))?;
            continue;
        }
        let mut skipped = false;
        for depth in 1..=start.depth() {
            if !visit(start.node(depth)?, start.before(depth)?, true) {
                skipped = true;
                break;
            }
        }
        if !skipped {
            let first = start.start(start.depth())?;
            let (from, to) = (start.parent_offset(), end.parent_offset());
            start
                .parent()
                .nodes_between(from, to, |node, pos, _, _| visit(node, first + pos, false))?;
        }
    }
    Ok(!is_off && total > 0 && matched > 0 && matched + excluded >= total)
}

fn undo_state(state: &EditorState) -> (bool, bool) {
    (plume_history::undo_depth(state) > 0, plume_history::redo_depth(state) > 0)
}

/// What an update reports for this state; `can` is the tracked commands' availability.
pub fn format_state(
    state: &EditorState,
    can: Can,
    undo: Option<(bool, bool)>,
) -> Result<FormatState> {
    let selection = state.selection();
    let from = selection.from_pos();
    let marks = if selection.is_empty() {
        let marks = state.stored_marks().cloned().unwrap_or_else(|| from.marks());
        marks.iter().map(|mark| mark.mark_type().name().clone()).collect()
    } else {
        let mut names = Vec::new();
        for mark_type in state.schema().marks() {
            if mark_active(state, *mark_type)? {
                names.push(mark_type.name().clone());
            }
        }
        names
    };
    let node = selection.selected_node().unwrap_or(from.parent());
    let mut containers = Vec::new();
    for depth in 1..from.depth() {
        containers.push(from.node(depth)?.node_type().name().clone());
    }
    let (can_undo, can_redo) = undo.unwrap_or_else(|| undo_state(state));
    let shown = node.is_textblock() || node.is_atom() || node.is_leaf();
    Ok(FormatState {
        marks,
        block: shown.then(|| (node.node_type().name().clone(), node.attrs().clone())),
        containers,
        can,
        can_undo,
        can_redo,
    })
}
