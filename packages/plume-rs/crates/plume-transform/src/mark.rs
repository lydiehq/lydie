use plume_model::{ContentMatch, Error, Mark, NodeType, Result, Slice, Str};

use crate::step::{ReplaceStep, Step, push_mark_step};
use crate::transform::{MarkSelector, Transform};

pub(crate) fn add_mark(tr: &mut Transform, from: i64, to: i64, mark: &Mark) -> Result<()> {
    let mut added = Vec::new();
    tr.doc.nodes_between(from, to, |node, pos, parent, _| {
        if node.is_inline()
            && !mark.is_in_set(node.marks())
            && parent.is_some_and(|parent| parent.node_type().allows_mark_type(mark.mark_type()))
        {
            let end = (pos + node.node_size()).min(to);
            push_mark_step(true, pos.max(from), end, mark, &mut added);
        }
        true
    })?;
    added.into_iter().try_for_each(|step| tr.step(step))
}

pub(crate) fn remove_mark(
    tr: &mut Transform,
    from: i64,
    to: i64,
    selector: MarkSelector,
) -> Result<()> {
    struct Matched {
        style: Mark,
        from: i64,
        to: i64,
        step: usize,
    }
    let mut matched: Vec<Matched> = Vec::new();
    let mut step = 0;
    tr.doc.nodes_between(from, to, |node, pos, _, _| {
        if !node.is_inline() || !node.is_atom() {
            return true;
        }
        step += 1;
        let to_remove: Vec<Mark> = match selector {
            MarkSelector::Type(mark_type) => {
                let of_type = node.marks().iter().filter(|mark| mark.mark_type() == mark_type);
                of_type.cloned().collect()
            }
            MarkSelector::Mark(mark) if mark.is_in_set(node.marks()) => vec![mark.clone()],
            MarkSelector::Mark(_) => Vec::new(),
            MarkSelector::All => node.marks().to_vec(),
        };
        let end = (pos + node.node_size()).min(to);
        for style in to_remove {
            let before = |m: &&mut Matched| m.step == step - 1 && style == m.style;
            if let Some(found) = matched.iter_mut().rev().find(before) {
                found.to = end;
                found.step = step;
            } else {
                matched.push(Matched { style, from: pos.max(from), to: end, step });
            }
        }
        true
    })?;
    matched.into_iter().try_for_each(|Matched { from, to, style, .. }| {
        tr.step(Step::RemoveMark { from, to, mark: style })
    })
}

/// What `/\r?\n|\r/g` finds, as starts and lengths.
pub(crate) fn newlines(text: &Str) -> Vec<(usize, usize)> {
    let mut found = Vec::new();
    let mut i = 0;
    while i < text.len() {
        let length = match (text[i], text.get(i + 1)) {
            (13, Some(10)) => 2,
            (10 | 13, _) => 1,
            _ => 0,
        };
        if length > 0 {
            found.push((i, length));
        }
        i += length.max(1);
    }
    found
}

pub(crate) fn clear_incompatible(
    tr: &mut Transform,
    pos: i64,
    parent_type: NodeType,
    start: Option<ContentMatch>,
    clear_newlines: bool,
) -> Result<()> {
    let mut state = start.unwrap_or_else(|| parent_type.content_match());
    let node = tr.doc.node_at(pos)?.ok_or_else(|| Error::missing("a node"))?;
    let mut repl_steps = Vec::new();
    let mut cur = pos + 1;
    for child in node.children() {
        let end = cur + child.node_size();
        if let Some(allowed) = state.match_type(child.node_type()) {
            state = allowed;
            for mark in child.marks().iter() {
                if !parent_type.allows_mark_type(mark.mark_type()) {
                    tr.step(Step::RemoveMark { from: cur, to: end, mark: mark.clone() })?;
                }
            }
            if let Some(text) = child.text()
                && clear_newlines
                && !parent_type.whitespace().is("pre")
            {
                let found = newlines(text);
                if !found.is_empty() {
                    let marks = parent_type.allowed_marks(child.marks());
                    let space = parent_type.schema().text(" ", Some(&marks))?;
                    let slice = Slice::new(space.into(), 0, 0);
                    for (index, length) in found {
                        let from = cur + index as i64;
                        let to = from + length as i64;
                        repl_steps.push(ReplaceStep::new(from, to, slice.clone()));
                    }
                }
            }
        } else {
            repl_steps.push(ReplaceStep::new(cur, end, Slice::empty()));
        }
        cur = end;
    }
    if !state.valid_end() {
        let fill = state.fill_to_end()?.ok_or_else(|| Error::missing("a fill"))?;
        tr.replace_with(cur, cur, fill)?;
    }
    repl_steps.into_iter().rev().try_for_each(|step| tr.step(step))
}
