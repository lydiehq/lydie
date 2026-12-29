//! The engine for a host in another language: JSON in, JSON out, and sessions by number. The methods
//! are the ones the JavaScript bundle puts on `globalThis.Plume` (`packages/plume/src/host.ts`), with
//! the same arguments, and `load` for a definition of the app's own.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::Arc;

use plume_model::{Error, Object, Result, Schema, Value, json};
use plume_state::Clock;
use plume_transform::Step;
use plume_yjs::{Doc, TypeKind, update_from_v2};

use crate::definition::{Issue, LoadOptions, Preset, load_definition, read_definition, with_grid};
use crate::session::shared::{SharedConfig, SharedOutput, unsupported_in};
use crate::session::{Session, SessionConfig, selection_range};
use crate::shared::{REMOTE, base64};
use crate::types::{Block, Fields, Point, Writer};

const STANDARD: &str = include_str!("../../../../plume/definitions/standard.json");

#[derive(Default)]
pub struct Host {
    presets: Vec<Arc<Preset>>,
    standard: Option<Arc<Preset>>,
    sessions: HashMap<i64, Session>,
    next: i64,
    /// Instead of the system's, for a harness that moves it.
    pub clock: Option<Clock>,
    /// For a harness that holds the binding to y-prosemirror: a shared page is not guarded.
    pub unguarded: bool,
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
        // An empty text is none, as in JavaScript.
        if matches!(self.raw(index), "null" | "\"\"") {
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
            "openYjs" => return self.open_shared(&args.text(0)?),
            "checkYjs" => return self.check_shared(&args.text(0)?),
            _ => {}
        }
        let id = args.int(0).ok_or_else(|| Error::range("A session's number, please"))?;
        if method == "close" {
            let mut session = self.sessions.remove(&id);
            return match session.as_mut().filter(|session| session.is_shared()) {
                Some(session) => answered(&session.close_shared()?, |_| {}),
                None => Ok(b"null".to_vec()),
            };
        }
        let session = self.sessions.get_mut(&id);
        let session =
            session.ok_or_else(|| crate::util::other(format!("plume: no session {id}")))?;
        if session.is_shared()
            && let Some(answer) = call_shared(session, method, &args)?
        {
            return Ok(answer);
        }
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
            "transact" => Writer::text(&transact(session, &args)?),
            "remote" => Writer::text(&session.remote_text(args.value(1)?.to_js_string())?),
            "copy" => Writer::text(&session.copy(args.range(1)?)?),
            "applyUpdate" | "applyUpdates" | "applyAwareness" | "setFocused" | "tick" | "state"
            | "stateVector" => {
                return Err(crate::util::other(format!("plume-yjs: no Yjs page {id}")));
            }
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
        let preset = self.preset(&config)?;
        let schema = preset.names.schema;
        let doc = if doc == "null" { None } else { Some(json::parse_node(schema, doc)?) };
        drop(text);
        let mut session = Session::new(SessionConfig {
            doc,
            history: true,
            ..self.session_config(preset, &config)
        })?;
        let snapshot = session.snapshot(first(&config))?;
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

    /// The definition a page is opened with.
    fn preset(&mut self, config: &Value) -> Result<Arc<Preset>> {
        let schema = config.get("schema");
        Ok(if schema.truthy() {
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
        })
    }

    fn session_config(&self, preset: Arc<Preset>, config: &Value) -> SessionConfig {
        SessionConfig {
            preset,
            doc: None,
            history: false,
            mac: config.get("mac").truthy(),
            editable: !matches!(config.get("editable"), Value::Bool(false)),
            placeholder: config.get("placeholder").as_str().cloned(),
            clock: self.clock.clone(),
        }
    }

    /// Opens a page from its Yjs state: `{ id, ...snapshot }` and what `SharedOutput` has. A page that
    /// holds something the definition has no place for opens read-only, with the `reason`.
    ///
    /// `client` is this replica's client id, drawn by the embedder from a source of randomness. One that is
    /// in the state already is refused: Yjs would write on under it, and two replicas with one id end
    /// with two documents. The page's own app and this engine are two replicas, each with an id.
    fn open_shared(&mut self, text: &str) -> Result<Vec<u8>> {
        let (config, state) = shared_config(text)?;
        let client = client_of(&config)?.ok_or_else(|| Error::range(NO_CLIENT))?;
        let doc = replica(client, &config, state)?;
        if doc.knows(client) {
            return Err(Error::range(format!(
                "plume-yjs: the page has the client {client} already"
            )));
        }
        let preset = self.preset(&config)?;
        let own = SharedConfig {
            doc,
            fragment: fragment_of(&config),
            user: config.get("user").clone(),
            focused: matches!(config.get("focused"), Value::Bool(true)),
            guard: !self.unguarded,
        };
        let mut session = Session::open_shared(self.session_config(preset, &config), own)?;
        let snapshot = session.snapshot(first(&config))?;
        self.next += 1;
        let answer = answered(&session.take_shared()?, |own| {
            own.set("id", &self.next);
            snapshot.fields(own);
        });
        self.sessions.insert(self.next, session);
        answer
    }

    /// Whether a page can be edited here without losing any of it, before opening it.
    fn check_shared(&mut self, text: &str) -> Result<Vec<u8>> {
        let (config, state) = shared_config(text)?;
        let doc = match client_of(&config)? {
            Some(client) => replica(client, &config, state)?,
            None => replica(Doc::default().client_id, &config, state)?,
        };
        let preset = self.preset(&config)?;
        let found = unsupported_in(doc, fragment_of(&config), &preset.names)?;
        let (reason, code) = found.unzip();
        let mut writer = Writer::default();
        writer.object(|own| {
            own.set("ok", &reason.is_none());
            own.maybe("reason", &reason.as_deref());
            own.maybe("code", &code);
        });
        Ok(writer.out)
    }
}

