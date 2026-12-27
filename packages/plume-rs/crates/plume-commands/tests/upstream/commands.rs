use std::sync::LazyLock;

use plume_commands::*;
use plume_model::testing::*;
use plume_model::{
    Result, Schema, Value, attrs, blockquote, build, doc, em, h1, hr, img, li, ol, p, pre, strong,
    ul,
};
use plume_state::Selection;
use plume_transform::Wrapper;

use crate::common::*;

fn wrap_in_type(name: &str) -> impl Fn(&EditorState, bool) -> Result<Outcome> {
    let node_type = node_type(name);
    move |state, run| wrap_in(state, run, node_type, &Value::Null)
}

fn toggle(name: &str) -> impl Fn(&EditorState, bool) -> Result<Outcome> {
    let mark_type = schema().mark_type(name).unwrap();
    move |state, run| toggle_mark(state, run, mark_type, &Value::Null, ToggleMarkOptions::default())
}

fn join_lists(command: &Command) -> impl Fn(&EditorState, bool) -> Result<Outcome> {
    move |state, run| {
        auto_join(state, run, command, &|node, _| node.node_type().name_str() == "bullet_list")
    }
}

mod joinbackward {
    use super::*;
    #[test]
    fn can_join_paragraphs() {
        apply(doc!(p!("hi"), p!("<a>there")), &join_backward, Some(doc!(p!("hithere"))));
    }

    #[test]
    fn can_join_out_of_a_nested_node() {
        apply(
            doc!(p!("hi"), blockquote!(p!("<a>there"))),
            &join_backward,
            Some(doc!(p!("hi"), p!("there"))),
        );
    }

    #[test]
    fn moves_a_block_into_an_adjacent_wrapper() {
        apply(
            doc!(blockquote!(p!("hi")), p!("<a>there")),
            &join_backward,
            Some(doc!(blockquote!(p!("hi"), p!("there")))),
        );
    }

    #[test]
    fn moves_a_block_into_an_adjacent_wrapper_from_another_wrapper() {
        apply(
            doc!(blockquote!(p!("hi")), blockquote!(p!("<a>there"))),
            &join_backward,
            Some(doc!(blockquote!(p!("hi"), p!("there")))),
        );
    }

    #[test]
    fn joins_the_wrapper_to_a_subsequent_one_if_applicable() {
        apply(
            doc!(blockquote!(p!("hi")), p!("<a>there"), blockquote!(p!("x"))),
            &join_backward,
            Some(doc!(blockquote!(p!("hi"), p!("there"), p!("x")))),
        );
    }

    #[test]
    fn moves_a_block_into_a_list_item() {
        apply(
            doc!(ul!(li!(p!("hi"))), p!("<a>there")),
            &join_backward,
            Some(doc!(ul!(li!(p!("hi")), li!(p!("there"))))),
        );
    }

    #[test]
    fn joins_lists() {
        apply(
            doc!(ul!(li!(p!("hi"))), ul!(li!(p!("<a>there")))),
            &join_backward,
            Some(doc!(ul!(li!(p!("hi")), li!(p!("there"))))),
        );
    }

    #[test]
    fn joins_list_items() {
        apply(
            doc!(ul!(li!(p!("hi")), li!(p!("<a>there")))),
            &join_backward,
            Some(doc!(ul!(li!(p!("hi"), p!("there"))))),
        );
    }

    #[test]
    fn lifts_out_of_a_list_at_the_start() {
        apply(doc!(ul!(li!(p!("<a>there")))), &join_backward, Some(doc!(p!("<a>there"))));
    }

    #[test]
    fn joins_lists_before_and_after() {
        apply(
            doc!(ul!(li!(p!("hi"))), p!("<a>there"), ul!(li!(p!("x")))),
            &join_backward,
            Some(doc!(ul!(li!(p!("hi")), li!(p!("there")), li!(p!("x"))))),
        );
    }

    #[test]
    fn deletes_leaf_nodes_before() {
        apply(doc!(hr!(), p!("<a>there")), &join_backward, Some(doc!(p!("there"))));
    }

    #[test]
    fn lifts_before_it_deletes() {
        apply(
            doc!(hr!(), blockquote!(p!("<a>there"))),
            &join_backward,
            Some(doc!(hr!(), p!("there"))),
        );
    }

    #[test]
    fn does_nothing_at_start_of_doc() {
        apply(doc!(p!("<a>foo")), &join_backward, None);
    }

    #[test]
    fn can_join_single_textblock_child_nodes() {
        let s = Schema::new(&json(
            r#"{ "nodes": {
          "text": { "inline": true },
          "doc": { "content": "block+" },
          "block": { "content": "para" },
          "para": { "content": "text*" }
        } }"#,
        ))
        .unwrap();
        let b = Builders::new(s, &[]);
        let d = build!(
            b,
            doc,
            build!(b, block, build!(b, para, "a")),
            build!(b, block, build!(b, para, "b"))
        );
        let selection = Selection::near(&d.resolve(7).unwrap(), 1).unwrap();
        let state = state_with(&d, selection);
        let state = run(state, &join_backward);
        assert_eq!(format!("{:?}", state.doc()), "doc(block(para(\"ab\")))");
    }

    #[test]
    fn doesnt_return_true_on_empty_blocks_that_cant_be_deleted() {
        apply(doc!(p!("a"), ul!(li!(p!("<a>"), ul!(li!("b"))))), &join_backward, None);
    }

    #[test]
    fn doesnt_join_surrounding_nodes_of_different_types() {
        apply(
            doc!(ul!(li!(p!("a"))), p!("<a>"), ol!(li!(p!("b")))),
            &join_backward,
            Some(doc!(ul!(li!(p!("a")), li!(p!("<a>"))), ol!(li!(p!("b"))))),
        );
    }
}

