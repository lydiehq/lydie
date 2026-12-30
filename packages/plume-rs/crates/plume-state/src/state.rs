use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use plume_model::{Error, Marks, Node, Object, Result, Schema, Value};

use crate::plugin::{FieldValue, Plugin};
use crate::selection::Selection;
use crate::transaction::{Meta, Transaction};

/// The time in milliseconds, which only the history's grouping reads.
pub type Clock = Arc<dyn Fn() -> i64 + Send + Sync>;

pub fn system_clock() -> Clock {
    Arc::new(|| {
        SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_millis() as i64)
    })
}

/// What a state is made from: a document, or a schema whose emptiest document it then has.
#[derive(Clone, Default)]
pub struct StateConfig {
    pub schema: Option<Schema>,
    pub doc: Option<Node>,
    pub selection: Option<Selection>,
    pub stored_marks: Option<Marks>,
    pub plugins: Vec<Plugin>,
    /// Without one it is the system's.
    pub clock: Option<Clock>,
}

struct Configuration {
    schema: Schema,
    plugins: Vec<Plugin>,
    clock: Clock,
}

impl Configuration {
    fn new(schema: Schema, plugins: Vec<Plugin>, clock: Clock) -> Result<Arc<Configuration>> {
        for (i, plugin) in plugins.iter().enumerate() {
            if plugins[..i].iter().any(|other| other.key() == plugin.key()) {
                let key = plugin.key();
                return Err(Error::range(format!(
                    "Adding different instances of a keyed plugin ({key})"
                )));
            }
        }
        Ok(Arc::new(Configuration { schema, plugins, clock }))
    }
}

#[derive(Clone)]
pub struct EditorState {
    config: Arc<Configuration>,
    doc: Node,
    selection: Selection,
    stored_marks: Option<Marks>,
    scroll_to_selection: u64,
    /// By plugin, as far as they have been made.
    fields: Vec<Option<FieldValue>>,
}

impl EditorState {
    pub fn create(config: &StateConfig) -> Result<EditorState> {
        let schema = config.doc.as_ref().map(|doc| doc.node_type().schema()).or(config.schema);
        let schema = schema.ok_or_else(|| Error::missing("a schema"))?;
        let doc = match &config.doc {
            Some(doc) => doc.clone(),
            None => {
                let filled = schema.top_node_type().create_and_fill(&Value::Null, None, None)?;
                filled.ok_or_else(|| Error::missing("a document"))?
            }
        };
        let selection = match &config.selection {
            Some(selection) => selection.clone(),
            None => Selection::at_start(&doc)?,
        };
        let clock = config.clock.clone().unwrap_or_else(system_clock);
        let mut state = EditorState {
            config: Configuration::new(schema, config.plugins.clone(), clock)?,
            doc,
            selection,
            stored_marks: config.stored_marks.clone(),
            scroll_to_selection: 0,
            fields: Vec::with_capacity(config.plugins.len()),
        };
        for plugin in &config.plugins {
            let value = match &plugin.spec().state {
                Some(field) => Some(field.init(config, &state)?),
                None => None,
            };
            state.fields.push(value);
        }
        Ok(state)
    }

    pub fn doc(&self) -> &Node {
        &self.doc
    }

    pub fn selection(&self) -> &Selection {
        &self.selection
    }

    /// The marks what is typed next gets, when they are not those around the caret.
    pub fn stored_marks(&self) -> Option<&Marks> {
        self.stored_marks.as_ref()
    }

    pub fn schema(&self) -> Schema {
        self.config.schema
    }

    pub fn plugins(&self) -> &[Plugin] {
        &self.config.plugins
    }

    /// Goes up with every transaction that wants the selection in view.
    pub fn scroll_to_selection(&self) -> u64 {
        self.scroll_to_selection
    }

    pub fn clock(&self) -> Clock {
        self.config.clock.clone()
    }

    pub fn now(&self) -> i64 {
        (self.config.clock)()
    }

    pub(crate) fn field(&self, key: &str) -> Option<&FieldValue> {
        let index = self.config.plugins.iter().position(|plugin| plugin.key() == key)?;
        self.fields.get(index)?.as_ref()
    }

    /// Start a transaction.
    pub fn tr(&self) -> Transaction {
        Transaction::new(self)
    }

    pub fn apply(&self, tr: Transaction) -> Result<EditorState> {
        Ok(self.apply_transaction(tr)?.0)
    }

    fn accepts(&self, tr: &Transaction, ignore: Option<usize>) -> bool {
        self.config.plugins.iter().enumerate().all(|(i, plugin)| {
            let filter = plugin.spec().filter_transaction.as_ref();
            Some(i) == ignore || filter.is_none_or(|filter| filter(tr, self))
        })
    }

    /// The state after a transaction and what plugins append to it, and all of these. When a
    /// plugin refuses the transaction there are none, and the state is this one.
    pub fn apply_transaction(
        &self,
        root: Transaction,
    ) -> Result<(EditorState, Vec<Arc<Transaction>>)> {
        self.apply_transaction_with(root, &mut |_, _| Ok(()))
    }

