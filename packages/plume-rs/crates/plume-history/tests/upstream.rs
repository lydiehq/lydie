//! prosemirror-history's own tests (test/ at 1.5.1, MIT), under their own names.

use std::sync::Arc;

use plume_history::*;
use plume_model::testing::*;
use plume_model::{Node, Result, Slice, doc, p};
use plume_state::{
    Clock, EditorState, Outcome, Plugin, PluginSpec, Selection, StateConfig, Transaction,
};
use plume_transform::{ReplaceStep, Step};

fn text(text: &str) -> Node {
    schema().text(text, None).unwrap()
}

/// Puts the text of the meta `add` at the start.
fn adding() -> Plugin {
    Plugin::new(PluginSpec {
        append_transaction: Some(Arc::new(|trs, _, state| {
            let add = trs[0].meta_value("add");
            if !add.truthy() {
                return Ok(None);
            }
            let mut tr = state.tr();
            tr.insert(1, schema().text(add.to_js_string(), None)?)?;
            Ok(Some(tr))
        })),
        ..PluginSpec::default()
    })
}

struct TestState {
    state: EditorState,
}

impl TestState {
    fn with(doc: Built, options: HistoryOptions, mut plugins: Vec<Plugin>) -> TestState {
        plugins.insert(0, history(options));
        let clock: Clock = Arc::new(|| 1000);
        let config = StateConfig {
            doc: Some(doc.node),
            plugins,
            clock: Some(clock),
            ..StateConfig::default()
        };
        TestState { state: EditorState::create(&config).unwrap() }
    }

    fn new(doc: Built) -> TestState {
        TestState::with(doc, HistoryOptions::default(), vec![])
    }

    fn empty() -> TestState {
        TestState::new(doc!(p!()))
    }

    fn change(&mut self, change: impl FnOnce(&mut Transaction) -> Result<()>) {
        let mut tr = self.state.tr();
        change(&mut tr).unwrap();
        self.state = self.state.apply(tr).unwrap();
    }

    fn selection(&self) -> &Selection {
        self.state.selection()
    }

    #[track_caller]
    fn is(&self, doc: Built) {
        assert_eq!(*self.state.doc(), doc.node);
    }

    fn typed(&mut self, text: &'static str) {
        self.change(|tr| tr.insert_text(text));
    }

    fn close(&mut self) {
        self.change(|tr| {
            close_history(tr);
            Ok(())
        });
    }

    fn compress(&mut self) {
        self.state = compressed(&self.state).unwrap();
    }

    fn command(
        &mut self,
        command: fn(&EditorState, bool) -> Result<Outcome>,
        change: impl FnOnce(&mut Transaction),
    ) {
        if let Some(mut tr) = command(&self.state, true).unwrap().into_transaction() {
            change(&mut tr);
            self.state = self.state.apply(tr).unwrap();
        }
    }

    fn undo(&mut self) {
        self.command(undo, |_| ());
    }

    fn redo(&mut self) {
        self.command(redo, |_| ());
    }
}

fn unsynced_complex(compress: bool) {
    let mut state = TestState::empty();
    let unsynced = |tr: &mut Transaction| tr.set_meta("addToHistory", false);
    state.typed("hello");
    state.close();
    state.typed("!");
    state.change(|tr| {
        unsynced(tr);
        tr.insert_text_at("....", 1, 1)
    });
    state.change(|tr| tr.split(3, 1, None));
    state.is(doc!(p!(".."), p!("..hello!")));
    state.change(|tr| {
        unsynced(tr);
        tr.split(2, 1, None)
    });
    if compress {
        state.compress();
    }
    state.undo();
    state.undo();
    state.is(doc!(p!("."), p!("...hello")));
    state.undo();
    state.is(doc!(p!("."), p!("...")));
}

#[test]
fn enables_undo() {
    let mut state = TestState::empty();
    state.typed("a");
    state.typed("b");
    state.is(doc!(p!("ab")));
    state.undo();
    state.is(doc!(p!()));
}

