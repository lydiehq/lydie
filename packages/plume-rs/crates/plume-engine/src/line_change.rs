use plume_model::{Node, ResolvedPos, Result};
use plume_state::{Selection, Transaction};

use crate::grapheme::character_end;
use crate::util::OBJECT;
use crate::util::missing;

/// Text changed inside one line, and nothing else in the document.
pub struct LineChange {
    pub before: Node,
    /// The range of its content that went, and what came for it.
    pub from: i64,
    pub to: i64,
    pub text: Vec<Node>,
    /// The line and what it is in, as they are after, the outermost first.
    pub path: Vec<Node>,
}

pub fn line_change(before: &Node, after: &Node) -> Result<Option<LineChange>> {
    let Some(start) = before.content().find_diff_start(after.content())? else { return Ok(None) };
    let end = before.content().find_diff_end(after.content())?;
    let (mut a, mut b) = end.ok_or_else(|| missing("a difference"))?;
    let overlap = start - a.min(b);
    if overlap > 0 {
        a += overlap;
        b += overlap;
    }
    let (old, new) = (before.resolve(start)?, after.resolve(start)?);
    let (line, made) = (old.parent(), new.parent());
    if !line.is_textblock() || !line.same_markup(made) || old.depth() != new.depth() {
        return Ok(None);
    }
    let (old_start, new_start) = (old.start(old.depth())?, new.start(new.depth())?);
    if a > old.end(old.depth())? || b > new.end(new.depth())? {
        return Ok(None);
    }
    let from = start - old_start;
    let gone = line.slice(from, a - old_start)?.content;
    let text = made.slice(from, b - new_start)?.content;
    if !gone.children().chain(text.children()).all(Node::is_text) {
        return Ok(None);
    }
    let path = (1..=new.depth()).map(|depth| new.node(depth).cloned());
    Ok(Some(LineChange {
        before: line.clone(),
        from,
        to: a - old_start,
        text: text.children().cloned().collect(),
        path: path.collect::<Result<_>>()?,
    }))
}

/// The place, or the end of the character it is in: what someone else put in beside a caret, or took away, may
/// have made one character of what was two.
pub fn between_characters(place: &ResolvedPos) -> i64 {
    let (parent, offset, pos) = (place.parent(), place.parent_offset(), place.pos());
    if !parent.is_textblock() {
        return pos;
    }
    // Only the text the place is in, or between: an object is no part of a character.
    let mut start = 0;
    let mut text: Vec<u16> = Vec::new();
    for node in parent.children() {
        if let Some(own) = node.text() {
            text.extend_from_slice(own);
            continue;
        }
        if start + text.len() as i64 >= offset {
            break;
        }
        start += text.len() as i64 + node.node_size();
        text.clear();
    }
    match usize::try_from(offset - start) {
        Ok(at) if at > 0 => pos - at as i64 + character_end(&text, at) as i64,
        _ => pos,
    }
}

/// The text of a line as views count it: one for each object, whatever it holds.
pub fn line_units(line: &Node) -> Vec<u16> {
    let mut text = Vec::new();
    for node in line.children() {
        match node.text() {
            Some(own) => text.extend_from_slice(own),
            None => text.push(OBJECT),
        }
    }
    text
}

/// Puts the caret, or both ends of the selection, between characters.
pub fn select_characters(tr: &mut Transaction) -> Result<()> {
    let selection = tr.selection()?;
    if !tr.doc_changed() || !selection.is_text() {
        return Ok(());
    }
    let anchor = between_characters(selection.anchor_pos());
    let head = between_characters(selection.head_pos());
    if (anchor, head) == (selection.anchor(), selection.head()) {
        return Ok(());
    }
    let selection = Selection::text_at(&tr.doc, anchor, head)?;
    tr.set_selection(selection)
}
