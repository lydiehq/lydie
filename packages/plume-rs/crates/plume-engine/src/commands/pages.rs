//! "Turn into page" and "insert a sub-page": the engine cannot make a page, so it asks the host and
//! keeps where the link goes, following later changes. The host answers with the command `respond`.

use std::sync::{Arc, LazyLock};

use plume_model::{Fragment, Result, Str, Value};
use plume_state::{
    EditorState, FieldValue, Meta, Plugin, PluginKey, PluginSpec, StateConfig, StateField,
    Transaction,
};
use plume_transform::Mappable;

use super::{Dispatch, NO_ATTRS, caret_at};
use crate::names::{Names, NodeRole};
use crate::util::trim;

/// The transaction meta a command puts its requests under.
pub const REQUEST: &str = "plumeRequest";

pub fn request(tr: &mut Transaction, requests: &[Value]) {
    if !requests.is_empty() {
        let mut held = requests_of(tr).to_vec();
        held.extend_from_slice(requests);
        tr.set_meta(REQUEST, held);
    }
}

pub fn requests_of(tr: &Transaction) -> &[Value] {
    tr.meta_value(REQUEST).as_array().unwrap_or_default()
}

#[derive(Clone, Copy)]
enum Place {
    /// The line at `start` becomes the link; its text was `from` to `to`.
    Line {
        start: i64,
        from: i64,
        to: i64,
    },
    Caret(i64),
}

#[derive(Clone)]
struct Pending {
    id: Str,
    place: Place,
}

enum Change {
    Add(Pending),
    Remove(Str),
}

/// `asked` numbers the requests within one editor, so ids do not depend on what else ran.
#[derive(Clone, Default)]
struct Pages {
    pending: Vec<Pending>,
    asked: usize,
}

static KEY: LazyLock<PluginKey> = LazyLock::new(|| PluginKey::new("plumePages"));

fn pages(state: &EditorState) -> Pages {
    let value = KEY.get_state(state);
    value.and_then(|value| value.downcast_ref::<Pages>().cloned()).unwrap_or_default()
}

fn moved(page: &Pending, tr: &Transaction) -> Option<Pending> {
    let map = |pos: i64| {
        let result = tr.mapping.map_result(pos, 1);
        (!result.deleted()).then_some(result.pos)
    };
    let place = match page.place {
        Place::Caret(at) => Place::Caret(map(at)?),
        // Text typed at either end of the line meanwhile stays beside the link.
        Place::Line { start, from, to } => Place::Line {
            start: map(start)?,
            from: tr.mapping.map(from, 1),
            to: tr.mapping.map(to, -1),
        },
    };
    Some(Pending { id: page.id.clone(), place })
}

struct Field;

impl StateField for Field {
    fn init(&self, _: &StateConfig, _: &EditorState) -> Result<FieldValue> {
        Ok(Arc::new(Pages::default()))
    }

    fn apply(
        &self,
        tr: &Transaction,
        value: &FieldValue,
        _: &EditorState,
        _: &EditorState,
    ) -> Result<FieldValue> {
        let mut pages = value.downcast_ref::<Pages>().cloned().unwrap_or_default();
        if tr.doc_changed() {
            pages.pending = pages.pending.iter().filter_map(|page| moved(page, tr)).collect();
        }
        let change = match tr.meta(KEY.name()) {
            Some(Meta::Any(change)) => change.downcast_ref::<Change>(),
            _ => None,
        };
        match change {
            Some(Change::Add(page)) => {
                pages.pending.push(page.clone());
                pages.asked += 1;
            }
            Some(Change::Remove(id)) => pages.pending.retain(|page| page.id != *id),
            None => {}
        }
        Ok(Arc::new(pages))
    }
}

/// Where the pending pages' links go, mapped through every change. One whose place was deleted is
/// forgotten, and its answer does nothing.
pub fn pending_pages() -> Plugin {
    Plugin::new(PluginSpec {
        key: Some(KEY.clone()),
        state: Some(Arc::new(Field)),
        ..PluginSpec::default()
    })
}