#[test]
fn enables_redo() {
    let mut state = TestState::empty();
    state.typed("a");
    state.typed("b");
    state.undo();
    state.is(doc!(p!()));
    state.redo();
    state.is(doc!(p!("ab")));
}

#[test]
fn tracks_multiple_levels_of_history() {
    let mut state = TestState::empty();
    state.typed("a");
    state.typed("b");
    state.change(|tr| {
        tr.insert_text_at("c", 1, 1)?;
        Ok(())
    });
    state.is(doc!(p!("cab")));
    state.undo();
    state.is(doc!(p!("ab")));
    state.undo();
    state.is(doc!(p!()));
    state.redo();
    state.is(doc!(p!("ab")));
    state.redo();
    state.is(doc!(p!("cab")));
    state.undo();
    state.is(doc!(p!("ab")));
}

#[test]
fn starts_a_new_event_when_newgroupdelay_elapses() {
    let options = HistoryOptions { new_group_delay: 1000, ..HistoryOptions::default() };
    let mut state = TestState::with(doc!(p!()), options, vec![]);
    state.change(|tr| {
        tr.insert_text("a")?;
        tr.time = 1000;
        Ok(())
    });
    state.change(|tr| {
        tr.insert_text("b")?;
        tr.time = 1600;
        Ok(())
    });
    assert_eq!(undo_depth(&state.state), 1);
    state.change(|tr| {
        tr.insert_text("c")?;
        tr.time = 2700;
        Ok(())
    });
    assert_eq!(undo_depth(&state.state), 2);
    state.undo();
    state.change(|tr| {
        tr.insert_text("d")?;
        tr.time = 2800;
        Ok(())
    });
    assert_eq!(undo_depth(&state.state), 2);
}

#[test]
fn starts_a_new_event_for_non_adjacent_changes() {
    let options = HistoryOptions { new_group_delay: 1000, ..HistoryOptions::default() };
    let mut state = TestState::with(doc!(p!("abc")), options, vec![]);
    state.change(|tr| {
        tr.insert_text_at("x", 1, 1)?;
        Ok(())
    });
    state.change(|tr| {
        tr.insert_text_at("y", 5, 5)?;
        Ok(())
    });
    assert_eq!(undo_depth(&state.state), 2);
}

#[test]
fn doesnt_get_confused_by_non_replacement_steps_when_checking_adjacency() {
    let options = HistoryOptions { new_group_delay: 1000, ..HistoryOptions::default() };
    let mut state = TestState::with(doc!(p!()), options, vec![]);
    state.change(|tr| {
        tr.insert_text_at("x", 1, 1)?;
        tr.add_mark(1, 2, &mark("em"))?;
        Ok(())
    });
    state.change(|tr| {
        tr.insert_text_at("y", 2, 2)?;
        tr.add_mark(2, 3, &mark("em"))?;
        Ok(())
    });
    assert_eq!(undo_depth(&state.state), 1);
}

#[test]
fn allows_changes_that_arent_part_of_the_history() {
    let mut state = TestState::empty();
    state.typed("hello");
    state.change(|tr| {
        tr.insert_text_at("oops", 1, 1)?;
        tr.set_meta("addToHistory", false);
        Ok(())
    });
    state.change(|tr| {
        tr.insert_text_at("!", 10, 10)?;
        tr.set_meta("addToHistory", false);
        Ok(())
    });
    state.undo();
    state.is(doc!(p!("oops!")));
}

#[test]
fn doesnt_get_confused_by_an_undo_not_adding_any_redo_item() {
    let mut state = TestState::empty();
    state.change(|tr| {
        tr.insert_text("foo")?;
        Ok(())
    });
    state.change(|tr| {
        tr.replace_with(1, 4, text("bar"))?;
        tr.set_meta("addToHistory", false);
        Ok(())
    });
    state.undo();
    state.redo();
    state.is(doc!(p!("bar")));
}

#[test]
fn can_handle_complex_editing_sequences() {
    unsynced_complex(false);
}

