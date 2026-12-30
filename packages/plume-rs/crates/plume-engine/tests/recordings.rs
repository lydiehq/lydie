//! Replays Plume's conformance recordings (`packages/plume/conformance`, `packages/plume-lydie`), as
//! `conformance/README.md` there says an adapter does. `-- --nocapture` lists every file.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicI64, Ordering};

use plume_engine::definition::{LoadOptions, Preset, read_definition};
use plume_engine::types::{
    Block, Key, Kind, Patch, Point, SelectionRange, TextChange, Update, Writer, key_text,
};
use plume_engine::{Session, SessionConfig, edit_natively, marks_at};
use plume_model::{Marks, Object, Str, Value};
use plume_transform::Step;

fn packages() -> PathBuf {
    // Another checkout's, as in harness/plume.ts.
    if let Ok(source) = std::env::var("PLUME_SOURCE") {
        return Path::new(&source).join("../..");
    }
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

/// JSON's text with the members of every object sorted, which their order in the engines does not
/// matter to.
fn canonical(value: &Value) -> String {
    match value {
        Value::Array(items) => {
            format!("[{}]", items.iter().map(canonical).collect::<Vec<_>>().join(","))
        }
        Value::Object(object) => {
            let filled = object.iter().filter(|(_, value)| !value.is_undefined());
            let mut members: Vec<String> = filled
                .map(|(name, value)| {
                    format!("{}:{}", Value::from(name.clone()).to_json(), canonical(value))
                })
                .collect();
            members.sort();
            format!("{{{}}}", members.join(","))
        }
        value => value.to_json(),
    }
}

fn written<T: plume_engine::types::Write + ?Sized>(value: &T) -> Value {
    Value::parse(&String::from_utf8(Writer::text(value)).unwrap()).unwrap()
}

/// Keys as `k1`, `k2`, … in the order a view first holds them.
#[derive(Default)]
struct Ordinals(HashMap<String, usize>);

impl Ordinals {
    fn learn(&mut self, blocks: &[Arc<Block>]) {
        for block in blocks {
            for key in block.containers.iter().map(|c| c.key).chain([block.key]) {
                let next = self.0.len() + 1;
                self.0.entry(key_text(key)).or_insert(next);
            }
        }
    }

    fn key(&self, ordinal: &Value) -> Value {
        let ordinal = ordinal.to_js_string().to_string_lossy();
        let own = self.0.iter().find(|(_, n)| format!("k{n}") == ordinal);
        own.unwrap_or_else(|| panic!("no key for {ordinal}")).0.as_str().into()
    }

    fn of(&self, key: &Value) -> Value {
        let key = key.to_js_string().to_string_lossy();
        let own = self.0.get(&key).unwrap_or_else(|| panic!("key {key} was never shown"));
        format!("k{own}").as_str().into()
    }

    /// The value with what `names` name (keys of blocks, wherever they are in it) changed.
    fn changed(&self, value: &Value, names: &[&str], change: &dyn Fn(&Value) -> Value) -> Value {
        match value {
            Value::Object(object) => {
                let mut out = (**object).clone();
                for (name, value) in object.iter() {
                    let is_key = names.iter().any(|own| name.is(own)) && value.as_str().is_some();
                    // What the document or the app holds, whatever its members are called.
                    let own = ["attrs", "props", "payload", "args", "expect", "steps"];
                    let inner = own.iter().any(|own| name.is(own));
                    out.set(
                        name.clone(),
                        if is_key {
                            change(value)
                        } else if inner {
                            value.clone()
                        } else {
                            self.changed(value, names, change)
                        },
                    );
                }
                Value::Object(Arc::new(out))
            }
            Value::Array(items) => items
                .iter()
                .map(|item| self.changed(item, names, change))
                .collect::<Vec<_>>()
                .into(),
            value => value.clone(),
        }
    }

    fn shown(&self, value: &Value) -> Value {
        self.changed(value, &["key", "block"], &|key| self.of(key))
    }

    /// With ordinals turned into the engine's keys.
    fn keyed(&self, value: &Value) -> Value {
        // The key of a `key` intent is one of the keyboard's.
        let pressed = value.get("intent").get("type").as_str().is_some_and(|kind| kind.is("key"));
        let names = if pressed { &["block"][..] } else { &["key", "block"] };
        self.changed(value, names, &|key| self.key(key))
    }
}

/// What an adapter does, without a text view: it changes text itself the way a native view would, and
/// applies the engine's patches.
struct View {
    session: Session,
    blocks: Vec<Arc<Block>>,
    rev: u64,
    selection: Option<SelectionRange>,
    last: Option<Update>,
    requests: Vec<Value>,
    carried: Option<(Point, Marks)>,
}

fn point_json(point: Point) -> Value {
    Value::object([
        ("block", key_text(point.block).as_str().into()),
        ("offset", point.offset.into()),
    ])
}

impl View {
    fn index(&self, key: Key) -> usize {
        let index = self.blocks.iter().position(|block| block.key == key);
        index.unwrap_or_else(|| panic!("view: no block {}", key_text(key)))
    }

    fn send(&mut self, intent: Value) {
        let carried = self.carried.take();
        let head = self.selection.map(|selection| canonical(&point_json(selection.head)));
        let at = |name: &str| Some(canonical(intent.get(name)));
        if intent.get("type").as_str().is_some_and(|kind| kind.is("select"))
            && head.is_some()
            && at("anchor") == head
            && at("head") == head
        {
            self.carried = carried;
        }
        let mut own = (**intent.as_object().unwrap()).clone();
        own.set("rev".into(), (self.rev as i64).into());
        let update = self.session.dispatch(&Value::Object(Arc::new(own))).unwrap();
        self.apply(update);
    }

    fn type_text(
        &mut self,
        text: &Str,
        from: Point,
        to: Point,
        composing: bool,
        selection: Option<Value>,
    ) {
        let index = self.index(from.block);
        let block = self.blocks[index].clone();
        let marks = self.carried.as_ref().filter(|(at, _)| *at == from && from == to);
        let marks = marks.map(|(_, marks)| marks.clone());
        let edited = edit_natively(&block, from.offset, to.offset, text, marks.as_ref());
        self.blocks[index] = Arc::new(edited);
        let deleted = (text.is_empty() && to.offset > from.offset)
            .then(|| (from, marks_at(&block, from.offset)));
        self.send(Value::object([
            ("type", "edit".into()),
            ("from", point_json(from)),
            ("to", point_json(to)),
            ("text", text.clone().into()),
            ("applied", true.into()),
            ("composing", composing.into()),
            ("selection", selection.unwrap_or_default()),
        ]));
        self.carried = deleted;
    }

    /// Typed text: inside one text block the view changes its own text and reports it; otherwise it
    /// asks.
    fn edit(&mut self, text: &Str, composing: bool) {
        let SelectionRange { anchor, head, whole } = self.selection.expect("a selection");
        let is_text = self.blocks[self.index(head.block)].kind == Kind::Text;
        if anchor.block == head.block && is_text && whole.is_none() {
            let (from, to) =
                if anchor.offset <= head.offset { (anchor, head) } else { (head, anchor) };
            return self.type_text(text, from, to, composing, None);
        }
        self.send(Value::object([
            ("type", "edit".into()),
            ("from", point_json(anchor)),
            ("to", point_json(head)),
            ("text", text.clone().into()),
            ("applied", false.into()),
            ("composing", composing.into()),
        ]));
    }

    fn apply(&mut self, update: Update) {
        self.requests.extend(update.requests.iter().cloned());
        self.rev = update.rev;
        self.selection = update.selection;
        if let Some(reset) = &update.reset {
            self.blocks = reset.clone();
        }
        for patch in &update.patches {
            match patch {
                Patch::Splice { after, remove, insert } => {
                    for key in remove {
                        let index = self.index(*key);
                        self.blocks.remove(index);
                    }
                    let at = after.map_or(0, |after| self.index(after) + 1);
                    self.blocks.splice(at..at, insert.iter().cloned());
                }
                Patch::Update { block, text, whole } => {
                    let index = self.index(block.key);
                    let held = self.blocks[index].text.units();
                    let text = match text {
                        Some(TextChange { from, to, insert }) => [
                            &held.slice(0, *from)[..],
                            insert,
                            &held.slice(*to, held.len() as i64)[..],
                        ]
                        .concat(),
                        None => held.to_vec(),
                    };
                    assert!(
                        *whole || text[..] == block.text.units()[..],
                        "a patch does not fit the view's text"
                    );
                    self.blocks[index] = block.clone();
                }
            }
        }
        self.last = Some(update);
    }
}

const GRID_STEPS: [&str; 7] = [
    "nextCell",
    "previousCell",
    "lineBreakInCell",
    "enterCells",
    "deleteCells",
    "arrowInTable",
    "selectCells",
];

/// A definition whose tables are grids with each of them one object instead, as `lydieDefinition`
/// makes it without `tables: "grid"`; the files in `definitions/` have only the grids.
fn without_grid(definition: &Value) -> Value {
    let named = |step: &Value, name: &str| step.get("do").as_str().is_some_and(|own| own.is(name));
    let mut out = (**definition.as_object().unwrap()).clone();
    let mut blocks = Vec::new();
    for (name, block) in definition.get("blocks").as_object().unwrap().iter() {
        let part = block.get("style").get("table").as_str();
        match part {
            None => blocks.push((name.clone(), block.clone())),
            Some(part) if part.is("grid") => {
                let object = r#"{"tier":"atom","view":{"builtin":"table"},"label":"Table",
                    "on":{"editCell":{"do":"editCell"}}}"#;
                blocks.push((name.clone(), Value::parse(object).unwrap()));
            }
            Some(_) => {}
        }
    }
    let mut keys = Vec::new();
    for key in definition.get("keys").as_array().unwrap() {
        let chain = key.get("do").as_array().unwrap().iter();
        let mut chain: Vec<Value> = chain
            .filter(|step| !GRID_STEPS.iter().any(|name| named(step, name)))
            .cloned()
            .collect();
        // With grids the line below a table comes before the move to the block below.
        if chain.len() > 1
            && named(&chain[0], "lineBelow")
            && named(&chain[1], "moveBlockSelection")
        {
            chain.swap(0, 1);
        }
        if !chain.is_empty() {
            let mut own = (**key.as_object().unwrap()).clone();
            own.set("do".into(), chain.into());
            keys.push(Value::Object(Arc::new(own)));
        }
    }
    let paste = definition.get("paste").as_array().unwrap().iter();
    let paste = paste.filter(|name| !name.as_str().is_some_and(|name| name.is("cells")));
    out.set("paste".into(), paste.cloned().collect::<Vec<_>>().into());
    out.set("keys".into(), keys.into());
    out.set("blocks".into(), Value::Object(Arc::new(Object::from_entries(blocks))));
    Value::Object(Arc::new(out))
}

