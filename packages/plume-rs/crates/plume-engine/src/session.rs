//! One document being edited: intents in, updates out.

pub mod shared;

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock};

use plume_history::{HistoryOptions, close_history, history};
use plume_model::{Error, LeafText, Marks, Node, Result, Str, Value};
use plume_state::{
    Clock, EditorState, Plugin, PluginKey, PluginSpec, Selection, StateConfig, Transaction,
};
use plume_transform::{Mappable, Mapping, Step, StepMap, can_split};
use regress::Regex;

use crate::block_selection::{as_blocks, select_around, select_blocks, selects_blocks};
use crate::changes::top_level_changes;
use crate::commands::behaviours::{nulls_as_defaults, plugin};
use crate::commands::{
    self, Dispatch, caret_out_of, change, heading_into_line, link_over_selection, paste_and_mark,
    paste_text, request, requests_of, state_after,
};
use crate::decorations::{DecorationSpec, REREAD};
use crate::definition::values::text_of;
use crate::definition::{BlockDef, BlockKind, Chain, Preset};
use crate::find::Finder;
use crate::format::{Availability, format_state};
use crate::fragment::{leaves_valid, paste_slice, read_fragment};
use crate::grid::{Clip, as_cells, cells_across, edit_cell, over_tables, paste_into_table};
use crate::html::{read_html, write_html};
use crate::keys::normalize_key;
use crate::line_change::{between_characters, select_characters};
use crate::lines::plain_text;
use crate::model::{FoldedBy, TextModel, replace};
use crate::names::{Cx, MarkRole};
use crate::patch::{diff, edit_natively, marks_at};
use crate::quote::{find_quote, quote_of, read_document};
use crate::rules::{
    AppliedRule, Ruled, fires_on_return, link_before_break, run_input_rules, undo_input_rule,
};
use crate::types::{
    Block, FindStatus, FormatState, Key, Kind, Patch, Point, SelectionRange, Snapshot, Update,
    Whole, key_from,
};
use crate::util::{OBJECT, found_in, index_of, is_match, missing, nullish, regex, units};

#[derive(Clone)]
pub struct SessionConfig {
    pub preset: Arc<Preset>,
    /// Without one, the schema's smallest valid document.
    pub doc: Option<Node>,
    pub history: bool,
    /// Decides what "Mod" means in key names.
    pub mac: bool,
    /// False: the person may select and copy, and nothing they do changes the document; `transact`
    /// still does.
    pub editable: bool,
    /// What an empty top-level line says while the caret is in it.
    pub placeholder: Option<Str>,
    pub clock: Option<Clock>,
}

/// What a command's name stands for.
enum Runs {
    Chain(Chain),
    /// Undo on a shared page, or redo.
    OnPage(bool),
}

/// What the view gives text typed where it just deleted text itself.
struct Carried {
    block: Key,
    offset: i64,
    marks: Marks,
}

pub struct Session {
    state: EditorState,
    rev: u64,
    preset: Arc<Preset>,
    placeholder_text: Option<Str>,
    mac: bool,
    model: TextModel,
    shown: Vec<Arc<Block>>,
    /// Blocks the view changed itself, as the view now holds them.
    edited: HashMap<Key, Arc<Block>>,
    stale: HashSet<Key>,
    composing: Option<(i64, i64)>,
    /// Numbers the compositions, for the history: one is one step to undo, however long it takes.
    composition: i64,
    /// The input rule that made the last transaction, and where the caret was before it.
    ruled: Option<AppliedRule>,
    lost: bool,
    carried: Option<Carried>,
    /// Plain typing changes nothing a toolbar shows, so what commands can run is kept across it.
    plain: bool,
    available: Availability,
    keymap: HashMap<String, Chain>,
    requests: Vec<Value>,
    reported: Node,
    editable: Arc<AtomicBool>,
    /// Whether a read-only session refused one of the person's changes since the last intent.
    refused: bool,
    finder: Option<Finder>,
    placeholder: Option<DecorationSpec>,
    unplaced: Vec<Str>,
    /// The page in Yjs the document is of.
    shared: Option<Box<shared::Shared>>,
}

/// Marks a change from elsewhere, which a read-only session lets through.
const OUTSIDE: &str = "plumeOutside";

fn point(value: &Value) -> Result<Point> {
    let offset = value.get("offset").as_int();
    let offset = offset.ok_or_else(|| Error::range("A point's offset is a whole number"))?;
    // A key the model never gave is nowhere, as one it dropped.
    Ok(Point { block: key_from(value.get("block")).unwrap_or(Key::MAX), offset })
}

pub fn selection_range(value: &Value) -> Result<(Point, Point)> {
    Ok((point(value.get("anchor"))?, point(value.get("head"))?))
}

/// The mapping of a transaction. A binding replaces a whole block, or the whole document, for a letter in it,
/// which would map every position into the replaced range; mapping through what differs keeps the composition
/// and the decorations on their text.
fn mapping_of(tr: &Transaction, is_reread: bool) -> Result<Mapping> {
    let mut mapping = Mapping::default();
    for (index, step) in tr.steps.iter().enumerate() {
        let before = &tr.docs[index];
        let map = match step {
            Step::Replace(own) if own.to > own.from && own.slice.size() > 0 => {
                let whole = own.from == 0 && own.to == before.content().size();
                let after = tr.docs.get(index + 1).unwrap_or(&tr.doc);
                if whole || is_reread { differing(before, after)? } else { step.get_map() }
            }
            _ => step.get_map(),
        };
        mapping.append_map(map, None);
    }
    Ok(mapping)
}

fn differing(before: &Node, after: &Node) -> Result<StepMap> {
    let (before, after) = (before.content(), after.content());
    let Some(start) = before.find_diff_start(after)? else { return Ok(StepMap::empty()) };
    let (mut a, mut b) = before.find_diff_end(after)?.ok_or_else(|| missing("a difference"))?;
    let overlap = start - a.min(b);
    if overlap > 0 {
        a += overlap;
        b += overlap;
    }
    Ok(StepMap::new(&[[start, a - start, b - start]]))
}

/// Where the composed text is after a change. A binding knows where the caret went, also when the line changed
/// on both sides of it: the text is still around it then.
fn composed_after(
    (from, to): (i64, i64),
    caret: i64,
    tr: &Transaction,
    mapping: &Mapping,
) -> Result<Option<(i64, i64)>> {
    let selection = tr.selection()?;
    if tr.selection_set() && selection.is_empty() && (from..=to).contains(&caret) {
        let start = selection.head() - (caret - from);
        let end = start + (to - from);
        let text =
            |page: &Node, a, b| page.text_between(a, b, Some(&[10]), LeafText::Text(&[OBJECT]));
        if start >= 0
            && end <= tr.doc.content().size()
            && text(&tr.doc, start, end)? == text(tr.before(), from, to)?
        {
            return Ok(Some((start, end)));
        }
    }
    let (start, end) = (mapping.map(from, 1), mapping.map(to, -1));
    Ok((end > start).then_some((start, end)))
}

