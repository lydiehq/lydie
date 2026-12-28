use plume_yjs::{Doc, Origin, RelativePosition, TypeId, UndoManager};

use crate::common::insert;

fn typed(texts: &[&str]) -> (Doc, TypeId) {
    let mut doc = Doc::new(1);
    let text = doc.get_text("").unwrap();
    texts.iter().for_each(|own| insert(&mut doc, text, 0, own, ""));
    (doc, text)
}

fn check(texts: &[&str]) {
    let (mut doc, text) = typed(texts);
    for index in 0..doc.text_len(text) as i64 {
        for assoc in -1..2 {
            let position = doc.relative_position(text, index, assoc).unwrap();
            let position = RelativePosition::decode(&position.encode().unwrap()).unwrap();
            assert_eq!(position.assoc, assoc);
            let found = doc.absolute_position(&position, true).unwrap();
            assert_eq!(found, Some((text, index)));
        }
    }
}

#[test]
fn relative_position_case_1() {
    check(&["1", "abc", "z", "y", "x"]);
}

#[test]
fn relative_position_case_2() {
    check(&["abc"]);
}

#[test]
fn relative_position_case_3() {
    check(&["abc", "1", "xyz"]);
}

#[test]
fn relative_position_case_4() {
    check(&["1"]);
}

#[test]
fn relative_position_case_5() {
    check(&["2", "1"]);
}

#[test]
fn relative_position_case_6() {
    check(&[]);
}

#[test]
fn relative_position_case_7() {
    let (mut doc, text) = typed(&["abcde"]);
    let position = doc.relative_position(text, 2, 0).unwrap();
    for follow in [true, false] {
        assert_eq!(doc.absolute_position(&position, follow).unwrap(), Some((text, 2)));
    }
}

#[test]
fn relative_position_association_difference() {
    let (mut doc, text) = typed(&["2", "1"]);
    let right = doc.relative_position(text, 1, 0).unwrap();
    let left = doc.relative_position(text, 1, -1).unwrap();
    insert(&mut doc, text, 1, "x", "");
    assert_eq!(doc.absolute_position(&right, true).unwrap(), Some((text, 2)));
    assert_eq!(doc.absolute_position(&left, true).unwrap(), Some((text, 1)));
}

#[test]
fn relative_position_with_undo() {
    let (mut doc, text) = typed(&["hello world"]);
    let position = doc.relative_position(text, 1, 0).unwrap();
    let mut manager = UndoManager::<()>::new(vec![text], Origin(1), vec![Origin::NONE]);
    let at = |doc: &mut Doc, follow| doc.absolute_position(&position, follow).unwrap().unwrap().1;
    doc.observe();
    doc.text_delete(text, 0, 6).unwrap();
    super::undo_redo::settle(&mut doc, &mut manager, 1.0);
    assert_eq!(at(&mut doc, true), 0);
    manager.undo(&mut doc).unwrap();
    super::undo_redo::settle(&mut doc, &mut manager, 1.0);
    manager.undone();
    assert_eq!(at(&mut doc, true), 1);
    assert_eq!(at(&mut doc, false), 6);
    let mut copy = Doc::new(2);
    copy.apply_update(&doc.encode_state(None).unwrap()).unwrap();
    assert_eq!(at(&mut copy, true), 6);
    assert_eq!(at(&mut copy, false), 6);
}
