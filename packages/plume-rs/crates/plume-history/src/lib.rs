//! A port of prosemirror-history 1.5.1. Copyright (C) 2015-2017 by Marijn Haverbeke and others,
//! MIT (`LICENSE-prosemirror`). It must do exactly what the JavaScript does, so the code follows
//! it function by function.

mod rope;

use std::sync::{Arc, LazyLock};

use plume_model::{Error, Result, Value};
use plume_state::{
    Bookmark, EditorState, FieldValue, Meta, Outcome, Plugin, PluginKey, PluginSpec, StateConfig,
    StateField, Transaction,
};
use plume_transform::{Mappable, Mapping, Step, StepMap, Transform};
use rope::Rope;

const MAX_EMPTY_ITEMS: usize = 500;
const DEPTH_OVERFLOW: i64 = 20;

struct Item {
    /// The map of the change, forward.
    map: StepMap,
    /// The step that undoes it; without one the change is someone else's.
    step: Option<Step>,
    /// On the first item of an event: the selection there was before it.
    selection: Option<Bookmark>,
    /// How far back the item is whose map this one's undoes.
    mirror_offset: Option<usize>,
}

impl Item {
    fn map_only(map: StepMap) -> Arc<Item> {
        Arc::new(Item { map, step: None, selection: None, mirror_offset: None })
    }

    fn merge(&self, other: &Item) -> Option<Item> {
        let (Some(step), Some(other_step), None) = (&self.step, &other.step, &other.selection)
        else {
            return None;
        };
        let step = other_step.merge(step)?;
        let map = step.get_map().invert();
        Some(Item { map, step: Some(step), selection: self.selection.clone(), mirror_offset: None })
    }
}

/// What can be undone, or redone: steps, and the maps of other changes in between.
#[derive(Clone)]
struct Branch {
    items: Rope<Arc<Item>>,
    /// Below zero after a rebase of more events than there are, as in JavaScript.
    event_count: i64,
}

struct Popped {
    remaining: Branch,
    transform: Transaction,
    selection: Bookmark,
}

fn missing(what: &str) -> Error {
    Error::missing(what)
}

impl Branch {
    fn empty() -> Branch {
        Branch { items: Rope::new(Vec::new()), event_count: 0 }
    }

    /// Takes the last event off and undoes it in a transaction.
    fn pop_event(&self, state: &EditorState, preserve_items: bool) -> Result<Option<Popped>> {
        if self.event_count == 0 {
            return Ok(None);
        }
        let len = self.items.len();
        let start = self.items.iter().rev().find(|(_, item)| item.selection.is_some());
        let end = start.map(|(i, _)| i).ok_or_else(|| missing("an event"))?;

        let mut map_from = 0;
        let mut remap = None;
        if preserve_items {
            let mapping = self.remapping(end, len);
            map_from = mapping.maps().len();
            remap = Some(mapping);
        }
        let mut transform = state.tr();
        let mut add_after: Vec<Arc<Item>> = Vec::new();
        let mut add_before: Vec<Arc<Item>> = Vec::new();

        for (i, item) in self.items.iter().rev() {
            let Some(own_step) = &item.step else {
                if remap.is_none() {
                    let mapping = self.remapping(end, i + 1);
                    map_from = mapping.maps().len();
                    remap = Some(mapping);
                }
                map_from -= 1;
                add_before.push(item.clone());
                continue;
            };
            if let Some(remap) = &mut remap {
                add_before.push(Item::map_only(item.map.clone()));
                let step = own_step.map(&remap.slice_from(map_from));
                let mut map = None;
                if let Some(step) = step
                    && transform.maybe_step(step)?.doc().is_some()
                {
                    let own = transform.mapping.maps().last().cloned();
                    let own = own.ok_or_else(|| missing("a step map"))?;
                    add_after.push(Arc::new(Item {
                        map: own.clone(),
                        step: None,
                        selection: None,
                        mirror_offset: Some(add_after.len() + add_before.len()),
                    }));
                    map = Some(own);
                }
                map_from -= 1;
                if let Some(map) = map {
                    remap.append_map(map, Some(map_from));
                }
            } else {
                transform.maybe_step(own_step.clone())?;
            }

            if let Some(selection) = &item.selection {
                let selection = match &remap {
                    Some(remap) => selection.map(&remap.slice_from(map_from)),
                    None => selection.clone(),
                };
                add_before.reverse();
                add_before.extend(add_after);
                let items = self.items.slice(0, end).append(Rope::new(add_before));
                let remaining = Branch { items, event_count: self.event_count - 1 };
                return Ok(Some(Popped { remaining, transform, selection }));
            }
        }
        Err(missing("an event"))
    }

