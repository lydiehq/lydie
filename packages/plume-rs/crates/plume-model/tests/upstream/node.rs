use std::sync::{Arc, LazyLock};

use plume_model::testing::*;
use plume_model::{
    Fragment, Hooks, LeafText, Node, Result, Schema, Value, a, attrs, blockquote, br, code, doc,
    em, hr, img, li, p, strong, ul,
};

static CUSTOM: LazyLock<Schema> = LazyLock::new(|| {
    let spec = json(
        r#"{
          "nodes": {
            "doc": { "content": "paragraph+" },
            "paragraph": { "content": "(text|contact)*" },
            "text": {},
            "contact": { "inline": true, "attrs": { "name": {}, "email": {} } },
            "hard_break": {}
          }
        }"#,
    );
    let mut hooks = Hooks::default();
    let contact = |node: &Node| {
        let text = |name| String::from_utf16_lossy(node.attr(name).as_str().unwrap());
        format!("{} <{}>", text("name"), text("email")).encode_utf16().collect()
    };
    hooks.leaf_text.insert("contact".into(), Arc::new(contact));
    hooks.debug.insert("text".into(), Arc::new(|_| "custom_text".into()));
    hooks.debug.insert("hard_break".into(), Arc::new(|_| "custom_hard_break".into()));
    Schema::with_hooks(&spec, &hooks).unwrap()
});

fn custom(name: &str, attrs: Value, content: Vec<Node>) -> Node {
    CUSTOM.node(name, &attrs, Some(content.into()), None).unwrap()
}