#[test]
fn can_handle_complex_editing_sequences_with_compression() {
    unsynced_complex(true);
}

#[test]
fn supports_overlapping_edits() {
    let mut state = TestState::empty();
    state.typed("hello");
    state.close();
    state.change(|tr| {
        tr.delete(1, 6)?;
        Ok(())
    });
    state.is(doc!(p!()));
    state.undo();
    state.is(doc!(p!("hello")));
    state.undo();
    state.is(doc!(p!()));
}

#[test]
fn supports_overlapping_edits_that_arent_collapsed() {
    let mut state = TestState::empty();
    state.change(|tr| {
        tr.insert_text_at("h", 1, 1)?;
        tr.set_meta("addToHistory", false);
        Ok(())
    });
    state.typed("ello");
    state.close();
    state.change(|tr| {
        tr.delete(1, 6)?;
        Ok(())
    });
    state.is(doc!(p!()));
    state.undo();
    state.is(doc!(p!("hello")));
    state.undo();
    state.is(doc!(p!("h")));
}

#[test]
fn supports_overlapping_unsynced_deletes() {
    let mut state = TestState::empty();
    state.typed("hi");
    state.close();
    state.typed("hello");
    state.change(|tr| {
        tr.delete(1, 8)?;
        tr.set_meta("addToHistory", false);
        Ok(())
    });
    state.is(doc!(p!()));
    state.undo();
    state.is(doc!(p!()));
}

#[test]
fn can_go_back_and_forth_through_history_multiple_times() {
    let mut state = TestState::empty();
    state.typed("one");
    state.typed(" two");
    state.close();
    state.typed(" three");
    state.change(|tr| {
        tr.insert_text_at("zero ", 1, 1)?;
        Ok(())
    });
    state.close();
    state.change(|tr| {
        tr.split(1, 1, None)?;
        Ok(())
    });
    state.change(|tr| {
        let selection = Selection::text_at(&tr.doc, 1, 1)?;
        tr.set_selection(selection)?;
        Ok(())
    });
    state.typed("top");
    for _ in 0..3 {
        for _ in 0..4 {
            state.undo();
        }
        state.is(doc!(p!()));
        for _ in 0..4 {
            state.redo();
        }
        state.is(doc!(p!("top"), p!("zero one two three")));
    }
}

#[test]
fn supports_non_tracked_changes_next_to_tracked_changes() {
    let mut state = TestState::empty();
    state.typed("o");
    state.change(|tr| {
        tr.split(1, 1, None)?;
        Ok(())
    });
    state.change(|tr| {
        tr.insert_text_at("zzz", 4, 4)?;
        tr.set_meta("addToHistory", false);
        Ok(())
    });
    state.undo();
    state.is(doc!(p!("zzz")));
}

#[test]
fn can_go_back_and_forth_through_history_when_preserving_items() {
    let mut state = TestState::empty();
    state.typed("one");
    state.typed(" two");
    state.close();
    let head = state.selection().head();
    state.change(|tr| {
        tr.insert_text_at("xxx", head, head)?;
        tr.set_meta("addToHistory", false);
        Ok(())
    });
    state.typed(" three");
    state.change(|tr| {
        tr.insert_text_at("zero ", 1, 1)?;
        Ok(())
    });
    state.close();
    state.change(|tr| {
        tr.split(1, 1, None)?;
        Ok(())
    });
    state.change(|tr| {
        let selection = Selection::text_at(&tr.doc, 1, 1)?;
        tr.set_selection(selection)?;
        Ok(())
    });
    state.typed("top");
    state.change(|tr| {
        tr.insert_text_at("yyy", 1, 1)?;
        tr.set_meta("addToHistory", false);
        Ok(())
    });
    for i in 0..3 {
        if i == 2 {
            state.compress();
        }
        for _ in 0..4 {
            state.undo();
        }
        state.is(doc!(p!("yyyxxx")));
        for _ in 0..4 {
            state.redo();
        }
        state.is(doc!(p!("yyytop"), p!("zero one twoxxx three")));
    }
}

