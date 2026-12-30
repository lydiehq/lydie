use plume_yjs::{Doc, decode_state_vector, encode_state_vector_from_update, merge_updates};

use crate::common::*;

/// The updates of these put at the start of a text, each in its turn.
fn typed(client: u64, texts: &[&str]) -> Vec<Vec<u8>> {
    let mut doc = Doc::new(client);
    doc.record_updates();
    let text = doc.get_text("").unwrap();
    texts.iter().for_each(|own| insert(&mut doc, text, 0, own, ""));
    doc.take_updates().into_iter().map(|(update, _)| update).collect()
}

#[test]
fn diff_state_vector_of_update_is_empty() {
    let updates = typed(7, &["a", "a"]);
    assert_eq!(encode_state_vector_from_update(&updates[1]).unwrap(), [0]);
}

#[test]
fn diff_state_vector_of_update_ignores_skips() {
    let updates = typed(7, &["a", "b", "c"]);
    let merged = merge_updates(&[&updates[0], &updates[2]]).unwrap();
    let vector = encode_state_vector_from_update(&merged).unwrap();
    let vector = decode_state_vector(&vector).unwrap();
    assert_eq!(vector.get(&7), Some(&1));
    assert_eq!(vector.len(), 1);
}
