//! A session whose document is a page in Yjs: what y-prosemirror's sync, undo and cursor plugins do for
//! an `EditorView`. What the person does is written to the page as it is applied, and what comes from
//! elsewhere arrives as one transaction.

use std::sync::Arc;

use plume_model::{Fragment, Node, Object, Result, Slice, Str, Value};
use plume_state::{Selection, Transaction};
use plume_transform::replace_step;
use plume_yjs::{Doc, Since, TypeId};

use super::{Session, SessionConfig};
use crate::decorations::{DecorationSpec, REREAD};
use crate::keys::normalize_key;
use crate::line_change::select_characters;
use crate::names::Names;
use crate::rules::INPUT_RULE;
use crate::safely::safely;
use crate::shared::{
    BINDING, Binding, Down, MISSING, Mapping, Place, REMOTE, RelativeSelection, UNDO, base64,
};
use crate::types::Update;
use crate::util::{missing, nullish};

/// Marks a transaction that came from the page and is not written to it.
const FROM_PAGE: &str = "plumeYjs";

pub struct SharedConfig {
    pub doc: Doc,
    /// The name of the page's fragment.
    pub fragment: Str,
    /// Who this person is to the others: what a caret shows.
    pub user: Value,
    /// Whether the person is editing from the start. Others see a caret only while they are.
    pub focused: bool,
    /// Without it, content the schema has no place for is deleted for everyone, as y-prosemirror does.
    pub guard: bool,
}

/// Where the transaction goes that an undo makes: to the session, or to a command run on a block.
enum Undoing {
    Applied,
    Captured(Option<Box<Transaction>>),
}

pub(super) struct Shared {
    binding: Binding,
    /// What the binding does itself is not to come back to it.
    muted: bool,
    undoing: Option<Undoing>,
    before: Option<RelativeSelection>,
    previous: Option<RelativeSelection>,
    /// What an undo under way selects.
    undone: Option<RelativeSelection>,
    /// What there was as the first of the changes under way began, which `before` is from.
    since: Option<Since>,
    focused: bool,
    published: Option<RelativeSelection>,
    keys: [(String, bool); 3],
    /// This side's changes since the last answer.
    updates: Vec<String>,
    /// Those that left the page unfit (an undo): sent once it fits.
    withheld: Vec<String>,
    /// Whether it was opened to be edited.
    editable: bool,
}

/// What every answer about a shared page has beside the engine's own fields.
pub struct SharedOutput {
    pub yjs: Vec<String>,
    pub awareness: Vec<String>,
    pub editable: bool,
    pub reason: Option<String>,
    pub code: Option<&'static str>,
    pub gap: bool,
}

impl Session {
    pub fn open_shared(config: SessionConfig, own: SharedConfig) -> Result<Session> {
        let SharedConfig { doc, fragment, user, focused, guard } = own;
        let clock = config.clock.clone().unwrap_or_else(plume_state::system_clock);
        let mut binding = Binding::of(doc, fragment, &config.preset.names, guard, clock())?;
        let doc = Some(binding.document()?);
        let key = |name: &str| normalize_key(&Str::from(name), config.mac);
        let keys = [(key("Mod-z")?, false), (key("Mod-Shift-z")?, true), (key("Mod-y")?, true)];
        let editable = config.editable;
        let mut session = Session::new(SessionConfig { doc, history: false, ..config })?;
        binding.doc.observe();
        binding.doc.record_updates();
        if user.truthy() {
            binding.awareness.set_local_field("user", user, clock());
        }
        session.shared = Some(Box::new(Shared {
            binding,
            muted: false,
            undoing: None,
            before: None,
            previous: None,
            undone: None,
            since: None,
            focused,
            published: None,
            keys,
            updates: Vec::new(),
            withheld: Vec::new(),
            editable,
        }));
        session.publish()?;
        session.lock_or_open();
        Ok(session)
    }

    pub fn is_shared(&self) -> bool {
        self.shared.is_some()
    }

    fn own(&mut self) -> Result<&mut Shared> {
        self.shared.as_deref_mut().ok_or_else(|| missing("a Yjs page"))
    }

    /// Editable while the page fits: writing a block back that holds something unsupported would drop that.
    fn lock_or_open(&mut self) {
        let Some(own) = self.shared.as_deref_mut() else { return };
        let editable = own.editable && own.binding.is_open();
        self.editable.store(editable, std::sync::atomic::Ordering::Relaxed);
        if editable {
            own.updates.append(&mut own.withheld);
        }
    }

