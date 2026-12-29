//! A fragment made to match a node, keeping the types of what is still there.

use crate::line_change::text_change;
use plume_state::{Selection, Transaction};
use std::borrow::Cow;
use std::collections::HashMap;

use plume_model::{Mark, Node, Object, Result, Str, Value, compare_deep};
use plume_yjs::{Delta, DeltaOp, Held, Insert, TypeId, TypeKind};

use super::convert::{attributes_of, normalized, plain_name};
use super::kept::Written;
use super::{Binding, Mapped, Mapping};
use crate::safely::safely;
use crate::util::{other, strict_eq};

/// What an object has, or a list by its indexes.
fn entries(value: &Value) -> Cow<'_, Object> {
    match value {
        Value::Object(own) => Cow::Borrowed(own),
        Value::Array(items) => {
            let own = items.iter().enumerate();
            let own = own.map(|(i, item)| (Str::from(i.to_string().as_str()), item.clone()));
            Cow::Owned(Object::from_entries(own.collect()))
        }
        _ => Cow::Owned(Object::new()),
    }
}

fn is_object(value: &Value) -> bool {
    matches!(value, Value::Object(_) | Value::Array(_))
}

/// `equalAttrs`, to which an attribute of null is none.
pub(super) fn equal_attrs(a: &Object, b: &Object) -> bool {
    let held = |own: &Object| own.iter().filter(|(_, own)| !matches!(own, Value::Null)).count();
    held(a) == held(b)
        && a.iter().filter(|(_, own)| !matches!(own, Value::Null)).all(|(key, own)| {
            let theirs = b.get(key).unwrap_or(&Value::Undefined);
            key.is("ychange")
                || strict_eq(own, theirs)
                || (is_object(own)
                    && is_object(theirs)
                    && equal_attrs(&entries(own), &entries(theirs)))
        })
}

/// Older documents may lack attributes that came with a default.
fn equal_mark_attrs(mark: &Mark, stored: &Value) -> bool {
    mark.attrs().iter().all(|(name, value)| {
        let default = || {
            let spec = mark.mark_type().spec().get("attrs").as_object();
            spec.and_then(|spec| spec.get(name)).map_or(&Value::Undefined, |own| own.get("default"))
        };
        let stored = stored.as_object().and_then(|own| own.get(name));
        let stored = stored.filter(|own| !own.is_undefined());
        compare_deep(value, stored.unwrap_or_else(default))
    })
}

fn equal_segment_marks(segment: &Delta, marks: &[Mark], missing_defaults: bool) -> bool {
    let own = segment.attributes.as_ref();
    let mut left: Vec<&(Str, Value)> = own.into_iter().flat_map(|own| own.iter()).collect();
    left.len() == marks.len()
        && marks.iter().all(|mark| {
            let mark_type = mark.mark_type();
            let by_schema = missing_defaults || !mark_type.excludes(mark_type);
            let found = left.iter().position(|(name, attrs)| {
                plain_name(name) == *mark_type.name()
                    && if by_schema {
                        equal_mark_attrs(mark, attrs)
                    } else {
                        equal_attrs(&entries(attrs), mark.attrs())
                    }
            });
            found.map(|at| left.remove(at)).is_some()
        })
}

fn equal_with_defaults(delta: &[Delta], texts: &[Node]) -> bool {
    let (mut index, mut offset) = (0, 0);
    for segment in delta {
        let Insert::Text(insert) = &segment.insert else { return false };
        let Some(node) = texts.get(index) else { return false };
        let Some(text) = node.text().filter(|text| !text.is_empty()) else { return false };
        if !text[offset..].starts_with(insert) || !equal_segment_marks(segment, node.marks(), true)
        {
            return false;
        }
        offset += insert.len();
        if offset == text.len() {
            (index, offset) = (index + 1, 0);
        }
    }
    index == texts.len()
}

pub(super) fn is_identical(mapped: Option<&Mapped>, own: &Mapped) -> bool {
    match (mapped, own) {
        (Some(Mapped::Node(a)), Mapped::Node(b)) => a.ptr_eq(b),
        (Some(Mapped::Texts(a)), Mapped::Texts(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| a.ptr_eq(b))
        }
        _ => false,
    }
}