mod jointextblockbackward {
    use super::*;
    #[test]
    fn can_join_paragraphs() {
        apply(
            doc!(p!("hi"), p!("<a>there")),
            &join_textblock_backward,
            Some(doc!(p!("hi<a>there"))),
        );
    }

    #[test]
    fn can_join_if_second_block_is_wrapped() {
        apply(
            doc!(p!("hi"), ul!(li!(p!("<a>there")))),
            &join_textblock_backward,
            Some(doc!(p!("hi<a>there"))),
        );
    }

    #[test]
    fn can_join_if_first_block_is_wrapped() {
        apply(
            doc!(blockquote!(p!("hi")), p!("<a>there")),
            &join_textblock_backward,
            Some(doc!(blockquote!(p!("hi<a>there")))),
        );
    }

    #[test]
    fn does_nothing_at_start_of_doc() {
        apply(doc!(p!("<a>foo")), &join_textblock_backward, None);
    }

    #[test]
    fn can_join_if_inside_a_nested_block() {
        apply(
            doc!(blockquote!(blockquote!(p!("hi")), p!("<a>there"))),
            &join_textblock_backward,
            Some(doc!(blockquote!(blockquote!(p!("hi<a>there"))))),
        );
    }
}

mod selectnodebackward {
    use super::*;
    #[test]
    fn selects_the_node_before_the_cut() {
        apply(
            doc!(blockquote!(p!("a")), blockquote!(p!("<a>b"))),
            &select_node_backward,
            Some(doc!("<a>", blockquote!(p!("a")), blockquote!(p!("b")))),
        );
    }

    #[test]
    fn does_nothing_when_not_at_the_start_of_the_textblock() {
        apply(doc!(p!("a<a>b")), &select_node_backward, None);
    }
}

mod deleteselection {
    use super::*;
    #[test]
    fn deletes_part_of_a_text_node() {
        apply(doc!(p!("f<a>o<b>o")), &delete_selection, Some(doc!(p!("fo"))));
    }

    #[test]
    fn can_delete_across_blocks() {
        apply(doc!(p!("f<a>oo"), p!("ba<b>r")), &delete_selection, Some(doc!(p!("fr"))));
    }

    #[test]
    fn deletes_node_selections() {
        apply(doc!(p!("foo"), "<a>", hr!()), &delete_selection, Some(doc!(p!("foo"))));
    }

    #[test]
    fn moves_selection_after_deleted_node() {
        apply(
            doc!(p!("a"), "<a>", p!("b"), blockquote!(p!("c"))),
            &delete_selection,
            Some(doc!(p!("a"), blockquote!(p!("<a>c")))),
        );
    }

    #[test]
    fn moves_selection_before_deleted_node_at_end() {
        apply(doc!(p!("a"), "<a>", p!("b")), &delete_selection, Some(doc!(p!("a<a>"))));
    }
}

mod joinforward {
    use super::*;
    #[test]
    fn joins_two_textblocks() {
        apply(doc!(p!("foo<a>"), p!("bar")), &join_forward, Some(doc!(p!("foobar"))));
    }

    #[test]
    fn keeps_type_of_second_node_when_first_is_empty() {
        apply(
            doc!(p!("x"), p!("<a>"), h1!("hi")),
            &join_forward,
            Some(doc!(p!("x"), h1!("<a>hi"))),
        );
    }

    #[test]
    fn clears_nodes_from_joined_node_that_wouldnt_be_allowed_in_target_node() {
        apply(
            doc!(pre!("foo<a>"), p!("bar", img!())),
            &join_forward,
            Some(doc!(pre!("foo<a>bar"))),
        );
    }

    #[test]
    fn does_nothing_at_the_end_of_the_document() {
        apply(doc!(p!("foo<a>")), &join_forward, None);
    }

    #[test]
    fn deletes_a_leaf_node_after_the_current_block() {
        apply(
            doc!(p!("foo<a>"), hr!(), p!("bar")),
            &join_forward,
            Some(doc!(p!("foo"), p!("bar"))),
        );
    }

    #[test]
    fn pulls_the_next_block_into_the_current_list_item() {
        apply(
            doc!(ul!(li!(p!("a<a>")), li!(p!("b")))),
            &join_forward,
            Some(doc!(ul!(li!(p!("a"), p!("b"))))),
        );
    }

    #[test]
    fn joins_two_blocks_inside_of_a_list_item() {
        apply(doc!(ul!(li!(p!("a<a>"), p!("b")))), &join_forward, Some(doc!(ul!(li!(p!("ab"))))));
    }