    pub fn take_shared(&mut self) -> Result<SharedOutput> {
        let editable = self.can_edit();
        let own = self.own()?;
        let awareness = own.binding.awareness.take_local();
        Ok(SharedOutput {
            yjs: std::mem::take(&mut own.updates),
            awareness: awareness.iter().map(|update| base64::encode(update)).collect(),
            editable,
            reason: own.binding.reason().map(str::to_owned),
            code: own.binding.code(),
            gap: own.binding.doc.has_gap(),
        })
    }

    /// Runs changes to the page, and then what follows from them.
    fn on_page<T>(&mut self, run: impl FnOnce(&mut Binding) -> Result<T>) -> Result<T> {
        let own = self.shared.as_deref_mut().ok_or_else(|| missing("a Yjs page"))?;
        let first = !own.binding.doc.is_busy();
        if first && own.before.is_none() && !own.muted {
            let (doc, selection) = (self.state.doc(), self.state.selection());
            let place = own.binding.relative_selection(doc, selection);
            own.before = safely("the caret's place is not known", place);
        }
        let result = run(&mut own.binding);
        if first {
            self.settle()?;
        }
        result
    }

    /// Goes through the transactions of the page: what the session shows of each, the undo step it is,
    /// and the update it makes.
    fn settle(&mut self) -> Result<()> {
        let mut result = Ok(());
        while let Some(tx) = self.own()?.binding.doc.next_transaction() {
            let muted = self.own()?.muted;
            let told = if muted { Ok(()) } else { self.page_changed(tx) };
            // Also when it failed on the way.
            self.lock_or_open();
            let now = self.state.now() as f64;
            let editable = self.can_edit();
            let own = self.own()?;
            let origin = own.binding.doc.origin(tx);
            let is_undo = own.binding.undo.is_busy();
            let step = own.binding.undo.after_transaction(&mut own.binding.doc, tx, now);
            let step = step.map(|step| {
                if let Some(step) = step {
                    step.meta = if is_undo { own.before.clone() } else { own.previous.clone() };
                }
            });
            let carried = own.binding.carry_late(tx);
            safely("what came late is not carried over", carried);
            let finished = own.binding.doc.finish_transaction(tx);
            for (update, _) in own.binding.doc.take_updates() {
                if origin != REMOTE {
                    let to = if editable { &mut own.updates } else { &mut own.withheld };
                    to.push(base64::encode(&update));
                }
            }
            result = result.and(told).and(step).and(finished);
        }
        let own = self.own()?;
        let before = own.before.take();
        own.since = None;
        let selection = own.undone.take().or(before);
        let settled = self.settle_fit(selection);
        safely("whether the page fits is not known", settled);
        result
    }

    /// After a change, for a page that did not fit or lacked updates, and also when nothing here changed: the
    /// update that was missing may have come. Once it fits the session shows all of it.
    fn settle_fit(&mut self, selection: Option<RelativeSelection>) -> Result<()> {
        let own = self.own()?;
        if !own.binding.read_bare() && own.binding.fits {
            return Ok(());
        }
        if !own.binding.fits && !own.binding.would_fit() {
            own.binding.judge();
            self.lock_or_open();
            return Ok(());
        }
        let shown = self.show_page(true, selection);
        if safely("the page was not shown", shown).is_none() {
            self.own()?.binding.lock();
            self.lock_or_open();
        }
        Ok(())
    }

    /// Shows what the page has and the session has not. With `opens`, a page that fits can be edited again once
    /// it is read: what is shown until then may lack what others wrote.
    fn show_page(&mut self, opens: bool, selection: Option<RelativeSelection>) -> Result<()> {
        let mut tr = self.state.tr();
        let content = self.own()?.binding.content()?;
        self.lock_or_open();
        replace_changed_children(&mut tr, &content)?;
        if opens {
            self.own()?.binding.judge();
            self.lock_or_open();
        }
        if !tr.doc_changed() {
            return Ok(());
        }
        let cx = self.cx();
        let own = self.own()?;
        if let Some(selection) = &selection {
            own.binding.restore_after(&mut tr, selection, &cx)?;
        }
        tr.set_meta(FROM_PAGE, true);
        tr.set_meta("addToHistory", false);
        own.muted = true;
        // Not part of what an undo gives.
        let undoing = own.undoing.take();
        let shown = self.show_change(tr);
        let own = self.own()?;
        own.undoing = undoing;
        own.muted = false;
        shown
    }

