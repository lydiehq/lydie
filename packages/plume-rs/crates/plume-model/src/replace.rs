use std::fmt;

use crate::error::{Error, ErrorKind, Result};
use crate::fragment::Fragment;
use crate::node::Node;
use crate::resolvedpos::ResolvedPos;
use crate::schema::Schema;
use crate::value::Value;

fn replace_error(message: impl Into<String>) -> Error {
    Error::new(ErrorKind::Replace, message)
}

/// A piece of a document, with the depth to which its nodes are open on both sides.
#[derive(Clone)]
pub struct Slice {
    pub content: Fragment,
    pub open_start: i64,
    pub open_end: i64,
}

impl Slice {
    pub fn new(content: Fragment, open_start: i64, open_end: i64) -> Slice {
        Slice { content, open_start, open_end }
    }

    pub fn empty() -> Slice {
        Slice::new(Fragment::empty(), 0, 0)
    }

    /// Less than zero when more is open than there is content, as in JavaScript.
    pub fn size(&self) -> i64 {
        self.content.size() - self.open_start - self.open_end
    }

    pub fn insert_at(&self, pos: i64, fragment: &Fragment) -> Result<Option<Slice>> {
        let content = insert_into(
            &self.content,
            pos + self.open_start,
            fragment,
            self.open_start + 1,
            self.open_end + 1,
            None,
        )?;
        Ok(content.map(|content| Slice::new(content, self.open_start, self.open_end)))
    }

    pub fn remove_between(&self, from: i64, to: i64) -> Result<Slice> {
        let content = remove_range(&self.content, from + self.open_start, to + self.open_start)?;
        Ok(Slice::new(content, self.open_start, self.open_end))
    }

    pub fn to_json(&self) -> Value {
        if self.content.size() == 0 {
            return Value::Null;
        }
        let open = |depth: i64| if depth > 0 { depth.into() } else { Value::Undefined };
        Value::object([
            ("content", self.content.to_json()),
            ("openStart", open(self.open_start)),
            ("openEnd", open(self.open_end)),
        ])
    }

    pub fn from_json(schema: Schema, json: &Value) -> Result<Slice> {
        if !json.truthy() {
            return Ok(Slice::empty());
        }
        let open = |name| match json.get(name) {
            value if value.truthy() => value.expect_int("Slice.fromJSON"),
            _ => Ok(0),
        };
        let (open_start, open_end) = (open("openStart")?, open("openEnd")?);
        Ok(Slice::new(Fragment::from_json(schema, json.get("content"))?, open_start, open_end))
    }

    pub fn max_open(fragment: Fragment, open_isolating: bool) -> Slice {
        fn depth<'a>(
            mut node: Option<&'a Node>,
            open_isolating: bool,
            next: fn(&'a Node) -> Option<&'a Node>,
        ) -> i64 {
            let mut open = 0;
            while let Some(at) = node
                && !at.is_leaf()
                && (open_isolating || !at.node_type().is_isolating())
            {
                open += 1;
                node = next(at);
            }
            open
        }
        let start = depth(fragment.first_child(), open_isolating, Node::first_child);
        let end = depth(fragment.last_child(), open_isolating, Node::last_child);
        Slice::new(fragment, start, end)
    }
}

impl PartialEq for Slice {
    fn eq(&self, other: &Slice) -> bool {
        self.content == other.content
            && self.open_start == other.open_start
            && self.open_end == other.open_end
    }
}

impl fmt::Debug for Slice {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:?}({},{})", self.content, self.open_start, self.open_end)
    }
}

fn missing_child() -> Error {
    Error::missing("a child node")
}

fn remove_range(content: &Fragment, from: i64, to: i64) -> Result<Fragment> {
    let (index, offset) = content.find_index(from)?;
    let child = content.maybe_child(index);
    let (index_to, offset_to) = content.find_index(to)?;
    if offset == from || child.ok_or_else(missing_child)?.is_text() {
        if offset_to != to && !content.child(index_to)?.is_text() {
            return Err(Error::range("Removing non-flat range"));
        }
        return Ok(content.cut(0, from)?.append(&content.cut(to, content.size())?));
    }
    if index != index_to {
        return Err(Error::range("Removing non-flat range"));
    }
    let child = child.ok_or_else(missing_child)?;
    let inner = remove_range(child.content(), from - offset - 1, to - offset - 1)?;
    content.replace_child(index, child.copy(inner))
}

fn insert_into(
    content: &Fragment,
    dist: i64,
    insert: &Fragment,
    open_start: i64,
    open_end: i64,
    parent: Option<&Node>,
) -> Result<Option<Fragment>> {
    let (index, offset) = content.find_index(dist)?;
    let child = content.maybe_child(index);
    if offset == dist || child.ok_or_else(missing_child)?.is_text() {
        if let Some(parent) = parent
            && open_start <= 0
            && open_end <= 0
            && !parent.can_replace(index, index, insert)?
        {
            return Ok(None);
        }
        let start = content.cut(0, dist)?.append(insert);
        return Ok(Some(start.append(&content.cut(dist, content.size())?)));
    }
    let child = child.ok_or_else(missing_child)?;
    let inner = insert_into(
        child.content(),
        dist - offset - 1,
        insert,
        if index == 0 { open_start - 1 } else { 0 },
        if index == content.child_count() - 1 { open_end - 1 } else { 0 },
        Some(child),
    )?;
    inner.map(|inner| content.replace_child(index, child.copy(inner))).transpose()
}

pub fn replace(from: &ResolvedPos, to: &ResolvedPos, slice: &Slice) -> Result<Node> {
    if slice.open_start > from.depth() {
        return Err(replace_error("Inserted content deeper than insertion position"));
    }
    if from.depth() - slice.open_start != to.depth() - slice.open_end {
        return Err(replace_error("Inconsistent open depths"));
    }
    replace_outer(from, to, slice, 0)
}

