use plume_model::testing::*;
use plume_model::{
    Marks, Node, Result, Value, a, blockquote, br, doc, em, hr, img, li, p, pre, ul,
};
use plume_state::{EditorState, Selection, StateConfig, Transaction};

fn sel_for(doc: &Built) -> Selection {
    let Some(a) = doc.maybe_tag("a") else { return Selection::at_start(doc).unwrap() };
    let anchor = doc.resolve(a).unwrap();
    if !anchor.parent().inline_content() {
        return Selection::node(anchor).unwrap();
    }
    let head = doc.maybe_tag("b").map_or(anchor.clone(), |b| doc.resolve(b).unwrap());
    Selection::text(anchor, head)
}

fn leaf(name: &str) -> Node {
    schema().node(name, &Value::Null, None, None).unwrap()
}

fn text(text: &str) -> Node {
    schema().text(text, None).unwrap()
}

struct TestState {
    state: EditorState,
}

impl TestState {
    fn new(doc: Built) -> TestState {
        let selection = sel_for(&doc);
        let config = StateConfig {
            doc: Some(doc.node),
            selection: Some(selection),
            ..StateConfig::default()
        };
        TestState { state: EditorState::create(&config).unwrap() }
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

    fn stored_marks(&self) -> Option<&Marks> {
        self.state.stored_marks()
    }

    fn delete_selection(&mut self) {
        self.change(|tr| tr.delete_selection());
    }

    fn text_sel(&mut self, anchor: i64, head: i64) {
        let selection = Selection::text_at(self.state.doc(), anchor, head).unwrap();
        self.change(|tr| tr.set_selection(selection));
    }

    fn node_sel(&mut self, pos: i64) {
        let selection = Selection::node_at(self.state.doc(), pos).unwrap();
        self.change(|tr| tr.set_selection(selection));
    }
}

mod selection_ {
    use super::*;

    #[test]
    fn should_follow_changes() {
        let mut state = TestState::new(doc!(p!("hi")));
        state.change(|tr| {
            tr.insert_text_at("xy", 1, 1)?;
            Ok(())
        });
        assert_eq!(state.selection().head(), 3);
        assert_eq!(state.selection().anchor(), 3);
        state.change(|tr| {
            tr.insert_text_at("zq", 1, 1)?;
            Ok(())
        });
        assert_eq!(state.selection().head(), 5);
        assert_eq!(state.selection().anchor(), 5);
        state.change(|tr| {
            tr.insert_text_at("uv", 7, 7)?;
            Ok(())
        });
        assert_eq!(state.selection().head(), 5);
        assert_eq!(state.selection().anchor(), 5);
    }

    #[test]
    fn should_move_after_inserted_content() {
        let mut state = TestState::new(doc!(p!("hi")));
        state.text_sel(2, 3);
        state.change(|tr| {
            tr.insert_text("o")?;
            Ok(())
        });
        assert_eq!(state.selection().head(), 3);
        assert_eq!(state.selection().anchor(), 3);
    }

    #[test]
    fn moves_after_an_inserted_leaf_node() {
        let mut state = TestState::new(doc!(p!("foobar")));
        state.text_sel(4, 4);
        state.change(|tr| {
            tr.replace_selection_with(&leaf("horizontal_rule"), true)?;
            Ok(())
        });
        state.is(doc!(p!("foo"), hr!(), p!("bar")));
        assert_eq!(state.selection().head(), 7);
        state.text_sel(10, 10);
        state.change(|tr| {
            tr.replace_selection_with(&leaf("horizontal_rule"), true)?;
            Ok(())
        });
        state.is(doc!(p!("foo"), hr!(), p!("bar"), hr!()));
        assert_eq!(state.selection().from(), 11);
    }

    #[test]
    fn allows_typing_over_a_leaf_node() {
        let mut state = TestState::new(doc!(p!("a"), "<a>", hr!(), p!("b")));
        state.node_sel(3);
        state.change(|tr| {
            tr.replace_selection_with(&text("x"), true)?;
            Ok(())
        });
        state.is(doc!(p!("a"), p!("x"), p!("b")));
        assert_eq!(state.selection().head(), 5);
        assert_eq!(state.selection().anchor(), 5);
    }