/// `simpleDiff`: where two texts differ, how much of the first goes and what of the second comes.
fn simple_diff<'a>(a: &[u16], b: &'a [u16]) -> (usize, usize, &'a [u16]) {
    let mut left = a.iter().zip(b).take_while(|(a, b)| a == b).count();
    if left > 0 && (0xd800..0xdc00).contains(&a[left - 1]) {
        left -= 1;
    }
    let most = a.len().min(b.len()) - left;
    let mut right =
        a.iter().rev().zip(b.iter().rev()).take(most).take_while(|(a, b)| a == b).count();
    if right > 0 && (0xdc00..0xe000).contains(&a[a.len() - right]) {
        right -= 1;
    }
    (left, a.len() - left - right, &b[left..b.len() - right])
}

/// A child that is still there, in the fragment and in the node.
#[derive(Clone, Copy)]
struct Anchor {
    y: usize,
    p: usize,
    id: TypeId,
}

/// The children of a fragment and of the node it is to match.
struct Sides<'a> {
    parent: TypeId,
    y: &'a [Option<TypeId>],
    p: &'a [Mapped],
}

/// Children that gave way to others.
struct Instead {
    start: usize,
    elements: Vec<TypeId>,
    nodes: Vec<Node>,
}

struct Changed {
    /// What the change is in, with the nodes they are now, but for an element all of which is to be written.
    around: Vec<(TypeId, Node)>,
    id: TypeId,
    old: Node,
    node: Node,
    /// Set when some of its children gave way to others.
    instead: Option<Instead>,
}

/// The elements of the children that others took the place of, when `update_fragment` pairs those children, and
/// no others, in order: it does where what stands around them stays and has moved.
fn instead(
    (start, old_end, new_end): (usize, usize, usize),
    old: &Node,
    node: &Node,
    element_of: &dyn Fn(usize) -> Option<TypeId>,
) -> Option<Instead> {
    let kept = old.child_count() - (old_end - start);
    // Few enough to look at each.
    let is_removal = new_end == start && kept > 0;
    let is_plain = is_removal || (old_end != old.child_count() && kept >= 2);
    if old_end == new_end || !is_plain || old_end - start > 64 {
        return None;
    }
    let mut elements = Vec::new();
    for index in start..old_end {
        let own = old.maybe_child(index)?;
        let element = element_of(index)?;
        if node.children().any(|other| other.ptr_eq(own)) {
            return None;
        }
        elements.push(element);
    }
    if old_end != old.child_count() {
        element_of(old_end)?;
    }
    if start != 0 {
        element_of(start - 1)?;
    }
    let nodes = node.children().take(new_end).skip(start).cloned().collect();
    Some(Instead { start, elements, nodes })
}

impl Binding {
    pub(super) fn has_name(&self, id: TypeId, node: &Node) -> bool {
        matches!(self.doc.kind(id), TypeKind::XmlElement(name) if name == node.node_type().name())
    }

    fn equal_text(&self, id: TypeId, texts: &[Node], missing_defaults: bool) -> bool {
        let delta = self.doc.delta(id);
        if missing_defaults {
            return equal_with_defaults(&delta, texts);
        }
        delta.len() == texts.len()
            && delta.iter().zip(texts).all(|(segment, node)| {
                matches!(&segment.insert, Insert::Text(text) if Some(text) == node.text())
                    && equal_segment_marks(segment, node.marks(), false)
            })
    }

    fn equal_element_attrs(&self, id: TypeId, node: &Node, missing_defaults: bool) -> bool {
        let mut stored = self.attributes(id);
        if missing_defaults {
            let specs = node.node_type().spec().get("attrs").as_object();
            for (key, spec) in specs.into_iter().flat_map(|specs| specs.iter()) {
                let default = spec.get("default");
                if !crate::util::nullish(default) && stored.get(key).is_none() {
                    stored.set(key.clone(), default.clone());
                }
            }
        }
        equal_attrs(&stored, node.attrs())
    }