    #[test]
    fn pulls_the_next_block_into_a_blockquote() {
        apply(
            doc!(blockquote!(p!("foo<a>")), p!("bar")),
            &join_forward,
            Some(doc!(blockquote!(p!("foo<a>"), p!("bar")))),
        );
    }

    #[test]
    fn joins_two_blockquotes() {
        apply(
            doc!(blockquote!(p!("hi<a>")), blockquote!(p!("there"))),
            &join_forward,
            Some(doc!(blockquote!(p!("hi"), p!("there")))),
        );
    }

    #[test]
    fn pulls_the_next_block_outside_of_a_wrapping_blockquote() {
        apply(
            doc!(p!("foo<a>"), blockquote!(p!("bar"))),
            &join_forward,
            Some(doc!(p!("foo"), p!("bar"))),
        );
    }

    #[test]
    fn joins_two_lists() {
        apply(
            doc!(ul!(li!(p!("hi<a>"))), ul!(li!(p!("there")))),
            &join_forward,
            Some(doc!(ul!(li!(p!("hi")), li!(p!("there"))))),
        );
    }

    #[test]
    fn does_nothing_in_a_nested_node_at_the_end_of_the_document() {
        apply(doc!(ul!(li!(p!("there<a>")))), &join_forward, None);
    }

    #[test]
    fn deletes_a_leaf_node_at_the_end_of_the_document() {
        apply(doc!(p!("there<a>"), hr!()), &join_forward, Some(doc!(p!("there"))));
    }

    #[test]
    fn moves_before_it_deletes_a_leaf_node() {
        apply(
            doc!(blockquote!(p!("there<a>")), hr!()),
            &join_forward,
            Some(doc!(blockquote!(p!("there"), hr!()))),
        );
    }

    #[test]
    fn does_nothing_when_it_cant_join() {
        apply(doc!(p!("foo<a>"), ul!(li!(p!("bar"), ul!(li!(p!("baz")))))), &join_forward, None);
    }
}

mod jointextblockforward {
    use super::*;
    #[test]
    fn can_join_paragraphs() {
        apply(
            doc!(p!("hi<a>"), p!("there")),
            &join_textblock_forward,
            Some(doc!(p!("hi<a>there"))),
        );
    }

    #[test]
    fn can_join_if_second_block_is_wrapped() {
        apply(
            doc!(p!("hi<a>"), ul!(li!(p!("there")))),
            &join_textblock_forward,
            Some(doc!(p!("hi<a>there"))),
        );
    }

    #[test]
    fn can_join_if_first_block_is_wrapped() {
        apply(
            doc!(blockquote!(p!("hi<a>")), p!("there")),
            &join_textblock_forward,
            Some(doc!(blockquote!(p!("hi<a>there")))),
        );
    }

    #[test]
    fn does_nothing_at_end_of_doc() {
        apply(doc!(p!("foo<a>")), &join_textblock_forward, None);
    }
}

mod selectnodeforward {
    use super::*;
    #[test]
    fn selects_the_next_node() {
        apply(
            doc!(p!("foo<a>"), ul!(li!(p!("bar"), ul!(li!(p!("baz")))))),
            &select_node_forward,
            Some(doc!(p!("foo<a>"), "<a>", ul!(li!(p!("bar"), ul!(li!(p!("baz"))))))),
        );
    }

    #[test]
    fn does_nothing_at_end_of_document() {
        apply(doc!(p!("foo<a>")), &select_node_forward, None);
    }
}

mod joinup {
    use super::*;
    #[test]
    fn joins_identical_parent_blocks() {
        apply(
            doc!(blockquote!(p!("foo")), blockquote!(p!("<a>bar"))),
            &join_up,
            Some(doc!(blockquote!(p!("foo"), p!("<a>bar")))),
        );
    }

    #[test]
    fn does_nothing_in_the_first_block() {
        apply(doc!(blockquote!(p!("<a>foo")), blockquote!(p!("bar"))), &join_up, None);
    }

    #[test]
    fn joins_lists() {
        apply(
            doc!(ul!(li!(p!("foo"))), ul!(li!(p!("<a>bar")))),
            &join_up,
            Some(doc!(ul!(li!(p!("foo")), li!(p!("bar"))))),
        );
    }

    #[test]
    fn joins_list_items() {
        apply(
            doc!(ul!(li!(p!("foo")), li!(p!("<a>bar")))),
            &join_up,
            Some(doc!(ul!(li!(p!("foo"), p!("bar"))))),
        );
    }

    #[test]
    fn doesnt_look_at_ancestors_when_a_block_is_selected() {
        apply(doc!(ul!(li!(p!("foo")), li!("<a>", p!("bar")))), &join_up, None);
    }

    #[test]
    fn can_join_selected_block_nodes() {
        apply(
            doc!(ul!(li!(p!("foo")), "<a>", li!(p!("bar")))),
            &join_up,
            Some(doc!(ul!("<a>", li!(p!("foo"), p!("bar"))))),
        );
    }
}

