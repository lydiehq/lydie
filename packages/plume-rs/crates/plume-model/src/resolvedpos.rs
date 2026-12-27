use crate::error::{Error, Result};
use crate::mark::Marks;
use crate::node::Node;

#[derive(Clone)]
struct Level {
    node: Node,
    index: usize,
    /// Where the child at `index` starts.
    offset: i64,
}

/// A position with what is around it. A negative depth counts up from the position's own.
#[derive(Clone)]
pub struct ResolvedPos {
    pos: i64,
    path: Vec<Level>,
    parent_offset: i64,
}

impl ResolvedPos {
    pub(crate) fn resolve(doc: &Node, pos: i64) -> Result<ResolvedPos> {
        if !(pos >= 0 && pos <= doc.content().size()) {
            return Err(Error::range(format!("Position {pos} out of range")));
        }
        let mut path = Vec::new();
        let mut start = 0;
        let mut parent_offset = pos;
        let mut node = doc;
        loop {
            let (index, offset) = node.content().find_index(parent_offset)?;
            let rem = parent_offset - offset;
            path.push(Level { node: node.clone(), index, offset: start + offset });
            if rem == 0 {
                break;
            }
            node = node.child(index)?;
            if node.is_text() {
                break;
            }
            parent_offset = rem - 1;
            start += offset + 1;
        }
        Ok(ResolvedPos { pos, path, parent_offset })
    }

    pub fn pos(&self) -> i64 {
        self.pos
    }

    pub fn depth(&self) -> i64 {
        self.path.len() as i64 - 1
    }

    pub fn parent_offset(&self) -> i64 {
        self.parent_offset
    }

    fn resolve_depth(&self, depth: i64) -> i64 {
        if depth < 0 { self.depth() + depth } else { depth }
    }

    fn level(&self, depth: i64) -> Result<&Level> {
        let level = usize::try_from(self.resolve_depth(depth)).ok();
        level.and_then(|depth| self.path.get(depth)).ok_or_else(|| Error::missing("a level"))
    }

    fn last(&self) -> &Level {
        &self.path[self.path.len() - 1]
    }

    pub fn parent(&self) -> &Node {
        &self.last().node
    }

    pub fn doc(&self) -> &Node {
        &self.path[0].node
    }

    pub fn node(&self, depth: i64) -> Result<&Node> {
        Ok(&self.level(depth)?.node)
    }

    pub fn index(&self, depth: i64) -> Result<usize> {
        Ok(self.level(depth)?.index)
    }

    /// The index at the position's own depth.
    pub fn parent_index(&self) -> usize {
        self.last().index
    }

    pub fn index_after(&self, depth: i64) -> Result<usize> {
        let depth = self.resolve_depth(depth);
        let between = depth == self.depth() && self.text_offset() == 0;
        Ok(self.index(depth)? + usize::from(!between))
    }

    pub fn start(&self, depth: i64) -> Result<i64> {
        let depth = self.resolve_depth(depth);
        if depth == 0 { Ok(0) } else { Ok(self.level_above(depth)?.offset + 1) }
    }

    fn level_above(&self, depth: i64) -> Result<&Level> {
        let above = usize::try_from(depth - 1).ok();
        above.and_then(|depth| self.path.get(depth)).ok_or_else(|| Error::missing("a level"))
    }

    pub fn end(&self, depth: i64) -> Result<i64> {
        Ok(self.start(depth)? + self.node(depth)?.content().size())
    }

    pub fn before(&self, depth: i64) -> Result<i64> {
        let depth = self.resolve_depth(depth);
        if depth == 0 {
            return Err(Error::range("There is no position before the top-level node"));
        }
        if depth == self.depth() + 1 { Ok(self.pos) } else { Ok(self.level_above(depth)?.offset) }
    }

    pub fn after(&self, depth: i64) -> Result<i64> {
        let depth = self.resolve_depth(depth);
        if depth == 0 {
            return Err(Error::range("There is no position after the top-level node"));
        }
        if depth == self.depth() + 1 {
            return Ok(self.pos);
        }
        Ok(self.level_above(depth)?.offset + self.node(depth)?.node_size())
    }

    pub fn text_offset(&self) -> i64 {
        self.pos - self.last().offset
    }

    pub fn node_after(&self) -> Result<Option<Node>> {
        let Level { node: parent, index, .. } = self.last();
        if *index == parent.child_count() {
            return Ok(None);
        }
        let child = parent.child(*index)?;
        match self.text_offset() {
            0 => Ok(Some(child.clone())),
            offset => child.cut(offset, child.node_size()).map(Some),
        }
    }

