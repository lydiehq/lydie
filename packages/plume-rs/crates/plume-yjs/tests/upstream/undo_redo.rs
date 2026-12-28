use plume_model::Result;
use plume_yjs::*;

use crate::common::*;

/// The origin of an undo manager's own changes.
const OWN: Origin = Origin(1);

pub fn settle<M>(doc: &mut Doc, manager: &mut UndoManager<M>, now: f64) {
    while let Some(tx) = doc.next_transaction() {
        manager.after_transaction(doc, tx, now).unwrap();
        doc.finish_transaction(tx).unwrap();
    }
}

/// A document with an undo manager. The clock stands still, so all goes into one step until it is
/// told to stop.
struct Undoing {
    doc: Doc,
    manager: UndoManager<()>,
}

impl Undoing {
    fn new(doc: Doc, scope: Vec<TypeId>) -> Undoing {
        let mut doc = doc;
        doc.observe();
        Undoing { doc, manager: UndoManager::new(scope, OWN, vec![Origin::NONE]) }
    }

    fn run<T>(&mut self, run: impl FnOnce(&mut Doc) -> Result<T>) -> T {
        let result = run(&mut self.doc).unwrap();
        settle(&mut self.doc, &mut self.manager, 1000.0);
        result
    }

    fn stop(&mut self) {
        self.manager.stop_capturing();
    }

    fn undo(&mut self) -> bool {
        self.manager.undo(&mut self.doc).unwrap();
        settle(&mut self.doc, &mut self.manager, 1000.0);
        self.manager.undone().is_some()
    }

    fn redo(&mut self) -> bool {
        self.manager.redo(&mut self.doc).unwrap();
        settle(&mut self.doc, &mut self.manager, 1000.0);
        self.manager.undone().is_some()
    }

    fn json(&self, id: TypeId) -> String {
        json(&self.doc, id).to_json()
    }

    /// Both ways, as the test connector's `syncAll`.
    fn sync(&mut self, other: &mut Doc) {
        let theirs = other.encode_state(Some(&self.doc.encode_state_vector())).unwrap();
        self.run(|doc| doc.apply_update_from(&theirs, Origin(9)));
        other.apply_update(&self.doc.encode_state(None).unwrap()).unwrap();
    }
}

fn put(doc: &mut Doc, id: TypeId, index: u64, text: &str) -> Result<()> {
    doc.text_insert(id, index, Insert::Text(text.into()), None)
}

fn at(name: &str, value: f64) -> (plume_model::Str, New) {
    (name.into(), New::Any(Any::Number(value)))
}