fn definition(schema: &str, preset: &Value) -> Preset {
    let file = match schema {
        "standard" => "plume/definitions/standard.json".to_string(),
        name => format!("plume-lydie/definitions/{name}.json"),
    };
    let document = Value::parse(&fs::read_to_string(packages().join(file)).unwrap()).unwrap();
    let grid = preset.get("tables").as_str().is_some_and(|tables| tables.is("grid"));
    let document = match (schema, grid) {
        ("standard", false) | (_, true) => document,
        _ => without_grid(&document),
    };
    let read = read_definition(&document.to_json(), &LoadOptions::default());
    read.unwrap_or_else(|issues| panic!("{issues:?}"))
}

fn characters(text: &Value) -> Vec<Str> {
    let text = text.to_js_string().to_string_lossy();
    text.chars().map(|char| char.to_string().as_str().into()).collect()
}

/// How many steps went as recorded, or the first difference.
enum Outcome {
    Passed(usize),
    Failed(String),
}

fn replay(recording: &Value) -> Outcome {
    let steps = recording.get("steps").as_array().unwrap();
    let schema = recording.get("schema").to_js_string().to_string_lossy();
    let preset = Arc::new(definition(&schema, recording.get("preset")));
    let now = Arc::new(AtomicI64::new(1_000_000));
    let clock = now.clone();
    let mut session = Session::new(SessionConfig {
        doc: Some(preset.names.schema.node_from_json(recording.get("doc")).unwrap()),
        preset,
        history: true,
        mac: true,
        editable: true,
        placeholder: recording.get("open").get("placeholder").as_str().cloned(),
        clock: Some(Arc::new(move || clock.load(Ordering::Relaxed))),
    })
    .unwrap();
    let snapshot = session.snapshot(None).unwrap();
    let mut view = View {
        session,
        blocks: snapshot.blocks,
        rev: snapshot.rev,
        selection: snapshot.selection,
        last: None,
        requests: Vec::new(),
        carried: None,
    };
    let mut ids = Ordinals::default();
    ids.learn(&view.blocks);
    let mut expected_blocks: HashMap<String, Value> = HashMap::new();
    let mut blocks_differ = |view: &View, ids: &Ordinals, wanted: &Value| -> Option<String> {
        let wanted: Vec<Value> = wanted.as_array().unwrap().to_vec();
        let held: Vec<Value> = view.blocks.iter().map(|block| ids.shown(&written(block))).collect();
        let mut next = HashMap::new();
        let mut whole = Vec::new();
        for block in wanted {
            let full = match &block {
                Value::Str(id) => expected_blocks[&id.to_string_lossy()].clone(),
                block => block.clone(),
            };
            next.insert(full.get("key").to_js_string().to_string_lossy(), full.clone());
            whole.push(full);
        }
        expected_blocks = next;
        let place = (0..whole.len().max(held.len()))
            .find(|at| whole.get(*at).map(canonical) != held.get(*at).map(canonical))?;
        let show = |block: Option<&Value>| block.map_or("none".into(), canonical);
        Some(format!(
            "block {place}\n    want {}\n    got  {}",
            show(whole.get(place)),
            show(held.get(place))
        ))
    };
    if let Some(difference) = blocks_differ(&view, &ids, recording.get("start").get("blocks")) {
        return Outcome::Failed(format!("start: {difference}"));
    }
    for (at, step) in steps.iter().enumerate() {
        view.requests.clear();
        let kind = step.get("do").to_js_string().to_string_lossy();
        let sent = ids.keyed(step);
        let point = |value: &Value| {
            let block = value.get("block").to_js_string().to_string_lossy();
            let block = Key::from_str_radix(&block[1..], 36).unwrap();
            Point { block, offset: value.get("offset").as_int().unwrap() }
        };
        match kind.as_str() {
            "type" => characters(step.get("text")).iter().for_each(|char| view.edit(char, false)),
            "compose" => {
                let texts = step.get("texts").as_array();
                match texts {
                    None => {
                        characters(step.get("text")).iter().for_each(|char| view.edit(char, true));
                    }
                    Some(texts) => {
                        for text in texts {
                            let text = text.to_js_string();
                            let marked = view.last.as_ref().and_then(|last| last.composing);
                            match marked {
                                Some((block, from, to)) => {
                                    let (from, to) = (
                                        Point { block, offset: from },
                                        Point { block, offset: to },
                                    );
                                    view.type_text(&text, from, to, true, None);
                                }
                                None => view.edit(&text, true),
                            }
                        }
                    }
                }
                // A text the engine refused leaves no composition to end.
                let refused = view.last.as_ref().is_some_and(|last| !last.handled);
                if !step.get("open").truthy() && !refused {
                    view.send(Value::object([("type", "compositionEnd".into())]));
                }
            }
            "wait" => {
                now.fetch_add(step.get("ms").as_int().unwrap(), Ordering::Relaxed);
            }
            "replace" => {
                let (from, to) = (point(sent.get("from")), point(sent.get("to")));
                let selection = Some(sent.get("selection").clone());
                view.type_text(&step.get("text").to_js_string(), from, to, false, selection);
            }
            "intent" => {
                for _ in 0..step.get("times").as_int().unwrap_or(1) {
                    view.send(sent.get("intent").clone());
                }
            }
            "remote" => {
                let mut tr = view.session.state().tr();
                for made in step.get("steps").as_array().unwrap() {
                    let made = Step::from_json(tr.doc.node_type().schema(), made).unwrap();
                    tr.step(made).unwrap();
                }
                if matches!(step.get("undoable"), Value::Bool(false)) {
                    tr.set_meta("addToHistory", false);
                }
                let update = view.session.transact(tr).unwrap();
                view.apply(update);
            }
            "decorate" => {
                let find = step.get("find");
                let update = if find.is_undefined() {
                    let decorations = sent.get("decorations").as_array().unwrap();
                    view.session.set_decorations(&step.get("group").to_js_string(), decorations)
                } else {
                    view.session.find(find)
                };
                view.apply(update.unwrap());
            }
            kind => panic!("a step {kind}"),
        }
        ids.learn(&view.blocks);
        let wanted = step.get("expect");
        let name = format!("step {} ({kind})", at + 1);
        if let Some(difference) = blocks_differ(&view, &ids, wanted.get("blocks")) {
            return Outcome::Failed(format!("{name}: {difference}"));
        }
        let Some(last) = &view.last else { continue };
        let last = ids.shown(&written(last));
        let format = Value::object([
            ("marks", last.get("format").get("marks").clone()),
            ("block", last.get("format").get("block").clone()),
        ]);
        let held = [
            ("selection", ids.shown(&written(&view.selection))),
            ("format", format),
            ("handled", last.get("handled").clone()),
            ("requests", view.requests.clone().into()),
            ("composing", last.get("composing").clone()),
            ("ruled", last.get("ruled").clone()),
            ("find", last.get("find").clone()),
        ];
        for (part, held) in held {
            let wanted = canonical(wanted.get(part));
            // A `wait` before anything else was sent has no update to look at.
            if canonical(&held) != wanted {
                return Outcome::Failed(format!(
                    "{name}: {part}\n    want {wanted}\n    got  {}",
                    canonical(&held)
                ));
            }
        }
    }
    Outcome::Passed(steps.len())
}

