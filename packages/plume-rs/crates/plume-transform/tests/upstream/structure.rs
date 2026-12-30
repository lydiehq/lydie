use std::sync::LazyLock;

use plume_model::testing::json;
use plume_model::{Node, NodeRange, NodeType, Schema, Slice, Value};
use plume_transform::{Transform, Wrapper, can_split, find_wrapping, lift_target};

static SCHEMA: LazyLock<Schema> = LazyLock::new(|| {
    Schema::new(&json(
        r#"{
          "nodes": {
            "doc": { "content": "head? block* sect* closing?" },
            "para": { "content": "text*", "group": "block" },
            "head": { "content": "text*", "marks": "" },
            "figure": { "content": "caption figureimage", "group": "block" },
            "quote": { "content": "block+", "group": "block" },
            "figureimage": {},
            "caption": { "content": "text*", "marks": "" },
            "sect": { "content": "head block* sect*" },
            "closing": { "content": "text*" },
            "text": { "group": "inline" },
            "fixed": { "content": "head para closing", "group": "block" }
          },
          "marks": { "em": {} }
        }"#,
    ))
    .unwrap()
});

fn node_type(name: &str) -> NodeType {
    SCHEMA.node_type(name).unwrap()
}

macro_rules! n {
    ($name:expr $(, $child:expr)* $(,)?) => {
        node_type($name).create(&Value::Null, Some(vec![$($child),*].into()), None).unwrap()
    };
}

fn t(text: &str) -> Node {
    SCHEMA.text(text, None).unwrap()
}

static DOC: LazyLock<Node> = LazyLock::new(|| {
    n!(
        "doc",
        n!("head", t("Head")),
        n!("para", t("Intro")),
        n!(
            "sect",
            n!("head", t("Section head")),
            n!(
                "sect",
                n!("head", t("Subsection head")),
                n!("para", t("Subtext")),
                n!("figure", n!("caption", t("Figure caption")), n!("figureimage")),
                n!("quote", n!("para", t("!"))),
            ),
        ),
        n!("sect", n!("head", t("S2")), n!("para", t("Yes"))),
        n!("closing", t("fin")),
    )
});

fn range(doc: &Node, pos: i64, end: i64) -> Option<NodeRange> {
    doc.resolve(pos).unwrap().block_range(&doc.resolve(end).unwrap())
}

mod cansplit {
    use super::*;
    fn can(pos: i64, depth: i64, after: Option<&str>) -> bool {
        let after = after.map(|name| [Some(Wrapper::new(node_type(name)))]);
        can_split(&DOC, pos, depth, after.as_ref().map(|after| &after[..])).unwrap()
    }

    fn yes(pos: i64, depth: i64, after: Option<&str>) {
        assert!(can(pos, depth, after));
    }

    fn no(pos: i64, depth: i64, after: Option<&str>) {
        assert!(!can(pos, depth, after));
    }

    #[test]
    fn cant_at_start() {
        no(0, 1, None);
    }

    #[test]
    fn cant_in_head() {
        no(3, 1, None);
    }

    #[test]
    fn can_by_making_head_a_para() {
        yes(3, 1, Some("para"));
    }

    #[test]
    fn cant_on_top_level() {
        no(6, 1, None);
    }

    #[test]
    fn can_in_regular_para() {
        yes(8, 1, None);
    }

    #[test]
    fn cant_at_start_of_section() {
        no(14, 1, None);
    }

    #[test]
    fn cant_in_section_head() {
        no(17, 1, None);
    }

    #[test]
    fn can_if_also_splitting_the_section() {
        yes(17, 2, None);
    }

    #[test]
    fn can_if_making_the_remaining_head_a_para() {
        yes(18, 1, Some("para"));
    }

    #[test]
    fn cant_after_the_section_head() {
        no(46, 1, None);
    }

    #[test]
    fn can_in_the_first_section_para() {
        yes(48, 1, None);
    }

    #[test]
    fn cant_in_the_figure_caption() {
        no(60, 1, None);
    }

    #[test]
    fn cant_if_it_also_splits_the_figure() {
        no(62, 2, None);
    }

