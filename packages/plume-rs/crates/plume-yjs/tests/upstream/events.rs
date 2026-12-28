//! The tests of events in y-array.js, y-map.js, y-text.js and y-xml.js.

use plume_model::{Result, Value};
use plume_yjs::*;

use crate::common::*;

/// Every event a deep observer of a type got, as it was told.
#[derive(Debug, Clone)]
struct Event {
    target: TypeId,
    path: Vec<Step>,
    names: Vec<String>,
    list: bool,
    keys: Vec<(String, Action, Option<String>)>,
    delta: String,
}

fn shown(doc: &Doc, change: &Change) -> Value {
    match change {
        Change::Insert(held) => {
            let held = held.iter().map(|own| value(doc, own)).collect();
            Value::object([("insert", Value::array(held))])
        }
        Change::Retain(count) => Value::object([("retain", (*count as f64).into())]),
        Change::Delete(count) => Value::object([("delete", (*count as f64).into())]),
        Change::Format(count, own) => {
            let own = Value::Object(own.clone().into());
            Value::object([("retain", (*count as f64).into()), ("attributes", own)])
        }
        Change::Text(insert, own) => {
            let insert = match insert {
                Insert::Text(text) => text.clone().into(),
                Insert::Embed(value) => value.clone(),
                Insert::Type(id) => json(doc, *id),
            };
            match own {
                Some(own) => {
                    let own = Value::Object(own.clone().into());
                    Value::object([("insert", insert), ("attributes", own)])
                }
                None => Value::object([("insert", insert)]),
            }
        }
    }
}

/// Finishes what is going on in an observed document, and gives each call of `of`'s deep observer.
fn settle(doc: &mut Doc, of: TypeId) -> Vec<Vec<Event>> {
    let mut calls = Vec::new();
    while let Some(tx) = doc.next_transaction() {
        let mut events = Vec::new();
        for target in doc.deep_events(tx, of) {
            let (names, list) = doc.changed_names(tx, target);
            let keys = doc.event_keys(tx, target);
            let keys = keys.iter().map(|(name, change)| {
                let old = change.old.as_ref().map(|old| value(doc, old).to_json());
                (name.to_string_lossy(), change.action, old)
            });
            let keys = keys.collect();
            let delta = doc.event_delta(tx, target).unwrap();
            let delta = Value::array(delta.iter().map(|own| shown(doc, own)).collect());
            events.push(Event {
                target,
                path: doc.path(of, target),
                names: names.iter().map(|name| name.to_string_lossy()).collect(),
                list,
                keys,
                delta: delta.to_json(),
            });
        }
        if !events.is_empty() {
            calls.push(events);
        }
        doc.finish_transaction(tx).unwrap();
    }
    calls
}

struct Watched {
    doc: Doc,
    of: TypeId,
}

impl Watched {
    fn new(open: fn(&mut Doc) -> TypeId) -> Watched {
        let mut doc = Doc::new(1);
        let of = open(&mut doc);
        doc.observe();
        Watched { doc, of }
    }

    fn calls(&mut self, run: impl FnOnce(&mut Doc, TypeId) -> Result<()>) -> Vec<Vec<Event>> {
        run(&mut self.doc, self.of).unwrap();
        settle(&mut self.doc, self.of)
    }

    /// The one event there is.
    fn event(&mut self, run: impl FnOnce(&mut Doc, TypeId) -> Result<()>) -> Event {
        let mut calls = self.calls(run);
        assert_eq!((calls.len(), calls[0].len()), (1, 1));
        calls.remove(0).remove(0)
    }
}

fn number(number: f64) -> New {
    New::Any(Any::Number(number))
}

fn name(name: &str) -> Step {
    Step::Name(name.into())
}

