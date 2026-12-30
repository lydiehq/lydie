//! A line put in before one that stays: that one keeps its type, where matching from the start would
//! give it to the new one.

use std::collections::HashSet;

use plume_model::{Attrs, Node, ResolvedPos, Result, Value, compare_deep};
use plume_state::Transaction;
use plume_transform::{Mappable, Step};
use plume_yjs::{New, TypeId};

use super::convert::{inserts, normalized};
use super::{Binding, Mapped};
use crate::util::nullish;

/// The children one node has that another had not, when all the others are the same and the one looked
/// at is at `after_index`.
fn added(
    before: &Node,
    after: &Node,
    before_index: usize,
    after_index: usize,
) -> Option<Vec<(usize, Node)>> {
    if !before.same_markup(after) || after.child_count() < before.child_count() {
        return None;
    }
    let original: HashSet<usize> = before.children().map(Node::id).collect();
    let mut additions = Vec::new();
    let mut index = 0;
    for (new_index, node) in after.children().enumerate() {
        let retained = new_index == after_index;
        if retained || before.maybe_child(index).is_some_and(|own| own.ptr_eq(node)) {
            if retained != (index == before_index) {
                return None;
            }
            index += 1;
        } else if original.contains(&node.id()) {
            return None;
        } else {
            additions.push((new_index, node.clone()));
        }
    }
    (index == before.child_count()).then_some(additions)
}

/// The start of the text block a step put something before.
fn start_of_step(tr: &Transaction, index: usize) -> Result<Option<ResolvedPos>> {
    let Step::Replace(step) = &tr.steps[index] else { return Ok(None) };
    let before = tr.docs[index].resolve(step.to)?;
    let is_start = before.parent().is_textblock() && before.parent_offset() == 0;
    let puts_before = if step.from == step.to {
        step.slice.open_start != 0
    } else {
        is_start && step.from == before.before(before.depth())?
    };
    Ok((is_start && puts_before).then_some(before))
}

fn start_in(tr: &Transaction) -> Result<Option<ResolvedPos>> {
    for index in 0..tr.steps.len() {
        let Some(before) = start_of_step(tr, index)? else { continue };
        if before.parent().content().size() == 0 {
            continue;
        }
        if index == 0 {
            return Ok(Some(before));
        }
        let back = tr.mapping.invert().slice_from(tr.mapping.maps().len() - index);
        let position = back.map_result(before.pos(), 1);
        if position.deleted() {
            continue;
        }
        let original = tr.before().resolve(position.pos)?;
        if original.parent_offset() == 0 && original.parent() == before.parent() {
            return Ok(Some(original));
        }
    }
    Ok(None)
}

/// The start of the block that stays, and where it is after the transaction.
fn retained(tr: &Transaction) -> Result<Option<(ResolvedPos, ResolvedPos)>> {
    let Some(before) = start_in(tr)? else { return Ok(None) };
    let start = tr.mapping.map_result(before.pos(), 1);
    let end = tr.mapping.map_result(before.end(before.depth())?, -1);
    if start.deleted() || end.deleted() {
        return Ok(None);
    }
    let after = tr.doc.resolve(start.pos)?;
    let (own, now) = (before.parent(), after.parent());
    let size = now.content().size();
    let same = after.depth() == before.depth()
        && now.node_type() == own.node_type()
        && now.marks().same_set(own.marks())
        && after.end(after.depth())? == end.pos
        && now.content().cut(after.parent_offset(), size)? == *own.content();
    Ok(same.then_some((before, after)))
}

struct Plan {
    parent: TypeId,
    next: Node,
    additions: Vec<(usize, Node)>,
}

impl Binding {
    fn plans(
        &self,
        before: &ResolvedPos,
        after: &ResolvedPos,
    ) -> Result<Option<(TypeId, Vec<Plan>)>> {
        let mut parent = self.root;
        let mut plans = Vec::new();
        for depth in 0..before.depth() {
            let previous = before.node(depth)?;
            let children = self.children(parent);
            let is_as_it_was = |(child, node): (&Option<TypeId>, &Node)| {
                child.and_then(|id| self.mapping.node(id)).is_some_and(|own| own.ptr_eq(node))
            };
            if children.len() != previous.child_count()
                || !children.iter().zip(previous.children()).all(is_as_it_was)
            {
                return Ok(None);
            }
            let next = after.node(depth)?;
            let (old_index, new_index) = (before.index(depth)?, after.index(depth)?);
            let additions = added(previous, next, old_index, new_index);
            let child = children.get(old_index).copied().flatten();
            let child = child.filter(|child| self.is_element(*child));
            let (Some(additions), Some(child)) = (additions, child) else { return Ok(None) };
            plans.push(Plan { parent, next: next.clone(), additions });
            parent = child;
        }
        Ok((!plans.is_empty()).then_some((parent, plans)))
    }

    fn update_retained(&mut self, id: TypeId, before: &Attrs, after: &Attrs) -> Result<()> {
        let more = after.iter().filter(|(key, _)| before.get(key).is_none());
        for (key, _) in before.iter().chain(more) {
            let value = after.get(key).unwrap_or(&Value::Undefined);
            let old = before.get(key).unwrap_or(&Value::Undefined);
            if key.is("ychange") || compare_deep(old, value) {
                continue;
            }
            if nullish(value) {
                self.doc.map_delete(id, key)?;
            } else {
                self.doc.map_set(id, key, New::Any(value.into()))?;
            }
        }
        Ok(())
    }

    /// `preservePrependedTextblock`: whether the transaction was one of these, which is then written.
    pub fn write_prepended(&mut self, tr: &Transaction) -> Result<bool> {
        let Some((before, after)) = retained(tr)? else { return Ok(false) };
        let Some((original, plans)) = self.plans(&before, &after)? else { return Ok(false) };
        let own = before.parent();
        // `plans` found its node to be the one it has.
        if !self.equal(Some(original), &Mapped::Node(own.clone()), true)
            && !self.write_seam(original, Some(own), own)?
        {
            return Ok(false);
        }
        let index = after.index(after.depth() - 1)?;
        if !plans.last().is_some_and(|plan| plan.additions.iter().any(|(own, _)| *own < index)) {
            return Ok(false);
        }
        let now = after.parent();
        if after.parent_offset() > 0 {
            let mut prefix = normalized(&now.content().cut(0, after.parent_offset())?);
            let first = self.children(original).first().copied().flatten();
            if let Some(first) = first.filter(|first| self.is_xml_text(*first))
                && let Some(Mapped::Texts(trailing)) = prefix.last()
            {
                self.doc.apply_delta(first, inserts(trailing))?;
                prefix.pop();
                if let Some(own) = normalized(now.content()).into_iter().nth(prefix.len()) {
                    self.mapping.set(first, own);
                }
            }
            if !prefix.is_empty() {
                self.insert(original, 0, &prefix)?;
            }
        }
        self.update_retained(original, before.parent().attrs(), now.attrs())?;
        self.mapping.set(original, Mapped::Node(now.clone()));
        for Plan { parent, next, additions } in plans {
            for (index, node) in additions {
                self.insert(parent, index, &[Mapped::Node(node)])?;
            }
            self.mapping.set(parent, Mapped::Node(next));
        }
        Ok(true)
    }
}
