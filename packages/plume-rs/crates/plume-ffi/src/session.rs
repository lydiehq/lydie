//! The operations of `harness/session.ts` on an editor's state, with the same results.

use std::sync::Arc;
use std::sync::atomic::{AtomicI64, Ordering};

use plume_commands::{
    self as commands, Command, Outcome, ToggleMarkOptions, auto_join, chain_commands,
};
use plume_history::{HistoryOptions, close_history, history, redo_depth, undo_depth};
use plume_model::{
    Error, ErrorKind, Mark, Marks, Node, NodeType, ResolvedPos, Result, Schema, Slice, Value,
    compare_deep,
};
use plume_state::{
    EditorState, FieldValue, Plugin, PluginKey, PluginSpec, Selection, StateConfig, StateField,
    Transaction,
};
use plume_transform::{BlockAttrs, Mappable, Step, Wrapper};

use crate::runner::{attempt, failure, flag, list, map_json, shared, slice_json};

pub struct Session {
    schema: Schema,
    state: EditorState,
    clock: Arc<AtomicI64>,
    /// The steps so far and what undoes them, to rebase the last ones.
    log: Vec<(Step, Step)>,
}

/// The transactions an operation applied.
type Applied = Vec<Arc<Transaction>>;

fn no_operation(name: &str) -> Error {
    Error::new(ErrorKind::Other, format!("No operation {name}"))
}

fn int(op: &Value, name: &str) -> Result<i64> {
    op.get(name).as_int().ok_or_else(|| Error::range(format!("No number {name}")))
}

fn text(value: &Value) -> String {
    value.to_js_string().to_string_lossy()
}

fn selection_json(selection: &Selection) -> Value {
    vec![
        selection.to_json(),
        selection.anchor().into(),
        selection.head().into(),
        selection.from().into(),
        selection.to().into(),
        selection.is_empty().into(),
        selection.selected_node().is_none().into(),
        selection.ranges().len().into(),
        selection.cursor().is_some().into(),
    ]
    .into()
}

fn marks_json(marks: Option<&Marks>) -> Value {
    marks.map(Marks::to_json).into()
}

fn transaction_json(tr: &Transaction) -> Result<Value> {
    let set = [
        tr.selection_set(),
        tr.stored_marks_set(),
        tr.scrolled_into_view(),
        tr.is_generic(),
        tr.doc_changed(),
    ];
    let mapped = |pos| -> Value {
        vec![tr.mapping.map(pos, -1).into(), tr.mapping.map(pos, 1).into()].into()
    };
    Ok(Value::object([
        ("steps", list(&tr.steps, Step::to_json)),
        ("maps", list(&tr.steps, |step| map_json(&step.get_map()))),
        ("mapped", list([0, 1, 2, 5, 9], mapped)),
        ("selection", selection_json(&tr.selection()?)),
        ("storedMarks", marks_json(tr.stored_marks())),
        ("set", list(set, Value::from)),
        ("time", tr.time.into()),
        ("appended", tr.appended_to().is_some().into()),
    ]))
}

fn block_wanted(doc: &Node, node_type: Option<NodeType>) -> bool {
    node_type.is_some_and(|own| doc.last_child().map(Node::node_type) != Some(own))
}

struct Trailing(Option<NodeType>);

impl StateField for Trailing {
    fn init(&self, _config: &StateConfig, state: &EditorState) -> Result<FieldValue> {
        Ok(Arc::new(block_wanted(state.doc(), self.0)))
    }

    fn apply(
        &self,
        tr: &Transaction,
        value: &FieldValue,
        _old: &EditorState,
        _new: &EditorState,
    ) -> Result<FieldValue> {
        if !tr.doc_changed() {
            return Ok(value.clone());
        }
        Ok(Arc::new(block_wanted(&tr.doc, self.0)))
    }
}

fn trailing(schema: Schema) -> Plugin {
    let node_type = schema.top_node_type().content_match().default_type();
    let key = PluginKey::new("trailing");
    let own = key.clone();
    let append = move |trs: &[Arc<Transaction>], _: &EditorState, state: &EditorState| {
        if trs.iter().any(|tr| tr.meta_value("skipTrailing").truthy()) {
            return Ok(None);
        }
        let wanted = own.get_state(state);
        let wanted = wanted.and_then(|wanted| wanted.downcast_ref::<bool>().copied());
        let (Some(true), Some(node_type)) = (wanted, node_type) else { return Ok(None) };
        let mut tr = state.tr();
        let block = node_type.create_and_fill(&Value::Null, None, None)?;
        let block = block.ok_or_else(|| Error::missing("a block"))?;
        tr.insert(state.doc().content().size(), block)?;
        Ok(if block_wanted(&tr.doc, Some(node_type)) { None } else { Some(tr) })
    };
    Plugin::new(PluginSpec {
        key: Some(key),
        state: Some(Arc::new(Trailing(node_type))),
        append_transaction: Some(Arc::new(append)),
        ..PluginSpec::default()
    })
}