#[test]
fn insert_and_delete_events() {
    let mut own = Watched::new(array);
    let event = own.event(|doc, of| doc.list_insert(of, 0, values("[0,1,2]")));
    assert_eq!(event.delta, r#"[{"insert":[0,1,2]}]"#);
    assert_eq!(own.event(|doc, of| doc.list_delete(of, 0, 1)).delta, r#"[{"delete":1}]"#);
    assert_eq!(own.event(|doc, of| doc.list_delete(of, 0, 2)).delta, r#"[{"delete":2}]"#);
}

#[test]
fn nested_observer_events() {
    let mut own = Watched::new(array);
    own.doc.list_insert(own.of, 0, vec![number(0.0)]).unwrap();
    let mut seen = Vec::new();
    while let Some(tx) = own.doc.next_transaction() {
        assert_eq!(own.doc.deep_events(tx, own.of), [own.of]);
        if own.doc.len(own.of) == 1 {
            own.doc.list_insert(own.of, 1, vec![number(1.0)]).unwrap();
            seen.push(0);
        } else {
            seen.push(1);
        }
        own.doc.finish_transaction(tx).unwrap();
    }
    assert_eq!(seen, [0, 1]);
    assert_eq!(json(&own.doc, own.of).to_json(), "[0,1]");
}

#[test]
fn insert_and_delete_events_for_types() {
    let mut own = Watched::new(array);
    let event = own.event(|doc, of| {
        let inner = doc.create(TypeKind::Array);
        doc.list_insert(of, 0, vec![New::Type(inner)])
    });
    assert_eq!(event.delta, r#"[{"insert":[[]]}]"#);
    assert_eq!(own.event(|doc, of| doc.list_delete(of, 0, 1)).delta, r#"[{"delete":1}]"#);
}

#[test]
fn insert_and_delete_events_for_types_2() {
    let mut own = Watched::new(array);
    own.event(|doc, of| {
        let inner = doc.create(TypeKind::Map);
        doc.list_insert(of, 0, vec![New::Any(Any::Str("hi".into())), New::Type(inner)])
    });
    own.event(|doc, of| doc.list_delete(of, 1, 1));
}

#[test]
fn observe_deep_event_order() {
    let mut own = Watched::new(array);
    own.event(|doc, of| {
        let inner = doc.create(TypeKind::Map);
        doc.list_insert(of, 0, vec![New::Type(inner)])
    });
    let calls = own.calls(|doc, of| {
        doc.transact(|doc| {
            let inner = doc.child_types(of)[0];
            doc.map_set(inner, &"a".into(), New::Any(Any::Str("a".into())))?;
            doc.list_insert(of, 0, vec![number(0.0)])
        })
    });
    let paths: Vec<_> = calls[0].iter().map(|event| event.path.clone()).collect();
    assert_eq!(paths, [vec![], vec![Step::Index(1)]]);
}

#[test]
fn observedeep_indexes() {
    let mut own = Watched::new(map);
    own.event(|doc, of| {
        let inner = doc.create(TypeKind::Array);
        doc.map_set(of, &"my-array".into(), New::Type(inner))
    });
    let event = own.event(|doc, of| {
        let Some(Out::Type(inner)) = doc.map_get(of, &"my-array".into()) else { panic!() };
        let map = doc.create(TypeKind::Map);
        let items = [values(r#"["a","b","c"]"#), vec![New::Type(map)]].concat();
        doc.list_insert(inner, 0, items)
    });
    let inner = event.target;
    let event = own.event(|doc, _| {
        let map = doc.child_types(inner)[0];
        doc.map_set(map, &"hello".into(), New::Any(Any::Str("world".into())))
    });
    assert_eq!(event.path, [name("my-array"), Step::Index(3)]);
}

#[test]
fn change_event_of_an_array() {
    let mut own = Watched::new(array);
    let event = own.event(|doc, of| {
        let inner = doc.create(TypeKind::Array);
        doc.list_insert(of, 0, [vec![New::Type(inner)], values(r#"[4,"dtrn"]"#)].concat())
    });
    assert_eq!(event.delta, r#"[{"insert":[[],4,"dtrn"]}]"#);
    assert_eq!(own.event(|doc, of| doc.list_delete(of, 0, 2)).delta, r#"[{"delete":2}]"#);
    let event = own.event(|doc, of| doc.list_insert(of, 1, vec![number(0.1)]));
    assert_eq!(event.delta, r#"[{"retain":1},{"insert":[0.1]}]"#);
}

#[test]
fn new_child_does_not_emit_event_in_transaction() {
    let mut own = Watched::new(array);
    let calls = own.calls(|doc, of| {
        doc.transact(|doc| {
            let inner = doc.create(TypeKind::Map);
            doc.list_insert(of, 0, vec![New::Type(inner)])?;
            doc.map_set(inner, &"tst".into(), number(42.0))
        })
    });
    let targets: Vec<_> = calls[0].iter().map(|event| event.target).collect();
    assert_eq!(targets, [own.of]);
}

#[test]
fn event_target_is_set_correctly_on_local() {
    let mut own = Watched::new(array);
    let event = own.event(|doc, of| doc.list_insert(of, 0, values(r#"["stuff"]"#)));
    assert_eq!(event.target, own.of);
}

#[test]
fn event_target_is_set_correctly_on_remote() {
    let mut other = Doc::new(2);
    let theirs = array(&mut other);
    other.list_insert(theirs, 0, values(r#"["stuff"]"#)).unwrap();
    let update = other.encode_state(None).unwrap();
    let mut own = Watched::new(array);
    let event = own.event(|doc, _| doc.apply_update(&update));
    assert_eq!((event.target, event.list), (own.of, true));
}

#[test]
fn observe_deep_properties() {
    let mut other = Doc::new(2);
    let theirs = map(&mut other);
    let inner = other.create(TypeKind::Map);
    other.map_set(theirs, &"map".into(), New::Type(inner)).unwrap();
    let mut own = Watched::new(map);
    let update = other.encode_state(None).unwrap();
    own.event(|doc, _| doc.apply_update(&update));
    let deep = other.create(TypeKind::Map);
    other.map_set(inner, &"deepmap".into(), New::Type(deep)).unwrap();
    let update = other.encode_state(None).unwrap();
    let event = own.event(|doc, _| doc.apply_update(&update));
    assert_eq!(event.names, ["deepmap"]);
    assert_eq!(event.path, [name("map")]);
    let Some(Out::Type(found)) = own.doc.map_get(event.target, &"deepmap".into()) else { panic!() };
    assert_eq!(own.doc.id_of(found), other.id_of(deep));
}

#[test]
fn observers_using_observedeep() {
    let mut own = Watched::new(map);
    let mut paths = Vec::new();
    let inner = own.doc.create(TypeKind::Map);
    let list = own.doc.create(TypeKind::Array);
    paths.push(own.event(|doc, of| doc.map_set(of, &"map".into(), New::Type(inner))).path);
    paths.push(own.event(|doc, _| doc.map_set(inner, &"array".into(), New::Type(list))).path);
    paths.push(own.event(|doc, _| doc.list_insert(list, 0, values(r#"["content"]"#))).path);
    assert_eq!(paths, [vec![], vec![name("map")], vec![name("map"), name("array")]]);
}

#[test]
fn paths_of_sibling_events() {
    let mut own = Watched::new(map);
    let inner = own.doc.create(TypeKind::Map);
    let text = own.doc.create(TypeKind::Text);
    insert(&mut own.doc, text, 0, "initial", "");
    own.event(|doc, of| doc.map_set(of, &"map".into(), New::Type(inner)));
    own.event(|doc, _| doc.map_set(inner, &"text1".into(), New::Type(text)));
    let calls = own.calls(|doc, _| {
        doc.transact(|doc| {
            insert(doc, text, 0, "post-", "");
            let more = doc.create(TypeKind::Text);
            insert(doc, more, 0, "new", "");
            doc.map_set(inner, &"text2".into(), New::Type(more))
        })
    });
    let paths: Vec<_> = calls[0].iter().map(|event| event.path.clone()).collect();
    assert_eq!(paths, [vec![name("map")], vec![name("map"), name("text1")]]);
}

#[test]
fn deep_event_paths_with_multiple_deep_observers() {
    let mut own = Watched::new(map);
    let (b, c) = (own.doc.create(TypeKind::Map), own.doc.create(TypeKind::Map));
    own.event(|doc, of| doc.map_set(of, &"b".into(), New::Type(b)));
    own.event(|doc, of| doc.map_set(of, &"c".into(), New::Type(c)));
    let set = own.doc.transact(|doc| {
        doc.map_set(b, &"foo".into(), number(1.0))?;
        doc.map_set(c, &"foo".into(), number(1.0))
    });
    set.unwrap();
    let tx = own.doc.next_transaction().unwrap();
    assert_eq!(own.doc.deep_events(tx, own.of), [b, c]);
    assert_eq!(own.doc.path(own.of, b), [name("b")]);
    assert_eq!(own.doc.path(own.of, c), [name("c")]);
    assert_eq!(own.doc.deep_events(tx, c), [c]);
    assert_eq!(own.doc.path(c, c), []);
    own.doc.finish_transaction(tx).unwrap();
}

#[test]
fn throws_add_and_update_and_delete_events() {
    let mut own = Watched::new(map);
    let mut changed = |value: Option<New>| {
        let event = own.event(|doc, of| match value {
            Some(value) => doc.map_set(of, &"stuff".into(), value),
            None => doc.map_delete(of, &"stuff".into()),
        });
        assert_eq!((event.target, event.names), (own.of, vec!["stuff".to_string()]));
    };
    changed(Some(number(4.0)));
    changed(Some(number(5.0)));
    changed(None);
}

#[test]
fn throws_delete_events_on_clear() {
    let mut own = Watched::new(map);
    own.event(|doc, of| doc.map_set(of, &"stuff".into(), number(4.0)));
    own.event(|doc, of| {
        let inner = doc.create(TypeKind::Array);
        doc.map_set(of, &"otherstuff".into(), New::Type(inner))
    });
    let event = own.event(|doc, of| {
        doc.transact(|doc| {
            doc.map_delete(of, &"stuff".into())?;
            doc.map_delete(of, &"otherstuff".into())
        })
    });
    assert_eq!(event.names, ["stuff", "otherstuff"]);
}

#[test]
fn change_event_of_a_map() {
    let mut own = Watched::new(map);
    let mut keys = |steps: &[(&str, Option<f64>)]| {
        let event = own.event(|doc, of| {
            doc.transact(|doc| {
                for (name, value) in steps {
                    match value {
                        Some(value) => doc.map_set(of, &(*name).into(), number(*value))?,
                        None => doc.map_delete(of, &(*name).into())?,
                    }
                }
                Ok(())
            })
        });
        event.keys.into_iter().map(|(_, action, old)| (action, old)).collect::<Vec<_>>()
    };
    assert_eq!(keys(&[("a", Some(1.0))]), [(Action::Add, None)]);
    assert_eq!(keys(&[("a", Some(2.0))]), [(Action::Update, Some("1".into()))]);
    let twice = [("a", Some(3.0)), ("a", Some(4.0))];
    assert_eq!(keys(&twice), [(Action::Update, Some("2".into()))]);
    assert_eq!(keys(&[("b", Some(1.0)), ("b", Some(2.0))]), [(Action::Add, None)]);
    assert_eq!(keys(&[("c", Some(1.0)), ("c", None)]), []);
    assert_eq!(keys(&[("d", Some(1.0)), ("d", Some(2.0))]), [(Action::Add, None)]);
}

#[test]
fn events() {
    let mut other = Doc::new(2);
    other.record_updates();
    let theirs = xml(&mut other);
    let mut local = Watched::new(xml);
    let mut check = |run: &dyn Fn(&mut Doc, TypeId) -> Result<()>, names: &[&str], list: bool| {
        let own = local.event(|doc, of| run(doc, of));
        assert_eq!((own.names, own.list), (names.iter().map(|n| n.to_string()).collect(), list));
        run(&mut other, theirs).unwrap();
    };
    check(&|doc, of| doc.map_set(of, &"key".into(), number(1.0)), &["key"], false);
    check(&|doc, of| doc.map_delete(of, &"key".into()), &["key"], false);
    let text = |doc: &mut Doc, of| {
        let text = doc.create(TypeKind::XmlText);
        insert(doc, text, 0, "some text", "");
        doc.list_insert(of, 0, vec![New::Type(text)])
    };
    check(&text, &[], true);
    check(&|doc, of| doc.list_delete(of, 0, 1), &[], true);
    let mut remote = Watched::new(xml);
    let wanted = [(1, false), (1, false), (0, true), (0, true)];
    for ((update, _), (names, list)) in other.take_updates().into_iter().zip(wanted) {
        let event = remote.event(|doc, _| doc.apply_update(&update));
        assert_eq!((event.names.len(), event.list), (names, list));
    }
}

#[test]
fn basic_insert_and_delete_delta() {
    let mut own = Watched::new(text);
    let mut delta = |run: &dyn Fn(&mut Doc, TypeId)| {
        own.event(|doc, of| {
            run(doc, of);
            Ok(())
        })
        .delta
    };
    assert_eq!(delta(&|doc, of| insert(doc, of, 0, "abc", "")), r#"[{"insert":"abc"}]"#);
    assert_eq!(delta(&|doc, of| doc.text_delete(of, 0, 1).unwrap()), r#"[{"delete":1}]"#);
    let end = delta(&|doc, of| doc.text_delete(of, 1, 1).unwrap());
    assert_eq!(end, r#"[{"retain":1},{"delete":1}]"#);
    let both = delta(&|doc, of| {
        let run = doc.transact(|doc| {
            insert(doc, of, 0, "1", "");
            doc.text_delete(of, 0, 1)
        });
        run.unwrap();
    });
    assert_eq!(both, "[]");
}

#[test]
fn basic_format_delta() {
    let bold = r#"{"bold":true}"#;
    let mut own = Watched::new(text);
    let mut delta = |run: &dyn Fn(&mut Doc, TypeId)| {
        own.event(|doc, of| {
            run(doc, of);
            Ok(())
        })
        .delta
    };
    let first = delta(&|doc, of| insert(doc, of, 0, "abc", bold));
    assert_eq!(first, r#"[{"insert":"abc","attributes":{"bold":true}}]"#);
    assert_eq!(delta(&|doc, of| doc.text_delete(of, 0, 1).unwrap()), r#"[{"delete":1}]"#);
    let end = delta(&|doc, of| doc.text_delete(of, 1, 1).unwrap());
    assert_eq!(end, r#"[{"retain":1},{"delete":1}]"#);
    let more = delta(&|doc, of| insert(doc, of, 0, "z", bold));
    assert_eq!(more, r#"[{"insert":"z","attributes":{"bold":true}}]"#);
    assert_eq!(delta(&|doc, of| insert(doc, of, 0, "y", "")), r#"[{"insert":"y"}]"#);
    let none = attributes(r#"{"bold":null}"#);
    let plain = delta(&|doc, of| doc.text_format(of, 0, 2, none.clone()).unwrap());
    assert_eq!(plain, r#"[{"retain":1},{"retain":1,"attributes":{"bold":null}}]"#);
}

#[test]
fn falsy_formats_delta() {
    let mut own = Watched::new(text);
    let mut delta = |run: &dyn Fn(&mut Doc, TypeId)| {
        own.event(|doc, of| {
            run(doc, of);
            Ok(())
        })
        .delta
    };
    let first = delta(&|doc, of| insert(doc, of, 0, "abcde", r#"{"falsy":false}"#));
    assert_eq!(first, r#"[{"insert":"abcde","attributes":{"falsy":false}}]"#);
    let on = attributes(r#"{"falsy":true}"#);
    let next = delta(&|doc, of| doc.text_format(of, 1, 3, on.clone()).unwrap());
    assert_eq!(next, r#"[{"retain":1},{"retain":3,"attributes":{"falsy":true}}]"#);
    let off = attributes(r#"{"falsy":false}"#);
    let last = delta(&|doc, of| doc.text_format(of, 2, 1, off.clone()).unwrap());
    assert_eq!(last, r#"[{"retain":2},{"retain":1,"attributes":{"falsy":false}}]"#);
}

#[test]
fn types_as_embed_delta() {
    let mut other = Doc::new(2);
    let theirs = text(&mut other);
    let inner = other.create(TypeKind::Map);
    set(&mut other, inner, "key", r#""val""#);
    other.apply_delta(theirs, vec![DeltaOp::Insert(Insert::Type(inner), None)]).unwrap();
    let update = other.encode_state(None).unwrap();
    let mut own = Watched::new(text);
    let event = own.event(|doc, _| doc.apply_update(&update));
    assert_eq!(event.delta, r#"[{"insert":{"key":"val"}}]"#);
}

#[test]
fn delta_after_concurrent_formatting_events() {
    let mut other = Doc::new(1);
    let theirs = text(&mut other);
    insert(&mut other, theirs, 0, "abcde", "");
    let mut own = Watched::new(text);
    own.doc.client_id = 2;
    let update = other.encode_state(None).unwrap();
    own.event(|doc, _| doc.apply_update(&update));
    let bold = attributes(r#"{"bold":true}"#);
    other.text_format(theirs, 0, 3, bold.clone()).unwrap();
    own.event(|doc, of| doc.text_format(of, 2, 2, bold));
    let update = other.encode_state(None).unwrap();
    let calls = own.calls(|doc, _| doc.apply_update(&update));
    let deltas = calls.iter().flatten().map(|event| event.delta.as_str());
    let deltas: Vec<_> = deltas.filter(|delta| *delta != "[]").collect();
    let bold = r#"{"retain":3,"attributes":{"bold":true}}"#;
    let none = r#"{"retain":2,"attributes":{"bold":null}}"#;
    assert_eq!(deltas, [format!("[{bold},{none}]")]);
}

#[test]
fn formatting_delta_unnecessary_attribute_change_events() {
    let mut other = Doc::new(1);
    let theirs = text(&mut other);
    insert(&mut other, theirs, 0, "\n", r#"{"PARAGRAPH_STYLES":"normal","LIST_STYLES":"bullet"}"#);
    insert(&mut other, theirs, 1, "abc", r#"{"PARAGRAPH_STYLES":"normal"}"#);
    let mut own = Watched::new(text);
    let update = other.encode_state(None).unwrap();
    own.doc.client_id = 2;
    own.event(|doc, _| doc.apply_update(&update));
    let number = attributes(r#"{"LIST_STYLES":"number"}"#);
    let event = own.event(|doc, of| doc.text_format(of, 0, 1, number));
    let want = r#"[{"retain":1,"attributes":{"LIST_STYLES":"number"}}]"#;
    assert_eq!(event.delta, want);
}

#[test]
fn ytext_attributes_event() {
    let mut own = Watched::new(|doc| doc.get(&"".into(), TypeKind::XmlText).unwrap());
    let event = own.event(|doc, of| doc.map_set(of, &"test".into(), number(42.0)));
    assert_eq!(event.keys, [("test".to_string(), Action::Add, None)]);
}