fn on_line(names: &Names, state: &EditorState) -> bool {
    let parent = state.selection().from_pos().parent();
    names.is(parent, NodeRole::Paragraph) || names.is(parent, NodeRole::Heading)
}

fn ask(state: &EditorState, name: &Str, place: Place, title: Str) -> Transaction {
    let id: Str = format!("page{}", pages(state).asked + 1).as_str().into();
    let mut tr = state.tr();
    let page = Pending { id: id.clone(), place };
    tr.put_meta(KEY.name(), Meta::Any(Arc::new(Change::Add(page))));
    let asked = Value::object([
        ("type", "host".into()),
        ("name", name.clone().into()),
        ("id", id.into()),
        ("payload", Value::object([("title", title.into())])),
    ]);
    request(&mut tr, &[asked]);
    tr
}

/// The caret's paragraph or heading becomes a link to a new page titled with its text. Pressed again
/// before the page is in, nothing more is asked.
pub fn line_into_page(
    names: &Names,
    name: &Str,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    if !on_line(names, state) {
        return Ok(false);
    }
    let from = state.selection().from_pos();
    let start = from.before(from.depth())?;
    let here =
        |page: &Pending| matches!(page.place, Place::Line { start: own, .. } if own == start);
    if pages(state).pending.iter().any(here) {
        return Ok(true);
    }
    if let Some(dispatch) = dispatch {
        let block = from.parent();
        let to = start + 1 + block.content().size();
        let title = trim(&block.text_content()?).into();
        dispatch(ask(state, name, Place::Line { start, from: start + 1, to }, title))?;
    }
    Ok(true)
}

/// A link to a new page titled `title` at the caret.
pub fn insert_page(
    names: &Names,
    name: &Str,
    title: Str,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    if !on_line(names, state) {
        return Ok(false);
    }
    if let Some(dispatch) = dispatch {
        dispatch(ask(state, name, Place::Caret(state.selection().from()), title))?;
    }
    Ok(true)
}

/// The host's answer to a request: the link where it was asked for.
pub fn respond(
    names: &Names,
    id: &Value,
    value: &Value,
    state: &EditorState,
    dispatch: Dispatch,
) -> Result<bool> {
    let page = pages(state).pending.into_iter().find(|page| id.as_str() == Some(&page.id));
    let Some(page) = page else { return Ok(false) };
    let mut tr = state.tr();
    tr.put_meta(KEY.name(), Meta::Any(Arc::new(Change::Remove(page.id))));
    let link = if value.truthy() { Some(state.schema().node_from_json(value)?) } else { None };
    match (link, page.place) {
        (Some(link), Place::Caret(at)) => {
            let selection = state.selection();
            let caret_there = selection.is_empty() && selection.from() == at;
            let after = at + link.node_size() + 1;
            tr.insert(at, Fragment::from(vec![link, state.schema().text(" ", None)?]))?;
            if caret_there {
                caret_at(&mut tr, after)?;
            }
        }
        (Some(link), Place::Line { start: line_start, from, to }) => {
            let line = state.doc().node_at(line_start)?.filter(|line| line.is_textblock());
            if let Some(line) = line {
                let start = line_start + 1;
                let end = start + line.content().size();
                let inside = |pos: i64| (pos >= start && pos <= end).then_some(pos);
                let to = inside(to).unwrap_or(start);
                let from = inside(from).unwrap_or(to).min(to);
                tr.replace_with(from, to, link)?;
                let paragraph = names.node(NodeRole::Paragraph);
                if let Some(paragraph) = paragraph.filter(|own| *own != line.node_type()) {
                    tr.set_node_markup(line_start, Some(paragraph), &NO_ATTRS, None)?;
                }
            }
        }
        (None, _) => {}
    }
    if let Some(dispatch) = dispatch {
        dispatch(tr)?;
    }
    Ok(true)
}
