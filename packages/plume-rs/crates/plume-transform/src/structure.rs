use plume_model::{Error, Fragment, Mark, Node, NodeRange, NodeType, Result, Slice, Value};

use crate::map::Mappable;
use crate::mark::{clear_incompatible, newlines};
use crate::step::{ReplaceAroundStep, ReplaceStep};
use crate::transform::{BlockAttrs, Transform};

fn can_cut(node: &Node, start: usize, end: usize) -> Result<bool> {
    let empty = Fragment::empty();
    Ok((start == 0 || node.can_replace(start, node.child_count(), &empty)?)
        && (end == node.child_count() || node.can_replace(0, end, &empty)?))
}

pub fn lift_target(range: &NodeRange) -> Result<Option<i64>> {
    let content = range.parent()?.content().cut_by_index(range.start_index()?, range.end_index()?);
    let mut depth = range.depth;
    let (mut content_before, mut content_after) = (0, 0);
    loop {
        let node = range.from.node(depth)?;
        let index = range.from.index(depth)? + content_before;
        let end_index = range.to.index_after(depth)? - content_after;
        if depth < range.depth && node.can_replace(index, end_index, &content)? {
            return Ok(Some(depth));
        }
        if depth == 0 || node.node_type().is_isolating() || !can_cut(node, index, end_index)? {
            return Ok(None);
        }
        if index > 0 {
            content_before = 1;
        }
        if end_index < node.child_count() {
            content_after = 1;
        }
        depth -= 1;
    }
}

pub(crate) fn lift(tr: &mut Transform, range: &NodeRange, target: i64) -> Result<()> {
    let NodeRange { from, to, depth } = range;
    let gap_start = from.before(depth + 1)?;
    let gap_end = to.after(depth + 1)?;
    let (mut start, mut end) = (gap_start, gap_end);

    let (mut before, mut open_start, mut splitting) = (Fragment::empty(), 0, false);
    let mut d = *depth;
    while d > target {
        if splitting || from.index(d)? > 0 {
            splitting = true;
            before = from.node(d)?.copy(before).into();
            open_start += 1;
        } else {
            start -= 1;
        }
        d -= 1;
    }
    let (mut after, mut open_end, mut splitting) = (Fragment::empty(), 0, false);
    let mut d = *depth;
    while d > target {
        if splitting || to.after(d + 1)? < to.end(d)? {
            splitting = true;
            after = to.node(d)?.copy(after).into();
            open_end += 1;
        } else {
            end += 1;
        }
        d -= 1;
    }
    let insert = before.size() - open_start;
    tr.step(ReplaceAroundStep {
        from: start,
        to: end,
        gap_from: gap_start,
        gap_to: gap_end,
        slice: Slice::new(before.append(&after), open_start, open_end),
        insert,
        structure: true,
    })
}

/// A node type with the attributes to make it with; null stands for its defaults.
#[derive(Clone, Debug)]
pub struct Wrapper {
    pub node_type: NodeType,
    pub attrs: Value,
}

impl Wrapper {
    pub fn new(node_type: NodeType) -> Wrapper {
        Wrapper { node_type, attrs: Value::Null }
    }
}

pub fn find_wrapping(
    range: &NodeRange,
    node_type: NodeType,
    attrs: &Value,
) -> Result<Option<Vec<Wrapper>>> {
    find_wrapping_around(range, node_type, attrs, range)
}

/// `find_wrapping` with another range's content to fit into the wrapping.
pub fn find_wrapping_around(
    range: &NodeRange,
    node_type: NodeType,
    attrs: &Value,
    inner_range: &NodeRange,
) -> Result<Option<Vec<Wrapper>>> {
    let Some(around) = find_wrapping_outside(range, node_type)? else { return Ok(None) };
    let Some(inner) = find_wrapping_inside(inner_range, node_type)? else { return Ok(None) };
    let mut wrappers: Vec<Wrapper> = around.into_iter().map(Wrapper::new).collect();
    wrappers.push(Wrapper { node_type, attrs: attrs.clone() });
    wrappers.extend(inner.into_iter().map(Wrapper::new));
    Ok(Some(wrappers))
}