    /// An error costs the caret its place: the page is read once more, from its start.
    fn page_changed(&mut self, tx: usize) -> Result<()> {
        let binding = &mut self.own()?.binding;
        let targets = binding.doc.deep_events(tx, binding.root);
        if targets.is_empty() {
            return Ok(());
        }
        let shown = self.show_changed(tx, &targets);
        if safely("a change from elsewhere, shown again from the page", shown).is_none() {
            let binding = &mut self.own()?.binding;
            binding.mapping = Mapping::default();
            binding.forget_verdicts();
            let own = self.own()?;
            let selection = own.undone.clone().or_else(|| own.before.clone());
            let shown = self.show_page(false, selection);
            safely("the page was not shown", shown);
            let is_in_step = self.is_in_step();
            // What is shown is behind the page then, and writing it would take the others' changes back.
            if safely("the page cannot be read", is_in_step) != Some(true) {
                self.own()?.binding.lock();
                self.lock_or_open();
            }
        }
        self.show_carets();
        Ok(())
    }

    fn is_in_step(&mut self) -> Result<bool> {
        let content = self.own()?.binding.content()?;
        Ok(*self.state.doc().content() == content)
    }

    /// y-prosemirror's `_typeChanged`.
    fn show_changed(&mut self, tx: usize, targets: &[TypeId]) -> Result<()> {
        let (cx, state) = (self.cx(), self.state.clone());
        let own = self.own()?;
        let binding = &mut own.binding;
        let is_undo = binding.doc.origin(tx) == UNDO;
        let undone = binding.undo.current.as_ref().filter(|_| is_undo);
        let undone = undone.and_then(|step| step.meta.clone());
        own.undone = undone.clone();
        // Where a step's selection was in the document says nothing in this one.
        own.since = Some(binding.doc.since(tx, own.since.take()));
        let since = if undone.is_some() { None } else { own.since.clone() };
        let selection = undone.or_else(|| own.before.clone());
        let found = binding.changed_elements(targets, state.doc());
        binding.forget_changed(tx)?;
        if binding.checks() {
            found.iter().flatten().for_each(|place| binding.check(place.top));
        }
        let fresh = || {
            let mut tr = state.tr();
            tr.set_meta("addToHistory", false);
            tr
        };
        let mut tr = fresh();
        // One that has no place in the page is left out of it: then all of it is read again.
        let places = found.filter(|found| found.iter().all(|place| !place.steps.is_empty()));
        let replaced = match places {
            Some(places) => replace_elements(binding, &mut tr, &places)?,
            None => false,
        };
        if !replaced {
            tr = fresh();
            let content = binding.content()?;
            replace_changed_children(&mut tr, &content)?;
        }
        if let Some(selection) = &selection {
            binding.restore_selection(&mut tr, selection, since.as_ref(), &cx)?;
        }
        select_characters(&mut tr)?;
        tr.set_meta(FROM_PAGE, true);
        tr.set_meta(REREAD, true);
        own.muted = true;
        self.lock_or_open();
        let shown = self.show_change(tr);
        self.own()?.muted = false;
        shown
    }

    fn show_change(&mut self, mut tr: Transaction) -> Result<()> {
        #[cfg(feature = "faults")]
        crate::faults::meet("shows")?;
        match &mut self.own()?.undoing {
            Some(Undoing::Captured(made)) => *made = Some(Box::new(tr)),
            Some(Undoing::Applied) => drop(self.apply(tr)?),
            None => {
                self.apply_outside(&mut tr)?;
                self.apply(tr)?;
                self.unsent()?;
            }
        }
        Ok(())
    }

    /// What JavaScript does for an Update that is not sent, as it is part of the one being made.
    fn unsent(&mut self) -> Result<()> {
        self.update_model()?;
        let undo = self.undo_state();
        self.available.get(&self.state, &self.preset, undo)?;
        self.requests.clear();
        self.unplaced.clear();
        Ok(())
    }

