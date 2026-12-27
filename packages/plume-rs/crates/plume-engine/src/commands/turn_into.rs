//! Notion's "Turn into": sibling blocks become another kind in one step. Each block is read as its
//! line and what hangs under it, which comes along.

use plume_model::{Fragment, Node, Result, Value};
use plume_state::{EditorState, Selection, Transaction};
use plume_transform::Mappable;

use super::{NO_ATTRS, caret_at};
use crate::block_selection::Range;
use crate::grid::cell_allows;
use crate::names::{Names, NodeRole};
use crate::util::{attr_named, missing, nullish, to_number, with_attr};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Into_ {
    Paragraph,
    Heading(i64),
    BulletList,
    OrderedList,
    TaskList,
    Toggle,
    CodeBlock,
    Quote,
    Callout,
    ToggleHeading(i64),
}

impl Into_ {
    pub fn named(name: &Value) -> Option<Into_> {
        Some(match name.as_str()?.to_string_lossy().as_str() {
            "paragraph" => Into_::Paragraph,
            "heading1" => Into_::Heading(1),
            "heading2" => Into_::Heading(2),
            "heading3" => Into_::Heading(3),
            "bulletList" => Into_::BulletList,
            "orderedList" => Into_::OrderedList,
            "taskList" => Into_::TaskList,
            "toggle" => Into_::Toggle,
            "codeBlock" => Into_::CodeBlock,
            "blockquote" => Into_::Quote,
            "callout" => Into_::Callout,
            "toggleHeading1" => Into_::ToggleHeading(1),
            "toggleHeading2" => Into_::ToggleHeading(2),
            "toggleHeading3" => Into_::ToggleHeading(3),
            _ => return None,
        })
    }
}

fn is_line(names: &Names, node: &Node) -> bool {
    [NodeRole::Paragraph, NodeRole::Heading, NodeRole::CodeBlock]
        .iter()
        .any(|role| names.is(node, *role))
}

fn is_wrapper(names: &Names, node: &Node) -> bool {
    names.is(node, NodeRole::Quote)
        || names.may_fold(Some(node))
        || names.is(node, NodeRole::Callout)
        || names.is_item(node)
}

fn heading_level(node: &Node) -> Option<f64> {
    let level = to_number(attr_named(node.attrs(), "level"));
    (1.0..=3.0).contains(&level).then_some(level)
}

/// The kind a block is, as far as it is one; a level that is no whole number is none of them.
fn kind_of(names: &Names, node: &Node, parent: &Node) -> Option<Into_> {
    let whole = |level: f64| if level.fract() == 0.0 { level as i64 } else { -1 };
    if names.is(node, NodeRole::Paragraph) {
        Some(Into_::Paragraph)
    } else if names.is(node, NodeRole::Heading) {
        heading_level(node).map(|level| Into_::Heading(whole(level)))
    } else if names.is(node, NodeRole::CodeBlock) {
        Some(Into_::CodeBlock)
    } else if names.is(node, NodeRole::Quote) {
        Some(Into_::Quote)
    } else if names.is(node, NodeRole::ListItem) {
        let numbered = names.is(parent, NodeRole::OrderedList);
        Some(if numbered { Into_::OrderedList } else { Into_::BulletList })
    } else if names.is(node, NodeRole::TaskItem) {
        Some(Into_::TaskList)
    } else if names.is_toggle(node) {
        let first = node.first_child().filter(|first| names.is(first, NodeRole::Heading));
        let level = first.and_then(heading_level);
        Some(level.map_or(Into_::Toggle, |level| Into_::ToggleHeading(whole(level))))
    } else {
        names.is(node, NodeRole::Callout).then_some(Into_::Callout)
    }
}

fn can_turn_into(names: &Names, node: &Node) -> bool {
    is_line(names, node)
        || (is_wrapper(names, node)
            && node.first_child().is_some_and(|first| is_line(names, first)))
}