    /// `equalYTypePNode`; `strictly`: by what is in them alone, and what an older document lacks is as
    /// the schema has it.
    pub(super) fn equal(&self, id: Option<TypeId>, own: &Mapped, strictly: bool) -> bool {
        let Some(id) = id else { return false };
        match own {
            Mapped::Texts(texts) => self.is_xml_text(id) && self.equal_text(id, texts, strictly),
            Mapped::Node(node) => {
                if !self.has_name(id, node) {
                    return false;
                }
                let content = normalized(node.content());
                self.doc.len(id) == content.len() as u64
                    && self.equal_element_attrs(id, node, strictly)
                    && self.children(id).into_iter().zip(&content).all(|(child, own)| {
                        (!strictly && self.is_mapped(child, own))
                            || self.equal(child, own, strictly)
                    })
            }
        }
    }

    fn is_mapped(&self, id: Option<TypeId>, own: &Mapped) -> bool {
        id.is_some_and(|id| is_identical(self.mapping.get(id), own))
    }

    /// How many children on either end are the same, and whether one of them is mapped.
    fn equality(&self, id: TypeId, node: &Node) -> (usize, bool) {
        let y = self.children(id);
        let p = normalized(node.content());
        let least = y.len().min(p.len());
        let mut mapped = false;
        let mut same = |y: Option<TypeId>, p: &Mapped| {
            if self.is_mapped(y, p) {
                mapped = true;
                return true;
            }
            self.equal(y, p, false)
        };
        let mut left = 0;
        while left < least && same(y[left], &p[left]) {
            left += 1;
        }
        let mut right = 0;
        while left + right < least && same(y[y.len() - right - 1], &p[p.len() - right - 1]) {
            right += 1;
        }
        (left + right, mapped)
    }

    fn update_text(&mut self, id: TypeId, texts: &[Node]) -> Result<()> {
        self.mapping.set(id, Mapped::Texts(texts.to_vec()));
        let mut text = Vec::new();
        // Nulls clear the marks that are no longer there.
        let mut cleared = Object::new();
        for held in self.doc.held(id) {
            match held {
                Held::Text(more) => text.extend(more),
                Held::Format(key, _) => cleared.set(key, Value::Null),
                _ => {}
            }
        }
        let own = |node: &Node| node.text().cloned().unwrap_or_else(|| "".into());
        let wanted: Vec<u16> = texts.iter().flat_map(|node| own(node).to_vec()).collect();
        let (index, remove, insert) = simple_diff(&text, &wanted);
        self.doc.text_delete(id, index as u64, remove as u64)?;
        self.doc.text_insert(id, index as u64, Insert::Text(insert.into()), None)?;
        let retain = |node: &Node| {
            let mut attributes = cleared.clone();
            for (key, value) in attributes_of(node.marks()).iter() {
                attributes.set(key.clone(), value.clone());
            }
            DeltaOp::Retain(own(node).len() as u64, Some(attributes))
        };
        self.doc.apply_delta(id, texts.iter().map(retain).collect())
    }

    fn update_attributes(&mut self, id: TypeId, node: &Node, mapped: Option<&Node>) -> Result<()> {
        let previous = self.attributes(id);
        let attrs = node.attrs();
        for (key, value) in attrs.iter() {
            if matches!(value, Value::Null) {
                self.doc.map_delete(id, key)?;
                continue;
            }
            let before = previous.get(key);
            if strict_eq(before.unwrap_or(&Value::Undefined), value) || key.is("ychange") {
                continue;
            }
            let specs = node.node_type().spec().get("attrs").as_object();
            let spec = specs.and_then(|specs| specs.get(key)).and_then(Value::as_object);
            let default = spec.and_then(|spec| spec.get(&"default".into() as &Str));
            // One that is missing and as the schema has it was so before.
            if let (Some(mapped), Some(default), None) = (mapped, default, before)
                && mapped.node_type() == node.node_type()
                && compare_deep(default, value)
                && mapped.attrs().get(key).is_some_and(|own| compare_deep(own, value))
            {
                continue;
            }
            self.doc.map_set(id, key, plume_yjs::New::Any(value.into()))?;
        }
        for (key, _) in previous.iter() {
            if attrs.get(key).is_none_or(Value::is_undefined) {
                self.doc.map_delete(id, key)?;
            }
        }
        Ok(())
    }

