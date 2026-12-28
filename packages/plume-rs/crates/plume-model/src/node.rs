use std::fmt;
use std::sync::{Arc, OnceLock};

use crate::children::Iter;
use crate::content::ContentMatch;
use crate::error::{Error, ErrorKind, Result};
use crate::fragment::Fragment;
use crate::json::write_string;
use crate::mark::{Mark, Marks};
use crate::replace::{self, Slice};
use crate::resolvedpos::ResolvedPos;
use crate::schema::{Attrs, MarkType, NodeType, Schema, check_attrs};
use crate::value::{Str, Value, compare_attrs};

struct NodeData {
    node_type: NodeType,
    attrs: Attrs,
    body: Body,
    marks: Marks,
}

/// A text node has no children, and only it has text.
#[derive(Clone)]
enum Body {
    Text(Str),
    Children(Fragment),
}

/// A node of a document. Nodes never change and are shared between documents, so the same node
/// (`ptr_eq`) in two documents is what did not change.
#[derive(Clone)]
pub struct Node(Arc<NodeData>);

/// What stands for a leaf node in `text_between`.
#[derive(Clone, Copy)]
pub enum LeafText<'a> {
    /// The node type's own `leafText`, or nothing.
    Spec,
    Text(&'a [u16]),
    From(&'a dyn Fn(&Node) -> Vec<u16>),
}

impl LeafText<'_> {
    pub(crate) fn of(self, node: &Node) -> Vec<u16> {
        match self {
            LeafText::Text(text) if !text.is_empty() => text.to_vec(),
            LeafText::From(f) => f(node),
            _ => node.node_type().leaf_text().map_or_else(Vec::new, |f| f(node)),
        }
    }
}

impl Node {
    pub(crate) fn new(node_type: NodeType, attrs: Attrs, content: Fragment, marks: Marks) -> Node {
        Node(Arc::new(NodeData { node_type, attrs, body: Body::Children(content), marks }))
    }

    pub(crate) fn new_text(
        node_type: NodeType,
        attrs: Attrs,
        text: Str,
        marks: Marks,
    ) -> Result<Node> {
        if text.is_empty() {
            return Err(Error::range("Empty text nodes are not allowed"));
        }
        Ok(Node(Arc::new(NodeData { node_type, attrs, body: Body::Text(text), marks })))
    }

