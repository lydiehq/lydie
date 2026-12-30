//! Below a container's last block there is always somewhere to type. A code block, an object or a
//! folded callout ends in no line that Return leads out of: ArrowDown out of it, when it is the last
//! block of its container, stops in an empty paragraph added at the container's end. The paragraph
//! is no undo step, and goes again when the caret leaves it unused.

use std::sync::{Arc, LazyLock};

use plume_model::{Node, Result, Value};
use plume_state::{
    EditorState, FieldValue, Plugin, PluginKey, PluginSpec, StateConfig, StateField, Transaction,
};
use plume_transform::Mappable;

use super::{Dispatch, caret_at};
use crate::names::{Cx, Names, NodeRole};

fn closed_at_end(names: &Names, node: &Node) -> bool {
    if !node.is_block() {
        return false;
    }
    if node.is_textblock() {
        return matches!(node.node_type().spec().get("code"), Value::Bool(true));
    }
    node.is_atom()
        || names.is_table(node)
        || names.is(node, NodeRole::ColumnList)
        || names.is_closed(node)
}

fn takes_paragraph_at_end(names: &Names, node: &Node) -> Result<bool> {
    let Some(paragraph) = names.node(NodeRole::Paragraph) else { return Ok(false) };
    let count = node.child_count();
    Ok(!names.is_closed(node) && node.can_replace_with(count, count, paragraph, None)?)
}

/// Where the paragraph goes: the end of the container whose last block the selection is in.
fn stop_below(names: &Names, state: &EditorState, vertical: bool) -> Result<Option<i64>> {
    let selection = state.selection();
    let selected = selection.selected_node().filter(|node| node.is_block());
    let (place, first, mut block) = if let Some(node) = selected {
        let from = selection.from_pos();
        (from, from.depth() + 1, node.clone())
    } else if let Some(cursor) = selection.cursor() {
        // An adapter sends ArrowDown only from a block's last line; ArrowRight counts at its end.
        let parent = cursor.parent();
        let at_end = cursor.parent_offset() == parent.content().size();
        if !parent.is_textblock() || (!vertical && !at_end) {
            return Ok(None);
        }
        (cursor, cursor.depth(), parent.clone())
    } else {
        return Ok(None);
    };
    for depth in (2..=first).rev() {
        let parent = place.node(depth - 1)?;
        let index = place.index(depth - 1)?;
        if index + 1 < parent.child_count() {
            let still_at_end =
                (vertical && names.is_row(parent)) || (index == 0 && names.is_closed(parent));
            if !still_at_end {
                return Ok(None);
            }
        } else if closed_at_end(names, &block) && takes_paragraph_at_end(names, parent)? {
            return place.end(depth - 1).map(Some);
        }
        block = parent.clone();
    }
    Ok(None)
}

/// Where the paragraph is, while it is unused.
type Pending = Option<i64>;

static KEY: LazyLock<PluginKey> = LazyLock::new(|| PluginKey::new("plumeCaretBelow"));

pub fn line_below(
    names: &Names,
    vertical: bool,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    line_at(names, stop_below(names, state, vertical)?, state, dispatch)
}

pub fn line_at(
    names: &Names,
    pos: Option<i64>,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let (Some(pos), Some(paragraph)) = (pos, names.node(NodeRole::Paragraph)) else {
        return Ok(false);
    };
    let place = state.doc().resolve(pos)?;
    let index = place.parent_index();
    if !place.parent().can_replace_with(index, index, paragraph, None)? {
        return Ok(false);
    }
    super::change(state, dispatch, |tr| {
        tr.insert(pos, paragraph.create(&Value::Null, None, None)?)?;
        caret_at(tr, pos + 1)?;
        tr.set_meta(KEY.name(), pos);
        tr.set_meta("addToHistory", false);
        tr.scroll_into_view();
        Ok(())
    })
}

struct UnusedLine(Cx);

impl StateField for UnusedLine {
    fn init(&self, _: &StateConfig, _: &EditorState) -> Result<FieldValue> {
        Ok(Arc::new(Pending::None))
    }

    fn apply(
        &self,
        tr: &Transaction,
        value: &FieldValue,
        _: &EditorState,
        state: &EditorState,
    ) -> Result<FieldValue> {
        let meta = tr.meta_value(KEY.name());
        if !meta.is_undefined() {
            return Ok(Arc::new(meta.as_int()));
        }
        let Some(pending) = value.downcast_ref::<Pending>().copied().flatten() else {
            return Ok(Arc::new(Pending::None));
        };
        let pos = tr.mapping.map(pending, 1);
        // Typed into (or gone): it is the person's now.
        let unused = state.doc().node_at(pos)?.is_some_and(|node| {
            self.0.is(&node, NodeRole::Paragraph) && node.content().size() == 0
        });
        Ok(Arc::new(unused.then_some(pos)))
    }
}

/// The paragraph `line_below` added, until it is typed in or the caret leaves it.
pub fn unused_line_below(cx: &Cx) -> Plugin {
    let append = |_: &[Arc<Transaction>], _: &EditorState, state: &EditorState| {
        let pending = KEY.get_state(state);
        let pending = pending.and_then(|value| value.downcast_ref::<Pending>().copied().flatten());
        let Some(pending) = pending else { return Ok(None) };
        let selection = state.selection();
        let inside = pending + 1;
        if selection.from() <= inside && selection.to() >= inside {
            return Ok(None);
        }
        let mut tr = state.tr();
        tr.set_meta(KEY.name(), Value::Null);
        tr.set_meta("addToHistory", false);
        // A container left with only this paragraph keeps it: it needs a block.
        if state.doc().resolve(pending)?.parent().child_count() > 1 {
            tr.delete(pending, pending + 2)?;
        }
        Ok(Some(tr))
    };
    Plugin::new(PluginSpec {
        key: Some(KEY.clone()),
        state: Some(Arc::new(UnusedLine(cx.clone()))),
        append_transaction: Some(Arc::new(append)),
        ..PluginSpec::default()
    })
}
