use std::sync::{Arc, OnceLock};

use crate::children::{self, Builder, Children, Iter};
use crate::content::ContentMatch;
use crate::diff;
use crate::error::{Error, Result};
use crate::mark::Marks;
use crate::node::{LeafText, Node};
use crate::schema::Schema;
use crate::value::Value;

struct FragmentData {
    content: Children,
    size: i64,
}

/// A node's children. Persistent, like a node: a changed fragment is another one.
#[derive(Clone)]
pub struct Fragment(Arc<FragmentData>);

/// What a walk over the nodes calls: the node, its position, its parent and its index there.
/// Returning false leaves out the node's children.
pub(crate) type Visit<'a> = dyn FnMut(&Node, i64, Option<&Node>, usize) -> Result<bool> + 'a;

impl Fragment {
    /// `new Fragment(content)`
    pub fn new(content: Vec<Node>) -> Fragment {
        let size = content.iter().map(Node::node_size).sum();
        Fragment(Arc::new(FragmentData { content: Children::new(content), size }))
    }

    pub(crate) fn build(builder: Builder) -> Fragment {
        let (content, size) = builder.finish();
        Fragment(Arc::new(FragmentData { content, size }))
    }

    pub(crate) fn nodes(&self) -> &Children {
        &self.0.content
    }

    pub fn empty() -> Fragment {
        static EMPTY: OnceLock<Fragment> = OnceLock::new();
        EMPTY.get_or_init(|| Fragment::new(Vec::new())).clone()
    }

    /// `Fragment.fromArray`: neighbouring text with the same marks becomes one node.
    pub fn from_nodes(nodes: Vec<Node>) -> Fragment {
        if nodes.is_empty() {
            return Fragment::empty();
        }
        let joins = |pair: &[Node]| pair[1].is_text() && pair[0].same_markup(&pair[1]);
        if !nodes.windows(2).any(joins) {
            return Fragment::new(nodes);
        }
        let mut joined: Vec<Node> = Vec::with_capacity(nodes.len());
        for (i, node) in nodes.iter().enumerate() {
            match (joined.last_mut(), node.text()) {
                (Some(last), Some(text)) if nodes[i - 1].same_markup(node) => {
                    *last = last.with_joined_text(text).with_marks_of(node);
                }
                _ => joined.push(node.clone()),
            }
        }
        Fragment::new(joined)
    }

    /// Which children gave way to which of another fragment, by node identity: `start` to `old_end`
    /// here to `start` to `new_end` there. None when they are the same nodes.
    pub fn change_to(&self, other: &Fragment) -> Option<(usize, usize, usize)> {
        let (a, b) = (self.nodes(), other.nodes());
        let (mut old_end, mut new_end) = (a.len(), b.len());
        let mut start = children::shared_start(a, b).0;
        let ahead = a.iter_from(start).zip(b.iter_from(start));
        start += ahead.take_while(|(a, b)| a.ptr_eq(b)).count();
        let most = (old_end - start).min(new_end - start);
        let shared = children::shared_end(a, b).0.min(most);
        let behind = a.iter().rev().zip(b.iter().rev()).take(most).skip(shared);
        let same = shared + behind.take_while(|(a, b)| a.ptr_eq(b)).count();
        old_end -= same;
        new_end -= same;
        (start != old_end || start != new_end).then_some((start, old_end, new_end))
    }

