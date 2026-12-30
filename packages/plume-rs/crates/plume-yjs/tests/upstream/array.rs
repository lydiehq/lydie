use plume_yjs::{Any, Doc, New, Out, TypeKind};

use crate::common::*;

fn put(doc: &mut Doc, index: u64, items: &str) {
    let array = array(doc);
    doc.list_insert(array, index, values(items)).unwrap();
}

fn cut(doc: &mut Doc, index: u64, len: u64) {
    let array = array(doc);
    doc.list_delete(array, index, len).unwrap();
}

fn all(doc: &mut Doc) -> String {
    let array = array(doc);
    assert_eq!(doc.len(array), doc.list(array).len() as u64);
    json(doc, array).to_json()
}

#[test]
fn basic_update() {
    let (mut one, mut two) = (Doc::default(), Doc::default());
    put(&mut one, 0, r#"["hi"]"#);
    two.apply_update(&one.encode_state(None).unwrap()).unwrap();
    assert_eq!(all(&mut two), r#"["hi"]"#);
}

#[test]
fn length_issue() {
    let mut doc = Doc::default();
    put(&mut doc, 0, "[0, 1, 2, 3]");
    cut(&mut doc, 0, 1);
    put(&mut doc, 0, "[0]");
    all(&mut doc);
    let run = doc.transact(|doc| {
        for at in [1, 2] {
            cut(doc, at, 1);
            all(doc);
            put(doc, at, &format!("[{at}]"));
            all(doc);
        }
        Ok(())
    });
    run.unwrap();
    all(&mut doc);
    cut(&mut doc, 1, 1);
    all(&mut doc);
    put(&mut doc, 1, "[1]");
    assert_eq!(all(&mut doc), "[0,1,2,3]");
}

#[test]
fn length_issue_2() {
    let mut doc = Doc::default();
    put(&mut doc, 0, r#"["group2"]"#);
    put(&mut doc, 1, r#"["rectangle3"]"#);
    let run = doc.transact(|doc| {
        cut(doc, 0, 1);
        put(doc, 0, r#"["rectangle3"]"#);
        Ok(())
    });
    run.unwrap();
    cut(&mut doc, 1, 1);
    put(&mut doc, 1, r#"["ellipse4"]"#);
    put(&mut doc, 2, r#"["ellipse3"]"#);
    put(&mut doc, 3, r#"["ellipse2"]"#);
    let run = doc.transact(|doc| {
        doc.transact(|doc| {
            let array = array(doc);
            assert!(doc.list_insert(array, 5, values(r#"["rectangle2"]"#)).is_err());
            put(doc, 4, r#"["rectangle2"]"#);
            Ok(())
        })?;
        doc.transact(|doc| {
            cut(doc, 4, 1);
            Ok(())
        })
    });
    run.unwrap();
    assert_eq!(all(&mut doc), r#"["rectangle3","ellipse4","ellipse3","ellipse2"]"#);
}

#[test]
fn delete_insert() {
    let mut world = init(2);
    world.at(0, |doc| {
        cut(doc, 0, 0);
        let array = array(doc);
        assert!(doc.list_delete(array, 1, 1).is_err());
        put(doc, 0, r#"["A"]"#);
        cut(doc, 1, 0);
    });
    world.compare();
}

#[test]
fn insert_three_elements_try_reget_property() {
    let mut world = init(2);
    world.at(0, |doc| {
        put(doc, 0, "[1, true, false]");
        assert_eq!(all(doc), "[1,true,false]");
    });
    world.flush_all();
    world.at(1, |doc| assert_eq!(all(doc), "[1,true,false]"));
    world.compare();
}

#[test]
fn concurrent_insert_with_three_conflicts() {
    let mut world = init(3);
    (0..3).for_each(|user| world.at(user, |doc| put(doc, 0, &format!("[{user}]"))));
    world.compare();
}

#[test]
fn concurrent_insert_delete_with_three_conflicts() {
    let mut world = init(3);
    world.at(0, |doc| put(doc, 0, r#"["x", "y", "z"]"#));
    world.flush_all();
    world.at(0, |doc| put(doc, 1, "[0]"));
    world.at(1, |doc| cut(doc, 0, 1));
    world.at(1, |doc| cut(doc, 1, 1));
    world.at(2, |doc| put(doc, 1, "[2]"));
    world.compare();
}

#[test]
fn insertions_in_late_sync() {
    let mut world = init(3);
    world.at(0, |doc| put(doc, 0, r#"["x", "y"]"#));
    world.flush_all();
    world.disconnect(1);
    world.disconnect(2);
    (0..3).for_each(|user| world.at(user, |doc| put(doc, 1, &format!("[\"user{user}\"]"))));
    world.connect(1);
    world.connect(2);
    world.flush_all();
    world.compare();
}

#[test]
fn disconnect_really_prevents_sending_messages() {
    let mut world = init(3);
    world.at(0, |doc| put(doc, 0, r#"["x", "y"]"#));
    world.flush_all();
    world.disconnect(1);
    world.disconnect(2);
    for user in 0..2 {
        world.at(user, |doc| {
            put(doc, 1, &format!("[\"user{user}\"]"));
            assert_eq!(all(doc), format!(r#"["x","user{user}","y"]"#));
        });
    }
    world.connect(1);
    world.connect(2);
    world.compare();
}

#[test]
fn deletions_in_late_sync() {
    let mut world = init(2);
    world.at(0, |doc| put(doc, 0, r#"["x", "y"]"#));
    world.flush_all();
    world.disconnect(1);
    world.at(1, |doc| cut(doc, 1, 1));
    world.at(0, |doc| cut(doc, 0, 2));
    world.connect(1);
    world.compare();
}

#[test]
fn insert_then_merge_delete_on_sync() {
    let mut world = init(2);
    world.at(0, |doc| put(doc, 0, r#"["x", "y", "z"]"#));
    world.flush_all();
    world.disconnect(0);
    world.at(1, |doc| cut(doc, 0, 3));
    world.connect(0);
    world.compare();
}

#[test]
fn garbage_collector() {
    let mut world = init(3);
    world.at(0, |doc| put(doc, 0, r#"["x", "y", "z"]"#));
    world.flush_all();
    world.disconnect(0);
    world.at(0, |doc| cut(doc, 0, 3));
    world.connect(0);
    world.flush_all();
    world.compare();
}

#[test]
fn iterating_array_containing_types() {
    let mut doc = Doc::default();
    let array = array(&mut doc);
    for index in 0..10 {
        let map = doc.create(TypeKind::Map);
        set(&mut doc, map, "value", &index.to_string());
        doc.list_insert(array, index, vec![New::Type(map)]).unwrap();
    }
    for (index, map) in doc.child_types(array).into_iter().enumerate() {
        assert_eq!(get(&doc, map, "value"), index.to_string());
    }
}

fn insert_values(doc: &mut Doc, random: &mut Random) {
    let array = array(doc);
    let number = random.int(0, 1 << 30);
    let count = random.int(1, 4) as usize;
    let index = random.int(0, doc.len(array));
    let mut want: Vec<String> =
        doc.list(array).iter().map(|own| value(doc, own).to_json()).collect();
    let new = vec![New::Any(Any::Number(number as f64)); count];
    doc.list_insert(array, index, new).unwrap();
    let at = index as usize;
    want.splice(at..at, vec![number.to_string(); count]);
    assert_eq!(all(doc), format!("[{}]", want.join(",")));
}

fn insert_type_array(doc: &mut Doc, random: &mut Random) {
    let array = array(doc);
    let index = random.int(0, doc.len(array));
    let inner = doc.create(TypeKind::Array);
    doc.list_insert(array, index, vec![New::Type(inner)]).unwrap();
    assert!(matches!(doc.list_get(array, index), Some(Out::Type(own)) if own == inner));
    doc.list_insert(inner, 0, values("[1, 2, 3, 4]")).unwrap();
}

fn insert_type_map(doc: &mut Doc, random: &mut Random) {
    let array = array(doc);
    let index = random.int(0, doc.len(array));
    let map = doc.create(TypeKind::Map);
    doc.list_insert(array, index, vec![New::Type(map)]).unwrap();
    ["42", "43", "44"].iter().for_each(|own| set(doc, map, "someprop", own));
}

fn insert_type_null(doc: &mut Doc, random: &mut Random) {
    let array = array(doc);
    let index = random.int(0, doc.len(array));
    doc.list_insert(array, index, vec![New::Any(Any::Null)]).unwrap();
}

fn delete(doc: &mut Doc, random: &mut Random) {
    let array = array(doc);
    let len = doc.len(array);
    if len == 0 {
        return;
    }
    let at = random.int(0, len - 1);
    let count = random.int(1, 2.min(len - at));
    if random.bool() {
        if let Some(Out::Type(inner)) = doc.list_get(array, at)
            && *doc.kind(inner) == TypeKind::Array
            && !doc.is_empty(inner)
        {
            let len = doc.len(inner);
            let at = random.int(0, len - 1);
            let count = random.int(0, 2.min(len - at));
            doc.list_delete(inner, at, count).unwrap();
        }
        return;
    }
    let mut want: Vec<String> =
        doc.list(array).iter().map(|own| value(doc, own).to_json()).collect();
    doc.list_delete(array, at, count).unwrap();
    want.drain(at as usize..(at + count) as usize);
    assert_eq!(all(doc), format!("[{}]", want.join(",")));
}

fn repeat(iterations: usize, seeds: u64) {
    let changes = [insert_values, insert_type_array, insert_type_map, insert_type_null, delete];
    (0..seeds).for_each(|seed| apply_random(&changes, iterations, seed + 1).compare());
}

#[test]
fn repeat_generating_yarray_tests_6() {
    repeat(6, 100);
}

#[test]
fn repeat_generating_yarray_tests_40() {
    repeat(40, 40);
}

#[test]
fn repeat_generating_yarray_tests_300() {
    repeat(300, 5);
}

#[test]
fn repeat_generating_yarray_tests_1000() {
    repeat(1000, 1);
}
