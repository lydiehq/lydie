use plume_yjs::{Any, Doc, New, Out, TypeId, TypeKind};

use crate::common::*;

fn put(doc: &mut Doc, name: &str, json: &str) {
    let map = map(doc);
    set(doc, map, name, json);
}

fn cut(doc: &mut Doc, name: &str) {
    let map = map(doc);
    doc.map_delete(map, &name.into()).unwrap();
}

fn at(doc: &mut Doc, name: &str) -> String {
    let map = map(doc);
    get(doc, map, name)
}

fn size(doc: &mut Doc) -> usize {
    let map = map(doc);
    doc.map(map).len()
}

fn clear(doc: &mut Doc) {
    let map = map(doc);
    let names: Vec<_> = doc.map(map).iter().map(|(name, _)| name.clone()).collect();
    names.iter().for_each(|name| doc.map_delete(map, name).unwrap());
}

fn put_type(doc: &mut Doc, parent: TypeId, name: &str, kind: TypeKind) -> TypeId {
    let made = doc.create(kind);
    doc.map_set(parent, &name.into(), New::Type(made)).unwrap();
    assert!(matches!(doc.map_get(parent, &name.into()), Some(Out::Type(own)) if own == made));
    made
}

/// What every user has under a name.
fn everywhere(world: &mut World, name: &str, want: &str) {
    (0..world.len()).for_each(|user| world.at(user, |doc| assert_eq!(at(doc, name), want)));
}

