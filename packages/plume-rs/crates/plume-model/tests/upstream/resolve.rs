use plume_model::{Node, blockquote, doc, em, p};

mod node {
    use super::*;

    mod resolve {
        use super::*;

        enum Beside {
            Nothing,
            Text(&'static str),
            Node(Node),
        }

        fn is(node: Option<Node>, expected: &Beside) {
            match (node, expected) {
                (None, Beside::Nothing) => {}
                (Some(node), Beside::Text(text)) => {
                    assert_eq!(String::from_utf16_lossy(&node.text_content().unwrap()), *text);
                }
                (Some(node), Beside::Node(expected)) => assert!(node.ptr_eq(expected)),
                (node, _) => panic!("{node:?}"),
            }
        }

        #[test]
        fn should_reflect_the_document_structure() {
            use Beside::{Node as At, Nothing, Text};
            let test_doc = doc!(p!("ab"), blockquote!(p!(em!("cd"), "ef"))).node;
            let p1 = test_doc.child(0).unwrap().clone();
            let blk = test_doc.child(1).unwrap().clone();
            let p2 = blk.child(0).unwrap().clone();
            let (d, a, b, c) = ((&test_doc, 0, 12), (&p1, 1, 3), (&blk, 5, 11), (&p2, 6, 10));
            let expected = [
                (vec![d], 0, Nothing, At(p1.clone())),
                (vec![d, a], 0, Nothing, Text("ab")),
                (vec![d, a], 1, Text("a"), Text("b")),
                (vec![d, a], 2, Text("ab"), Nothing),
                (vec![d], 4, At(p1.clone()), At(blk.clone())),
                (vec![d, b], 0, Nothing, At(p2.clone())),
                (vec![d, b, c], 0, Nothing, Text("cd")),
                (vec![d, b, c], 1, Text("c"), Text("d")),
                (vec![d, b, c], 2, Text("cd"), Text("ef")),
                (vec![d, b, c], 3, Text("e"), Text("f")),
                (vec![d, b, c], 4, Text("ef"), Nothing),
                (vec![d, b], 6, At(p2.clone()), Nothing),
                (vec![d], 12, At(blk.clone()), Nothing),
            ];
            assert_eq!(expected.len() as i64, test_doc.content().size() + 1);
            for (pos, (levels, parent_offset, before, after)) in expected.into_iter().enumerate() {
                let pos = test_doc.resolve(pos as i64).unwrap();
                assert_eq!(pos.depth(), levels.len() as i64 - 1);
                for (depth, (node, start, end)) in levels.into_iter().enumerate() {
                    let depth = depth as i64;
                    assert_eq!(pos.node(depth).unwrap(), node);
                    assert_eq!(pos.start(depth).unwrap(), start);
                    assert_eq!(pos.end(depth).unwrap(), end);
                    if depth > 0 {
                        assert_eq!(pos.before(depth).unwrap(), start - 1);
                        assert_eq!(pos.after(depth).unwrap(), end + 1);
                    }
                }
                assert_eq!(pos.parent_offset(), parent_offset);
                is(pos.node_before().unwrap(), &before);
                is(pos.node_after().unwrap(), &after);
            }
        }

        #[test]
        fn has_a_working_posatindex_method() {
            let d = doc!(blockquote!(p!("one"), blockquote!(p!("two ", em!("three")), p!("four"))));
            // The start of em("three").
            let three = d.resolve(12).unwrap();
            let expected = [
                (0, 3, 8),
                (1, 3, 12),
                (2, 3, 17),
                (0, 2, 7),
                (1, 2, 18),
                (2, 2, 24),
                (0, 1, 1),
                (1, 1, 6),
                (2, 1, 25),
                (0, 0, 0),
                (1, 0, 26),
            ];
            for (index, depth, pos) in expected {
                assert_eq!(three.pos_at_index(index, depth).unwrap(), pos);
            }
        }
    }
}
