//! The built-in commands. As in JavaScript, a command gives its transaction to `dispatch` and says
//! whether it applied; without `dispatch` it is only asked. Unlike `plume-commands`' ones, some
//! dispatch and still decline.

mod basics;
pub mod behaviours;
mod blocks;
mod caret_below;
mod clear;
mod folds;
mod insert;
mod keys;
mod pages;
mod paste;
mod run;
mod turn_into;

use plume_model::{NodeType, Result, Value};
use plume_state::{Command, EditorState, Selection, Transaction};

pub use basics::caret_after_block;
pub use clear::state_after;
pub use folds::caret_out_of;
pub use insert::value_of;
pub use pages::{request, requests_of};
pub use paste::{heading_into_line, link_over_selection, paste_and_mark, paste_text};
pub use run::run;

pub type Dispatch<'a> = Option<&'a mut (dyn FnMut(Transaction) -> Result<()> + 'a)>;

/// The same `dispatch` for a command run on the way.
pub fn again<'b>(dispatch: &'b mut Dispatch<'_>) -> Dispatch<'b> {
    match dispatch {
        Some(dispatch) => Some(&mut **dispatch),
        None => None,
    }
}

/// One of `plume-commands`' commands.
pub fn pm(state: &EditorState, dispatch: Dispatch, command: &Command) -> Result<bool> {
    let outcome = command(state, dispatch.is_some())?;
    let applies = outcome.applies();
    if let (Some(tr), Some(dispatch)) = (outcome.into_transaction(), dispatch) {
        dispatch(tr)?;
    }
    Ok(applies)
}

/// Dispatches what `make` does to a transaction, when that is wanted.
pub fn change(
    state: &EditorState,
    dispatch: Dispatch,
    make: impl FnOnce(&mut Transaction) -> Result<()>,
) -> Result<bool> {
    if let Some(dispatch) = dispatch {
        let mut tr = state.tr();
        make(&mut tr)?;
        dispatch(tr)?;
    }
    Ok(true)
}

/// What `command` dispatches, instead of applying it, and whether it applied.
pub fn caught(
    state: &EditorState,
    command: impl FnOnce(&EditorState, Dispatch) -> Result<bool>,
) -> Result<(bool, Option<Transaction>)> {
    let mut made = None;
    let applied = command(
        state,
        Some(&mut |tr| {
            made = Some(tr);
            Ok(())
        }),
    )?;
    Ok((applied, made))
}

pub fn caret_at(tr: &mut Transaction, pos: i64) -> Result<()> {
    let caret = Selection::text_at(&tr.doc, pos, pos)?;
    tr.set_selection(caret)
}

/// The depth of the innermost node of a type around the selection.
fn depth_of(state: &EditorState, node_type: Option<NodeType>) -> Result<Option<i64>> {
    let from = state.selection().from_pos();
    for depth in (1..=from.depth()).rev() {
        if Some(from.node(depth)?.node_type()) == node_type {
            return Ok(Some(depth));
        }
    }
    Ok(None)
}

const NO_ATTRS: Value = Value::Null;