    fn update_matching(&mut self, id: Option<TypeId>, own: &Mapped) -> Result<bool> {
        let Some(id) = id else { return Ok(false) };
        match own {
            Mapped::Texts(texts) if self.is_xml_text(id) => {
                if self.equal_text(id, texts, false) {
                    self.mapping.set(id, own.clone());
                } else {
                    self.update_text(id, texts)?;
                }
                Ok(true)
            }
            Mapped::Node(node) if self.has_name(id, node) => {
                if self.equal(Some(id), own, false) {
                    self.mapping.set(id, own.clone());
                } else {
                    self.update_fragment(id, node)?;
                }
                Ok(true)
            }
            _ => Ok(false),
        }
    }

    fn delete_children(&mut self, id: TypeId, index: usize, count: usize) -> Result<()> {
        if count == 0 {
            return Ok(());
        }
        for child in self.children(id).into_iter().skip(index).take(count).flatten() {
            self.mapping.delete(child);
        }
        self.doc.list_delete(id, index as u64, count as u64)
    }

    /// The longest run of mapped children that are in the same order on both sides.
    fn anchors(&self, sides: &Sides) -> Vec<Anchor> {
        let mut places: HashMap<usize, usize> = HashMap::new();
        for (p, own) in sides.p.iter().enumerate() {
            if let Mapped::Node(node) = own {
                places.entry(node.id()).or_insert(p);
            }
        }
        let found = sides.y.iter().enumerate().filter_map(|(y, id)| {
            let id = (*id)?;
            let p = *places.get(&self.mapping.node(id)?.id())?;
            Some(Anchor { y, p, id })
        });
        let found: Vec<Anchor> = found.collect();
        let mut before: Vec<Option<usize>> = Vec::with_capacity(found.len());
        let mut tails: Vec<usize> = Vec::new();
        for (index, own) in found.iter().enumerate() {
            let low = tails.partition_point(|tail| found[*tail].p < own.p);
            before.push(low.checked_sub(1).map(|low| tails[low]));
            if low == tails.len() {
                tails.push(index);
            } else {
                tails[low] = index;
            }
        }
        let mut anchors = Vec::new();
        let mut next = tails.last().copied();
        while let Some(index) = next {
            anchors.push(found[index]);
            next = before[index];
        }
        anchors.reverse();
        anchors
    }

    /// `reconcileMappedChildren`: false when nothing moved.
    fn reconcile_mapped(&mut self, sides: &Sides) -> Result<bool> {
        let anchors = self.anchors(sides);
        if anchors.len() < 2
            || anchors.iter().all(|anchor| anchor.y == anchor.p)
            || !anchors.iter().all(|anchor| self.is_element(anchor.id))
        {
            return Ok(false);
        }
        let (mut y, mut p) = (0, 0);
        for anchor in anchors {
            self.reconcile_between(sides, (y, anchor.y), (p, anchor.p))?;
            self.update_matching(Some(anchor.id), &sides.p[anchor.p])?;
            (y, p) = (anchor.y + 1, anchor.p + 1);
        }
        self.reconcile_between(sides, (y, sides.y.len()), (p, sides.p.len()))?;
        Ok(true)
    }

    fn reconcile_between(
        &mut self,
        sides: &Sides,
        y: (usize, usize),
        p: (usize, usize),
    ) -> Result<()> {
        let matching = (y.1 - y.0).min(p.1 - p.0);
        for index in 0..matching {
            let at = p.0 + index;
            if !self.update_matching(sides.y[y.0 + index], &sides.p[at])? {
                self.delete_children(sides.parent, at, 1)?;
                self.insert(sides.parent, at, &sides.p[at..=at])?;
            }
        }
        let at = p.0 + matching;
        self.delete_children(sides.parent, at, y.1 - y.0 - matching)?;
        if at < p.1 {
            self.insert(sides.parent, at, &sides.p[at..p.1])?;
        }
        Ok(())
    }