    #[test]
    fn cant_after_the_figure_caption() {
        no(72, 1, None);
    }

    #[test]
    fn can_in_the_first_para_in_a_quote() {
        yes(76, 1, None);
    }

    #[test]
    fn can_if_it_also_splits_the_quote() {
        yes(77, 2, None);
    }

    #[test]
    fn cant_at_the_end_of_the_document() {
        no(97, 1, None);
    }

    #[test]
    fn doesnt_return_true_when_the_split_off_content_doesnt_fit_in_the_given_node_type() {
        // Upstream puts "heading" before a "title" that is not there; the nodes that matter are
        // the ones after it.
        let mut spec = plume_model::Object::clone(SCHEMA.spec().get("nodes").as_object().unwrap());
        for (name, content) in [
            ("heading", "text*"),
            ("title", "text*"),
            ("chapter", "title scene+"),
            ("scene", "para+"),
            ("doc", "chapter+"),
        ] {
            spec.set(name.into(), Value::object([("content", content.into())]));
        }
        let nodes = Value::Object(spec.into());
        let s = Schema::new(&Value::object([("nodes", nodes)])).unwrap();
        let node = |name: &str, content: Vec<Node>| {
            s.node(name, &Value::Null, Some(content.into()), None).unwrap()
        };
        let text = |text: &str| s.text(text, None).unwrap();
        let scene = node("scene", vec![node("para", vec![text("scene")])]);
        let chapter = node("chapter", vec![node("title", vec![text("title")]), scene]);
        let after = [Some(Wrapper::new(s.node_type("scene").unwrap()))];
        assert!(!can_split(&node("doc", vec![chapter]), 4, 1, Some(&after)).unwrap());
    }
}

mod lifttarget {
    use super::*;
    fn target(doc: &Node, pos: i64, end: i64) -> Option<i64> {
        range(doc, pos, end).and_then(|range| lift_target(&range).unwrap())
    }

    fn yes(pos: i64) {
        assert!(target(&DOC, pos, pos).is_some_and(|depth| depth > 0));
    }

    fn no(pos: i64) {
        assert!(target(&DOC, pos, pos).is_none_or(|depth| depth == 0));
    }

    #[test]
    fn cant_at_the_start_of_the_doc() {
        no(0);
    }

    #[test]
    fn cant_in_the_heading() {
        no(3);
    }

    #[test]
    fn cant_in_a_subsection_para() {
        no(52);
    }

    #[test]
    fn cant_in_a_figure_caption() {
        no(70);
    }

    #[test]
    fn can_from_a_quote() {
        yes(76);
    }

    #[test]
    fn cant_in_a_section_head() {
        no(86);
    }

    #[test]
    fn notices_unliftable_content_after_or_before() {
        let s = Schema::new(&json(
            r#"{
              "nodes": {
                "doc": { "content": "section+" },
                "section": { "content": "heading? p+" },
                "heading": { "content": "p+" },
                "p": { "content": "text*" },
                "text": { "inline": true }
              }
            }"#,
        ))
        .unwrap();
        let node = |name: &str, content: Vec<Node>| {
            s.node(name, &Value::Null, Some(content.into()), None).unwrap()
        };
        let p = node("p", vec![s.text("A", None).unwrap()]);
        let heading = node("heading", vec![p.clone(), p.clone(), p.clone()]);
        let d = node("doc", vec![node("section", vec![heading, p])]);
        assert_eq!(target(&d, 3, 3), None);
        assert_eq!(target(&d, 6, 6), None);
        assert_eq!(target(&d, 3, 6), None);
        assert_eq!(target(&d, 9, 9), Some(1));
    }
}

mod findwrapping {
    use super::*;
    fn can(pos: i64, end: i64, name: &str) -> bool {
        range(&DOC, pos, end).is_some_and(|range| {
            find_wrapping(&range, node_type(name), &Value::Null).unwrap().is_some()
        })
    }

    fn yes(pos: i64, end: i64, name: &str) {
        assert!(can(pos, end, name));
    }

