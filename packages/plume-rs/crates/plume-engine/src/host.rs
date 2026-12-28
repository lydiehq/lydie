//! The engine for a host in another language: JSON in, JSON out, and sessions by number. The methods
//! are the ones the JavaScript bundle puts on `globalThis.Plume` (`packages/plume/src/host.ts`), with
//! the same arguments, and `load` for a definition of the app's own.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::Arc;

use plume_model::{Error, Object, Result, Schema, Value, json};
use plume_state::Clock;
use plume_transform::Step;

use crate::definition::{Issue, LoadOptions, Preset, load_definition, read_definition, with_grid};
use crate::session::{Session, SessionConfig, selection_range};
use crate::types::{Block, Point, Writer};

const STANDARD: &str = include_str!("../../../../plume/definitions/standard.json");

#[derive(Default)]
pub struct Host {
    presets: Vec<Arc<Preset>>,
    standard: Option<Arc<Preset>>,
    sessions: HashMap<i64, Session>,
    next: i64,
    /// Instead of the system's, for a harness that moves it.
    pub clock: Option<Clock>,
}

fn invalid(issues: Vec<Issue>) -> Error {
    let lines = issues.iter().map(|issue| format!("\n  {}: {}", issue.path, issue.message));
    crate::util::other(format!("plume: not a valid definition{}", lines.collect::<String>()))
}

/// A call's arguments as they came, each read when it is needed: a long page is several times its
/// size as values.
struct Arguments<'a>(Vec<&'a str>);

impl<'a> Arguments<'a> {
    fn raw(&self, index: usize) -> &'a str {
        self.0.get(index).copied().unwrap_or("null")
    }

    /// An argument that is JSON: its text, as the JavaScript host takes it, or the value itself.
    fn text(&self, index: usize) -> Result<Cow<'a, str>> {
        let raw = self.raw(index);
        Ok(if raw.starts_with('"') { json::unquoted(raw)?.into() } else { raw.into() })
    }

    fn value(&self, index: usize) -> Result<Value> {
        Value::parse(self.raw(index))
    }

    fn parsed(&self, index: usize) -> Result<Value> {
        Value::parse(&self.text(index)?)
    }

    fn int(&self, index: usize) -> Option<i64> {
        self.value(index).ok()?.as_int()
    }

    fn range(&self, index: usize) -> Result<Option<(Point, Point)>> {
        if self.raw(index) == "null" {
            Ok(None)
        } else {
            selection_range(&self.parsed(index)?).map(Some)
        }
    }
}

impl Host {
    /// Calls a method with a JSON array of its arguments in order. The answer is JSON's text.
    pub fn call(&mut self, method: &str, input: &[u8]) -> Result<Vec<u8>> {
        let input = std::str::from_utf8(input).map_err(|_| Error::range("Not UTF-8"))?;
        let args = Arguments(json::items(input)?);
        match method {
            "load" => return self.load(&args),
            "open" => return self.open(args.text(0)?),
            _ => {}
        }
        let id = args.int(0).ok_or_else(|| Error::range("A session's number, please"))?;
        if method == "close" {
            self.sessions.remove(&id);
            return Ok(b"null".to_vec());
        }
        let session = self.sessions.get_mut(&id);
        let session =
            session.ok_or_else(|| crate::util::other(format!("plume: no session {id}")))?;
        Ok(match method {
            "dispatch" => Writer::text(&session.dispatch(&args.parsed(1)?)?),
            "snapshot" => Writer::text(&session.snapshot(None)?),
            "more" => {
                let count = args.int(1).map(|count| usize::try_from(count).unwrap_or(0));
                Writer::text(&session.more(count)?)
            }
            "find" => Writer::text(&session.find(&args.parsed(1)?)?),
            "quote" => Writer::text(&session.quote(args.range(1)?)?),
            "decorate" => {
                let decorations = args.parsed(2)?;
                let decorations = decorations.as_array().unwrap_or_default();
                Writer::text(&session.set_decorations(&args.value(1)?.to_js_string(), decorations)?)
            }
            "changes" => Writer::text(&session.changes()?),
            "document" => Writer::text(&session.state().doc().to_json()),
            "blocks" => Writer::text(&session.blocks()?.to_vec()),
            "transact" => {
                let steps = args.parsed(1)?;
                let mut tr = session.state().tr();
                for step in steps.as_array().unwrap_or_default() {
                    let step = Step::from_json(tr.doc.node_type().schema(), step)?;
                    tr.step(step)?;
                }
                let options = args.parsed(2)?;
                // Then the person's undo leaves the change alone.
                if matches!(options.get("undoable"), Value::Bool(false)) {
                    tr.set_meta("addToHistory", false);
                }
                Writer::text(&session.transact(tr)?)
            }
            "remote" => Writer::text(&session.remote_text(args.value(1)?.to_js_string())?),
            "copy" => Writer::text(&session.copy(args.range(1)?)?),
            _ => return Err(crate::util::other(format!("plume: no method {method}"))),
        })
    }