    #[test]
    fn allows_deleting_a_selected_block() {
        let mut state =
            TestState::new(doc!(p!("foo"), ul!(li!(p!("bar")), li!(p!("baz")), li!(p!("quux")))));
        state.node_sel(0);
        state.delete_selection();
        state.is(doc!(ul!(li!(p!("bar")), li!(p!("baz")), li!(p!("quux")))));
        assert_eq!(state.selection().head(), 3);
        state.node_sel(2);
        state.delete_selection();
        state.is(doc!(ul!(li!(p!("baz")), li!(p!("quux")))));
        assert_eq!(state.selection().head(), 3);
        state.node_sel(9);
        state.delete_selection();
        state.is(doc!(ul!(li!(p!("baz")))));
        assert_eq!(state.selection().head(), 6);
        state.node_sel(0);
        state.delete_selection();
        state.is(doc!(p!()));
    }

    #[test]
    fn preserves_the_marks_of_a_deleted_selection() {
        let mut state = TestState::new(doc!(p!("foo", em!("<a>bar<b>"), "baz")));
        state.delete_selection();
        assert_eq!(state.stored_marks().unwrap().len(), 1);
    }

    #[test]
    fn doesnt_preserve_non_inclusive_marks_of_a_deleted_selection() {
        let mut state = TestState::new(doc!(p!("foo", a!(em!("<a>bar<b>")), "baz")));
        state.delete_selection();
        assert_eq!(state.stored_marks().unwrap().len(), 1);
    }

    #[test]
    fn doesnt_preserve_marks_when_deleting_a_selection_at_the_end_of_a_block() {
        let mut state = TestState::new(doc!(p!("foo", em!("bar<a>")), p!("b<b>az")));
        state.delete_selection();
        assert!(state.stored_marks().is_none());
    }

    #[test]
    fn drops_non_inclusive_marks_at_the_end_of_a_deleted_span_when_appropriate() {
        let mut state = TestState::new(doc!(p!("foo", a!("ba", em!("<a>r<b>")), "baz")));
        state.delete_selection();
        let names: Vec<&str> =
            state.stored_marks().unwrap().iter().map(|mark| mark.mark_type().name_str()).collect();
        assert_eq!(names, ["em"]);
    }

    #[test]
    fn keeps_non_inclusive_marks_when_still_inside_them() {
        let mut state = TestState::new(doc!(p!("foo", a!("b", em!("<a>a<b>"), "r"), "baz")));
        state.delete_selection();
        assert_eq!(state.stored_marks().unwrap().len(), 2);
    }

    #[test]
    fn preserves_marks_when_typing_over_marked_text() {
        let mut state = TestState::new(doc!(p!("foo ", em!("<a>bar<b>"), " baz")));
        state.change(|tr| {
            tr.insert_text("quux")?;
            Ok(())
        });
        state.is(doc!(p!("foo ", em!("quux"), " baz")));
        state.change(|tr| {
            tr.insert_text_at("bar", 5, 9)?;
            Ok(())
        });
        state.is(doc!(p!("foo ", em!("bar"), " baz")));
    }

    #[test]
    fn allows_deleting_a_leaf() {
        let mut state = TestState::new(doc!(p!("a"), hr!(), hr!(), p!("b")));
        state.node_sel(3);
        state.delete_selection();
        state.is(doc!(p!("a"), hr!(), p!("b")));
        assert_eq!(state.selection().from(), 3);
        state.delete_selection();
        state.is(doc!(p!("a"), p!("b")));
        assert_eq!(state.selection().head(), 4);
    }

    #[test]
    fn properly_handles_deleting_the_selection() {
        let mut state =
            TestState::new(doc!(p!("foo", img!(), "bar"), blockquote!(p!("hi")), p!("ay")));
        state.node_sel(4);
        state.change(|tr| {
            tr.delete_selection()?;
            Ok(())
        });
        state.is(doc!(p!("foobar"), blockquote!(p!("hi")), p!("ay")));
        assert_eq!(state.selection().head(), 4);
        state.node_sel(9);
        state.change(|tr| {
            tr.delete_selection()?;
            Ok(())
        });
        state.is(doc!(p!("foobar"), p!("ay")));
        assert_eq!(state.selection().from(), 9);
        state.node_sel(8);
        state.change(|tr| {
            tr.delete_selection()?;
            Ok(())
        });
        state.is(doc!(p!("foobar")));
        assert_eq!(state.selection().from(), 7);
    }