impl Session {
    pub fn new(config: SessionConfig) -> Result<Session> {
        let preset = config.preset;
        let schema = preset.names.schema;
        let doc = match config.doc {
            Some(doc) => doc,
            None => {
                let doc = schema.top_node_type().create_and_fill(&Value::Null, None, None)?;
                doc.ok_or_else(|| missing("a document"))?
            }
        };
        let editable = Arc::new(AtomicBool::new(config.editable));
        let mut plugins = Vec::new();
        if config.history {
            plugins.push(history(HistoryOptions::default()));
        }
        plugins.extend(preset.always.iter().filter_map(|name| plugin(name, &preset.names)));
        plugins.extend(nulls_as_defaults(schema));
        plugins.push(read_only(editable.clone()));
        let state = EditorState::create(&StateConfig {
            doc: Some(doc.clone()),
            plugins,
            clock: config.clock,
            ..StateConfig::default()
        })?;
        let mut keymap = HashMap::new();
        for key in &preset.keys {
            if key.apple.is_none_or(|apple| apple == config.mac) {
                keymap.insert(normalize_key(&key.key, config.mac)?, key.chain.clone());
            }
        }
        Ok(Session {
            state,
            rev: 0,
            placeholder_text: config.placeholder.filter(|text| !text.is_empty()),
            mac: config.mac,
            model: TextModel::new(doc.clone(), preset.clone()),
            preset,
            shown: Vec::new(),
            edited: HashMap::new(),
            stale: HashSet::new(),
            composing: None,
            composition: 0,
            ruled: None,
            lost: false,
            carried: None,
            plain: false,
            available: Availability::default(),
            keymap,
            requests: Vec::new(),
            reported: doc,
            editable,
            refused: false,
            finder: None,
            placeholder: None,
            unplaced: Vec::new(),
            shared: None,
        })
    }

    pub fn state(&self) -> &EditorState {
        &self.state
    }

    pub fn can_edit(&self) -> bool {
        self.editable.load(Ordering::Relaxed)
    }

    pub(crate) fn cx(&self) -> Cx {
        self.preset.names.clone()
    }

    fn block_def(&self, node: &Node) -> Option<&BlockDef> {
        self.preset.block(node.node_type())
    }

    /// What changed at the top level since the last call (since opening, the first time), for a host
    /// that saves only that: none when nothing did.
    pub fn changes(&mut self) -> Result<Option<Value>> {
        let doc = self.state.doc().clone();
        let changes = top_level_changes(self.reported.content(), doc.content())?;
        self.reported = doc;
        Ok(changes)
    }

    fn update_model(&mut self) -> Result<()> {
        self.model.update(self.state.doc())
    }

    pub fn blocks(&mut self) -> Result<&[Arc<Block>]> {
        self.update_model()?;
        Ok(&self.model.blocks)
    }

    /// Everything a view needs to start. Also how a view that lost track starts over. With `first`,
    /// only about so many blocks from the start; the rest is not even made. `more` gives it, and so
    /// does the next Update of any other kind.
    pub fn snapshot(&mut self, first: Option<usize>) -> Result<Snapshot> {
        let same = self.model.doc().ptr_eq(self.state.doc());
        match first {
            Some(first) if self.model.partial() && same => {
                if self.model.blocks.is_empty() {
                    self.model.grow(first)?;
                }
            }
            _ => self.update_model()?,
        }
        self.follow()?;
        let selection = self.selection()?;
        self.model.take_unchanged();
        self.shown = self.model.blocks.clone();
        self.edited.clear();
        self.stale.clear();
        self.lost = false;
        Ok(Snapshot {
            rev: self.rev,
            blocks: self.shown.clone(),
            selection,
            format: self.format()?,
            more: self.model.partial(),
        })
    }

    /// The next `count` blocks (all of them without it) after a `snapshot` that gave the first.
    pub fn more(&mut self, count: Option<usize>) -> Result<Update> {
        let same = self.model.doc().ptr_eq(self.state.doc());
        let Some(count) = count.filter(|_| self.model.partial() && same) else {
            return self.flush(Value::Null, true);
        };
        let after = self.shown.last().map(|block| block.key);
        let insert = self.model.grow(count)?;
        self.model.take_unchanged();
        self.shown = self.model.blocks.clone();
        self.rev += 1;
        let format = self.format()?;
        let mut update = self.answer(Value::Null, true, format)?;
        update.patches = vec![Patch::Splice { after, remove: Vec::new(), insert }];
        update.more = self.model.partial();
        Ok(update)
    }

    pub fn dispatch(&mut self, intent: &Value) -> Result<Update> {
        let ack = intent.get("seq");
        let ack = if nullish(ack) { Value::Null } else { ack.clone() };
        if let Some(rev) = intent.get("rev").as_int()
            && rev != self.rev as i64
        {
            self.lost = true;
        }
        let carried = self.carried.take();
        self.refused = false;
        let handled = !self.lost && self.handle(intent, carried)?;
        self.publish()?;
        self.flush(ack, handled && !self.refused)
    }

    /// Changes that do not come from the view: collaboration, the host app.
    pub fn transact(&mut self, mut tr: Transaction) -> Result<Update> {
        self.apply_outside(&mut tr)?;
        self.apply(tr)?;
        self.broadcast()
    }

    /// Readies a change that is not the person's.
    fn apply_outside(&mut self, tr: &mut Transaction) -> Result<()> {
        tr.set_meta(OUTSIDE, true);
        let Some((from, to)) = self.composing else { return select_characters(tr) };
        // What someone else puts in right after the composed text would take the caret with it, and a caret
        // outside the text ends the composition.
        let selection = self.state.selection();
        let head = selection.head();
        if !selection.is_empty()
            || !tr.doc_changed()
            || tr.selection_set()
            || !(from..=to).contains(&head)
        {
            return Ok(());
        }
        let (from, to) = (tr.mapping.map(from, 1), tr.mapping.map(to, -1));
        if to <= from {
            return Ok(());
        }
        let head = from.max(tr.mapping.map(head, -1));
        let selection = Selection::text_at(&tr.doc, head, head)?;
        tr.set_selection(selection)
    }

    fn broadcast(&mut self) -> Result<Update> {
        let update = self.flush(Value::Null, true)?;
        self.publish()?;
        Ok(update)
    }

    /// Replaces one named group ("find", "threads", "presence"). The decorations then follow their
    /// text through every change; one whose text is deleted is dropped, a caret stays.
    pub fn set_decorations(&mut self, group: &Str, decorations: &[Value]) -> Result<Update> {
        self.update_model()?;
        let placed = self.placed(decorations)?;
        self.model.decorate(group, placed)?;
        self.broadcast()
    }

    /// Those that are nowhere in the document are left out and named in the Update.
    fn placed(&mut self, decorations: &[Value]) -> Result<Vec<DecorationSpec>> {
        let preset = self.preset.clone();
        let mut specs = Vec::new();
        let mut read = None;
        self.unplaced.clear();
        for decoration in decorations {
            let id = decoration.get("id").to_js_string();
            let quote = decoration.get("quote");
            let range = if !decoration.get("from").is_undefined() {
                let position = |name: &str| {
                    let pos = decoration.get(name).as_int();
                    pos.ok_or_else(|| Error::range("A decoration's position is a whole number"))
                };
                Some((position("from")?, position("to")?))
            } else if !quote.is_undefined() {
                if read.is_none() {
                    read = Some(read_document(self.state.doc(), &preset)?);
                }
                read.as_ref().and_then(|read| find_quote(read, quote))
            } else {
                let (anchor, head) = selection_range(decoration)?;
                self.model.to_pos(anchor)?.zip(self.model.to_pos(head)?)
            };
            match range {
                Some((from, to)) => specs.push(DecorationSpec {
                    id,
                    kind: decoration.get("type").to_js_string(),
                    from,
                    to,
                    attrs: decoration.get("attrs").as_object().cloned(),
                }),
                None => self.unplaced.push(id),
            }
        }
        Ok(specs)
    }