    /// `updateYFragment`, inside a transaction.
    pub fn update_fragment(&mut self, id: TypeId, node: &Node) -> Result<()> {
        #[cfg(test)]
        super::tests::planted()?;
        if self.is_element(id) && !self.has_name(id, node) {
            return Err(other("node name mismatch!"));
        }
        let mapped = self.mapping.node(id).cloned();
        self.mapping.set(id, Mapped::Node(node.clone()));
        if self.is_element(id) {
            self.update_attributes(id, node, mapped.as_ref())?;
            if self.write_seam(id, mapped.as_ref(), node)? {
                return Ok(());
            }
        }
        let p = normalized(node.content());
        let y = self.children(id);
        if self.reconcile_mapped(&Sides { parent: id, y: &y, p: &p })? {
            return Ok(());
        }
        let least = y.len().min(p.len());
        let (mut left, mut right) = (0, 0);
        while left < least && self.keep_equal(y[left], &p[left]) {
            left += 1;
        }
        while right + left + 1 < least
            && self.keep_equal(y[y.len() - right - 1], &p[p.len() - right - 1])
        {
            right += 1;
        }
        while y.len() > left + right && p.len() > left + right {
            let (left_y, left_p) = (y[left], &p[left]);
            let (right_y, right_p) = (y[y.len() - right - 1], &p[p.len() - right - 1]);
            if let (Some(id), Mapped::Texts(texts)) = (left_y, left_p)
                && self.is_xml_text(id)
            {
                if !self.equal_text(id, texts, false) {
                    self.update_text(id, texts)?;
                }
                left += 1;
                continue;
            }
            let matching = |id: Option<TypeId>, own: &Mapped| match (id, own) {
                (Some(id), Mapped::Node(node)) => {
                    self.has_name(id, node).then(|| (id, node.clone()))
                }
                _ => None,
            };
            let mut on_left = matching(left_y, left_p);
            let mut on_right = matching(right_y, right_p);
            if let (Some((left_id, left_node)), Some((right_id, right_node))) =
                (&on_left, &on_right)
            {
                let (left_same, left_mapped) = self.equality(*left_id, left_node);
                let (right_same, right_mapped) = self.equality(*right_id, right_node);
                // A mapped child says more than equal content.
                let to_right =
                    if left_mapped == right_mapped { left_same < right_same } else { right_mapped };
                if to_right {
                    on_left = None;
                } else {
                    on_right = None;
                }
            }
            if let Some((id, node)) = on_left {
                self.update_fragment(id, &node)?;
                left += 1;
            } else if let Some((id, node)) = on_right {
                self.update_fragment(id, &node)?;
                right += 1;
            } else {
                self.delete_children(id, left, 1)?;
                self.insert(id, left, &p[left..=left])?;
                left += 1;
            }
        }
        let rest = y.len() - left - right;
        match y[..] {
            // The text stays, so that positions in an emptied block still are somewhere.
            [Some(text)] if p.is_empty() && self.is_xml_text(text) => {
                self.mapping.delete(text);
                self.doc.text_delete(text, 0, self.doc.text_len(text))?;
            }
            _ => self.delete_children(id, left, rest)?,
        }
        if left + right < p.len() {
            self.insert(id, left, &p[left..p.len() - right])?;
        }
        Ok(())
    }

    /// Whether a child is as it was or equal, which it is then mapped to.
    fn keep_equal(&mut self, id: Option<TypeId>, own: &Mapped) -> bool {
        let Some(id) = id else { return false };
        if is_identical(self.mapping.get(id), own) {
            return true;
        }
        let equal = self.equal(Some(id), own, false);
        if equal {
            self.mapping.set(id, own.clone());
        }
        equal
    }

    /// The innermost node that holds all a change did, each node around it being as it was but for that one
    /// child; none where only `update_fragment`'s passes over the whole fragment will do.
    fn changed_in(&self, before: &Node, after: &Node) -> Option<Changed> {
        let mut changed = Changed {
            around: Vec::new(),
            id: self.root,
            old: before.clone(),
            node: after.clone(),
            instead: None,
        };
        loop {
            let Changed { id, old, node, .. } = &changed;
            let element_of = |index: usize| {
                if *id == self.root {
                    self.type_at(before, index)
                } else {
                    self.element_at(*id, old, index)
                }
            };
            let range =
                if old.is_textblock() { None } else { old.content().change_to(node.content()) };
            if let Some((start, old_end, new_end)) = range {
                let is_one = old_end == start + 1 && new_end == start + 1;
                let both = old.maybe_child(start).zip(node.maybe_child(start));
                let both = both.filter(|(was, is)| is_one && was.node_type() == is.node_type());
                let inner = both.and_then(|both| Some((element_of(start)?, both)));
                if let Some((element, (was, is))) = inner {
                    let (was, is) = (was.clone(), is.clone());
                    let goes_on = was.same_markup(&is);
                    if *id != self.root {
                        changed.around.push((changed.id, changed.node));
                    }
                    (changed.id, changed.old, changed.node) = (element, was, is);
                    if goes_on {
                        continue;
                    }
                } else if let Some(instead) =
                    instead((start, old_end, new_end), old, node, &element_of)
                {
                    if *id != self.root {
                        changed.around.push((changed.id, changed.node.clone()));
                    }
                    changed.instead = Some(instead);
                    return Some(changed);
                }
            }
            return (changed.id != self.root).then_some(changed);
        }
    }