fn appending() -> Plugin {
    let append = |trs: &[Arc<Transaction>], _: &EditorState, state: &EditorState| {
        let asked = trs.iter().map(|tr| tr.meta_value("append")).find(|asked| asked.truthy());
        let Some(asked) = asked else { return Ok(None) };
        let mut tr = state.tr();
        tr.insert_text(asked.get("text").to_js_string())?;
        if flag(asked.get("quiet")) {
            tr.set_meta("addToHistory", false);
        }
        Ok(Some(tr))
    };
    Plugin::new(PluginSpec { append_transaction: Some(Arc::new(append)), ..PluginSpec::default() })
}

fn plugin(name: &str, schema: Schema) -> Result<Plugin> {
    Ok(match name {
        "trailing" => trailing(schema),
        "append" => appending(),
        "refuse" => Plugin::new(PluginSpec {
            filter_transaction: Some(Arc::new(|tr, _| !tr.meta_value("refuse").truthy())),
            ..PluginSpec::default()
        }),
        "preserve" => {
            Plugin::new(PluginSpec { history_preserve_items: true, ..PluginSpec::default() })
        }
        _ => return Err(no_operation(name)),
    })
}

fn history_plugin(options: &Value) -> Plugin {
    let or = |name, default: i64| options.get(name).as_int().filter(|n| *n != 0).unwrap_or(default);
    history(HistoryOptions { depth: or("depth", 100), new_group_delay: or("newGroupDelay", 500) })
}

impl Session {
    pub fn new(schema: Schema, doc: &Value, setup: &Value) -> Result<Session> {
        let clock = Arc::new(AtomicI64::new(int(setup, "time")?));
        let doc = schema.node_from_json(doc)?;
        let selection = setup.get("selection");
        let selection = selection.truthy().then(|| Selection::from_json(&doc, selection));
        let stored_marks = setup.get("storedMarks").as_array();
        let mut plugins = Vec::new();
        if setup.get("history").truthy() {
            plugins.push(history_plugin(setup.get("history")));
        }
        for name in setup.get("plugins").as_array().unwrap_or_default() {
            plugins.push(plugin(&text(name), schema)?);
        }
        let now = clock.clone();
        let state = EditorState::create(&StateConfig {
            schema: None,
            selection: selection.transpose()?,
            stored_marks: stored_marks.map(|marks| Marks::from_json(schema, marks)).transpose()?,
            doc: Some(doc),
            plugins,
            clock: Some(Arc::new(move || now.load(Ordering::Relaxed))),
        })?;
        Ok(Session { schema, state, clock, log: Vec::new() })
    }

    pub fn run(&mut self, op: &Value) -> Value {
        let before = self.state.doc().clone();
        let mut applied = Applied::new();
        let result = self.dispatch_op(op, &mut applied).unwrap_or_else(|error| failure(&error));
        let transactions = list(&applied, |tr| attempt(transaction_json(tr)));
        let state = &self.state;
        let same = state.doc().ptr_eq(&before);
        Value::object([
            ("result", if result.is_undefined() { Value::Null } else { result }),
            ("transactions", transactions),
            ("doc", if same { "same".into() } else { state.doc().to_json() }),
            ("shared", if same { "same".into() } else { shared(&before, state.doc()) }),
            ("selection", selection_json(state.selection())),
            ("storedMarks", marks_json(state.stored_marks())),
            ("history", vec![undo_depth(state).into(), redo_depth(state).into()].into()),
            ("scrolled", (state.scroll_to_selection() as i64).into()),
        ])
    }

    fn dispatch(&mut self, tr: Transaction, applied: &mut Applied) -> Result<()> {
        let (state, transactions) = self.state.apply_transaction(tr)?;
        self.state = state;
        applied.extend(transactions.iter().cloned());
        for tr in &transactions {
            for (step, doc) in tr.steps.iter().zip(&tr.docs) {
                self.log.push((step.clone(), step.invert(doc)?));
            }
        }
        Ok(())
    }