    /// The passage in `range` (by default the selection) as a quote, for a comment on it; none when
    /// it holds no text.
    pub fn quote(&mut self, range: Option<(Point, Point)>) -> Result<Option<Value>> {
        let Some(selection) = self.selected_or(range)? else { return Ok(None) };
        let read = read_document(self.state.doc(), &self.preset)?;
        Ok(quote_of(&read, selection.from(), selection.to()))
    }

    fn selected_or(&mut self, range: Option<(Point, Point)>) -> Result<Option<Selection>> {
        match range {
            Some((anchor, head)) => self.to_selection(anchor, head, false),
            None => Ok(Some(self.state.selection().clone())),
        }
    }

    /// Find in the page. The matches are the decorations of the group "find" and follow every
    /// change. A fold that hides the current match is open in the view until the find moves on or
    /// ends; it opens in the document only when the person goes into it.
    pub fn find(&mut self, asked: &Value) -> Result<Update> {
        self.update_model()?;
        let group: Str = "find".into();
        if !asked.get("close").is_undefined() {
            let finder = self.finder.take().filter(|_| asked.get("select").truthy());
            let at = finder.and_then(|finder| {
                let at = &finder.matches[finder.current()?];
                Some((at.from, at.to))
            });
            self.model.decorate(&group, Vec::new())?;
            if let Some((from, to)) = at {
                self.open_folds(from)?;
                let mut tr = self.state.tr();
                tr.set_selection(Selection::text_at(self.state.doc(), from, to)?)?;
                self.apply(tr)?;
            }
            self.update_model()?;
            self.model.conceal(FoldedBy::Find, &[])?;
        } else {
            let from = self.state.selection().from();
            let doc = self.state.doc().clone();
            let preset = self.preset.clone();
            let finder = self.finder.get_or_insert_with(|| Finder::new(doc, preset, from));
            match asked.get("query").as_str() {
                Some(query) => finder.search(query.clone())?,
                None => finder.step(asked.get("step").as_int().is_none_or(|step| step > 0)),
            }
            let at = finder.current().map(|at| finder.matches[at].from);
            let decorations = finder.decorations();
            self.model.decorate(&group, decorations)?;
            self.model.conceal(FoldedBy::Find, at.as_slice())?;
            if let Some(at) = at {
                self.model.reveal(at, FoldedBy::Find)?;
            }
        }
        self.broadcast()
    }

    fn find_status(&mut self) -> Result<Option<FindStatus>> {
        let Some(finder) = &self.finder else { return Ok(None) };
        let current = finder.current();
        let (query, count) = (finder.query.clone(), finder.matches.len());
        let place = current.map(|at| (finder.matches[at].from, finder.matches[at].to));
        let mut at = None;
        if let Some((from, to)) = place {
            let anchor = self.model.to_point(from, 1)?;
            let mut head = self.model.to_point(to, -1)?;
            // Inside a table drawn as one object: the object.
            if let Some(anchor) = anchor.filter(|anchor| self.model.is_atom(anchor.block)) {
                head = Some(Point { block: anchor.block, offset: 1 });
            }
            at =
                anchor.zip(head).map(|(anchor, head)| SelectionRange { anchor, head, whole: None });
        }
        let current = current.map_or(-1, |at| at as i64);
        Ok(Some(FindStatus { query, count, current, at }))
    }

    /// Decorations the session makes itself, brought in step with the document and the caret.
    fn follow(&mut self) -> Result<()> {
        if let Some(finder) = &mut self.finder {
            let held = self.model.decoration_specs("find").unwrap_or_default();
            finder.update(self.state.doc(), &held)?;
            let wanted = finder.decorations();
            let same = |(a, b): (&DecorationSpec, &DecorationSpec)| {
                (&a.id, a.from, a.to, a.attrs.is_some()) == (&b.id, b.from, b.to, b.attrs.is_some())
            };
            if wanted.len() != held.len() || !wanted.iter().zip(&held).all(same) {
                self.model.decorate(&"find".into(), wanted)?;
            }
        }
        let placeholder = self.placeholder_now()?;
        let shows = |spec: &Option<DecorationSpec>| {
            let text = spec.as_ref().and_then(|spec| spec.attrs.clone());
            let text =
                text.and_then(|attrs| attrs.iter().next().map(|(_, text)| text.to_js_string()));
            spec.as_ref().map(|spec| spec.from).zip(text)
        };
        if shows(&placeholder) != shows(&self.placeholder) {
            self.model.decorate(&"placeholder".into(), placeholder.iter().cloned().collect())?;
        }
        self.placeholder = placeholder;
        Ok(())
    }

    fn placeholder_now(&self) -> Result<Option<DecorationSpec>> {
        let Some(placeholder) = &self.placeholder_text else { return Ok(None) };
        let Some(caret) = self.state.selection().cursor().filter(|_| self.can_edit()) else {
            return Ok(None);
        };
        let node = caret.parent();
        if node.content().size() > 0 {
            return Ok(None);
        }
        let own = match self.block_def(node) {
            Some(BlockDef { kind: BlockKind::Text { placeholder: Some(own) }, .. }) => {
                Some(text_of(own, node)?)
            }
            _ => None,
        };
        let code = node.node_type().spec().get("code").truthy();
        if own.is_none() && (caret.depth() != 1 || code) {
            return Ok(None);
        }
        let text = own.unwrap_or_else(|| placeholder.clone());
        Ok(Some(DecorationSpec {
            id: "placeholder".into(),
            kind: "placeholder".into(),
            from: caret.pos(),
            to: caret.pos(),
            attrs: Value::object([("text", text.into())]).as_object().cloned(),
        }))
    }

    /// Opens in the document the folds around `pos` that a find opened in the view, as the person
    /// would by their marker, but not as something of theirs to undo.
    fn open_folds(&mut self, pos: i64) -> Result<()> {
        let point = self.model.to_point(pos, 1)?;
        let Some(point) = point.filter(|_| self.can_edit()) else { return Ok(()) };
        for key in self.model.revealed_around(point.block) {
            let Some((pos, node)) = self.model.locate(key)? else { continue };
            let unfold = "unfold".into();
            let state = self.state.clone();
            let preset = self.preset.clone();
            let mut apply = |mut tr: Transaction| {
                tr.set_meta("addToHistory", false);
                self.apply(tr).map(|_| ())
            };
            run_event(&preset, &unfold, &node, pos, &Value::Undefined, &state, Some(&mut apply))?;
        }
        self.update_model()
    }

    /// The caret is in what a fold hides: the container is selected instead, so nothing out of sight
    /// is typed in or deleted.
    fn leave_fold(&mut self) -> Result<bool> {
        let head = self.state.selection().cursor().map(|caret| caret.pos());
        let Some(head) = head.filter(|_| self.can_edit()) else { return Ok(false) };
        self.update_model()?;
        let Some(hiding) = self.model.hiding(head)? else { return Ok(false) };
        if !Selection::is_selectable(&hiding.node) {
            return Ok(false);
        }
        let mut tr = self.state.tr();
        tr.set_selection(Selection::node_at(self.state.doc(), hiding.pos)?)?;
        self.apply(tr)?;
        Ok(true)
    }

