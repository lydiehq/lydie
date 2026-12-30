use plume_model::testing::*;
use plume_model::{ContentMatch, br, doc, h1, hr, img, p, pre};

fn get(expr: &str) -> ContentMatch {
    ContentMatch::parse(&expr.into(), schema().nodes()).unwrap()
}

fn matches(expr: &str, types: &str) -> bool {
    let mut types = types.split(' ').filter(|name| !name.is_empty());
    let end = types
        .try_fold(get(expr), |state, name| state.match_type(schema().node_type(name).unwrap()));
    end.is_some_and(ContentMatch::valid_end)
}

fn valid(expr: &str, types: &str) {
    assert!(matches(expr, types));
}

fn invalid(expr: &str, types: &str) {
    assert!(!matches(expr, types));
}

fn fill(expr: &str, before: Built, after: Built, result: impl Into<Option<Built>>) {
    let state = get(expr).match_all(before.content()).unwrap();
    let filled = state.fill_before(after.content(), true, 0).unwrap();
    assert_eq!(filled.as_ref(), result.into().as_ref().map(|result| result.content()));
}

fn fill3(expr: &str, before: Built, mid: Built, after: Built, ends: Option<(Built, Built)>) {
    let content = get(expr);
    let state = content.match_all(before.content()).unwrap();
    let a = state.fill_before(mid.content(), false, 0).unwrap();
    let b = a.as_ref().and_then(|a| {
        let start = before.content().append(a).append(mid.content());
        content.match_all(&start).unwrap().fill_before(after.content(), true, 0).unwrap()
    });
    if let Some((left, right)) = ends {
        assert_eq!(a.as_ref(), Some(left.content()));
        assert_eq!(b.as_ref(), Some(right.content()));
    } else {
        assert!(b.is_none());
    }
}

mod contentmatch {
    use super::*;
    mod matchtype {
        use super::*;
        #[test]
        fn accepts_empty_content_for_the_empty_expr() {
            valid("", "");
        }

        #[test]
        fn doesnt_accept_content_in_the_empty_expr() {
            invalid("", "image");
        }

        #[test]
        fn matches_nothing_to_an_asterisk() {
            valid("image*", "");
        }

        #[test]
        fn matches_one_element_to_an_asterisk() {
            valid("image*", "image");
        }

        #[test]
        fn matches_multiple_elements_to_an_asterisk() {
            valid("image*", "image image image image");
        }

        #[test]
        fn only_matches_appropriate_elements_to_an_asterisk() {
            invalid("image*", "image text");
        }

        #[test]
        fn matches_group_members_to_a_group() {
            valid("inline*", "image text");
        }

        #[test]
        fn doesnt_match_non_members_to_a_group() {
            invalid("inline*", "paragraph");
        }

        #[test]
        fn matches_an_element_to_a_choice_expression() {
            valid("(paragraph | heading)", "paragraph");
        }

        #[test]
        fn doesnt_match_unmentioned_elements_to_a_choice_expr() {
            invalid("(paragraph | heading)", "image");
        }

        #[test]
        fn matches_a_simple_sequence() {
            valid("paragraph horizontal_rule paragraph", "paragraph horizontal_rule paragraph");
        }

        #[test]
        fn fails_when_a_sequence_is_too_long() {
            invalid("paragraph horizontal_rule", "paragraph horizontal_rule paragraph");
        }

        #[test]
        fn fails_when_a_sequence_is_too_short() {
            invalid("paragraph horizontal_rule paragraph", "paragraph horizontal_rule");
        }

        #[test]
        fn fails_when_a_sequence_starts_incorrectly() {
            invalid("paragraph horizontal_rule", "horizontal_rule paragraph horizontal_rule");
        }

        #[test]
        fn accepts_a_sequence_asterisk_matching_zero_elements() {
            valid("heading paragraph*", "heading");
        }