    fn add_transform(
        &self,
        transform: &Transform,
        mut selection: Option<Bookmark>,
        options: &HistoryOptions,
        preserve_items: bool,
    ) -> Result<Branch> {
        let mut new_items: Vec<Arc<Item>> = Vec::new();
        let mut event_count = self.event_count;
        let mut old_items = self.items.clone();
        let mut last_item = if preserve_items { None } else { old_items.len().checked_sub(1) }
            .and_then(|last| old_items.get(last).cloned());

        for (i, step) in transform.steps.iter().enumerate() {
            let mut item = Arc::new(Item {
                map: transform.mapping.maps()[i].clone(),
                step: Some(step.invert(&transform.docs[i])?),
                selection: selection.clone(),
                mirror_offset: None,
            });
            if let Some(merged) = last_item.as_ref().and_then(|last| last.merge(&item)) {
                item = Arc::new(merged);
                if i > 0 {
                    new_items.pop();
                } else {
                    old_items = old_items.slice(0, old_items.len() - 1);
                }
            }
            new_items.push(item.clone());
            if selection.take().is_some() {
                event_count += 1;
            }
            if !preserve_items {
                last_item = Some(item);
            }
        }
        if event_count > options.depth + DEPTH_OVERFLOW {
            let overflow = event_count - options.depth;
            old_items = cut_off_events(&old_items, overflow);
            event_count -= overflow;
        }
        Ok(Branch { items: old_items.append(Rope::new(new_items)), event_count })
    }

    fn remapping(&self, from: usize, to: usize) -> Mapping {
        let mut maps = Mapping::default();
        for i in from..to {
            let Some(item) = self.items.get(i) else { break };
            let mirror = item.mirror_offset.filter(|offset| i >= from + offset);
            let mirror = mirror.and_then(|offset| maps.maps().len().checked_sub(offset));
            maps.append_map(item.map.clone(), mirror);
        }
        maps
    }

    fn add_maps(&self, maps: &[StepMap]) -> Branch {
        if self.event_count == 0 {
            return self.clone();
        }
        let maps = maps.iter().map(|map| Item::map_only(map.clone())).collect();
        Branch { items: self.items.append(Rope::new(maps)), event_count: self.event_count }
    }

    /// After a collaborator's changes went in below the last `count` own ones: these are replaced
    /// by what the transform rebased them to.
    fn rebased(&self, transform: &Transform, count: usize) -> Result<Branch> {
        if self.event_count == 0 {
            return Ok(self.clone());
        }
        let count = self.items.len().min(count);
        let start = self.items.len() - count;
        let mut rebased_items = Vec::new();
        let mapping = &transform.mapping;
        let mut new_until = transform.steps.len();
        let own = |rope: &Rope<Arc<Item>>| -> Vec<Arc<Item>> {
            rope.iter().skip(start).map(|(_, item)| item.clone()).collect()
        };
        let own = own(&self.items);
        let events = own.iter().filter(|item| item.selection.is_some()).count() as i64;
        let mut event_count = self.event_count - events;

        for (item, i_rebased) in own.iter().zip((0..count).rev()) {
            let Some(pos) = mapping.get_mirror(i_rebased) else { continue };
            new_until = new_until.min(pos);
            let map = mapping.maps().get(pos).ok_or_else(|| missing("a step map"))?.clone();
            if item.step.is_none() {
                rebased_items.push(Item::map_only(map));
                continue;
            }
            let step = transform.steps.get(pos).ok_or_else(|| missing("a step"))?;
            let step = step.invert(&transform.docs[pos])?;
            let between = mapping.slice(i_rebased + 1, pos);
            let selection = item.selection.as_ref().map(|selection| selection.map(&between));
            if selection.is_some() {
                event_count += 1;
            }
            let item = Item { map, step: Some(step), selection, mirror_offset: None };
            rebased_items.push(Arc::new(item));
        }

        let new_maps = mapping.maps().get(count..new_until).unwrap_or_default();
        let new_maps = new_maps.iter().map(|map| Item::map_only(map.clone())).collect();
        let kept = self.items.len().saturating_sub(rebased_items.len());
        let items = self.items.slice(0, start).append(Rope::new(new_maps));
        let branch = Branch { items: items.append(Rope::new(rebased_items)), event_count };
        if branch.empty_item_count() > MAX_EMPTY_ITEMS {
            return Ok(branch.compress(kept));
        }
        Ok(branch)
    }