    /// Writes what a transaction did to the page.
    pub(super) fn applied(&mut self, tr: &Transaction, before: (&Node, &Selection)) -> Result<()> {
        if !self.can_edit() || !tr.doc_changed() || tr.meta_value(FROM_PAGE).truthy() {
            return Ok(());
        }
        let now = self.state.now() as f64;
        let own = self.own()?;
        if !own.binding.fits {
            return Ok(());
        }
        // An input rule is an undo step of its own.
        if tr.meta_value(INPUT_RULE).truthy() {
            own.binding.undo.stop_capturing();
        }
        let undo = &own.binding.undo;
        // As the undo manager decides, with a margin for the time the writing takes.
        let starts = undo.last_change == 0.0
            || now - undo.last_change >= undo.capture_timeout - 50.0
            || undo.undo_stack.is_empty();
        own.previous = match starts {
            true => Some(own.binding.relative_selection(before.0, before.1)?),
            false => None,
        };
        // The schema's placeholder is not written before what is shared arrives. Once there is something, the
        // page showed it, and an empty one is what the person made of it.
        if !own.binding.has_content && own.binding.doc.is_empty(own.binding.root) {
            let empty = tr.doc.node_type().create_and_fill(&Value::Null, None, None)?;
            if let Some(empty) = empty
                && tr.doc.content().find_diff_start(empty.content())?.is_none()
            {
                return Ok(());
            }
        }
        own.binding.has_content = true;
        let undoable = !matches!(tr.meta_value("addToHistory"), Value::Bool(false));
        if !undoable {
            own.binding.undo.stop_capturing();
        }
        own.muted = true;
        let written = self.on_page(|binding| {
            binding.transact(BINDING, |binding| {
                if !undoable {
                    binding.doc.keep_from_history();
                }
                binding.write(tr, before.1);
                Ok(())
            })
        });
        self.own()?.muted = false;
        written
    }

    /// Whether there is something to undo and to redo; none when the history says so.
    pub(super) fn undo_state(&self) -> Option<(bool, bool)> {
        let undo = &self.shared.as_ref()?.binding.undo;
        Some((!undo.undo_stack.is_empty(), !undo.redo_stack.is_empty()))
    }

    /// Whether a key undoes or redoes on the page.
    pub(super) fn history_key(&self, key: &str) -> Option<bool> {
        let keys = &self.shared.as_ref()?.keys;
        keys.iter().rev().find(|(own, _)| own == key).map(|(_, redo)| *redo)
    }

    /// Whether a command undoes or redoes on the page.
    pub(super) fn history_command(&self, name: &Str) -> Option<bool> {
        self.shared.as_ref()?;
        if name.is("undo") { Some(false) } else { name.is("redo").then_some(true) }
    }

    /// Undoes or redoes on the page. With `captured`, what it does to the document is only given.
    pub(super) fn undo_on_page(
        &mut self,
        redo: bool,
        captured: Option<&mut Option<Transaction>>,
    ) -> Result<bool> {
        let can = self.undo_state().is_some_and(|(undo, redone)| if redo { redone } else { undo });
        if !can || !self.can_edit() {
            return Ok(false);
        }
        let own = self.own()?;
        let captures = captured.is_some();
        own.undoing = Some(if captures { Undoing::Captured(None) } else { Undoing::Applied });
        let ran = self.on_page(|binding| {
            let (undo, doc) = (&mut binding.undo, &mut binding.doc);
            if redo { undo.redo(doc) } else { undo.undo(doc) }
        });
        let own = self.own()?;
        own.binding.undo.undone();
        if let (Some(Undoing::Captured(made)), Some(captured)) = (own.undoing.take(), captured) {
            *captured = made.map(|made| *made);
        }
        ran.map(|()| true)
    }

    /// Several changes answered in one Update.
    fn batch(&mut self, run: impl FnOnce(&mut Session) -> Result<()>) -> Result<Update> {
        run(self)?;
        let update = self.flush(Value::Null, true)?;
        self.publish()?;
        Ok(update)
    }

    /// Updates from the other replica, as one change.
    pub fn apply_updates(&mut self, updates: &[Vec<u8>]) -> Result<Update> {
        self.batch(|session| {
            session.on_page(|binding| {
                binding.transact(REMOTE, |binding| {
                    updates.iter().try_for_each(|update| binding.doc.apply_update(update))?;
                    binding.doc.take_waiting()
                })
            })
        })
    }

    /// The others' carets, as decorations of the group "presence".
    pub fn apply_awareness(&mut self, update: &[u8]) -> Result<Update> {
        self.batch(|session| {
            let now = session.state.now();
            if session.own()?.binding.awareness.apply(update, now)? {
                session.show_carets();
            }
            Ok(())
        })
    }

    /// To be called every ten seconds or so.
    pub fn tick(&mut self, now: Option<i64>) -> Result<Update> {
        self.batch(|session| {
            let now = now.unwrap_or_else(|| session.state.now());
            if session.own()?.binding.awareness.tick(now) {
                session.show_carets();
            }
            Ok(())
        })
    }