    #[test]
    fn can_replace_inline_selections() {
        let mut state = TestState::new(doc!(p!("foo", img!(), "bar", img!(), "baz")));
        state.node_sel(4);
        state.change(|tr| {
            tr.replace_selection_with(&leaf("hard_break"), true)?;
            Ok(())
        });
        state.is(doc!(p!("foo", br!(), "bar", img!(), "baz")));
        assert_eq!(state.selection().head(), 5);
        assert!(state.selection().is_empty());
        state.node_sel(8);
        state.change(|tr| {
            tr.insert_text("abc")?;
            Ok(())
        });
        state.is(doc!(p!("foo", br!(), "barabcbaz")));
        assert_eq!(state.selection().head(), 11);
        assert!(state.selection().is_empty());
        state.node_sel(0);
        state.change(|tr| {
            tr.insert_text("xyz")?;
            Ok(())
        });
        state.is(doc!(p!("xyz")));
    }

    #[test]
    fn can_replace_a_block_selection() {
        let mut state = TestState::new(doc!(p!("abc"), hr!(), hr!(), blockquote!(p!("ow"))));
        state.node_sel(5);
        state.change(|tr| {
            tr.replace_selection_with(&leaf("code_block"), true)?;
            Ok(())
        });
        state.is(doc!(p!("abc"), pre!(), hr!(), blockquote!(p!("ow"))));
        assert_eq!(state.selection().from(), 7);
        state.node_sel(8);
        state.change(|tr| {
            tr.replace_selection_with(&leaf("paragraph"), true)?;
            Ok(())
        });
        state.is(doc!(p!("abc"), pre!(), hr!(), p!()));
        assert_eq!(state.selection().from(), 9);
    }

    #[test]
    fn puts_the_cursor_after_the_inserted_text_when_inserting_a_list_item() {
        let mut state = TestState::new(doc!(p!("<a>abc")));
        let source = doc!(ul!(li!(p!("<a>def<b>"))));
        let slice = source.slice_with(source.tag("a"), source.tag("b"), true).unwrap();
        state.change(|tr| {
            tr.replace_selection(&slice)?;
            Ok(())
        });
        assert_eq!(state.selection().from(), 6);
    }
}

mod textselection_between {
    use super::*;

    fn between(doc: &Built, anchor: &str, head: &str, bias: i64) -> Selection {
        let [anchor, head] = [anchor, head].map(|name| doc.resolve(doc.tag(name)).unwrap());
        Selection::between(&anchor, &head, bias).unwrap()
    }

    #[test]
    fn uses_arguments_when_possible() {
        let d = doc!(p!("f<a>o<b>o"));
        let s = between(&d, "b", "a", 0);
        assert_eq!((s.anchor(), s.head()), (d.tag("b"), d.tag("a")));
    }

    #[test]
    fn will_adjust_when_necessary() {
        assert_eq!(between(&doc!("<a>", p!("foo")), "a", "a", 0).anchor(), 1);
    }

    #[test]
    fn uses_bias_when_adjusting() {
        let d = doc!(p!("foo"), "<a>", p!("bar"));
        assert_eq!(between(&d, "a", "a", -1).anchor(), 4);
        assert_eq!(between(&d, "a", "a", 1).anchor(), 6);
    }

    #[test]
    fn will_fall_back_to_a_node_selection() {
        let d = doc!(hr!(), "<a>");
        assert_eq!(between(&d, "a", "a", 0).selected_node(), d.first_child());
    }

    #[test]
    fn will_collapse_towards_the_other_argument() {
        let d = doc!("<a>", p!("foo"), "<b>");
        let s = between(&d, "a", "b", 0);
        assert_eq!((s.anchor(), s.head()), (1, 4));
        let s = between(&d, "b", "a", 0);
        assert_eq!((s.anchor(), s.head()), (4, 1));
    }
}
