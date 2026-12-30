use plume_commands::Command;
use plume_model::testing::{Built, schema};
use plume_model::{Node, NodeType};
pub use plume_state::EditorState;
use plume_state::{Selection, StateConfig};

pub fn node_type(name: &str) -> NodeType {
    schema().node_type(name).unwrap()
}

/// What the tags `a` and `b` select, or the start.
fn sel_for(doc: &Built) -> Selection {
    let Some(a) = doc.maybe_tag("a") else { return Selection::at_start(doc).unwrap() };
    let anchor = doc.resolve(a).unwrap();
    if !anchor.parent().inline_content() {
        return Selection::node(anchor).unwrap();
    }
    let head = doc.maybe_tag("b").map_or(anchor.clone(), |b| doc.resolve(b).unwrap());
    Selection::text(anchor, head)
}

pub fn state_with(doc: &Node, selection: Selection) -> EditorState {
    let (doc, selection) = (Some(doc.clone()), Some(selection));
    EditorState::create(&StateConfig { doc, selection, ..StateConfig::default() }).unwrap()
}

pub fn mk_state(doc: &Built) -> EditorState {
    state_with(doc, sel_for(doc))
}

pub fn run(state: EditorState, command: &Command) -> EditorState {
    let asked = command(&state, false).unwrap().applies();
    let outcome = command(&state, true).unwrap();
    assert_eq!(asked, outcome.applies());
    outcome.into_transaction().map_or(state.clone(), |tr| state.apply(tr).unwrap())
}

/// The command gives `result`, with its selection where that has tags, or does nothing.
pub fn apply(doc: Built, command: &Command, result: Option<Built>) {
    let state = run(mk_state(&doc), command);
    let expected = result.as_ref().unwrap_or(&doc);
    assert_eq!(*state.doc(), expected.node);
    if let Some(result) = result.filter(|result| result.maybe_tag("a").is_some()) {
        assert!(*state.selection() == sel_for(&result));
    }
}