const NO_CLIENT: &str =
    "plume-yjs: openYjs needs `client`, a random number under 2^32 for this replica";

fn first(config: &Value) -> Option<usize> {
    config.get("first").as_int().map(|first| usize::try_from(first).unwrap_or(0))
}

fn fragment_of(config: &Value) -> plume_model::Str {
    config.get("fragment").as_str().cloned().unwrap_or_else(|| "default".into())
}

fn client_of(config: &Value) -> Result<Option<u64>> {
    let client = config.get("client");
    if crate::util::nullish(client) {
        return Ok(None);
    }
    let client = client.as_int().and_then(|client| u64::try_from(client).ok());
    client.filter(|client| *client > 0).map(Some).ok_or_else(|| Error::range(NO_CLIENT))
}

/// A shared page's options, and its state as it came: that can be most of the page's size.
fn shared_config(text: &str) -> Result<(Value, Option<&str>)> {
    let mut config = Object::new();
    let mut state = None;
    for (name, value) in json::members(text)? {
        if name.is("state") {
            state = Some(value).filter(|value| *value != "null");
        } else {
            config.set(name, Value::parse(value)?);
        }
    }
    Ok((Value::Object(Arc::new(config)), state))
}

fn replica(client: u64, config: &Value, state: Option<&str>) -> Result<Doc> {
    let mut doc = Doc::new(client);
    let mut updates = Vec::new();
    if let Some(state) = state {
        let state = json::unquoted(state)?;
        if !state.is_empty() {
            let state = base64::decode(&state)?;
            let is_second = config.get("version").as_int() == Some(2);
            updates.push(if is_second { update_from_v2(&state)? } else { state });
        }
    }
    updates.extend(decoded(config.get("updates"))?);
    // One change: what a later update brings, an earlier one may wait for.
    doc.transact_by(REMOTE, |doc| {
        updates.iter().try_for_each(|update| doc.apply_update(update))?;
        doc.take_waiting()
    })?;
    doc.get(&fragment_of(config), TypeKind::XmlFragment)?;
    Ok(doc)
}

/// A list of base64.
fn decoded(updates: &Value) -> Result<Vec<Vec<u8>>> {
    let updates = updates.as_array().unwrap_or_default().iter();
    updates.map(|update| base64::decode(&update.to_js_string().to_string_lossy())).collect()
}

fn transact(session: &mut Session, args: &Arguments) -> Result<crate::types::Update> {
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
    session.transact(tr)
}

/// An answer about a shared page: the engine's own fields and those of the page.
fn answered(shared: &SharedOutput, body: impl FnOnce(&mut Fields)) -> Result<Vec<u8>> {
    let mut writer = Writer::default();
    writer.object(|own| {
        body(own);
        own.set("yjs", &shared.yjs);
        own.set("awareness", &shared.awareness);
        own.set("editable", &shared.editable);
        own.set("reason", &shared.reason);
        own.set("code", &shared.code);
        own.set("gap", &shared.gap);
    });
    Ok(writer.out)
}

/// The methods a shared page has besides, or answers in its own way; none for the others.
fn call_shared(session: &mut Session, method: &str, args: &Arguments) -> Result<Option<Vec<u8>>> {
    let text = |index: usize| args.value(index).map(|text| text.to_js_string().to_string_lossy());
    let update = match method {
        "applyUpdate" => session.apply_updates(&[base64::decode(&text(1)?)?])?,
        "applyUpdates" => session.apply_updates(&decoded(&args.parsed(1)?)?)?,
        "applyAwareness" => session.apply_awareness(&base64::decode(&text(1)?)?)?,
        "setFocused" => session.set_focused(args.value(1)?.truthy())?,
        "tick" => session.tick(args.int(1))?,
        "dispatch" => session.dispatch(&args.parsed(1)?)?,
        "decorate" => {
            let decorations = args.parsed(2)?;
            let decorations = decorations.as_array().unwrap_or_default();
            session.set_decorations(&args.value(1)?.to_js_string(), decorations)?
        }
        "more" => session.more(args.int(1).map(|count| usize::try_from(count).unwrap_or(0)))?,
        "find" => session.find(&args.parsed(1)?)?,
        "transact" | "remote" if !session.can_edit() => {
            return Err(crate::util::other("plume-yjs: the page is read-only"));
        }
        "transact" => transact(session, args)?,
        "remote" => session.remote_text(args.value(1)?.to_js_string())?,
        "snapshot" => {
            let snapshot = session.snapshot(None)?;
            return answered(&session.take_shared()?, |own| snapshot.fields(own)).map(Some);
        }
        "state" => {
            let vector = text(1).ok().filter(|vector| args.raw(1) != "null" && !vector.is_empty());
            let vector = vector.map(|vector| base64::decode(&vector)).transpose()?;
            let state = base64::encode(&session.page_state(vector.as_deref())?);
            return Ok(Some(Writer::text(&*state)));
        }
        "stateVector" => {
            return Ok(Some(Writer::text(&*base64::encode(&session.page_vector()?))));
        }
        // The server makes the Markdown of a shared page: there is nothing to save from here.
        "changes" => return Ok(Some(b"null".to_vec())),
        _ => return Ok(None),
    };
    answered(&session.take_shared()?, |own| update.fields(own)).map(Some)
}