    fn no(pos: i64, end: i64, name: &str) {
        assert!(!can(pos, end, name));
    }

    #[test]
    fn can_wrap_the_whole_doc_in_a_section() {
        yes(0, 92, "sect");
    }

    #[test]
    fn cant_wrap_a_head_before_a_para_in_a_section() {
        no(4, 4, "sect");
    }

    #[test]
    fn can_wrap_a_top_paragraph_in_a_quote() {
        yes(8, 8, "quote");
    }

    #[test]
    fn cant_wrap_a_section_head_in_a_quote() {
        no(18, 18, "quote");
    }

    #[test]
    fn can_wrap_a_figure_in_a_quote() {
        yes(55, 74, "quote");
    }

    #[test]
    fn cant_wrap_a_head_in_a_figure() {
        no(90, 90, "figure");
    }
}

mod transform_ {
    use super::*;
    mod replace {
        use super::*;
        fn repl(
            doc: Node,
            from: i64,
            to: i64,
            content: Option<Node>,
            open: [i64; 2],
            result: Node,
        ) {
            let slice = content.map_or_else(Slice::empty, |content| {
                Slice::new(content.content().clone(), open[0], open[1])
            });
            let mut tr = Transform::new(doc);
            tr.replace(from, to, &slice).unwrap();
            assert_eq!(tr.doc, result);
        }

        #[test]
        fn automatically_adds_a_heading_to_a_section() {
            repl(
                n!("doc", n!("sect", n!("head", t("foo")), n!("para", t("bar")))),
                6,
                6,
                Some(n!("doc", n!("sect"), n!("sect"))),
                [1, 1],
                n!(
                    "doc",
                    n!("sect", n!("head", t("foo"))),
                    n!("sect", n!("head"), n!("para", t("bar")))
                ),
            );
        }

        #[test]
        fn suppresses_impossible_inputs() {
            repl(
                n!("doc", n!("para", t("a")), n!("para", t("b"))),
                3,
                3,
                Some(n!("doc", n!("closing", t(".")))),
                [0, 0],
                n!("doc", n!("para", t("a")), n!("para", t("b"))),
            );
        }

        #[test]
        fn adds_necessary_nodes_to_the_left() {
            repl(
                n!("doc", n!("sect", n!("head", t("foo")), n!("para", t("bar")))),
                1,
                3,
                Some(n!("doc", n!("sect"), n!("sect", n!("head", t("hi"))))),
                [1, 2],
                n!(
                    "doc",
                    n!("sect", n!("head")),
                    n!("sect", n!("head", t("hioo")), n!("para", t("bar")))
                ),
            );
        }

        #[test]
        fn adds_a_caption_to_a_figure() {
            repl(
                n!("doc"),
                0,
                0,
                Some(n!("doc", n!("figure", n!("figureimage")))),
                [1, 0],
                n!("doc", n!("figure", n!("caption"), n!("figureimage"))),
            );
        }

        #[test]
        fn adds_an_image_to_a_figure() {
            repl(
                n!("doc"),
                0,
                0,
                Some(n!("doc", n!("figure", n!("caption")))),
                [0, 1],
                n!("doc", n!("figure", n!("caption"), n!("figureimage"))),
            );
        }

        #[test]
        fn can_join_figures() {
            repl(
                n!(
                    "doc",
                    n!("figure", n!("caption"), n!("figureimage")),
                    n!("figure", n!("caption"), n!("figureimage"))
                ),
                3,
                8,
                None,
                [0, 0],
                n!("doc", n!("figure", n!("caption"), n!("figureimage"))),
            );
        }

        #[test]
        fn adds_necessary_nodes_to_a_parent_node() {
            repl(
                n!("doc", n!("sect", n!("head"), n!("figure", n!("caption"), n!("figureimage")))),
                7,
                9,
                Some(n!("doc", n!("para", t("hi")))),
                [0, 0],
                n!(
                    "doc",
                    n!(
                        "sect",
                        n!("head"),
                        n!("figure", n!("caption"), n!("figureimage")),
                        n!("para", t("hi"))
                    )
                ),
            );
        }
    }
}
