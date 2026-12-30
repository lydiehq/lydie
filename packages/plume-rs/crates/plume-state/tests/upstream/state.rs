use std::sync::Arc;

use plume_model::testing::*;
use plume_model::{Node, Result, Value, doc, p};
use plume_state::{
    EditorState, FieldValue, Meta, Plugin, PluginKey, PluginSpec, Selection, StateConfig,
    StateField, Transaction,
};

struct MessageCount;

impl StateField for MessageCount {
    fn init(&self, _: &StateConfig, _: &EditorState) -> Result<FieldValue> {
        Ok(Arc::new(0_i64))
    }

    fn apply(
        &self,
        _: &Transaction,
        value: &FieldValue,
        _: &EditorState,
        _: &EditorState,
    ) -> Result<FieldValue> {
        Ok(Arc::new(count(value) + 1))
    }

    fn to_json(&self, value: &FieldValue) -> Option<Value> {
        Some(count(value).into())
    }

    fn read_json(&self, json: &Value, _: &EditorState) -> Option<Result<FieldValue>> {
        Some(Ok(Arc::new(json.as_int()?)))
    }
}

fn count(value: &FieldValue) -> i64 {
    *value.downcast_ref().unwrap()
}

fn message_count() -> (PluginKey, Plugin) {
    let key = PluginKey::new("messageCount");
    let spec = PluginSpec {
        key: Some(key.clone()),
        state: Some(Arc::new(MessageCount)),
        ..PluginSpec::default()
    };
    (key, Plugin::new(spec))
}

fn counted(plugin: &Plugin, state: &EditorState) -> Option<i64> {
    plugin.get_state(state).map(|value| count(&value))
}

fn transaction_plugin() -> Plugin {
    Plugin::new(PluginSpec {
        filter_transaction: Some(Arc::new(|tr, _| !tr.meta_value("filtered").truthy())),
        append_transaction: Some(Arc::new(|trs, _, state| {
            if !trs.last().is_some_and(|last| last.meta_value("append").truthy()) {
                return Ok(None);
            }
            typed(state, "A").map(Some)
        })),
        ..PluginSpec::default()
    })
}

fn typed(state: &EditorState, text: &'static str) -> Result<Transaction> {
    let mut tr = state.tr();
    tr.insert_text(text)?;
    Ok(tr)
}

fn config(plugins: &[&Plugin]) -> StateConfig {
    let plugins = plugins.iter().copied().cloned().collect();
    StateConfig { schema: Some(schema()), plugins, ..StateConfig::default() }
}

fn with_plugins(plugins: &[&Plugin]) -> EditorState {
    EditorState::create(&config(plugins)).unwrap()
}

fn with_doc(doc: Node, plugins: Vec<Plugin>) -> EditorState {
    EditorState::create(&StateConfig { doc: Some(doc), plugins, ..StateConfig::default() }).unwrap()
}

mod state_ {
    use super::*;

    #[test]
    fn creates_a_default_doc() {
        assert_eq!(*with_plugins(&[]).doc(), doc!(p!()).node);
    }

    #[test]
    fn creates_a_default_selection() {
        let state = with_doc(doc!(p!("foo")).node, vec![]);
        assert_eq!((state.selection().from(), state.selection().to()), (1, 1));
    }

    #[test]
    fn applies_transform_transactions() {
        let state = with_plugins(&[]);
        let new_state = state.apply(typed(&state, "hi").unwrap()).unwrap();
        assert_eq!(*state.doc(), doc!(p!()).node);
        assert_eq!(*new_state.doc(), doc!(p!("hi")).node);
        assert_eq!(new_state.selection().from(), 3);
    }

    #[test]
    fn supports_plugin_fields() {
        let (_, plugin) = message_count();
        let state = with_plugins(&[&plugin]);
        let new_state = state.apply(state.tr()).unwrap().apply(state.tr()).unwrap();
        assert_eq!(counted(&plugin, &state), Some(0));
        assert_eq!(counted(&plugin, &new_state), Some(2));
    }