    /// A container made closed around the caret (`[!note]- ` typed) is open in the view while the
    /// caret is in it, so what is typed next is seen. One that was there and is closed around the
    /// caret stays closed.
    fn open_for_caret(&mut self) -> Result<()> {
        let selection = self.state.selection();
        let (anchor, head, is_text) = (selection.anchor(), selection.head(), selection.is_text());
        self.model.conceal(FoldedBy::Caret, &[anchor, head])?;
        if !self.can_edit() || !is_text {
            return Ok(());
        }
        let Some(hiding) = self.model.hiding(head)? else { return Ok(()) };
        let name = hiding.node.node_type().name();
        let known = self.shown.iter().any(|block| {
            block.containers.iter().any(|own| own.key == hiding.key && own.type_name == *name)
        });
        if !known {
            self.model.reveal(head, FoldedBy::Caret)?;
        }
        Ok(())
    }

    /// An Update without patches.
    fn answer(&mut self, ack: Value, handled: bool, format: FormatState) -> Result<Update> {
        Ok(Update {
            rev: self.rev,
            ack,
            handled,
            reset: None,
            patches: Vec::new(),
            selection: self.selection()?,
            composing: self.composing_range()?,
            format,
            requests: std::mem::take(&mut self.requests),
            ruled: self.ruled.as_ref().map(|ruled| ruled.name.clone()),
            find: self.find_status()?,
            unplaced: std::mem::take(&mut self.unplaced),
            more: false,
        })
    }

    /// What a copy or a cut puts on the clipboard.
    pub fn copy(&mut self, range: Option<(Point, Point)>) -> Result<Option<Value>> {
        let Some(selection) = self.selected_or(range)? else { return Ok(None) };
        let slice = selection.content()?;
        let text: Str = plain_text(&self.preset.names, &slice.content, &[OBJECT])?.into();
        let html: Str = write_html(&slice.content, &self.preset.names)?.into();
        let copied = [("text", text.into()), ("fragment", slice.to_json()), ("html", html.into())];
        Ok(Some(Value::object(copied)))
    }

    /// The transactions applied: `tr` and what plugins appended to it.
    fn apply(&mut self, tr: Transaction) -> Result<Vec<Arc<Transaction>>> {
        self.ruled = None;
        let mut caret = self.state.selection().head();
        let (state, transactions) = if self.shared.is_some() {
            let own = self.state.clone();
            own.apply_transaction_with(tr, &mut |before, tr| {
                self.applied(tr, (before.doc(), before.selection()))
            })?
        } else {
            self.state.apply_transaction(tr)?
        };
        if transactions.is_empty() {
            self.refused = true;
        }
        for applied in &transactions {
            self.requests.extend_from_slice(requests_of(applied));
            if !applied.doc_changed() {
                continue;
            }
            let mapping = mapping_of(
                applied,
                applied.meta_value(OUTSIDE).truthy() || applied.meta_value(REREAD).truthy(),
            )?;
            if let Some(composing) = self.composing {
                self.composing = composed_after(composing, caret, applied, &mapping)?;
            }
            self.model.map_decorations(&mapping);
            caret = applied.selection()?.head();
        }
        self.state = state;
        Ok(transactions)
    }

    fn handle(&mut self, intent: &Value, carried: Option<Carried>) -> Result<bool> {
        let kind = intent.get("type").to_js_string().to_string_lossy();
        match kind.as_str() {
            "edit" => self.edit(intent, carried),
            "compositionEnd" => {
                self.composing = None;
                self.input_rules()?;
                Ok(true)
            }
            "select" => {
                self.update_model()?;
                let (anchor, head) = selection_range(intent)?;
                for end in [anchor, head] {
                    if let Some(pos) = self.model.to_pos(end)?
                        && !self.model.revealed_around(end.block).is_empty()
                    {
                        self.open_folds(pos)?;
                    }
                }
                let blocks = matches!(intent.get("blocks"), Value::Bool(true));
                let Some(selection) = self.to_selection(anchor, head, blocks)? else {
                    return Ok(self.lose());
                };
                if selection == *self.state.selection() {
                    self.carried = carried;
                } else {
                    let mut tr = self.state.tr();
                    tr.set_selection(selection)?;
                    self.apply(tr)?;
                }
                Ok(true)
            }
            "split" => {
                self.leave_fold()?;
                self.key(&"Enter".into())
            }
            "lineBreak" => Ok(self.leave_fold()? || self.key(&"Shift-Enter".into())?),
            "delete" => {
                let backward = intent.get("direction").as_str().is_some_and(|d| d.is("backward"));
                let unit = intent.get("unit").to_js_string();
                Ok(self.leave_fold()? || self.delete(backward, &unit)?)
            }
            "key" => {
                let key = intent.get("key").to_js_string();
                let name = normalize_key(&key, self.mac)?;
                let left = self.leave_fold()?;
                if left && (name == "Backspace" || name == "Delete") {
                    return Ok(true);
                }
                Ok((name == "Backspace" && self.undo_rule()?) || self.key(&key)?)
            }
            "paste" => Ok(self.leave_fold()? || self.paste(intent)?),
            "command" => {
                let name = intent.get("name").to_js_string();
                let command = match self.history_command(&name) {
                    Some(redo) => Runs::OnPage(redo),
                    None => match self.preset.command(&name) {
                        Some(chain) => Runs::Chain(chain.clone()),
                        None => return Ok(false),
                    },
                };
                let args = intent.get("args");
                match (intent.get("block"), &command) {
                    (Value::Undefined, Runs::OnPage(redo)) => self.undo_on_page(*redo, None),
                    (Value::Undefined, Runs::Chain(chain)) => self.run(chain, args),
                    (block, command) => {
                        self.on_block(key_from(block).unwrap_or(Key::MAX), command, args)
                    }
                }
            }
            "event" => self.event(intent),
            _ => Err(Error::missing("an intent of this type")),
        }
    }

    fn run(&mut self, chain: &Chain, args: &Value) -> Result<bool> {
        let (cx, state) = (self.cx(), self.state.clone());
        commands::run(&cx, chain, args, &state, Some(&mut |tr| self.apply(tr).map(|_| ())))
    }

    fn event(&mut self, intent: &Value) -> Result<bool> {
        self.update_model()?;
        let key = key_from(intent.get("key")).unwrap_or(Key::MAX);
        let name = intent.get("name").to_js_string();
        let pos = match intent.get("offset") {
            Value::Undefined => self.model.locate(key)?.map(|(pos, _)| pos),
            offset => {
                let offset = offset.as_int();
                let offset = offset.ok_or_else(|| Error::range("An offset is a whole number"))?;
                self.model.to_pos(Point { block: key, offset })?
            }
        };
        let Some(pos) = pos else { return Ok(false) };
        let Some(node) = self.state.doc().node_at(pos)? else { return Ok(false) };
        // A reader's folds are the view's alone.
        if !self.can_edit() && (name.is("unfold") || name.is("toggle")) {
            return self.model.toggle_fold(key);
        }
        if name.is("toggle") && self.model.close_for_caret(key)? {
            let mut tr = self.state.tr();
            caret_out_of(&self.preset.names, &mut tr, pos)?;
            self.apply(tr)?;
            return Ok(true);
        }
        let (state, preset) = (self.state.clone(), self.preset.clone());
        let payload = intent.get("payload");
        let mut apply = |tr| self.apply(tr).map(|_| ());
        run_event(&preset, &name, &node, pos, payload, &state, Some(&mut apply))
    }