    fn mark(&self, json: &Value) -> Result<Mark> {
        Mark::from_json(self.schema, json)
    }

    fn marks(&self, json: &Value) -> Result<Marks> {
        Marks::from_json(self.schema, json.as_array().unwrap_or_default())
    }

    fn slice(&self, json: &Value) -> Result<Slice> {
        Slice::from_json(self.schema, json)
    }

    fn step(&self, json: &Value) -> Result<Step> {
        Step::from_json(self.schema, json)
    }

    fn node_type(&self, name: &Value) -> Result<NodeType> {
        self.schema.node_type_units(&name.to_js_string())
    }

    fn dispatch_op(&mut self, op: &Value, applied: &mut Applied) -> Result<Value> {
        let name = text(op.get("op"));
        match name.as_str() {
            "clock" => {
                self.clock.fetch_add(int(op, "by")?, Ordering::Relaxed);
                Ok(Value::Null)
            }
            "tr" => {
                let mut tr = self.state.tr();
                for part in op.get("parts").as_array().unwrap_or_default() {
                    self.act(&mut tr, part)?;
                }
                self.dispatch(tr, applied)?;
                Ok(Value::Null)
            }
            "command" => {
                let asked = self.command(op, &self.state, false)?.applies();
                let outcome = self.command(op, &self.state, true)?;
                let applies = outcome.applies();
                if let Some(tr) = outcome.into_transaction() {
                    self.dispatch(tr, applied)?;
                }
                Ok(vec![asked.into(), applies.into()].into())
            }
            "repeat" => {
                let mut docs = Vec::new();
                for _ in 0..int(op, "times")? {
                    let outcome = self.command(op, &self.state, true)?;
                    if !outcome.applies() {
                        break;
                    }
                    if let Some(tr) = outcome.into_transaction() {
                        self.dispatch(tr, applied)?;
                    }
                    let (doc, selection) = (self.state.doc(), self.state.selection());
                    docs.push(Value::array(vec![doc.to_json(), selection.to_json()]));
                }
                Ok(docs.into())
            }
            "burst" => {
                for _ in 0..int(op, "times")? {
                    let mut tr = self.state.tr();
                    tr.insert_text(op.get("text").to_js_string())?;
                    close_history(&mut tr);
                    self.dispatch(tr, applied)?;
                }
                Ok(Value::Null)
            }
            "remote" => {
                let mut tr = self.state.tr();
                tr.set_meta("addToHistory", false);
                let result = tr.maybe_step(self.step(op.get("step"))?)?;
                self.dispatch(tr, applied)?;
                Ok(result.failed().into())
            }
            "rebase" => self.rebase(op, applied),
            "bookmark" => self.bookmark(op),
            "find" => self.find(op),
            "json" => {
                let json = self.state.to_json(&[])?;
                let config = StateConfig { schema: Some(self.schema), ..StateConfig::default() };
                let again = EditorState::from_json(&config, &json, &[])?;
                let same_doc = again.doc() == self.state.doc();
                let same_selection = again.selection() == self.state.selection();
                Ok(vec![json, same_doc.into(), same_selection.into()].into())
            }
            "reconfigure" => {
                let mut plugins = Vec::new();
                if op.get("history").truthy() {
                    plugins.push(history_plugin(op.get("history")));
                }
                let others = self.state.plugins().iter();
                plugins.extend(others.filter(|plugin| plugin.spec().data.is_none()).cloned());
                self.state = self.state.reconfigure(plugins)?;
                Ok(Value::Null)
            }
            _ => Err(no_operation(&name)),
        }
    }