    /// The same, where `applied` is called with each transaction as it is applied and the state it was applied
    /// to, as a plugin's own `apply` is in JavaScript: also for those before one that fails.
    pub fn apply_transaction_with(
        &self,
        root: Transaction,
        applied: &mut dyn FnMut(&EditorState, &Transaction) -> Result<()>,
    ) -> Result<(EditorState, Vec<Arc<Transaction>>)> {
        if !self.accepts(&root, None) {
            return Ok((self.clone(), Vec::new()));
        }
        let root = Arc::new(root);
        let mut trs = vec![root.clone()];
        let mut state = self.apply_inner(&root)?;
        applied(self, &root)?;
        // By plugin, the state it saw last and how many transactions there were.
        let mut seen: Option<Vec<(EditorState, usize)>> = None;
        loop {
            let mut have_new = false;
            for (i, plugin) in self.config.plugins.iter().enumerate() {
                let Some(append) = &plugin.spec().append_transaction else { continue };
                let (old, n) = match &seen {
                    Some(seen) => (&seen[i].0, seen[i].1),
                    None => (self, 0),
                };
                let appended = if n < trs.len() { append(&trs[n..], old, &state)? } else { None };
                if let Some(mut tr) = appended
                    && state.accepts(&tr, Some(i))
                {
                    tr.put_meta("appendedTransaction", Meta::Transaction(root.clone()));
                    if seen.is_none() {
                        let all = 0..self.config.plugins.len();
                        let first = all.map(|j| {
                            if j < i { (state.clone(), trs.len()) } else { (self.clone(), 0) }
                        });
                        seen = Some(first.collect());
                    }
                    let tr = Arc::new(tr);
                    let next = state.apply_inner(&tr)?;
                    applied(&state, &tr)?;
                    state = next;
                    trs.push(tr);
                    have_new = true;
                }
                if let Some(seen) = &mut seen {
                    seen[i] = (state.clone(), trs.len());
                }
            }
            if !have_new {
                return Ok((state, trs));
            }
        }
    }

    fn apply_inner(&self, tr: &Transaction) -> Result<EditorState> {
        if *tr.before() != self.doc {
            return Err(Error::range("Applying a mismatched transaction"));
        }
        let selection = tr.selection()?;
        let stored_marks = selection.cursor().and_then(|_| tr.stored_marks().cloned());
        let mut new = EditorState {
            config: self.config.clone(),
            doc: tr.doc.clone(),
            selection,
            stored_marks,
            scroll_to_selection: self.scroll_to_selection + u64::from(tr.scrolled_into_view()),
            fields: Vec::with_capacity(self.fields.len()),
        };
        for (plugin, value) in self.config.plugins.iter().zip(&self.fields) {
            let value = match (&plugin.spec().state, value) {
                (Some(field), Some(value)) => Some(field.apply(tr, value, self, &new)?),
                _ => None,
            };
            new.fields.push(value);
        }
        Ok(new)
    }

    /// The same state with other plugins. Those it had keep their state.
    pub fn reconfigure(&self, plugins: Vec<Plugin>) -> Result<EditorState> {
        let config = StateConfig { plugins: plugins.clone(), ..StateConfig::default() };
        let clock = self.config.clock.clone();
        let mut state = EditorState {
            config: Configuration::new(self.config.schema, plugins.clone(), clock)?,
            fields: Vec::with_capacity(plugins.len()),
            ..self.clone()
        };
        for plugin in &plugins {
            let value = match (self.field(plugin.key()), &plugin.spec().state) {
                (Some(value), _) => Some(value.clone()),
                (None, Some(field)) => Some(field.init(&config, &state)?),
                (None, None) => None,
            };
            state.fields.push(value);
        }
        Ok(state)
    }

    /// `fields` are the plugins whose state goes along, under a name for each.
    pub fn to_json(&self, fields: &[(&str, &Plugin)]) -> Result<Value> {
        let mut result = Object::new();
        result.set("doc".into(), self.doc.to_json());
        result.set("selection".into(), self.selection.to_json());
        if let Some(marks) = &self.stored_marks {
            result.set("storedMarks".into(), marks.to_json());
        }
        for (name, plugin) in fields {
            if *name == "doc" || *name == "selection" {
                let message = "The JSON fields `doc` and `selection` are reserved";
                return Err(Error::range(message));
            }
            if let (Some(field), Some(value)) = (&plugin.spec().state, self.field(plugin.key()))
                && let Some(json) = field.to_json(value)
            {
                result.set((*name).into(), json);
            }
        }
        Ok(Value::Object(Arc::new(result)))
    }

    /// `config` needs its schema; of the rest, the plugins and the clock are used.
    pub fn from_json(
        config: &StateConfig,
        json: &Value,
        fields: &[(&str, &Plugin)],
    ) -> Result<EditorState> {
        if !json.truthy() {
            return Err(Error::range("Invalid input for EditorState.fromJSON"));
        }
        let missing = || Error::range("Required config field 'schema' missing");
        let schema = config.schema.ok_or_else(missing)?;
        let doc = schema.node_from_json(json.get("doc"))?;
        let selection = Selection::from_json(&doc, json.get("selection"))?;
        let marks = json.get("storedMarks").as_array();
        let clock = config.clock.clone().unwrap_or_else(system_clock);
        let mut state = EditorState {
            config: Configuration::new(schema, config.plugins.clone(), clock)?,
            doc,
            selection,
            stored_marks: marks.map(|marks| Marks::from_json(schema, marks)).transpose()?,
            scroll_to_selection: 0,
            fields: Vec::with_capacity(config.plugins.len()),
        };
        for plugin in &config.plugins {
            let Some(field) = &plugin.spec().state else {
                state.fields.push(None);
                continue;
            };
            let named = fields.iter().find(|(name, other)| {
                other.key() == plugin.key() && !json.get(name).is_undefined()
            });
            let read = named.and_then(|(name, _)| field.read_json(json.get(name), &state));
            let value = read.unwrap_or_else(|| field.init(config, &state))?;
            state.fields.push(Some(value));
        }
        Ok(state)
    }
}