    /// Runs a command as if the selection were on the block, then puts the selection back where it
    /// was, mapped through what the command changed.
    fn on_block(&mut self, key: Key, command: &Runs, args: &Value) -> Result<bool> {
        self.update_model()?;
        let Some((pos, node)) = self.model.locate(key)? else { return Ok(false) };
        let state = self.state.clone();
        let on = if node.is_textblock() {
            Selection::text_at(state.doc(), pos + 1, pos + 1)?
        } else if Selection::is_selectable(&node) {
            Selection::node_at(state.doc(), pos)?
        } else {
            return Ok(false);
        };
        let mut there = state.tr();
        there.set_selection(on)?;
        let there = state_after(&state, &there)?;
        let cx = self.cx();
        let mut made: Option<Transaction> = None;
        let ran = match command {
            Runs::OnPage(redo) => self.undo_on_page(*redo, Some(&mut made))?,
            Runs::Chain(chain) => {
                let mut keep = |tr| {
                    made = Some(tr);
                    Ok(())
                };
                commands::run(&cx, chain, args, &there, Some(&mut keep))?
            }
        };
        let Some(done) = made else { return Ok(ran) };
        // An undo on a shared page is no block's, and is on the page already: as steps of its own it is written
        // again.
        if done.meta_value(REREAD).truthy() {
            self.apply(done)?;
            return Ok(ran);
        }
        let mut tr = state.tr();
        for step in &done.steps {
            tr.step(step.clone())?;
        }
        request(&mut tr, requests_of(&done));
        let selection = state.selection().map(&tr.doc, &tr.mapping)?;
        tr.set_selection(selection)?;
        self.apply(tr)?;
        Ok(ran)
    }

    fn lose(&mut self) -> bool {
        self.lost = true;
        false
    }

    /// Return typed as a newline where a rule takes it in.
    fn rule_on_return(&mut self) -> Result<bool> {
        if !self.can_edit()
            || self.composing.is_some()
            || !fires_on_return(&self.preset, &self.state)?
        {
            return Ok(false);
        }
        let mut tr = self.state.tr();
        tr.insert_text("\n")?;
        self.apply(tr)?;
        self.input_rules()
    }

    fn key(&mut self, name: &Str) -> Result<bool> {
        if normalize_key(name, false)? == "Enter" && self.rule_on_return()? {
            return Ok(true);
        }
        let own = normalize_key(name, self.mac)?;
        if let Some(redo) = self.history_key(&own) {
            return self.undo_on_page(redo, None);
        }
        let Some(chain) = self.keymap.get(&own).cloned() else {
            return Ok(false);
        };
        let (cx, before) = (self.cx(), self.state.clone());
        let mut made: Option<Arc<Transaction>> = None;
        let mut apply = |tr| {
            made = self.apply(tr)?.into_iter().next();
            Ok(())
        };
        let ran = commands::run(&cx, &chain, &Value::Undefined, &before, Some(&mut apply))?;
        if let Some(made) = made
            && matches!(normalize_key(name, false)?.as_str(), "Enter" | "Shift-Enter")
            && self.can_edit()
        {
            let preset = self.preset.clone();
            if let Some(tr) = link_before_break(&preset, &before, &made, &self.state)? {
                self.apply(tr)?;
            }
        }
        Ok(ran)
    }

    fn edit(&mut self, intent: &Value, carried: Option<Carried>) -> Result<bool> {
        let text = intent.get("text").to_js_string();
        let applied = intent.get("applied").truthy();
        let composing = intent.get("composing").truthy();
        let selection = self.state.selection().clone();
        let schema = self.state.schema();
        // Whole blocks or cells, and all of the page: no view can change those itself, so what one says
        // it did (`applied`) is put back. The text goes in place of cells and the page as if it had asked.
        let blocks = selects_blocks(&selection);
        if blocks || selection.is_all() || as_cells(&selection).is_some() {
            if applied {
                let key = |name: &str| key_from(intent.get(name).get("block")).unwrap_or(Key::MAX);
                self.resend(key("from"), key("to"));
            }
            if blocks {
                return Ok(false);
            }
            let mut tr = self.over_whole(&selection, &text)?;
            if composing {
                self.composition += 1;
                tr.set_meta("composition", self.composition);
            }
            self.apply(tr)?;
            self.compose_before(composing, &text)?;
            return Ok(true);
        }
        self.update_model()?;
        let (mut from, mut to) = (point(intent.get("from"))?, point(intent.get("to"))?);
        let (Some(a), Some(b)) = (self.model.to_pos(from)?, self.model.to_pos(to)?) else {
            return Ok(self.lose());
        };
        if from.block == to.block && self.model.is_fold(from.block) {
            self.stale.insert(from.block);
            self.leave_fold()?;
            return Ok(false);
        }
        let mut a = self.out_of_fold(from, a)?;
        let mut b = self.out_of_fold(to, b)?;
        if a > b {
            std::mem::swap(&mut a, &mut b);
            std::mem::swap(&mut from, &mut to);
        }
        let doc = self.state.doc().clone();
        let start = doc.resolve(a)?;
        let parent = start.parent();
        let code = matches!(parent.node_type().spec().get("code"), Value::Bool(true));
        let inside = from.block == to.block && parent.is_textblock();
        if applied {
            self.applied_by_view(from, to, &text, inside && (code || !text.contains(&10)), carried);
        }
        // What the view already shows is put back by the patches the blocks above get.
        if !self.can_edit() {
            self.carried = None;
            self.refused = true;
            return Ok(false);
        }
        let end = doc.resolve(b)?;
        let typed = match self.state.stored_marks() {
            Some(stored) => stored.clone(),
            None if a == b => start.marks(),
            None => start.marks_across(&end).unwrap_or_else(Marks::none),
        };
        let allowed =
            typed.iter().filter(|mark| parent.node_type().allows_mark_type(mark.mark_type()));
        let marks: Marks = allowed.cloned().collect::<Vec<_>>().into();
        // Text typed after a deletion takes the deleted text's marks, as prosemirror-view has it.
        let deleted =
            if text.is_empty() && inside && b > a { start.marks_across(&end) } else { None };
        let mut tr = self.state.tr();
        let mut end = a;
        if !parent.is_textblock() {
            tr.insert_text_at(text.clone(), a, b)?;
            end = tr.mapping.map(b, 1);
        } else {
            if b > a {
                tr.delete(a, b)?;
            }
            let lines =
                if code { vec![&text[..]] } else { text.split(|unit| *unit == 10).collect() };
            for (i, line) in lines.into_iter().enumerate() {
                if i > 0 && can_split(&tr.doc, end, 1, None)? {
                    tr.split(end, 1, None)?;
                    end += 2;
                } else if i > 0 {
                    let between = match self.preset.line_break {
                        Some(line_break) => line_break.create(&Value::Null, None, None)?,
                        None => schema.text(" ", Some(&marks))?,
                    };
                    tr.insert(end, between)?;
                    end += 1;
                }
                if !line.is_empty() {
                    tr.insert(end, schema.text(line, Some(&marks))?)?;
                    end += line.len() as i64;
                }
            }
        }
        if !tr.doc_changed() {
            return Ok(true);
        }
        let caret = Selection::near(&tr.doc.resolve(end)?, -1)?;
        tr.set_selection(caret)?;
        if let Some(deleted) = deleted {
            tr.ensure_marks(&deleted)?;
        }
        if composing {
            if self.composing.is_none() {
                self.composition += 1;
            }
            tr.set_meta("composition", self.composition);
        }
        self.apply(tr)?;
        self.composing = (composing && inside).then(|| (end - text.len() as i64, end));
        if self.composing.is_none() {
            self.compose_before(composing, &text)?;
        }

        let native = intent.get("selection");
        if native.truthy() {
            let (anchor, head) = selection_range(native)?;
            let selection = self.to_selection(anchor, head, false)?;
            if let Some(selection) = selection.filter(|own| *own != *self.state.selection()) {
                let mut tr = self.state.tr();
                tr.set_selection(selection)?;
                self.apply(tr)?;
            }
        }
        let ruled = !text.is_empty() && !composing && self.input_rules()?;
        self.plain = inside && !ruled && !native.truthy() && self.stale.is_empty();
        Ok(true)
    }

