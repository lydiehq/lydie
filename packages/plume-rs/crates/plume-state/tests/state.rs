//! What upstream's tests leave out of `EditorState`.

use std::sync::{Arc, Mutex};

use plume_model::testing::*;
use plume_model::{Result, Value};
use plume_state::{
    EditorState, FieldValue, Plugin, PluginSpec, StateConfig, StateField, Transaction,
};

fn state(plugins: &[Plugin]) -> (StateConfig, EditorState) {
    let plugins = plugins.to_vec();
    let config = StateConfig { schema: Some(schema()), plugins, ..StateConfig::default() };
    let state = EditorState::create(&config).unwrap();
    (config, state)
}

fn typed(state: &EditorState, text: &'static str) -> Result<Transaction> {
    let mut tr = state.tr();
    tr.insert_text(text)?;
    Ok(tr)
}

type Seen = Arc<Mutex<Vec<(usize, String, String)>>>;

/// Keeps what it is given: how many transactions, and the text before and after them.
fn watching(seen: &Seen) -> Plugin {
    let seen = seen.clone();
    Plugin::new(PluginSpec {
        append_transaction: Some(Arc::new(move |trs, old, new| {
            let text = |state: &EditorState| {
                String::from_utf16(&state.doc().text_content().unwrap()).unwrap()
            };
            seen.lock().unwrap().push((trs.len(), text(old), text(new)));
            Ok(None)
        })),
        ..PluginSpec::default()
    })
}

#[test]
fn a_plugin_is_given_what_came_since_it_was_last_asked() {
    let (first, last) = (Seen::default(), Seen::default());
    let adds = Plugin::new(PluginSpec {
        append_transaction: Some(Arc::new(|trs, _, state| {
            if trs.len() == 1 && trs[0].meta("appendedTransaction").is_none() {
                return typed(state, "b").map(Some);
            }
            Ok(None)
        })),
        ..PluginSpec::default()
    });
    let (_, state) = state(&[watching(&first), adds, watching(&last)]);
    let (_, trs) = state.apply_transaction(typed(&state, "a").unwrap()).unwrap();
    assert_eq!(trs.len(), 2);
    let own = |count: usize, old: &str, new: &str| (count, old.to_string(), new.to_string());
    assert_eq!(*first.lock().unwrap(), [own(1, "", "a"), own(1, "a", "ab")]);
    assert_eq!(*last.lock().unwrap(), [own(2, "", "ab")]);
}

struct Name(&'static str);

impl StateField for Name {
    fn init(&self, _: &StateConfig, _: &EditorState) -> Result<FieldValue> {
        Ok(Arc::new(format!("{} new", self.0)))
    }

    fn apply(
        &self,
        _: &Transaction,
        value: &FieldValue,
        _: &EditorState,
        _: &EditorState,
    ) -> Result<FieldValue> {
        Ok(value.clone())
    }

    fn to_json(&self, _: &FieldValue) -> Option<Value> {
        Some(self.0.into())
    }

    fn read_json(&self, json: &Value, _: &EditorState) -> Option<Result<FieldValue>> {
        Some(Ok(Arc::new(format!("{} read {}", self.0, json.to_json()))))
    }
}

fn named(name: &'static str) -> Plugin {
    Plugin::new(PluginSpec { state: Some(Arc::new(Name(name))), ..PluginSpec::default() })
}

#[test]
fn a_field_is_read_under_its_own_name_and_made_where_the_json_has_none() {
    let (one, two) = (named("one"), named("two"));
    let (config, state) = state(&[one.clone(), two.clone()]);
    let json = state.to_json(&[("b", &two)]).unwrap();
    let fields = [("a", &one), ("b", &two)];
    let read = EditorState::from_json(&config, &json, &fields).unwrap();
    let value = |plugin: &Plugin| {
        plugin.get_state(&read).unwrap().downcast_ref::<String>().unwrap().clone()
    };
    assert_eq!(value(&one), "one new");
    assert_eq!(value(&two), r#"two read "two""#);
}

#[test]
fn the_document_and_the_selection_keep_their_names() {
    let plugin = named("one");
    let (config, state) = state(std::slice::from_ref(&plugin));
    for name in ["doc", "selection"] {
        assert!(state.to_json(&[(name, &plugin)]).is_err());
    }
    assert!(state.to_json(&[("other", &plugin)]).is_ok());
    let Err(error) = EditorState::from_json(&config, &Value::Null, &[]) else {
        panic!("nothing was read as a state");
    };
    assert!(error.to_string().contains("Invalid input for EditorState.fromJSON"), "{error}");
}