    pub fn ptr_eq(&self, other: &Node) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }

    /// The node's address: equal for two nodes only while both live and are the same one.
    pub fn id(&self) -> usize {
        Arc::as_ptr(&self.0) as usize
    }

    pub fn node_type(&self) -> NodeType {
        self.0.node_type
    }

    pub fn attrs(&self) -> &Attrs {
        &self.0.attrs
    }

    pub fn attr(&self, name: &str) -> Value {
        self.0
            .attrs
            .iter()
            .find(|(key, _)| key.is(name))
            .map(|(_, v)| v.clone())
            .unwrap_or_default()
    }

    pub fn content(&self) -> &Fragment {
        static EMPTY: OnceLock<Fragment> = OnceLock::new();
        match &self.0.body {
            Body::Children(content) => content,
            Body::Text(_) => EMPTY.get_or_init(Fragment::empty),
        }
    }

    pub fn marks(&self) -> &Marks {
        &self.0.marks
    }

    pub fn text(&self) -> Option<&Str> {
        if let Body::Text(text) = &self.0.body { Some(text) } else { None }
    }

    pub fn node_size(&self) -> i64 {
        match self.text() {
            Some(text) => text.len() as i64,
            None if self.is_leaf() => 1,
            None => 2 + self.content().size(),
        }
    }

    pub fn child_count(&self) -> usize {
        self.content().child_count()
    }

    pub fn child(&self, index: usize) -> Result<&Node> {
        self.content().child(index)
    }

    pub fn maybe_child(&self, index: usize) -> Option<&Node> {
        self.content().maybe_child(index)
    }

    pub fn children(&self) -> Iter<'_> {
        self.content().children()
    }

    pub fn first_child(&self) -> Option<&Node> {
        self.content().first_child()
    }

    pub fn last_child(&self) -> Option<&Node> {
        self.content().last_child()
    }

    pub fn nodes_between(
        &self,
        from: i64,
        to: i64,
        mut f: impl FnMut(&Node, i64, Option<&Node>, usize) -> bool,
    ) -> Result<()> {
        self.try_nodes_between(from, to, |node, pos, parent, i| Ok(f(node, pos, parent, i)))
    }

    /// `nodes_between` with a function that can fail, which ends the walk.
    pub fn try_nodes_between(
        &self,
        from: i64,
        to: i64,
        mut f: impl FnMut(&Node, i64, Option<&Node>, usize) -> Result<bool>,
    ) -> Result<()> {
        self.content().walk(from, to, &mut f, 0, Some(self))
    }

    pub fn descendants(&self, f: impl FnMut(&Node, i64, Option<&Node>, usize) -> bool) {
        let walked = self.nodes_between(0, self.content().size(), f);
        debug_assert!(walked.is_ok());
    }

    pub fn text_content(&self) -> Result<Vec<u16>> {
        if let Some(text) = self.text() {
            return Ok(text.to_vec());
        }
        match self.node_type().leaf_text() {
            Some(leaf_text) if self.is_leaf() => Ok(leaf_text(self)),
            _ => self.text_between(0, self.content().size(), None, LeafText::Spec),
        }
    }

    pub fn text_between(
        &self,
        from: i64,
        to: i64,
        block_separator: Option<&[u16]>,
        leaf_text: LeafText,
    ) -> Result<Vec<u16>> {
        match self.text() {
            Some(text) => Ok(text.slice(from, to).to_vec()),
            None => self.content().text_between(from, to, block_separator, leaf_text),
        }
    }

    pub fn same_markup(&self, other: &Node) -> bool {
        self.node_type() == other.node_type()
            && compare_attrs(self.attrs(), other.attrs())
            && self.marks().same_set(other.marks())
    }

    /// Null attributes stand for the type's defaults, null marks for none.
    pub fn has_markup(&self, node_type: NodeType, attrs: &Value, marks: Option<&Marks>) -> bool {
        self.node_type() == node_type
            && match node_type.default_attrs() {
                _ if attrs.truthy() => {
                    attrs.as_object().is_some_and(|attrs| compare_attrs(self.attrs(), attrs))
                }
                Some(defaults) => compare_attrs(self.attrs(), defaults),
                None => self.attrs().is_empty(),
            }
            && self.marks().same_set(marks.unwrap_or(&Marks::none()))
    }

    pub fn copy(&self, content: Fragment) -> Node {
        if content.ptr_eq(self.content()) {
            return self.clone();
        }
        Node::new(self.node_type(), self.attrs().clone(), content, self.marks().clone())
    }

    pub fn mark(&self, marks: Marks) -> Node {
        if marks.ptr_eq(self.marks()) {
            return self.clone();
        }
        Node(Arc::new(NodeData {
            node_type: self.node_type(),
            attrs: self.attrs().clone(),
            body: self.0.body.clone(),
            marks,
        }))
    }

    pub(crate) fn with_text(&self, text: Str) -> Result<Node> {
        if self.text() == Some(&text) {
            return Ok(self.clone());
        }
        Node::new_text(self.node_type(), self.attrs().clone(), text, self.marks().clone())
    }

    pub(crate) fn with_marks_of(mut self, other: &Node) -> Node {
        if let Some(own) = Arc::get_mut(&mut self.0) {
            own.attrs = other.attrs().clone();
            own.marks = other.marks().clone();
        }
        self
    }

    pub(crate) fn with_joined_text(&self, more: &Str) -> Node {
        let mut text = self.text().map_or_else(Vec::new, |text| text.to_vec());
        text.extend_from_slice(more);
        Node(Arc::new(NodeData {
            node_type: self.node_type(),
            attrs: self.attrs().clone(),
            body: Body::Text(text.into()),
            marks: self.marks().clone(),
        }))
    }

    pub fn cut(&self, from: i64, to: i64) -> Result<Node> {
        if let Some(text) = self.text() {
            if from == 0 && to == text.len() as i64 {
                return Ok(self.clone());
            }
            return self.with_text(text.slice(from, to));
        }
        if from == 0 && to == self.content().size() {
            return Ok(self.clone());
        }
        Ok(self.copy(self.content().cut(from, to)?))
    }

    pub fn slice(&self, from: i64, to: i64) -> Result<Slice> {
        self.slice_with(from, to, false)
    }

    pub fn slice_with(&self, from: i64, to: i64, include_parents: bool) -> Result<Slice> {
        if from == to {
            return Ok(Slice::empty());
        }
        let (from, to_pos) = (self.resolve(from)?, self.resolve(to)?);
        let depth = if include_parents { 0 } else { from.shared_depth(to) };
        let start = from.start(depth)?;
        let content = from.node(depth)?.content().cut(from.pos() - start, to_pos.pos() - start)?;
        Ok(Slice::new(content, from.depth() - depth, to_pos.depth() - depth))
    }

    pub fn replace(&self, from: i64, to: i64, slice: &Slice) -> Result<Node> {
        replace::replace(&self.resolve(from)?, &self.resolve(to)?, slice)
    }

    pub fn node_at(&self, mut pos: i64) -> Result<Option<Node>> {
        let mut node = self;
        loop {
            let (index, offset) = node.content().find_index(pos)?;
            let Some(child) = node.maybe_child(index) else { return Ok(None) };
            if offset == pos || child.is_text() {
                return Ok(Some(child.clone()));
            }
            pos -= offset + 1;
            node = child;
        }
    }

    pub fn child_after(&self, pos: i64) -> Result<(Option<Node>, usize, i64)> {
        let (index, offset) = self.content().find_index(pos)?;
        Ok((self.maybe_child(index).cloned(), index, offset))
    }

    pub fn child_before(&self, pos: i64) -> Result<(Option<Node>, usize, i64)> {
        if pos == 0 {
            return Ok((None, 0, 0));
        }
        let (index, offset) = self.content().find_index(pos)?;
        if offset < pos {
            return Ok((Some(self.child(index)?.clone()), index, offset));
        }
        let node = self.child(index - 1)?;
        Ok((Some(node.clone()), index - 1, offset - node.node_size()))
    }

    pub fn resolve(&self, pos: i64) -> Result<ResolvedPos> {
        ResolvedPos::resolve(self, pos)
    }

    pub fn range_has_mark(&self, from: i64, to: i64, mark: &Mark) -> Result<bool> {
        self.range_has(from, to, |marks| mark.is_in_set(marks))
    }

    pub fn range_has_mark_type(&self, from: i64, to: i64, mark_type: MarkType) -> Result<bool> {
        self.range_has(from, to, |marks| mark_type.is_in_set(marks).is_some())
    }

    fn range_has(&self, from: i64, to: i64, test: impl Fn(&Marks) -> bool) -> Result<bool> {
        let mut found = false;
        if to > from {
            self.nodes_between(from, to, |node, _, _, _| {
                if test(node.marks()) {
                    found = true;
                }
                !found
            })?;
        }
        Ok(found)
    }

    pub fn is_block(&self) -> bool {
        self.node_type().is_block()
    }

    pub fn is_textblock(&self) -> bool {
        self.node_type().is_textblock()
    }

    pub fn inline_content(&self) -> bool {
        self.node_type().inline_content()
    }

    pub fn is_inline(&self) -> bool {
        self.node_type().is_inline()
    }

    /// Whether the node is of the text type. The replace fitter can, as in JavaScript, copy a text
    /// node with children, which leaves one of this type without a text.
    pub fn is_text(&self) -> bool {
        self.node_type().is_text()
    }

    pub fn is_leaf(&self) -> bool {
        self.node_type().is_leaf()
    }

    pub fn is_atom(&self) -> bool {
        self.node_type().is_atom()
    }

    pub fn content_match_at(&self, index: usize) -> Result<ContentMatch> {
        let found = self.node_type().content_match().match_fragment(self.content(), 0, index)?;
        found.ok_or_else(|| {
            Error::new(ErrorKind::Other, "Called contentMatchAt on a node with invalid content")
        })
    }

    pub fn can_replace(&self, from: usize, to: usize, replacement: &Fragment) -> Result<bool> {
        self.can_replace_part(from, to, replacement, 0, replacement.child_count())
    }

    pub fn can_replace_part(
        &self,
        from: usize,
        to: usize,
        replacement: &Fragment,
        start: usize,
        end: usize,
    ) -> Result<bool> {
        let one = self.content_match_at(from)?.match_fragment(replacement, start, end)?;
        let two = match one {
            Some(one) => one.match_fragment(self.content(), to, self.child_count())?,
            None => None,
        };
        if !two.is_some_and(ContentMatch::valid_end) {
            return Ok(false);
        }
        let count = end.saturating_sub(start);
        let mut added = replacement.children_from(start).take(count);
        Ok(added.all(|child| self.node_type().allows_marks(child.marks())))
    }

    pub fn can_replace_with(
        &self,
        from: usize,
        to: usize,
        node_type: NodeType,
        marks: Option<&[Mark]>,
    ) -> Result<bool> {
        if marks.is_some_and(|marks| !self.node_type().allows_marks(marks)) {
            return Ok(false);
        }
        let end = match self.content_match_at(from)?.match_type(node_type) {
            Some(start) => start.match_fragment(self.content(), to, self.child_count())?,
            None => None,
        };
        Ok(end.is_some_and(ContentMatch::valid_end))
    }

    pub fn can_append(&self, other: &Node) -> Result<bool> {
        if other.content().size() != 0 {
            self.can_replace(self.child_count(), self.child_count(), other.content())
        } else {
            Ok(self.node_type().compatible_content(other.node_type()))
        }
    }

    pub fn check(&self) -> Result<()> {
        self.node_type().check_content(self.content())?;
        check_attrs(self.node_type().attributes(), self.attrs(), "node", self.node_type().name())?;
        let mut copy = Marks::none();
        for mark in self.marks().iter() {
            let mark_type = mark.mark_type();
            check_attrs(mark_type.attributes(), mark.attrs(), "mark", mark_type.name())?;
            copy = mark.add_to_set(&copy);
        }
        if !copy.same_set(self.marks()) {
            let names: Vec<_> =
                self.marks().iter().map(|mark| mark.mark_type().name_str()).collect();
            return Err(Error::range(format!(
                "Invalid collection of marks for node {}: {}",
                self.node_type().name_str(),
                names.join(",")
            )));
        }
        self.children().try_for_each(Node::check)
    }

    pub fn to_json(&self) -> Value {
        let mut entries = vec![("type".into(), Value::Str(self.node_type().name().clone()))];
        if !self.attrs().is_empty() {
            entries.push(("attrs".into(), Value::Object(self.attrs().clone())));
        }
        if self.content().size() != 0 {
            entries.push(("content".into(), self.content().to_json()));
        }
        if !self.marks().is_empty() {
            entries.push(("marks".into(), self.marks().to_json()));
        }
        if let Some(text) = self.text() {
            entries.push(("text".into(), Value::Str(text.clone())));
        }
        Value::Object(Arc::new(crate::Object::from_entries(entries)))
    }

    pub fn from_json(schema: Schema, json: &Value) -> Result<Node> {
        if !json.truthy() {
            return Err(Error::range("Invalid input for Node.fromJSON"));
        }
        let marks = json.get("marks");
        let marks = if marks.truthy() {
            let Some(marks) = marks.as_array() else {
                return Err(Error::range("Invalid mark data for Node.fromJSON"));
            };
            Some(Marks::from_json(schema, marks)?)
        } else {
            None
        };
        let name = json.get("type").to_js_string();
        if name.is("text") {
            let Some(text) = json.get("text").as_str() else {
                return Err(Error::range("Invalid text node in JSON"));
            };
            return schema.text(text.clone(), marks.as_deref());
        }
        let content = Fragment::from_json(schema, json.get("content"))?;
        schema.node_type_units(&name)?.create(json.get("attrs"), Some(content), marks.as_deref())
    }

    pub(crate) fn write_debug(&self, out: &mut Vec<u16>) {
        if let Some(debug) = self.node_type().debug_fn() {
            return out.extend(debug(self).encode_utf16());
        }
        let named = |out: &mut Vec<u16>, name: &Str| {
            out.extend_from_slice(name);
            out.push(u16::from(b'('));
        };
        for mark in self.marks().iter() {
            named(out, mark.mark_type().name());
        }
        if let Some(text) = self.text() {
            let mut json = Vec::new();
            write_string(text, &mut json);
            out.extend(String::from_utf8_lossy(&json).encode_utf16());
        } else if self.content().size() != 0 {
            named(out, self.node_type().name());
            self.content().write_debug(out);
            out.push(u16::from(b')'));
        } else {
            out.extend_from_slice(self.node_type().name());
        }
        out.extend(self.marks().iter().map(|_| u16::from(b')')));
    }

    /// JavaScript's `toString`.
    pub fn debug_text(&self) -> Vec<u16> {
        let mut out = Vec::new();
        self.write_debug(&mut out);
        out
    }
}

impl PartialEq for Node {
    fn eq(&self, other: &Node) -> bool {
        self.ptr_eq(other)
            || (self.same_markup(other)
                && self.text() == other.text()
                && self.content() == other.content())
    }
}

impl fmt::Debug for Node {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&String::from_utf16_lossy(&self.debug_text()))
    }
}