fn find_wrapping_outside(range: &NodeRange, node_type: NodeType) -> Result<Option<Vec<NodeType>>> {
    let (parent, start_index) = (range.parent()?, range.start_index()?);
    let end_index = range.end_index()?;
    let Some(around) = parent.content_match_at(start_index)?.find_wrapping(node_type) else {
        return Ok(None);
    };
    let outer = around.first().copied().unwrap_or(node_type);
    let fits = parent.can_replace_with(start_index, end_index, outer, None)?;
    Ok(fits.then_some(around))
}

fn find_wrapping_inside(range: &NodeRange, node_type: NodeType) -> Result<Option<Vec<NodeType>>> {
    let (parent, start_index) = (range.parent()?, range.start_index()?);
    let inner = parent.child(start_index)?;
    let Some(inside) = node_type.content_match().find_wrapping(inner.node_type()) else {
        return Ok(None);
    };
    let last_type = inside.last().copied().unwrap_or(node_type);
    let content = parent.content();
    let state =
        last_type.content_match().match_fragment(content, start_index, range.end_index()?)?;
    Ok(state.is_some_and(|state| state.valid_end()).then_some(inside))
}

pub(crate) fn wrap(tr: &mut Transform, range: &NodeRange, wrappers: &[Wrapper]) -> Result<()> {
    let mut content = Fragment::empty();
    for Wrapper { node_type, attrs } in wrappers.iter().rev() {
        if content.size() != 0 {
            let state = node_type.content_match().match_all(&content);
            if !state.is_some_and(|state| state.valid_end()) {
                return Err(Error::range(
                    "Wrapper type given to Transform.wrap does not form valid content of its parent wrapper",
                ));
            }
        }
        content = node_type.create(attrs, Some(content), None)?.into();
    }
    let (start, end) = (range.start()?, range.end()?);
    tr.step(ReplaceAroundStep {
        from: start,
        to: end,
        gap_from: start,
        gap_to: end,
        slice: Slice::new(content, 0, 0),
        insert: wrappers.len() as i64,
        structure: true,
    })
}

/// How text changes for a block of another kind: newlines to linebreak nodes, the other way
/// round, or neither.
#[derive(Clone, Copy, PartialEq)]
enum Convert {
    Nothing,
    ToNewlines,
    ToLinebreaks,
}

fn conversion(node_type: NodeType) -> Convert {
    let Some(linebreak) = node_type.schema().linebreak_replacement() else {
        return Convert::Nothing;
    };
    let pre = node_type.whitespace().is("pre");
    let support_linebreak = node_type.content_match().match_type(linebreak).is_some();
    match (pre, support_linebreak) {
        (true, false) => Convert::ToNewlines,
        (false, true) => Convert::ToLinebreaks,
        _ => Convert::Nothing,
    }
}

pub(crate) fn set_block_type(
    tr: &mut Transform,
    from: i64,
    to: i64,
    node_type: NodeType,
    attrs: BlockAttrs,
) -> Result<()> {
    if !node_type.is_textblock() {
        return Err(Error::range("Type given to setBlockType should be a textblock"));
    }
    let map_from = tr.steps.len();
    let doc = tr.doc.clone();
    doc.try_nodes_between(from, to, |node, pos, _, _| {
        let attrs_here = match attrs {
            BlockAttrs::Same(attrs) => attrs.clone(),
            BlockAttrs::From(f) => f(node),
        };
        if !node.is_textblock()
            || node.has_markup(node_type, &attrs_here, None)
            || !can_change_type(&tr.doc, tr.mapping.slice_from(map_from).map(pos, 1), node_type)?
        {
            return Ok(true);
        }
        let convert = conversion(node_type);
        if convert == Convert::ToNewlines {
            replace_linebreaks(tr, node, pos, map_from)?;
        }
        let at = tr.mapping.slice_from(map_from).map(pos, 1);
        clear_incompatible(tr, at, node_type, None, convert == Convert::Nothing)?;
        let mapping = tr.mapping.slice_from(map_from);
        let start = mapping.map(pos, 1);
        let end = mapping.map(pos + node.node_size(), 1);
        let block = node_type.create(&attrs_here, None, Some(node.marks()))?;
        tr.step(ReplaceAroundStep {
            from: start,
            to: end,
            gap_from: start + 1,
            gap_to: end - 1,
            slice: Slice::new(block.into(), 0, 0),
            insert: 1,
            structure: true,
        })?;
        if convert == Convert::ToLinebreaks {
            replace_newlines(tr, node, pos, map_from)?;
        }
        Ok(false)
    })
}

