use std::sync::LazyLock;

use plume_model::testing::*;
use plume_model::{
    ErrorKind, Fragment, Mark, MarkType, Node, NodeRange, Schema, Slice, Value, a, attrs,
    blockquote, br, build, code, doc, em, h1, h2, hr, img, li, ol, p, pre, strong, ul,
};
use plume_transform::{BlockAttrs, MarkSelector, Transform, Wrapper, find_wrapping, lift_target};

use crate::common::{schema_with, test_transform};

/// Runs a change on the document and checks what `test_transform` checks.
fn changes(doc: &Built, expect: &Built, change: impl FnOnce(&mut Transform)) {
    let mut tr = Transform::new(doc.node.clone());
    change(&mut tr);
    test_transform(&tr, doc, expect);
}

fn b_or_a(doc: &Built) -> i64 {
    doc.maybe_tag("b").unwrap_or_else(|| doc.tag("a"))
}

fn tagged_range(doc: &Built) -> NodeRange {
    let from = doc.resolve(doc.tag("a")).unwrap();
    from.block_range(&doc.resolve(b_or_a(doc)).unwrap()).unwrap()
}

fn spec(text: &str) -> Schema {
    Schema::new(&json(text)).unwrap()
}

fn plain(text: &str) -> Node {
    schema().text(text, None).unwrap()
}

/// `replace`, on a document of a schema of the test's own.
fn replaced(doc: &Built, from: i64, to: i64, slice: &Slice) -> Transform {
    let mut tr = Transform::new(doc.node.clone());
    tr.replace(from, to, slice).unwrap();
    tr
}

const COMMENTS: &str = r#"{
  "nodes": { "doc": { "content": "text*" }, "text": {} },
  "marks": { "comment": { "excludes": "", "attrs": { "id": {} } } }
}"#;

fn marked(schema: Schema, marks: &[Mark]) -> Node {
    let text = schema.text("hi", Some(marks)).unwrap();
    schema.node("doc", &Value::Null, Some(text.into()), None).unwrap()
}

fn comment(schema: Schema, id: i64) -> Mark {
    schema.mark_type("comment").unwrap().create(&attrs! { id: id }).unwrap()
}

mod transform {
    use super::*;
    mod addmark {
        use super::*;
        fn add(doc: Built, mark: Mark, expect: Built) {
            changes(&doc, &expect, |tr| {
                tr.add_mark(doc.tag("a"), doc.tag("b"), &mark).unwrap();
            });
        }

        #[test]
        fn should_add_a_mark() {
            add(
                doc!(p!("hello <a>there<b>!")),
                mark("strong"),
                doc!(p!("hello ", strong!("there"), "!")),
            );
        }

        #[test]
        fn should_only_add_a_mark_once() {
            add(
                doc!(p!("hello ", strong!("<a>there"), "!<b>")),
                mark("strong"),
                doc!(p!("hello ", strong!("there!"))),
            );
        }

        #[test]
        fn should_join_overlapping_marks() {
            add(
                doc!(p!("one <a>two ", em!("three<b> four"))),
                mark("strong"),
                doc!(p!("one ", strong!("two ", em!("three")), em!(" four"))),
            );
        }

        #[test]
        fn should_overwrite_marks_with_different_attributes() {
            add(
                doc!(p!("this is a ", a!("<a>link<b>"))),
                mark_with("link", attrs! { href: "bar" }),
                doc!(p!("this is a ", a!(attrs! { href: "bar" }, "link"))),
            );
        }

        #[test]
        fn can_add_a_mark_in_a_nested_node() {
            add(
                doc!(p!("before"), blockquote!(p!("the variable is called <a>i<b>")), p!("after")),
                mark("code"),
                doc!(
                    p!("before"),
                    blockquote!(p!("the variable is called ", code!("i"))),
                    p!("after")
                ),
            );
        }

        #[test]
        fn can_add_a_mark_across_blocks() {
            add(
                doc!(p!("hi <a>this"), blockquote!(p!("is")), p!("a docu<b>ment"), p!("!")),
                mark("em"),
                doc!(
                    p!("hi ", em!("this")),
                    blockquote!(p!(em!("is"))),
                    p!(em!("a docu"), "ment"),
                    p!("!")
                ),
            );
        }

        #[test]
        fn does_not_remove_non_excluded_marks_of_the_same_type() {
            let schema = spec(COMMENTS);
            let mut tr = Transform::new(marked(schema, &[comment(schema, 10)]));
            tr.add_mark(0, 2, &comment(schema, 20)).unwrap();
            assert_eq!(tr.doc.first_child().unwrap().marks().len(), 2);
        }

