use plume_model::testing::*;
use plume_model::{blockquote, doc, li, p, ul};
use plume_transform::drop_point;

fn test(input: Built, slice: Built, expect: i64) {
    assert_eq!(drop_point(&input, input.tag("a"), &slice.tagged_slice()).unwrap(), Some(expect));
}

mod droppoint_ {
    use super::*;

    #[test]
    fn finds_a_point_right_at_the_given_location() {
        test(doc!(p!("a<a>")), p!("<a>b<b>"), 2);
    }

    #[test]
    fn finds_a_point_in_a_parent_node() {
        test(doc!(blockquote!(p!("a<a>"), p!("b"))), doc!("<a>", p!("c"), "<b>"), 4);
    }

    #[test]
    fn prefers_the_side_closer_to_the_given_position() {
        test(doc!(blockquote!(p!("<a>a"), p!("b"))), doc!("<a>", p!("c"), "<b>"), 1);
    }

    #[test]
    fn will_try_the_position_on_the_other_side_of_a_parent() {
        test(doc!(ul!(li!(p!("<a>a")))), doc!("<a>", ul!(li!(p!("b"))), "<b>"), 5);
    }

    #[test]
    fn allows_the_slice_to_be_wrapped() {
        test(doc!(p!("a"), "<a>", p!("b")), doc!("<a>", li!(p!("c")), "<b>"), 3);
    }

    #[test]
    fn prefers_positions_that_dont_require_wrapping() {
        test(doc!(ul!(li!(p!("a"), "<a>", p!("bc")))), doc!("<a>", li!(p!("c")), "<b>"), 1);
    }
}