mod joindown {
    use super::*;
    #[test]
    fn joins_parent_blocks() {
        apply(
            doc!(blockquote!(p!("foo<a>")), blockquote!(p!("bar"))),
            &join_down,
            Some(doc!(blockquote!(p!("foo<a>"), p!("bar")))),
        );
    }

    #[test]
    fn doesnt_join_with_the_block_before() {
        apply(doc!(blockquote!(p!("foo")), blockquote!(p!("<a>bar"))), &join_down, None);
    }

    #[test]
    fn joins_lists() {
        apply(
            doc!(ul!(li!(p!("foo<a>"))), ul!(li!(p!("bar")))),
            &join_down,
            Some(doc!(ul!(li!(p!("foo")), li!(p!("bar"))))),
        );
    }

    #[test]
    fn joins_list_items() {
        apply(
            doc!(ul!(li!(p!("<a>foo")), li!(p!("bar")))),
            &join_down,
            Some(doc!(ul!(li!(p!("foo"), p!("bar"))))),
        );
    }

    #[test]
    fn doesnt_look_at_parent_nodes_of_a_selected_node() {
        apply(doc!(ul!(li!("<a>", p!("foo")), li!(p!("bar")))), &join_down, None);
    }

    #[test]
    fn can_join_selected_nodes() {
        apply(
            doc!(ul!("<a>", li!(p!("foo")), li!(p!("bar")))),
            &join_down,
            Some(doc!(ul!("<a>", li!(p!("foo"), p!("bar"))))),
        );
    }
}

mod lift {
    use super::*;
    #[test]
    fn lifts_out_of_a_parent_block() {
        apply(doc!(blockquote!(p!("<a>foo"))), &lift, Some(doc!(p!("<a>foo"))));
    }

    #[test]
    fn splits_the_parent_block_when_necessary() {
        apply(
            doc!(blockquote!(p!("foo"), p!("<a>bar"), p!("baz"))),
            &lift,
            Some(doc!(blockquote!(p!("foo")), p!("bar"), blockquote!(p!("baz")))),
        );
    }

    #[test]
    fn can_lift_out_of_a_list() {
        apply(doc!(ul!(li!(p!("<a>foo")))), &lift, Some(doc!(p!("foo"))));
    }

    #[test]
    fn does_nothing_for_a_top_level_block() {
        apply(doc!(p!("<a>foo")), &lift, None);
    }

    #[test]
    fn lifts_out_of_the_innermost_parent() {
        apply(
            doc!(blockquote!(ul!(li!(p!("foo<a>"))))),
            &lift,
            Some(doc!(blockquote!(p!("foo<a>")))),
        );
    }

    #[test]
    fn can_lift_a_node_selection() {
        apply(
            doc!(blockquote!("<a>", ul!(li!(p!("foo"))))),
            &lift,
            Some(doc!("<a>", ul!(li!(p!("foo"))))),
        );
    }

    #[test]
    fn lifts_out_of_a_nested_list() {
        apply(
            doc!(ul!(li!(p!("one"), ul!(li!(p!("<a>sub1")), li!(p!("sub2")))), li!(p!("two")))),
            &lift,
            Some(doc!(ul!(li!(p!("one"), p!("<a>sub1"), ul!(li!(p!("sub2")))), li!(p!("two"))))),
        );
    }
}

mod wrapin {
    use super::*;

    fn wrap() -> impl Fn(&EditorState, bool) -> Result<Outcome> {
        wrap_in_type("blockquote")
    }

    #[test]
    fn can_wrap_a_paragraph() {
        apply(doc!(p!("fo<a>o")), &wrap(), Some(doc!(blockquote!(p!("foo")))));
    }

    #[test]
    fn wraps_multiple_pragraphs() {
        apply(
            doc!(p!("fo<a>o"), p!("bar"), p!("ba<b>z"), p!("quux")),
            &wrap(),
            Some(doc!(blockquote!(p!("foo"), p!("bar"), p!("baz")), p!("quux"))),
        );
    }

    #[test]
    fn wraps_an_already_wrapped_node() {
        apply(
            doc!(blockquote!(p!("fo<a>o"))),
            &wrap(),
            Some(doc!(blockquote!(blockquote!(p!("foo"))))),
        );
    }

    #[test]
    fn can_wrap_a_node_selection() {
        apply(
            doc!("<a>", ul!(li!(p!("foo")))),
            &wrap(),
            Some(doc!(blockquote!(ul!(li!(p!("foo")))))),
        );
    }
}

mod splitblock {
    use super::*;
    #[test]
    fn splits_a_paragraph_at_the_end() {
        apply(doc!(p!("foo<a>")), &split_block, Some(doc!(p!("foo"), p!())));
    }

    #[test]
    fn split_a_pragraph_in_the_middle() {
        apply(doc!(p!("foo<a>bar")), &split_block, Some(doc!(p!("foo"), p!("bar"))));
    }

    #[test]
    fn splits_a_paragraph_from_a_heading() {
        apply(doc!(h1!("foo<a>")), &split_block, Some(doc!(h1!("foo"), p!())));
    }

