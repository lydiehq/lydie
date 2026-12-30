use std::sync::LazyLock;

use plume_model::{Fragment, MarkType, Node, ResolvedPos, Result, Slice, Str, Value};
use plume_state::{EditorState, Transaction};
use plume_transform::Mappable;
use regress::Regex;

use super::NO_ATTRS;
use crate::addresses::{Address, addresses_in};
use crate::fragment::paste_slice;
use crate::grid::Clip;
use crate::names::{MarkRole, Names, NodeRole};
use crate::util::{OBJECT, is_match, join, lines, regex, regex_any_case, units};

fn in_line(names: &Names, pos: &ResolvedPos) -> Result<bool> {
    if !names.is(pos.parent(), NodeRole::Paragraph) || pos.depth() < 2 {
        return Ok(false);
    }
    let wrapper = pos.node(pos.depth() - 1)?;
    Ok(pos.index(pos.depth() - 1)? == 0
        && (names.is_item(wrapper)
            || names.is(wrapper, NodeRole::Quote)
            || names.is_toggle(wrapper)))
}

/// A heading that lands in the line of a toggle, list item, to-do or quote goes in as its text, so
/// the block keeps its kind. None for anything else.
pub fn heading_into_line(
    names: &Names,
    state: &EditorState,
    slice: &Slice,
) -> Result<Option<Transaction>> {
    let selection = state.selection();
    let only = if slice.content.child_count() == 1 { slice.content.first_child() } else { None };
    let heading = only.filter(|node| names.is(node, NodeRole::Heading));
    let (Some(heading), Some(paragraph)) = (heading, names.node(NodeRole::Paragraph)) else {
        return Ok(None);
    };
    let from = selection.from_pos();
    if !in_line(names, from)? || !selection.to_pos().same_parent(from) {
        return Ok(None);
    }
    let line = paragraph.create(&NO_ATTRS, Some(heading.content().clone()), None)?;
    let mut tr = state.tr();
    tr.replace_selection(&Slice::new(line.into(), 1, 1))?;
    Ok(Some(tr))
}

/// TipTap's Link on paste: an address pasted over a selection links the selection and leaves its text.
pub fn link_over_selection(
    link: MarkType,
    state: &EditorState,
    text: Option<&Str>,
    fragment: Option<&Slice>,
) -> Result<Option<Transaction>> {
    static LOCAL: LazyLock<Regex> =
        LazyLock::new(|| regex_any_case(r"^localhost(?::\d+)?(?:[/?#]\S*)?$"));
    let selection = state.selection();
    if selection.is_empty() {
        return Ok(None);
    }
    let pasted = match fragment {
        Some(fragment) => {
            let mut pasted = Vec::new();
            for node in fragment.content.children() {
                pasted.extend(node.text_content()?);
            }
            pasted
        }
        None => text.map(|text| text.to_vec()).unwrap_or_default(),
    };
    let first = addresses_in(&pasted, true).into_iter().next();
    let href = match first.filter(|address| address.range == (0..pasted.len())) {
        Some(address) => address.href,
        None if is_match(&LOCAL, &pasted) => [units("https://"), pasted].concat(),
        None => return Ok(None),
    };
    let link = link.create(&Value::object([("href", Str::from(href).into())]))?;
    let mut tr = state.tr();
    for range in selection.ranges() {
        tr.add_mark(range.from.pos(), range.to.pos(), &link)?;
    }
    Ok(Some(tr))
}

/// TipTap's paste rules: what marks look like in Markdown, at the start of what was pasted into a block or
/// after a space. Group 1 goes, group 2 stays, marked. In TipTap's order, which matters for one in another.
static WRITTEN: LazyLock<[(MarkRole, Regex); 7]> = LazyLock::new(|| {
    [
        (MarkRole::Highlight, r"(?:^|\s)(==(?!\s+==)([^=]+)==(?!\s+==))"),
        (MarkRole::Code, r"(?<!`)(`([^`]+)`)(?!`)"),
        (MarkRole::Strike, r"(?:^|\s)(~~(?!\s+~~)([^~]+)~~(?!\s+~~))"),
        (MarkRole::Italic, r"(?:^|\s)(\*(?!\s+\*)([^*]+)\*(?!\s+\*))"),
        (MarkRole::Italic, r"(?:^|\s)(_(?!\s+_)([^_]+)_(?!\s+_))"),
        (MarkRole::Bold, r"(?:^|\s)(\*\*(?!\s+\*\*)([^*]+)\*\*(?!\s+\*\*))"),
        (MarkRole::Bold, r"(?:^|\s)(__(?!\s+__)([^_]+)__(?!\s+__))"),
    ]
    .map(|(role, pattern)| (role, regex(pattern, "")))
});

