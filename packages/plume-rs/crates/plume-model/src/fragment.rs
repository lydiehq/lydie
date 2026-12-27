use std::sync::{Arc, OnceLock};

use crate::diff;
use crate::error::{Error, Result};
use crate::node::{LeafText, Node};
use crate::schema::Schema;
use crate::value::Value;

struct FragmentData {
    content: Vec<Node>,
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
        Fragment(Arc::new(FragmentData { content, size }))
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
                    *last = last.with_joined_text(text);
                }
                _ => joined.push(node.clone()),
            }
        }
        Fragment::new(joined)
    }

    pub fn ptr_eq(&self, other: &Fragment) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }

    pub fn size(&self) -> i64 {
        self.0.size
    }

    pub fn children(&self) -> &[Node] {
        &self.0.content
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

    pub(crate) fn walk(
        &self,
        from: i64,
        to: i64,
        f: &mut Visit,
        node_start: i64,
        parent: Option<&Node>,
    ) -> Result<()> {
        let mut pos = 0;
        let mut i = 0;
        while pos < to {
            let child = self.0.content.get(i).ok_or_else(|| Error::missing("a child node"))?;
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
        let mut content = Vec::with_capacity(self.child_count() + other.child_count());
        content.extend_from_slice(self.children());
        let mut rest = other.children();
        if let (Some(last), Some(first)) = (content.last_mut(), rest.first())
            && last.text().is_some()
            && last.same_markup(first)
            && let Some(text) = first.text()
        {
            *last = last.with_joined_text(text);
            rest = &rest[1..];
        }
        content.extend_from_slice(rest);
        Fragment(Arc::new(FragmentData { content, size: self.size() + other.size() }))
    }

    pub fn cut(&self, from: i64, to: i64) -> Result<Fragment> {
        if from == 0 && to == self.size() {
            return Ok(self.clone());
        }
        let mut result = Vec::new();
        let mut pos = 0;
        let mut i = 0;
        while to > from && pos < to {
            let child = self.0.content.get(i).ok_or_else(|| Error::missing("a child node"))?;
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
                    result.push(child.clone());
                }
            }
            pos = end;
            i += 1;
        }
        Ok(Fragment::new(result))
    }

    pub fn cut_by_index(&self, from: usize, to: usize) -> Fragment {
        if from == to {
            return Fragment::empty();
        }
        if from == 0 && to == self.child_count() {
            return self.clone();
        }
        let to = to.min(self.child_count());
        Fragment::new(self.children().get(from..to).unwrap_or_default().to_vec())
    }

    pub fn replace_child(&self, index: usize, node: Node) -> Result<Fragment> {
        let current = self.maybe_child(index).ok_or_else(|| Error::missing("a child node"))?;
        if current.ptr_eq(&node) {
            return Ok(self.clone());
        }
        let size = self.size() + node.node_size() - current.node_size();
        let mut content = self.0.content.clone();
        content[index] = node;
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
        let mut cur = 0;
        for (i, child) in self.children().iter().enumerate() {
            let end = cur + child.node_size();
            if end == pos {
                return Ok((i + 1, end));
            }
            if end > pos {
                return Ok((i, cur));
            }
            cur = end;
        }
        Err(Error::range(format!("Position {pos} outside of fragment")))
    }

    /// The children's JSON, or null when there are none.
    pub fn to_json(&self) -> Value {
        if self.children().is_empty() {
            return Value::Null;
        }
        Value::array(self.children().iter().map(Node::to_json).collect())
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
        for (i, child) in self.children().iter().enumerate() {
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
        self.children() == other.children()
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
