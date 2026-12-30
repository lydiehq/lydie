use plume_model::testing::*;
use plume_model::{a, blockquote, doc, em, li, p, ul};

mod node {
    use super::*;
    mod slice {
        use super::*;
        fn t(doc: Built, expect: Built, open_start: i64, open_end: i64) {
            let slice = doc.tagged_slice();
            assert_eq!(slice.content, *expect.content());
            assert_eq!((slice.open_start, slice.open_end), (open_start, open_end));
        }

        #[test]
        fn can_cut_half_a_paragraph() {
            t(doc!(p!("hello<b> world")), doc!(p!("hello")), 0, 1);
        }

        #[test]
        fn can_cut_to_the_end_of_a_pragraph() {
            t(doc!(p!("hello<b>")), doc!(p!("hello")), 0, 1);
        }

        #[test]
        fn leaves_off_extra_content() {
            t(doc!(p!("hello<b> world"), p!("rest")), doc!(p!("hello")), 0, 1);
        }

        #[test]
        fn preserves_styles() {
            t(doc!(p!("hello ", em!("WOR<b>LD"))), doc!(p!("hello ", em!("WOR"))), 0, 1);
        }

        #[test]
        fn can_cut_multiple_blocks() {
            t(doc!(p!("a"), p!("b<b>")), doc!(p!("a"), p!("b")), 0, 1);
        }

        #[test]
        fn can_cut_to_a_top_level_position() {
            t(doc!(p!("a"), "<b>", p!("b")), doc!(p!("a")), 0, 0);
        }

        #[test]
        fn can_cut_to_a_deep_position() {
            t(
                doc!(blockquote!(ul!(li!(p!("a")), li!(p!("b<b>"))))),
                doc!(blockquote!(ul!(li!(p!("a")), li!(p!("b"))))),
                0,
                4,
            );
        }

        #[test]
        fn can_cut_everything_after_a_position() {
            t(doc!(p!("hello<a> world")), doc!(p!(" world")), 1, 0);
        }

        #[test]
        fn can_cut_from_the_start_of_a_textblock() {
            t(doc!(p!("<a>hello")), doc!(p!("hello")), 1, 0);
        }

        #[test]
        fn leaves_off_extra_content_before() {
            t(doc!(p!("foo"), p!("bar<a>baz")), doc!(p!("baz")), 1, 0);
        }

        #[test]
        fn preserves_styles_after_cut() {
            t(
                doc!(p!("a sentence with an ", em!("emphasized ", a!("li<a>nk")), " in it")),
                doc!(p!(em!(a!("nk")), " in it")),
                1,
                0,
            );
        }

        #[test]
        fn preserves_styles_started_after_cut() {
            t(
                doc!(p!("a ", em!("sentence"), " wi<a>th ", em!("text"), " in it")),
                doc!(p!("th ", em!("text"), " in it")),
                1,
                0,
            );
        }

        #[test]
        fn can_cut_from_a_top_level_position() {
            t(doc!(p!("a"), "<a>", p!("b")), doc!(p!("b")), 0, 0);
        }

        #[test]
        fn can_cut_from_a_deep_position() {
            t(
                doc!(blockquote!(ul!(li!(p!("a")), li!(p!("<a>b"))))),
                doc!(blockquote!(ul!(li!(p!("b"))))),
                4,
                0,
            );
        }

        #[test]
        fn can_cut_part_of_a_text_node() {
            t(doc!(p!("hell<a>o wo<b>rld")), p!("o wo"), 0, 0);
        }

        #[test]
        fn can_cut_across_paragraphs() {
            t(doc!(p!("on<a>e"), p!("t<b>wo")), doc!(p!("e"), p!("t")), 1, 1);
        }

        #[test]
        fn can_cut_part_of_marked_text() {
            t(
                doc!(p!("here's noth<a>ing and ", em!("here's e<b>m"))),
                p!("ing and ", em!("here's e")),
                0,
                0,
            );
        }

        #[test]
        fn can_cut_across_different_depths() {
            t(
                doc!(ul!(li!(p!("hello")), li!(p!("wo<a>rld")), li!(p!("x"))), p!(em!("bo<b>o"))),
                doc!(ul!(li!(p!("rld")), li!(p!("x"))), p!(em!("bo"))),
                3,
                1,
            );
        }

        #[test]
        fn can_cut_between_deeply_nested_nodes() {
            t(
                doc!(blockquote!(
                    p!("foo<a>bar"),
                    ul!(li!(p!("a")), li!(p!("b"), "<b>", p!("c"))),
                    p!("d")
                )),
                blockquote!(p!("bar"), ul!(li!(p!("a")), li!(p!("b")))),
                1,
                2,
            );
        }

        #[test]
        fn can_include_parents() {
            let d = doc!(blockquote!(p!("fo<a>o"), p!("bar<b>")));
            let slice = d.slice_with(d.tag("a"), d.tag("b"), true).unwrap();
            assert_eq!(
                format!("{slice:?}"),
                r#"<blockquote(paragraph("o"), paragraph("bar"))>(2,2)"#
            );
        }
    }
}