fn replace_outer(from: &ResolvedPos, to: &ResolvedPos, slice: &Slice, depth: i64) -> Result<Node> {
    let index = from.index(depth)?;
    let node = from.node(depth)?;
    if index == to.index(depth)? && depth < from.depth() - slice.open_start {
        let inner = replace_outer(from, to, slice, depth + 1)?;
        Ok(node.copy(node.content().replace_child(index, inner)?))
    } else if slice.content.size() == 0 {
        close(node, replace_two_way(from, to, depth)?)
    } else if slice.open_start == 0
        && slice.open_end == 0
        && from.depth() == depth
        && to.depth() == depth
    {
        let parent = from.parent();
        let content = parent.content();
        let start = content.cut(0, from.parent_offset())?.append(&slice.content);
        close(parent, start.append(&content.cut(to.parent_offset(), content.size())?))
    } else {
        let (start, end) = prepare_slice_for_replace(slice, from)?;
        close(node, replace_three_way(from, &start, &end, to, depth)?)
    }
}

fn check_join(main: &Node, sub: &Node) -> Result<()> {
    if sub.node_type().compatible_content(main.node_type()) {
        return Ok(());
    }
    let (sub, main) = (sub.node_type().name_str(), main.node_type().name_str());
    Err(replace_error(format!("Cannot join {sub} onto {main}")))
}

fn joinable<'a>(before: &'a ResolvedPos, after: &ResolvedPos, depth: i64) -> Result<&'a Node> {
    let node = before.node(depth)?;
    check_join(node, after.node(depth)?)?;
    Ok(node)
}

fn add_node(child: &Node, target: &mut Vec<Node>) -> Result<()> {
    if let Some(last) = target.last_mut()
        && child.is_text()
        && child.same_markup(last)
    {
        let both = child.text().filter(|_| last.text().is_some());
        *last = last.with_joined_text(both.ok_or_else(|| Error::missing("a text"))?);
    } else {
        target.push(child.clone());
    }
    Ok(())
}

fn add_range(
    start: Option<&ResolvedPos>,
    end: Option<&ResolvedPos>,
    depth: i64,
    target: &mut Vec<Node>,
) -> Result<()> {
    let node = end.or(start).ok_or_else(missing_child)?.node(depth)?;
    let mut start_index = 0;
    let end_index = end.map_or(Ok(node.child_count()), |end| end.index(depth))?;
    if let Some(start) = start {
        start_index = start.index(depth)?;
        if start.depth() > depth {
            start_index += 1;
        } else if start.text_offset() != 0 {
            add_node(&start.node_after()?.ok_or_else(missing_child)?, target)?;
            start_index += 1;
        }
    }
    for i in start_index..end_index {
        add_node(node.child(i)?, target)?;
    }
    if let Some(end) = end
        && end.depth() == depth
        && end.text_offset() != 0
    {
        add_node(&end.node_before()?.ok_or_else(missing_child)?, target)?;
    }
    Ok(())
}

fn close(node: &Node, content: Fragment) -> Result<Node> {
    if !node.node_type().valid_content(&content) {
        let name = node.node_type().name_str();
        return Err(replace_error(format!("Invalid content for node {name}")));
    }
    Ok(node.copy(content))
}

fn replace_three_way(
    from: &ResolvedPos,
    start: &ResolvedPos,
    end: &ResolvedPos,
    to: &ResolvedPos,
    depth: i64,
) -> Result<Fragment> {
    let open = |has: bool, before, after| {
        if has { joinable(before, after, depth + 1).map(Some) } else { Ok(None) }
    };
    let open_start = open(from.depth() > depth, from, start)?;
    let open_end = open(to.depth() > depth, end, to)?;

    let mut content = Vec::new();
    add_range(None, Some(from), depth, &mut content)?;
    if let (Some(open_start), Some(open_end)) = (open_start, open_end)
        && start.index(depth)? == end.index(depth)?
    {
        check_join(open_start, open_end)?;
        let inner = replace_three_way(from, start, end, to, depth + 1)?;
        add_node(&close(open_start, inner)?, &mut content)?;
    } else {
        if let Some(open_start) = open_start {
            let inner = replace_two_way(from, start, depth + 1)?;
            add_node(&close(open_start, inner)?, &mut content)?;
        }
        add_range(Some(start), Some(end), depth, &mut content)?;
        if let Some(open_end) = open_end {
            let inner = replace_two_way(end, to, depth + 1)?;
            add_node(&close(open_end, inner)?, &mut content)?;
        }
    }
    add_range(Some(to), None, depth, &mut content)?;
    Ok(Fragment::new(content))
}

fn replace_two_way(from: &ResolvedPos, to: &ResolvedPos, depth: i64) -> Result<Fragment> {
    let mut content = Vec::new();
    add_range(None, Some(from), depth, &mut content)?;
    if from.depth() > depth {
        let node = joinable(from, to, depth + 1)?;
        add_node(&close(node, replace_two_way(from, to, depth + 1)?)?, &mut content)?;
    }
    add_range(Some(to), None, depth, &mut content)?;
    Ok(Fragment::new(content))
}

fn prepare_slice_for_replace(
    slice: &Slice,
    along: &ResolvedPos,
) -> Result<(ResolvedPos, ResolvedPos)> {
    let extra = along.depth() - slice.open_start;
    let mut node = along.node(extra)?.copy(slice.content.clone());
    for i in (0..extra).rev() {
        node = along.node(i)?.copy(Fragment::from(node));
    }
    let end = node.content().size() - slice.open_end - extra;
    Ok((node.resolve(slice.open_start + extra)?, node.resolve(end)?))
}
