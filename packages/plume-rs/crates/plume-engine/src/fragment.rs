//! ProseMirror content from a clipboard, which another app or another version may have written, put right
//! for the schema the way a browser's clipboard is read.

use std::collections::HashSet;

use plume_model::{
    ContentMatch, Fragment, Mark, Marks, Node, NodeType, Result, Schema, Slice, Value,
};
use plume_state::{EditorState, Transaction};

use crate::util::missing;

/// A copied slice as prosemirror-view puts it in: a node that is whole goes beside the text it is at
/// the edge of, without splitting off an empty block.
pub fn paste_slice(state: &EditorState, slice: &Slice) -> Result<Transaction> {
    let mut tr = state.tr();
    let whole = slice.open_start == 0 && slice.open_end == 0 && slice.content.child_count() == 1;
    match slice.content.first_child().filter(|_| whole) {
        Some(node) => tr.replace_selection_with(node, false)?,
        None => state.selection().replace(&mut tr, Some(slice))?,
    }
    Ok(tr)
}

/// From a slice's JSON or a list of nodes. None when nothing is left.
pub fn read_fragment(schema: Schema, json: &Value) -> Result<Option<Slice>> {
    let has_content =
        json.as_object().is_some_and(|own| own.iter().any(|(name, _)| name.is("content")));
    let content = if has_content { json.get("content") } else { json };
    let depth = |name: &str| {
        let depth = if has_content { json.get(name).as_int() } else { None };
        depth.filter(|depth| *depth > 0).unwrap_or(0)
    };
    let (mut start, mut end) = (depth("openStart"), depth("openEnd"));
    let mut made: Option<Fragment> = None;
    // Again until it stays: a node that left its parent is no longer as deep as it was cut open for.
    for _ in 0..5 {
        let again = made.as_ref().map(Fragment::to_json);
        let next = nodes_of(schema, again.as_ref().unwrap_or(content), start, end)?;
        let next = Fragment::from_nodes(next);
        start = start.min(openable(next.first_child(), Node::first_child));
        end = end.min(openable(next.last_child(), Node::last_child));
        if made.as_ref() == Some(&next) {
            break;
        }
        made = Some(next);
    }
    let made = made.filter(|made| made.child_count() > 0);
    Ok(made.map(|made| Slice::new(made, start, end)))
}

/// Whether what a change put into the document fits the schema.
pub fn leaves_valid(tr: &Transaction) -> bool {
    let doc = &tr.doc;
    let old: HashSet<usize> = tr.before().children().map(Node::id).collect();
    doc.node_type().valid_content(doc.content())
        && doc.children().all(|child| old.contains(&child.id()) || child.check().is_ok())
}

fn openable<'a>(mut node: Option<&'a Node>, next: fn(&'a Node) -> Option<&'a Node>) -> i64 {
    let mut depth = 0;
    while let Some(at) = node.filter(|at| !at.is_leaf()) {
        depth += 1;
        node = next(at);
    }
    depth
}

fn nodes_of(schema: Schema, json: &Value, open_start: i64, open_end: i64) -> Result<Vec<Node>> {
    let all = json.as_array().unwrap_or_default();
    let mut out = Vec::new();
    for (i, each) in all.iter().enumerate().filter(|(_, each)| each.as_object().is_some()) {
        let start = if i == 0 { open_start } else { 0 };
        let end = if i + 1 == all.len() { open_end } else { 0 };
        out.extend(node_of(schema, each, start, end)?);
    }
    Ok(out)
}

fn node_of(schema: Schema, json: &Value, open_start: i64, open_end: i64) -> Result<Vec<Node>> {
    let marks = marks_of(schema, json.get("marks"));
    let name = json.get("type").as_str();
    if name.is_some_and(|name| name.is("text")) {
        let text = json.get("text").as_str().filter(|text| !text.is_empty());
        let text = text.map(|text| schema.text(text.clone(), Some(&marks)));
        return Ok(text.transpose()?.into_iter().collect());
    }
    let children = nodes_of(schema, json.get("content"), open_start - 1, open_end - 1)?;
    let node_type = name.and_then(|name| schema.node_type_units(name).ok());
    let Some(node_type) = node_type.filter(|own| *own != schema.top_node_type()) else {
        return Ok(children);
    };
    // A container cut open where it holds nothing would stay empty.
    let cut = node_type.is_textblock() || !children.is_empty();
    let made = content_of(node_type, &children, cut && open_start > 0, cut && open_end > 0)?;
    let Some((content, after)) = made else { return Ok(children) };
    let attrs = json.get("attrs");
    let attrs = if attrs.as_object().is_some() { attrs } else { &Value::Null };
    // An attribute it must have may be missing.
    let Ok(node) = node_type.create(attrs, Some(content), Some(&marks)) else {
        return Ok(children);
    };
    Ok([node].into_iter().chain(after).collect())
}