    /// Whether the person is editing: a view says so when its text gains or loses focus.
    pub fn set_focused(&mut self, focused: bool) -> Result<Update> {
        self.batch(|session| {
            session.own()?.focused = focused;
            if focused { session.publish() } else { session.release() }
        })
    }

    /// Ends the page: the others are told that this person left.
    pub fn close_shared(&mut self) -> Result<SharedOutput> {
        self.release()?;
        let now = self.state.now();
        self.own()?.binding.awareness.set_local(Value::Null, now);
        self.take_shared()
    }

    /// The page's state as an update: all of it, or what a replica with the vector lacks.
    pub fn page_state(&mut self, vector: Option<&[u8]>) -> Result<Vec<u8>> {
        self.own()?.binding.doc.encode_state(vector)
    }

    pub fn page_vector(&mut self) -> Result<Vec<u8>> {
        Ok(self.own()?.binding.doc.encode_state_vector())
    }

    /// Tells the others where this person's selection is: "cursor" while they edit, and the last one of
    /// each page in "lastSelection".
    pub(super) fn publish(&mut self) -> Result<()> {
        let Some(own) = self.shared.as_deref_mut().filter(|own| own.focused) else {
            return Ok(());
        };
        if !own.binding.awareness.local().truthy() {
            return Ok(());
        }
        let selection = own.binding.relative_selection(self.state.doc(), self.state.selection())?;
        let same = own.published.as_ref().is_some_and(|published| {
            published.anchor == selection.anchor && published.head == selection.head
        });
        if !same {
            own.write_cursor(&selection, true, self.state.now());
            own.published = Some(selection);
        }
        Ok(())
    }

    fn release(&mut self) -> Result<()> {
        let now = self.state.now();
        let own = self.own()?;
        if let Some(published) = own.published.take() {
            own.write_cursor(&published, false, now);
        }
        Ok(())
    }

    fn show_carets(&mut self) {
        let shown = self.draw_carets();
        safely("the others' carets", shown);
    }

    fn draw_carets(&mut self) -> Result<()> {
        let specs = self.carets()?;
        // Where they are now: a change may have moved them otherwise than the people.
        let now = self.model.decoration_specs("presence").unwrap_or_default();
        let text = |specs: &[DecorationSpec]| {
            Value::array(specs.iter().map(shown_caret).collect()).to_json()
        };
        if text(&specs) == text(&now) {
            return Ok(());
        }
        self.update_model()?;
        self.unplaced.clear();
        self.model.decorate(&"presence".into(), specs)?;
        self.unsent()
    }

    fn carets(&mut self) -> Result<Vec<DecorationSpec>> {
        let doc = self.state.doc().clone();
        let max = (doc.content().size() - 1).max(0);
        let binding = &mut self.own()?.binding;
        if binding.mapping.is_empty() {
            return Ok(Vec::new());
        }
        let own = binding.doc.client_id;
        let states = binding.awareness.states();
        let states: Vec<(u64, Value, Value)> = states
            .filter(|(client, state)| *client != own && state.get("cursor").truthy())
            .map(|(client, state)| (client, state.get("cursor").clone(), state.get("user").clone()))
            .collect();
        let mut specs = Vec::new();
        for (client, cursor, user) in states {
            // Web editors have told of places that are none.
            let mut place = |name: &str| {
                let json = cursor.get(name);
                let is_none = nullish(json)
                    || json.get("item").get("clock").as_int().is_some_and(|at| at < 0);
                let position = plume_yjs::RelativePosition::from_json(json);
                if is_none { None } else { binding.to_absolute(&doc, &position).ok().flatten() }
            };
            let (Some(anchor), Some(head)) = (place("anchor"), place("head")) else { continue };
            let (anchor, head) = (anchor.min(max), head.min(max));
            let mut attrs = Object::new();
            attrs.set("clientId".into(), (client as f64).into());
            let name = user.get("name");
            let unnamed = || format!("User: {client}").as_str().into();
            attrs.set("name".into(), if nullish(name) { unnamed() } else { name.clone() });
            if !user.get("color").is_undefined() {
                attrs.set("color".into(), user.get("color").clone());
            }
            let attrs = Some(Arc::new(attrs));
            if anchor != head {
                specs.push(DecorationSpec {
                    id: format!("{client}:selection").as_str().into(),
                    kind: "selection".into(),
                    from: anchor.min(head),
                    to: anchor.max(head),
                    attrs: attrs.clone(),
                });
            }
            let id = client.to_string().as_str().into();
            specs.push(DecorationSpec { id, kind: "caret".into(), from: head, to: head, attrs });
        }
        Ok(specs)
    }
}