    pub fn node_before(&self) -> Result<Option<Node>> {
        let Level { node: parent, index, .. } = self.last();
        let offset = self.text_offset();
        if offset != 0 {
            return parent.child(*index)?.cut(0, offset).map(Some);
        }
        if *index == 0 { Ok(None) } else { Ok(Some(parent.child(index - 1)?.clone())) }
    }

    pub fn pos_at_index(&self, index: usize, depth: i64) -> Result<i64> {
        let depth = self.resolve_depth(depth);
        let node = self.node(depth)?;
        let mut pos = self.start(depth)?;
        for i in 0..index {
            pos += node.child(i)?.node_size();
        }
        Ok(pos)
    }

    pub fn marks(&self) -> Marks {
        let Level { node: parent, index, .. } = self.last();
        if parent.content().size() == 0 {
            return Marks::none();
        }
        let at = |index: usize| parent.maybe_child(index);
        if self.text_offset() != 0 {
            return at(*index).map_or_else(Marks::none, |node| node.marks().clone());
        }
        let before = index.checked_sub(1).and_then(at);
        let (main, other) = match (before, at(*index)) {
            (Some(before), after) => (before, after),
            (None, Some(after)) => (after, None),
            (None, None) => return Marks::none(),
        };
        inclusive_marks(main, other)
    }

    pub fn marks_across(&self, end: &ResolvedPos) -> Option<Marks> {
        let after =
            self.parent().maybe_child(self.parent_index()).filter(|node| node.is_inline())?;
        Some(inclusive_marks(after, end.parent().maybe_child(end.parent_index())))
    }

    pub fn shared_depth(&self, pos: i64) -> i64 {
        let shares = |depth: &i64| {
            let start = self.start(*depth).unwrap_or(i64::MAX);
            start <= pos && self.end(*depth).unwrap_or(i64::MIN) >= pos
        };
        (1..=self.depth()).rev().find(shares).unwrap_or(0)
    }

    pub fn block_range(&self, other: &ResolvedPos) -> Option<NodeRange> {
        self.block_range_where(other, |_| true)
    }

    pub fn block_range_where(
        &self,
        other: &ResolvedPos,
        accept: impl Fn(&Node) -> bool,
    ) -> Option<NodeRange> {
        if other.pos < self.pos {
            // JavaScript forgets the predicate here.
            return other.block_range(self);
        }
        let inside = self.parent().inline_content() || self.pos == other.pos;
        let mut depth = self.depth() - i64::from(inside);
        while depth >= 0 {
            if other.pos <= self.end(depth).ok()? && accept(self.node(depth).ok()?) {
                return Some(NodeRange::new(self.clone(), other.clone(), depth));
            }
            depth -= 1;
        }
        None
    }

    pub fn same_parent(&self, other: &ResolvedPos) -> bool {
        self.pos - self.parent_offset == other.pos - other.parent_offset
    }

    pub fn max<'a>(&'a self, other: &'a ResolvedPos) -> &'a ResolvedPos {
        if other.pos > self.pos { other } else { self }
    }

    pub fn min<'a>(&'a self, other: &'a ResolvedPos) -> &'a ResolvedPos {
        if other.pos < self.pos { other } else { self }
    }

    /// JavaScript's `toString`.
    pub fn debug_text(&self) -> String {
        let levels: Vec<_> = self
            .path
            .windows(2)
            .map(|pair| format!("{}_{}", pair[1].node.node_type().name_str(), pair[0].index))
            .collect();
        format!("{}:{}", levels.join("/"), self.parent_offset)
    }
}

/// The marks of `main`, without those that end here: not inclusive and not on `other`.
fn inclusive_marks(main: &Node, other: Option<&Node>) -> Marks {
    let mut marks = main.marks().clone();
    let mut i = 0;
    while i < marks.len() {
        let mark = marks[i].clone();
        if mark.mark_type().is_non_inclusive()
            && other.is_none_or(|other| !mark.is_in_set(other.marks()))
        {
            marks = mark.remove_from_set(&marks);
        } else {
            i += 1;
        }
    }
    marks
}

/// Neighbouring nodes in one parent.
#[derive(Clone)]
pub struct NodeRange {
    pub from: ResolvedPos,
    pub to: ResolvedPos,
    pub depth: i64,
}

impl NodeRange {
    pub fn new(from: ResolvedPos, to: ResolvedPos, depth: i64) -> NodeRange {
        NodeRange { from, to, depth }
    }

    pub fn start(&self) -> Result<i64> {
        self.from.before(self.depth + 1)
    }

    pub fn end(&self) -> Result<i64> {
        self.to.after(self.depth + 1)
    }

    pub fn parent(&self) -> Result<&Node> {
        self.from.node(self.depth)
    }

    pub fn start_index(&self) -> Result<usize> {
        self.from.index(self.depth)
    }

    pub fn end_index(&self) -> Result<usize> {
        self.to.index_after(self.depth)
    }
}
