//! Yjs documents for the harness: harness/yjs.ts has the same calls for the JavaScript ones.

use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};

use plume_model::{Error, Object, Result, Str, Value};
use plume_yjs::{
    Action, Any, Change, DeltaOp, Doc, Insert, New, Origin, Out, RelativePosition, Step, TypeId,
    TypeKind, UndoManager, diff_update, encode_state_vector_from_update, merge_updates,
    update_from_v2,
};

/// What an undo manager takes back, what it changes, and what comes from another replica.
const MINE: Origin = Origin(1);
const UNDO: Origin = Origin(2);
const REMOTE: Origin = Origin(3);

const ROOTS: [&str; 4] = ["page", "text", "array", "map"];

struct Replica {
    doc: Doc,
    undo: UndoManager<()>,
    /// Events are told, whose reading may write.
    watched: bool,
    marks: Vec<RelativePosition>,
}

type Docs = (usize, HashMap<usize, Replica>);

static DOCS: Mutex<Option<Docs>> = Mutex::new(None);

fn hex(bytes: &[u8]) -> Value {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect::<String>().as_str().into()
}

fn bytes(text: &Value) -> Result<Vec<u8>> {
    let text = text.as_str().map(Str::to_string_lossy).unwrap_or_default();
    let digits = (0..text.len() / 2).map(|i| u8::from_str_radix(&text[2 * i..2 * i + 2], 16));
    digits.collect::<std::result::Result<_, _>>().map_err(|_| Error::range("Not hex"))
}

fn text(value: &Value) -> Str {
    value.as_str().cloned().unwrap_or_else(|| "".into())
}

fn number(value: &Value) -> u64 {
    value.as_int().and_then(|value| u64::try_from(value).ok()).unwrap_or(0)
}

