use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use plume_model::{Marks, Result};

use crate::decorations::map_pieces;
use crate::model::Unchanged;
use crate::types::{Block, BlockText, Decoration, InlineAtom, Key, MarkRun, Patch, TextChange};
use crate::util::{other, same_attrs, same_json};

/// What the view shows after it applied an edit itself: inserted text takes `marks` when given, else
/// the formatting of the character before it; text typed at a decoration's edge stays outside it.
/// Adapters follow the same rules, so plain typing needs no patch.
pub fn edit_natively(
    block: &Block,
    from: i64,
    to: i64,
    text: &[u16],
    marks: Option<&Marks>,
) -> Block {
    let length = text.len() as i64;
    let end = from + length;
    let delta = end - to;
    let mut runs = Vec::new();
    if let Some(marks) = marks {
        for run in block.runs.iter().filter(|run| run.from < from) {
            push(&mut runs, run.from, run.to.min(from), &run.marks);
        }
        if !marks.is_empty() {
            push(&mut runs, from, end, marks);
        }
        for run in block.runs.iter().filter(|run| run.to > to) {
            push(&mut runs, run.from.max(to) + delta, run.to + delta, &run.marks);
        }
    } else {
        for run in &block.runs {
            let start = if run.from < from {
                run.from
            } else if run.from >= to {
                run.from + delta
            } else {
                end
            };
            let stop = if run.to < from {
                run.to
            } else if run.to > to {
                run.to + delta
            } else {
                end
            };
            push(&mut runs, start, stop, &run.marks);
        }
    }
    let mut atoms = Vec::new();
    for atom in &block.atoms {
        if atom.at < from {
            atoms.push(atom.clone());
        } else if atom.at >= to {
            atoms.push(InlineAtom { at: atom.at + delta, ..atom.clone() });
        }
    }
    let moved = block.decorations.as_ref().map(|held| map_pieces(held, from, to, length));
    let held = block.text.units();
    let slice = |from, to| held.slice(from, to);
    let whole = held.len() as i64;
    Block {
        text: [&slice(0, from)[..], text, &slice(to, whole)[..]].concat().into(),
        runs,
        atoms,
        decorations: moved.filter(|moved| !moved.is_empty()).map(Arc::new),
        ..block.clone()
    }
}

/// The marks of the character at `offset`.
pub fn marks_at(block: &Block, offset: i64) -> Marks {
    let run = block.runs.iter().find(|run| run.from <= offset && offset < run.to);
    run.map_or_else(Marks::none, |run| run.marks.clone())
}

/// Appends a run in order, joined to the one before when they touch with the same marks.
fn push(runs: &mut Vec<MarkRun>, from: i64, to: i64, marks: &Marks) {
    if to <= from {
        return;
    }
    match runs.last_mut() {
        Some(last) if last.to == from && last.marks[..] == marks[..] => last.to = to,
        _ => runs.push(MarkRun { from, to, marks: marks.clone() }),
    }
}

/// `shown` is what the view holds, `next` what it should hold. Keys keep their order, so one pass
/// finds the blocks that left, arrived and changed. `unchanged` is how many blocks at each end are
/// known to be the same, so a long document is not walked. Also gives the ranges the two differ in.
pub fn diff(
    shown: &[Arc<Block>],
    next: &[Arc<Block>],
    stale: &HashSet<Key>,
    edited: &HashMap<Key, Arc<Block>>,
    unchanged: &Unchanged,
) -> Result<Vec<Patch>> {
    let touched = !stale.is_empty() || !edited.is_empty();
    let shortest = shown.len().min(next.len());
    let mut start = unchanged.start.min(shortest);
    let mut shown_end = start.max(shown.len() - unchanged.end.min(shortest - start));
    let mut next_end = shown_end + next.len() - shown.len();
    if touched {
        // The view may have changed a block the document did not: then nothing is known.
        let within = |key: &Key| shown[start..shown_end].iter().any(|block| block.key == *key);
        if !stale.iter().all(within) || !edited.keys().all(within) {
            let same = |old: &Arc<Block>, block: &Arc<Block>| {
                Arc::ptr_eq(old, block)
                    && !stale.contains(&old.key)
                    && !edited.contains_key(&old.key)
            };
            start = 0;
            while start < shortest && same(&shown[start], &next[start]) {
                start += 1;
            }
            (shown_end, next_end) = (shown.len(), next.len());
            while shown_end > start
                && next_end > start
                && same(&shown[shown_end - 1], &next[next_end - 1])
            {
                shown_end -= 1;
                next_end -= 1;
            }
        }
    }
    let before: HashSet<Key> = shown[start..shown_end].iter().map(|block| block.key).collect();
    let after: HashSet<Key> = next[start..next_end].iter().map(|block| block.key).collect();

    let mut patches: Vec<Patch> = Vec::new();
    let mut previous = start.checked_sub(1).map(|at| shown[at].key);
    let mut splicing = false;
    fn open<'a>(
        patches: &'a mut Vec<Patch>,
        splicing: &mut bool,
        after: Option<Key>,
    ) -> (&'a mut Vec<Key>, &'a mut Vec<Arc<Block>>) {
        if !*splicing {
            patches.push(Patch::Splice { after, remove: Vec::new(), insert: Vec::new() });
            *splicing = true;
        }
        match patches.last_mut() {
            Some(Patch::Splice { remove, insert, .. }) => (remove, insert),
            _ => unreachable!("a splice was just opened"),
        }
    }
    let (mut i, mut j) = (start, start);
    while i < shown_end || j < next_end {
        let old = shown[..shown_end].get(i);
        let block = next[..next_end].get(j);
        match (old, block) {
            (Some(old), _) if !after.contains(&old.key) => {
                open(&mut patches, &mut splicing, previous).0.push(old.key);
                i += 1;
            }
            (_, Some(block)) if !before.contains(&block.key) => {
                open(&mut patches, &mut splicing, previous).1.push(block.clone());
                previous = Some(block.key);
                j += 1;
            }
            (Some(old), Some(block)) if old.key == block.key => {
                splicing = false;
                previous = Some(block.key);
                let held = edited.get(&old.key).unwrap_or(old);
                patches.extend(update(held, block, stale.contains(&block.key)));
                i += 1;
                j += 1;
            }
            _ => return Err(other("plume: blocks changed order")),
        }
    }
    for (old, block) in &unchanged.redecorated {
        if !before.contains(&old.key) && !after.contains(&old.key) {
            patches.extend(update(old, block, false));
        }
    }
    Ok(patches)
}

