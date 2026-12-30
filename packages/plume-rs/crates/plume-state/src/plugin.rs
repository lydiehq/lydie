use std::any::Any;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

use plume_model::{Result, Value};

use crate::state::{EditorState, StateConfig};
use crate::transaction::Transaction;

/// A plugin's own state: its type is the plugin's to know.
pub type FieldValue = Arc<dyn Any + Send + Sync>;

/// How a plugin's state begins and what each transaction makes of it.
pub trait StateField: Send + Sync {
    /// `state` has its document, selection and the fields of the plugins before this one.
    fn init(&self, config: &StateConfig, state: &EditorState) -> Result<FieldValue>;

    /// `new` has its document, selection and the new fields of the plugins before this one.
    fn apply(
        &self,
        tr: &Transaction,
        value: &FieldValue,
        old: &EditorState,
        new: &EditorState,
    ) -> Result<FieldValue>;

    fn to_json(&self, _value: &FieldValue) -> Option<Value> {
        None
    }

    fn read_json(&self, _json: &Value, _state: &EditorState) -> Option<Result<FieldValue>> {
        None
    }
}

type Filter = dyn Fn(&Transaction, &EditorState) -> bool + Send + Sync;
type Append = dyn Fn(&[Arc<Transaction>], &EditorState, &EditorState) -> Result<Option<Transaction>>
    + Send
    + Sync;

#[derive(Clone, Default)]
pub struct PluginSpec {
    pub key: Option<PluginKey>,
    pub state: Option<Arc<dyn StateField>>,
    /// Whether a transaction may be applied to a state.
    pub filter_transaction: Option<Arc<Filter>>,
    /// A transaction to come after some, given the state before and after them.
    pub append_transaction: Option<Arc<Append>>,
    /// The history then keeps every step as it came, to be rebased.
    pub history_preserve_items: bool,
    /// Anything else the plugin wants to be found with.
    pub data: Option<FieldValue>,
}

struct PluginData {
    key: String,
    spec: PluginSpec,
}

#[derive(Clone)]
pub struct Plugin(Arc<PluginData>);

impl Plugin {
    pub fn new(spec: PluginSpec) -> Plugin {
        let key = spec.key.as_ref().map_or_else(|| create_key("plugin"), |key| key.0.clone());
        Plugin(Arc::new(PluginData { key, spec }))
    }

    pub fn key(&self) -> &str {
        &self.0.key
    }

    pub fn spec(&self) -> &PluginSpec {
        &self.0.spec
    }

    pub fn ptr_eq(&self, other: &Plugin) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }

    pub fn get_state(&self, state: &EditorState) -> Option<FieldValue> {
        state.field(&self.0.key).cloned()
    }
}

fn create_key(name: &str) -> String {
    static KEYS: Mutex<Option<HashMap<String, usize>>> = Mutex::new(None);
    let mut keys = KEYS.lock().unwrap_or_else(PoisonError::into_inner);
    let count = keys.get_or_insert_default().entry(name.into()).or_insert(0);
    *count += 1;
    if *count == 1 { format!("{name}$") } else { format!("{name}${}", *count - 1) }
}

/// Finds a plugin and its state. Two keys with the same name are different keys.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PluginKey(String);

impl PluginKey {
    pub fn new(name: &str) -> PluginKey {
        PluginKey(create_key(name))
    }

    pub fn name(&self) -> &str {
        &self.0
    }

    pub fn get(&self, state: &EditorState) -> Option<Plugin> {
        state.plugins().iter().find(|plugin| plugin.key() == self.0).cloned()
    }

    pub fn get_state(&self, state: &EditorState) -> Option<FieldValue> {
        state.field(&self.0).cloned()
    }
}