    fn empty_item_count(&self) -> usize {
        self.items.iter().filter(|(_, item)| item.step.is_none()).count()
    }

    /// Writes the items below `upto` again without the maps of others' changes.
    fn compress(&self, upto: usize) -> Branch {
        let mut remap = self.remapping(0, upto);
        let mut map_from = remap.maps().len();
        let mut items: Vec<Arc<Item>> = Vec::new();
        let mut events = 0;
        for (i, item) in self.items.iter().rev() {
            if i >= upto {
                items.push(item.clone());
                events += i64::from(item.selection.is_some());
                continue;
            }
            let Some(step) = &item.step else {
                map_from -= 1;
                continue;
            };
            let step = step.map(&remap.slice_from(map_from));
            map_from -= 1;
            let Some(step) = step else { continue };
            let map = step.get_map();
            remap.append_map(map.clone(), Some(map_from));
            let selection = item.selection.as_ref();
            let selection = selection.map(|selection| selection.map(&remap.slice_from(map_from)));
            events += i64::from(selection.is_some());
            let new_item =
                Item { map: map.invert(), step: Some(step), selection, mirror_offset: None };
            match items.last_mut() {
                Some(last) => match last.merge(&new_item) {
                    Some(merged) => *last = Arc::new(merged),
                    None => items.push(Arc::new(new_item)),
                },
                None => items.push(Arc::new(new_item)),
            }
        }
        items.reverse();
        Branch { items: Rope::new(items), event_count: events }
    }
}

fn cut_off_events(items: &Rope<Arc<Item>>, n: i64) -> Rope<Arc<Item>> {
    let mut events = items.iter().filter(|(_, item)| item.selection.is_some());
    let cut_point = events.nth(n as usize).map_or(0, |(i, _)| i);
    items.slice(cut_point, items.len())
}

#[derive(Clone)]
struct HistoryState {
    done: Branch,
    undone: Branch,
    prev_ranges: Option<Vec<i64>>,
    prev_time: i64,
    prev_composition: Value,
}

/// What an undo or redo carries: the history after it.
struct HistoryMeta {
    redo: bool,
    state: HistoryState,
}

static HISTORY: LazyLock<PluginKey> = LazyLock::new(|| PluginKey::new("history"));
static CLOSE_HISTORY: LazyLock<PluginKey> = LazyLock::new(|| PluginKey::new("closeHistory"));

fn history_meta(tr: &Transaction) -> Option<&HistoryMeta> {
    match tr.meta(HISTORY.name()) {
        Some(Meta::Any(meta)) => meta.downcast_ref(),
        _ => None,
    }
}

fn is_false(value: &Value) -> bool {
    matches!(value, Value::Bool(false))
}

fn is_nullish(value: &Value) -> bool {
    matches!(value, Value::Undefined | Value::Null)
}

/// `a != b`, for the numbers and texts that name compositions.
fn differs(a: &Value, b: &Value) -> bool {
    if is_nullish(a) || is_nullish(b) {
        return is_nullish(a) != is_nullish(b);
    }
    !plume_model::compare_deep(a, b)
}