fn split_block<'a>(names: &Names, node: &'a Node) -> (Option<&'a Node>, Vec<Node>) {
    if is_line(names, node) {
        return (Some(node), Vec::new());
    }
    match node.first_child().filter(|first| is_line(names, first)) {
        Some(first) => (Some(first), node.children().skip(1).cloned().collect()),
        None => (None, node.children().cloned().collect()),
    }
}

fn inline_of(names: &Names, line: Option<&Node>) -> Result<Fragment> {
    let Some(line) = line else { return Ok(Fragment::empty()) };
    if !names.is(line, NodeRole::CodeBlock) {
        return Ok(line.content().clone());
    }
    let mut out = Vec::new();
    for (i, part) in line.text_content()?.split(|unit| *unit == 10).enumerate() {
        if i > 0 {
            out.push(names.needed(NodeRole::LineBreak)?.create(&NO_ATTRS, None, None)?);
        }
        if !part.is_empty() {
            out.push(names.schema.text(part, None)?);
        }
    }
    Ok(out.into())
}

fn code_text_of(names: &Names, line: Option<&Node>) -> Result<Vec<u16>> {
    let Some(line) = line else { return Ok(Vec::new()) };
    if names.is(line, NodeRole::CodeBlock) {
        return line.text_content();
    }
    let mut text = Vec::new();
    for child in line.children() {
        if names.is(child, NodeRole::LineBreak) {
            text.push(10);
        } else {
            text.extend(child.text_content()?);
        }
    }
    Ok(text)
}

fn line_as(names: &Names, line: Option<&Node>, kind: Into_) -> Result<Node> {
    match kind {
        Into_::CodeBlock => {
            let text = code_text_of(names, line)?;
            let code = line.filter(|line| names.is(line, NodeRole::CodeBlock));
            let language =
                code.map_or(Value::Null, |line| attr_named(line.attrs(), "language").clone());
            let text =
                if text.is_empty() { None } else { Some(names.schema.text(text, None)?.into()) };
            let attrs = Value::object([("language", language)]);
            names.needed(NodeRole::CodeBlock)?.create(&attrs, text, None)
        }
        Into_::Heading(level) | Into_::ToggleHeading(level) => {
            let attrs = Value::object([("level", level.into())]);
            names.needed(NodeRole::Heading)?.create(&attrs, Some(inline_of(names, line)?), None)
        }
        _ => {
            let paragraph = names.needed(NodeRole::Paragraph)?;
            paragraph.create(&NO_ATTRS, Some(inline_of(names, line)?), None)
        }
    }
}