fn replace_newlines(tr: &mut Transform, node: &Node, pos: i64, map_from: usize) -> Result<()> {
    let linebreak = node.node_type().schema().linebreak_replacement();
    let linebreak = linebreak.ok_or_else(|| Error::missing("a linebreak node"))?;
    let mut offset = 0;
    for child in node.children() {
        if let Some(text) = child.text() {
            for (index, _) in newlines(text) {
                let at = pos + 1 + offset + index as i64;
                let start = tr.mapping.slice_from(map_from).map(at, 1);
                tr.replace_with(start, start + 1, linebreak.create(&Value::Null, None, None)?)?;
            }
        }
        offset += child.node_size();
    }
    Ok(())
}

fn replace_linebreaks(tr: &mut Transform, node: &Node, pos: i64, map_from: usize) -> Result<()> {
    let schema = node.node_type().schema();
    let mut offset = 0;
    for child in node.children() {
        if Some(child.node_type()) == schema.linebreak_replacement() {
            let start = tr.mapping.slice_from(map_from).map(pos + 1 + offset, 1);
            tr.replace_with(start, start + 1, schema.text("\n", None)?)?;
        }
        offset += child.node_size();
    }
    Ok(())
}

fn can_change_type(doc: &Node, pos: i64, node_type: NodeType) -> Result<bool> {
    let pos = doc.resolve(pos)?;
    let index = pos.parent_index();
    pos.parent().can_replace_with(index, index + 1, node_type, None)
}

pub(crate) fn set_node_markup(
    tr: &mut Transform,
    pos: i64,
    node_type: Option<NodeType>,
    attrs: &Value,
    marks: Option<&[Mark]>,
) -> Result<()> {
    let node = tr.doc.node_at(pos)?;
    let node = node.ok_or_else(|| Error::range("No node at given position"))?;
    let node_type = node_type.unwrap_or(node.node_type());
    let new_node = node_type.create(attrs, None, Some(marks.unwrap_or(node.marks())))?;
    let end = pos + node.node_size();
    if node.is_leaf() {
        return tr.replace_with(pos, end, new_node);
    }
    if !node_type.valid_content(node.content()) {
        let name = node_type.name_str();
        return Err(Error::range(format!("Invalid content for node type {name}")));
    }
    tr.step(ReplaceAroundStep {
        from: pos,
        to: end,
        gap_from: pos + 1,
        gap_to: end - 1,
        slice: Slice::new(new_node.into(), 0, 0),
        insert: 1,
        structure: true,
    })
}

fn type_after(types_after: Option<&[Option<Wrapper>]>, i: i64) -> Option<&Wrapper> {
    types_after?.get(usize::try_from(i).ok()?)?.as_ref()
}

pub fn can_split(
    doc: &Node,
    pos: i64,
    depth: i64,
    types_after: Option<&[Option<Wrapper>]>,
) -> Result<bool> {
    let pos = doc.resolve(pos)?;
    let base = pos.depth() - depth;
    let (parent, index) = (pos.parent(), pos.parent_index());
    let last = types_after.map_or(0, <[_]>::len) as i64 - 1;
    let inner_type = type_after(types_after, last).map_or(parent.node_type(), |w| w.node_type);
    if base < 0
        || parent.node_type().is_isolating()
        || !parent.can_replace(index, parent.child_count(), &Fragment::empty())?
        || !inner_type.valid_content(&parent.content().cut_by_index(index, parent.child_count()))
    {
        return Ok(false);
    }
    let (mut d, mut i) = (pos.depth() - 1, depth - 2);
    while d > base {
        let (node, index) = (pos.node(d)?, pos.index(d)?);
        if node.node_type().is_isolating() {
            return Ok(false);
        }
        let mut rest = node.content().cut_by_index(index, node.child_count());
        if let Some(Wrapper { node_type, attrs }) = type_after(types_after, i + 1) {
            rest = rest.replace_child(0, node_type.create(attrs, None, None)?)?;
        }
        let after = type_after(types_after, i).map_or(node.node_type(), |w| w.node_type);
        if !node.can_replace(index + 1, node.child_count(), &Fragment::empty())?
            || !after.valid_content(&rest)
        {
            return Ok(false);
        }
        d -= 1;
        i -= 1;
    }
    let index = pos.index_after(base)?;
    let base_type = match type_after(types_after, 0) {
        Some(wrapper) => wrapper.node_type,
        None => pos.node(base + 1)?.node_type(),
    };
    pos.node(base)?.can_replace_with(index, index, base_type, None)
}