    #[test]
    fn splits_a_heading_in_two_when_in_the_middle() {
        apply(doc!(h1!("foo<a>bar")), &split_block, Some(doc!(h1!("foo"), h1!("bar"))));
    }

    #[test]
    fn deletes_selected_content() {
        apply(doc!(p!("fo<a>ob<b>ar")), &split_block, Some(doc!(p!("fo"), p!("ar"))));
    }

    #[test]
    fn splits_a_parent_block_when_a_node_is_selected() {
        apply(
            doc!(ol!(li!(p!("a")), "<a>", li!(p!("b")), li!(p!("c")))),
            &split_block,
            Some(doc!(ol!(li!(p!("a"))), ol!(li!(p!("b")), li!(p!("c"))))),
        );
    }

    #[test]
    fn doesnt_split_the_parent_block_when_at_the_start() {
        apply(doc!(ol!("<a>", li!(p!("a")), li!(p!("b")), li!(p!("c")))), &split_block, None);
    }

    #[test]
    fn splits_off_a_normal_paragraph_when_splitting_at_the_start_of_a_textblock() {
        apply(doc!(h1!("<a>foo")), &split_block, Some(doc!(p!(), h1!("foo"))));
    }

    static HEADED: LazyLock<Builders> = LazyLock::new(|| {
        let nodes = r#"{ "nodes": {
      "doc": { "content": "heading block*" },
      "paragraph": { "content": "inline*", "group": "block" },
      "heading": { "content": "inline*" },
      "text": { "group": "inline" },
      "span": { "inline": true, "group": "inline", "content": "inline*" }
    } }"#;
        let none = || Value::object([]);
        Builders::new(
            Schema::new(&json(nodes)).unwrap(),
            &[("h1", "heading", none()), ("p", "paragraph", none())],
        )
    });

    macro_rules! h {
    ($($part:tt)*) => { build!(HEADED, $($part)*) };
}

    #[test]
    fn splits_a_paragraph_from_a_heading_when_a_double_heading_isnt_allowed() {
        apply(
            h!(doc, h!(h1, "foo<a>bar")),
            &split_block,
            Some(h!(doc, h!(h1, "foo"), h!(p, "bar"))),
        );
    }

    #[test]
    fn wont_try_to_reset_the_type_of_an_empty_leftover_when_the_schema_forbids_it() {
        apply(h!(doc, h!(h1, "<a>foobar")), &split_block, Some(h!(doc, h!(h1), h!(p, "foobar"))));
    }

    #[test]
    fn can_split_an_inline_node() {
        apply(
            h!(doc, h!(h1, h!(span, "ab<a>cd"))),
            &split_block,
            Some(h!(doc, h!(h1, h!(span, "ab")), h!(p, h!(span, "cd")))),
        );
    }

    #[test]
    fn prefers_textblocks() {
        let s = Schema::new(&json(
            r#"{ "nodes": {
          "text": {},
          "para": { "content": "text*" },
          "section": { "content": "para+" },
          "doc": { "content": "para* section*" }
        } }"#,
        ))
        .unwrap();
        let b = Builders::new(s, &[]);
        apply(
            build!(b, doc, build!(b, para, "he<a>llo")),
            &split_block,
            Some(build!(b, doc, build!(b, para, "he"), build!(b, para, "llo"))),
        );
    }

    #[test]
    fn can_handle_selection_deletion_dropping_wrapper_nodes() {
        apply(
            doc!(ul!(li!(p!(), pre!("<a>0")), li!(p!("<b>")))),
            &split_block,
            Some(doc!(ul!(li!(p!()), li!(p!(), p!())))),
        );
    }
}

mod splitblockas {
    use super::*;

    fn split_as(state: &EditorState, run: bool) -> Result<Outcome> {
        let heading = Wrapper { node_type: node_type("heading"), attrs: attrs! { level: 1 } };
        split_block_as(state, run, Some(&|_, _, _| Some(heading.clone())))
    }

    fn split_at_end(state: &EditorState, run: bool) -> Result<Outcome> {
        let code = Wrapper::new(node_type("code_block"));
        split_block_as(state, run, Some(&|_, at_end, _| at_end.then(|| code.clone())))
    }

    #[test]
    fn splits_to_the_appropriate_type() {
        apply(doc!(p!("on<a>e")), &split_as, Some(doc!(p!("on"), h1!("<a>e"))));
    }

    #[test]
    fn passes_an_end_of_block_flag() {
        apply(doc!(p!("one<a>")), &split_at_end, Some(doc!(p!("one"), pre!("<a>"))));
    }
}

mod splitblockkeepmarks {
    use super::*;
    #[test]
    fn keeps_marks_when_used_after_marked_text() {
        let state = mk_state(&doc!(p!(strong!("foo<a>"), "bar")));
        let state = run(state, &split_block_keep_marks);
        assert_eq!(state.stored_marks().unwrap().len(), 1);
    }

    #[test]
    fn preserves_the_stored_marks() {
        let state = mk_state(&doc!(p!(em!("foo<a>"))));
        let state = run(state, &toggle("strong"));
        let state = run(state, &split_block_keep_marks);
        assert_eq!(state.stored_marks().unwrap().len(), 2);
    }
}

