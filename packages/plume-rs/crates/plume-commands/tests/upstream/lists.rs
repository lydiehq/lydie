use std::sync::LazyLock;

use plume_commands::*;
use plume_model::testing::*;
use plume_model::{
    NodeType, Object, Result, Schema, Value, attrs, blockquote, build, doc, li, ol, p, ul,
};

use crate::common::*;

fn object(value: &Value) -> Object {
    (**value.as_object().unwrap()).clone()
}

mod wrapinlist {
    use super::*;

    fn wrap_list(node_type: NodeType) -> impl Fn(&EditorState, bool) -> Result<Outcome> {
        move |state, run| wrap_in_list(state, run, node_type, &Value::Null)
    }

    fn wrap() -> impl Fn(&EditorState, bool) -> Result<Outcome> {
        wrap_list(node_type("bullet_list"))
    }

    fn wrapo() -> impl Fn(&EditorState, bool) -> Result<Outcome> {
        wrap_list(node_type("ordered_list"))
    }

    #[test]
    fn can_wrap_a_paragraph() {
        apply(doc!(p!("<a>foo")), &wrap(), Some(doc!(ul!(li!(p!("foo"))))));
    }

    #[test]
    fn can_wrap_a_nested_paragraph() {
        apply(
            doc!(blockquote!(p!("<a>foo"))),
            &wrapo(),
            Some(doc!(blockquote!(ol!(li!(p!("foo")))))),
        );
    }

    #[test]
    fn can_wrap_multiple_paragraphs() {
        apply(
            doc!(p!("foo"), p!("ba<a>r"), p!("ba<b>z")),
            &wrap(),
            Some(doc!(p!("foo"), ul!(li!(p!("bar")), li!(p!("baz"))))),
        );
    }

    #[test]
    fn doesnt_wrap_the_first_paragraph_in_a_list_item() {
        apply(doc!(ul!(li!(p!("<a>foo")))), &wrap(), None);
    }

    #[test]
    fn doesnt_wrap_the_first_para_in_a_different_type_of_list_item() {
        apply(doc!(ol!(li!(p!("<a>foo")))), &wrapo(), None);
    }

    #[test]
    fn does_wrap_the_second_paragraph_in_a_list_item() {
        apply(
            doc!(ul!(li!(p!("foo"), p!("<a>bar")))),
            &wrap(),
            Some(doc!(ul!(li!(p!("foo"), ul!(li!(p!("bar"))))))),
        );
    }

    #[test]
    fn joins_with_the_list_item_above_when_wrapping_its_first_paragraph() {
        apply(
            doc!(ul!(li!(p!("foo")), li!(p!("<a>bar")), li!(p!("baz")))),
            &wrapo(),
            Some(doc!(ul!(li!(p!("foo"), ol!(li!(p!("bar")))), li!(p!("baz"))))),
        );
    }

    #[test]
    fn only_splits_items_where_valid() {
        apply(
            doc!(p!("<a>one"), ol!(li!("two")), p!("three<b>")),
            &wrapo(),
            Some(doc!(ol!(li!(p!("one"), ol!(li!("two"))), li!(p!("three"))))),
        );
    }

    #[test]
    fn can_wrap_lists_that_may_start_with_lists() {
        let spec = schema_spec();
        let mut nodes = object(spec.get("nodes"));
        let mut item = object(spec.get("nodes").get("list_item"));
        item.set("content".into(), "block+".into());
        nodes.set("list_item".into(), Value::Object(item.into()));
        let s = Schema::new(&Value::object([("nodes", Value::Object(nodes.into()))])).unwrap();
        let none = || Value::object([]);
        let names = [
            ("p", "paragraph", none()),
            ("ul", "bullet_list", none()),
            ("li", "list_item", none()),
        ];
        let b = Builders::new(s, &names);
        let item = |text: &'static str| build!(b, li, build!(b, p, text));
        apply(
            build!(b, doc, build!(b, ul, item("one<a>"), item("two<b>"))),
            &wrap_list(s.node_type("bullet_list").unwrap()),
            Some(build!(
                b,
                doc,
                build!(b, ul, build!(b, li, build!(b, ul, item("one"), item("two"))))
            )),
        );
    }
}

mod splitlistitem {
    use super::*;