fn update(old: &Arc<Block>, block: &Arc<Block>, stale: bool) -> Option<Patch> {
    let block = || block.clone();
    if stale {
        return Some(Patch::Update { block: block(), text: None, whole: true });
    }
    if Arc::ptr_eq(old, &block()) {
        return None;
    }
    let text = text_change(&old.text, &block().text);
    if text.is_none() && same_look(old, &block()) {
        return None;
    }
    Some(Patch::Update { block: block(), text, whole: false })
}

fn same_look(a: &Block, b: &Block) -> bool {
    let same_runs = |(a, b): (&MarkRun, &MarkRun)| {
        (a.from, a.to) == (b.from, b.to) && a.marks[..] == b.marks[..]
    };
    let same_atoms = |(a, b): (&InlineAtom, &InlineAtom)| {
        a.at == b.at
            && a.type_name == b.type_name
            && a.label == b.label
            && same_attrs(&a.attrs, &b.attrs)
            && same_json(&a.view, &b.view)
    };
    let same_view = match (&a.view, &b.view) {
        (Some(a), Some(b)) => same_json(a, b),
        (None, None) => true,
        _ => false,
    };
    a.type_name == b.type_name
        && a.kind == b.kind
        && a.lead == b.lead
        && a.code == b.code
        && same_attrs(&a.attrs, &b.attrs)
        && (Arc::ptr_eq(&a.containers, &b.containers)
            || (a.containers.len() == b.containers.len()
                && a.containers.iter().zip(b.containers.iter()).all(|(a, b)| Arc::ptr_eq(a, b))))
        && a.runs.len() == b.runs.len()
        && a.runs.iter().zip(&b.runs).all(same_runs)
        && a.atoms.len() == b.atoms.len()
        && a.atoms.iter().zip(&b.atoms).all(same_atoms)
        && same_view
        && same_decorations(a.decorations.as_ref(), b.decorations.as_ref())
}

fn same_decorations(a: Option<&Arc<Vec<Decoration>>>, b: Option<&Arc<Vec<Decoration>>>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => {
            a.len() == b.len()
                && a.iter().zip(b.iter()).all(|(a, b)| {
                    (a.from, a.to) == (b.from, b.to)
                        && (&a.id, &a.group, &a.kind) == (&b.id, &b.group, &b.kind)
                        && same_attrs(&a.attrs, &b.attrs)
                })
        }
        _ => false,
    }
}

fn text_change(old: &BlockText, text: &BlockText) -> Option<TextChange> {
    if old == text {
        return None;
    }
    let (old, text) = (old.units(), text.units());
    let mut start = old.iter().zip(text.iter()).take_while(|(a, b)| a == b).count();
    let (mut old_end, mut end) = (old.len(), text.len());
    while old_end > start && end > start && old[old_end - 1] == text[end - 1] {
        old_end -= 1;
        end -= 1;
    }
    // Never cut a surrogate pair in two.
    if start > 0 && (0xd800..0xdc00).contains(&old[start - 1]) {
        start -= 1;
    }
    if old.get(old_end).is_some_and(|unit| (0xdc00..0xe000).contains(unit)) {
        old_end += 1;
        end += 1;
    }
    let insert = text.slice(start as i64, end as i64);
    Some(TextChange { from: start as i64, to: old_end as i64, insert })
}