#[test]
fn restores_selection_on_undo() {
    let mut state = TestState::empty();
    state.typed("hi");
    state.close();
    state.change(|tr| {
        let selection = Selection::text_at(&tr.doc, 1, 3)?;
        tr.set_selection(selection)?;
        Ok(())
    });
    let selection = state.selection().clone();
    state.change(|tr| {
        tr.replace_with(selection.from(), selection.to(), text("hello"))?;
        Ok(())
    });
    let selection2 = state.selection().clone();
    state.undo();
    assert!(*state.selection() == selection);
    state.redo();
    assert!(*state.selection() == selection2);
}

#[test]
fn rebases_selection_on_undo() {
    let mut state = TestState::empty();
    state.typed("hi");
    state.close();
    state.change(|tr| {
        let selection = Selection::text_at(&tr.doc, 1, 3)?;
        tr.set_selection(selection)?;
        Ok(())
    });
    state.change(|tr| {
        tr.insert(1, text("hello"))?;
        Ok(())
    });
    state.change(|tr| {
        tr.insert(1, text("---"))?;
        tr.set_meta("addToHistory", false);
        Ok(())
    });
    state.undo();
    assert_eq!(state.selection().head(), 6);
}

#[test]
fn handles_change_overwriting_in_item_preserving_mode() {
    let preserve =
        Plugin::new(PluginSpec { history_preserve_items: true, ..PluginSpec::default() });
    let mut state = TestState::with(doc!(p!()), HistoryOptions::default(), vec![preserve]);
    state.typed("a");
    state.typed("b");
    state.close();
    state.change(|tr| {
        let selection = Selection::text_at(&tr.doc, 1, 3)?;
        tr.set_selection(selection)?;
        Ok(())
    });
    state.typed("c");
    state.undo();
    state.undo();
    state.is(doc!(p!()));
}

#[test]
fn supports_querying_for_the_undo_and_redo_depth() {
    let mut state = TestState::empty();
    state.typed("a");
    assert_eq!(undo_depth(&state.state), 1);
    assert_eq!(redo_depth(&state.state), 0);
    state.change(|tr| {
        tr.insert_text_at("b", 1, 1)?;
        tr.set_meta("addToHistory", false);
        Ok(())
    });
    assert_eq!(undo_depth(&state.state), 1);
    assert_eq!(redo_depth(&state.state), 0);
    state.undo();
    assert_eq!(undo_depth(&state.state), 0);
    assert_eq!(redo_depth(&state.state), 1);
    state.redo();
    assert_eq!(undo_depth(&state.state), 1);
    assert_eq!(redo_depth(&state.state), 0);
}

#[test]
fn all_functions_gracefully_handle_editorstates_without_history() {
    let config = StateConfig { schema: Some(schema()), ..StateConfig::default() };
    let state = EditorState::create(&config).unwrap();
    assert_eq!((undo_depth(&state), redo_depth(&state)), (0, 0));
    assert!(!undo(&state, true).unwrap().applies());
    assert!(!redo(&state, true).unwrap().applies());
}

#[test]
fn truncates_history() {
    let options = HistoryOptions { depth: 2, ..HistoryOptions::default() };
    let mut state = TestState::with(doc!(p!()), options, vec![]);
    for i in 1..40 {
        state.typed("a");
        state.close();
        assert_eq!(undo_depth(&state.state), (i - 2) % 21 + 2);
    }
}

#[test]
fn supports_transactions_with_multiple_steps() {
    let mut state = TestState::empty();
    state.change(|tr| {
        tr.insert_text("a")?;
        tr.insert_text("b")?;
        Ok(())
    });
    state.change(|tr| {
        tr.insert_text_at("c", 1, 1)?;
        Ok(())
    });
    state.is(doc!(p!("cab")));
    state.undo();
    state.is(doc!(p!("ab")));
    state.undo();
    state.is(doc!(p!()));
    state.redo();
    state.is(doc!(p!("ab")));
    state.redo();
    state.is(doc!(p!("cab")));
    state.undo();
    state.is(doc!(p!("ab")));
}