    fn split(state: &EditorState, run: bool) -> Result<Outcome> {
        split_list_item(state, run, &[node_type("list_item")], &Value::Null)
    }

    #[test]
    fn has_no_effect_outside_of_a_list() {
        apply(doc!(p!("foo<a>bar")), &split, None);
    }

    #[test]
    fn has_no_effect_on_the_top_level() {
        apply(doc!("<a>", p!("foobar")), &split, None);
    }

    #[test]
    fn can_split_a_list_item() {
        apply(
            doc!(ul!(li!(p!("foo<a>bar")))),
            &split,
            Some(doc!(ul!(li!(p!("foo")), li!(p!("bar"))))),
        );
    }

    #[test]
    fn can_split_a_list_item_at_the_end() {
        apply(
            doc!(ul!(li!(p!("foobar<a>")))),
            &split,
            Some(doc!(ul!(li!(p!("foobar")), li!(p!())))),
        );
    }

    #[test]
    fn deletes_selected_content() {
        apply(
            doc!(ul!(li!(p!("foo<a>ba<b>r")))),
            &split,
            Some(doc!(ul!(li!(p!("foo")), li!(p!("r"))))),
        );
    }

    #[test]
    fn splits_when_lifting_from_a_nested_list() {
        apply(
            doc!(ul!(li!(p!("a"), ul!(li!(p!("b")), li!(p!("<a>"))))), p!("x")),
            &split,
            Some(doc!(ul!(li!(p!("a"), ul!(li!(p!("b")))), li!(p!("<a>"))), p!("x"))),
        );
    }

    #[test]
    fn can_lift_from_a_continued_nested_list_item() {
        apply(
            doc!(ul!(li!(p!("a"), ul!(li!(p!("b")), li!(p!("ok"), p!("<a>"))))), p!("x")),
            &split,
            Some(doc!(
                ul!(li!(p!("a"), ul!(li!(p!("b")), li!(p!("ok")))), li!(p!("<a>"))),
                p!("x")
            )),
        );
    }

    #[test]
    fn correctly_lifts_an_entirely_empty_sublist() {
        apply(
            doc!(ul!(li!(p!("one"), ul!(li!(p!("<a>"))), p!("two")))),
            &split,
            Some(doc!(ul!(li!(p!("one")), li!(p!("<a>")), li!(p!("two"))))),
        );
    }
}

mod liftlistitem {
    use super::*;

    fn lift(state: &EditorState, run: bool) -> Result<Outcome> {
        lift_list_item(state, run, &[node_type("list_item")])
    }

    #[test]
    fn can_lift_from_a_nested_list() {
        apply(
            doc!(ul!(li!(p!("hello"), ul!(li!(p!("o<a><b>ne")), li!(p!("two")))))),
            &lift,
            Some(doc!(ul!(li!(p!("hello")), li!(p!("one"), ul!(li!(p!("two"))))))),
        );
    }

    #[test]
    fn can_lift_two_items_from_a_nested_list() {
        apply(
            doc!(ul!(li!(p!("hello"), ul!(li!(p!("o<a>ne")), li!(p!("two<b>")))))),
            &lift,
            Some(doc!(ul!(li!(p!("hello")), li!(p!("one")), li!(p!("two"))))),
        );
    }

    #[test]
    fn can_lift_two_items_from_a_nested_three_item_list() {
        apply(
            doc!(ul!(li!(
                p!("hello"),
                ul!(li!(p!("o<a>ne")), li!(p!("two<b>")), li!(p!("three")))
            ))),
            &lift,
            Some(doc!(ul!(
                li!(p!("hello")),
                li!(p!("one")),
                li!(p!("two"), ul!(li!(p!("three"))))
            ))),
        );
    }

    #[test]
    fn can_lift_an_item_out_of_a_list() {
        apply(
            doc!(p!("a"), ul!(li!(p!("b<a>"))), p!("c")),
            &lift,
            Some(doc!(p!("a"), p!("b"), p!("c"))),
        );
    }

    #[test]
    fn can_lift_two_items_out_of_a_list() {
        apply(
            doc!(p!("a"), ul!(li!(p!("b<a>")), li!(p!("c<b>"))), p!("d")),
            &lift,
            Some(doc!(p!("a"), p!("b"), p!("c"), p!("d"))),
        );
    }

