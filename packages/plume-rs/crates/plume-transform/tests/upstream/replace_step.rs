use plume_model::testing::*;
use plume_model::{ErrorKind, Node, Slice, blockquote, doc, p};
use plume_transform::{Mapping, ReplaceAroundStep, Step, StepMap, Transform, Wrapper};

mod replacearoundstep {
    use super::*;

    fn step([from, to, gap_from, gap_to]: [i64; 4], slice: Slice, insert: i64) -> Step {
        ReplaceAroundStep { from, to, gap_from, gap_to, slice, insert, structure: true }.into()
    }

    #[test]
    fn verifies_that_the_inserted_content_fits() {
        let mut tr = Transform::new(doc!(p!("a")).node);
        let slice = Slice::new(blockquote!().node.into(), 0, 0);
        let error = tr.step(step([1, 2, 1, 2], slice, 1)).unwrap_err();
        assert_eq!(error.kind(), ErrorKind::Transform);
        assert_eq!(error.message(), "Content does not fit in gap");
    }

    #[test]
    fn considers_slice_openness_when_verifying_content_fit() {
        let mut tr = Transform::new(doc!(blockquote!(p!("x"))).node);
        let slice = Slice::new(blockquote!().node.into(), 0, 1);
        tr.step(step([0, 1, 1, 1], slice, 1)).unwrap();
        assert_eq!(tr.doc, doc!(blockquote!(p!("x"))).node);
    }

    mod map {
        use super::*;

        fn drops_a_collapsed_range(pos: i64) {
            let step = step([pos; 4], Slice::empty(), 0);
            let before = doc!(p!("abcd")).node;
            let applied = step.apply(&before).unwrap();
            let applied = applied.doc().unwrap();
            assert_eq!(*applied, before);
            let back = step.invert(&before).unwrap().apply(applied).unwrap();
            assert_eq!(*back.doc().unwrap(), before);
            let mapping = Mapping::new(vec![StepMap::new(&[[pos, 0, 10]])]);
            assert!(step.map(&mapping).is_none());
        }

        #[test]
        fn drops_a_collapsed_range_mapped_over_an_insertion_at_0() {
            drops_a_collapsed_range(0);
        }

        #[test]
        fn drops_a_collapsed_range_mapped_over_an_insertion_at_5() {
            drops_a_collapsed_range(5);
        }

        fn test(
            doc: Built,
            change: impl Fn(&mut Transform),
            other_change: impl Fn(&mut Transform),
            expected: Built,
        ) {
            let mut a = Transform::new(doc.node.clone());
            let mut b = Transform::new(doc.node);
            change(&mut a);
            other_change(&mut b);
            let mut result = Transform::new(b.doc.clone());
            result.step(a.steps[0].map(&b.mapping).unwrap()).unwrap();
            assert_eq!(result.doc, expected.node);
        }

        fn range(doc: &Node, pos: i64) -> plume_model::NodeRange {
            let pos = doc.resolve(pos).unwrap();
            pos.block_range(&pos).unwrap()
        }

        #[test]
        fn doesnt_break_wrap_steps_on_insertions() {
            let blockquote_type = schema().node_type("blockquote").unwrap();
            test(
                doc!(p!("a")),
                |tr| tr.wrap(&range(&tr.doc, 1), &[Wrapper::new(blockquote_type)]).unwrap(),
                |tr| tr.insert(0, p!("b").node).unwrap(),
                doc!(p!("b"), blockquote!(p!("a"))),
            );
        }

        #[test]
        fn doesnt_overwrite_content_inserted_at_start_of_unwrap_step() {
            test(
                doc!(blockquote!(p!("a"))),
                |tr| tr.lift(&range(&tr.doc, 2), 0).unwrap(),
                |tr| tr.insert(2, schema().text("x", None).unwrap()).unwrap(),
                doc!(p!("xa")),
            );
        }
    }
}