#[test]
fn every_recording_replays_with_the_same_results() {
    let mut files = Vec::new();
    for package in ["plume", "plume-lydie"] {
        let Ok(dir) = fs::read_dir(packages().join(package).join("conformance")) else { continue };
        let all = dir.map(|entry| entry.unwrap().path());
        files.extend(all.filter(|path| path.extension().is_some_and(|kind| kind == "json")));
    }
    files.sort();
    let (mut passed, mut failed, mut steps) = (0, 0, 0);
    for file in &files {
        let name = file.file_stem().unwrap().to_string_lossy();
        let recording = Value::parse(&fs::read_to_string(file).unwrap()).unwrap();
        let outcome = std::panic::catch_unwind(|| replay(&recording)).unwrap_or_else(|panic| {
            let message = panic.downcast_ref::<String>().cloned();
            let message = message.or_else(|| panic.downcast_ref::<&str>().map(|m| (*m).into()));
            Outcome::Failed(format!("panic: {}", message.unwrap_or_default()))
        });
        match outcome {
            Outcome::Passed(count) => {
                passed += 1;
                steps += count;
                println!("pass  {name}");
            }
            Outcome::Failed(why) => {
                failed += 1;
                println!("FAIL  {name}\n  {why}");
            }
        }
    }
    println!("{passed} passed ({steps} steps), 0 skipped, {failed} failed");
    assert!(passed > 0);
    assert_eq!(failed, 0);
}
