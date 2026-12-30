use plume_model::testing::*;
use plume_model::{Node, Slice, doc, p};
use plume_transform::{ReplaceStep, Step};

fn step(from: i64, to: i64, val: Option<&str>) -> Step {
    match val {
        Some("+em") => Step::AddMark { from, to, mark: mark("em") },
        Some("-em") => Step::RemoveMark { from, to, mark: mark("em") },
        None => ReplaceStep::new(from, to, Slice::empty()).into(),
        Some(text) => {
            let text = schema().text(text, None).unwrap();
            ReplaceStep::new(from, to, Slice::new(text.into(), 0, 0)).into()
        }
    }
}

fn apply(step: &Step, doc: &Node) -> Node {
    step.apply(doc).unwrap().doc().unwrap().clone()
}

type Change<'a> = (i64, i64, Option<&'a str>);

fn yes(first: Change, second: Change) {
    let (first, second) = (step(first.0, first.1, first.2), step(second.0, second.1, second.2));
    let merged = first.merge(&second).unwrap();
    let doc = doc!(p!("foobar")).node;
    assert_eq!(apply(&merged, &doc), apply(&second, &apply(&first, &doc)));
}

fn no(first: Change, second: Change) {
    let (first, second) = (step(first.0, first.1, first.2), step(second.0, second.1, second.2));
    assert!(first.merge(&second).is_none());
}

mod step_ {
    use super::*;
    mod merge {
        use super::*;

        #[test]
        fn merges_typing_changes() {
            yes((2, 2, Some("a")), (3, 3, Some("b")));
        }

        #[test]
        fn merges_inverse_typing() {
            yes((2, 2, Some("a")), (2, 2, Some("b")));
        }

        #[test]
        fn doesnt_merge_separated_typing() {
            no((2, 2, Some("a")), (4, 4, Some("b")));
        }

        #[test]
        fn doesnt_merge_inverted_separated_typing() {
            no((3, 3, Some("a")), (2, 2, Some("b")));
        }

        #[test]
        fn merges_adjacent_backspaces() {
            yes((3, 4, None), (2, 3, None));
        }

        #[test]
        fn merges_adjacent_deletes() {
            yes((2, 3, None), (2, 3, None));
        }

        #[test]
        fn doesnt_merge_separate_backspaces() {
            no((1, 2, None), (2, 3, None));
        }

        #[test]
        fn merges_backspace_and_type() {
            yes((2, 3, None), (2, 2, Some("x")));
        }

        #[test]
        fn merges_longer_adjacent_inserts() {
            yes((2, 2, Some("quux")), (6, 6, Some("baz")));
        }

        #[test]
        fn merges_inverted_longer_inserts() {
            yes((2, 2, Some("quux")), (2, 2, Some("baz")));
        }

        #[test]
        fn merges_longer_deletes() {
            yes((2, 5, None), (2, 4, None));
        }

        #[test]
        fn merges_inverted_longer_deletes() {
            yes((4, 6, None), (2, 4, None));
        }

        #[test]
        fn merges_overwrites() {
            yes((3, 4, Some("x")), (4, 5, Some("y")));
        }

        #[test]
        fn merges_adding_adjacent_styles() {
            yes((1, 2, Some("+em")), (2, 4, Some("+em")));
        }

        #[test]
        fn merges_adding_overlapping_styles() {
            yes((1, 3, Some("+em")), (2, 4, Some("+em")));
        }

        #[test]
        fn doesnt_merge_separate_styles() {
            no((1, 2, Some("+em")), (3, 4, Some("+em")));
        }

        #[test]
        fn merges_removing_adjacent_styles() {
            yes((1, 2, Some("-em")), (2, 4, Some("-em")));
        }

        #[test]
        fn merges_removing_overlapping_styles() {
            yes((1, 3, Some("-em")), (2, 4, Some("-em")));
        }

        #[test]
        fn doesnt_merge_removing_separate_styles() {
            no((1, 2, Some("-em")), (3, 4, Some("-em")));
        }
    }
}