pub fn call(input: &Value) -> Result<Value> {
    let has = |name: &str| !input.get(name).is_undefined();
    if has("merge") {
        let updates = input.get("merge").as_array().unwrap_or_default();
        let updates = updates.iter().map(bytes).collect::<Result<Vec<_>>>()?;
        return merge_updates(&updates).map(|merged| hex(&merged));
    }
    if has("diff") {
        let diff = diff_update(&bytes(input.get("diff"))?, &bytes(input.get("vector"))?);
        return diff.map(|diff| hex(&diff));
    }
    if has("vectorOf") {
        return encode_state_vector_from_update(&bytes(input.get("vectorOf"))?).map(|v| hex(&v));
    }
    if has("fromV2") {
        return update_from_v2(&bytes(input.get("fromV2"))?).map(|update| hex(&update));
    }
    let mut docs = DOCS.lock().unwrap_or_else(PoisonError::into_inner);
    let (next, docs) = docs.get_or_insert_default();
    if has("open") {
        let client = number(input.get("open"));
        let mut doc =
            if input.get("gc").truthy() { Doc::new(client) } else { Doc::without_gc(client) };
        doc.record_updates();
        doc.observe();
        let mut roots = Vec::new();
        for name in ROOTS.iter().filter(|_| !input.get("late").truthy()) {
            roots.push(doc.get(&(*name).into(), root_kind(&(*name).into()))?);
        }
        let mut undo = UndoManager::new(Vec::new(), UNDO, vec![MINE]);
        // The way y-prosemirror's filter is: a text or a paragraph is only deleted once it is empty.
        undo.may_delete = Box::new(|doc, held| {
            let Some(id) = held else { return true };
            let kept = matches!(doc.kind(id), TypeKind::XmlElement(name) if name.is("paragraph"));
            !(kept || doc.kind(id).is_text()) || doc.is_empty(id)
        });
        undo.scope = roots;
        *next += 1;
        let watched = input.get("watched").truthy();
        docs.insert(*next, Replica { doc, undo, watched, marks: Vec::new() });
        return Ok((*next).into());
    }
    let id = number(input.get("doc")) as usize;
    if has("close") {
        return Ok(Value::Bool(docs.remove(&id).is_some()));
    }
    let own = docs.get_mut(&id).ok_or_else(|| Error::range("No such document"))?;
    let now = input.get("now").as_int().unwrap_or(1) as f64;
    let Replica { doc, undo, watched, marks } = own;
    if has("since") {
        let vector = input.get("since");
        let vector = if matches!(vector, Value::Null) { None } else { Some(bytes(vector)?) };
        return doc.encode_state(vector.as_deref()).map(|state| hex(&state));
    }
    let client = doc.client_id;
    let mut values = Vec::new();
    let mut events = Vec::new();
    let mut settle = |doc: &mut Doc, undo: &mut UndoManager<()>| -> Result<()> {
        let mut done = Ok(());
        while let Some(tx) = doc.next_transaction() {
            if *watched {
                events.extend(told(doc, tx)?);
            }
            undo.after_transaction(doc, tx, now)?;
            done = done.and(doc.finish_transaction(tx));
        }
        done
    };
    let mut done = if has("apply") {
        doc.apply_update_from(&bytes(input.get("apply"))?, REMOTE)
    } else if has("undo") {
        match input.get("undo").to_js_string().to_string_lossy().as_str() {
            "undo" => undo.undo(doc),
            "redo" => undo.redo(doc),
            _ => {
                undo.stop_capturing();
                Ok(())
            }
        }
    } else {
        Ok(())
    };
    done = done.and(settle(doc, undo));
    values.extend(undo.undone().is_some().then(|| "undone".into()));
    if has("edits") {
        let ops = input.get("edits").as_array().unwrap_or_default();
        let origin = if input.get("mine").truthy() { MINE } else { Origin::NONE };
        let mut all = |doc: &mut Doc, op: &Value| {
            let made = doc.transact_by(origin, |doc| edit(doc, marks, op));
            made.map(|value| values.push(value))
        };
        if input.get("together").truthy() {
            let ran = doc.transact_by(origin, |doc| ops.iter().try_for_each(|op| all(doc, op)));
            done = done.and(ran).and(settle(doc, undo));
        } else {
            for op in ops {
                if done.is_ok() {
                    done = all(doc, op);
                }
                done = done.and(settle(doc, undo));
            }
        }
    }
    let changed = doc.client_id != client;
    if changed {
        doc.client_id = client + 1000;
    }
    let updates = doc.take_updates();
    let updates = updates.iter().map(|(update, local)| {
        Value::object([("update", hex(update)), ("local", Value::Bool(*local))])
    });
    Ok(Value::object([
        ("updates", Value::array(updates.collect())),
        ("state", hex(&doc.encode_state(None)?)),
        ("vector", hex(&doc.encode_state_vector())),
        ("gap", Value::Bool(doc.has_gap())),
        ("changed", Value::Bool(changed)),
        ("values", Value::array(values)),
        ("events", Value::array(events)),
        ("stacks", Value::array(vec![undo.undo_stack.len().into(), undo.redo_stack.len().into()])),
        ("error", Value::Bool(done.is_err())),
    ]))
}

fn root_kind(name: &Str) -> TypeKind {
    match name.to_string_lossy().as_str() {
        "text" => TypeKind::Text,
        "array" => TypeKind::Array,
        "map" => TypeKind::Map,
        _ => TypeKind::XmlFragment,
    }
}

fn held(doc: &Doc, id: TypeId) -> Vec<TypeId> {
    let mut held = doc.child_types(id);
    for (_, value) in doc.map(id).iter() {
        held.extend(if let Out::Type(id) = value { Some(*id) } else { None });
    }
    held
}

fn any(value: &Value) -> Any {
    let special = |name: &str| value.as_object().and_then(|object| object.get(&Str::from(name)));
    if let Some(bytes) = special("$bytes") {
        let bytes = bytes.as_array().unwrap_or_default();
        return Any::Buffer(bytes.iter().map(|byte| number(byte) as u8).collect());
    }
    if special("$undefined").is_some() {
        return Any::Undefined;
    }
    if let Some(number) = special("$number") {
        return Any::Number(match number.as_str().map(Str::to_string_lossy).as_deref() {
            Some("-0") => -0.0,
            Some("Infinity") => f64::INFINITY,
            Some("-Infinity") => f64::NEG_INFINITY,
            _ => f64::NAN,
        });
    }
    if let Some(number) = special("$big") {
        let number = number.as_str().and_then(|text| text.to_string_lossy().parse().ok());
        return Any::BigInt(number.unwrap_or(0));
    }
    value.into()
}