    pub fn ptr_eq(&self, other: &Fragment) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }

    pub fn size(&self) -> i64 {
        self.0.size
    }

    pub fn children(&self) -> Iter<'_> {
        self.0.content.iter()
    }

    /// The children from an index on, which costs no more for a high one.
    pub fn children_from(&self, index: usize) -> Iter<'_> {
        self.0.content.iter_from(index)
    }

    pub fn child_count(&self) -> usize {
        self.0.content.len()
    }

    pub fn child(&self, index: usize) -> Result<&Node> {
        self.0.content.get(index).ok_or_else(|| Error::range(format!("Index {index} out of range")))
    }

    pub fn maybe_child(&self, index: usize) -> Option<&Node> {
        self.0.content.get(index)
    }

    pub fn first_child(&self) -> Option<&Node> {
        self.0.content.first()
    }

    pub fn last_child(&self) -> Option<&Node> {
        self.0.content.last()
    }

    /// Where this content leads to from a state of a content expression.
    pub(crate) fn match_from(
        &self,
        state: ContentMatch,
        start: usize,
        end: usize,
    ) -> Result<Option<ContentMatch>> {
        self.0.content.match_from(state, start, end)
    }

    /// The marks that are on children from an index on.
    pub fn marks_from(&self, index: usize) -> impl Iterator<Item = &Marks> {
        self.0.content.marked_from(index).map(Node::marks)
    }

    pub(crate) fn walk(
        &self,
        from: i64,
        to: i64,
        f: &mut Visit,
        node_start: i64,
        parent: Option<&Node>,
    ) -> Result<()> {
        let (mut i, mut pos, mut children) = self.0.content.before(from);
        if pos >= to {
            return Ok(());
        }
        while pos < to {
            let child = children.next().ok_or_else(|| Error::missing("a child node"))?;
            let end = pos + child.node_size();
            if end > from && f(child, node_start + pos, parent, i)? && child.content().size() != 0 {
                let start = pos + 1;
                child.content().walk(
                    (from - start).max(0),
                    child.content().size().min(to - start),
                    f,
                    node_start + start,
                    Some(child),
                )?;
            }
            pos = end;
            i += 1;
        }
        Ok(())
    }

    /// Call `f` for the nodes between two positions. It fails, as JavaScript does, when `to` is
    /// past the end.
    pub fn nodes_between(
        &self,
        from: i64,
        to: i64,
        mut f: impl FnMut(&Node, i64, Option<&Node>, usize) -> bool,
    ) -> Result<()> {
        self.walk(from, to, &mut |node, pos, parent, i| Ok(f(node, pos, parent, i)), 0, None)
    }

    pub fn text_between(
        &self,
        from: i64,
        to: i64,
        block_separator: Option<&[u16]>,
        leaf_text: LeafText,
    ) -> Result<Vec<u16>> {
        let separator = block_separator.unwrap_or_default();
        let mut text = Vec::new();
        let mut first = true;
        let mut visit = |node: &Node, pos: i64, _: Option<&Node>, _: usize| {
            let node_text = match node.text() {
                Some(own) => own.slice(from.max(pos) - pos, to - pos).to_vec(),
                None if node.is_text() => return Err(Error::missing("a text")),
                None if !node.is_leaf() => Vec::new(),
                None => leaf_text.of(node),
            };
            if node.is_block()
                && ((node.is_leaf() && !node_text.is_empty()) || node.is_textblock())
                && !separator.is_empty()
            {
                if first {
                    first = false;
                } else {
                    text.extend_from_slice(separator);
                }
            }
            text.extend(node_text);
            Ok(true)
        };
        self.walk(from, to, &mut visit, 0, None)?;
        Ok(text)
    }

    pub fn append(&self, other: &Fragment) -> Fragment {
        if other.size() == 0 {
            return self.clone();
        }
        if self.size() == 0 {
            return other.clone();
        }
        let mut content = Builder::default();
        let mut start = 0;
        if let (Some(last), Some(first)) = (self.last_child(), other.first_child())
            && last.text().is_some()
            && last.same_markup(first)
            && let Some(text) = first.text()
        {
            content.extend(self.nodes(), 0, self.child_count() - 1);
            content.push(last.with_joined_text(text));
            start = 1;
        } else {
            content.extend(self.nodes(), 0, self.child_count());
        }
        content.extend(other.nodes(), start, other.child_count());
        Fragment::build(content)
    }

    pub fn cut(&self, from: i64, to: i64) -> Result<Fragment> {
        if from == 0 && to == self.size() {
            return Ok(self.clone());
        }
        let mut result = Builder::default();
        let (mut i, mut pos, mut children) = self.0.content.before(from);
        while to > from && pos < to {
            let child = children.next().ok_or_else(|| Error::missing("a child node"))?;
            let end = pos + child.node_size();
            if end > from {
                if pos < from || end > to {
                    let (start, stop) = if let Some(text) = child.text() {
                        ((from - pos).max(0), (text.len() as i64).min(to - pos))
                    } else {
                        ((from - pos - 1).max(0), child.content().size().min(to - pos - 1))
                    };
                    result.push(child.cut(start, stop)?);
                } else {
                    // All children that are whole, with the chunks they are in.
                    let (whole, whole_end) = self.whole(to)?;
                    result.extend(self.nodes(), i, whole);
                    children = self.children_from(whole);
                    (i, pos) = (whole, whole_end);
                    continue;
                }
            }
            pos = end;
            i += 1;
        }
        Ok(Fragment::build(result))
    }

    /// The number of children that end at or before `to`, and where they end.
    fn whole(&self, to: i64) -> Result<(usize, i64)> {
        if to >= self.size() {
            return Ok((self.child_count(), self.size()));
        }
        self.find_index(to)
    }

    pub fn cut_by_index(&self, from: usize, to: usize) -> Fragment {
        if from == to {
            return Fragment::empty();
        }
        if from == 0 && to == self.child_count() {
            return self.clone();
        }
        let mut result = Builder::default();
        result.extend(self.nodes(), from, to.min(self.child_count()));
        Fragment::build(result)
    }

    pub fn replace_child(&self, index: usize, node: Node) -> Result<Fragment> {
        let current = self.maybe_child(index).ok_or_else(|| Error::missing("a child node"))?;
        if current.ptr_eq(&node) {
            return Ok(self.clone());
        }
        let size = self.size() + node.node_size() - current.node_size();
        let content = self.0.content.with(index, node);
        Ok(Fragment(Arc::new(FragmentData { content, size })))
    }

    pub fn find_diff_start(&self, other: &Fragment) -> Result<Option<i64>> {
        diff::find_diff_start(self, other, 0)
    }

    pub fn find_diff_end(&self, other: &Fragment) -> Result<Option<(i64, i64)>> {
        diff::find_diff_end(self, other, self.size(), other.size())
    }

    /// The index of the child a position is in or before, and where that child starts.
    pub fn find_index(&self, pos: i64) -> Result<(usize, i64)> {
        if pos == 0 {
            return Ok((0, pos));
        }
        if pos == self.size() {
            return Ok((self.child_count(), pos));
        }
        if pos > self.size() || pos < 0 {
            return Err(Error::range(format!("Position {pos} outside of fragment")));
        }
        let (mut i, mut cur, children) = self.0.content.before(pos);
        if cur == pos {
            return Ok((i, pos));
        }
        for child in children {
            let end = cur + child.node_size();
            if end == pos {
                return Ok((i + 1, end));
            }
            if end > pos {
                return Ok((i, cur));
            }
            cur = end;
            i += 1;
        }
        Err(Error::range(format!("Position {pos} outside of fragment")))
    }

    /// Where the child at an index starts, which is the end for the count of children.
    pub fn offset_of(&self, index: usize) -> Result<i64> {
        if index > self.child_count() {
            return Err(Error::range(format!("Index {} out of range", self.child_count())));
        }
        Ok(self.children().take(index).map(Node::node_size).sum())
    }

    /// The children's JSON, or null when there are none.
    pub fn to_json(&self) -> Value {
        if self.child_count() == 0 {
            return Value::Null;
        }
        Value::array(self.children().map(Node::to_json).collect())
    }

    pub fn from_json(schema: Schema, json: &Value) -> Result<Fragment> {
        if !json.truthy() {
            return Ok(Fragment::empty());
        }
        let Some(items) = json.as_array() else {
            return Err(Error::range("Invalid input for Fragment.fromJSON"));
        };
        let nodes = items.iter().map(|node| Node::from_json(schema, node));
        Ok(Fragment::from_nodes(nodes.collect::<Result<_>>()?))
    }

    pub(crate) fn write_debug(&self, out: &mut Vec<u16>) {
        for (i, child) in self.children().enumerate() {
            if i > 0 {
                out.extend(", ".encode_utf16());
            }
            child.write_debug(out);
        }
    }

    /// JavaScript's `toString`.
    pub fn debug_text(&self) -> Vec<u16> {
        let mut out = vec![u16::from(b'<')];
        self.write_debug(&mut out);
        out.push(u16::from(b'>'));
        out
    }
}

impl PartialEq for Fragment {
    fn eq(&self, other: &Fragment) -> bool {
        if self.child_count() != other.child_count() {
            return false;
        }
        let (same, _) = children::shared_start(self.nodes(), other.nodes());
        self.children_from(same).eq(other.children_from(same))
    }
}

impl From<Node> for Fragment {
    fn from(node: Node) -> Fragment {
        Fragment::new(vec![node])
    }
}

impl From<Vec<Node>> for Fragment {
    fn from(nodes: Vec<Node>) -> Fragment {
        Fragment::from_nodes(nodes)
    }
}

impl std::fmt::Debug for Fragment {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&String::from_utf16_lossy(&self.debug_text()))
    }
}