    /// One thing done to a transaction that is not dispatched yet.
    fn act(&self, tr: &mut Transaction, part: &Value) -> Result<()> {
        let get = |name: &str| part.get(name);
        let int = |name: &str| int(part, name);
        let kind = text(get("do"));
        match kind.as_str() {
            "select" => {
                let selection = Selection::from_json(&tr.doc, get("selection"))?;
                tr.set_selection(selection)
            }
            "insertText" => {
                let text = get("text").to_js_string();
                if get("from").is_undefined() {
                    return tr.insert_text(text);
                }
                let from = int("from")?;
                tr.insert_text_at(text, from, get("to").as_int().unwrap_or(from))
            }
            "replaceSelection" => tr.replace_selection(&self.slice(get("slice"))?),
            "replaceSelectionWith" => {
                let node = self.schema.node_from_json(get("node"))?;
                tr.replace_selection_with(&node, !matches!(get("inherit"), Value::Bool(false)))
            }
            "deleteSelection" => tr.delete_selection(),
            "step" => tr.step(self.step(get("step"))?),
            "replaceRange" => {
                let slice = self.slice(get("slice"))?;
                tr.replace_range(int("from")?, int("to")?, &slice)
            }
            "deleteRange" => tr.delete_range(int("from")?, int("to")?),
            "split" => tr.split(int("pos")?, 1, None),
            "setBlockType" => {
                let node_type = self.node_type(get("type"))?;
                let attrs = BlockAttrs::Same(get("attrs"));
                tr.set_block_type(int("from")?, int("to")?, node_type, attrs)
            }
            "setStoredMarks" => {
                let marks = get("marks");
                let marks = marks.truthy().then(|| self.marks(marks)).transpose()?;
                tr.set_stored_marks(marks);
                Ok(())
            }
            "ensureMarks" => tr.ensure_marks(&self.marks(get("marks"))?),
            "addStoredMark" => tr.add_stored_mark(&self.mark(get("mark"))?),
            "removeStoredMark" => {
                let mark = self.mark(get("mark"))?;
                if flag(get("byType")) {
                    tr.remove_stored_mark_type(mark.mark_type())
                } else {
                    tr.remove_stored_mark(&mark)
                }
            }
            "look" => tr.selection().map(|_| ()),
            "scroll" => {
                tr.scroll_into_view();
                Ok(())
            }
            "time" => {
                tr.time = int("time")?;
                Ok(())
            }
            "meta" => {
                tr.set_meta(&text(get("key")), get("value").clone());
                Ok(())
            }
            "closeHistory" => {
                close_history(tr);
                Ok(())
            }
            _ => Err(no_operation(&kind)),
        }
    }

    fn command(&self, op: &Value, state: &EditorState, run: bool) -> Result<Outcome> {
        let attrs = op.get("attrs");
        let node_type = || self.node_type(op.get("type"));
        let items = || -> Result<Vec<NodeType>> {
            let names = op.get("items").as_array().unwrap_or_default();
            names.iter().map(|name| self.node_type(name)).collect()
        };
        let name = text(op.get("name"));
        match name.as_str() {
            "undo" => plume_history::undo(state, run),
            "redo" => plume_history::redo(state, run),
            "undoNoScroll" => plume_history::undo_no_scroll(state, run),
            "redoNoScroll" => plume_history::redo_no_scroll(state, run),
            "wrapIn" => commands::wrap_in(state, run, node_type()?, attrs),
            "setBlockType" => commands::set_block_type(state, run, node_type()?, attrs),
            "toggleMark" => {
                let mark = self.mark(op.get("mark"))?;
                let options = op.get("options");
                let not_false = |name| !matches!(options.get(name), Value::Bool(false));
                let options = ToggleMarkOptions {
                    remove_when_present: not_false("removeWhenPresent"),
                    enter_inline_atoms: not_false("enterInlineAtoms"),
                    include_whitespace: flag(options.get("includeWhitespace")),
                };
                let attrs = mark.attrs().clone().into();
                commands::toggle_mark(state, run, mark.mark_type(), &attrs, options)
            }
            "splitBlockAs" => {
                let node_type = node_type()?;
                let split_node = |node: &Node, at_end: bool, from: &ResolvedPos| {
                    if flag(op.get("always")) || at_end {
                        return Some(Wrapper { node_type, attrs: attrs.clone() });
                    }
                    let odd = from.parent_offset() % 2 != 0;
                    odd.then(|| Wrapper::new(node.node_type()))
                };
                commands::split_block_as(state, run, Some(&split_node))
            }
            "wrapInList" => commands::wrap_in_list(state, run, node_type()?, attrs),
            "splitListItem" => commands::split_list_item(state, run, &items()?, attrs),
            "splitListItemKeepMarks" => {
                commands::split_list_item_keep_marks(state, run, &items()?, attrs)
            }
            "liftListItem" => commands::lift_list_item(state, run, &items()?),
            "sinkListItem" => commands::sink_list_item(state, run, &items()?),
            "autoJoin" => {
                let inner =
                    |state: &EditorState, run: bool| self.command(op.get("inner"), state, run);
                let joinable = op.get("joinable").as_array().unwrap_or_default();
                let is_joinable = |node: &Node, _: &Node| {
                    let name = Value::Str(node.node_type().name().clone());
                    joinable.iter().any(|other| compare_deep(other, &name))
                };
                auto_join(state, run, &inner, &is_joinable)
            }
            "chain" => {
                let inner = op.get("inner").as_array().unwrap_or_default();
                let boxed = |inner| -> Box<Command> {
                    Box::new(move |state, run| self.command(inner, state, run))
                };
                let inner: Vec<Box<Command>> = inner.iter().map(boxed).collect();
                let inner: Vec<&Command> = inner.iter().map(|command| &**command).collect();
                chain_commands(state, run, &inner)
            }
            _ => match simple_command(&name) {
                Some(command) => command(state, run),
                None => Err(no_operation(&name)),
            },
        }
    }