fn units(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

fn text(units: Vec<u16>) -> String {
    String::from_utf16(&units).unwrap()
}

fn throws<T>(result: Result<T>, message: &str) {
    let error = result.err().unwrap();
    assert!(error.message().contains(message), "{error}");
}

mod node_ {
    use super::*;

    mod create {
        use super::*;

        #[test]
        fn checks_attributes_on_node_creation() {
            let heading = schema().node_type("heading").unwrap();
            throws(
                heading.create(&attrs! { level: "huh" }, None, None),
                "Expected value of type number",
            );
        }
    }

    mod tostring {
        use super::*;

        #[test]
        fn nests() {
            assert_eq!(
                text(doc!(ul!(li!(p!("hey"), p!()), li!(p!("foo")))).debug_text()),
                r#"doc(bullet_list(list_item(paragraph("hey"), paragraph), list_item(paragraph("foo"))))"#
            );
        }

        #[test]
        fn shows_inline_children() {
            assert_eq!(
                text(doc!(p!("foo", img!(), br!(), "bar")).debug_text()),
                r#"doc(paragraph("foo", image, hard_break, "bar"))"#
            );
        }

        #[test]
        fn shows_marks() {
            assert_eq!(
                text(doc!(p!("foo", em!("bar", strong!("quux")), code!("baz"))).debug_text()),
                r#"doc(paragraph("foo", em("bar"), em(strong("quux")), code("baz")))"#
            );
        }

        #[test]
        fn should_have_the_default_tostring_method_text() {
            let node = schema().text("hello", None).unwrap();
            assert_eq!(text(node.debug_text()), "\"hello\"");
        }

        #[test]
        fn should_have_the_default_tostring_method_br() {
            assert_eq!(text(br!().debug_text()), "hard_break");
        }

        #[test]
        fn should_be_able_to_redefine_it_from_nodespec_by_specifying_todebugstring_method() {
            assert_eq!(text(CUSTOM.text("hello", None).unwrap().debug_text()), "custom_text");
        }

        #[test]
        fn should_be_respected_by_fragment() {
            let nodes = vec![
                CUSTOM.text("hello", None).unwrap(),
                custom("hard_break", Value::Null, vec![]),
                CUSTOM.text("world", None).unwrap(),
            ];
            assert_eq!(
                text(Fragment::from_nodes(nodes).debug_text()),
                "<custom_text, custom_hard_break, custom_text>"
            );
        }
    }

    mod cut {
        use super::*;

        fn cut(doc: Built, cut: Built) {
            let to = doc.maybe_tag("b").unwrap_or(doc.content().size());
            assert_eq!(doc.cut(doc.maybe_tag("a").unwrap_or(0), to).unwrap(), cut.node);
        }

        #[test]
        fn extracts_a_full_block() {
            cut(doc!(p!("foo"), "<a>", p!("bar"), "<b>", p!("baz")), doc!(p!("bar")));
        }

        #[test]
        fn cuts_text() {
            cut(doc!(p!("0"), p!("foo<a>bar<b>baz"), p!("2")), doc!(p!("bar")));
        }

        #[test]
        fn cuts_deeply() {
            cut(
                doc!(blockquote!(
                    ul!(li!(p!("a"), p!("b<a>c")), li!(p!("d")), "<b>", li!(p!("e"))),
                    p!("3")
                )),
                doc!(blockquote!(ul!(li!(p!("c")), li!(p!("d"))))),
            );
        }

        #[test]
        fn works_from_the_left() {
            cut(doc!(blockquote!(p!("foo<b>bar"))), doc!(blockquote!(p!("foo"))));
        }

        #[test]
        fn works_to_the_right() {
            cut(doc!(blockquote!(p!("foo<a>bar"))), doc!(blockquote!(p!("bar"))));
        }

        #[test]
        fn preserves_marks() {
            cut(
                doc!(p!(
                    "foo",
                    em!("ba<a>r", img!(), strong!("baz"), br!()),
                    "qu<b>ux",
                    code!("xyz")
                )),
                doc!(p!(em!("r", img!(), strong!("baz"), br!()), "qu")),
            );
        }
    }

    mod between {
        use super::*;

        fn between(doc: Built, nodes: &[&str]) {
            let mut seen = Vec::new();
            doc.nodes_between(doc.tag("a"), doc.tag("b"), |node, pos, _, _| {
                seen.push(match node.text() {
                    Some(own) => own.to_string_lossy(),
                    None => {
                        assert!(doc.node_at(pos).unwrap().unwrap().ptr_eq(node));
                        node.node_type().name_str().into()
                    }
                });
                true
            })
            .unwrap();
            assert_eq!(seen, nodes);
        }

        #[test]
        fn iterates_over_text() {
            between(doc!(p!("foo<a>bar<b>baz")), &["paragraph", "foobarbaz"]);
        }

        #[test]
        fn descends_multiple_levels() {
            between(
                doc!(blockquote!(ul!(li!(p!("f<a>oo")), p!("b"), "<b>"), p!("c"))),
                &["blockquote", "bullet_list", "list_item", "paragraph", "foo", "paragraph", "b"],
            );
        }

        #[test]
        fn iterates_over_inline_nodes() {
            between(
                doc!(p!(
                    em!("x"),
                    "f<a>oo",
                    em!("bar", img!(), strong!("baz"), br!()),
                    "quux",
                    code!("xy<b>z")
                )),
                &["paragraph", "foo", "bar", "image", "baz", "hard_break", "quux", "xyz"],
            );
        }
    }

    mod textbetween {
        use super::*;

        fn all(doc: &Node, separator: &str, leaf_text: LeafText) -> String {
            let size = doc.content().size();
            text(doc.text_between(0, size, Some(&units(separator)), leaf_text).unwrap())
        }

        fn hello_alice() -> Node {
            let alice = attrs! { name: "Alice", email: "alice@example.com" };
            let content =
                vec![CUSTOM.text("Hello ", None).unwrap(), custom("contact", alice, vec![])];
            custom("doc", Value::Null, vec![custom("paragraph", Value::Null, content)])
        }

        #[test]
        fn works_when_passing_a_custom_function_as_leaftext() {
            let leaf_text = |node: &Node| {
                units(match node.node_type().name_str() {
                    "image" => "<image>",
                    "hard_break" => "<break>",
                    _ => "",
                })
            };
            let d = doc!(p!("foo", img!(), br!()));
            assert_eq!(all(&d, "", LeafText::From(&leaf_text)), "foo<image><break>");
        }

        #[test]
        fn works_with_leaftext() {
            assert_eq!(all(&hello_alice(), "", LeafText::Spec), "Hello Alice <alice@example.com>");
        }

        #[test]
        fn should_ignore_leaftext_when_passing_a_custom_leaftext() {
            let leaf_text = units("<anonymous>");
            assert_eq!(all(&hello_alice(), "", LeafText::Text(&leaf_text)), "Hello <anonymous>");
        }

        #[test]
        fn adds_block_separator_around_empty_paragraphs() {
            let d = doc!(p!("one"), p!(), p!("two"));
            assert_eq!(all(&d, "\n", LeafText::Spec), "one\n\ntwo");
        }

        #[test]
        fn adds_block_separator_around_leaf_nodes() {
            let d = doc!(p!("one"), hr!(), hr!(), p!("two"));
            assert_eq!(all(&d, "\n", LeafText::Text(&units("---"))), "one\n---\n---\ntwo");
        }

        #[test]
        fn doesnt_add_block_separator_around_non_rendered_leaf_nodes() {
            let d = doc!(p!("one"), hr!(), hr!(), p!("two"));
            assert_eq!(all(&d, "\n", LeafText::Spec), "one\ntwo");
        }
    }

    mod textcontent {
        use super::*;

        #[test]
        fn works_on_a_whole_doc() {
            assert_eq!(text(doc!(p!("foo")).text_content().unwrap()), "foo");
        }

        #[test]
        fn works_on_a_text_node() {
            assert_eq!(text(schema().text("foo", None).unwrap().text_content().unwrap()), "foo");
        }

        #[test]
        fn works_on_a_nested_element() {
            let d = doc!(ul!(li!(p!("hi")), li!(p!(em!("a"), "b"))));
            assert_eq!(text(d.text_content().unwrap()), "hiab");
        }
    }

    mod check {
        use super::*;

        #[test]
        fn notices_invalid_content() {
            throws(doc!(li!("x")).check(), "Invalid content for node doc");
        }

        #[test]
        fn notices_marks_in_wrong_places() {
            let paragraph = schema().node_type("paragraph").unwrap();
            let marked = paragraph.create(&Value::Null, None, Some(&[mark("em")])).unwrap();
            throws(doc!(marked).check(), "Invalid content for node doc");
        }

        #[test]
        fn notices_incorrect_sets_of_marks() {
            let twice = schema().text("a", Some(&[mark("em"), mark("em")])).unwrap();
            throws(twice.check(), "Invalid collection of marks");
        }

        #[test]
        fn notices_wrong_attribute_types() {
            let image = schema().node_type("image").unwrap();
            throws(
                image.create(&attrs! { src: true }, None, None).and_then(|image| image.check()),
                "Expected value of type string for attribute src on type image, got boolean",
            );
        }
    }

    mod from {
        use super::*;

        fn from(content: impl Into<Fragment>, expect: Built) {
            assert_eq!(expect.copy(content.into()), expect.node);
        }

        fn node(name: &str) -> Node {
            schema().node(name, &Value::Null, None, None).unwrap()
        }

        fn plain(text: &str) -> Node {
            schema().text(text, None).unwrap()
        }

        #[test]
        fn wraps_a_single_node() {
            from(node("paragraph"), doc!(p!()));
        }

        #[test]
        fn wraps_an_array() {
            from(vec![node("hard_break"), plain("foo")], p!(br!(), "foo"));
        }

        #[test]
        fn preserves_a_fragment() {
            from(doc!(p!("foo")).content().clone(), doc!(p!("foo")));
        }

        #[test]
        fn accepts_null() {
            from(Fragment::empty(), p!());
        }

        #[test]
        fn joins_adjacent_text() {
            from(vec![plain("a"), plain("b")], p!("ab"));
        }
    }

    mod tojson {
        use super::*;

        fn round_trip(doc: Built) {
            let json = json(&doc.to_json().to_json());
            assert_eq!(schema().node_from_json(&json).unwrap(), doc.node);
        }

        #[test]
        fn can_serialize_a_simple_node() {
            round_trip(doc!(p!("foo")));
        }

        #[test]
        fn can_serialize_marks() {
            round_trip(doc!(p!("foo", em!("bar", strong!("baz")), " ", a!("x"))));
        }

        #[test]
        fn can_serialize_inline_leaf_nodes() {
            round_trip(doc!(p!("foo", em!(img!(), "bar"))));
        }

        #[test]
        fn can_serialize_block_leaf_nodes() {
            round_trip(doc!(p!("a"), hr!(), p!("b"), p!()));
        }

        #[test]
        fn can_serialize_nested_nodes() {
            round_trip(doc!(
                blockquote!(ul!(li!(p!("a"), p!("b")), li!(p!(img!()))), p!("c")),
                p!("d")
            ));
        }
    }

    mod leaftext {
        use super::*;

        #[test]
        fn should_custom_the_textcontent_of_a_leaf_node() {
            let bob = attrs! { name: "Bob", email: "bob@example.com" };
            let contact = custom("contact", bob, vec![]);
            let content = vec![CUSTOM.text("Hello ", None).unwrap(), contact.clone()];
            let paragraph = custom("paragraph", Value::Null, content);
            assert_eq!(text(contact.text_content().unwrap()), "Bob <bob@example.com>");
            assert_eq!(text(paragraph.text_content().unwrap()), "Hello Bob <bob@example.com>");
        }
    }
}