pub(crate) fn split(
    tr: &mut Transform,
    pos: i64,
    depth: i64,
    types_after: Option<&[Option<Wrapper>]>,
) -> Result<()> {
    let at = tr.doc.resolve(pos)?;
    let (mut before, mut after) = (Fragment::empty(), Fragment::empty());
    let (mut d, mut i) = (at.depth(), depth - 1);
    while d > at.depth() - depth {
        let node = at.node(d)?;
        before = node.copy(before).into();
        after = match type_after(types_after, i) {
            Some(Wrapper { node_type, attrs }) => node_type.create(attrs, Some(after), None)?,
            None => node.copy(after),
        }
        .into();
        d -= 1;
        i -= 1;
    }
    let slice = Slice::new(before.append(&after), depth, depth);
    tr.step(ReplaceStep::structure(pos, pos, slice))
}

pub fn can_join(doc: &Node, pos: i64) -> Result<bool> {
    let pos = doc.resolve(pos)?;
    let index = pos.parent_index();
    Ok(joinable(pos.node_before()?.as_ref(), pos.node_after()?.as_ref())?
        && pos.parent().can_replace(index, index + 1, &Fragment::empty())?)
}

fn can_append_with_substituted_linebreaks(a: &Node, b: &Node) -> Result<bool> {
    let mut state = a.content_match_at(a.child_count())?;
    let schema = a.node_type().schema();
    for child in b.children() {
        let is_linebreak = Some(child.node_type()) == schema.linebreak_replacement();
        let node_type = if is_linebreak { schema.text_type() } else { child.node_type() };
        match state.match_type(node_type) {
            Some(next) if a.node_type().allows_marks(child.marks()) => state = next,
            _ => return Ok(false),
        }
    }
    Ok(state.valid_end())
}

fn joinable(a: Option<&Node>, b: Option<&Node>) -> Result<bool> {
    match (a, b) {
        (Some(a), Some(b)) if !a.is_leaf() => can_append_with_substituted_linebreaks(a, b),
        _ => Ok(false),
    }
}

/// The nearest position around `pos` where two blocks can be joined, looking back for a negative
/// `dir` and forward for a positive one.
pub fn join_point(doc: &Node, mut pos: i64, dir: i64) -> Result<Option<i64>> {
    let at = doc.resolve(pos)?;
    let mut d = at.depth();
    loop {
        let mut index = at.index(d)?;
        let (before, after) = if d == at.depth() {
            (at.node_before()?, at.node_after()?)
        } else if dir > 0 {
            index += 1;
            (Some(at.node(d + 1)?.clone()), at.node(d)?.maybe_child(index).cloned())
        } else {
            let before = index.checked_sub(1).and_then(|index| at.node(d).ok()?.maybe_child(index));
            (before.cloned(), Some(at.node(d + 1)?.clone()))
        };
        if before.as_ref().is_some_and(|before| !before.is_textblock())
            && joinable(before.as_ref(), after.as_ref())?
            && at.node(d)?.can_replace(index, index + 1, &Fragment::empty())?
        {
            return Ok(Some(pos));
        }
        if d == 0 {
            return Ok(None);
        }
        pos = if dir < 0 { at.before(d)? } else { at.after(d)? };
        d -= 1;
    }
}