        #[test]
        fn can_remove_multiple_excluded_marks() {
            let schema = spec(
                r#"{
                  "nodes": { "doc": { "content": "text*" }, "text": {} },
                  "marks": { "big": { "excludes": "small1 small2" }, "small1": {}, "small2": {} }
                }"#,
            );
            let mark = |name| schema.mark_type(name).unwrap().create(&Value::Null).unwrap();
            let mut tr = Transform::new(marked(schema, &[mark("small1"), mark("small2")]));
            assert_eq!(tr.doc.first_child().unwrap().marks().len(), 2);
            tr.add_mark(0, 2, &mark("big")).unwrap();
            let marks = tr.doc.first_child().unwrap().marks();
            assert_eq!(marks.len(), 1);
            assert_eq!(marks[0].mark_type().name_str(), "big");
        }
    }

    mod removemark {
        use super::*;
        fn rem(doc: Built, mark: impl Into<Option<Mark>>, expect: Built) {
            let mark = mark.into();
            let selector = mark.as_ref().map_or(MarkSelector::All, MarkSelector::Mark);
            changes(&doc, &expect, |tr| {
                tr.remove_mark(doc.tag("a"), doc.tag("b"), selector).unwrap();
            });
        }

        #[test]
        fn can_cut_a_gap() {
            rem(
                doc!(p!(em!("hello <a>world<b>!"))),
                mark("em"),
                doc!(p!(em!("hello "), "world", em!("!"))),
            );
        }

        #[test]
        fn doesnt_do_anything_when_theres_no_mark() {
            rem(
                doc!(p!(em!("hello"), " <a>world<b>!")),
                mark("em"),
                doc!(p!(em!("hello"), " <a>world<b>!")),
            );
        }

        #[test]
        fn can_remove_marks_from_nested_nodes() {
            rem(
                doc!(p!(em!("one ", strong!("<a>two<b>"), " three"))),
                mark("strong"),
                doc!(p!(em!("one two three"))),
            );
        }

        #[test]
        fn can_remove_a_link() {
            rem(
                doc!(p!("<a>hello ", a!("link<b>"))),
                mark_with("link", attrs! { href: "foo" }),
                doc!(p!("hello link")),
            );
        }

        #[test]
        fn doesnt_remove_a_non_matching_link() {
            rem(
                doc!(p!("<a>hello ", a!("link<b>"))),
                mark_with("link", attrs! { href: "bar" }),
                doc!(p!("hello ", a!("link"))),
            );
        }

        #[test]
        fn can_remove_across_blocks() {
            rem(
                doc!(
                    blockquote!(p!(em!("much <a>em")), p!(em!("here too"))),
                    p!("between", em!("...")),
                    p!(em!("end<b>"))
                ),
                mark("em"),
                doc!(
                    blockquote!(p!(em!("much "), "em"), p!("here too")),
                    p!("between..."),
                    p!("end")
                ),
            );
        }

        #[test]
        fn can_remove_everything() {
            rem(
                doc!(p!("<a>hello, ", em!("this is ", strong!("much"), " ", a!("markup<b>")))),
                None,
                doc!(p!("<a>hello, this is much markup")),
            );
        }

        #[test]
        fn can_remove_more_than_one_mark_of_the_same_type_from_a_block() {
            let schema = spec(COMMENTS);
            let mut tr = Transform::new(marked(schema, &[comment(schema, 1), comment(schema, 2)]));
            assert_eq!(tr.doc.first_child().unwrap().marks().len(), 2);
            let comments: MarkType = schema.mark_type("comment").unwrap();
            tr.remove_mark(0, 2, MarkSelector::Type(comments)).unwrap();
            assert_eq!(tr.doc.first_child().unwrap().marks().len(), 0);
        }
    }

    mod insert {
        use super::*;
        fn ins(doc: Built, nodes: impl Into<Fragment>, expect: Built) {
            changes(&doc, &expect, |tr| tr.insert(doc.tag("a"), nodes).unwrap());
        }

        #[test]
        fn can_insert_a_break() {
            ins(doc!(p!("hello<a>there")), br!().node, doc!(p!("hello", br!(), "<a>there")));
        }

        #[test]
        fn can_insert_an_empty_paragraph_at_the_top() {
            ins(
                doc!(p!("one"), "<a>", p!("two<2>")),
                p!().node,
                doc!(p!("one"), p!(), "<a>", p!("two<2>")),
            );
        }

        #[test]
        fn can_insert_two_block_nodes() {
            ins(
                doc!(p!("one"), "<a>", p!("two<2>")),
                vec![p!("hi").node, hr!().node],
                doc!(p!("one"), p!("hi"), hr!(), "<a>", p!("two<2>")),
            );
        }

        #[test]
        fn can_insert_at_the_end_of_a_blockquote() {
            ins(
                doc!(blockquote!(p!("he<before>y"), "<a>"), p!("after<after>")),
                p!().node,
                doc!(blockquote!(p!("he<before>y"), p!()), p!("after<after>")),
            );
        }

        #[test]
        fn can_insert_at_the_start_of_a_blockquote() {
            ins(
                doc!(blockquote!("<a>", p!("he<1>y")), p!("after<2>")),
                p!().node,
                doc!(blockquote!(p!(), "<a>", p!("he<1>y")), p!("after<2>")),
            );
        }

        #[test]
        fn will_wrap_a_node_with_the_suitable_parent() {
            ins(doc!(p!("foo<a>bar")), li!(p!()).node, doc!(p!("foo"), ol!(li!(p!())), p!("bar")));
        }
    }

    mod delete {
        use super::*;
        fn del(doc: Built, expect: Built) {
            changes(&doc, &expect, |tr| tr.delete(doc.tag("a"), doc.tag("b")).unwrap());
        }

        #[test]
        fn can_delete_a_word() {
            del(
                doc!(p!("<1>one"), "<a>", p!("tw<2>o"), "<b>", p!("<3>three")),
                doc!(p!("<1>one"), "<a><2>", p!("<3>three")),
            );
        }

        #[test]
        fn preserves_content_constraints() {
            del(
                doc!(blockquote!("<a>", p!("hi"), "<b>"), p!("x")),
                doc!(blockquote!(p!()), p!("x")),
            );
        }

        #[test]
        fn preserves_positions_after_the_range() {
            del(
                doc!(blockquote!(p!("a"), "<a>", p!("b"), "<b>"), p!("c<1>")),
                doc!(blockquote!(p!("a")), p!("c<1>")),
            );
        }

        #[test]
        fn doesnt_join_incompatible_nodes() {
            del(doc!(pre!("fo<a>o"), p!("b<b>ar", img!())), doc!(pre!("fo"), p!("ar", img!())));
        }

        #[test]
        fn doesnt_join_when_marks_are_incompatible() {
            del(doc!(pre!("fo<a>o"), p!(em!("b<b>ar"))), doc!(pre!("fo"), p!(em!("ar"))));
        }
    }

    static LB: LazyLock<Builders> = LazyLock::new(|| {
        let schema =
            schema_with(r#"{ "hard_break": { "linebreakReplacement": true } }"#, true, false);
        let none = || Value::object([]);
        let names = [
            ("p", "paragraph", none()),
            ("pre", "code_block", none()),
            ("br", "hard_break", none()),
            ("h1", "heading", attrs! { level: 1 }),
        ];
        Builders::new(schema, &names)
    });

    macro_rules! lb {
        ($($part:tt)*) => { build!(LB, $($part)*) };
    }

    mod join {
        use super::*;
        fn join(doc: Built, expect: Built) {
            changes(&doc, &expect, |tr| tr.join(doc.tag("a"), 1).unwrap());
        }

        #[test]
        fn can_join_blocks() {
            join(
                doc!(blockquote!(p!("<before>a")), "<a>", blockquote!(p!("b")), p!("after<after>")),
                doc!(blockquote!(p!("<before>a"), "<a>", p!("b")), p!("after<after>")),
            );
        }

        #[test]
        fn can_join_compatible_blocks() {
            join(doc!(h1!("foo"), "<a>", p!("bar")), doc!(h1!("foobar")));
        }

        #[test]
        fn can_join_nested_blocks() {
            join(
                doc!(blockquote!(
                    blockquote!(p!("a"), p!("b<before>")),
                    "<a>",
                    blockquote!(p!("c"), p!("d<after>"))
                )),
                doc!(blockquote!(blockquote!(
                    p!("a"),
                    p!("b<before>"),
                    "<a>",
                    p!("c"),
                    p!("d<after>")
                ))),
            );
        }

        #[test]
        fn can_join_lists() {
            join(
                doc!(ol!(li!(p!("one")), li!(p!("two"))), "<a>", ol!(li!(p!("three")))),
                doc!(ol!(li!(p!("one")), li!(p!("two")), "<a>", li!(p!("three")))),
            );
        }

        #[test]
        fn can_join_list_items() {
            join(
                doc!(ol!(li!(p!("one")), li!(p!("two")), "<a>", li!(p!("three")))),
                doc!(ol!(li!(p!("one")), li!(p!("two"), "<a>", p!("three")))),
            );
        }

        #[test]
        fn can_join_textblocks() {
            join(doc!(p!("foo"), "<a>", p!("bar")), doc!(p!("foo<a>bar")));
        }

        #[test]
        fn converts_newlines_to_line_breaks() {
            join(
                lb!(doc, lb!(p, "one"), "<a>", lb!(pre, "two\nthree")),
                lb!(doc, lb!(p, "one<a>two", lb!(br), "three")),
            );
        }

        #[test]
        fn converts_line_breaks_to_newlines() {
            join(
                lb!(doc, lb!(pre, "one"), "<a>", lb!(p, "two", lb!(br), "three")),
                lb!(doc, lb!(pre, "one<a>two\nthree")),
            );
        }
    }

    mod split {
        use super::*;
        fn split_as(doc: Built, expect: Built, depth: i64, after: Option<&[Option<Wrapper>]>) {
            changes(&doc, &expect, |tr| tr.split(doc.tag("a"), depth, after).unwrap());
        }

        fn split(doc: Built, expect: Built, depth: i64) {
            split_as(doc, expect, depth, None);
        }

        fn fails(doc: Built) {
            let mut tr = Transform::new(doc.node.clone());
            let error = tr.split(doc.tag("a"), 1, None).unwrap_err();
            assert_eq!(error.kind(), ErrorKind::Transform);
        }

        #[test]
        fn can_split_a_textblock() {
            split(doc!(p!("foo<a>bar")), doc!(p!("foo"), p!("<a>bar")), 1);
        }

        #[test]
        fn correctly_maps_positions() {
            split(
                doc!(p!("<1>a"), p!("<2>foo<a>bar<3>"), p!("<4>b")),
                doc!(p!("<1>a"), p!("<2>foo"), p!("<a>bar<3>"), p!("<4>b")),
                1,
            );
        }

        #[test]
        fn can_split_two_deep() {
            split(
                doc!(blockquote!(blockquote!(p!("foo<a>bar"))), p!("after<1>")),
                doc!(
                    blockquote!(blockquote!(p!("foo")), blockquote!(p!("<a>bar"))),
                    p!("after<1>")
                ),
                2,
            );
        }

        #[test]
        fn can_split_three_deep() {
            split(
                doc!(blockquote!(blockquote!(p!("foo<a>bar"))), p!("after<1>")),
                doc!(
                    blockquote!(blockquote!(p!("foo"))),
                    blockquote!(blockquote!(p!("<a>bar"))),
                    p!("after<1>")
                ),
                3,
            );
        }

        #[test]
        fn can_split_at_end() {
            split(doc!(blockquote!(p!("hi<a>"))), doc!(blockquote!(p!("hi"), p!("<a>"))), 1);
        }

        #[test]
        fn can_split_at_start() {
            split(doc!(blockquote!(p!("<a>hi"))), doc!(blockquote!(p!(), p!("<a>hi"))), 1);
        }

        #[test]
        fn can_split_inside_a_list_item() {
            split(
                doc!(ol!(li!(p!("one<1>")), li!(p!("two<a>three")), li!(p!("four<2>")))),
                doc!(ol!(li!(p!("one<1>")), li!(p!("two"), p!("<a>three")), li!(p!("four<2>")))),
                1,
            );
        }

        #[test]
        fn can_split_a_list_item() {
            split(
                doc!(ol!(li!(p!("one<1>")), li!(p!("two<a>three")), li!(p!("four<2>")))),
                doc!(ol!(
                    li!(p!("one<1>")),
                    li!(p!("two")),
                    li!(p!("<a>three")),
                    li!(p!("four<2>"))
                )),
                2,
            );
        }

        #[test]
        fn respects_the_type_param() {
            let after = [Some(Wrapper::new(schema().node_type("paragraph").unwrap()))];
            split_as(doc!(h1!("hell<a>o!")), doc!(h1!("hell"), p!("<a>o!")), 1, Some(&after));
        }

        #[test]
        fn preserves_content_constraints_before() {
            fails(doc!(blockquote!("<a>", p!("x"))));
        }

        #[test]
        fn preserves_content_constraints_after() {
            fails(doc!(blockquote!(p!("x"), "<a>")));
        }
    }

    mod lift {
        use super::*;
        fn lift(doc: Built, expect: Built) {
            let range = tagged_range(&doc);
            let target = lift_target(&range).unwrap().unwrap();
            changes(&doc, &expect, |tr| tr.lift(&range, target).unwrap());
        }

        #[test]
        fn can_lift_a_block_out_of_the_middle_of_its_parent() {
            lift(
                doc!(blockquote!(p!("<before>one"), p!("<a>two"), p!("<after>three"))),
                doc!(blockquote!(p!("<before>one")), p!("<a>two"), blockquote!(p!("<after>three"))),
            );
        }

        #[test]
        fn can_lift_a_block_from_the_start_of_its_parent() {
            lift(
                doc!(blockquote!(p!("<a>two"), p!("<after>three"))),
                doc!(p!("<a>two"), blockquote!(p!("<after>three"))),
            );
        }

        #[test]
        fn can_lift_a_block_from_the_end_of_its_parent() {
            lift(
                doc!(blockquote!(p!("<before>one"), p!("<a>two"))),
                doc!(blockquote!(p!("<before>one")), p!("<a>two")),
            );
        }

        #[test]
        fn can_lift_a_single_child() {
            lift(doc!(blockquote!(p!("<a>t<in>wo"))), doc!(p!("<a>t<in>wo")));
        }

        #[test]
        fn can_lift_multiple_blocks() {
            lift(
                doc!(blockquote!(blockquote!(p!("on<a>e"), p!("tw<b>o")), p!("three"))),
                doc!(blockquote!(p!("on<a>e"), p!("tw<b>o"), p!("three"))),
            );
        }

        #[test]
        fn finds_a_valid_range_from_a_lopsided_selection() {
            lift(
                doc!(p!("start"), blockquote!(blockquote!(p!("a"), p!("<a>b")), p!("<b>c"))),
                doc!(p!("start"), blockquote!(p!("a"), p!("<a>b")), p!("<b>c")),
            );
        }

        #[test]
        fn can_lift_from_a_nested_node() {
            lift(
                doc!(blockquote!(blockquote!(
                    p!("<1>one"),
                    p!("<a>two"),
                    p!("<3>three"),
                    p!("<b>four"),
                    p!("<5>five")
                ))),
                doc!(blockquote!(
                    blockquote!(p!("<1>one")),
                    p!("<a>two"),
                    p!("<3>three"),
                    p!("<b>four"),
                    blockquote!(p!("<5>five"))
                )),
            );
        }

        #[test]
        fn can_lift_from_a_list() {
            lift(
                doc!(ul!(li!(p!("one")), li!(p!("two<a>")), li!(p!("three")))),
                doc!(ul!(li!(p!("one"))), p!("two<a>"), ul!(li!(p!("three")))),
            );
        }

        #[test]
        fn can_lift_from_the_end_of_a_list() {
            lift(
                doc!(ul!(li!(p!("a")), li!(p!("b<a>")), "<1>")),
                doc!(ul!(li!(p!("a"))), p!("b<a>"), "<1>"),
            );
        }
    }

    mod wrap {
        use super::*;
        fn wrap(doc: Built, expect: Built, name: &str) {
            let range = tagged_range(&doc);
            let node_type = schema().node_type(name).unwrap();
            let wrappers = find_wrapping(&range, node_type, &Value::Null).unwrap().unwrap();
            changes(&doc, &expect, |tr| tr.wrap(&range, &wrappers).unwrap());
        }

        #[test]
        fn can_wrap_in_a_blockquote() {
            wrap(
                doc!(p!("one"), p!("<a>two"), p!("three")),
                doc!(p!("one"), blockquote!(p!("<a>two")), p!("three")),
                "blockquote",
            );
        }

        #[test]
        fn can_wrap_two_paragraphs() {
            wrap(
                doc!(p!("one<1>"), p!("<a>two"), p!("<b>three"), p!("four<4>")),
                doc!(p!("one<1>"), blockquote!(p!("<a>two"), p!("three")), p!("four<4>")),
                "blockquote",
            );
        }

        #[test]
        fn can_wrap_in_a_list() {
            wrap(
                doc!(p!("<a>one"), p!("<b>two")),
                doc!(ol!(li!(p!("<a>one"), p!("<b>two")))),
                "ordered_list",
            );
        }

        #[test]
        fn can_wrap_in_a_nested_list() {
            wrap(
                doc!(ol!(
                    li!(p!("<1>one")),
                    li!(p!("..."), p!("<a>two"), p!("<b>three")),
                    li!(p!("<4>four"))
                )),
                doc!(ol!(
                    li!(p!("<1>one")),
                    li!(p!("..."), ol!(li!(p!("<a>two"), p!("<b>three")))),
                    li!(p!("<4>four"))
                )),
                "ordered_list",
            );
        }

        #[test]
        fn includes_half_covered_parent_nodes() {
            wrap(
                doc!(blockquote!(p!("<1>one"), p!("two<a>")), p!("three<b>")),
                doc!(blockquote!(blockquote!(p!("<1>one"), p!("two<a>")), p!("three<b>"))),
                "blockquote",
            );
        }
    }

    mod setblocktype {
        use super::*;
        fn retype_with(doc: Built, expect: Built, name: &str, attrs: BlockAttrs) {
            let node_type = doc.node_type().schema().node_type(name).unwrap();
            changes(&doc, &expect, |tr| {
                tr.set_block_type(doc.tag("a"), b_or_a(&doc), node_type, attrs).unwrap();
            });
        }

        fn retype(doc: Built, expect: Built, name: &str, attrs: Value) {
            retype_with(doc, expect, name, BlockAttrs::Same(&attrs));
        }

        #[test]
        fn can_change_a_single_textblock() {
            retype(doc!(p!("am<a> i")), doc!(h2!("am i")), "heading", attrs! { level: 2 });
        }

        #[test]
        fn can_change_multiple_blocks() {
            retype(
                doc!(h1!("<a>hello"), p!("there"), p!("<b>you"), p!("end")),
                doc!(pre!("hello"), pre!("there"), pre!("you"), p!("end")),
                "code_block",
                Value::Null,
            );
        }

        #[test]
        fn can_change_a_wrapped_block() {
            retype(
                doc!(blockquote!(p!("one<a>"), p!("two<b>"))),
                doc!(blockquote!(h1!("one<a>"), h1!("two<b>"))),
                "heading",
                attrs! { level: 1 },
            );
        }

        #[test]
        fn clears_markup_when_necessary() {
            retype(
                doc!(p!("hello<a> ", em!("world"))),
                doc!(pre!("hello world")),
                "code_block",
                Value::Null,
            );
        }

        #[test]
        fn removes_non_allowed_nodes() {
            retype(
                doc!(p!("<a>one", img!(), "two", img!(), "three")),
                doc!(pre!("onetwothree")),
                "code_block",
                Value::Null,
            );
        }

        #[test]
        fn removes_newlines_in_non_code() {
            retype(
                doc!(pre!("<a>one\ntwo\nthree")),
                doc!(p!("one two three")),
                "paragraph",
                Value::Null,
            );
        }

        #[test]
        fn only_clears_markup_when_needed() {
            retype(
                doc!(p!("hello<a> ", em!("world"))),
                doc!(h1!("hello<a> ", em!("world"))),
                "heading",
                attrs! { level: 1 },
            );
        }

        #[test]
        fn works_after_another_step() {
            let d = doc!(p!("f<x>oob<y>ar"), p!("baz<a>"));
            let heading = schema().node_type("heading").unwrap();
            changes(&d, &doc!(p!("f<x><y>ar"), h1!("baz<a>")), |tr| {
                use plume_transform::Mappable;
                tr.delete(d.tag("x"), d.tag("y")).unwrap();
                let pos = tr.mapping.map(d.tag("a"), 1);
                let level = attrs! { level: 1 };
                tr.set_block_type(pos, pos, heading, BlockAttrs::Same(&level)).unwrap();
            });
        }

        #[test]
        fn skips_nodes_that_cant_be_changed_due_to_constraints() {
            retype(
                doc!(p!("<a>hello", img!()), p!("okay"), ul!(li!(p!("foo<b>")))),
                doc!(pre!("<a>hello"), pre!("okay"), ul!(li!(p!("foo<b>")))),
                "code_block",
                Value::Null,
            );
        }

        #[test]
        fn converts_newlines_to_linebreak_replacements_when_appropriate() {
            retype(
                lb!(doc, lb!(pre, "<a>one\ntwo\nthree")),
                lb!(doc, lb!(p, "<a>one", lb!(br), "two", lb!(br), "three")),
                "paragraph",
                Value::Null,
            );

            retype(
                lb!(doc, lb!(p, "<a>one\ntwo")),
                lb!(doc, lb!(pre, "<a>one\ntwo")),
                "code_block",
                Value::Null,
            );
        }

        #[test]
        fn converts_linebreak_replacements_to_newlines_when_appropriate() {
            retype(
                lb!(doc, lb!(p, "<a>one", lb!(br), "two", lb!(br), "three")),
                lb!(doc, lb!(pre, "<a>one\ntwo\nthree")),
                "code_block",
                Value::Null,
            );

            retype(
                lb!(doc, lb!(p, "<a>one", lb!(br), "two", lb!(br), "three")),
                lb!(doc, lb!(h1, "<a>one", lb!(br), "two", lb!(br), "three")),
                "heading",
                attrs! { level: 1 },
            );
        }

        #[test]
        fn can_base_attributes_on_previous_attributes() {
            let next = |node: &Node| {
                let level = node.attr("level").as_int().unwrap_or(0);
                attrs! { level: level + 1 }
            };
            retype_with(
                doc!("<a>", h1!("a"), p!("b"), "<b>"),
                doc!(h2!("a"), h1!("b")),
                "heading",
                BlockAttrs::From(&next),
            );
        }
    }

    mod setnodemarkup {
        use super::*;
        fn markup(doc: Built, expect: Built, name: &str, attrs: Value) {
            let node_type = schema().node_type(name).unwrap();
            changes(&doc, &expect, |tr| {
                tr.set_node_markup(doc.tag("a"), Some(node_type), &attrs, None).unwrap();
            });
        }

        #[test]
        fn can_change_a_textblock() {
            markup(doc!("<a>", p!("foo")), doc!(h1!("foo")), "heading", attrs! { level: 1 });
        }

        #[test]
        fn can_change_an_inline_node() {
            markup(
                doc!(p!("foo<a>", img!(), "bar")),
                doc!(p!("foo", img!(attrs! { src: "bar", alt: "y" }), "bar")),
                "image",
                attrs! { src: "bar", alt: "y" },
            );
        }
    }

    mod replace {
        use super::*;
        fn repl_slice(doc: Built, slice: Slice, expect: Built) {
            changes(&doc, &expect, |tr| {
                tr.replace(doc.tag("a"), b_or_a(&doc), &slice).unwrap();
            });
        }

        fn repl(doc: Built, source: impl Into<Option<Built>>, expect: Built) {
            let slice = source.into().map_or_else(Slice::empty, |source| {
                source.slice(source.tag("a"), source.tag("b")).unwrap()
            });
            repl_slice(doc, slice, expect);
        }

        #[test]
        fn can_delete_text() {
            repl(doc!(p!("hell<a>o y<b>ou")), None, doc!(p!("hell<a><b>ou")));
        }

        #[test]
        fn can_join_blocks() {
            repl(doc!(p!("hell<a>o"), p!("y<b>ou")), None, doc!(p!("hell<a><b>ou")));
        }

        #[test]
        fn can_delete_right_leaning_lopsided_regions() {
            repl(
                doc!(blockquote!(p!("ab<a>c")), "<b>", p!("def")),
                None,
                doc!(blockquote!(p!("ab<a>")), "<b>", p!("def")),
            );
        }

        #[test]
        fn can_delete_left_leaning_lopsided_regions() {
            repl(
                doc!(p!("abc"), "<a>", blockquote!(p!("d<b>ef"))),
                None,
                doc!(p!("abc"), "<a>", blockquote!(p!("<b>ef"))),
            );
        }

        #[test]
        fn can_overwrite_text() {
            repl(doc!(p!("hell<a>o y<b>ou")), doc!(p!("<a>i k<b>")), doc!(p!("hell<a>i k<b>ou")));
        }

        #[test]
        fn can_insert_text() {
            repl(doc!(p!("hell<a><b>o")), doc!(p!("<a>i k<b>")), doc!(p!("helli k<a><b>o")));
        }

        #[test]
        fn can_add_a_textblock() {
            repl(
                doc!(p!("hello<a>you")),
                doc!("<a>", p!("there"), "<b>"),
                doc!(p!("hello"), p!("there"), p!("<a>you")),
            );
        }

        #[test]
        fn can_insert_while_joining_textblocks() {
            repl(doc!(h1!("he<a>llo"), p!("arg<b>!")), doc!(p!("1<a>2<b>3")), doc!(h1!("he2!")));
        }

        #[test]
        fn will_match_open_list_items() {
            repl(
                doc!(ol!(li!(p!("one<a>")), li!(p!("three")))),
                doc!(ol!(li!(p!("<a>half")), li!(p!("two")), "<b>")),
                doc!(ol!(li!(p!("onehalf")), li!(p!("two")), li!(p!("three")))),
            );
        }

        #[test]
        fn merges_blocks_across_deleted_content() {
            repl(doc!(p!("a<a>"), p!("b"), p!("<b>c")), None, doc!(p!("a<a><b>c")));
        }

        #[test]
        fn can_merge_text_down_from_nested_nodes() {
            repl(doc!(h1!("wo<a>ah"), blockquote!(p!("ah<b>ha"))), None, doc!(h1!("wo<a><b>ha")));
        }

        #[test]
        fn can_merge_text_up_into_nested_nodes() {
            repl(
                doc!(blockquote!(p!("foo<a>bar")), p!("middle"), h1!("quux<b>baz")),
                None,
                doc!(blockquote!(p!("foo<a><b>baz"))),
            );
        }

        #[test]
        fn will_join_multiple_levels_when_possible() {
            repl(
                doc!(blockquote!(ul!(
                    li!(p!("a")),
                    li!(p!("b<a>")),
                    li!(p!("c")),
                    li!(p!("<b>d")),
                    li!(p!("e"))
                ))),
                None,
                doc!(blockquote!(ul!(li!(p!("a")), li!(p!("b<a><b>d")), li!(p!("e"))))),
            );
        }

        #[test]
        fn can_replace_a_piece_of_text() {
            repl(
                doc!(p!("he<before>llo<a> w<after>orld")),
                doc!(p!("<a> big<b>")),
                doc!(p!("he<before>llo big w<after>orld")),
            );
        }

        #[test]
        fn respects_open_empty_nodes_at_the_edges() {
            repl(
                doc!(p!("one<a>two")),
                doc!(p!("a<a>"), p!("hello"), p!("<b>b")),
                doc!(p!("one"), p!("hello"), p!("<a>two")),
            );
        }

        #[test]
        fn can_completely_overwrite_a_paragraph() {
            repl(
                doc!(p!("one<a>"), p!("t<inside>wo"), p!("<b>three<end>")),
                doc!(p!("a<a>"), p!("TWO"), p!("<b>b")),
                doc!(p!("one<a>"), p!("TWO"), p!("<inside>three<end>")),
            );
        }

        #[test]
        fn joins_marks() {
            repl(
                doc!(p!("foo ", em!("bar<a>baz"), "<b> quux")),
                doc!(p!("foo ", em!("xy<a>zzy"), " foo<b>")),
                doc!(p!("foo ", em!("barzzy"), " foo quux")),
            );
        }

        #[test]
        fn can_replace_text_with_a_break() {
            repl(
                doc!(p!("foo<a>b<inside>b<b>bar")),
                doc!(p!("<a>", br!(), "<b>")),
                doc!(p!("foo", br!(), "<inside>bar")),
            );
        }

        #[test]
        fn can_join_different_blocks() {
            repl(doc!(h1!("hell<a>o"), p!("by<b>e")), None, doc!(h1!("helle")));
        }

        #[test]
        fn can_restore_a_list_parent() {
            repl(
                doc!(h1!("hell<a>o"), "<b>"),
                doc!(ol!(li!(p!("on<a>e")), li!(p!("tw<b>o")))),
                doc!(h1!("helle"), ol!(li!(p!("tw")))),
            );
        }

        #[test]
        fn can_restore_a_list_parent_and_join_text_after_it() {
            repl(
                doc!(h1!("hell<a>o"), p!("yo<b>u")),
                doc!(ol!(li!(p!("on<a>e")), li!(p!("tw<b>o")))),
                doc!(h1!("helle"), ol!(li!(p!("twu")))),
            );
        }

        #[test]
        fn can_insert_into_an_empty_block() {
            repl(
                doc!(p!("a"), p!("<a>"), p!("b")),
                doc!(p!("x<a>y<b>z")),
                doc!(p!("a"), p!("y<a>"), p!("b")),
            );
        }

        #[test]
        fn doesnt_change_the_nesting_of_blocks_after_the_selection() {
            repl(
                doc!(p!("one<a>"), p!("two"), p!("three")),
                doc!(p!("outside<a>"), blockquote!(p!("inside<b>"))),
                doc!(p!("one"), blockquote!(p!("inside")), p!("two"), p!("three")),
            );
        }

        #[test]
        fn can_close_a_parent_node() {
            repl(
                doc!(blockquote!(p!("b<a>c"), p!("d<b>e"), p!("f"))),
                doc!(blockquote!(p!("x<a>y")), p!("after"), "<b>"),
                doc!(blockquote!(p!("b<a>y")), p!("after"), blockquote!(p!("<b>e"), p!("f"))),
            );
        }

        #[test]
        fn accepts_lopsided_regions() {
            repl(
                doc!(blockquote!(p!("b<a>c"), p!("d<b>e"), p!("f"))),
                doc!(blockquote!(p!("x<a>y")), p!("z<b>")),
                doc!(blockquote!(p!("b<a>y")), p!("z<b>e"), blockquote!(p!("f"))),
            );
        }

        #[test]
        fn can_close_nested_parent_nodes() {
            repl(
                doc!(blockquote!(blockquote!(
                    p!("one"),
                    p!("tw<a>o"),
                    p!("t<b>hree<3>"),
                    p!("four<4>")
                ))),
                doc!(ol!(li!(p!("hello<a>world")), li!(p!("bye"))), p!("ne<b>xt")),
                doc!(blockquote!(blockquote!(
                    p!("one"),
                    p!("tw<a>world"),
                    ol!(li!(p!("bye"))),
                    p!("ne<b>hree<3>"),
                    p!("four<4>")
                ))),
            );
        }

        #[test]
        fn will_close_open_nodes_to_the_right() {
            repl(
                doc!(p!("x"), "<a>"),
                doc!("<a>", ul!(li!(p!("a")), li!("<b>", p!("b")))),
                doc!(p!("x"), ul!(li!(p!("a")), li!(p!())), "<a>"),
            );
        }

        #[test]
        fn can_delete_the_whole_document() {
            repl(doc!("<a>", h1!("hi"), p!("you"), "<b>"), None, doc!(p!()));
        }

        #[test]
        fn preserves_an_empty_parent_to_the_left() {
            repl(
                doc!(blockquote!("<a>", p!("hi")), p!("b<b>x")),
                doc!(p!("<a>hi<b>")),
                doc!(blockquote!(p!("hix"))),
            );
        }

        #[test]
        fn drops_an_empty_parent_to_the_right() {
            repl(
                doc!(p!("x<a>hi"), blockquote!(p!("yy"), "<b>"), p!("c")),
                doc!(p!("<a>hi<b>")),
                doc!(p!("xhi"), p!("c")),
            );
        }

        #[test]
        fn drops_an_empty_node_at_the_start_of_the_slice() {
            repl(
                doc!(p!("<a>x")),
                doc!(blockquote!(p!("hi"), "<a>"), p!("b<b>")),
                doc!(p!(), p!("bx")),
            );
        }

        #[test]
        fn drops_an_empty_node_at_the_end_of_the_slice() {
            repl(
                doc!(p!("<a>x")),
                doc!(p!("b<a>"), blockquote!("<b>", p!("hi"))),
                doc!(p!(), blockquote!(p!()), p!("x")),
            );
        }

        #[test]
        fn does_nothing_when_given_an_unfittable_slice() {
            let slice = Slice::new(vec![blockquote!().node, hr!().node].into(), 0, 0);
            repl_slice(p!("<a>x"), slice, p!("x"));
        }

        #[test]
        fn doesnt_drop_content_when_things_only_fit_at_the_top_level() {
            repl(
                doc!(p!("foo"), "<a>", p!("bar<b>")),
                ol!(li!(p!("<a>a")), li!(p!("b<b>"))),
                doc!(p!("foo"), p!("a"), ol!(li!(p!("b")))),
            );
        }

        #[test]
        fn preserves_openend_when_top_isnt_placed() {
            let source = doc!(ul!(li!(p!("ABCD")), li!(p!("EFGH"))));
            repl_slice(
                doc!(ul!(li!(p!("ab<a>cd")), li!(p!("ef<b>gh")))),
                source.slice_with(5, 13, true).unwrap(),
                doc!(ul!(li!(p!("abCD")), li!(p!("EFgh")))),
            );
        }

        #[test]
        fn will_auto_close_a_list_item_when_it_fits_in_a_list() {
            repl(
                doc!(ul!(li!(p!("foo")), "<a>", li!(p!("bar")))),
                ul!(li!(p!("a<a>bc")), li!(p!("de<b>f"))),
                doc!(ul!(li!(p!("foo")), li!(p!("bc")), li!(p!("de")), li!(p!("bar")))),
            );
        }

        #[test]
        fn finds_the_proper_openend_value_when_unwrapping_a_deep_slice() {
            let source = doc!(blockquote!(blockquote!(blockquote!(p!("hi")))));
            repl_slice(
                doc!("<a>", p!(), "<b>"),
                source.slice_with(3, 6, true).unwrap(),
                doc!(p!("hi")),
            );
        }

        // A schema that allows marks on top-level block nodes.
        fn ms() -> Builders {
            let none = || Value::object([]);
            let schema = schema_with(r#"{ "doc": { "marks": "_" } }"#, true, true);
            Builders::new(schema, &[("p", "paragraph", none())])
        }

        fn with_mark(builders: &Builders, node: Built, name: &str) -> Node {
            let mark = builders.schema.mark_type(name).unwrap().create(&Value::Null).unwrap();
            node.mark(vec![mark].into())
        }

        #[test]
        fn preserves_marks_on_block_nodes() {
            let ms = ms();
            let hey = with_mark(&ms, build!(ms, p, "hey"), "em");
            let ok = with_mark(&ms, build!(ms, p, "ok"), "strong");
            let doc = build!(ms, doc, hey, ok);
            assert_eq!(replaced(&doc, 2, 7, &doc.slice(2, 7).unwrap()).doc, doc.node);
        }

        #[test]
        fn preserves_marks_on_open_slice_block_nodes() {
            let ms = ms();
            let source = build!(ms, doc, with_mark(&ms, build!(ms, p, "b"), "em"));
            let doc = build!(ms, doc, build!(ms, p, "a"));
            let tr = replaced(&doc, 3, 3, &source.slice(1, 3).unwrap());
            assert_eq!(tr.doc.child_count(), 2);
            assert_eq!(tr.doc.last_child().unwrap().marks().len(), 1);
        }

        // A schema that enforces a heading and a body at the top level.
        static HB: LazyLock<Builders> = LazyLock::new(|| {
            let nodes = r#"{
              "doc": { "content": "heading body" },
              "body": { "content": "block+" }
            }"#;
            let none = || Value::object([]);
            let names = [
                ("p", "paragraph", none()),
                ("b", "body", none()),
                ("h", "heading", attrs! { level: 1 }),
            ];
            Builders::new(schema_with(nodes, false, false), &names)
        });

        macro_rules! hb {
            ($($part:tt)*) => { build!(HB, $($part)*) };
        }

        fn titled() -> Builders {
            let nodes = r#"{
              "title": { "content": "text*" },
              "doc": { "content": "title? block*" }
            }"#;
            Builders::new(schema_with(nodes, false, false), &[])
        }

        #[test]
        fn can_unwrap_a_paragraph_when_replacing_into_a_strict_schema() {
            let doc = hb!(doc, hb!(h, "Head"), hb!(b, hb!(p, "Content")));
            let slice = doc.slice(7, 16).unwrap();
            assert_eq!(
                replaced(&doc, 0, doc.content().size(), &slice).doc,
                hb!(doc, hb!(h, "Content"), hb!(b, hb!(p))).node
            );
        }

        #[test]
        fn can_unwrap_a_body_after_a_placed_node() {
            let doc = hb!(doc, hb!(h, "Head"), hb!(b, hb!(p, "Content")));
            let slice = doc.slice(0, doc.content().size()).unwrap();
            assert_eq!(
                replaced(&doc, 7, 7, &slice).doc,
                hb!(
                    doc,
                    hb!(h, "Head"),
                    hb!(b, hb!(h, "Head"), hb!(p, "Content"), hb!(p, "Content"))
                )
                .node
            );
        }

        #[test]
        fn can_wrap_a_paragraph_in_a_body_even_when_its_not_the_first_node() {
            let doc = hb!(doc, hb!(h, "Head"), hb!(b, hb!(p, "One"), hb!(p, "Two")));
            let slice = doc.slice(8, 16).unwrap();
            assert_eq!(
                replaced(&doc, 0, doc.content().size(), &slice).doc,
                hb!(doc, hb!(h, "One"), hb!(b, hb!(p, "Two"))).node
            );
        }

        #[test]
        fn can_split_a_fragment_and_place_its_children_in_different_parents() {
            let doc = hb!(doc, hb!(h, "Head"), hb!(b, hb!(h, "One"), hb!(p, "Two")));
            let slice = doc.slice(7, 17).unwrap();
            assert_eq!(
                replaced(&doc, 0, doc.content().size(), &slice).doc,
                hb!(doc, hb!(h, "One"), hb!(b, hb!(p, "Two"))).node
            );
        }

        #[test]
        fn will_insert_filler_nodes_before_a_node_when_necessary() {
            let doc = hb!(doc, hb!(h, "Head"), hb!(b, hb!(p, "One")));
            let slice = doc.slice(6, doc.content().size()).unwrap();
            assert_eq!(
                replaced(&doc, 0, doc.content().size(), &slice).doc,
                hb!(doc, hb!(h), hb!(b, hb!(p, "One"))).node
            );
        }

        #[test]
        fn doesnt_fail_when_moving_text_would_solve_an_unsatisfied_content_constraint() {
            let s = titled();
            let item = |text: &'static str| build!(s, list_item, build!(s, paragraph, text));
            let list = build!(s, bullet_list, item("one"), item("two"));
            let doc = build!(s, doc, build!(s, title, "hi"));
            assert!(!replaced(&doc, 1, 1, &list.slice(2, 12).unwrap()).steps.is_empty());
        }

        #[test]
        fn doesnt_fail_when_pasting_a_half_open_slice_with_a_title_and_a_code_block_into_an_empty_title()
         {
            let s = titled();
            let source = build!(s, doc, build!(s, title, "title"), build!(s, code_block, "two"));
            let slice = source.slice(1, source.content().size()).unwrap();
            let doc = build!(s, doc, build!(s, title));
            assert!(!replaced(&doc, 1, 1, &slice).steps.is_empty());
        }

        #[test]
        fn doesnt_fail_when_pasting_a_half_open_slice_with_a_heading_and_a_code_block_into_an_empty_title()
         {
            let s = titled();
            let source =
                build!(s, doc, build!(s, heading, "heading"), build!(s, code_block, "code"));
            let slice = source.slice(1, source.content().size()).unwrap();
            let doc = build!(s, doc, build!(s, title));
            assert!(!replaced(&doc, 1, 1, &slice).steps.is_empty());
        }

        #[test]
        fn can_handle_replacing_in_nodes_with_fixed_content() {
            let schema = spec(
                r#"{
                  "nodes": {
                    "doc": { "content": "block+" },
                    "a": { "content": "inline*" },
                    "b": { "content": "inline*" },
                    "block": { "content": "a b" },
                    "text": { "group": "inline" }
                  }
                }"#,
            );
            let s = Builders::new(schema, &[]);
            let doc = build!(s, doc, build!(s, block, build!(s, a, "aa"), build!(s, b, "bb")));
            let (from, to) = (3, doc.content().size());
            assert_eq!(replaced(&doc, from, to, &doc.slice(from, to).unwrap()).doc, doc.node);
        }

        #[test]
        fn keeps_isolating_nodes_together() {
            let nodes =
                r#"{ "iso": { "group": "block", "content": "block+", "isolating": true } }"#;
            let s = Builders::new(schema_with(nodes, false, false), &[]);
            let doc = build!(s, doc, build!(s, paragraph, "one"));
            let iso = build!(s, iso, build!(s, paragraph, "two"));
            let slice = |open_end| Slice::new(iso.node.clone().into(), 2, open_end);
            let (o, e) = (build!(s, paragraph, "o"), build!(s, paragraph, "e"));
            let expected = build!(s, doc, o, iso.clone(), e);
            assert_eq!(replaced(&doc, 2, 3, &slice(0)).doc, expected.node);
            let joined = build!(s, doc, build!(s, paragraph, "otwoe"));
            assert_eq!(replaced(&doc, 2, 3, &slice(2)).doc, joined.node);
        }

        #[test]
        fn wont_try_to_open_a_leaf_node() {
            let schema = spec(
                r#"{
                  "nodes": {
                    "doc": { "content": "block" },
                    "paragraph": { "content": "inline*", "group": "block" },
                    "text": { "group": "inline" }
                  }
                }"#,
            );
            let s = Builders::new(schema, &[]);
            let doc = build!(s, doc, build!(s, paragraph));
            let nodes = vec![build!(s, paragraph).node, schema.text("xy", None).unwrap()];
            let tr = replaced(&doc, 1, 1, &Slice::new(nodes.into(), 0, 0));
            assert_eq!(tr.doc, *tr.before());
        }

        #[test]
        fn can_extend_the_fitting_frontier_with_nodes_open_at_both_sides() {
            let schema = spec(
                r#"{
                  "nodes": {
                    "doc": { "content": "header+" },
                    "header": { "content": "title summary?" },
                    "title": { "content": "inline*" },
                    "summary": { "content": "inline*" },
                    "text": { "group": "inline" }
                  }
                }"#,
            );
            let s = Builders::new(schema, &[]);
            let header = build!(s, header, build!(s, title), build!(s, summary));
            let doc = build!(s, doc, header.clone());
            let tr = replaced(&doc, 4, 4, &doc.slice_with(2, 4, true).unwrap());
            assert_eq!(tr.doc, build!(s, doc, header.clone(), header).node);
        }
    }

    mod replacerange {
        use super::*;
        fn repl(doc: Built, source: Built, expect: Built) {
            let slice = source.slice_with(source.tag("a"), source.tag("b"), true).unwrap();
            changes(&doc, &expect, |tr| {
                tr.replace_range(doc.tag("a"), b_or_a(&doc), &slice).unwrap();
            });
        }

        #[test]
        fn replaces_inline_content() {
            repl(doc!(p!("foo<a>b<b>ar")), p!("<a>xx<b>"), doc!(p!("foo<a>xx<b>ar")));
        }

        #[test]
        fn replaces_an_empty_paragraph_with_a_heading() {
            repl(doc!(p!("<a>")), doc!(h1!("<a>text<b>")), doc!(h1!("text")));
        }

        #[test]
        fn replaces_a_fully_selected_paragraph_with_a_heading() {
            repl(doc!(p!("<a>abc<b>")), doc!(h1!("<a>text<b>")), doc!(h1!("text")));
        }

        #[test]
        fn recreates_a_list_when_overwriting_a_paragraph() {
            repl(doc!(p!("<a>")), doc!(ul!(li!(p!("<a>foobar<b>")))), doc!(ul!(li!(p!("foobar")))));
        }

        #[test]
        fn drops_context_when_it_doesnt_fit() {
            repl(
                doc!(ul!(li!(p!("<a>")), li!(p!("b")))),
                doc!(h1!("<a>h<b>")),
                doc!(ul!(li!(p!("h<a>")), li!(p!("b")))),
            );
        }

        #[test]
        fn can_replace_a_node_when_endpoints_are_in_different_children() {
            repl(
                doc!(p!("a"), ul!(li!(p!("<a>b")), li!(p!("c"), blockquote!(p!("d<b>")))), p!("e")),
                doc!(h1!("<a>x<b>")),
                doc!(p!("a"), h1!("x"), p!("e")),
            );
        }

        #[test]
        fn keeps_defining_context_when_inserting_at_the_start_of_a_textblock() {
            repl(
                doc!(p!("<a>foo")),
                doc!(ul!(li!(p!("<a>one")), li!(p!("two<b>")))),
                doc!(ul!(li!(p!("one")), li!(p!("twofoo")))),
            );
        }

        #[test]
        fn keeps_defining_context_when_it_doesnt_matches_the_parent_markup() {
            let nodes = r##"{
              "blockquote": {
                "defining": false,
                "definingForContent": true,
                "definingAsContext": false,
                "attrs": { "color": { "default": "black" } }
              }
            }"##;
            let color = |color: &str| attrs! { color: color };
            let s = Builders::new(
                schema_with(nodes, true, true),
                &[
                    ("b1", "blockquote", color("#100")),
                    ("b2", "blockquote", color("#200")),
                    ("b3", "blockquote", color("#300")),
                    ("b4", "blockquote", color("#400")),
                    ("b5", "blockquote", color("#500")),
                    ("b6", "blockquote", color("#600")),
                    ("p", "paragraph", Value::object([])),
                ],
            );
            macro_rules! s {
                ($($part:tt)*) => { build!(s, $($part)*) };
            }
            let source = || s!(doc, s!(b1, s!(p, "<a>b1")), s!(b2, s!(p, "b2<b>")));
            let (b3, b5, b6) = (s!(b3, s!(p, "b3")), s!(p, "b5"), s!(p, "b6"));
            let empty = s!(b4, s!(p, "<a>"));
            let filled = (s!(b1, s!(p, "b1")), s!(b2, s!(p, "b2")));

            let before = s!(doc, b3.clone(), empty.clone());
            let expect = s!(doc, b3.clone(), filled.0.clone(), filled.1.clone());
            repl(before, source(), expect);

            let before2 = s!(b5, b5.clone(), b3.clone(), empty);
            let expect2 = s!(b5, b5, b3, filled.0, filled.1);
            repl(s!(doc, before2.clone()), source(), s!(doc, expect2.clone()));

            let before3 = s!(doc, s!(b6, b6.clone(), before2));
            repl(before3, source(), s!(doc, s!(b6, b6, expect2)));
        }

        #[test]
        fn drops_defining_context_when_it_matches_the_parent_structure() {
            repl(
                doc!(blockquote!(p!("<a>"))),
                doc!(blockquote!(p!("<a>one<b>"))),
                doc!(blockquote!(p!("one"))),
            );
        }

        #[test]
        fn drops_defining_context_when_it_matches_the_parent_structure_in_a_nested_context() {
            repl(
                doc!(ul!(li!(p!("list1"), blockquote!(p!("<a>"))))),
                doc!(blockquote!(p!("<a>one<b>"))),
                doc!(ul!(li!(p!("list1"), blockquote!(p!("one"))))),
            );
        }

        #[test]
        fn drops_defining_context_when_it_matches_the_parent_structure_in_a_deep_nested_context() {
            repl(
                doc!(ul!(li!(p!("list1"), ul!(li!(p!("list2"), blockquote!(p!("<a>"))))))),
                doc!(blockquote!(p!("<a>one<b>"))),
                doc!(ul!(li!(p!("list1"), ul!(li!(p!("list2"), blockquote!(p!("one"))))))),
            );
        }

        #[test]
        fn closes_open_nodes_at_the_start() {
            repl(
                doc!("<a>", p!("abc"), "<b>"),
                doc!(ul!(li!("<a>")), p!("def"), "<b>"),
                doc!(ul!(li!(p!())), p!("def")),
            );
        }
    }

    mod replacerangewith {
        use super::*;
        fn repl(doc: Built, node: Built, expect: Built) {
            changes(&doc, &expect, |tr| {
                tr.replace_range_with(doc.tag("a"), b_or_a(&doc), node.node).unwrap();
            });
        }

        #[test]
        fn can_insert_an_inline_node() {
            repl(doc!(p!("fo<a>o")), img!(), doc!(p!("fo", img!(), "<a>o")));
        }

        #[test]
        fn can_replace_content_with_an_inline_node() {
            repl(doc!(p!("<a>fo<b>o")), img!(), doc!(p!("<a>", img!(), "o")));
        }

        #[test]
        fn can_replace_a_block_node_with_an_inline_node() {
            repl(doc!("<a>", blockquote!(p!("a")), "<b>"), img!(), doc!(p!(img!())));
        }

        #[test]
        fn can_replace_a_block_node_with_a_block_node() {
            repl(doc!("<a>", blockquote!(p!("a")), "<b>"), hr!(), doc!(hr!()));
        }

        #[test]
        fn can_insert_a_block_quote_in_the_middle_of_text() {
            repl(doc!(p!("foo<a>bar")), hr!(), doc!(p!("foo"), hr!(), p!("bar")));
        }

        #[test]
        fn can_replace_empty_parents_with_a_block_node() {
            repl(doc!(blockquote!(p!("<a>"))), hr!(), doc!(blockquote!(hr!())));
        }

        #[test]
        fn can_move_an_inserted_block_forward_out_of_parent_nodes() {
            repl(doc!(h1!("foo<a>")), hr!(), doc!(h1!("foo"), hr!()));
        }

        #[test]
        fn can_move_an_inserted_block_backward_out_of_parent_nodes() {
            repl(
                doc!(p!("a"), blockquote!(p!("<a>b"))),
                hr!(),
                doc!(p!("a"), blockquote!(hr!(), p!("b"))),
            );
        }
    }

    mod deleterange {
        use super::*;
        fn del(doc: Built, expect: Built) {
            changes(&doc, &expect, |tr| {
                tr.delete_range(doc.tag("a"), b_or_a(&doc)).unwrap();
            });
        }

        #[test]
        fn deletes_the_given_range() {
            del(doc!(p!("fo<a>o"), p!("b<b>ar")), doc!(p!("fo<a><b>ar")));
        }

        #[test]
        fn deletes_empty_parent_nodes() {
            del(
                doc!(blockquote!(ul!(li!("<a>", p!("foo"), "<b>")), p!("x"))),
                doc!(blockquote!("<a><b>", p!("x"))),
            );
        }

        #[test]
        fn doesnt_delete_parent_nodes_that_can_be_empty() {
            del(doc!(p!("<a>foo<b>")), doc!(p!("<a><b>")));
        }

        #[test]
        fn is_okay_with_deleting_empty_ranges() {
            del(doc!(p!("<a><b>")), doc!(p!("<a><b>")));
        }

        #[test]
        fn will_delete_a_whole_covered_node_even_if_selection_ends_are_in_different_nodes() {
            del(doc!(ul!(li!(p!("<a>foo")), li!(p!("bar<b>"))), p!("hi")), doc!(p!("hi")));
        }

        #[test]
        fn leaves_wrapping_textblock_when_deleting_all_text_in_it() {
            del(doc!(p!("a"), p!("<a>b<b>")), doc!(p!("a"), p!()));
        }

        #[test]
        fn expands_to_cover_the_whole_parent_node() {
            del(
                doc!(p!("a"), blockquote!(blockquote!(p!("<a>foo")), p!("bar<b>")), p!("b")),
                doc!(p!("a"), p!("b")),
            );
        }

        #[test]
        fn expands_to_cover_the_whole_document() {
            del(doc!(h1!("<a>foo"), p!("bar"), blockquote!(p!("baz<b>"))), doc!(p!()));
        }

        #[test]
        fn doesnt_expand_beyond_same_depth_textblocks() {
            del(doc!(h1!("<a>foo"), p!("bar"), p!("baz<b>")), doc!(h1!()));
        }

        #[test]
        fn deletes_the_open_token_when_deleting_from_start_to_past_end_of_block() {
            del(doc!(h1!("<a>foo"), p!("b<b>ar")), doc!(p!("ar")));
        }

        #[test]
        fn doesnt_delete_the_open_token_when_the_range_end_is_at_end_of_its_own_block() {
            del(
                doc!(p!("one"), h1!("<a>two"), blockquote!(p!("three<b>")), p!("four")),
                doc!(p!("one"), h1!(), p!("four")),
            );
        }

        #[test]
        fn doesnt_break_text_joining_by_inappropriate_expansion() {
            del(doc!(ol!(li!(p!("<a>One"), ol!(li!(p!("Tw<b>o")))))), doc!(ol!(li!(p!("o")))));
        }

        #[test]
        fn will_delete_entire_blocks_when_deleting_from_the_start_of_one_textblock_to_another() {
            del(
                doc!(
                    blockquote!(ol!(li!(p!("a")), li!(p!("<a>b")), li!(p!("c")))),
                    p!("x"),
                    p!("<b>y")
                ),
                doc!(blockquote!(ol!(li!(p!("a")))), p!("y")),
            );
        }
    }

    mod addnodemark {
        use super::*;
        fn add(doc: Built, mark: Mark, expect: Built) {
            changes(&doc, &expect, |tr| tr.add_node_mark(doc.tag("a"), &mark).unwrap());
        }

        #[test]
        fn adds_a_mark() {
            add(doc!(p!("<a>", img!())), mark("em"), doc!(p!("<a>", em!(img!()))));
        }

        #[test]
        fn doesnt_duplicate_a_mark() {
            add(doc!(p!("<a>", em!(img!()))), mark("em"), doc!(p!("<a>", em!(img!()))));
        }

        #[test]
        fn replaces_a_mark() {
            add(
                doc!(p!("<a>", a!(img!()))),
                mark_with("link", attrs! { href: "x" }),
                doc!(p!("<a>", a!(attrs! { href: "x" }, img!()))),
            );
        }
    }

    mod removenodemark {
        use super::*;
        fn rm(doc: Built, mark: Mark, expect: Built) {
            changes(&doc, &expect, |tr| {
                tr.remove_node_mark(doc.tag("a"), MarkSelector::Mark(&mark)).unwrap();
            });
        }

        #[test]
        fn removes_a_mark() {
            rm(doc!(p!("<a>", em!(img!()))), mark("em"), doc!(p!("<a>", img!())));
        }

        #[test]
        fn doesnt_do_anything_when_there_is_no_mark() {
            rm(doc!(p!("<a>", img!())), mark("em"), doc!(p!("<a>", img!())));
        }

        #[test]
        fn can_remove_a_mark_from_multiple_marks() {
            rm(doc!(p!("<a>", em!(a!(img!())))), mark("em"), doc!(p!("<a>", a!(img!()))));
        }

        #[test]
        fn can_remove_multiple_instances_of_a_mark_type() {
            let schema = spec(
                r#"{
                  "nodes": {
                    "doc": { "content": "p+", "marks": "comment" },
                    "p": { "content": "text*" },
                    "text": {}
                  },
                  "marks": { "comment": { "excludes": "", "attrs": { "id": {} } } }
                }"#,
            );
            let s = Builders::new(schema, &[]);
            let p = build!(s, p, "abc");
            let marks = vec![comment(schema, 1), comment(schema, 2)];
            let doc = build!(s, doc, p.mark(marks.into()));
            changes(&doc, &build!(s, doc, p), |tr| {
                let comments = schema.mark_type("comment").unwrap();
                tr.remove_node_mark(0, MarkSelector::Type(comments)).unwrap();
            });
        }
    }

    mod setnodeattribute {
        use super::*;
        fn set(doc: Built, attr: &str, value: i64, expect: Built) {
            changes(&doc, &expect, |tr| {
                tr.set_node_attribute(doc.tag("a"), attr, value).unwrap();
            });
        }

        #[test]
        fn sets_an_attribute() {
            set(doc!("<a>", h1!("a")), "level", 2, doc!("<a>", h2!("a")));
        }
    }

    mod setdocattribute {
        use super::*;

        #[test]
        fn sets_an_attribute() {
            let schema = spec(
                r#"{
                  "nodes": {
                    "doc": { "content": "text*", "attrs": { "meta": { "default": null } } },
                    "text": {}
                  }
                }"#,
            );
            let s = Builders::new(schema, &[]);
            changes(&build!(s, doc), &build!(s, doc, attrs! { meta: "hello" }), |tr| {
                tr.set_doc_attribute("meta", "hello").unwrap();
            });
        }
    }

    mod changedrange {
        use super::*;
        fn r(tr: &Transform) -> Option<String> {
            tr.changed_range().map(|(from, to)| format!("{from}-{to}"))
        }

        #[test]
        fn returns_null_when_there_are_no_changes() {
            let mut tr = Transform::new(doc!(p!("hello")).node);
            assert_eq!(r(&tr), None);
            tr.add_mark(1, 3, &mark("strong")).unwrap();
            assert_eq!(r(&tr), None);
        }

        #[test]
        fn returns_a_range_when_something_changed() {
            let mut tr = Transform::new(doc!(p!("ab")).node);
            tr.insert(3, plain("c")).unwrap();
            assert_eq!(r(&tr).as_deref(), Some("3-4"));
        }

        #[test]
        fn can_handle_multiple_steps_that_affect_each_others_position() {
            let mut tr = Transform::new(doc!(p!("ab")).node);
            tr.insert(3, plain("c")).unwrap();
            tr.insert(2, plain("d")).unwrap();
            tr.insert(1, plain("e")).unwrap();
            assert_eq!(r(&tr).as_deref(), Some("1-6"));
        }

        #[test]
        fn properly_adjusts_for_deletions_before_an_earlier_step() {
            let mut tr = Transform::new(doc!(p!("abcde")).node);
            tr.insert(6, plain("f")).unwrap();
            tr.delete(1, 4).unwrap();
            assert_eq!(r(&tr).as_deref(), Some("1-4"));
        }
    }

    #[test]
    fn drops_steps_that_produce_invalid_content() {
        let schema = spec(
            r#"{
              "nodes": {
                "doc": { "content": "block+" },
                "paragraph": { "group": "block", "content": "inline*" },
                "heading": { "group": "block", "content": "text*" },
                "special": { "group": "inline", "inline": true },
                "text": { "group": "inline" }
              }
            }"#,
        );
        let s = Builders::new(schema, &[]);
        let doc = build!(s, doc, build!(s, paragraph, "abc")).node;
        let mut tr1 = Transform::new(doc.clone());
        tr1.insert(2, build!(s, special).node).unwrap();
        let mut tr2 = Transform::new(doc);
        let heading = schema.node_type("heading").unwrap();
        tr2.set_block_type(1, 4, heading, BlockAttrs::Same(&Value::Null)).unwrap();
        let result = tr2.maybe_step(tr1.steps[0].map(&tr2.mapping).unwrap()).unwrap();
        assert!(result.failed().is_some());
        assert_eq!(tr2.steps.len(), 1);
    }
}