mod liftemptyblock {
    use super::*;
    #[test]
    fn splits_the_parent_block_when_there_are_sibling_before() {
        apply(
            doc!(blockquote!(p!("foo"), p!("<a>"), p!("bar"))),
            &lift_empty_block,
            Some(doc!(blockquote!(p!("foo")), blockquote!(p!(), p!("bar")))),
        );
    }

    #[test]
    fn lifts_the_last_child_out_of_its_parent() {
        apply(
            doc!(blockquote!(p!("foo"), p!("<a>"))),
            &lift_empty_block,
            Some(doc!(blockquote!(p!("foo")), p!())),
        );
    }

    #[test]
    fn lifts_an_only_child() {
        apply(
            doc!(blockquote!(p!("foo")), blockquote!(p!("<a>"))),
            &lift_empty_block,
            Some(doc!(blockquote!(p!("foo")), p!("<a>"))),
        );
    }

    #[test]
    fn does_not_violate_schema_constraints() {
        apply(doc!(ul!(li!(p!("<a>foo"), blockquote!(p!("bar"))))), &lift_empty_block, None);
    }

    #[test]
    fn lifts_out_of_a_list() {
        apply(
            doc!(ul!(li!(p!("hi")), li!(p!("<a>")))),
            &lift_empty_block,
            Some(doc!(ul!(li!(p!("hi"))), p!())),
        );
    }
}

mod createparagraphnear {
    use super::*;
    #[test]
    fn creates_a_paragraph_before_a_selected_node_at_the_start_of_the_doc() {
        apply(doc!("<a>", hr!(), hr!()), &create_paragraph_near, Some(doc!(p!(), hr!(), hr!())));
    }

    #[test]
    fn creates_a_paragraph_after_a_lone_selected_node() {
        apply(doc!("<a>", hr!()), &create_paragraph_near, Some(doc!(hr!(), p!())));
    }

    #[test]
    fn creates_a_paragraph_after_selected_nodes_not_at_the_start_of_the_doc() {
        apply(doc!(p!(), "<a>", hr!()), &create_paragraph_near, Some(doc!(p!(), hr!(), p!())));
    }
}

mod setblocktype {
    use super::*;

    fn set(name: &str, attrs: Value) -> impl Fn(&EditorState, bool) -> Result<Outcome> {
        let node_type = node_type(name);
        move |state, run| set_block_type(state, run, node_type, &attrs)
    }

    fn heading() -> impl Fn(&EditorState, bool) -> Result<Outcome> {
        set("heading", attrs! { level: 1 })
    }

    fn para() -> impl Fn(&EditorState, bool) -> Result<Outcome> {
        set("paragraph", Value::Null)
    }

    fn code_block() -> impl Fn(&EditorState, bool) -> Result<Outcome> {
        set("code_block", Value::Null)
    }

    #[test]
    fn can_change_the_type_of_a_paragraph() {
        apply(doc!(p!("fo<a>o")), &heading(), Some(doc!(h1!("foo"))));
    }

    #[test]
    fn can_change_the_type_of_a_code_block() {
        apply(doc!(pre!("fo<a>o")), &heading(), Some(doc!(h1!("foo"))));
    }

    #[test]
    fn can_make_a_heading_into_a_paragraph() {
        apply(doc!(h1!("fo<a>o")), &para(), Some(doc!(p!("foo"))));
    }

    #[test]
    fn preserves_marks() {
        apply(doc!(h1!("fo<a>o", em!("bar"))), &para(), Some(doc!(p!("foo", em!("bar")))));
    }

    #[test]
    fn acts_on_node_selections() {
        apply(doc!("<a>", h1!("foo")), &para(), Some(doc!(p!("foo"))));
    }

    #[test]
    fn can_make_a_block_a_code_block() {
        apply(doc!(h1!("fo<a>o")), &code_block(), Some(doc!(pre!("foo"))));
    }

    #[test]
    fn clears_marks_when_necessary() {
        apply(doc!(p!("fo<a>o", em!("bar"))), &code_block(), Some(doc!(pre!("foobar"))));
    }

    #[test]
    fn acts_on_multiple_blocks_when_possible() {
        apply(
            doc!(p!("a<a>bc"), p!("def"), ul!(li!(p!("ghi"), p!("jk<b>l")))),
            &code_block(),
            Some(doc!(pre!("a<a>bc"), pre!("def"), ul!(li!(p!("ghi"), pre!("jk<b>l"))))),
        );
    }

    #[test]
    fn returns_false_when_all_textblocks_in_the_selection_are_already_this_type() {
        apply(doc!(pre!("a<a>bc"), pre!("de<b>f")), &code_block(), None);
    }

    #[test]
    fn returns_false_when_the_selected_blocks_cant_be_changed() {
        apply(doc!(ul!(p!("a<a>b<b>c"), p!("def"))), &code_block(), None);
    }
}

mod selectparentnode {
    use super::*;
    #[test]
    fn selects_the_whole_textblock() {
        apply(
            doc!(ul!(li!(p!("foo"), p!("b<a>ar")), li!(p!("baz")))),
            &select_parent_node,
            Some(doc!(ul!(li!(p!("foo"), "<a>", p!("bar")), li!(p!("baz"))))),
        );
    }

