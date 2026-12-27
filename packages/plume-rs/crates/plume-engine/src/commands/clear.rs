use plume_model::{Result, Value};
use plume_state::{EditorState, StateConfig, Transaction};
use plume_transform::{Mappable, lift_target};

use super::{Dispatch, caught};

/// The state `tr` leads to, for a command to look at or run on, without the plugins.
pub fn state_after(state: &EditorState, tr: &Transaction) -> Result<EditorState> {
    let clock = state.clock();
    EditorState::create(&StateConfig {
        schema: None,
        doc: Some(tr.doc.clone()),
        selection: Some(tr.selection()?),
        stored_marks: tr.stored_marks().cloned(),
        plugins: Vec::new(),
        clock: Some(clock),
    })
}

/// TipTap's clearNodes: the textblocks in the selection become their parent's default block and are
/// lifted out of every wrapper, sweeping until nothing moves.
fn clear_nodes(tr: &mut Transaction) -> Result<()> {
    let start = tr.mapping.maps().len();
    let ranges = tr.selection()?;
    for range in ranges.ranges() {
        let (from, to) = (range.from.pos(), range.to.pos());
        let mut sweeps = 1;
        let mapping = tr.mapping.slice_from(start);
        let doc = tr.doc.clone();
        doc.try_nodes_between(mapping.map(from, 1), mapping.map(to, 1), |_, pos, _, _| {
            sweeps = sweeps.max(doc.resolve(pos)?.depth() + 1);
            Ok(true)
        })?;
        for _ in 0..sweeps {
            let before = tr.doc.clone();
            let sweep_start = tr.mapping.maps().len();
            let mapped = tr.mapping.slice_from(start);
            before.try_nodes_between(
                mapped.map(from, 1),
                mapped.map(to, 1),
                |node, pos, _, _| {
                    if node.is_text() {
                        return Ok(true);
                    }
                    let moved = tr.mapping.slice_from(sweep_start);
                    let node_start = tr.doc.resolve(moved.map(pos, 1))?;
                    let node_end = tr.doc.resolve(moved.map(pos + node.node_size(), 1))?;
                    let Some(range) = node_start.block_range(&node_end) else { return Ok(true) };
                    let target = lift_target(&range)?;
                    if node.is_textblock() {
                        let place =
                            node_start.parent().content_match_at(node_start.parent_index())?;
                        let at = tr.doc.node_at(range.start()?)?;
                        if let (Some(default), Some(at)) = (place.default_type(), at)
                            && !at.has_markup(default, &Value::Null, None)
                            && default.valid_content(at.content())
                        {
                            tr.set_node_markup(range.start()?, Some(default), &Value::Null, None)?;
                        }
                    }
                    if let Some(target) = target {
                        tr.lift(&range, target)?;
                    }
                    Ok(true)
                },
            )?;
            if tr.doc == before {
                break;
            }
        }
    }
    Ok(())
}

/// `command` where it applies, else after `clear_nodes`. What clearing did is kept even when the
/// command then does nothing.
pub fn or_after_clearing(
    state: &EditorState,
    dispatch: Dispatch,
    command: &dyn Fn(&EditorState, Dispatch) -> Result<bool>,
) -> Result<bool> {
    if command(state, None)? {
        return command(state, dispatch);
    }
    let mut tr = state.tr();
    clear_nodes(&mut tr)?;
    let (ran, made) = caught(&state_after(state, &tr)?, command)?;
    if !ran && !tr.doc_changed() {
        return Ok(false);
    }
    if let Some(dispatch) = dispatch {
        if let Some(next) = made {
            for step in &next.steps {
                tr.step(step.clone())?;
            }
            let selection = next.selection()?.bookmark()?.resolve(&tr.doc)?;
            tr.set_selection(selection)?;
        }
        dispatch(tr)?;
    }
    Ok(ran)
}