fn rebuild(names: &Names, targets: &[Node], kind: Into_) -> Result<Vec<Node>> {
    let with_line = |target: &Node, kind: Into_| -> Result<Vec<Node>> {
        let (line, rest) = split_block(names, target);
        let mut out = vec![line_as(names, line, kind)?];
        out.extend(rest);
        Ok(out)
    };
    let all = |kind: Into_| -> Result<Vec<Node>> {
        let mut out = Vec::new();
        for target in targets {
            out.extend(with_line(target, kind)?);
        }
        Ok(out)
    };
    let one = |role: NodeRole, content: Vec<Node>| -> Result<Vec<Node>> {
        Ok(vec![names.needed(role)?.create(&NO_ATTRS, Some(content.into()), None)?])
    };
    match kind {
        Into_::Paragraph | Into_::Heading(_) | Into_::CodeBlock => all(kind),
        Into_::BulletList | Into_::OrderedList => {
            let item = names.needed(NodeRole::ListItem)?;
            let items = targets.iter().map(|target| {
                let content = with_line(target, Into_::Paragraph)?;
                item.create(&NO_ATTRS, Some(content.into()), None)
            });
            let items = items.collect::<Result<Vec<Node>>>()?;
            let numbered = kind == Into_::OrderedList;
            one(if numbered { NodeRole::OrderedList } else { NodeRole::BulletList }, items)
        }
        Into_::TaskList => {
            let item = names.needed(NodeRole::TaskItem)?;
            let items = targets.iter().map(|target| {
                let checked = names.is(target, NodeRole::TaskItem)
                    && attr_named(target.attrs(), "checked").truthy();
                let attrs = Value::object([("checked", checked.into())]);
                let content = with_line(target, Into_::Paragraph)?;
                item.create(&attrs, Some(content.into()), None)
            });
            one(NodeRole::TaskList, items.collect::<Result<Vec<Node>>>()?)
        }
        Into_::Toggle | Into_::ToggleHeading(_) => {
            let line = if kind == Into_::Toggle { Into_::Paragraph } else { kind };
            let toggles = targets.iter().map(|target| {
                // A toggle keeps its fold; a new one is closed with nothing under its line, else
                // open.
                let content = with_line(target, line)?;
                let fold = names.fold_of(target).filter(|_| names.is_toggle(target));
                let Some(fold) = fold else {
                    return names.make_toggle(content.len() > 1, content);
                };
                let own = target.attrs().get(&fold.attribute).filter(|own| !nullish(own));
                let kept = match own {
                    Some(own) => own.clone(),
                    None => names.fold_value(target.node_type(), true, None)?.into(),
                };
                let attrs = names.toggle.as_ref().map(|own| own.attributes.clone());
                let attrs = with_attr(&attrs.unwrap_or_default(), &fold.attribute, kept);
                target.node_type().create(&attrs, Some(content.into()), None)
            });
            toggles.collect()
        }
        Into_::Quote => one(NodeRole::Quote, all(Into_::Paragraph)?),
        Into_::Callout => one(NodeRole::Callout, all(Into_::Paragraph)?),
    }
}

/// Whether the schema has what a block of this kind is made of.
fn can_make(names: &Names, kind: Into_) -> bool {
    let has = |roles: &[NodeRole]| roles.iter().all(|role| names.node(*role).is_some());
    has(&[NodeRole::Paragraph])
        && match kind {
            Into_::Paragraph => true,
            Into_::Heading(_) => has(&[NodeRole::Heading]),
            Into_::BulletList => has(&[NodeRole::BulletList, NodeRole::ListItem]),
            Into_::OrderedList => has(&[NodeRole::OrderedList, NodeRole::ListItem]),
            Into_::TaskList => has(&[NodeRole::TaskList, NodeRole::TaskItem]),
            Into_::Toggle => names.toggle.is_some(),
            Into_::ToggleHeading(_) => names.toggle.is_some() && has(&[NodeRole::Heading]),
            Into_::CodeBlock => has(&[NodeRole::CodeBlock]),
            Into_::Quote => has(&[NodeRole::Quote]),
            Into_::Callout => has(&[NodeRole::Callout]),
        }
}

/// The selection's sibling blocks; the caret in a list item's, toggle's or quote's line stands for
/// the whole of it.
fn targets_of_selection(names: &Names, state: &EditorState) -> Result<Option<Range>> {
    let selection = state.selection();
    if selection.selected_node().is_some_and(Node::is_block) {
        return Ok(Some((selection.from(), selection.to())));
    }
    let range = selection.from_pos().block_range(selection.to_pos());
    let Some(range) = range else { return Ok(None) };
    if range.end_index()? > range.start_index()? + 1 {
        return Ok(Some((range.start()?, range.end()?)));
    }
    let mut block = state.doc().resolve(range.start()?)?;
    while block.depth() > 0 && block.parent_index() == 0 {
        let wrapper = block.parent();
        // A callout's first paragraph is not its line: the callout has a title of its own.
        if !is_wrapper(names, wrapper)
            || (names.may_fold(Some(wrapper)) && !names.is_toggle(wrapper))
        {
            break;
        }
        block = state.doc().resolve(block.before(block.depth())?)?;
    }
    let node = block.node_after()?;
    Ok(node.map(|node| (block.pos(), block.pos() + node.node_size())))
}

