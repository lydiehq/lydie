use plume_model::testing::*;
use plume_model::{blockquote, doc, em, h1, h2, p, strong};

mod fragment {
    use super::*;
    mod finddiffstart {
        use super::*;
        fn start(a: Built, b: Built) {
            assert_eq!(a.content().find_diff_start(b.content()).unwrap(), a.maybe_tag("a"));
        }

        #[test]
        fn returns_null_for_identical_nodes() {
            start(
                doc!(p!("a", em!("b")), p!("hello"), blockquote!(h1!("bye"))),
                doc!(p!("a", em!("b")), p!("hello"), blockquote!(h1!("bye"))),
            );
        }

        #[test]
        fn notices_when_one_node_is_longer() {
            start(
                doc!(p!("a", em!("b")), p!("hello"), blockquote!(h1!("bye")), "<a>"),
                doc!(p!("a", em!("b")), p!("hello"), blockquote!(h1!("bye")), p!("oops")),
            );
        }

        #[test]
        fn notices_when_one_node_is_shorter() {
            start(
                doc!(p!("a", em!("b")), p!("hello"), blockquote!(h1!("bye")), "<a>", p!("oops")),
                doc!(p!("a", em!("b")), p!("hello"), blockquote!(h1!("bye"))),
            );
        }

        #[test]
        fn notices_differing_marks() {
            start(doc!(p!("a<a>", em!("b"))), doc!(p!("a", strong!("b"))));
        }

        #[test]
        fn stops_at_longer_text() {
            start(doc!(p!("foo<a>bar", em!("b"))), doc!(p!("foo", em!("b"))));
        }

        #[test]
        fn stops_at_a_different_character() {
            start(doc!(p!("foo<a>bar")), doc!(p!("foocar")));
        }

        #[test]
        fn stops_at_a_different_node_type() {
            start(doc!(p!("a"), "<a>", p!("b")), doc!(p!("a"), h1!("b")));
        }

        #[test]
        fn works_when_the_difference_is_at_the_start() {
            start(doc!("<a>", p!("b")), doc!(h1!("b")));
        }

        #[test]
        fn notices_a_different_attribute() {
            start(doc!(p!("a"), "<a>", h1!("foo")), doc!(p!("a"), h2!("foo")));
        }

        #[test]
        fn doesnt_start_in_the_middle_of_a_surrogate_pair() {
            start(doc!(p!("<a>𝛿")), doc!(p!("𝛾")));
        }
    }

    mod finddiffend {
        use super::*;
        fn end(a: Built, b: Built) {
            let found = a.content().find_diff_end(b.content()).unwrap();
            assert_eq!(found.map(|(end, _)| end), a.maybe_tag("a"));
        }

        #[test]
        fn returns_null_when_there_is_no_difference() {
            end(
                doc!(p!("a", em!("b")), p!("hello"), blockquote!(h1!("bye"))),
                doc!(p!("a", em!("b")), p!("hello"), blockquote!(h1!("bye"))),
            );
        }

        #[test]
        fn notices_when_the_second_doc_is_longer() {
            end(
                doc!("<a>", p!("a", em!("b")), p!("hello"), blockquote!(h1!("bye"))),
                doc!(p!("oops"), p!("a", em!("b")), p!("hello"), blockquote!(h1!("bye"))),
            );
        }

        #[test]
        fn notices_when_the_second_doc_is_shorter() {
            end(
                doc!(p!("oops"), "<a>", p!("a", em!("b")), p!("hello"), blockquote!(h1!("bye"))),
                doc!(p!("a", em!("b")), p!("hello"), blockquote!(h1!("bye"))),
            );
        }

        #[test]
        fn notices_different_styles() {
            end(doc!(p!("a", em!("b"), "<a>c")), doc!(p!("a", strong!("b"), "c")));
        }

        #[test]
        fn spots_longer_text() {
            end(doc!(p!("bar<a>foo", em!("b"))), doc!(p!("foo", em!("b"))));
        }

        #[test]
        fn spots_different_text() {
            end(doc!(p!("foob<a>ar")), doc!(p!("foocar")));
        }

        #[test]
        fn notices_different_nodes() {
            end(doc!(p!("a"), "<a>", p!("b")), doc!(h1!("a"), p!("b")));
        }

        #[test]
        fn notices_a_difference_at_the_end() {
            end(doc!(p!("b"), "<a>"), doc!(h1!("b")));
        }

        #[test]
        fn handles_a_similar_start() {
            end(doc!("<a>", p!("hello")), doc!(p!("hey"), p!("hello")));
        }

        #[test]
        fn doesnt_end_in_the_middle_of_a_surrogate_pair() {
            end(doc!(p!("𝋾<a>")), doc!(p!("𝛾")));
        }
    }
}