/// The parts of `tr`'s document that it put in, by the block they are in, a unit for each position. Each part
/// by itself: between two of them is what was there.
fn pasted_lines(tr: &Transaction) -> Result<Vec<(i64, Vec<u16>)>> {
    let mut ranges = Vec::new();
    for (index, map) in tr.mapping.maps().iter().enumerate() {
        let after = tr.mapping.slice_from(index + 1);
        map.for_each(|_, _, start, end| {
            let (from, to) = (after.map(start, -1), after.map(end, 1));
            if from < to {
                ranges.push((from, to));
            }
        });
    }
    ranges.sort_by_key(|(from, _)| *from);
    let mut lines = Vec::new();
    let mut done = 0;
    for (from, to) in ranges {
        let from = from.max(done);
        if from >= to {
            continue;
        }
        done = to;
        tr.doc.try_nodes_between(from, to, |node, pos, _, _| {
            if !node.is_textblock() {
                return Ok(!node.is_inline());
            }
            if node.node_type().spec().get("code").truthy() {
                return Ok(false);
            }
            let start = from.max(pos + 1);
            let end = to.min(pos + 1 + node.content().size());
            if start < end {
                let own = (start - pos - 1) as usize..(end - pos - 1) as usize;
                lines.push((start, line_text(node)[own].to_vec()));
            }
            Ok(false)
        })?;
    }
    Ok(lines)
}

/// An object in the line stands for as many places as it takes, whatever text it holds (a formula's).
fn line_text(line: &Node) -> Vec<u16> {
    let mut text = Vec::new();
    for node in line.children() {
        match node.text() {
            Some(own) => text.extend_from_slice(own),
            None => text.resize(text.len() + node.node_size() as usize, OBJECT),
        }
    }
    text
}

/// `heading_into_line` or the default paste, and then, in what came from another app: addresses become
/// links, and marks written as in Markdown marks. One step to undo, as on the web.
pub fn paste_and_mark(
    names: &Names,
    state: &EditorState,
    clip: &Clip,
) -> Result<Option<Transaction>> {
    let tr = match (clip.fragment, clip.text) {
        (Some(slice), _) => match heading_into_line(names, state, slice)? {
            Some(tr) => Some(tr),
            None => Some(paste_slice(state, slice)?),
        },
        (None, Some(text)) => paste_text(state, text)?,
        (None, None) => None,
    };
    let Some(mut tr) = tr else { return Ok(None) };
    if clip.own {
        return Ok(Some(tr));
    }
    let allows = |tr: &Transaction, start: i64, mark: MarkType| -> Result<bool> {
        Ok(tr.doc.resolve(start)?.parent().node_type().allows_mark_type(mark))
    };
    if let Some(link) = names.mark(MarkRole::Link) {
        for (start, text) in pasted_lines(&tr)? {
            for Address { range, href } in addresses_in(&text, false) {
                if allows(&tr, start, link)? {
                    let mark = link.create(&Value::object([("href", Str::from(href).into())]))?;
                    let (from, to) = (range.start as i64, range.end as i64);
                    tr.add_mark(start + from, start + to, &mark)?;
                }
            }
        }
    }
    for (role, pattern) in WRITTEN.iter() {
        let Some(mark) = names.mark(*role) else { continue };
        // From the last on, so that the places before stay.
        for (start, text) in pasted_lines(&tr)?.into_iter().rev() {
            if !allows(&tr, start, mark)? {
                continue;
            }
            let found: Vec<_> = pattern.find_from_ucs2(&text, 0).collect();
            for found in found.into_iter().rev() {
                let (Some(written), Some(inside)) = (found.group(1), found.group(2)) else {
                    continue;
                };
                let at = start + written.start as i64;
                let end = start + written.end as i64;
                let edge = (written.len() - inside.len()) as i64 / 2;
                tr.delete(end - edge, end)?;
                tr.delete(at, at + edge)?;
                tr.add_mark(at, at + inside.len() as i64, &mark.create(&NO_ATTRS)?)?;
            }
        }
    }
    Ok(Some(tr))
}

/// Plain text as prosemirror-view pastes it by default: a paragraph per line, blank lines dropped, in
/// the marks at the caret; in code, the text as it is.
pub fn paste_text(state: &EditorState, text: &[u16]) -> Result<Option<Transaction>> {
    if text.is_empty() {
        return Ok(None);
    }
    let schema = state.schema();
    let from = state.selection().from_pos();
    let block = schema.top_node_type().content_match().default_type();
    let code = from.parent().node_type().spec().get("code").truthy();
    let mut tr = state.tr();
    let Some(block) = block.filter(|block| block.is_textblock() && !code) else {
        tr.insert_text(join(lines(text, false), &units("\n")))?;
        return Ok(Some(tr));
    };
    let marks = from.marks();
    let blocks = lines(text, true).into_iter().map(|line| {
        let line = if line.is_empty() {
            None
        } else {
            Some(Fragment::from(schema.text(line, Some(&marks))?))
        };
        block.create(&NO_ATTRS, line, None)
    });
    let blocks = blocks.collect::<Result<Vec<Node>>>()?;
    tr.replace_selection(&Slice::new(blocks.into(), 1, 1))?;
    Ok(Some(tr))
}