fn apply_transaction(
    history: &HistoryState,
    state: &EditorState,
    tr: &Transaction,
    options: &HistoryOptions,
) -> Result<HistoryState> {
    if let Some(meta) = history_meta(tr) {
        return Ok(meta.state.clone());
    }
    let mut history = history.clone();
    if tr.meta(CLOSE_HISTORY.name()).is_some() {
        history.prev_ranges = None;
        history.prev_time = 0;
        history.prev_composition = Value::from(-1);
    }
    if tr.steps.is_empty() {
        return Ok(history);
    }
    let preserve = must_preserve_items(state);
    let appended = tr.appended_to();
    let maps = tr.mapping.maps();

    if let Some(meta) = appended.and_then(|appended| history_meta(appended)) {
        if meta.redo {
            history.done = history.done.add_transform(tr, None, options, preserve)?;
            history.prev_ranges = Some(ranges_for(maps));
        } else {
            history.undone = history.undone.add_transform(tr, None, options, preserve)?;
            history.prev_ranges = None;
        }
        return Ok(history);
    }
    if !is_false(tr.meta_value("addToHistory"))
        && !appended.is_some_and(|appended| is_false(appended.meta_value("addToHistory")))
    {
        // Changes in quick succession are one event.
        let composition = tr.meta_value("composition");
        let new_group = history.prev_time == 0
            || (appended.is_none()
                && differs(&history.prev_composition, composition)
                && (history.prev_time < tr.time - options.new_group_delay
                    || !is_adjacent_to(tr, history.prev_ranges.as_deref())));
        let selection = if new_group { Some(state.selection().bookmark()?) } else { None };
        history.prev_ranges = if appended.is_some() {
            map_ranges(history.prev_ranges.as_deref(), &tr.mapping)
        } else {
            Some(ranges_for(maps))
        };
        history.done = history.done.add_transform(tr, selection, options, preserve)?;
        history.undone = Branch::empty();
        history.prev_time = tr.time;
        if !is_nullish(composition) {
            history.prev_composition = composition.clone();
        }
        return Ok(history);
    }
    let rebased = tr.meta_value("rebased");
    if rebased.truthy() {
        // Collaboration rebased some of what the history has.
        let count = rebased.as_int().and_then(|count| usize::try_from(count).ok()).unwrap_or(0);
        history.done = history.done.rebased(tr, count)?;
        history.undone = history.undone.rebased(tr, count)?;
    } else {
        history.done = history.done.add_maps(maps);
        history.undone = history.undone.add_maps(maps);
    }
    history.prev_ranges = map_ranges(history.prev_ranges.as_deref(), &tr.mapping);
    Ok(history)
}

fn is_adjacent_to(transform: &Transform, prev_ranges: Option<&[i64]>) -> bool {
    let Some(prev_ranges) = prev_ranges else { return false };
    let Some(first) = transform.mapping.maps().first() else { return true };
    let mut adjacent = false;
    first.for_each(|start, end, _, _| {
        for range in prev_ranges.as_chunks::<2>().0 {
            adjacent |= start <= range[1] && end >= range[0];
        }
    });
    adjacent
}

fn ranges_for(maps: &[StepMap]) -> Vec<i64> {
    let mut result = Vec::new();
    for map in maps.iter().rev() {
        map.for_each(|_, _, from, to| result.extend([from, to]));
        if !result.is_empty() {
            break;
        }
    }
    result
}

fn map_ranges(ranges: Option<&[i64]>, mapping: &Mapping) -> Option<Vec<i64>> {
    let mut result = Vec::new();
    for range in ranges?.as_chunks::<2>().0 {
        let (from, to) = (mapping.map(range[0], 1), mapping.map(range[1], -1));
        if from <= to {
            result.extend([from, to]);
        }
    }
    Some(result)
}

fn hist_transaction(
    history: &HistoryState,
    state: &EditorState,
    redo: bool,
) -> Result<Option<Transaction>> {
    let preserve_items = must_preserve_items(state);
    let plugin = HISTORY.get(state).ok_or_else(|| missing("the history plugin"))?;
    let options = plugin.spec().data.as_ref().and_then(|data| data.downcast_ref());
    let options: &HistoryOptions = options.ok_or_else(|| missing("the history's options"))?;
    let (from, to) =
        if redo { (&history.undone, &history.done) } else { (&history.done, &history.undone) };
    let Some(Popped { remaining, mut transform, selection }) =
        from.pop_event(state, preserve_items)?
    else {
        return Ok(None);
    };
    let selection = selection.resolve(&transform.doc)?;
    let bookmark = Some(state.selection().bookmark()?);
    let added = to.add_transform(&transform, bookmark, options, preserve_items)?;
    let (done, undone) = if redo { (added, remaining) } else { (remaining, added) };
    transform.set_selection(selection)?;
    let state = HistoryState {
        done,
        undone,
        prev_ranges: None,
        prev_time: 0,
        prev_composition: Value::from(-1),
    };
    transform.put_meta(HISTORY.name(), Meta::Any(Arc::new(HistoryMeta { redo, state })));
    Ok(Some(transform))
}

fn must_preserve_items(state: &EditorState) -> bool {
    state.plugins().iter().any(|plugin| plugin.spec().history_preserve_items)
}