    #[test]
    fn can_lift_three_items_from_the_middle_of_a_list() {
        apply(
            doc!(ul!(li!(p!("a")), li!(p!("b<a>")), li!(p!("c")), li!(p!("d<b>")), li!(p!("e")))),
            &lift,
            Some(doc!(ul!(li!(p!("a"))), p!("b"), p!("c"), p!("d"), ul!(li!(p!("e"))))),
        );
    }

    #[test]
    fn can_lift_the_first_item_from_a_list() {
        apply(
            doc!(ul!(li!(p!("a<a>")), li!(p!("b")), li!(p!("c")))),
            &lift,
            Some(doc!(p!("a"), ul!(li!(p!("b")), li!(p!("c"))))),
        );
    }

    #[test]
    fn can_lift_the_last_item_from_a_list() {
        apply(
            doc!(ul!(li!(p!("a")), li!(p!("b")), li!(p!("c<a>")))),
            &lift,
            Some(doc!(ul!(li!(p!("a")), li!(p!("b"))), p!("c"))),
        );
    }

    #[test]
    fn joins_adjacent_lists_when_lifting_an_item_with_subitems() {
        apply(
            doc!(ol!(
                li!(p!("a"), ol!(li!(p!("<a>b<b>"), ol!(li!(p!("c")))), li!(p!("d")))),
                li!(p!("e"))
            )),
            &lift,
            Some(doc!(ol!(
                li!(p!("a")),
                li!(p!("b"), ol!(li!(p!("c")), li!(p!("d")))),
                li!(p!("e"))
            ))),
        );
    }

    #[test]
    fn only_joins_adjacent_lists_when_lifting_if_their_types_match() {
        apply(
            doc!(ol!(li!(p!("a"), ul!(li!(p!("<a>b<b>"), ol!(li!(p!("c")))), li!(p!("d")))))),
            &lift,
            Some(doc!(ol!(li!(p!("a")), li!(p!("b"), ol!(li!(p!("c"))), ul!(li!(p!("d"))))))),
        );
    }
}

mod sinklistitem {
    use super::*;

    fn sink(state: &EditorState, run: bool) -> Result<Outcome> {
        sink_list_item(state, run, &[node_type("list_item")])
    }

    #[test]
    fn can_wrap_a_simple_item_in_a_list() {
        apply(
            doc!(ul!(li!(p!("one")), li!(p!("t<a><b>wo")), li!(p!("three")))),
            &sink,
            Some(doc!(ul!(li!(p!("one"), ul!(li!(p!("two")))), li!(p!("three"))))),
        );
    }

    #[test]
    fn wont_wrap_the_first_item_in_a_sublist() {
        apply(doc!(ul!(li!(p!("o<a><b>ne")), li!(p!("two")), li!(p!("three")))), &sink, None);
    }

    #[test]
    fn will_move_an_items_content_into_the_item_above() {
        apply(
            doc!(ul!(li!(p!("one")), li!(p!("..."), ul!(li!(p!("two")))), li!(p!("t<a><b>hree")))),
            &sink,
            Some(doc!(ul!(li!(p!("one")), li!(p!("..."), ul!(li!(p!("two")), li!(p!("three"))))))),
        );
    }
}

mod multiple_item_types {
    use super::*;