fn make(doc: &mut Doc, spec: &Value) -> Result<New> {
    let kind = spec.get("$type").as_str().map(Str::to_string_lossy);
    let kind = match kind.as_deref() {
        None => return Ok(New::Any(any(spec))),
        Some("element") => TypeKind::XmlElement(text(spec.get("name"))),
        Some("array") => TypeKind::Array,
        Some("map") => TypeKind::Map,
        Some("ytext") => TypeKind::Text,
        Some(_) => TypeKind::XmlText,
    };
    let id = doc.create(kind);
    for op in spec.get("edits").as_array().unwrap_or_default() {
        change(doc, id, op)?;
    }
    Ok(New::Type(id))
}

fn news(doc: &mut Doc, items: &Value) -> Result<Vec<New>> {
    items.as_array().unwrap_or_default().iter().map(|item| make(doc, item)).collect()
}

fn insert(doc: &mut Doc, value: &Value) -> Result<Insert> {
    if let Some(text) = value.as_str() {
        return Ok(Insert::Text(text.clone()));
    }
    Ok(match make(doc, value)? {
        New::Type(id) => Insert::Type(id),
        New::Any(_) => Insert::Embed(value.clone()),
    })
}

fn attributes(value: &Value) -> Option<Object> {
    value.as_object().map(|object| Object::clone(object))
}

fn edit(doc: &mut Doc, marks: &mut Vec<RelativePosition>, op: &Value) -> Result<Value> {
    let root = text(op.get("root"));
    let mut id = doc.get(&root, root_kind(&root))?;
    for step in op.get("path").as_array().unwrap_or_default() {
        let held = held(doc, id);
        if held.is_empty() {
            break;
        }
        id = held[number(step) as usize % held.len()];
    }
    if op.get("op").as_str().is_some_and(|op| op.is("mark")) {
        return mark(doc, marks, id, op);
    }
    change(doc, id, op)
}

/// Keeps a relative position, and says where all that are kept are now.
fn mark(doc: &mut Doc, marks: &mut Vec<RelativePosition>, id: TypeId, op: &Value) -> Result<Value> {
    let len = if doc.kind(id).is_text() { doc.text_len(id) } else { doc.len(id) };
    // One past the end is lost, or stays with the last there is.
    let index = number(op.get("index")) % (len + 2);
    let assoc = op.get("assoc").as_int().unwrap_or(0);
    let made = doc.relative_position(id, index as i64, assoc)?;
    let made = RelativePosition::decode(&made.encode()?)?;
    let json = made.to_json();
    marks.push(RelativePosition::from_json(&json));
    let mut out = vec![json, hex(&made.encode()?)];
    for own in marks.iter() {
        for follow in [true, false] {
            out.push(match doc.absolute_position(own, follow)? {
                Some((id, index)) => Value::array(vec![type_name(doc, id), (index as f64).into()]),
                None => Value::Null,
            });
        }
    }
    Ok(Value::array(out))
}

