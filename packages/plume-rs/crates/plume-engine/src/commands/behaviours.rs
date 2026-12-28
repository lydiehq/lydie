//! What stays true after every transaction.

use std::sync::Arc;

use plume_model::{Node, NodeType, ResolvedPos, Result, Value};
use plume_state::{
    EditorState, FieldValue, Plugin, PluginKey, PluginSpec, Selection, StateConfig, StateField,
    Transaction,
};

use super::{caret_at, caret_below, pages};
use crate::names::{Cx, Names, NodeRole};

pub fn plugin(name: &str, cx: &Cx) -> Option<Plugin> {
    match name {
        "trailingParagraph" => trailing_paragraph(cx),
        "caretOutOfFolds" => Some(caret_out_of_folds(cx)),
        "pendingPages" => Some(pages::pending_pages()),
        _ => Some(caret_below::unused_line_below(cx)),
    }
}

struct Trailing(NodeType);

impl Trailing {
    fn wanted(&self, doc: &Node) -> FieldValue {
        Arc::new(doc.last_child().map(Node::node_type) != Some(self.0))
    }
}

impl StateField for Trailing {
    fn init(&self, _: &StateConfig, state: &EditorState) -> Result<FieldValue> {
        Ok(self.wanted(state.doc()))
    }

    fn apply(
        &self,
        tr: &Transaction,
        value: &FieldValue,
        _: &EditorState,
        _: &EditorState,
    ) -> Result<FieldValue> {
        Ok(if tr.doc_changed() { self.wanted(&tr.doc) } else { value.clone() })
    }
}

/// TipTap's TrailingNode: the document ends in an empty paragraph (the schema's default block)
/// whenever its last block is anything else.
fn trailing_paragraph(cx: &Cx) -> Option<Plugin> {
    let default = cx.schema.top_node_type().content_match().default_type();
    let node_type = default.or(cx.node(NodeRole::Paragraph))?;
    let key = PluginKey::new("trailingParagraph");
    let own = key.clone();
    let append = move |trs: &[Arc<Transaction>], _: &EditorState, state: &EditorState| {
        if trs.iter().any(|tr| tr.meta_value("skipTrailingNode").truthy()) {
            return Ok(None);
        }
        let wanted = own.get_state(state);
        if !wanted.is_some_and(|wanted| wanted.downcast_ref() == Some(&true)) {
            return Ok(None);
        }
        let mut tr = state.tr();
        let size = state.doc().content().size();
        tr.insert(size, node_type.create(&Value::Null, None, None)?)?;
        // A page that came without one gets it at the first tap: nothing the person did, to undo.
        if !trs.iter().any(|tr| tr.doc_changed()) {
            tr.set_meta("addToHistory", false);
        }
        Ok(Some(tr))
    };
    Some(Plugin::new(PluginSpec {
        key: Some(key),
        state: Some(Arc::new(Trailing(node_type))),
        append_transaction: Some(Arc::new(append)),
        ..PluginSpec::default()
    }))
}

pub fn is_kept_out_of_history(tr: &Transaction) -> bool {
    matches!(tr.meta_value("addToHistory"), Value::Bool(false))
}

/// A caret that lands in a closed toggle's hidden blocks goes to the end of the toggle's line. A
/// change from elsewhere (no undo step) leaves it.
fn caret_out_of_folds(cx: &Cx) -> Plugin {
    let names = cx.clone();
    let append = move |trs: &[Arc<Transaction>], _: &EditorState, state: &EditorState| {
        if !trs.iter().any(|tr| tr.selection_set() || tr.doc_changed())
            || trs.iter().any(|tr| is_kept_out_of_history(tr))
        {
            return Ok(None);
        }
        let Some(cursor) = state.selection().cursor() else { return Ok(None) };
        let Some(hidden) = hidden_in(&names, cursor)? else { return Ok(None) };
        let found = Selection::find_from(&state.doc().resolve(hidden + 1)?, 1, true)?;
        let pos = match found {
            Some(found) => found.from_pos().end(found.from_pos().depth())?,
            None => hidden + 1,
        };
        let mut tr = state.tr();
        caret_at(&mut tr, pos)?;
        Ok(Some(tr))
    };
    Plugin::new(PluginSpec {
        key: Some(PluginKey::new("caretOutOfFolds")),
        append_transaction: Some(Arc::new(append)),
        ..PluginSpec::default()
    })
}

/// Where the outermost closed toggle whose hidden blocks hold `pos` starts.
pub fn hidden_in(names: &Names, pos: &ResolvedPos) -> Result<Option<i64>> {
    for depth in 1..pos.depth() {
        let node = pos.node(depth)?;
        if names.is_toggle(node) && names.is_closed(node) && pos.index(depth)? > 0 {
            return pos.before(depth).map(Some);
        }
    }
    Ok(None)
}