/// Makes the change after this transaction an event of its own.
pub fn close_history(tr: &mut Transaction) {
    tr.set_meta(CLOSE_HISTORY.name(), true);
}

#[derive(Clone, Copy, Debug)]
pub struct HistoryOptions {
    /// How many events are kept before the oldest go.
    pub depth: i64,
    /// How long, in milliseconds, a pause may be inside one event.
    pub new_group_delay: i64,
}

impl Default for HistoryOptions {
    fn default() -> HistoryOptions {
        HistoryOptions { depth: 100, new_group_delay: 500 }
    }
}

struct HistoryField(HistoryOptions);

fn field_state(value: &FieldValue) -> Result<&HistoryState> {
    value.downcast_ref().ok_or_else(|| missing("the history's state"))
}

impl StateField for HistoryField {
    fn init(&self, _config: &StateConfig, _state: &EditorState) -> Result<FieldValue> {
        Ok(Arc::new(HistoryState {
            done: Branch::empty(),
            undone: Branch::empty(),
            prev_ranges: None,
            prev_time: 0,
            prev_composition: Value::from(-1),
        }))
    }

    fn apply(
        &self,
        tr: &Transaction,
        value: &FieldValue,
        old: &EditorState,
        _new: &EditorState,
    ) -> Result<FieldValue> {
        Ok(Arc::new(apply_transaction(field_state(value)?, old, tr, &self.0)?))
    }
}

/// The plugin that keeps the undo history. A transaction with the meta `addToHistory: false` is not
/// undone, but what is undone goes around it.
pub fn history(options: HistoryOptions) -> Plugin {
    Plugin::new(PluginSpec {
        key: Some(HISTORY.clone()),
        state: Some(Arc::new(HistoryField(options))),
        data: Some(Arc::new(options)),
        ..PluginSpec::default()
    })
}

fn undo_or_redo(state: &EditorState, run: bool, redo: bool, scroll: bool) -> Result<Outcome> {
    let Some(value) = HISTORY.get_state(state) else { return Ok(Outcome::Refused) };
    let history = field_state(&value)?;
    if (if redo { &history.undone } else { &history.done }).event_count == 0 {
        return Ok(Outcome::Refused);
    }
    if !run {
        return Ok(Outcome::Applies);
    }
    let Some(mut tr) = hist_transaction(history, state, redo)? else {
        return Ok(Outcome::Applies);
    };
    if scroll {
        tr.scroll_into_view();
    }
    Ok(Outcome::Done(Box::new(tr)))
}

pub fn undo(state: &EditorState, run: bool) -> Result<Outcome> {
    undo_or_redo(state, run, false, true)
}

pub fn redo(state: &EditorState, run: bool) -> Result<Outcome> {
    undo_or_redo(state, run, true, true)
}

pub fn undo_no_scroll(state: &EditorState, run: bool) -> Result<Outcome> {
    undo_or_redo(state, run, false, false)
}

pub fn redo_no_scroll(state: &EditorState, run: bool) -> Result<Outcome> {
    undo_or_redo(state, run, true, false)
}

fn depth(state: &EditorState, of: impl Fn(&HistoryState) -> i64) -> i64 {
    HISTORY.get_state(state).and_then(|value| field_state(&value).map(of).ok()).unwrap_or(0)
}

/// How many events can be undone.
pub fn undo_depth(state: &EditorState) -> i64 {
    depth(state, |history| history.done.event_count)
}

pub fn redo_depth(state: &EditorState) -> i64 {
    depth(state, |history| history.undone.event_count)
}

pub fn is_history_transaction(tr: &Transaction) -> bool {
    tr.meta(HISTORY.name()).is_some()
}

/// The state with what can be undone compressed, which else only happens after hundreds of
/// remote changes. For tests, as upstream's do it.
#[doc(hidden)]
pub fn compressed(state: &EditorState) -> Result<EditorState> {
    let value = HISTORY.get_state(state).ok_or_else(|| missing("the history's state"))?;
    let mut history = field_state(&value)?.clone();
    history.done = history.done.compress(history.done.items.len());
    let mut tr = state.tr();
    let meta = HistoryMeta { redo: false, state: history };
    tr.put_meta(HISTORY.name(), Meta::Any(Arc::new(meta)));
    state.apply(tr)
}