/// The deep events of every root in a transaction.
fn told(doc: &mut Doc, tx: usize) -> Result<Option<Value>> {
    let mut all = Vec::new();
    for root in ROOTS {
        let root = doc.get(&root.into(), TypeKind::Unknown)?;
        for target in doc.deep_events(tx, root) {
            let path = doc.path(root, target).into_iter().map(|step| match step {
                Step::Name(name) => name.into(),
                Step::Index(index) => (index as f64).into(),
            });
            let path = Value::array(path.collect());
            let (names, list) = doc.changed_names(tx, target);
            let keys = doc.event_keys(tx, target);
            let keys = keys.iter().map(|(name, change)| {
                let action = match change.action {
                    Action::Add => "add",
                    Action::Update => "update",
                    Action::Delete => "delete",
                };
                let old = change.old.as_ref().map_or("undefined".into(), |old| shown(doc, old));
                Value::array(vec![name.clone().into(), action.into(), old])
            });
            let keys = Value::array(keys.collect());
            let delta = doc.event_delta(tx, target)?;
            let delta = delta.iter().map(|change| match change {
                Change::Insert(held) => {
                    let held = held.iter().map(|own| shown(doc, own)).collect();
                    Value::array(vec!["insert".into(), Value::array(held)])
                }
                Change::Text(own, attributes) => {
                    let own = match own {
                        Insert::Text(text) => text.clone().into(),
                        Insert::Embed(value) => value.clone(),
                        Insert::Type(id) => type_name(doc, *id),
                    };
                    let with =
                        attributes.clone().map_or(Value::Null, |own| Value::Object(own.into()));
                    Value::array(vec!["insert".into(), own, with])
                }
                Change::Retain(count) => {
                    Value::array(vec!["retain".into(), (*count as f64).into()])
                }
                Change::Format(count, own) => {
                    let own = Value::Object(own.clone().into());
                    Value::array(vec!["retain".into(), (*count as f64).into(), own])
                }
                Change::Delete(count) => {
                    Value::array(vec!["delete".into(), (*count as f64).into()])
                }
            });
            let delta = Value::array(delta.collect());
            let names = Value::array(names.into_iter().map(Into::into).collect());
            all.push(Value::array(vec![path, names, list.into(), keys, delta]));
        }
    }
    let local = doc.is_local(tx).into();
    Ok((!all.is_empty()).then(|| Value::array(vec![local, Value::array(all)])))
}

fn change(doc: &mut Doc, id: TypeId, op: &Value) -> Result<Value> {
    let kind = doc.kind(id).clone();
    let is_map = matches!(kind, TypeKind::Map | TypeKind::XmlHook(_));
    let named = is_map || kind.is_text() && kind != TypeKind::Text;
    let named = named || matches!(kind, TypeKind::XmlElement(_));
    let len = if kind.is_text() { doc.text_len(id) } else { doc.len(id) };
    let wild = op.get("wild").truthy();
    let index = number(op.get("index"));
    let index = if wild { index } else { index % (len + 1) };
    let count = number(op.get("len"));
    let count = if wild { count } else { count.min(len.saturating_sub(index)) };
    let name = text(op.get("name"));
    let own = op.get("op").as_str().map(Str::to_string_lossy).unwrap_or_default();
    match own.as_str() {
        "text" if kind.is_text() => {
            let insert = insert(doc, op.get("value"))?;
            doc.text_insert(id, index, insert, attributes(op.get("attributes")))?;
        }
        "delete" if kind.is_text() => doc.text_delete(id, index, count)?,
        "delete" if !is_map => doc.list_delete(id, index, count)?,
        "format" if kind.is_text() => {
            let attributes = attributes(op.get("attributes")).unwrap_or_default();
            doc.text_format(id, index, count, attributes)?;
        }
        "delta" if kind.is_text() => {
            let mut delta = Vec::new();
            for op in op.get("delta").as_array().unwrap_or_default() {
                let attributes = attributes(op.get("attributes"));
                delta.push(if !op.get("insert").is_undefined() {
                    DeltaOp::Insert(insert(doc, op.get("insert"))?, attributes)
                } else if !op.get("retain").is_undefined() {
                    DeltaOp::Retain(number(op.get("retain")), attributes)
                } else {
                    DeltaOp::Delete(number(op.get("delete")))
                });
            }
            doc.apply_delta(id, delta)?;
        }
        "items" if !is_map && !kind.is_text() => {
            let items = news(doc, op.get("items"))?;
            doc.list_insert(id, index, items)?;
        }
        "after" if matches!(kind, TypeKind::XmlElement(_) | TypeKind::XmlFragment) => {
            let children = doc.child_types(id);
            let at = number(op.get("index")) as usize % (children.len() + 1);
            let after = at.checked_sub(1).map(|at| children[at]);
            let items = news(doc, op.get("items"))?;
            doc.list_insert_after(id, after, items)?;
        }
        "set" if named => {
            let value = make(doc, op.get("value"))?;
            doc.map_set(id, &name, value)?;
        }
        "unset" if named => doc.map_delete(id, &name)?,
        "read" => return Ok(read(doc, id, index)),
        _ => return Ok(false.into()),
    }
    Ok(true.into())
}