fn marks_of(schema: Schema, json: &Value) -> Marks {
    let mut set = Marks::none();
    for each in json.as_array().unwrap_or_default() {
        let mark_type = each.get("type").as_str().and_then(|name| schema.mark_type_units(name));
        let attrs = each.get("attrs");
        let attrs = if attrs.as_object().is_some() { attrs } else { &Value::Null };
        if let Some(Ok(mark)) = mark_type.map(|own| own.create(attrs)) {
            set = Mark::add_to_set(&mark, &set);
        }
    }
    set
}

/// Every place in a type's content that something can go on from.
fn places_in(node_type: NodeType) -> Vec<ContentMatch> {
    let mut found = vec![node_type.content_match()];
    let mut at = 0;
    while at < found.len() {
        for edge in found[at].edges() {
            if !found.contains(&edge.next) {
                found.push(edge.next);
            }
        }
        at += 1;
    }
    found
}

/// What is being put in a node's content, one child after the other.
struct Placing {
    state: ContentMatch,
    placed: Vec<Node>,
    /// The wrappers the last child needed, which the next one goes into if it can.
    within: Option<NodeType>,
}

impl Placing {
    fn place(&mut self, child: &Node) -> Result<bool> {
        let last = self.placed.last().filter(|last| Some(last.node_type()) == self.within);
        if let Some(last) = last {
            let inside: Vec<Node> = last.children().chain([child]).cloned().collect();
            let joined = content_of(last.node_type(), &inside, false, false)?;
            let joined = joined.filter(|(_, after)| after.is_empty());
            if let Some((content, _)) = joined
                && self.state.match_type(child.node_type()).is_none()
            {
                let joined = last.copy(content);
                self.placed.pop();
                self.placed.push(joined);
                return Ok(true);
            }
        }
        let before = match self.state.match_type(child.node_type()) {
            Some(_) => Some(Fragment::empty()),
            None => self.state.fill_before(&child.clone().into(), false, 0)?,
        };
        if let Some(before) = before {
            let after = self.state.match_all(&before);
            let after = after.and_then(|state| state.match_type(child.node_type()));
            self.state = after.ok_or_else(|| missing("a place for a node"))?;
            self.placed.extend(before.children().chain([child]).cloned());
            self.within = None;
            return Ok(true);
        }
        let wrappers = self.state.find_wrapping(child.node_type()).unwrap_or_default();
        let Some(outer) = wrappers.first() else { return Ok(false) };
        let mut wrapped = child.clone();
        for wrapper in wrappers.iter().rev() {
            let content = content_of(*wrapper, std::slice::from_ref(&wrapped), false, false)?;
            let content = content.map_or_else(|| wrapped.into(), |(content, _)| content);
            wrapped = wrapper.create(&Value::Null, Some(content), None)?;
        }
        self.placed.push(wrapped);
        self.state = self.state.match_type(*outer).ok_or_else(|| missing("a place for a node"))?;
        self.within = Some(*outer);
        Ok(true)
    }
}

/// `children` as the content of a node of the type, and those that go after it: as they are when they
/// fit, where an open side may be cut off anywhere; none when they cannot be made to.
fn content_of(
    node_type: NodeType,
    children: &[Node],
    open_start: bool,
    open_end: bool,
) -> Result<Option<(Fragment, Vec<Node>)>> {
    let marked = children.iter().map(|child| child.mark(node_type.allowed_marks(child.marks())));
    let marked: Vec<Node> = marked.collect();
    let own: Fragment = marked.clone().into();
    let start = node_type.content_match();
    let places = if open_start { places_in(node_type) } else { vec![start] };
    for place in places {
        if place.match_all(&own).is_some_and(|end| open_end || end.valid_end()) {
            return Ok(Some((own, Vec::new())));
        }
    }
    let mut placing = Placing { state: start, placed: Vec::new(), within: None };
    let mut count = 0;
    while count < marked.len() && placing.place(&marked[count])? {
        count += 1;
    }
    let rest = match open_end {
        true => Some(Fragment::empty()),
        false => placing.state.fill_before(&Fragment::empty(), true, 0)?,
    };
    let Some(rest) = rest else { return Ok(None) };
    let mut placed = placing.placed;
    placed.extend(rest.children().cloned());
    let after = as_blocks(node_type.schema(), &children[count..])?;
    Ok(Some((placed.into(), after)))
}

/// What goes after a block: text and what else is in lines, in a line of its own.
fn as_blocks(schema: Schema, nodes: &[Node]) -> Result<Vec<Node>> {
    let line = schema.top_node_type().content_match().default_type();
    let line = line.filter(|line| line.is_textblock());
    let mut out = Vec::new();
    for run in nodes.chunk_by(|a, b| a.is_inline() && b.is_inline()) {
        if !run[0].is_inline() {
            out.extend_from_slice(run);
        } else if let Some(line) = line {
            out.push(line.create(&Value::Null, Some(run.to_vec().into()), None)?);
        }
    }
    Ok(out)
}
