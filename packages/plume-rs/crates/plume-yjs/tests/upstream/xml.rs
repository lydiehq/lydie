use plume_model::Str;
use plume_yjs::{Doc, New, TypeId, TypeKind};

use crate::common::*;

fn element(doc: &mut Doc, name: &str) -> TypeId {
    doc.create(TypeKind::XmlElement(name.into()))
}

fn put(doc: &mut Doc, parent: TypeId, after: Option<TypeId>, types: &[TypeId]) {
    let types = types.iter().map(|own| New::Type(*own)).collect();
    doc.list_insert_after(parent, after, types).unwrap();
}

#[test]
fn set_property() {
    let mut world = init(2);
    world.at(0, |doc| {
        let xml = xml(doc);
        set(doc, xml, "height", r#""10""#);
        assert_eq!(get(doc, xml, "height"), r#""10""#);
    });
    world.flush_all();
    world.at(1, |doc| {
        let xml = xml(doc);
        assert_eq!(get(doc, xml, "height"), r#""10""#);
    });
    world.compare();
}

#[test]
fn has_property() {
    let mut world = init(2);
    let has = |doc: &mut Doc| {
        let xml = xml(doc);
        doc.map_get(xml, &"height".into()).is_some()
    };
    world.at(0, |doc| {
        let xml = xml(doc);
        set(doc, xml, "height", r#""10""#);
        assert!(has(doc));
    });
    world.flush_all();
    assert!(world.at(1, has));
    world.at(0, |doc| {
        let xml = xml(doc);
        doc.map_delete(xml, &"height".into()).unwrap();
        assert!(!has(doc));
    });
    world.flush_all();
    assert!(!world.at(1, has));
    world.compare();
}

#[test]
fn treewalker() {
    let mut world = init(3);
    world.at(0, |doc| {
        let xml = xml(doc);
        let (one, two) = (element(doc, "p"), element(doc, "p"));
        let texts = ["init", "text"].map(|own| {
            let text = doc.create(TypeKind::XmlText);
            insert(doc, text, 0, own, "");
            text
        });
        put(doc, one, None, &texts);
        let image = element(doc, "img");
        put(doc, xml, None, &[one, two, image]);
        let children = doc.child_types(xml);
        let is_p = |own: &TypeId| *doc.kind(*own) == TypeKind::XmlElement("p".into());
        let all: Vec<TypeId> = children.into_iter().filter(is_p).collect();
        assert_eq!(all, [one, two]);
        assert_eq!(doc.child_types(one), texts);
    });
    world.compare();
}

#[test]
fn ytext_attributes() {
    let mut doc = Doc::default();
    let text = doc.get(&"".into(), TypeKind::XmlText).unwrap();
    set(&mut doc, text, "test", "42");
    assert_eq!(get(&doc, text, "test"), "42");
    let names: Vec<Str> = doc.map(text).iter().map(|(name, _)| name.clone()).collect();
    assert_eq!(names, ["test".into()]);
}

#[test]
fn siblings() {
    let mut doc = Doc::default();
    let xml = doc.get_xml_fragment("").unwrap();
    let first = doc.create(TypeKind::XmlText);
    let second = element(&mut doc, "p");
    put(&mut doc, xml, None, &[first, second]);
    assert_eq!(doc.sibling(first, true), Some(second));
    assert_eq!(doc.sibling(second, false), Some(first));
    assert_eq!(doc.parent(first), Some(xml));
    assert_eq!(doc.parent(xml), None);
    assert_eq!(doc.first_child(xml), Some(first));
}

#[test]
fn insertafter() {
    let mut doc = Doc::default();
    let xml = doc.get_xml_fragment("").unwrap();
    let first = doc.create(TypeKind::XmlText);
    let second = element(&mut doc, "p");
    let third = element(&mut doc, "p");
    let deep1 = element(&mut doc, "span");
    let deep2 = doc.create(TypeKind::XmlText);
    put(&mut doc, second, None, &[deep1]);
    put(&mut doc, second, Some(deep1), &[deep2]);
    put(&mut doc, xml, None, &[first, second]);
    put(&mut doc, xml, Some(second), &[third]);
    assert_eq!(doc.len(xml), 3);
    assert_eq!(doc.child_types(second), [deep1, deep2]);
    assert_eq!(doc.child_types(xml), [first, second, third]);
    let other = element(&mut doc, "p");
    let text = doc.create(TypeKind::XmlText);
    assert!(doc.list_insert_after(other, Some(deep1), vec![New::Type(text)]).is_err());
}

#[test]
fn formatting_bug() {
    let mut doc = Doc::default();
    let text = doc.get(&"".into(), TypeKind::XmlText).unwrap();
    let want = concat!(
        r#"[{"insert":"A","attributes":{"em":{},"strong":{}}},{"insert":"B","attributes":{"em":{}}},"#,
        r#"{"insert":"C","attributes":{"em":{},"strong":{}}}]"#
    );
    apply(&mut doc, text, want);
    assert_eq!(delta(&doc, text), want);
}

#[test]
fn element_() {
    let mut doc = Doc::default();
    let xml = xml(&mut doc);
    let (one, two) = (doc.create(TypeKind::XmlText), doc.create(TypeKind::XmlText));
    put(&mut doc, xml, None, &[one, two]);
    assert_eq!(doc.child_types(xml), [one, two]);
}