fn type_name(doc: &Doc, id: TypeId) -> Value {
    let Some(at) = doc.id_of(id) else { return "root".into() };
    let kind = match doc.kind(id) {
        TypeKind::XmlElement(name) => name.to_string_lossy(),
        kind if kind.is_text() => "text".into(),
        TypeKind::Array => "array".into(),
        _ => "map".into(),
    };
    format!("{kind} {} {}", at.client, at.clock).as_str().into()
}

fn shown(doc: &Doc, out: &Out) -> Value {
    match out {
        Out::Any(Any::BigInt(number)) => format!("big {number}").as_str().into(),
        Out::Any(Any::Number(number)) if *number == 0.0 && number.is_sign_negative() => "-0".into(),
        Out::Any(Any::Number(number)) if number.is_finite() => {
            Value::Number(*number).to_json().as_str().into()
        }
        Out::Any(Any::Number(number)) if number.is_nan() => "NaN".into(),
        Out::Any(Any::Number(number)) => {
            if *number > 0.0 { "Infinity" } else { "-Infinity" }.into()
        }
        Out::Any(Any::Undefined) => "undefined".into(),
        Out::Any(value) => value.to_value(),
        Out::Json(value) => shown(doc, &Out::Any(value.into())),
        Out::Type(id) => type_name(doc, *id),
        Out::Binary(bytes) => hex(bytes),
        Out::Doc(guid) => guid.clone().into(),
        Out::Unit(unit) => usize::from(*unit).into(),
    }
}

fn read(doc: &mut Doc, id: TypeId, index: u64) -> Value {
    let names = doc.map(id);
    let names = names.iter().map(|(name, value)| {
        let value = match value {
            Out::Unit(unit) => Str::from(vec![*unit]).into(),
            value => shown(doc, value),
        };
        Value::array(vec![name.clone().into(), value])
    });
    let names = Value::array(names.collect());
    if doc.kind(id).is_text() {
        let delta = doc.delta(id).into_iter().map(|piece| {
            let insert = match piece.insert {
                Insert::Text(text) => text.into(),
                Insert::Embed(value) => value,
                Insert::Type(id) => type_name(doc, id),
            };
            let attributes = piece.attributes.map_or(Value::Null, |own| Value::Object(own.into()));
            Value::array(vec![insert, attributes])
        });
        let delta = Value::array(delta.collect());
        let text: Str = doc.text(id).into();
        return Value::array(vec![names, delta, text.into(), (doc.text_len(id) as usize).into()]);
    }
    let list: Vec<Value> = doc.list(id).iter().map(|out| shown(doc, out)).collect();
    let near = |doc: &Doc, id: Option<TypeId>| id.map_or(Value::Null, |id| type_name(doc, id));
    let children = doc.child_types(id);
    let around = children.iter().map(|child| {
        let (left, right) = (doc.sibling(*child, false), doc.sibling(*child, true));
        Value::array(vec![near(doc, left), near(doc, right), near(doc, doc.parent(*child))])
    });
    let around = Value::array(around.collect());
    let first = near(doc, doc.first_child(id));
    let is_map = matches!(doc.kind(id), TypeKind::Map | TypeKind::XmlHook(_));
    let at = if is_map { None } else { doc.list_get(id, index) };
    let at = match at {
        Some(out) => shown(doc, &out),
        // After an insertion that failed Yjs may look past the end of what is there.
        None if !is_map && index < doc.len(id) => "undefined".into(),
        None => Value::Null,
    };
    Value::array(vec![names, Value::array(list), around, first, at])
}