    static MIXED: LazyLock<Builders> = LazyLock::new(|| {
        let spec = schema_spec();
        let mut nodes = object(spec.get("nodes"));
        let mut list = object(spec.get("nodes").get("bullet_list"));
        list.set("content".into(), "(list_item | task_item)+".into());
        nodes.set("bullet_list".into(), Value::Object(list.into()));
        let mut task = object(spec.get("nodes").get("list_item"));
        task.set("attrs".into(), json(r#"{ "checked": { "default": false } }"#));
        nodes.set("task_item".into(), Value::Object(task.into()));
        let schema = Schema::new(&Value::object([("nodes", Value::Object(nodes.into()))])).unwrap();
        let none = || Value::object([]);
        let names = [
            ("p", "paragraph", none()),
            ("ul", "bullet_list", none()),
            ("li", "list_item", none()),
            ("task", "task_item", none()),
        ];
        Builders::new(schema, &names)
    });

    macro_rules! m {
    ($($part:tt)*) => { build!(MIXED, $($part)*) };
}

    fn types() -> [NodeType; 2] {
        ["list_item", "task_item"].map(|name| MIXED.schema.node_type(name).unwrap())
    }

    fn split(state: &EditorState, run: bool) -> Result<Outcome> {
        split_list_item(state, run, &types(), &Value::Null)
    }

    fn lift(state: &EditorState, run: bool) -> Result<Outcome> {
        lift_list_item(state, run, &types())
    }

    fn sink(state: &EditorState, run: bool) -> Result<Outcome> {
        sink_list_item(state, run, &types())
    }

    #[test]
    fn can_split_an_item_of_either_type() {
        apply(
            m!(doc, m!(ul, m!(li, m!(p, "a")), m!(task, m!(p, "foo<a>bar")))),
            &split,
            Some(m!(
                doc,
                m!(ul, m!(li, m!(p, "a")), m!(task, m!(p, "foo")), m!(task, m!(p, "bar")))
            )),
        );
    }

    #[test]
    fn uses_the_split_items_type_when_given_attributes() {
        apply(
            m!(doc, m!(ul, m!(task, attrs! { checked: true }, m!(p, "foo<a>")))),
            &|state: &EditorState, run| {
                split_list_item(state, run, &types(), &attrs! { checked: false })
            },
            Some(m!(
                doc,
                m!(
                    ul,
                    m!(task, attrs! { checked: true }, m!(p, "foo")),
                    m!(task, attrs! { checked: false }, m!(p))
                )
            )),
        );
    }

    #[test]
    fn splits_an_outer_item_of_a_different_type_when_lifting_from_a_nested_list() {
        apply(
            m!(doc, m!(ul, m!(task, m!(p, "a"), m!(ul, m!(li, m!(p, "b")), m!(li, m!(p, "<a>")))))),
            &split,
            Some(m!(
                doc,
                m!(ul, m!(task, m!(p, "a"), m!(ul, m!(li, m!(p, "b")))), m!(task, m!(p, "<a>")))
            )),
        );
    }

    #[test]
    fn can_lift_into_an_outer_item_of_a_different_type() {
        apply(
            m!(doc, m!(ul, m!(task, m!(p, "hello"), m!(ul, m!(li, m!(p, "wo<a>rld")))))),
            &lift,
            Some(m!(doc, m!(ul, m!(task, m!(p, "hello")), m!(li, m!(p, "world"))))),
        );
    }

    #[test]
    fn keeps_item_types_when_lifting_an_item_with_siblings_after_it() {
        apply(
            m!(
                doc,
                m!(ul, m!(task, m!(p, "a"), m!(ul, m!(li, m!(p, "<a>b")), m!(task, m!(p, "c")))))
            ),
            &lift,
            Some(m!(
                doc,
                m!(ul, m!(task, m!(p, "a")), m!(li, m!(p, "b"), m!(ul, m!(task, m!(p, "c")))))
            )),
        );
    }

    #[test]
    fn can_sink_an_item_in_a_list_that_starts_with_another_type() {
        apply(
            m!(doc, m!(ul, m!(li, m!(p, "x")), m!(task, m!(p, "y")), m!(li, m!(p, "<a>z")))),
            &sink,
            Some(m!(
                doc,
                m!(ul, m!(li, m!(p, "x")), m!(task, m!(p, "y"), m!(ul, m!(li, m!(p, "z")))))
            )),
        );
    }

    #[test]
    fn can_sink_an_item_into_a_nested_list_of_mixed_types() {
        apply(
            m!(
                doc,
                m!(ul, m!(task, m!(p, "x"), m!(ul, m!(li, m!(p, "y")))), m!(task, m!(p, "<a>z")))
            ),
            &sink,
            Some(m!(
                doc,
                m!(ul, m!(task, m!(p, "x"), m!(ul, m!(li, m!(p, "y")), m!(task, m!(p, "z")))))
            )),
        );
    }

    #[test]
    fn ignores_item_types_that_werent_given() {
        apply(
            m!(doc, m!(ul, m!(task, m!(p, "x")), m!(li, m!(p, "<a>y")))),
            &|state: &EditorState, run| sink_list_item(state, run, &types()[..1]),
            None,
        );
    }
}