#[test]
fn basic_map_tests() {
    let mut world = init(3);
    world.disconnect(2);
    let check = |doc: &mut Doc| {
        assert_eq!(at(doc, "null"), "null");
        assert_eq!(at(doc, "number"), "1");
        assert_eq!(at(doc, "string"), r#""hello Y""#);
        assert_eq!(at(doc, "boolean0"), "false");
        assert_eq!(at(doc, "boolean1"), "true");
        assert_eq!(at(doc, "object"), r#"{"key":{"key2":"value"}}"#);
        assert_eq!(at(doc, "y-map"), r#"{"y-array":[-1,0]}"#);
        assert_eq!(size(doc), 7);
    };
    world.at(0, |doc| {
        put(doc, "null", "null");
        put(doc, "number", "1");
        put(doc, "string", r#""hello Y""#);
        put(doc, "object", r#"{"key":{"key2":"value"}}"#);
        let map = map(doc);
        let inner = put_type(doc, map, "y-map", TypeKind::Map);
        put(doc, "boolean1", "true");
        put(doc, "boolean0", "false");
        let array = put_type(doc, inner, "y-array", TypeKind::Array);
        doc.list_insert(array, 0, values("[0]")).unwrap();
        doc.list_insert(array, 0, values("[-1]")).unwrap();
        check(doc);
    });
    world.connect(2);
    world.flush_all();
    world.at(1, check);
    world.at(2, check);
    world.compare();
}

#[test]
fn get_and_set_of_map_property() {
    let mut world = init(2);
    world.at(0, |doc| {
        put(doc, "stuff", r#""stuffy""#);
        let map = map(doc);
        doc.map_set(map, &"undefined".into(), New::Any(Any::Undefined)).unwrap();
        put(doc, "null", "null");
        assert_eq!(at(doc, "stuff"), r#""stuffy""#);
    });
    world.flush_all();
    everywhere(&mut world, "stuff", r#""stuffy""#);
    everywhere(&mut world, "null", "null");
    for user in 0..2 {
        world.at(user, |doc| {
            let map = map(doc);
            let own = doc.map_get(map, &"undefined".into());
            assert!(matches!(own, Some(Out::Any(Any::Undefined))));
        });
    }
    world.compare();
}

#[test]
fn ymap_sets_ymap() {
    let mut world = init(2);
    world.at(0, |doc| {
        let map = map(doc);
        let inner = put_type(doc, map, "Map", TypeKind::Map);
        set(doc, inner, "one", "1");
        assert_eq!(get(doc, inner, "one"), "1");
    });
    world.compare();
}

#[test]
fn ymap_sets_yarray() {
    let mut world = init(2);
    world.at(0, |doc| {
        let map = map(doc);
        let inner = put_type(doc, map, "Array", TypeKind::Array);
        doc.list_insert(inner, 0, values("[1, 2, 3]")).unwrap();
        assert_eq!(json(doc, map).to_json(), r#"{"Array":[1,2,3]}"#);
    });
    world.compare();
}

#[test]
fn get_and_set_of_map_property_syncs() {
    let mut world = init(2);
    world.at(0, |doc| put(doc, "stuff", r#""stuffy""#));
    world.flush_all();
    everywhere(&mut world, "stuff", r#""stuffy""#);
    world.compare();
}

#[test]
fn get_and_set_of_map_property_with_conflict() {
    let mut world = init(3);
    world.at(0, |doc| put(doc, "stuff", r#""c0""#));
    world.at(1, |doc| put(doc, "stuff", r#""c1""#));
    world.flush_all();
    everywhere(&mut world, "stuff", r#""c1""#);
    world.compare();
}

#[test]
fn size_and_delete_of_map_property() {
    init(1).at(0, |doc| {
        put(doc, "stuff", r#""c0""#);
        put(doc, "otherstuff", r#""c1""#);
        assert_eq!(size(doc), 2);
        cut(doc, "stuff");
        assert_eq!(size(doc), 1);
        cut(doc, "otherstuff");
        assert_eq!(size(doc), 0);
    });
}

#[test]
fn get_and_set_and_delete_of_map_property() {
    let mut world = init(3);
    world.at(0, |doc| put(doc, "stuff", r#""c0""#));
    world.at(1, |doc| put(doc, "stuff", r#""c1""#));
    world.at(1, |doc| cut(doc, "stuff"));
    world.flush_all();
    everywhere(&mut world, "stuff", "");
    world.compare();
}

#[test]
fn set_and_clear_of_map_properties() {
    let mut world = init(1);
    world.at(0, |doc| {
        put(doc, "stuff", r#""c0""#);
        put(doc, "otherstuff", r#""c1""#);
        clear(doc);
        assert_eq!(size(doc), 0);
    });
    world.compare();
}

fn conflicts(world: &mut World) {
    for (user, own) in [(0, "c0"), (1, "c1"), (1, "c2"), (2, "c3")] {
        world.at(user, |doc| put(doc, "stuff", &format!("\"{own}\"")));
    }
    world.flush_all();
}

#[test]
fn set_and_clear_of_map_properties_with_conflicts() {
    let mut world = init(4);
    conflicts(&mut world);
    for user in 0..4 {
        world.at(user, |doc| put(doc, "otherstuff", &format!("\"c{user}\"")));
    }
    world.at(3, clear);
    world.flush_all();
    (0..4).for_each(|user| world.at(user, |doc| assert_eq!(size(doc), 0)));
    world.compare();
}

#[test]
fn get_and_set_of_map_property_with_three_conflicts() {
    let mut world = init(3);
    conflicts(&mut world);
    everywhere(&mut world, "stuff", r#""c3""#);
    world.compare();
}

#[test]
fn get_and_set_and_delete_of_map_property_with_three_conflicts() {
    let mut world = init(4);
    conflicts(&mut world);
    for (user, own) in [(0, "deleteme"), (1, "c1"), (2, "c2"), (3, "c3")] {
        world.at(user, |doc| put(doc, "stuff", &format!("\"{own}\"")));
    }
    world.at(3, |doc| cut(doc, "stuff"));
    world.flush_all();
    everywhere(&mut world, "stuff", "");
    world.compare();
}

fn name(random: &mut Random) -> &'static str {
    if random.bool() { "one" } else { "two" }
}

fn set_value(doc: &mut Doc, random: &mut Random) {
    let map = map(doc);
    let name = name(random).into();
    let value = Any::Str(random.utf16().as_str().into());
    doc.map_set(map, &name, New::Any(value)).unwrap();
}

fn set_type(doc: &mut Doc, random: &mut Random) {
    let map = map(doc);
    let name = name(random);
    if random.bool() {
        let inner = put_type(doc, map, name, TypeKind::Array);
        doc.list_insert(inner, 0, values("[1, 2, 3, 4]")).unwrap();
    } else {
        let inner = put_type(doc, map, name, TypeKind::Map);
        set(doc, inner, "deepkey", r#""deepvalue""#);
    }
}

fn delete(doc: &mut Doc, random: &mut Random) {
    cut(doc, name(random));
}

fn repeat(iterations: usize, seeds: u64) {
    let changes = [set_value, set_type, delete];
    (0..seeds).for_each(|seed| apply_random(&changes, iterations, seed + 1).compare());
}

#[test]
fn repeat_generating_ymap_tests_10() {
    repeat(3, 100);
}

#[test]
fn repeat_generating_ymap_tests_40() {
    repeat(40, 40);
}

#[test]
fn repeat_generating_ymap_tests_300() {
    repeat(300, 5);
}

#[test]
fn repeat_generating_ymap_tests_1000() {
    repeat(1000, 1);
}
