use plume_yjs::{Doc, New, TypeKind};

use crate::common::*;

#[test]
fn after_transaction_recursion() {
    let mut doc = Doc::default();
    let xml = doc.get_xml_fragment("").unwrap();
    let added = doc.transact(|doc| {
        for index in 0..15000 {
            let text = doc.create(TypeKind::XmlText);
            insert(doc, text, 0, "a", "");
            doc.list_insert(xml, index, vec![New::Type(text)])?;
        }
        Ok(())
    });
    added.unwrap();
    assert_eq!(doc.len(xml), 15000);
}

#[test]
fn client_id_duplicate_change() {
    let (mut one, mut two) = (Doc::new(0), Doc::new(0));
    let array = array(&mut one);
    one.list_insert(array, 0, values("[1, 2]")).unwrap();
    two.apply_update(&one.encode_state(None).unwrap()).unwrap();
    assert_ne!(two.client_id, one.client_id);
}

#[test]
fn get_type_empty_id() {
    let mut one = Doc::default();
    let text = one.get_text("").unwrap();
    insert(&mut one, text, 0, "h", "");
    insert(&mut one, text, 1, "i", "");
    let mut two = Doc::default();
    two.apply_update(&one.encode_state(None).unwrap()).unwrap();
    let text = two.get_text("").unwrap();
    assert_eq!(json(&two, text).to_json(), r#""hi""#);
}