pub(crate) fn join(tr: &mut Transform, pos: i64, depth: i64) -> Result<()> {
    let before = tr.doc.resolve(pos - depth)?;
    let before_type = before.parent().node_type();
    let convert =
        if before_type.inline_content() { conversion(before_type) } else { Convert::Nothing };
    let map_from = tr.steps.len();
    if convert == Convert::ToNewlines {
        let after = tr.doc.resolve(pos + depth)?;
        replace_linebreaks(tr, after.parent(), after.before(after.depth())?, map_from)?;
    }
    if before_type.inline_content() {
        let state = before.parent().content_match_at(before.parent_index())?;
        let clear_newlines = convert == Convert::Nothing;
        clear_incompatible(tr, pos + depth - 1, before_type, Some(state), clear_newlines)?;
    }
    let mapping = tr.mapping.slice_from(map_from);
    let start = mapping.map(pos - depth, 1);
    tr.step(ReplaceStep::structure(start, mapping.map(pos + depth, -1), Slice::empty()))?;
    if convert == Convert::ToLinebreaks {
        let full = tr.doc.resolve(start)?;
        let map_from = tr.steps.len();
        replace_newlines(tr, full.parent(), full.before(full.depth())?, map_from)?;
    }
    Ok(())
}

/// A position near `pos` where a node of this type can go: `pos` itself, or before or after the
/// nodes it is at the start or the end of.
pub fn insert_point(doc: &Node, pos: i64, node_type: NodeType) -> Result<Option<i64>> {
    let at = doc.resolve(pos)?;
    let index = at.parent_index();
    if at.parent().can_replace_with(index, index, node_type, None)? {
        return Ok(Some(pos));
    }
    if at.parent_offset() == 0 {
        for d in (0..at.depth()).rev() {
            let index = at.index(d)?;
            if at.node(d)?.can_replace_with(index, index, node_type, None)? {
                return at.before(d + 1).map(Some);
            }
            if index > 0 {
                return Ok(None);
            }
        }
    }
    if at.parent_offset() == at.parent().content().size() {
        for d in (0..at.depth()).rev() {
            let index = at.index_after(d)?;
            if at.node(d)?.can_replace_with(index, index, node_type, None)? {
                return at.after(d + 1).map(Some);
            }
            if index < at.node(d)?.child_count() {
                return Ok(None);
            }
        }
    }
    Ok(None)
}

/// A position at or around `pos` where the slice can be dropped.
pub fn drop_point(doc: &Node, pos: i64, slice: &Slice) -> Result<Option<i64>> {
    let at = doc.resolve(pos)?;
    if slice.content.size() == 0 {
        return Ok(Some(pos));
    }
    let mut content = &slice.content;
    for _ in 0..slice.open_start {
        content = content.first_child().ok_or_else(|| Error::missing("a child node"))?.content();
    }
    let passes = if slice.open_start == 0 && slice.size() != 0 { 2 } else { 1 };
    for pass in 1..=passes {
        for d in (0..=at.depth()).rev() {
            let first = if d == at.depth() {
                0
            } else if 2 * at.pos() <= at.start(d + 1)? + at.end(d + 1)? {
                -1
            } else {
                1
            };
            let both = [first, -first];
            for bias in if first == 0 { &both[..1] } else { &both[..] } {
                let insert_pos = at.index(d)? + usize::from(*bias > 0);
                let parent = at.node(d)?;
                let fits = if pass == 1 {
                    parent.can_replace(insert_pos, insert_pos, content)?
                } else {
                    let state = parent.content_match_at(insert_pos)?;
                    let first =
                        content.first_child().ok_or_else(|| Error::missing("a child node"))?;
                    // Without a node to wrap in there is no type to ask for, and nothing fits.
                    match state.find_wrapping(first.node_type()).as_deref() {
                        Some([outer, ..]) => {
                            parent.can_replace_with(insert_pos, insert_pos, *outer, None)?
                        }
                        _ => false,
                    }
                };
                if fits {
                    return match bias {
                        0 => Ok(Some(at.pos())),
                        -1 => at.before(d + 1).map(Some),
                        _ => at.after(d + 1).map(Some),
                    };
                }
            }
        }
    }
    Ok(None)
}
