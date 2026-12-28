//! The built-ins by the name a definition gives them (`definition::registry::STEPS`).

use plume_commands as pm_commands;
use plume_model::{Error, Result, Str, Value};
use plume_state::EditorState;

use super::blocks::{insert_at_line, switch_list, toggle_quote};
use super::insert::{Given, value_of};
use super::turn_into::{Into_, turn_into};
use super::{Dispatch, again, basics, caret_below, folds, insert, keys, pages, pm};
use crate::block_selection as blocks;
use crate::definition::values::{read_attributes, read_given};
use crate::definition::{Params, Step};
use crate::grid::{self, Axis};
use crate::names::{Cx, MarkRole};
use crate::util::nullish;

/// The steps are tried in order until one applies.
pub fn run(
    cx: &Cx,
    chain: &[Step],
    args: &Value,
    state: &EditorState,
    mut dispatch: Dispatch,
) -> Result<bool> {
    for step in chain {
        if run_step(cx, step, args, state, again(&mut dispatch))? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// The attributes for this run. Without any there are none, as ProseMirror tells no attributes from
/// an empty set of them.
fn attributes(cx: &Cx, params: &Params, args: &Value) -> Result<Option<Given>> {
    let Some((each, node)) = params.attributes() else { return Ok(Some(None)) };
    let read = read_attributes(each, |given| read_given(given, args, cx, node))?;
    Ok(read.map(|attrs| (!attrs.is_empty()).then_some(attrs)))
}

/// The positions the host gives under these names, where it gives numbers. None when one is nowhere in
/// the document, which may have changed since: the command then declines.
fn positions<const N: usize>(
    args: &Value,
    names: [&str; N],
    state: &EditorState,
) -> Option<Option<[i64; N]>> {
    let size = state.doc().content().size();
    let mut found = [0; N];
    for (own, name) in found.iter_mut().zip(names) {
        if !matches!(args.get(name), Value::Number(_)) {
            return Some(None);
        }
        *own = args.get(name).as_int().unwrap_or(-1);
    }
    found.iter().all(|pos| (0..=size).contains(pos)).then_some(Some(found))
}

fn position(args: &Value, state: &EditorState) -> Option<Option<i64>> {
    positions(args, ["pos"], state).map(|found| found.map(|[pos]| pos))
}

fn run_step(
    cx: &Cx,
    step: &Step,
    args: &Value,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let params = &step.params;
    let Some(attrs) = attributes(cx, params, args)? else { return Ok(false) };
    let mut value = Value::Undefined;
    for name in ["href", "text", "count", "type", "direction", "title"] {
        if let Some((given, node)) = params.value(name) {
            match read_given(given, args, cx, node)? {
                Some(read) => value = read,
                None => return Ok(false),
            }
        }
    }
    let node = || params.node("node");
    let down = params.is("direction", "down");
    let vertical = down || params.is("direction", "up");
    let axis = if vertical { Axis::Vertical } else { Axis::Horizontal };
    let dir = if down || params.is("direction", "right") { 1 } else { -1 };
    let made = |dispatch: Dispatch, tr: Result<Option<plume_state::Transaction>>| {
        let Some(tr) = tr? else { return Ok(false) };
        if let Some(dispatch) = dispatch {
            dispatch(tr)?;
        }
        Ok(true)
    };
    let link = cx.mark(MarkRole::Link);
    match step.name {
        "take" => Ok(true),
        "undo" => pm(state, dispatch, &plume_history::undo),
        "redo" => pm(state, dispatch, &plume_history::redo),
        "selectAll" => pm(state, dispatch, &pm_commands::select_all),
        "selectBlockText" => keys::select_block_text(state, dispatch),
        "selectBlock" => blocks::select_block(cx, state, dispatch),
        "extendBlocks" => blocks::extend(cx, down, state, dispatch),
        "extendBlocksTo" => match position(args, state) {
            Some(Some(pos)) => blocks::extend_blocks(cx, pos, state, dispatch),
            _ => Ok(false),
        },
        "moveBlockSelection" => blocks::move_selection(cx, down, state, dispatch),
        "enterBlocks" => blocks::enter(cx, state, dispatch),
        "deleteBlocks" => blocks::remove(state, dispatch),
        "deleteSelection" => pm(state, dispatch, &pm_commands::delete_selection),
        "deleteEmptyBlock" => basics::delete_current_node(state, dispatch),
        "joinBackward" => pm(state, dispatch, &pm_commands::join_backward),
        "joinForward" => pm(state, dispatch, &pm_commands::join_forward),
        "selectNodeBackward" => pm(state, dispatch, &pm_commands::select_node_backward),
        "selectNodeForward" => pm(state, dispatch, &pm_commands::select_node_forward),
        "newlineInCode" => pm(state, dispatch, &pm_commands::newline_in_code),
        "exitCode" => pm(state, dispatch, &pm_commands::exit_code),
        "createParagraphNear" => pm(state, dispatch, &pm_commands::create_paragraph_near),
        "liftEmptyBlock" => pm(state, dispatch, &pm_commands::lift_empty_block),
        "splitBlock" => basics::keeping_marks(state, dispatch, link, basics::split_block_or_line),
        "lineBreak" => insert::line_break(cx, state, dispatch),
        "toggleMark" => insert::switch_mark(params.mark("mark")?, state, dispatch),
        "setLink" => insert::set_link(params.mark("mark")?, &value, state, dispatch),
        "editLink" => keys::edit_link(params.mark("mark")?, state, dispatch),
        "setBlock" => insert::set_block(node()?, &attrs, state, dispatch),
        "setBlockClearing" => insert::set_block_clearing(node()?, &attrs, state, dispatch),
        "toggleBlock" => insert::toggle_block(cx, node()?, &attrs, state, dispatch),
        "switchBlock" => insert::switch_block(cx, node()?, &attrs, state, dispatch),
        "toggleList" => {
            insert::toggle_list(cx, params.node("list")?, params.node("item")?, state, dispatch)
        }
        "switchList" => {
            switch_list(cx, params.node("list")?, params.node("item")?, state, dispatch)
        }
        "toggleWrap" => insert::toggle_wrap(node()?, state, dispatch),
        "switchWrap" => toggle_quote(node()?, state, dispatch),
        "toggleWrapWith" => insert::toggle_wrap_with(node()?, &attrs, state, dispatch),
        "wrapIn" => insert::wrap_in(node()?, &attrs, state, dispatch),
        "liftFrom" => insert::lift_from(node()?, state, dispatch),
        "insertNode" => {
            let text = value.as_str().filter(|text| !text.is_empty());
            let text = text.map(|text| cx.schema.text(text.clone(), None)).transpose()?;
            let made = node()?.create(&value_of(&attrs), text.map(Into::into), None)?;
            insert::insert_node(cx, &made, state, dispatch)
        }
        "insertBlock" => insert::insert_block(cx, node()?, state, dispatch),
        "insertBlockAtLine" => insert_at_line(cx, node()?, state, dispatch),
        "insertTable" => insert::insert_table(cx, args, state, dispatch),
        "insertColumns" => {
            let max = params.integer("max").unwrap_or_default();
            insert::insert_columns(cx, &value, max, state, dispatch)
        }
        "insertReference" => {
            insert::insert_reference(cx, node()?, params.flag("whole"), args, state, dispatch)
        }
        "insertReferences" => {
            insert::insert_references(node()?, args.get("targets"), state, dispatch)
        }
        "splitItem" => {
            let item = params.node("item")?;
            let attrs = value_of(&attrs);
            basics::keeping_marks(state, dispatch, link, |state, dispatch| {
                pm(state, dispatch, &|state, run| {
                    pm_commands::split_list_item(state, run, &[item], &attrs)
                })
            })
        }
        "sinkItem" => {
            let item = params.node("item")?;
            pm(state, dispatch, &|state, run| pm_commands::sink_list_item(state, run, &[item]))
        }
        "liftItem" => {
            let item = params.node("item")?;
            pm(state, dispatch, &|state, run| pm_commands::lift_list_item(state, run, &[item]))
        }
        "listBackspace" => keys::list_backspace(cx, state, dispatch),
        "listDelete" => keys::list_delete(cx, state, dispatch),
        "hoistBranchingList" => keys::hoist_branching_list(cx, state, dispatch),
        "indent" => keys::indent(cx, state, dispatch),
        "outdent" => keys::outdent(cx, state, dispatch),
        "indentBlocks" => keys::tab_on_blocks(cx, false, state, dispatch),
        "outdentBlocks" => keys::tab_on_blocks(cx, true, state, dispatch),
        "codeBlockExit" => keys::code_block_exit(cx, state, dispatch),
        "codeBlockBackspace" => keys::code_block_backspace(cx, state, dispatch),
        "codeBlockArrowUp" => keys::code_block_arrow_up(cx, state, dispatch),
        "codeBlockArrowDown" => keys::code_block_arrow_down(state, dispatch),
        "quoteBackspace" => keys::quote_backspace(cx, state, dispatch),
        "clearFirstBlock" => keys::clear_first_block(cx, state, dispatch),
        "lineBelow" => caret_below::line_below(cx, !params.flag("atEnd"), state, dispatch),
        "lineAt" => match position(args, state) {
            Some(pos) => caret_below::line_at(cx, pos, state, dispatch),
            None => Ok(false),
        },
        "toggleEnter" => made(dispatch, folds::toggle_enter(cx, state)),
        "toggleBackspace" => made(dispatch, folds::toggle_backspace(cx, state)),
        "backspaceAfterFold" => made(dispatch, folds::backspace_after_fold(cx, state)),
        "deleteAtFoldEdge" => made(dispatch, folds::delete_at_fold_edge(cx, state)),
        "indentIntoToggle" => made(dispatch, folds::indent_into_toggle(cx, state)),
        "outdentFromToggle" => made(dispatch, folds::outdent_from_toggle(cx, state)),
        "arrowPastFolds" => keys::arrow_past_folds(cx, dir, !vertical, state, dispatch),
        "setFold" => {
            let open = matches!(args.get("open"), Value::Bool(true));
            let Some(pos) = position(args, state) else { return Ok(false) };
            made(dispatch, folds::set_fold(cx, pos, open, state))
        }
        "toggleFold" => keys::toggle_fold_around(cx, state, dispatch),
        "toggleAllFolds" => keys::toggle_all_folds(cx, state, dispatch),
        "toggleToggle" => keys::toggle_toggle(cx, state, dispatch),
        "turnInto" => {
            let Some(kind) = Into_::named(&value) else { return Ok(false) };
            let Some(range) = positions(args.get("range"), ["from", "to"], state) else {
                return Ok(false);
            };
            made(dispatch, turn_into(cx, kind, range.map(|[from, to]| (from, to)), state))
        }
        "turnIntoText" => keys::turn_into_text(cx, state, dispatch),
        "duplicateBlock" => keys::duplicate_block(cx, state, dispatch),
        "moveBlock" => {
            let down = value.as_str().is_some_and(|value| value.is("down"));
            keys::move_block(cx, down, state, dispatch)
        }
        "toggleAttribute" => {
            let attribute = params.text("attribute").ok_or_else(|| Error::missing("attribute"))?;
            keys::flip_around(node()?, attribute, state, dispatch)
        }
        "openNode" => keys::open_node(node()?, params.is("where", "selected"), state, dispatch),
        "lineIntoPage" => {
            let request = params.text("request").ok_or_else(|| Error::missing("request"))?;
            pages::line_into_page(cx, request, state, dispatch)
        }
        "insertPage" => {
            let request = params.text("request").ok_or_else(|| Error::missing("request"))?;
            let title: Str = if nullish(&value) { "".into() } else { value.to_js_string() };
            pages::insert_page(cx, request, title, state, dispatch)
        }
        "respond" => pages::respond(cx, args.get("id"), args.get("value"), state, dispatch),
        "nextCell" => grid::tab_in_table(cx, state, dispatch),
        "previousCell" => grid::go_to_cell(cx, -1, state, dispatch),
        "lineBreakInCell" => grid::line_break_in_cell(cx, state, dispatch),
        "enterCells" => grid::enter_cells(state, dispatch),
        "deleteCells" => grid::delete_cells(state, dispatch),
        "arrowInTable" => grid::arrow_in_table(cx, axis, dir, state, dispatch),
        "selectCells" => grid::shift_arrow_in_table(cx, axis, dir, state, dispatch),
        name => Err(Error::missing(name)),
    }
}