    fn rebase(&mut self, op: &Value, applied: &mut Applied) -> Result<Value> {
        let mut tr = self.state.tr();
        let count = usize::try_from(int(op, "count")?).unwrap_or(0).min(self.log.len());
        let own = self.log[self.log.len() - count..].to_vec();
        for (_, inverted) in own.iter().rev() {
            tr.step(inverted.clone())?;
        }
        tr.maybe_step(self.step(op.get("step"))?)?;
        let mut map_from = count;
        for (step, _) in own {
            let mapped = step.map(&tr.mapping.slice_from(map_from));
            map_from -= 1;
            if let Some(mapped) = mapped
                && tr.maybe_step(mapped)?.failed().is_none()
            {
                let last = tr.steps.len() - 1;
                tr.mapping.set_mirror(map_from, last);
            }
        }
        tr.set_meta("rebased", count);
        tr.set_meta("addToHistory", false);
        self.dispatch(tr, applied)?;
        self.log.clear();
        Ok(Value::Null)
    }

    fn bookmark(&self, op: &Value) -> Result<Value> {
        let doc = self.state.doc();
        let selection = Selection::from_json(doc, op.get("selection"))?;
        let step = self.step(op.get("step"))?;
        let result = step.apply(doc)?;
        let Some(after) = result.doc() else { return Ok(Value::Null) };
        let map = step.get_map();
        let json =
            |selection: Result<Selection>| attempt(selection.map(|selection| selection.to_json()));
        let bookmark = selection.bookmark()?;
        Ok(vec![
            json(selection.map(after, &map)),
            json(bookmark.map(&map).resolve(after)),
            json(bookmark.resolve(doc)),
            attempt(selection.content().map(|slice| slice_json(&slice))),
            (selection == *self.state.selection()).into(),
        ]
        .into())
    }

    fn find(&self, op: &Value) -> Result<Value> {
        let doc = self.state.doc();
        let (anchor, head) = (doc.resolve(int(op, "anchor")?)?, doc.resolve(int(op, "head")?)?);
        let bias = int(op, "bias")?;
        let found = |dir, text| -> Result<Value> {
            let found = Selection::find_from(&anchor, dir, text)?;
            Ok(found.map(|selection| selection.to_json()).into())
        };
        let between = Selection::between(&anchor, &head, bias);
        Ok(vec![
            Selection::near(&anchor, if bias == 0 { 1 } else { bias })?.to_json(),
            found(1, false)?,
            found(-1, false)?,
            found(1, true)?,
            found(-1, true)?,
            attempt(between.map(|selection| selection.to_json())),
            Selection::at_start(doc)?.to_json(),
            Selection::at_end(doc)?.to_json(),
        ]
        .into())
    }
}

type SimpleCommand = fn(&EditorState, bool) -> Result<Outcome>;

fn simple_command(name: &str) -> Option<SimpleCommand> {
    Some(match name {
        "deleteSelection" => commands::delete_selection,
        "joinBackward" => commands::join_backward,
        "joinForward" => commands::join_forward,
        "joinTextblockBackward" => commands::join_textblock_backward,
        "joinTextblockForward" => commands::join_textblock_forward,
        "selectNodeBackward" => commands::select_node_backward,
        "selectNodeForward" => commands::select_node_forward,
        "joinUp" => commands::join_up,
        "joinDown" => commands::join_down,
        "lift" => commands::lift,
        "newlineInCode" => commands::newline_in_code,
        "exitCode" => commands::exit_code,
        "createParagraphNear" => commands::create_paragraph_near,
        "liftEmptyBlock" => commands::lift_empty_block,
        "splitBlock" => commands::split_block,
        "splitBlockKeepMarks" => commands::split_block_keep_marks,
        "selectParentNode" => commands::select_parent_node,
        "selectAll" => commands::select_all,
        "selectTextblockStart" => commands::select_textblock_start,
        "selectTextblockEnd" => commands::select_textblock_end,
        _ => return None,
    })
}