    /// Has the mapping hold the page's own nodes. `update_fragment` leaves the old ones in it below a node that
    /// has new ones that say the same.
    fn follow(&mut self, id: TypeId, old: Option<&Node>, node: &Node) {
        self.mapping.set(id, Mapped::Node(node.clone()));
        if node.is_textblock() || node.is_leaf() {
            return;
        }
        let range = match old {
            Some(old) => old.content().change_to(node.content()),
            None => Some((0, 0, usize::MAX)),
        };
        let Some((start, old_end, new_end)) = range else { return };
        let children = self.children(id);
        if children.len() != node.child_count() {
            return;
        }
        let here = children.into_iter().zip(node.children()).enumerate();
        for (index, (element, child)) in here.take(new_end).skip(start) {
            let Some(element) = element.filter(|element| self.has_name(*element, child)) else {
                continue;
            };
            let was = old.filter(|_| index < old_end).and_then(|old| old.maybe_child(index));
            if !was.is_some_and(|was| was.ptr_eq(child)) {
                self.follow(element, was, child);
            }
        }
    }

    /// What the blocks of the page are after a change that moved, joined, split or took away some; what they say is
    /// left to `update_fragment`. False where only words changed.
    fn write_blocks(&mut self, tr: &Transaction, selection: &Selection) -> Result<bool> {
        let Some(kept) = self.keep_blocks(tr, selection)? else { return Ok(false) };
        self.mapping.set(self.root, Mapped::Node(tr.doc.clone()));
        for (element, node) in kept.around {
            self.mapping.set(element, Mapped::Node(node));
        }
        for Written { element, node, .. } in &kept.changed {
            self.update_fragment(*element, node)?;
        }
        for Written { element, old, node, .. } in &kept.changed {
            self.follow(*element, old.as_ref(), node);
        }
        self.note_lost(kept.lost, tr)?;
        Ok(true)
    }

    /// `reconcileUnanchoredChildren`
    fn replace_some(&mut self, id: TypeId, instead: &Instead) -> Result<()> {
        let Instead { start, elements, nodes } = instead;
        let nodes: Vec<Mapped> = nodes.iter().cloned().map(Mapped::Node).collect();
        let paired = elements.len().min(nodes.len());
        for index in 0..paired {
            if self.update_matching(Some(elements[index]), &nodes[index])? {
                continue;
            }
            self.delete_children(id, start + index, 1)?;
            self.insert(id, start + index, &nodes[index..=index])?;
        }
        self.delete_children(id, start + paired, elements.len() - paired)?;
        if paired < nodes.len() {
            self.insert(id, start + paired, &nodes[paired..])?;
        }
        Ok(())
    }

    /// Writes a transaction. After an error all of the page is compared, without the notes that a block is
    /// written, which come before it is.
    pub fn write(&mut self, tr: &Transaction, selection: &Selection) {
        let written = self.write_change(tr, selection);
        if safely("what was typed is written again", written).is_some() {
            return;
        }
        self.mapping = Mapping::default();
        let written = self.update_fragment(self.root, &tr.doc);
        if safely("what was typed is not written", written).is_none() {
            self.mapping = Mapping::default();
        }
    }