        #[test]
        fn accepts_a_sequence_asterisk_matching_multiple_elts() {
            valid("heading paragraph*", "heading paragraph paragraph");
        }

        #[test]
        fn accepts_a_sequence_plus_matching_one_element() {
            valid("heading paragraph+", "heading paragraph");
        }

        #[test]
        fn accepts_a_sequence_plus_matching_multiple_elts() {
            valid("heading paragraph+", "heading paragraph paragraph");
        }

        #[test]
        fn fails_when_a_sequence_plus_has_no_elements() {
            invalid("heading paragraph+", "heading");
        }

        #[test]
        fn fails_when_a_sequence_plus_misses_its_start() {
            invalid("heading paragraph+", "paragraph paragraph");
        }

        #[test]
        fn accepts_an_optional_element_being_present() {
            valid("image?", "image");
        }

        #[test]
        fn accepts_an_optional_element_being_missing() {
            valid("image?", "");
        }

        #[test]
        fn fails_when_an_optional_element_is_present_twice() {
            invalid("image?", "image image");
        }

        #[test]
        fn accepts_a_nested_repeat() {
            valid("(heading paragraph+)+", "heading paragraph heading paragraph paragraph");
        }

        #[test]
        fn fails_on_extra_input_after_a_nested_repeat() {
            invalid(
                "(heading paragraph+)+",
                "heading paragraph heading paragraph paragraph horizontal_rule",
            );
        }

        #[test]
        fn accepts_a_matching_count() {
            valid("hard_break{2}", "hard_break hard_break");
        }

        #[test]
        fn rejects_a_count_that_comes_up_short() {
            invalid("hard_break{2}", "hard_break");
        }

        #[test]
        fn rejects_a_count_that_has_too_many_elements() {
            invalid("hard_break{2}", "hard_break hard_break hard_break");
        }

        #[test]
        fn accepts_a_count_on_the_lower_bound() {
            valid("hard_break{2, 4}", "hard_break hard_break");
        }

        #[test]
        fn accepts_a_count_on_the_upper_bound() {
            valid("hard_break{2, 4}", "hard_break hard_break hard_break hard_break");
        }

        #[test]
        fn accepts_a_count_between_the_bounds() {
            valid("hard_break{2, 4}", "hard_break hard_break hard_break");
        }

        #[test]
        fn rejects_a_sequence_with_too_few_elements() {
            invalid("hard_break{2, 4}", "hard_break");
        }

        #[test]
        fn rejects_a_sequence_with_too_many_elements() {
            invalid("hard_break{2, 4}", "hard_break hard_break hard_break hard_break hard_break");
        }

        #[test]
        fn rejects_a_sequence_with_a_bad_element_after_it() {
            invalid("hard_break{2, 4} text*", "hard_break hard_break image");
        }

        #[test]
        fn accepts_a_sequence_with_a_matching_element_after_it() {
            valid("hard_break{2, 4} image?", "hard_break hard_break image");
        }

        #[test]
        fn accepts_an_open_range() {
            valid("hard_break{2,}", "hard_break hard_break");
        }

        #[test]
        fn accepts_an_open_range_matching_many() {
            valid("hard_break{2,}", "hard_break hard_break hard_break hard_break");
        }

        #[test]
        fn rejects_an_open_range_with_too_few_elements() {
            invalid("hard_break{2,}", "hard_break");
        }
    }

    mod fillbefore {
        use super::*;
        #[test]
        fn returns_the_empty_fragment_when_things_match() {
            fill("paragraph horizontal_rule paragraph", doc!(p!(), hr!()), doc!(p!()), doc!());
        }

        #[test]
        fn adds_a_node_when_necessary() {
            fill("paragraph horizontal_rule paragraph", doc!(p!()), doc!(p!()), doc!(hr!()));
        }

        #[test]
        fn accepts_an_asterisk_across_the_bound() {
            fill("hard_break*", p!(br!()), p!(br!()), p!());
        }