    /// What is typed in place of whole cells or the page.
    fn over_whole(&self, selection: &Selection, text: &Str) -> Result<Transaction> {
        let mut tr = self.state.tr();
        if text.is_empty() {
            tr.delete_selection()?;
        } else if selection.is_all() {
            // What comes in its place starts anew, as after Backspace on it.
            tr.insert_text(text.clone())?;
        } else {
            let text = self.state.schema().text(text.clone(), None)?;
            tr.replace_selection_with(&text, true)?;
        }
        Ok(tr)
    }

    /// An input method's text that the engine put in, before the caret: the next one replaces it.
    fn compose_before(&mut self, composing: bool, text: &Str) -> Result<()> {
        if !composing || text.is_empty() {
            return Ok(());
        }
        let selection = self.state.selection();
        let head = selection.head_pos();
        let (parent, offset) = (head.parent(), head.parent_offset());
        let start = offset - text.len() as i64;
        if !selection.is_empty() || !parent.is_textblock() || start < 0 {
            return Ok(());
        }
        let before = parent.text_between(start, offset, None, LeafText::Text(&[OBJECT]))?;
        if before == text[..] {
            self.composing = Some((head.pos() - text.len() as i64, head.pos()));
        }
        Ok(())
    }

    /// A composition is where the caret is: when the selection goes elsewhere, or to whole blocks, it is
    /// over, with the text it had.
    fn end_left_composition(&mut self) {
        let selection = self.state.selection();
        let (start, end) = (selection.from(), selection.to());
        let is_text = selection.is_text();
        self.composing =
            self.composing.filter(|(from, to)| is_text && start >= *from && end <= *to);
    }

    /// The view's blocks from one to the other are sent again whole.
    fn resend(&mut self, from: Key, to: Key) {
        let mut within = false;
        for shown in &self.shown {
            let end = shown.key == from || shown.key == to;
            if end || within {
                self.stale.insert(shown.key);
            }
            if end && (within || from == to) {
                break;
            }
            within |= end;
        }
    }

    /// What the view holds after an edit it made itself.
    fn applied_by_view(
        &mut self,
        from: Point,
        to: Point,
        text: &[u16],
        in_one_text: bool,
        carried: Option<Carried>,
    ) {
        let block = if in_one_text { self.block_shown(from.block) } else { None };
        let block = block.filter(|block| to.offset <= block.text.len() as i64);
        let Some(block) = block else {
            // The view changed more than one block's text.
            self.resend(from.block, to.block);
            return;
        };
        let typed_at = carried.filter(|carried| {
            carried.block == block.key && carried.offset == from.offset && to.offset == from.offset
        });
        let marks = typed_at.map(|carried| carried.marks);
        let edited = edit_natively(&block, from.offset, to.offset, text, marks.as_ref());
        self.edited.insert(block.key, Arc::new(edited));
        if text.is_empty() && to.offset > from.offset {
            let marks = marks_at(&block, from.offset);
            self.carried = Some(Carried { block: block.key, offset: from.offset, marks });
        }
    }

    fn block_shown(&self, key: Key) -> Option<Arc<Block>> {
        if let Some(edited) = self.edited.get(&key) {
            return Some(edited.clone());
        }
        let shown = self.shown.iter().find(|block| block.key == key)?;
        (shown.kind == Kind::Text).then(|| shown.clone())
    }

    fn input_rules(&mut self) -> Result<bool> {
        if !self.can_edit() || self.composing.is_some() {
            return Ok(false);
        }
        let preset = self.preset.clone();
        let Some(Ruled { mut tr, rule }) = run_input_rules(&preset, &self.state, true)? else {
            return Ok(false);
        };
        if rule.is_part_of_typing() {
            self.apply(tr)?;
            return Ok(true);
        }
        // Its own undo step: undo right after it leaves the text typed.
        close_history(&mut tr);
        let selection = self.state.selection().clone();
        let made = self.apply(tr)?;
        self.ruled = Some(AppliedRule { name: rule.name.clone(), made, selection });
        Ok(true)
    }

    fn undo_rule(&mut self) -> Result<bool> {
        let Some(ruled) = &self.ruled else { return Ok(false) };
        let tr = undo_input_rule(&self.state, ruled)?;
        self.apply(tr)?;
        Ok(true)
    }

    fn delete(&mut self, backward: bool, unit: &Str) -> Result<bool> {
        let character = unit.is("character");
        if backward && character && self.undo_rule()? {
            return Ok(true);
        }
        let key = if backward { "Backspace" } else { "Delete" };
        if character && self.key(&key.into())? {
            return Ok(true);
        }
        let selection = self.state.selection().clone();
        if !selection.is_empty() {
            self.delete_keeping_marks(selection.from(), selection.to())?;
            return Ok(true);
        }
        let caret = selection.from_pos();
        let parent = caret.parent();
        if !parent.is_textblock() {
            return Ok(false);
        }
        let start = caret.start(caret.depth())?;
        let size = parent.content().size();
        let text = parent.text_between(0, size, None, LeafText::Text(&[OBJECT]))?;
        // An inline node with content makes offsets and positions differ; leave those to the keymap.
        if text.len() as i64 != size {
            return Ok(false);
        }
        let at = caret.parent_offset();
        let target = boundary(&text, at as usize, backward, unit) as i64;
        if target == at {
            return Ok(false);
        }
        self.delete_keeping_marks(start + at.min(target), start + at.max(target))?;
        Ok(true)
    }

    /// What the platform does with a deletion no key handled: inside a block, text typed next takes
    /// the deleted text's marks.
    fn delete_keeping_marks(&mut self, from: i64, to: i64) -> Result<()> {
        let (start, end) = (self.state.doc().resolve(from)?, self.state.doc().resolve(to)?);
        let mut tr = self.state.tr();
        tr.delete(from, to)?;
        if start.same_parent(&end)
            && start.parent().is_textblock()
            && let Some(marks) = start.marks_across(&end)
        {
            tr.ensure_marks(&marks)?;
        }
        self.apply(tr).map(|_| ())
    }