fn shown_caret(spec: &DecorationSpec) -> Value {
    Value::array(vec![
        spec.id.clone().into(),
        spec.from.into(),
        spec.to.into(),
        spec.attrs.clone().map_or(Value::Null, Value::Object),
    ])
}

impl Shared {
    fn write_cursor(&mut self, selection: &RelativeSelection, focused: bool, now: i64) {
        let field = self.binding.field().clone();
        let awareness = &mut self.binding.awareness;
        let Some(current) = awareness.local().as_object() else { return };
        let mut state = (**current).clone();
        let (anchor, head) = (selection.anchor.to_presence(), selection.head.to_presence());
        let cursor = Value::object([("anchor", anchor.clone()), ("head", head.clone())]);
        state.set("cursor".into(), if focused { cursor } else { Value::Null });
        let entry = Value::object([
            ("anchor", anchor),
            ("head", head),
            ("time", now.into()),
            ("focused", focused.into()),
        ]);
        let last = state.get(&Str::from("lastSelection")).and_then(Value::as_object);
        let mut last = last.map(|last| (**last).clone()).unwrap_or_default();
        last.set(field, entry);
        state.set("lastSelection".into(), Value::Object(last.into()));
        awareness.set_local(Value::Object(state.into()), now);
    }
}

/// The nodes of the elements that changed, each in place of the one it was: every other node stays the same
/// one. False when one of them has none.
fn replace_elements(binding: &mut Binding, tr: &mut Transaction, places: &[Place]) -> Result<bool> {
    let mut changes = Vec::new();
    for place in places {
        let Some((last, outer)) = place.steps.split_last() else { return Ok(false) };
        let Some(node) = binding.node_from(last.element)? else { return Ok(false) };
        let mut pos = 0;
        let mut parent = &tr.doc;
        for step in outer {
            pos += parent.content().offset_of(step.index)? + 1;
            parent = &step.node;
        }
        pos += parent.content().offset_of(last.index)?;
        changes.push((pos, last, node));
    }
    changes.sort_by_key(|(pos, ..)| std::cmp::Reverse(*pos));
    let mut inside = Vec::new();
    for (pos, Down { element, node: old, .. }, node) in changes {
        if node.ptr_eq(old) {
            continue;
        }
        let end = pos + old.node_size();
        if !node.same_markup(old) || node.is_leaf() {
            tr.replace_with(pos, end, node)?;
            continue;
        }
        // Its content alone, which leaves what it is in as it is. The document then holds a copy of
        // the node, and the mapping follows it.
        tr.replace(pos + 1, end - 1, &Slice::new(node.content().clone(), 0, 0))?;
        inside.push(*element);
    }
    for Place { steps, .. } in places {
        let mut parent = tr.doc.clone();
        for (at, step) in steps.iter().enumerate() {
            let node = parent.child(step.index)?.clone();
            parent = node.clone();
            let is_last = at + 1 == steps.len();
            if is_last && !inside.contains(&step.element) {
                continue;
            }
            if is_last || step.is_projected {
                binding.project(step.element, node);
            } else {
                binding.mapping.follow(step.element, node);
            }
        }
    }
    Ok(true)
}

pub fn replace_changed_children(tr: &mut Transaction, content: &Fragment) -> Result<()> {
    let doc = tr.doc.clone();
    let old = doc.content();
    let Some((start, old_end, _)) = old.change_to(content) else { return Ok(()) };
    let from = old.offset_of(start)?;
    let after = old.size() - old.offset_of(old_end)?;
    let slice = Slice::new(content.cut(from, content.size() - after)?, 0, 0);
    if let Some(step) = replace_step(&doc, from, old.size() - after, &slice)? {
        let applied = step.apply(&doc)?;
        if applied.doc().is_some_and(|doc| doc.content() == content) {
            return tr.step(step);
        }
    }
    // To fit the schema the whole document may have to go.
    tr.replace(0, old.size(), &Slice::new(content.clone(), 0, 0))
}

/// Whether a page can be edited without losing any of it.
pub fn unsupported_in(
    doc: Doc,
    fragment: Str,
    names: &Names,
) -> Result<Option<(String, &'static str)>> {
    let mut binding = Binding::of(doc, fragment, names, true, 0)?;
    binding.document()?;
    Ok(binding.code().map(|code| (binding.reason().unwrap_or(MISSING).to_owned(), code)))
}
