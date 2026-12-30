use plume_yjs::{Doc, TypeKind, encode_state_vector_from_update, merge_updates};

use crate::common::*;

#[test]
fn merge_updates_() {
    let mut world = init(3);
    for (user, items) in [(0, "[1]"), (1, "[2]")] {
        world.at(user, |doc| {
            let array = array(doc);
            doc.list_insert(array, 0, values(items)).unwrap();
        });
    }
    world.sync_all();
    let states: Vec<Vec<u8>> =
        (0..3).map(|user| world.at(user, |doc| doc.encode_state(None).unwrap())).collect();
    let mut merged = Doc::default();
    merged.apply_update(&merge_updates(&states).unwrap()).unwrap();
    let own = array(&mut merged);
    let own = json(&merged, own).to_json();
    let first = world.at(0, |doc| {
        let array = array(doc);
        json(doc, array).to_json()
    });
    assert_eq!(own, first);
    world.compare();
}

#[test]
fn key_encoding() {
    let mut world = init(2);
    let state = world.at(0, |doc| {
        let text = text(doc);
        insert(doc, text, 0, "a", r#"{"italic":true}"#);
        insert(doc, text, 0, "b", "");
        insert(doc, text, 0, "c", r#"{"italic":true}"#);
        doc.encode_state(None).unwrap()
    });
    world.at(1, |doc| {
        doc.apply_update(&state).unwrap();
        let text = text(doc);
        let italic = r#""attributes":{"italic":true}"#;
        let want =
            format!(r#"[{{"insert":"c",{italic}}},{{"insert":"b"}},{{"insert":"a",{italic}}}]"#);
        assert_eq!(delta(doc, text), want);
    });
    world.compare();
}

/// checkUpdateCases
fn check(updates: &[Vec<u8>], want: &str) {
    let merge = |updates: &[Vec<u8>]| merge_updates(updates).unwrap();
    let mut cases = vec![
        merge(updates),
        merge(&[merge(&updates[2..]), merge(&updates[..2])]),
        merge(&[merge(&updates[2..]), merge(&updates[1..3]), updates[0].clone()]),
        merge(&[
            merge(&[updates[0].clone(), updates[2].clone()]),
            merge(&[updates[1].clone(), updates[3].clone()]),
            merge(&updates[4..]),
        ]),
    ];
    cases.push(merge(&cases));
    for update in cases {
        let mut doc = Doc::without_gc(1);
        doc.apply_update(&update).unwrap();
        let array = doc.get(&"".into(), TypeKind::Array).unwrap();
        assert_eq!(json(&doc, array).to_json(), want);
        assert_eq!(doc.encode_state_vector(), encode_state_vector_from_update(&update).unwrap());
    }
}

#[test]
fn merge_updates_1() {
    let mut doc = Doc::without_gc(9);
    doc.record_updates();
    let array = doc.get(&"".into(), TypeKind::Array).unwrap();
    for items in ["[1]", "[2]", "[3]", "[4]"] {
        doc.list_insert(array, 0, values(items)).unwrap();
    }
    let updates: Vec<_> = doc.take_updates().into_iter().map(|(update, _)| update).collect();
    check(&updates, "[4,3,2,1]");
}

#[test]
fn merge_updates_2() {
    let mut doc = Doc::without_gc(9);
    doc.record_updates();
    let array = doc.get(&"".into(), TypeKind::Array).unwrap();
    doc.list_insert(array, 0, values("[1, 2]")).unwrap();
    doc.list_delete(array, 1, 1).unwrap();
    doc.list_insert(array, 0, values("[3, 4]")).unwrap();
    doc.list_delete(array, 1, 2).unwrap();
    let updates: Vec<_> = doc.take_updates().into_iter().map(|(update, _)| update).collect();
    check(&updates, "[3]");
}

#[test]
fn merge_pending_updates() {
    let mut doc = Doc::default();
    doc.record_updates();
    let text = doc.get_text("textBlock").unwrap();
    for insert in ["r", "o", "n", "e", "n"] {
        apply(&mut doc, text, &format!(r#"[{{"insert":"{insert}"}}]"#));
    }
    let server = doc.take_updates();
    let mut state: Option<Vec<u8>> = None;
    for index in [0, 1, 3, 2, 4] {
        let mut next = Doc::default();
        if let Some(state) = &state {
            next.apply_update(state).unwrap();
        }
        next.apply_update(&server[index].0).unwrap();
        state = Some(next.encode_state(None).unwrap());
    }
    let mut last = Doc::default();
    last.apply_update(&state.unwrap()).unwrap();
    let text = last.get_text("textBlock").unwrap();
    assert_eq!(json(&last, text).to_json(), r#""nenor""#);
}