    #[test]
    fn goes_one_level_up_when_on_a_block() {
        apply(
            doc!(ul!(li!(p!("foo"), "<a>", p!("bar")), li!(p!("baz")))),
            &select_parent_node,
            Some(doc!(ul!("<a>", li!(p!("foo"), p!("bar")), li!(p!("baz"))))),
        );
    }

    #[test]
    fn goes_further_up() {
        apply(
            doc!(ul!("<a>", li!(p!("foo"), p!("bar")), li!(p!("baz")))),
            &select_parent_node,
            Some(doc!("<a>", ul!(li!(p!("foo"), p!("bar")), li!(p!("baz"))))),
        );
    }

    #[test]
    fn stops_at_the_top_level() {
        apply(
            doc!("<a>", ul!(li!(p!("foo"), p!("bar")), li!(p!("baz")))),
            &select_parent_node,
            Some(doc!("<a>", ul!(li!(p!("foo"), p!("bar")), li!(p!("baz"))))),
        );
    }
}

mod autojoin {
    use super::*;
    #[test]
    fn joins_lists_when_deleting_a_paragraph_between_them() {
        apply(
            doc!(ul!(li!(p!("a"))), "<a>", p!("b"), ul!(li!(p!("c")))),
            &join_lists(&delete_selection),
            Some(doc!(ul!(li!(p!("a")), li!(p!("c"))))),
        );
    }

    #[test]
    fn doesnt_join_lists_when_deleting_an_item_inside_of_them() {
        apply(
            doc!(ul!(li!(p!("a")), "<a>", li!(p!("b"))), ul!(li!(p!("c")))),
            &join_lists(&delete_selection),
            Some(doc!(ul!(li!(p!("a"))), ul!(li!(p!("c"))))),
        );
    }

    #[test]
    fn joins_lists_when_wrapping_a_paragraph_after_them_in_a_list() {
        apply(
            doc!(ul!(li!(p!("a"))), p!("b<a>")),
            &join_lists(&wrap_in_type("bullet_list")),
            Some(doc!(ul!(li!(p!("a")), li!(p!("b"))))),
        );
    }

    #[test]
    fn joins_lists_when_wrapping_a_paragraph_between_them_in_a_list() {
        apply(
            doc!(ul!(li!(p!("a"))), p!("b<a>"), ul!(li!(p!("c")))),
            &join_lists(&wrap_in_type("bullet_list")),
            Some(doc!(ul!(li!(p!("a")), li!(p!("b")), li!(p!("c"))))),
        );
    }

    #[test]
    fn joins_lists_when_lifting_a_list_between_them() {
        apply(
            doc!(ul!(li!(p!("a"))), blockquote!("<a>", ul!(li!(p!("b")))), ul!(li!(p!("c")))),
            &join_lists(&lift),
            Some(doc!(ul!(li!(p!("a")), li!(p!("b")), li!(p!("c"))))),
        );
    }
}

mod togglemark {
    use super::*;

    fn toggle_with(
        schema: Schema,
        options: ToggleMarkOptions,
    ) -> impl Fn(&EditorState, bool) -> Result<Outcome> {
        let em = schema.mark_type("em").unwrap();
        move |state, run| toggle_mark(state, run, em, &Value::Null, options)
    }

    fn toggle_em2() -> impl Fn(&EditorState, bool) -> Result<Outcome> {
        toggle_with(
            schema(),
            ToggleMarkOptions { remove_when_present: false, ..Default::default() },
        )
    }

    #[test]
    fn can_add_a_mark() {
        apply(doc!(p!("one <a>two<b>")), &toggle("em"), Some(doc!(p!("one ", em!("two")))));
    }

    #[test]
    fn can_stack_marks() {
        apply(
            doc!(p!("one <a>tw", strong!("o<b>"))),
            &toggle("em"),
            Some(doc!(p!("one ", em!("tw", strong!("o"))))),
        );
    }

    #[test]
    fn can_remove_marks() {
        apply(doc!(p!(em!("one <a>two<b>"))), &toggle("em"), Some(doc!(p!(em!("one "), "two"))));
    }

    #[test]
    fn can_toggle_pending_marks() {
        let mut state = mk_state(&doc!(p!("hell<a>o")));
        for (name, count) in [("em", 1), ("strong", 2), ("em", 1)] {
            state = run(state, &toggle(name));
            assert_eq!(state.stored_marks().unwrap().len(), count);
        }
    }

    #[test]
    fn skips_whitespace_at_selection_ends_when_adding_marks() {
        apply(
            doc!(p!("one<a> two  <b>three")),
            &toggle("em"),
            Some(doc!(p!("one ", em!("two"), "  three"))),
        );
    }

    #[test]
    fn doesnt_skip_whitespace_only_selections() {
        apply(doc!(p!("one<a> <b>two")), &toggle("em"), Some(doc!(p!("one", em!(" "), "two"))));
    }

