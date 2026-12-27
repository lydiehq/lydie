use std::sync::LazyLock;

use plume_model::{Fragment, MarkType, Node, ResolvedPos, Result, Slice, Str, Value};
use plume_state::{EditorState, Transaction};
use regress::Regex;

use super::NO_ATTRS;
use crate::names::{Names, NodeRole};
use crate::util::{is_match, join, lines, regex, units};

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

/// TipTap's Link on paste: a URL pasted over a selection links the selection and leaves its text.
pub fn link_over_selection(
    link: MarkType,
    state: &EditorState,
    text: Option<&Str>,
    fragment: Option<&Slice>,
) -> Result<Option<Transaction>> {
    static URL: LazyLock<Regex> = LazyLock::new(|| {
        regex(
            r"^(?:[a-z][a-z\d+.-]*:\/\/\S+|www\.\S+\.\S+|[a-z\d-]+(?:\.[a-z\d-]+)*\.[a-z]{2,}(?:[/?#]\S*)?)$",
            "i",
        )
    });
    static SCHEME: LazyLock<Regex> = LazyLock::new(|| regex(r"^[a-z][a-z\d+.-]*:", "i"));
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
    if !is_match(&URL, &pasted) {
        return Ok(None);
    }
    let href: Str = if is_match(&SCHEME, &pasted) {
        pasted.into()
    } else {
        [units("https://"), pasted].concat().into()
    };
    let link = link.create(&Value::object([("href", href.into())]))?;
    let mut tr = state.tr();
    for range in selection.ranges() {
        tr.add_mark(range.from.pos(), range.to.pos(), &link)?;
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
