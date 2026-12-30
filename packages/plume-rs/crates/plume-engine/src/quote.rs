//! A passage by its text and a little of the text around it, never by a position: how a comment stays
//! attached to a document that is edited elsewhere.

use plume_model::{Node, Result, Str, Value, is_space};

use crate::definition::Preset;
use crate::text::ReadText;
use crate::util::{index_of, trim};

const CONTEXT: usize = 32;

/// The document as one text: its textblocks that are not empty, a line each.
pub fn read_document<'a>(doc: &Node, preset: &'a Preset) -> Result<ReadText<'a>> {
    let mut read = ReadText::new(preset, false);
    doc.try_nodes_between(0, doc.content().size(), |node, pos, _, _| {
        if !node.is_textblock() {
            return Ok(true);
        }
        if node.content().size() > 0 {
            if !read.text.is_empty() {
                read.add(&[10], pos, pos);
            }
            read.block(node, pos)?;
        }
        Ok(false)
    })?;
    Ok(read)
}

/// Runs of white space as one space, and where each unit was.
fn squash(text: &[u16]) -> (Vec<u16>, Vec<usize>) {
    let (mut out, mut at) = (Vec::new(), Vec::new());
    for (i, unit) in text.iter().enumerate() {
        let space = is_space(*unit);
        if space && out.last() == Some(&32) {
            continue;
        }
        out.push(if space { 32 } else { *unit });
        at.push(i);
    }
    (out, at)
}

/// Where the passage is. Of several, the one whose surroundings agree best, the first of equals.
pub fn find_quote(read: &ReadText, quote: &Value) -> Option<(i64, i64)> {
    let part = |name: &str| quote.get(name).as_str().map_or(Vec::new(), |text| squash(text).0);
    let (hay, places) = squash(&read.text);
    let quoted = part("quote");
    let needle = trim(&quoted);
    if needle.is_empty() {
        return None;
    }
    let (before, after) = (part("prefix"), part("suffix"));
    let mut best = None;
    let mut most = 0;
    let mut from = 0;
    while let Some(at) = index_of(&hay, needle, from) {
        let end = at + needle.len();
        let left = hay[..at].iter().rev().zip(before.iter().rev()).take_while(|(a, b)| a == b);
        let right = hay[end..].iter().zip(&after).take_while(|(a, b)| a == b);
        let agrees = left.count() + right.count();
        if best.is_none() || agrees > most {
            (best, most) = (Some(at), agrees);
        }
        from = at + 1;
    }
    let at = best?;
    let (from, to) = (read.start(places[at]), read.end(places[at + needle.len() - 1]));
    (from < to).then_some((from, to))
}

/// The quote for a range of the document, or none when there is no text in it.
pub fn quote_of(read: &ReadText, from: i64, to: i64) -> Option<Value> {
    let text = &read.text;
    let seen = |at: usize| !is_space(text[at]);
    let start = (0..text.len()).find(|at| read.start(*at) >= from && seen(*at))?;
    let within = (start..text.len()).take_while(|at| read.end(*at) <= to);
    let end = within.filter(|at| seen(*at)).last()? + 1;
    let slice = |from: usize, to: usize| -> Value { Str::from(&text[from..to]).into() };
    Some(Value::object([
        ("quote", slice(start, end)),
        ("prefix", slice(start.saturating_sub(CONTEXT), start)),
        ("suffix", slice(end, (end + CONTEXT).min(text.len()))),
    ]))
}
