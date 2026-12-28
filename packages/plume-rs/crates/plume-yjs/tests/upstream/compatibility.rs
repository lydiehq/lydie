use plume_yjs::Doc;

use crate::common::*;

fn old(index: usize) -> (Doc, String) {
    let all = fixture("compatibility");
    let own = &all.as_array().unwrap()[index];
    let mut doc = Doc::default();
    doc.apply_update(&unhex(own.get("doc"))).unwrap();
    (doc, own.get("value").to_json())
}

#[test]
fn array_compatibility_v1() {
    let (mut doc, value) = old(0);
    let array = array(&mut doc);
    assert_eq!(json(&doc, array).to_json(), value);
}

#[test]
fn map_decoding_compatibility_v1() {
    let (mut doc, value) = old(1);
    let map = map(&mut doc);
    assert_eq!(json(&doc, map).to_json(), value);
}

#[test]
fn text_decoding_compatibility_v1() {
    let (mut doc, value) = old(2);
    let text = text(&mut doc);
    assert_eq!(even(&delta(&doc, text)), even(&value));
}