    fn paste(&mut self, intent: &Value) -> Result<bool> {
        let cx = self.cx();
        let schema = cx.schema;
        let text = intent.get("text").as_str();
        let slice = match intent.get("fragment") {
            Value::Undefined | Value::Null => match intent.get("html").as_str() {
                Some(html) if !html.is_empty() => {
                    Some(read_html(html, &cx)?).filter(|slice| slice.size() != 0)
                }
                _ => None,
            },
            fragment => read_fragment(schema, fragment)?,
        };
        let state = self.state.clone();
        let html = intent.get("html").as_str().filter(|html| !html.is_empty());
        let marker = units("data-pm-slice");
        let own = slice.is_some() && html.is_none_or(|html| index_of(html, &marker, 0).is_some());
        let pasted = |slice: Option<&plume_model::Slice>| {
            let clip = Clip { text, fragment: slice, own };
            for name in &self.preset.paste {
                let made = match (*name, slice, cx.mark(MarkRole::Link)) {
                    ("cells", ..) => paste_into_table(&cx, &state, &clip)?,
                    ("headingIntoLine", Some(slice), _) => heading_into_line(&cx, &state, slice)?,
                    ("linkOverSelection", _, Some(link)) => {
                        link_over_selection(link, &state, text, slice)?
                    }
                    ("markWritten", ..) => paste_and_mark(&cx, &state, &clip)?,
                    _ => None,
                };
                if made.is_some() {
                    return Ok(made);
                }
            }
            match slice {
                Some(slice) => paste_slice(&state, slice).map(Some),
                None => paste_text(&state, text.map_or(&[][..], |text| text)),
            }
        };
        // One whose result would not fit the schema, or that cannot be placed at all, is none.
        let fitting = slice.as_ref().and_then(|slice| pasted(Some(slice)).ok().flatten());
        let tr = match fitting.filter(leaves_valid) {
            Some(tr) => Some(tr),
            None => pasted(None)?,
        };
        let Some(tr) = tr else { return Ok(false) };
        self.apply(tr)?;
        Ok(true)
    }

    fn flush(&mut self, ack: Value, handled: bool) -> Result<Update> {
        self.update_model()?;
        self.end_left_composition();
        self.open_for_caret()?;
        self.follow()?;
        if self.lost {
            self.rev += 1;
            let Snapshot { rev, blocks, selection, format, .. } = self.snapshot(None)?;
            self.composing = None;
            return Ok(Update {
                rev,
                ack,
                handled: false,
                reset: Some(blocks),
                patches: Vec::new(),
                selection,
                composing: None,
                format,
                requests: std::mem::take(&mut self.requests),
                ruled: None,
                find: self.find_status()?,
                unplaced: Vec::new(),
                more: false,
            });
        }
        let unchanged = self.model.take_unchanged();
        let next = &self.model.blocks;
        let patches = diff(&self.shown, next, &self.stale, &self.edited, &unchanged)?;
        // Only what differs is copied: most of a long page is the same.
        let shortest = self.shown.len().min(next.len());
        let start = unchanged.start.min(shortest);
        let kept = unchanged.end.min(shortest - start);
        let (shown_end, next_end) = (self.shown.len() - kept, next.len() - kept);
        self.shown.splice(start..shown_end, next[start..next_end].iter().cloned());
        let mut near = 0;
        for (old, block) in &unchanged.redecorated {
            replace(&mut self.shown, old, block, &mut near);
        }
        self.edited.clear();
        self.stale.clear();
        if !patches.is_empty() {
            self.rev += 1;
        }
        let format = self.format()?;
        let mut update = self.answer(ack, handled, format)?;
        update.patches = patches;
        Ok(update)
    }

    fn composing_range(&mut self) -> Result<Option<(Key, i64, i64)>> {
        let Some((from, to)) = self.composing else { return Ok(None) };
        let from = self.model.to_point(from, 1)?;
        let to = self.model.to_point(to, -1)?;
        let same = from.zip(to).filter(|(from, to)| from.block == to.block);
        Ok(same.map(|(from, to)| (from.block, from.offset, to.offset)))
    }

    fn to_selection(
        &mut self,
        anchor: Point,
        head: Point,
        blocks: bool,
    ) -> Result<Option<Selection>> {
        self.update_model()?;
        let (Some(a), Some(h)) = (self.model.to_pos(anchor)?, self.model.to_pos(head)?) else {
            return Ok(None);
        };
        let cx = self.cx();
        let doc = self.state.doc().clone();
        if blocks {
            let around = select_around(&cx, &doc, a.min(h), a.max(h))?;
            let Some(around) = around.filter(|_| a > h) else {
                return select_around(&cx, &doc, a.min(h), a.max(h));
            };
            let own = as_blocks(&around).ok_or_else(|| missing("blocks"))?;
            return select_blocks(&cx, &doc, own.head, own.anchor).map(Some);
        }
        if anchor.block != head.block
            && let Some(over) = self.over_folds(anchor, head, a, h)?
        {
            return Ok(Some(over));
        }
        if anchor.block == head.block && self.model.is_atom(anchor.block) {
            let place = self.model.locate(anchor.block)?.ok_or_else(|| missing("a block"))?;
            return Selection::node_at(&doc, place.0).map(Some);
        }
        if let Some(cells) = cells_across(&cx, &doc, a, h)? {
            return Ok(Some(cells));
        }
        if let Some(widened) = over_tables(&cx, &doc, a, h)? {
            return Ok(Some(widened));
        }
        let whole = |pos: i64| doc.resolve(between_characters(&doc.resolve(pos)?));
        let (start, end) = (whole(a)?, whole(h)?);
        if start.parent().inline_content() && end.parent().inline_content() {
            return Ok(Some(Selection::text(start, end)));
        }
        Selection::between(&start, &end, 0).map(Some)
    }

    /// A range that ends on a fold's row covers the container, and one that starts before it does
    /// not: never a part of what it hides.
    fn out_of_fold(&mut self, point: Point, pos: i64) -> Result<i64> {
        if !self.model.is_fold(point.block) {
            return Ok(pos);
        }
        let place = self.model.locate(point.block)?.ok_or_else(|| missing("a container"))?;
        if point.offset > 0 {
            return Ok(place.0 + place.1.node_size());
        }
        let shown = self.model.hiding(pos)?.is_some_and(|hiding| hiding.shown > 0);
        Ok(if shown { pos } else { place.0 })
    }

    fn over_folds(
        &mut self,
        anchor: Point,
        head: Point,
        a: i64,
        h: i64,
    ) -> Result<Option<Selection>> {
        if !self.model.is_fold(anchor.block) && !self.model.is_fold(head.block) {
            return Ok(None);
        }
        let from = self.out_of_fold(anchor, a)?;
        let from = self.text_near(from, if anchor.offset > 0 { 1 } else { -1 })?;
        let to = self.out_of_fold(head, h)?;
        let to = self.text_near(to, if head.offset > 0 { 1 } else { -1 })?;
        let (Some(from), Some(to)) = (from, to) else { return Ok(None) };
        Selection::text_at(self.state.doc(), from, to).map(Some)
    }

    /// The nearest text in view, as a text selection needs: past the container or before it.
    fn text_near(&mut self, pos: i64, dir: i64) -> Result<Option<i64>> {
        let doc = self.state.doc().clone();
        for way in [dir, -dir] {
            let mut found = Selection::find_from(&doc.resolve(pos)?, way, true)?;
            while let Some(own) = &found {
                let Some(hiding) = self.model.hiding(own.head())? else {
                    return Ok(Some(own.head()));
                };
                let edge = if way > 0 { hiding.pos + hiding.node.node_size() } else { hiding.pos };
                found = Selection::find_from(&doc.resolve(edge)?, way, true)?;
            }
        }
        Ok(None)
    }