    #[test]
    fn includes_whitespace_when_asked() {
        apply(
            doc!(p!("one<a> two  <b>three")),
            &toggle_with(
                schema(),
                ToggleMarkOptions { include_whitespace: true, ..Default::default() },
            ),
            Some(doc!(p!("one", em!(" two  "), "three"))),
        );
    }

    #[test]
    fn can_add_marks_with_remove_when_present_off() {
        apply(
            doc!(p!("<a>", em!("one"), " two<b>")),
            &toggle_em2(),
            Some(doc!(p!(em!("one two")))),
        );
        apply(doc!(p!("<a>three<b>")), &toggle_em2(), Some(doc!(p!(em!("three")))));
    }

    #[test]
    fn can_remove_marks_with_remove_when_present_off() {
        apply(doc!(p!(em!("o<a>ne two<b>"))), &toggle_em2(), Some(doc!(p!(em!("o"), "ne two"))));
    }

    #[test]
    fn can_remove_marks_with_trailing_space_when_remove_when_present_is_off() {
        apply(
            doc!(p!(em!("o<a>ne two"), "  <b>three")),
            &toggle_em2(),
            Some(doc!(p!(em!("o"), "ne two  three"))),
        );
    }

    static FOOTNOTES: LazyLock<Builders> = LazyLock::new(|| {
        let schema = r#"{
      "nodes": {
        "text": { "inline": true },
        "doc": { "content": "para+" },
        "footnote": { "content": "text*", "atom": true, "inline": true },
        "para": { "content": "(text | footnote)*" }
      },
      "marks": { "em": {} }
    }"#;
        Builders::new(Schema::new(&json(schema)).unwrap(), &[])
    });

    macro_rules! f {
    (em $(, $child:expr)*) => { FOOTNOTES.mark("em", vec![$($child.into()),*]) };
    ($($part:tt)*) => { build!(FOOTNOTES, $($part)*) };
}

    fn stay_out() -> impl Fn(&EditorState, bool) -> Result<Outcome> {
        let options = ToggleMarkOptions { enter_inline_atoms: false, ..Default::default() };
        toggle_with(FOOTNOTES.schema, options)
    }

    #[test]
    fn enters_inline_atoms_by_default() {
        apply(
            f!(doc, f!(para, "h<a>ello", f!(footnote, "okay"), "<b>")),
            &toggle_with(FOOTNOTES.schema, ToggleMarkOptions::default()),
            Some(f!(doc, f!(para, "h", f!(em, "ello", f!(footnote, f!(em, "okay")))))),
        );
    }

    #[test]
    fn doesnt_enter_inline_atoms_to_add_a_mark_when_told_not_to() {
        apply(
            f!(doc, f!(para, "h<a>ello", f!(footnote, "okay"), "<b>")),
            &stay_out(),
            Some(f!(doc, f!(para, "h", f!(em, "ello", f!(footnote, "okay"))))),
        );
    }

    #[test]
    fn can_apply_styles_inside_inline_atoms() {
        apply(
            f!(doc, f!(para, "hello", f!(footnote, "o<a>kay<b>"))),
            &stay_out(),
            Some(f!(doc, f!(para, "hello", f!(footnote, "o", f!(em, "kay"))))),
        );
    }

    #[test]
    fn can_add_a_mark_even_if_already_active_inside_an_inline_atom() {
        apply(
            f!(doc, f!(para, "h<a>ello", f!(footnote, f!(em, "okay")), "<b>")),
            &stay_out(),
            Some(f!(doc, f!(para, "h", f!(em, "ello", f!(footnote, f!(em, "okay")))))),
        );
    }

    #[test]
    fn doesnt_enter_inline_atoms_to_remove_a_mark_when_told_not_to() {
        apply(
            f!(doc, f!(para, f!(em, "h<a>ello", f!(footnote, f!(em, "okay")), "<b>"))),
            &stay_out(),
            Some(f!(doc, f!(para, f!(em, "h"), "ello", f!(footnote, f!(em, "okay"))))),
        );
    }
}

mod selecttextblockstart_and_selecttextblockend {
    use super::*;
    #[test]
    fn can_move_the_cursor_when_the_selection_is_empty() {
        apply(doc!(p!("one <a>two")), &select_textblock_start, Some(doc!(p!("<a>one two"))));
        apply(doc!(p!("one <a>two")), &select_textblock_end, Some(doc!(p!("one two<a>"))));
    }

    #[test]
    fn can_move_the_cursor_when_the_selection_is_not_empty() {
        apply(doc!(p!("one <a>two<b>")), &select_textblock_start, Some(doc!(p!("<a>one two"))));
        apply(doc!(p!("one <a>two<b>")), &select_textblock_end, Some(doc!(p!("one two<a>"))));
    }

    #[test]
    fn can_move_the_cursor_when_the_selection_crosses_multiple_text_blocks() {
        apply(
            doc!(p!("one <a>two"), p!("three<b> four")),
            &select_textblock_start,
            Some(doc!(p!("<a>one two"), p!("three four"))),
        );
        apply(
            doc!(p!("one <a>two"), p!("three<b> four")),
            &select_textblock_end,
            Some(doc!(p!("one two"), p!("three four<a>"))),
        );
    }
}
