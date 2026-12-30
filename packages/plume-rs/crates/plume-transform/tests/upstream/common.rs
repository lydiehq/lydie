use std::sync::Arc;

use plume_model::testing::{Built, json, schema_spec};
use plume_model::{Object, Schema, Value};
use plume_transform::{Mappable, Mapping, Step, StepMap, Transform};

fn invert(transform: &Transform) -> Transform {
    let mut out = Transform::new(transform.doc.clone());
    for (step, doc) in transform.steps.iter().zip(&transform.docs).rev() {
        out.step(step.invert(doc).unwrap()).unwrap();
    }
    out
}

fn test_mapping(mapping: &Mapping, pos: i64, new_pos: i64) {
    assert_eq!(mapping.map(pos, 1), new_pos);
    let maps = mapping.maps();
    let mut remap = Mapping::new(maps.iter().map(StepMap::invert).collect());
    for (i, map) in maps.iter().enumerate().rev() {
        remap.append_map(map.clone(), Some(i));
    }
    assert_eq!(remap.map(pos, 1), pos);
}

fn test_step_json(tr: &Transform) {
    let mut again = Transform::new(tr.before().clone());
    for step in &tr.steps {
        let json = json(&step.to_json().to_json());
        again.step(Step::from_json(tr.doc.node_type().schema(), &json).unwrap()).unwrap();
    }
    assert_eq!(tr.doc, again.doc);
}

/// The transform of `doc` gives `expect`, and back; its steps survive JSON; and `doc`'s tags map
/// to those of `expect`.
pub fn test_transform(tr: &Transform, doc: &Built, expect: &Built) {
    assert_eq!(tr.doc, expect.node);
    assert_eq!(invert(tr).doc, *tr.before());
    test_step_json(tr);
    for (tag, pos) in &expect.tag {
        test_mapping(&tr.mapping, doc.tag(tag), *pos);
    }
}

pub fn object(value: &Value) -> Object {
    (**value.as_object().unwrap()).clone()
}

/// A schema with other nodes added at the end of the test schema's, or in their place with
/// `in_place`; what `nodes` says of a node goes over what the test schema says.
pub fn schema_with(nodes: &str, in_place: bool, marks: bool) -> Schema {
    let base = schema_spec();
    let changes = object(&json(nodes));
    let mut changed: Vec<_> = object(base.get("nodes")).iter().cloned().collect();
    for (name, change) in changes.iter() {
        let at = changed.iter().position(|(key, _)| key == name);
        let mut spec = at.map(|at| object(&changed[at].1)).unwrap_or_default();
        for (key, value) in object(change).iter() {
            spec.set(key.clone(), value.clone());
        }
        let spec = Value::Object(Arc::new(spec));
        match at {
            Some(at) if in_place => changed[at].1 = spec,
            _ => {
                changed.retain(|(key, _)| key != name);
                changed.push((name.clone(), spec));
            }
        }
    }
    let nodes = Value::Object(Arc::new(Object::from_entries(changed)));
    let marks = if marks { base.get("marks").clone() } else { Value::Undefined };
    Schema::new(&Value::object([("nodes", nodes), ("marks", marks)])).unwrap()
}