    fn selection(&mut self) -> Result<Option<SelectionRange>> {
        let selection = self.state.selection().clone();
        let range = |anchor: Option<Point>, head: Option<Point>, whole: Option<Whole>| {
            anchor.zip(head).map(|(anchor, head)| SelectionRange { anchor, head, whole })
        };
        if let Some(blocks) = as_blocks(&selection) {
            let first = self.model.to_point(selection.from(), 1)?;
            let last = self.model.to_point(selection.to(), -1)?;
            let forward = blocks.anchor <= blocks.head;
            let (anchor, head) = if forward { (first, last) } else { (last, first) };
            return Ok(range(anchor, head, Some(Whole::Blocks)));
        }
        if let Some(cells) = as_cells(&selection) {
            let size = cells.head.node_after()?.ok_or_else(|| missing("a cell"))?.node_size();
            let anchor = self.model.to_point(cells.anchor.pos() + 1, 1)?;
            let head = self.model.to_point(cells.head.pos() + size - 1, -1)?;
            return Ok(range(anchor, head, Some(Whole::Cells)));
        }
        let forward = selection.anchor() <= selection.head();
        let anchor = self.model.to_point(selection.anchor(), if forward { 1 } else { -1 })?;
        let head = self.model.to_point(selection.head(), if forward { -1 } else { 1 })?;
        Ok(range(anchor, head, None))
    }

    fn format(&mut self) -> Result<FormatState> {
        let kept = if std::mem::take(&mut self.plain) { self.available.last() } else { None };
        let undo = self.undo_state();
        let mut can = match kept {
            Some(can) => can,
            None => self.available.get(&self.state, &self.preset, undo)?,
        };
        let editable = self.can_edit();
        if !editable {
            can.iter_mut().for_each(|(_, can)| *can = false);
        }
        let mut format = format_state(&self.state, can, undo)?;
        format.can_undo &= editable;
        format.can_redo &= editable;
        Ok(format)
    }

    /// Text arriving from elsewhere at the end of the document, as a collaborator's would.
    pub fn remote_text(&mut self, text: Str) -> Result<Update> {
        let doc = self.state.doc();
        let size = doc.content().size();
        let at = if doc.last_child().is_some_and(Node::is_textblock) { size - 1 } else { size };
        let mut tr = self.state.tr();
        tr.insert_text_at(text, at, at)?;
        self.transact(tr)
    }
}

/// In a read-only session only what comes from elsewhere goes through, and what changes neither the
/// document nor the marks to type with, nor asks the host for something to put in the document.
fn read_only(editable: Arc<AtomicBool>) -> Plugin {
    let allows = move |tr: &Transaction, _: &EditorState| {
        let asks = |asked: &Value| asked.get("type").as_str().is_some_and(|kind| kind.is("host"));
        editable.load(Ordering::Relaxed)
            || tr.meta_value(OUTSIDE).truthy()
            || (!tr.doc_changed() && !tr.stored_marks_set() && !requests_of(tr).iter().any(asks))
    };
    Plugin::new(PluginSpec {
        key: Some(PluginKey::new("readOnly")),
        filter_transaction: Some(Arc::new(allows)),
        ..PluginSpec::default()
    })
}

/// What a tap on a block, a container or an inline object does. False when the definition has nothing
/// for the event.
fn run_event(
    preset: &Preset,
    event: &Str,
    node: &Node,
    pos: i64,
    payload: &Value,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let names = &preset.names;
    let on = preset.block(node.node_type()).map_or(&[][..], |block| &block.on);
    let Some((_, builtin, attribute)) = on.iter().find(|(own, ..)| own == event) else {
        return Ok(false);
    };
    let fold_to = |open: bool, dispatch: Dispatch| {
        let fold = names.fold_of(node).ok_or_else(|| missing("a fold"))?;
        let value = names.fold_value(node.node_type(), open, Some(node))?;
        change(state, dispatch, |tr| {
            tr.set_node_attribute(pos, fold.attribute.clone(), value)?;
            if open { Ok(()) } else { caret_out_of(names, tr, pos) }
        })
    };
    match *builtin {
        "toggleAttribute" => {
            let attribute = attribute.clone().ok_or_else(|| missing("an attribute"))?;
            let on = matches!(node.attrs().get(&attribute), Some(Value::Bool(true)));
            change(state, dispatch, |tr| tr.set_node_attribute(pos, attribute, !on))
        }
        "toggleFold" if !names.is_foldable(node) => Ok(false),
        "toggleFold" => fold_to(names.is_closed(node), dispatch),
        "unfold" => fold_to(true, dispatch),
        _ => edit_cell(names, node, pos, payload, state, dispatch),
    }
}

/// One emoji as keyboards delete it, whole: with its skin tone or variation, a keycap, a flag of two letters or
/// of tags, and people joined into one. Its length, or 0 where a character is all there is to delete.
fn emoji_at(text: &[u16], at: usize, backward: bool) -> usize {
    const ONE: &str =
        r"\p{Emoji}(?:\p{Emoji_Modifier}|\uFE0F\u20E3?|[\u{E0020}-\u{E007E}]+\u{E007F})?";
    static BEFORE: LazyLock<Regex> =
        LazyLock::new(|| regex(&format!(r"(?:{ONE}(?:\u200D{ONE})*)$"), "u"));
    static AFTER: LazyLock<Regex> =
        LazyLock::new(|| regex(&format!(r"^(?:{ONE}(?:\u200D{ONE})*)"), "u"));
    static LETTERS: LazyLock<Regex> = LazyLock::new(|| regex(r"\p{Regional_Indicator}+$", "u"));
    static FLAG: LazyLock<Regex> = LazyLock::new(|| regex(r"^\p{Regional_Indicator}{2}", "u"));
    // More than any emoji has.
    const FAR: usize = 64;
    let length = |found: Option<std::ops::Range<usize>>| found.map_or(0, |found| found.len());
    if !backward {
        let after = &text[at.min(text.len())..text.len().min(at + FAR)];
        return length(found_in(&FLAG, after).or_else(|| found_in(&AFTER, after)));
    }
    let before = &text[at.saturating_sub(FAR)..at];
    // Two letters are a flag, counted from the first of them.
    match length(found_in(&LETTERS, before)) {
        0 => length(found_in(&BEFORE, before)),
        letters if letters % 4 == 0 => 4,
        _ => 2,
    }
}

fn boundary(text: &[u16], at: usize, backward: bool, unit: &Str) -> usize {
    static WORD: LazyLock<Regex> = LazyLock::new(|| regex(r"[\p{L}\p{N}_]", "u"));
    if unit.is("line") {
        return if backward { 0 } else { text.len() };
    }
    let unit_at = |index: usize| {
        if backward { index.checked_sub(1).and_then(|i| text.get(i)) } else { text.get(index) }
    };
    let step = |index: usize, by: usize| {
        if backward { index.saturating_sub(by) } else { (index + by).min(text.len()) }
    };
    if unit.is("character") {
        let Some(unit) = unit_at(at) else { return at };
        let emoji = emoji_at(text, at, backward);
        if emoji > 0 {
            return step(at, emoji);
        }
        let half = if backward { 0xdc00..0xe000 } else { 0xd800..0xdc00 };
        return step(at, if half.contains(unit) { 2 } else { 1 });
    }
    let is_word = |unit: &u16| {
        if *unit < 128 {
            return char::from(*unit as u8).is_ascii_alphanumeric() || *unit == u16::from(b'_');
        }
        !(0xd800..0xe000).contains(unit) && is_match(&WORD, &[*unit])
    };
    let mut index = at;
    while unit_at(index).is_some_and(|unit| !is_word(unit)) {
        index = step(index, 1);
    }
    while unit_at(index).is_some_and(is_word) {
        index = step(index, 1);
    }
    index
}