        #[test]
        fn accepts_an_asterisk_only_on_the_left() {
            fill("hard_break*", p!(br!()), p!(), p!());
        }

        #[test]
        fn accepts_an_asterisk_only_on_the_right() {
            fill("hard_break*", p!(), p!(br!()), p!());
        }

        #[test]
        fn accepts_an_asterisk_with_no_elements() {
            fill("hard_break*", p!(), p!(), p!());
        }

        #[test]
        fn accepts_a_plus_across_the_bound() {
            fill("hard_break+", p!(br!()), p!(br!()), p!());
        }

        #[test]
        fn adds_an_element_for_a_content_less_plus() {
            fill("hard_break+", p!(), p!(), p!(br!()));
        }

        #[test]
        fn fails_for_a_mismatched_plus() {
            fill("hard_break+", p!(), p!(img!()), None);
        }

        #[test]
        fn accepts_asterisk_with_content_on_both_sides() {
            fill("heading* paragraph*", doc!(h1!()), doc!(p!()), doc!());
        }

        #[test]
        fn accepts_asterisk_with_no_content_after() {
            fill("heading* paragraph*", doc!(h1!()), doc!(), doc!());
        }

        #[test]
        fn accepts_plus_with_content_on_both_sides() {
            fill("heading+ paragraph+", doc!(h1!()), doc!(p!()), doc!());
        }

        #[test]
        fn accepts_plus_with_no_content_after() {
            fill("heading+ paragraph+", doc!(h1!()), doc!(), doc!(p!()));
        }

        #[test]
        fn adds_elements_to_match_a_count() {
            fill("hard_break{3}", p!(br!()), p!(br!()), p!(br!()));
        }

        #[test]
        fn fails_when_there_are_too_many_elements() {
            fill("hard_break{3}", p!(br!(), br!()), p!(br!(), br!()), None);
        }

        #[test]
        fn adds_elements_for_two_counted_groups() {
            fill("code_block{2} paragraph{2}", doc!(pre!()), doc!(p!()), doc!(pre!(), p!()));
        }

        #[test]
        fn doesnt_include_optional_elements() {
            fill("heading paragraph? horizontal_rule", doc!(h1!()), doc!(), doc!(hr!()));
        }

        #[test]
        fn completes_a_sequence() {
            fill3(
                "paragraph horizontal_rule paragraph horizontal_rule paragraph",
                doc!(p!()),
                doc!(p!()),
                doc!(p!()),
                Some((doc!(hr!()), doc!(hr!()))),
            );
        }

        #[test]
        fn accepts_plus_across_two_bounds() {
            fill3(
                "code_block+ paragraph+",
                doc!(pre!()),
                doc!(pre!()),
                doc!(p!()),
                Some((doc!(), doc!())),
            );
        }

        #[test]
        fn fills_a_plus_from_empty_input() {
            fill3(
                "code_block+ paragraph+",
                doc!(),
                doc!(),
                doc!(),
                Some((doc!(), doc!(pre!(), p!()))),
            );
        }

        #[test]
        fn completes_a_count() {
            fill3(
                "code_block{3} paragraph{3}",
                doc!(pre!()),
                doc!(p!()),
                doc!(),
                Some((doc!(pre!(), pre!()), doc!(p!(), p!()))),
            );
        }

        #[test]
        fn fails_on_non_matching_elements() {
            fill3("paragraph*", doc!(p!()), doc!(pre!()), doc!(p!()), None);
        }

        #[test]
        fn completes_a_plus_across_two_bounds() {
            fill3("paragraph{4}", doc!(p!()), doc!(p!()), doc!(p!()), Some((doc!(), doc!(p!()))));
        }

        #[test]
        fn refuses_to_complete_an_overflown_count_across_two_bounds() {
            fill3("paragraph{2}", doc!(p!()), doc!(p!()), doc!(p!()), None);
        }
    }
}