    #[test]
    fn can_be_serialized_to_json() {
        let (_, plugin) = message_count();
        let state = with_doc(doc!(p!("ok")).node, vec![plugin.clone()]);
        let mut tr = state.tr();
        tr.set_selection(Selection::text_at(state.doc(), 3, 3).unwrap()).unwrap();
        let state = state.apply(tr).unwrap();
        let fields = [("count", &plugin)];
        let json = state.to_json(&fields).unwrap();
        assert_eq!(
            json.to_json(),
            r#"{"doc":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"ok"}]}]},"selection":{"type":"text","anchor":3,"head":3},"count":1}"#
        );
        let config = config(&[&plugin]);
        let copy = EditorState::from_json(&config, &json, &fields).unwrap();
        assert_eq!(copy.doc(), state.doc());
        assert_eq!(copy.selection().from(), 3);
        assert_eq!(counted(&plugin, &copy), Some(1));

        let limited = state.to_json(&[]).unwrap();
        assert!(limited.get("doc").truthy());
        assert!(limited.get("messageCount$").is_undefined());
        let again = EditorState::from_json(&config, &limited, &[]).unwrap();
        assert_eq!(counted(&plugin, &again), Some(0));
    }

    #[test]
    fn supports_specifying_and_persisting_storedmarks() {
        let state = EditorState::create(&StateConfig {
            doc: Some(doc!(p!("ok")).node),
            stored_marks: Some(marks([&mark("em")])),
            ..StateConfig::default()
        })
        .unwrap();
        assert_eq!(state.stored_marks().unwrap().len(), 1);
        let json = state.to_json(&[]).unwrap();
        let copy = EditorState::from_json(&config(&[]), &json, &[]).unwrap();
        assert_eq!(copy.stored_marks().unwrap().len(), 1);
    }

    #[test]
    fn supports_reconfiguration() {
        let (_, plugin) = message_count();
        let state = with_plugins(&[&plugin]);
        assert_eq!(counted(&plugin, &state), Some(0));
        let without = state.reconfigure(vec![]).unwrap();
        assert_eq!(counted(&plugin, &without), None);
        assert_eq!(without.plugins().len(), 0);
        assert_eq!(*without.doc(), doc!(p!()).node);
        let re_add = without.reconfigure(vec![plugin.clone()]).unwrap();
        assert_eq!(counted(&plugin, &re_add), Some(0));
        assert_eq!(re_add.plugins().len(), 1);
    }

    #[test]
    fn allows_plugins_to_filter_transactions() {
        let state = with_plugins(&[&transaction_plugin()]);
        let (applied, trs) = state.apply_transaction(typed(&state, "X").unwrap()).unwrap();
        assert_eq!(*applied.doc(), doc!(p!("X")).node);
        assert_eq!(trs.len(), 1);
        let mut tr = typed(&state, "Y").unwrap();
        tr.set_meta("filtered", true);
        let (applied, trs) = state.apply_transaction(tr).unwrap();
        assert!(applied.doc().ptr_eq(state.doc()));
        assert_eq!(trs.len(), 0);
    }

    #[test]
    fn allows_plugins_to_append_transactions() {
        let state = with_plugins(&[&transaction_plugin()]);
        let mut tr = typed(&state, "X").unwrap();
        tr.set_meta("append", true);
        let (applied, trs) = state.apply_transaction(tr).unwrap();
        assert_eq!(*applied.doc(), doc!(p!("XA")).node);
        assert_eq!(trs.len(), 2);
    }

    #[test]
    fn stores_a_reference_to_a_root_transaction_for_appended_transactions() {
        let plugin = Plugin::new(PluginSpec {
            append_transaction: Some(Arc::new(|_, _, state| typed(state, "Y").map(Some))),
            ..PluginSpec::default()
        });
        let state = with_plugins(&[&plugin]);
        let (_, trs) = state.apply_transaction(typed(&state, "X").unwrap()).unwrap();
        assert_eq!(trs.len(), 2);
        let Some(Meta::Transaction(root)) = trs[1].meta("appendedTransaction") else {
            panic!("no root transaction");
        };
        assert!(Arc::ptr_eq(root, &trs[0]));
    }

    #[test]
    fn supports_json_stringify_tojson_arguments() {
        assert!(!with_plugins(&[]).to_json(&[]).unwrap().to_json().is_empty());
    }
}

mod plugin {
    use super::*;

    #[test]
    fn can_be_found_by_key() {
        let (key, plugin) = message_count();
        let state = with_plugins(&[&plugin]);
        assert!(key.get(&state).unwrap().ptr_eq(&plugin));
        assert_eq!(count(&key.get_state(&state).unwrap()), 0);
    }

    #[test]
    fn generates_new_keys() {
        let plugin = || Plugin::new(PluginSpec::default());
        assert_ne!(plugin().key(), plugin().key());
        assert_ne!(PluginKey::new("foo"), PluginKey::new("foo"));
    }
}
