//! The engine for a host in another language: JSON in, JSON out, and sessions by number. The methods
//! are the ones the JavaScript bundle puts on `globalThis.Plume` (`packages/plume/src/host.ts`), with
//! the same arguments, and `load` for a definition of the app's own.

use std::collections::HashMap;
use std::sync::Arc;

use plume_model::{Error, Result, Schema, Value};
use plume_state::Clock;
use plume_transform::Step;

use crate::definition::{Issue, LoadOptions, Preset, load_definition, read_definition, with_grid};
use crate::session::{Session, SessionConfig, selection_range};
use crate::types::Writer;
use crate::util::nullish;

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

/// An argument that is JSON: its text, as the JavaScript host takes it, or the value itself.
fn parsed(value: &Value) -> Result<Value> {
    match value {
        Value::Str(text) => Value::parse(&text.to_string_lossy()),
        value => Ok(value.clone()),
    }
}

impl Host {
    /// Calls a method with its arguments in order. The answer is JSON's text.
    pub fn call(&mut self, method: &str, args: &[Value]) -> Result<Vec<u8>> {
        let arg = |index: usize| args.get(index).unwrap_or(&Value::Undefined);
        match method {
            "load" => return self.load(arg(0), arg(1)),
            "open" => return self.open(parsed(arg(0))?),
            _ => {}
        }
        let id = arg(0).as_int().ok_or_else(|| Error::range("A session's number, please"))?;
        if method == "close" {
            self.sessions.remove(&id);
            return Ok(b"null".to_vec());
        }
        let session = self.sessions.get_mut(&id);
        let session =
            session.ok_or_else(|| crate::util::other(format!("plume: no session {id}")))?;
        let range = |value: &Value| {
            if nullish(value) { Ok(None) } else { selection_range(&parsed(value)?).map(Some) }
        };
        Ok(match method {
            "dispatch" => Writer::text(&session.dispatch(&parsed(arg(1))?)?),
            "snapshot" => Writer::text(&session.snapshot(None)?),
            "more" => {
                let count = arg(1).as_int().map(|count| usize::try_from(count).unwrap_or(0));
                Writer::text(&session.more(count)?)
            }
            "find" => Writer::text(&session.find(&parsed(arg(1))?)?),
            "quote" => Writer::text(&session.quote(range(arg(1))?)?),
            "decorate" => {
                let decorations = parsed(arg(2))?;
                let decorations = decorations.as_array().unwrap_or_default();
                Writer::text(&session.set_decorations(&arg(1).to_js_string(), decorations)?)
            }
            "changes" => Writer::text(&session.changes()?),
            "document" => Writer::text(&session.state().doc().to_json()),
            "blocks" => Writer::text(&session.blocks()?.to_vec()),
            "transact" => {
                let steps = parsed(arg(1))?;
                let mut tr = session.state().tr();
                for step in steps.as_array().unwrap_or_default() {
                    let step = Step::from_json(tr.doc.node_type().schema(), step)?;
                    tr.step(step)?;
                }
                let options = arg(2);
                let options = if nullish(options) { Value::Null } else { parsed(options)? };
                // Then the person's undo leaves the change alone.
                if matches!(options.get("undoable"), Value::Bool(false)) {
                    tr.set_meta("addToHistory", false);
                }
                Writer::text(&session.transact(tr)?)
            }
            "remote" => Writer::text(&session.remote_text(arg(1).to_js_string())?),
            "copy" => Writer::text(&session.copy(range(arg(1))?)?),
            _ => return Err(crate::util::other(format!("plume: no method {method}"))),
        })
    }

    /// Reads a definition and gives its number, for `open`. `options.tables` is "grid" to draw tables
    /// as grids of cells.
    fn load(&mut self, definition: &Value, options: &Value) -> Result<Vec<u8>> {
        let options = if nullish(options) { Value::Null } else { parsed(options)? };
        let grid = options.get("tables").as_str().is_some_and(|tables| tables.is("grid"));
        let preset = match definition {
            Value::Str(text) if !grid => {
                read_definition(&text.to_string_lossy(), &LoadOptions::default())
            }
            definition => {
                let document = parsed(definition)?;
                let document = if grid { with_grid(&document) } else { document };
                let text = document.to_json();
                read_definition(&text, &LoadOptions::default())
            }
        };
        self.presets.push(Arc::new(preset.map_err(invalid)?));
        let id = Value::object([("definition", (self.presets.len() - 1).into())]);
        Ok(Writer::text(&id))
    }

    fn open(&mut self, config: Value) -> Result<Vec<u8>> {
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
        let doc = config.get("doc");
        let doc = if nullish(doc) { None } else { Some(preset.names.schema.node_from_json(doc)?) };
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
        // A long page as JSON takes more than the page itself.
        drop(config);
        let snapshot = session.snapshot(first)?;
        self.next += 1;
        self.sessions.insert(self.next, session);
        let mut writer = Writer::default();
        writer.object(|own| {
            own.set("id", &self.next);
            snapshot.fields(own);
        });
        Ok(writer.out)
    }
}