    /// Reads a definition and gives its number, for `open`. `options.tables` is "grid" to draw tables
    /// as grids of cells.
    fn load(&mut self, args: &Arguments) -> Result<Vec<u8>> {
        let options = args.parsed(1)?;
        let mut text = args.text(0)?;
        if options.get("tables").as_str().is_some_and(|tables| tables.is("grid")) {
            text = with_grid(&Value::parse(&text)?).to_json().into();
        }
        let preset = read_definition(&text, &LoadOptions::default());
        self.presets.push(Arc::new(preset.map_err(invalid)?));
        let id = Value::object([("definition", (self.presets.len() - 1).into())]);
        Ok(Writer::text(&id))
    }

    fn open(&mut self, text: Cow<str>) -> Result<Vec<u8>> {
        let mut config = Object::new();
        let mut doc = "null";
        for (name, value) in json::members(&text)? {
            if name.is("doc") {
                doc = value;
            } else {
                config.set(name, Value::parse(value)?);
            }
        }
        let config = Value::Object(Arc::new(config));
        let schema = config.get("schema");
        let preset = if schema.truthy() {
            // The standard definition on an app's own schema: what the schema lacks is left out.
            let schema = Some(Schema::new(schema)?);
            let definition = Value::parse(STANDARD)?;
            Arc::new(load_definition(&definition, &LoadOptions { schema }).map_err(invalid)?)
        } else if let Some(id) = config.get("definition").as_int() {
            let preset = usize::try_from(id).ok().and_then(|id| self.presets.get(id));
            preset.cloned().ok_or_else(|| Error::range(format!("plume: no definition {id}")))?
        } else {
            if self.standard.is_none() {
                let preset = read_definition(STANDARD, &LoadOptions::default());
                self.standard = Some(Arc::new(preset.map_err(invalid)?));
            }
            self.standard.clone().ok_or_else(|| Error::missing("the standard definition"))?
        };
        let schema = preset.names.schema;
        let doc = if doc == "null" { None } else { Some(json::parse_node(schema, doc)?) };
        drop(text);
        let mut session = Session::new(SessionConfig {
            preset,
            doc,
            history: true,
            mac: config.get("mac").truthy(),
            editable: !matches!(config.get("editable"), Value::Bool(false)),
            placeholder: config.get("placeholder").as_str().cloned(),
            clock: self.clock.clone(),
        })?;
        let first = config.get("first").as_int().map(|first| usize::try_from(first).unwrap_or(0));
        let snapshot = session.snapshot(first)?;
        self.next += 1;
        self.sessions.insert(self.next, session);
        // About the answer's size: growing to it would hold the answer twice.
        let size = |block: &Arc<Block>| 256 + 128 * block.runs.len() + block.text.len();
        let mut writer = Writer { out: Vec::with_capacity(snapshot.blocks.iter().map(size).sum()) };
        writer.object(|own| {
            own.set("id", &self.next);
            snapshot.fields(own);
        });
        Ok(writer.out)
    }
}