/// `range`: blocks other than the selection's. None when the blocks cannot be turned. The caret
/// ends at the end of the first line.
pub fn turn_into(
    names: &Names,
    kind: Into_,
    range: Option<Range>,
    state: &EditorState,
) -> Result<Option<Transaction>> {
    let range = match range {
        Some(range) => Some(range),
        None => targets_of_selection(names, state)?,
    };
    let Some((range_from, range_to)) = range else { return Ok(None) };
    let mut tr = state.tr();
    let from = tr.doc.resolve(range_from)?;
    let parent = from.parent();
    let mut targets = Vec::new();
    let mut pos = from.start(from.depth())?;
    for node in parent.children() {
        if pos >= range_from && pos < range_to {
            targets.push(node.clone());
        }
        pos += node.node_size();
    }
    if targets.is_empty()
        || !targets.iter().all(|node| can_turn_into(names, node))
        || targets.iter().all(|node| kind_of(names, node, parent) == Some(kind))
        || !can_make(names, kind)
    {
        return Ok(None);
    }
    let blocks = rebuild(names, &targets, kind)?;
    let start_index = from.parent_index();
    let end_index = start_index + targets.len();
    if !cell_allows(names, parent, start_index, end_index, &blocks.clone().into())? {
        return Ok(None);
    }
    let size: i64 = blocks.iter().map(Node::node_size).sum();
    let mut start = range_from;
    if names.is_list(parent) {
        // Items leave their list: what is before them stays a list, so does what is after.
        let list_pos = from.before(from.depth())?;
        let before: Vec<Node> = parent.children().take(start_index).cloned().collect();
        let after: Vec<Node> = parent.children().skip(end_index).cloned().collect();
        let mut out = Vec::new();
        start = list_pos;
        if !before.is_empty() {
            let before = parent.copy(before.into());
            start += before.node_size();
            out.push(before);
        }
        out.extend(blocks);
        if !after.is_empty() {
            let mut attrs = parent.attrs().clone().into();
            if names.is(parent, NodeRole::OrderedList) {
                let own = attr_named(parent.attrs(), "start");
                let first = if nullish(own) { 1.0 } else { to_number(own) } + end_index as f64;
                attrs = with_attr(parent.attrs(), &"start".into(), first);
            }
            out.push(parent.node_type().create(&attrs, Some(after.into()), None)?);
        }
        tr.replace_with(list_pos, list_pos + parent.node_size(), out)?;
    } else {
        tr.replace_with(range_from, range_to, blocks)?;
    }
    let replaced = tr.steps.len();
    join_lists(names, &mut tr, start, start + size)?;
    let at = tr.mapping.slice_from(replaced).map(start, 1);
    if let Some(caret) = Selection::find_from(&tr.doc.resolve(at)?, 1, true)? {
        let end = caret.from_pos().end(caret.from_pos().depth())?;
        caret_at(&mut tr, end)?;
    }
    Ok(Some(tr))
}

fn join_lists(names: &Names, tr: &mut Transaction, start: i64, end: i64) -> Result<()> {
    for pos in [end, start] {
        let place = tr.doc.resolve(pos)?;
        let (Some(before), Some(after)) = (place.node_before()?, place.node_after()?) else {
            continue;
        };
        if names.is_list(&after) && after.node_type() == before.node_type() {
            tr.join(pos, 1)?;
        }
    }
    Ok(())
}

pub fn range_of(range: &Value) -> Result<Option<Range>> {
    let (from, to) = (range.get("from"), range.get("to"));
    if !matches!((from, to), (Value::Number(_), Value::Number(_))) {
        return Ok(None);
    }
    let whole = |value: &Value| value.as_int().ok_or_else(|| missing("a position"));
    Ok(Some((whole(from)?, whole(to)?)))
}