#[test]
fn inconsistent_format() {
    let make = || {
        let mut doc = Doc::without_gc(1);
        let text = doc.get(&"text".into(), TypeKind::XmlText).unwrap();
        insert(&mut doc, text, 0, " After", r#"{"type":"text","italic":true}"#);
        insert(&mut doc, text, 0, "Test", r#"{"type":"text"}"#);
        insert(&mut doc, text, 0, "Merge ", r#"{"type":"text","bold":true}"#);
        (doc, text)
    };
    let check = |doc: &mut Doc, text| {
        doc.text_format(text, 0, 6, attributes(r#"{"bold":null}"#)).unwrap();
        doc.text_format(text, 6, 4, attributes(r#"{"type":"text"}"#)).unwrap();
        let after = r#"{"insert":" After","attributes":{"type":"text","italic":true}}"#;
        let first = r#"{"insert":"Merge Test","attributes":{"type":"text"}}"#;
        assert_eq!(even(&delta(doc, text)), even(&format!("[{first},{after}]")));
    };
    let (mut doc, text) = make();
    check(&mut doc, text);
    let mut copy = Doc::without_gc(2);
    copy.apply_update(&make().0.encode_state(None).unwrap()).unwrap();
    let text = copy.get(&"text".into(), TypeKind::XmlText).unwrap();
    check(&mut copy, text);
}

#[test]
fn infinite_capture_timeout() {
    let mut doc = Doc::new(1);
    let array = array(&mut doc);
    let mut own = Undoing::new(doc, vec![array]);
    own.manager.capture_timeout = f64::MAX;
    own.run(|doc| doc.list_insert(array, 0, values("[1,2,3]")));
    own.stop();
    own.run(|doc| doc.list_insert(array, 3, values("[4,5,6]")));
    own.undo();
    assert_eq!(own.json(array), "[1,2,3]");
}

#[test]
fn undo_text() {
    let mut doc = Doc::new(0);
    let id = text(&mut doc);
    let mut other = Doc::new(1);
    let theirs = text(&mut other);
    let mut own = Undoing::new(doc, vec![id]);
    let is = |own: &Undoing, want: &str| assert_eq!(own.json(id), format!("{want:?}"));
    own.run(|doc| put(doc, id, 0, "test"));
    own.run(|doc| doc.text_delete(id, 0, 4));
    own.undo();
    is(&own, "");
    own.run(|doc| put(doc, id, 0, "a"));
    own.stop();
    own.run(|doc| doc.text_delete(id, 0, 1));
    own.stop();
    own.undo();
    is(&own, "a");
    own.undo();
    is(&own, "");
    own.run(|doc| put(doc, id, 0, "abc"));
    put(&mut other, theirs, 0, "xyz").unwrap();
    own.sync(&mut other);
    own.undo();
    is(&own, "xyz");
    own.redo();
    is(&own, "abcxyz");
    own.sync(&mut other);
    other.text_delete(theirs, 0, 1).unwrap();
    own.sync(&mut other);
    own.undo();
    is(&own, "xyz");
    own.redo();
    is(&own, "bcxyz");
    own.run(|doc| doc.text_format(id, 1, 3, attributes(r#"{"bold":true}"#)));
    let marked = r#"[{"insert":"b"},{"insert":"cxy","attributes":{"bold":true}},{"insert":"z"}]"#;
    assert_eq!(delta(&own.doc, id), marked);
    own.undo();
    assert_eq!(delta(&own.doc, id), r#"[{"insert":"bcxyz"}]"#);
    own.redo();
    assert_eq!(delta(&own.doc, id), marked);
}

#[test]
fn empty_type_scope() {
    let mut doc = Doc::new(1);
    let array = array(&mut doc);
    let mut own = Undoing::new(doc, Vec::new());
    own.manager.scope.push(array);
    own.run(|doc| doc.list_insert(array, 0, values("[1]")));
    own.undo();
    assert!(own.doc.is_empty(array));
}

#[test]
fn global_scope() {
    let mut own = Undoing::new(Doc::new(1), Vec::new());
    own.manager.whole = true;
    let array = own.run(|doc| {
        let array = array(doc);
        doc.list_insert(array, 0, values("[1]")).map(|_| array)
    });
    own.undo();
    assert!(own.doc.is_empty(array));
}

#[test]
fn double_undo() {
    let mut doc = Doc::new(1);
    let text = text(&mut doc);
    put(&mut doc, text, 0, "1221").unwrap();
    let mut own = Undoing::new(doc, vec![text]);
    own.run(|doc| put(doc, text, 2, "3"));
    own.run(|doc| put(doc, text, 3, "3"));
    own.undo();
    own.undo();
    own.run(|doc| put(doc, text, 2, "3"));
    assert_eq!(own.json(text), r#""12321""#);
}

#[test]
fn undo_map() {
    let mut doc = Doc::new(0);
    let map0 = map(&mut doc);
    set(&mut doc, map0, "a", "0");
    let mut other = Doc::new(1);
    let map1 = map(&mut other);
    let mut own = Undoing::new(doc, vec![map0]);
    let put = |own: &mut Undoing, name: &str, json: &str| {
        own.run(|doc| {
            set(doc, map0, name, json);
            Ok(())
        });
    };
    let is = |own: &Undoing, name: &str, want: &str| assert_eq!(get(&own.doc, map0, name), want);
    put(&mut own, "a", "1");
    own.undo();
    is(&own, "a", "0");
    own.redo();
    is(&own, "a", "1");
    own.run(|doc| {
        let inner = doc.create(TypeKind::Map);
        doc.map_set(map0, &"a".into(), New::Type(inner))?;
        let (name, value) = at("x", 42.0);
        doc.map_set(inner, &name, value)
    });
    assert_eq!(own.json(map0), r#"{"a":{"x":42}}"#);
    own.undo();
    is(&own, "a", "1");
    own.redo();
    assert_eq!(own.json(map0), r#"{"a":{"x":42}}"#);
    own.sync(&mut other);
    set(&mut other, map1, "a", "44");
    own.sync(&mut other);
    own.undo();
    is(&own, "a", "44");
    own.redo();
    is(&own, "a", "44");
    put(&mut own, "b", r#""initial""#);
    own.stop();
    put(&mut own, "b", r#""val1""#);
    put(&mut own, "b", r#""val2""#);
    own.stop();
    own.undo();
    is(&own, "b", r#""initial""#);
}

#[test]
fn undo_array() {
    let mut doc = Doc::new(0);
    let array0 = array(&mut doc);
    let mut other = Doc::new(1);
    let array1 = array(&mut other);
    let mut own = Undoing::new(doc, vec![array0]);
    let is = |own: &Undoing, want: &str| assert_eq!(own.json(array0), want);
    own.run(|doc| doc.list_insert(array0, 0, values("[1,2,3]")));
    other.list_insert(array1, 0, values("[4,5,6]")).unwrap();
    own.sync(&mut other);
    is(&own, "[1,2,3,4,5,6]");
    own.undo();
    is(&own, "[4,5,6]");
    own.redo();
    is(&own, "[1,2,3,4,5,6]");
    own.sync(&mut other);
    other.list_delete(array1, 0, 1).unwrap();
    own.sync(&mut other);
    own.undo();
    is(&own, "[4,5,6]");
    own.redo();
    is(&own, "[2,3,4,5,6]");
    own.run(|doc| doc.list_delete(array0, 0, 5));
    let inner = own.run(|doc| {
        let inner = doc.create(TypeKind::Map);
        doc.list_insert(array0, 0, vec![New::Type(inner)]).map(|_| inner)
    });
    is(&own, "[{}]");
    own.stop();
    own.run(|doc| {
        let (name, value) = at("a", 1.0);
        doc.map_set(inner, &name, value)
    });
    is(&own, r#"[{"a":1}]"#);
    own.undo();
    is(&own, "[{}]");
    own.undo();
    is(&own, "[2,3,4,5,6]");
    own.redo();
    is(&own, "[{}]");
    own.redo();
    is(&own, r#"[{"a":1}]"#);
    own.sync(&mut other);
    let theirs = other.child_types(array1)[0];
    set(&mut other, theirs, "b", "2");
    own.sync(&mut other);
    let both = r#"[{"a":1,"b":2}]"#;
    is(&own, both);
    own.undo();
    is(&own, r#"[{"b":2}]"#);
    own.undo();
    is(&own, "[2,3,4,5,6]");
    own.redo();
    is(&own, r#"[{"b":2}]"#);
    own.redo();
    assert_eq!(even(&own.json(array0)), both);
}

#[test]
fn undo_xml() {
    let mut doc = Doc::new(1);
    let xml = xml(&mut doc);
    let mut own = Undoing::new(doc, vec![xml]);
    let (child, text) = own.run(|doc| {
        let child = doc.create(TypeKind::XmlElement("p".into()));
        doc.list_insert(xml, 0, vec![New::Type(child)])?;
        Ok((child, doc.create(TypeKind::XmlText)))
    });
    own.run(|doc| {
        put(doc, text, 0, "content")?;
        doc.list_insert(child, 0, vec![New::Type(text)])
    });
    let shown = |own: &Undoing| {
        let Some(child) = own.doc.first_type(xml) else { return String::new() };
        delta(&own.doc, own.doc.first_type(child).unwrap())
    };
    let plain = r#"[{"insert":"content"}]"#;
    let bold = r#"[{"insert":"con"},{"insert":"tent","attributes":{"bold":{}}}]"#;
    assert_eq!(shown(&own), plain);
    own.stop();
    own.run(|doc| doc.text_format(text, 3, 4, attributes(r#"{"bold":{}}"#)));
    assert_eq!(shown(&own), bold);
    own.undo();
    assert_eq!(shown(&own), plain);
    own.redo();
    assert_eq!(shown(&own), bold);
    own.run(|doc| doc.list_delete(xml, 0, 1));
    assert_eq!(shown(&own), "");
    own.undo();
    assert_eq!(shown(&own), bold);
}

/// `testUndoEvents` and `testUndoDoingStackItem`: what is kept with a step is there while it is taken back.
#[test]
fn undo_events() {
    let mut doc = Doc::new(1);
    let text = text(&mut doc);
    doc.observe();
    let mut manager = UndoManager::new(vec![text], OWN, vec![Origin::NONE]);
    let mut count = 0;
    let mut settle = |doc: &mut Doc, manager: &mut UndoManager<i32>| {
        let mut seen = None;
        while let Some(tx) = doc.next_transaction() {
            if doc.origin(tx) == OWN {
                seen = manager.current.as_ref().and_then(|item| item.meta);
            }
            if let Some(item) = manager.after_transaction(doc, tx, 1.0).unwrap() {
                item.meta = Some(count);
                count += 1;
            }
            doc.finish_transaction(tx).unwrap();
        }
        seen
    };
    put(&mut doc, text, 0, "abc").unwrap();
    assert_eq!(settle(&mut doc, &mut manager), None);
    manager.undo(&mut doc).unwrap();
    assert_eq!(settle(&mut doc, &mut manager), Some(0));
    assert_eq!(manager.undone().unwrap().meta, Some(0));
    manager.redo(&mut doc).unwrap();
    assert_eq!(settle(&mut doc, &mut manager), Some(1));
    assert_eq!(manager.undone().unwrap().meta, Some(1));
    assert!(manager.current.is_none());
}

#[test]
fn track_class() {
    let mut doc = Doc::new(1);
    let text = text(&mut doc);
    let mut own = Undoing::new(doc, vec![text]);
    own.manager.tracked = vec![OWN, Origin(42)];
    own.run(|doc| put(doc, text, 0, "not"));
    assert!(!own.undo());
    own.run(|doc| doc.transact_by(Origin(42), |doc| put(doc, text, 0, "abc")));
    assert!(own.undo());
    assert_eq!(own.json(text), r#""not""#);
}

#[test]
fn type_scope() {
    let mut doc = Doc::new(1);
    let array = array(&mut doc);
    let (one, two) = (doc.create(TypeKind::Text), doc.create(TypeKind::Text));
    doc.list_insert(array, 0, vec![New::Type(one), New::Type(two)]).unwrap();
    let mut own = Undoing::new(doc, vec![one]);
    own.run(|doc| put(doc, two, 0, "abc"));
    assert!(own.manager.undo_stack.is_empty());
    own.manager.scope.push(two);
    own.run(|doc| put(doc, two, 0, "abc"));
    assert_eq!(own.manager.undo_stack.len(), 1);
    own.undo();
    assert_eq!(own.json(two), r#""abc""#);
}

#[test]
fn undo_in_embed() {
    let mut doc = Doc::new(1);
    let text = text(&mut doc);
    let mut own = Undoing::new(doc, vec![text]);
    let inner = own.run(|doc| {
        let inner = doc.create(TypeKind::Text);
        put(doc, inner, 0, "initial text")?;
        let bold = Some(attributes(r#"{"bold":true}"#));
        doc.text_insert(text, 0, Insert::Type(inner), bold).map(|_| inner)
    });
    assert_eq!(own.json(inner), r#""initial text""#);
    own.stop();
    own.run(|doc| doc.text_delete(inner, 0, 12));
    own.run(|doc| put(doc, inner, 0, "other text"));
    assert_eq!(own.json(inner), r#""other text""#);
    own.undo();
    assert_eq!(own.json(inner), r#""initial text""#);
    own.undo();
    assert_eq!(own.doc.text_len(text), 0);
}

#[test]
fn undo_delete_filter() {
    let mut doc = Doc::new(1);
    let array = array(&mut doc);
    let mut own = Undoing::new(doc, vec![array]);
    own.manager.may_delete = Box::new(|doc, held| held.is_some_and(|id| doc.map(id).is_empty()));
    own.run(|doc| {
        let (one, two) = (doc.create(TypeKind::Map), doc.create(TypeKind::Map));
        set(doc, one, "hi", "1");
        doc.list_insert(array, 0, vec![New::Type(one), New::Type(two)])
    });
    own.undo();
    assert_eq!(own.json(array), r#"[{"hi":1}]"#);
}

#[test]
fn undo_until_change_performed() {
    let mut doc = Doc::new(1);
    let list = array(&mut doc);
    let (one, two) = (doc.create(TypeKind::Map), doc.create(TypeKind::Map));
    set(&mut doc, one, "hello", r#""world""#);
    set(&mut doc, two, "key", r#""value""#);
    doc.list_insert(list, 0, vec![New::Type(one)]).unwrap();
    doc.list_insert(list, 1, vec![New::Type(two)]).unwrap();
    let mut other = Doc::new(2);
    let theirs = array(&mut other);
    other.apply_update(&doc.encode_state(None).unwrap()).unwrap();
    let mut own = Undoing::new(doc, vec![list]);
    let mut second = Undoing::new(other, vec![theirs]);
    let sync = |one: &mut Undoing, two: &mut Undoing| {
        let update = one.doc.encode_state(None).unwrap();
        two.run(|doc| doc.apply_update_from(&update, Origin(9)));
        let update = two.doc.encode_state(None).unwrap();
        one.run(|doc| doc.apply_update_from(&update, Origin(9)));
    };
    let put = |own: &mut Undoing, id, name: &str, json: &str| {
        own.run(|doc| {
            set(doc, id, name, json);
            Ok(())
        });
    };
    put(&mut own, two, "key", r#""value modified""#);
    own.stop();
    put(&mut own, one, "hello", r#""world modified""#);
    sync(&mut own, &mut second);
    second.run(|doc| doc.list_delete(theirs, 0, 1));
    sync(&mut own, &mut second);
    second.undo();
    sync(&mut own, &mut second);
    own.undo();
    assert_eq!(get(&own.doc, two, "key"), r#""value""#);
}

/// Three or four versions of a value in a map in a map, each undone and redone.
fn nested(steps: &[&str]) {
    let mut doc = Doc::without_gc(1);
    let design = map(&mut doc);
    let mut own = Undoing::new(doc, vec![design]);
    own.manager.capture_timeout = 0.0;
    let mut holder = None;
    for step in steps {
        own.run(|doc| {
            doc.transact(|doc| {
                let block = doc.create(TypeKind::Map);
                set(doc, block, "text", &format!("{step:?}"));
                let text = holder.unwrap_or_else(|| doc.create(TypeKind::Map));
                doc.map_set(text, &"blocks".into(), New::Type(block))?;
                if holder.is_none() {
                    holder = Some(text);
                    doc.map_set(design, &"text".into(), New::Type(text))?;
                }
                Ok(())
            })
        });
    }
    let shown = |step: &str| format!(r#"{{"text":{{"blocks":{{"text":{step:?}}}}}}}"#);
    for step in steps.iter().rev().skip(1) {
        own.undo();
        assert_eq!(own.json(design), shown(step));
    }
    own.undo();
    assert_eq!(own.json(design), "{}");
    for step in steps {
        own.redo();
        assert_eq!(own.json(design), shown(step));
    }
}

#[test]
fn undo_nested_undo_issue() {
    nested(&["Type Something", "Something", "Something Else"]);
}

#[test]
fn undo_block_bug() {
    nested(&["1", "2", "3", "4"]);
}

#[test]
fn consecutive_redo_bug() {
    let mut doc = Doc::new(1);
    let root = map(&mut doc);
    let mut own = Undoing::new(doc, vec![root]);
    let point = own.run(|doc| {
        let point = doc.create(TypeKind::Map);
        set(doc, point, "x", "0");
        set(doc, point, "y", "0");
        doc.map_set(root, &"a".into(), New::Type(point)).map(|_| point)
    });
    own.stop();
    for own_value in ["100", "200", "300"] {
        for name in ["x", "y"] {
            own.run(|doc| {
                set(doc, point, name, own_value);
                Ok(())
            });
        }
        own.stop();
    }
    let shown = |value: u32| format!(r#"{{"a":{{"x":{value},"y":{value}}}}}"#);
    for value in [200, 100, 0] {
        own.undo();
        assert_eq!(own.json(root), shown(value));
    }
    own.undo();
    assert_eq!(own.json(root), "{}");
    for value in [0, 100, 200, 300] {
        own.redo();
        assert_eq!(own.json(root), shown(value));
    }
}

fn element(doc: &mut Doc, fragment: TypeId, names: &[(&str, &str)]) -> Result<()> {
    let made = doc.create(TypeKind::XmlElement("test-node".into()));
    for (name, value) in names {
        doc.map_set(made, &(*name).into(), New::Any(Any::Str((*value).into())))?;
    }
    doc.list_insert(fragment, 0, vec![New::Type(made)])
}

#[test]
fn undo_xml_bug() {
    let mut doc = Doc::new(1);
    let fragment = doc.get_xml_fragment("t").unwrap();
    let mut own = Undoing::new(doc, vec![fragment]);
    own.manager.capture_timeout = 0.0;
    own.run(|doc| doc.transact(|doc| element(doc, fragment, &[("a", "100"), ("b", "0")])));
    for changes in [&[("a", "200")][..], &[("a", "180"), ("b", "50")]] {
        own.run(|doc| {
            doc.transact(|doc| {
                let made = doc.child_types(fragment)[0];
                for (name, value) in changes {
                    doc.map_set(made, &(*name).into(), New::Any(Any::Str((*value).into())))?;
                }
                Ok(())
            })
        });
    }
    for _ in 0..3 {
        own.undo();
    }
    for _ in 0..3 {
        own.redo();
    }
    let made = own.doc.child_types(fragment)[0];
    assert_eq!(even(&own.json(made)), r#"[{"a":"180","b":"50"},[]]"#);
}

#[test]
fn undo_delete_text_format() {
    let mut doc = Doc::new(1);
    let id = text(&mut doc);
    put(&mut doc, id, 0, "Attack ships on fire off the shoulder of Orion.").unwrap();
    let mut other = Doc::new(2);
    let theirs = text(&mut other);
    let mut own = Undoing::new(doc, vec![id]);
    let send = |own: &Undoing, other: &mut Doc| {
        other.apply_update(&own.doc.encode_state(None).unwrap()).unwrap();
    };
    send(&own, &mut other);
    own.run(|doc| doc.text_format(id, 13, 7, attributes(r#"{"bold":true}"#)));
    own.stop();
    send(&own, &mut other);
    own.run(|doc| doc.text_format(id, 16, 4, attributes(r#"{"bold":null}"#)));
    own.stop();
    send(&own, &mut other);
    own.undo();
    send(&own, &mut other);
    let want = concat!(
        r#"[{"insert":"Attack ships "},{"insert":"on fire","attributes":{"bold":true}},"#,
        r#"{"insert":" off the shoulder of Orion."}]"#
    );
    assert_eq!(delta(&own.doc, id), want);
    assert_eq!(delta(&other, theirs), want);
}

#[test]
fn behavior_of_ignoreremotemapchanges_property() {
    let mut doc = Doc::new(1);
    let mine = map(&mut doc);
    let mut other = Doc::new(2);
    let theirs = map(&mut other);
    let mut own = Undoing::new(doc, vec![mine]);
    own.manager.ignore_remote_map_changes = true;
    for value in 1..5 {
        if value % 2 == 1 {
            own.run(|doc| {
                set(doc, mine, "x", &value.to_string());
                Ok(())
            });
        } else {
            set(&mut other, theirs, "x", &value.to_string());
        }
        own.sync(&mut other);
    }
    own.undo();
    own.sync(&mut other);
    assert_eq!(get(&own.doc, mine, "x"), "2");
    assert_eq!(get(&other, theirs, "x"), "2");
}

#[test]
fn special_deletion_case() {
    let mut doc = Doc::new(1);
    let fragment = doc.get_xml_fragment("").unwrap();
    let mut own = Undoing::new(doc, vec![fragment]);
    own.manager.tracked = vec![OWN, Origin(5)];
    own.run(|doc| doc.transact(|doc| element(doc, fragment, &[("a", "1"), ("b", "2")])));
    let shown = r#"[{},[[{"a":"1","b":"2"},[]]]]"#;
    assert_eq!(even(&own.json(fragment)), shown);
    own.run(|doc| {
        doc.transact_by(Origin(5), |doc| {
            let made = doc.child_types(fragment)[0];
            doc.map_set(made, &"b".into(), New::Any(Any::Str("3".into())))?;
            doc.list_delete(fragment, 0, 1)
        })
    });
    assert_eq!(own.json(fragment), "[{},[]]");
    own.undo();
    assert_eq!(even(&own.json(fragment)), shown);
}

#[test]
fn undo_delete_in_map() {
    let mut doc = Doc::new(1);
    let map = map(&mut doc);
    let mut own = Undoing::new(doc, vec![map]);
    own.manager.capture_timeout = 0.0;
    let steps = [Some("a"), None, Some("b"), None, Some("c"), None, Some("d")];
    for step in steps {
        own.run(|doc| match step {
            Some(value) => doc.map_set(map, &"a".into(), New::Any(Any::Str(value.into()))),
            None => doc.map_delete(map, &"a".into()),
        });
    }
    for step in steps.iter().rev().skip(1) {
        own.undo();
        let want = step.map_or("{}".to_string(), |value| format!(r#"{{"a":"{value}"}}"#));
        assert_eq!(own.json(map), want);
    }
}

#[test]
fn undo_set_attribute_and_delete_syncs_attributes() {
    let mut doc = Doc::new(1);
    let root = doc.get(&"sharedRoot".into(), TypeKind::XmlText).unwrap();
    let button = doc.create(TypeKind::XmlText);
    set(&mut doc, button, "type", r#""button""#);
    set(&mut doc, button, "test", "true");
    put(&mut doc, button, 0, "Click me").unwrap();
    doc.text_insert(root, 0, Insert::Type(button), None).unwrap();
    let mut own = Undoing::new(doc, vec![root]);
    own.run(|doc| {
        set(doc, button, "type", r#""paragraph""#);
        Ok(())
    });
    own.run(|doc| doc.text_delete(root, 0, 1));
    own.undo();
    let check = |doc: &Doc, root: TypeId| {
        let [Delta { insert: Insert::Type(found), .. }] = &doc.delta(root)[..] else { panic!() };
        assert_eq!(get(doc, *found, "type"), r#""button""#);
        assert_eq!(get(doc, *found, "test"), "true");
        assert_eq!(json(doc, *found).to_json(), r#""Click me""#);
    };
    check(&own.doc, root);
    let mut other = Doc::new(2);
    other.apply_update(&own.doc.encode_state(None).unwrap()).unwrap();
    let theirs = other.get(&"sharedRoot".into(), TypeKind::XmlText).unwrap();
    check(&other, theirs);
}