    /// As `updateYFragment` does, without its passes over the children of all that the change is in.
    fn write_change(&mut self, tr: &Transaction, selection: &Selection) -> Result<()> {
        let changed = self.changed_in(tr.before(), &tr.doc);
        let is_line = |own: &Changed| own.old.is_textblock() && own.instead.is_none();
        if !changed.as_ref().is_some_and(is_line) && self.write_blocks(tr, selection)? {
            return Ok(());
        }
        if self.write_prepended(tr)? {
            return Ok(());
        }
        let Some(changed) = changed else {
            self.update_fragment(self.root, &tr.doc)?;
            self.follow(self.root, Some(tr.before()), &tr.doc);
            return Ok(());
        };
        self.mapping.set(self.root, Mapped::Node(tr.doc.clone()));
        let Changed { around, id, old, node, instead } = changed;
        for (outer, node) in around {
            self.mapping.set(outer, Mapped::Node(node));
        }
        let Some(instead) = instead else {
            self.update_fragment(id, &node)?;
            self.follow(id, Some(&old), &node);
            return Ok(());
        };
        self.replace_some(id, &instead)?;
        for (index, (element, now)) in instead.elements.iter().zip(&instead.nodes).enumerate() {
            if self.has_name(*element, now) {
                self.follow(*element, old.maybe_child(instead.start + index), now);
            }
        }
        Ok(())
    }

    /// A line that has two texts side by side, as two people who begin to type in one empty line leave them,
    /// each letter in the text it is in: `update_fragment` makes one of them, also of a line that did not
    /// change, which takes away what someone else is writing in the other. Text on the seam belongs to the one
    /// before it. False for any other line, and where more than text changed.
    pub(super) fn write_seam(
        &mut self,
        line: TypeId,
        before: Option<&Node>,
        after: &Node,
    ) -> Result<bool> {
        let children = self.children(line);
        let is_text = |id: &Option<TypeId>| id.is_some_and(|id| self.is_xml_text(id));
        let is_seam = children.windows(2).any(|two| two.iter().all(is_text));
        let Some(before) = before.filter(|_| is_seam) else { return Ok(false) };
        if before.ptr_eq(after) || before.content() == after.content() {
            return Ok(true);
        }
        let Some(change) = text_change(before, after)? else { return Ok(false) };
        let mut runs = Vec::new();
        let mut end = 0;
        for child in children {
            let start = end;
            match child.filter(|child| self.is_xml_text(*child)) {
                Some(text) => {
                    end += self.doc.len(text) as i64;
                    runs.push((text, start, end));
                }
                None => end += child.and_then(|id| self.mapping.size(id)).unwrap_or(1),
            }
        }
        let (from, to) = (change.from, change.to);
        let into = runs.iter().find(|(_, start, end)| *start <= from && from <= *end).copied();
        let into = into.filter(|_| end == before.content().size());
        let Some((into, into_start, _)) = into else { return Ok(false) };
        let gone = before.slice(from, to)?.content;
        let letters = |nodes: &mut dyn Iterator<Item = &Node>| -> Vec<u16> {
            nodes.filter_map(Node::text).flat_map(|text| text.to_vec()).collect()
        };
        if letters(&mut gone.children()) == letters(&mut change.text.iter()) {
            // Only marks changed. Letters written again would be others' letters deleted.
            let mut none = Object::new();
            for node in gone.children() {
                for (name, _) in attributes_of(node.marks()).iter() {
                    none.set(name.clone(), Value::Null);
                }
            }
            let mut start = from;
            for node in &change.text {
                let stop = start + node.node_size();
                let mut marks = none.clone();
                for (name, value) in attributes_of(node.marks()).iter() {
                    marks.set(name.clone(), value.clone());
                }
                for (text, run_start, run_end) in &runs {
                    let (first, last) = (start.max(*run_start), stop.min(*run_end));
                    if last > first {
                        let at = (first - run_start) as u64;
                        self.doc.text_format(*text, at, (last - first) as u64, marks.clone())?;
                    }
                }
                start = stop;
            }
            for (text, ..) in runs {
                self.mapping.delete(text);
            }
            return Ok(true);
        }
        for (text, start, end) in &runs {
            let (first, last) = (from.max(*start), to.min(*end));
            if last > first {
                self.doc.text_delete(*text, (first - start) as u64, (last - first) as u64)?;
            }
        }
        let mut at = (from - into_start) as u64;
        for node in &change.text {
            let text = node.text().cloned().unwrap_or_else(|| "".into());
            let marks = attributes_of(node.marks());
            self.doc.text_insert(into, at, Insert::Text(text), Some(marks))?;
            at += node.node_size() as u64;
        }
        for (text, ..) in runs {
            self.mapping.delete(text);
        }
        Ok(true)
    }
}
