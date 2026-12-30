use plume_model::testing::*;
use plume_model::{ErrorKind, Node, Result, Slice, blockquote, doc, h1, li, p, ul};

mod node {
    use super::*;
    mod replace {
        use super::*;
        fn replaced(doc: &Built, insert: Option<Built>) -> Result<Node> {
            let slice = insert.map_or_else(Slice::empty, |insert| {
                insert.slice(insert.tag("a"), insert.tag("b")).unwrap()
            });
            doc.replace(doc.tag("a"), doc.tag("b"), &slice)
        }

        fn rpl(doc: Built, insert: impl Into<Option<Built>>, expected: Built) {
            assert_eq!(replaced(&doc, insert.into()).unwrap(), expected.node);
        }

        #[test]
        fn joins_on_delete() {
            rpl(doc!(p!("on<a>e"), p!("t<b>wo")), None, doc!(p!("onwo")));
        }

        #[test]
        fn merges_matching_blocks() {
            rpl(
                doc!(p!("on<a>e"), p!("t<b>wo")),
                doc!(p!("xx<a>xx"), p!("yy<b>yy")),
                doc!(p!("onxx"), p!("yywo")),
            );
        }

        #[test]
        fn merges_when_adding_text() {
            rpl(doc!(p!("on<a>e"), p!("t<b>wo")), doc!(p!("<a>H<b>")), doc!(p!("onHwo")));
        }

        #[test]
        fn can_insert_text() {
            rpl(
                doc!(p!("before"), p!("on<a><b>e"), p!("after")),
                doc!(p!("<a>H<b>")),
                doc!(p!("before"), p!("onHe"), p!("after")),
            );
        }

        #[test]
        fn doesnt_merge_non_matching_blocks() {
            rpl(doc!(p!("on<a>e"), p!("t<b>wo")), doc!(h1!("<a>H<b>")), doc!(p!("onHwo")));
        }

        #[test]
        fn can_merge_a_nested_node() {
            rpl(
                doc!(blockquote!(blockquote!(p!("on<a>e"), p!("t<b>wo")))),
                doc!(p!("<a>H<b>")),
                doc!(blockquote!(blockquote!(p!("onHwo")))),
            );
        }

        #[test]
        fn can_replace_within_a_block() {
            rpl(
                doc!(blockquote!(p!("a<a>bc<b>d"))),
                doc!(p!("x<a>y<b>z")),
                doc!(blockquote!(p!("ayd"))),
            );
        }

        #[test]
        fn can_insert_a_lopsided_slice() {
            rpl(
                doc!(blockquote!(blockquote!(p!("on<a>e"), p!("two"), "<b>", p!("three")))),
                doc!(blockquote!(p!("aa<a>aa"), p!("bb"), p!("cc"), "<b>", p!("dd"))),
                doc!(blockquote!(blockquote!(p!("onaa"), p!("bb"), p!("cc"), p!("three")))),
            );
        }

        #[test]
        fn can_insert_a_deep_lopsided_slice() {
            rpl(
                doc!(blockquote!(
                    blockquote!(p!("on<a>e"), p!("two"), p!("three")),
                    "<b>",
                    p!("x")
                )),
                doc!(blockquote!(p!("aa<a>aa"), p!("bb"), p!("cc")), "<b>", p!("dd")),
                doc!(blockquote!(blockquote!(p!("onaa"), p!("bb"), p!("cc")), p!("x"))),
            );
        }

        #[test]
        fn can_merge_multiple_levels() {
            rpl(
                doc!(
                    blockquote!(blockquote!(p!("hell<a>o"))),
                    blockquote!(blockquote!(p!("<b>a")))
                ),
                None,
                doc!(blockquote!(blockquote!(p!("hella")))),
            );
        }

        #[test]
        fn can_merge_multiple_levels_while_inserting() {
            rpl(
                doc!(
                    blockquote!(blockquote!(p!("hell<a>o"))),
                    blockquote!(blockquote!(p!("<b>a")))
                ),
                doc!(p!("<a>i<b>")),
                doc!(blockquote!(blockquote!(p!("hellia")))),
            );
        }

        #[test]
        fn can_insert_a_split() {
            rpl(
                doc!(p!("foo<a><b>bar")),
                doc!(p!("<a>x"), p!("y<b>")),
                doc!(p!("foox"), p!("ybar")),
            );
        }

        #[test]
        fn can_insert_a_deep_split() {
            rpl(
                doc!(blockquote!(p!("foo<a>x<b>bar"))),
                doc!(blockquote!(p!("<a>x")), blockquote!(p!("y<b>"))),
                doc!(blockquote!(p!("foox")), blockquote!(p!("ybar"))),
            );
        }

        #[test]
        fn can_add_a_split_one_level_up() {
            rpl(
                doc!(blockquote!(p!("foo<a>u"), p!("v<b>bar"))),
                doc!(blockquote!(p!("<a>x")), blockquote!(p!("y<b>"))),
                doc!(blockquote!(p!("foox")), blockquote!(p!("ybar"))),
            );
        }

        #[test]
        fn keeps_the_node_type_of_the_left_node() {
            rpl(doc!(h1!("foo<a>bar"), "<b>"), doc!(p!("foo<a>baz"), "<b>"), doc!(h1!("foobaz")));
        }

        #[test]
        fn keeps_the_node_type_even_when_empty() {
            rpl(doc!(h1!("<a>bar"), "<b>"), doc!(p!("foo<a>baz"), "<b>"), doc!(h1!("baz")));
        }

        fn bad(doc: Built, insert: impl Into<Option<Built>>, message: &str) {
            let error = replaced(&doc, insert.into()).unwrap_err();
            assert_eq!(error.kind(), ErrorKind::Replace);
            assert!(error.message().to_lowercase().contains(message), "{error}");
        }

        #[test]
        fn doesnt_allow_the_left_side_to_be_too_deep() {
            bad(doc!(p!("<a><b>")), doc!(blockquote!(p!("<a>")), "<b>"), "deeper");
        }

        #[test]
        fn doesnt_allow_a_depth_mismatch() {
            bad(doc!(p!("<a><b>")), doc!("<a>", p!("<b>")), "inconsistent");
        }

        #[test]
        fn rejects_a_bad_fit() {
            bad(doc!("<a><b>"), doc!(p!("<a>foo<b>")), "invalid content");
        }

        #[test]
        fn rejects_unjoinable_content() {
            bad(
                doc!(ul!(li!(p!("a")), "<a>"), "<b>"),
                doc!(p!("foo", "<a>"), "<b>"),
                "cannot join",
            );
        }

        #[test]
        fn rejects_an_unjoinable_delete() {
            bad(doc!(blockquote!(p!("a"), "<a>"), ul!("<b>", li!(p!("b")))), None, "cannot join");
        }

        #[test]
        fn check_content_validity() {
            bad(
                doc!(blockquote!("<a>", p!("hi")), "<b>"),
                doc!(blockquote!("hi", "<a>"), "<b>"),
                "invalid content",
            );
        }
    }
}