#[test]
fn combines_appended_transactions_in_the_event_started_by_the_base_transaction() {
    let append = Plugin::new(PluginSpec {
        append_transaction: Some(Arc::new(|_, _, state| {
            if state.doc().content().size() != 4 {
                return Ok(None);
            }
            let mut tr = state.tr();
            tr.insert(1, text("A"))?;
            Ok(Some(tr))
        })),
        ..PluginSpec::default()
    });
    let mut state = TestState::with(doc!(p!("x")), HistoryOptions::default(), vec![append]);
    state.change(|tr| {
        tr.insert(2, text("I"))?;
        Ok(())
    });
    state.is(doc!(p!("AxI")));
    assert_eq!(undo_depth(&state.state), 1);
    state.undo();
    state.is(doc!(p!("x")));
}

#[test]
fn includes_transactions_appended_to_undo_in_the_redo_history() {
    let mut state = TestState::with(doc!(p!("x")), HistoryOptions::default(), vec![adding()]);
    state.change(|tr| {
        tr.insert(2, text("I"))?;
        tr.set_meta("add", "A");
        Ok(())
    });
    state.is(doc!(p!("AxI")));
    state.command(undo, |tr| tr.set_meta("add", "B"));
    state.is(doc!(p!("Bx")));
    state.command(redo, |tr| tr.set_meta("add", "C"));
    state.is(doc!(p!("CAxI")));
    state.undo();
    state.is(doc!(p!("Bx")));
}

#[test]
fn doesnt_close_the_history_on_appended_transactions() {
    let mut state = TestState::with(doc!(p!("x")), HistoryOptions::default(), vec![adding()]);
    state.change(|tr| {
        tr.insert(2, text("R"))?;
        tr.set_meta("add", "A");
        Ok(())
    });
    state.change(|tr| {
        tr.insert(3, text("M"))?;
        Ok(())
    });
    state.undo();
    state.is(doc!(p!("x")));
}

#[test]
fn supports_rebasing() {
    let mut state = TestState::empty();
    state.typed("base");
    state.close();
    let base = state.state.doc().clone();
    let step = |pos, content| ReplaceStep::new(pos, pos, Slice::new(text(content).into(), 0, 0));
    let right: Step = step(5, " right").into();
    state.change(|tr| {
        tr.step(right.clone())?;
        Ok(())
    });
    state.is(doc!(p!("base right")));
    assert_eq!(undo_depth(&state.state), 2);
    state.change(|tr| {
        tr.step(right.invert(&base)?)?;
        tr.step(step(1, "left "))?;
        let mapped = right.map(&tr.mapping.slice_from(1)).unwrap();
        tr.step(mapped)?;
        let last = tr.steps.len() - 1;
        tr.mapping.set_mirror(0, last);
        tr.set_meta("addToHistory", false);
        tr.set_meta("rebased", 1);
        Ok(())
    });
    state.is(doc!(p!("left base right")));
    assert_eq!(undo_depth(&state.state), 2);
    state.undo();
    state.is(doc!(p!("left base")));
    state.redo();
    state.is(doc!(p!("left base right")));
}

#[test]
fn properly_maps_selection_when_rebasing() {
    let mut state = TestState::new(doc!(p!("123456789ABCD")));
    state.change(|tr| {
        let selection = Selection::text_at(&tr.doc, 6, 13)?;
        tr.set_selection(selection)?;
        Ok(())
    });
    state.change(|tr| {
        tr.delete(6, 13)?;
        Ok(())
    });
    state.change(|tr| {
        tr.insert(6, text("6789ABC"))?;
        tr.insert(14, text("E"))?;
        tr.delete(6, 13)?;
        tr.set_meta("rebased", 1);
        tr.set_meta("addToHistory", false);
        tr.mapping.set_mirror(0, 2);
        Ok(())
    });
    state.undo();
}
