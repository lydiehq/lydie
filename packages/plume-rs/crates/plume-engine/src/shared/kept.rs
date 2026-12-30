//! packages/plume-yjs/src/kept-blocks.ts: a block that is still on the page after a change keeps its Yjs item,
//! whatever it says and wherever it now stands. What someone else is typing in it is in that item.

use std::collections::{HashMap, HashSet, VecDeque};

use plume_model::{Node, Result, Str};
use plume_state::{Selection, Transaction};
use plume_transform::Mappable;
use plume_yjs::{Id, New, TypeId, TypeKind};

use super::Binding;

/// Something in the page that holds no other blocks: a line, a divider, an emptied container.
#[derive(Clone, Debug)]
pub(super) struct Leaf {
    pub node: Node,
    pub pos: i64,
}

/// With the leaves in it: `lo` to `hi`.
struct Block {
    node: Node,
    pos: i64,
    lo: usize,
    hi: usize,
    kids: Vec<Block>,
}

/// Which leaf of the new page an old one is, and whether it was taken out and put in there.
#[derive(Clone, Copy)]
struct Fate {
    to: Option<usize>,
    is_moved: bool,
    /// Its words went into that one, which is another's.
    is_in: bool,
    is_own: bool,
}

/// Letters side by side, of one client, and where in their line.
#[derive(Clone, Copy, Debug)]
pub(super) struct Run {
    pub first: Id,
    pub len: u64,
    pub offset: i64,
}

#[derive(Clone, Debug)]
pub(super) struct OldText {
    pub id: TypeId,
    pub start: i64,
    pub runs: Vec<Run>,
}

/// A line whose item went, and the one its words are in.
pub(super) struct Lost {
    pub leaf: Leaf,
    pub line: TypeId,
    pub texts: Vec<OldText>,
    pub to: Leaf,
    pub is_moved: bool,
    /// Of an empty line that was taken away: where in the other one.
    pub at: Option<i64>,
}

/// An element that has another node than before, or is new and empty.
pub(super) struct Written {
    pub element: TypeId,
    pub old: Option<Node>,
    pub node: Node,
    pos: i64,
}

#[derive(Default)]
pub(super) struct Kept {
    /// What is left to write, from the top.
    pub changed: Vec<Written>,
    /// What those are in, the outermost first.
    pub around: Vec<(TypeId, Node)>,
    pub lost: Vec<Lost>,
}

fn is_leaf(node: &Node) -> bool {
    node.is_textblock() || node.is_atom() || node.child_count() == 0
}

fn blocks_in(
    parent: &Node,
    start: i64,
    (from, to): (usize, usize),
    leaves: &mut Vec<Leaf>,
) -> Vec<Block> {
    let mut blocks = Vec::new();
    let mut pos = start;
    for (index, node) in parent.children().take(to).enumerate() {
        if index >= from {
            let lo = leaves.len();
            let mut kids = Vec::new();
            if is_leaf(node) {
                leaves.push(Leaf { node: node.clone(), pos });
            } else {
                kids = blocks_in(node, pos + 1, (0, node.child_count()), leaves);
            }
            blocks.push(Block { node: node.clone(), pos, lo, hi: leaves.len(), kids });
        }
        pos += node.node_size();
    }
    blocks
}

fn line_around(leaves: &[Leaf], pos: i64) -> Option<usize> {
    let after = leaves.partition_point(|leaf| leaf.pos < pos);
    let index = after.checked_sub(1)?;
    let Leaf { node, pos: start } = &leaves[index];
    (pos < start + node.node_size() && node.is_textblock()).then_some(index)
}

fn fates_of(
    old: &[Leaf],
    now: &[Leaf],
    tr: &Transaction,
    selection: &Selection,
) -> Result<Vec<Fate>> {
    let mapping = &tr.mapping;
    let is_own = |Leaf { node, pos }: &Leaf| {
        *pos <= selection.to() && pos + node.node_size() > selection.from()
    };
    let mut taken: HashSet<usize> = HashSet::new();
    let mut objects: HashMap<usize, usize> = HashMap::new();
    for (index, leaf) in now.iter().enumerate() {
        objects.entry(leaf.node.id()).or_insert(index);
    }
    let mut fates: Vec<Option<Fate>> = Vec::with_capacity(old.len());
    for leaf in old {
        let to = objects.get(&leaf.node.id()).copied().filter(|to| taken.insert(*to));
        fates.push(to.map(|to| {
            let is_moved = if leaf.node.is_textblock() {
                mapping.map_result(leaf.pos + 1, 1).deleted_across()
            } else {
                mapping.map_result(leaf.pos, 1).deleted_after()
            };
            Fate { to: Some(to), is_moved, is_in: false, is_own: is_own(leaf) }
        }));
    }
    let mut others: Vec<usize> = (0..old.len()).collect();
    others.sort_by_key(|index| is_own(&old[*index]));
    for index in others {
        let Leaf { node, pos } = &old[index];
        if fates[index].is_some() || !node.is_textblock() {
            continue;
        }
        let start = mapping.map_result(pos + 1, 1);
        let end = mapping.map_result(pos + node.node_size() - 1, -1);
        if start.deleted_across() && end.deleted_across() {
            continue;
        }
        let (first, last) = (line_around(now, start.pos), line_around(now, end.pos));
        let mut to = first.or(last);
        // Split in two: the first, unless none of the words are in it.
        if let (Some(first), Some(last)) = (first, last)
            && first != last
            && start.pos == now[first].pos + now[first].node.node_size() - 1
        {
            to = Some(last);
        }
        let Some(to) = to else { continue };
        let is_in = !taken.insert(to);
        fates[index] =
            Some(Fate { to: Some(to), is_moved: false, is_in, is_own: is_own(&old[index]) });
    }
    // Taken out and put in again as a copy. Only what this very change put in is looked at.
    let name_of = |leaf: &Leaf| -> Result<(Str, Vec<u16>)> {
        Ok((leaf.node.node_type().name().clone(), leaf.node.text_content()?))
    };
    let mut copies: HashMap<(Str, Vec<u16>), VecDeque<usize>> = HashMap::new();
    for (index, leaf) in now.iter().enumerate().filter(|(index, _)| !taken.contains(index)) {
        copies.entry(name_of(leaf)?).or_default().push_back(index);
    }
    let mut all = Vec::with_capacity(old.len());
    for (leaf, fate) in old.iter().zip(fates) {
        if let Some(fate) = fate {
            all.push(fate);
            continue;
        }
        let some = copies.get_mut(&name_of(leaf)?);
        let to = some.and_then(|some| {
            let at = some.iter().position(|copy| now[*copy].node == leaf.node)?;
            some.remove(at)
        });
        all.push(Fate { to, is_moved: to.is_some(), is_in: false, is_own: is_own(leaf) });
    }
    Ok(all)
}

type Pairs = Vec<(usize, usize)>;

/// Which blocks of one place are which of another's, in order, for the most lines that keep their items: Yjs can
/// neither move an item nor put it in another.
struct Planner<'a> {
    fates: &'a [Fate],
    known: HashMap<(usize, usize), i64>,
}

struct Pair {
    i: usize,
    j: usize,
    sum: i64,
    before: Option<usize>,
}

fn address(block: &Block) -> usize {
    std::ptr::from_ref(block) as usize
}

impl Planner<'_> {
    fn weigh(&mut self, old: &Block, now: &Block) -> i64 {
        if old.node.node_type() != now.node.node_type() {
            return 0;
        }
        if is_leaf(&old.node) || is_leaf(&now.node) {
            let fate = self.fates[old.lo];
            let is_same =
                is_leaf(&old.node) && is_leaf(&now.node) && !fate.is_in && fate.to == Some(now.lo);
            let weight = if fate.is_moved { 500 } else { 1000 };
            return if is_same { weight - if fate.is_own { 100 } else { 0 } } else { 0 };
        }
        let key = (address(old), address(now));
        if let Some(weight) = self.known.get(&key) {
            return *weight;
        }
        let weight = 1 + self.plan(&old.kids, &now.kids).0;
        self.known.insert(key, weight);
        weight
    }

    fn plan(&mut self, old: &[Block], now: &[Block]) -> (i64, Pairs) {
        let mut all: Vec<Pair> = Vec::new();
        // The best that ends at or before each block of the new place (a Fenwick tree).
        let mut best: Vec<Option<usize>> = vec![None; now.len() + 1];
        let up_to = |all: &[Pair], best: &[Option<usize>], j: usize| {
            let mut found: Option<usize> = None;
            let mut at = j;
            while at > 0 {
                if let Some(own) = best[at]
                    && found.is_none_or(|found| all[own].sum > all[found].sum)
                {
                    found = Some(own);
                }
                at &= at - 1;
            }
            found
        };
        let holding = |leaf: usize| {
            let at = now.partition_point(|block| block.hi <= leaf);
            now.get(at).is_some_and(|block| block.lo <= leaf).then_some(at)
        };
        for (i, block) in old.iter().enumerate() {
            let held = self.fates[block.lo..block.hi].iter().filter_map(|fate| fate.to);
            let mut some: Vec<usize> = held.filter_map(holding).collect();
            // The last first: a block is one of them only.
            some.sort_unstable_by(|a, b| b.cmp(a));
            some.dedup();
            for j in some {
                let weight = self.weigh(block, &now[j]);
                if weight == 0 {
                    continue;
                }
                let before = up_to(&all, &best, j);
                let sum = weight + before.map_or(0, |before| all[before].sum);
                all.push(Pair { i, j, sum, before });
                let mut at = j + 1;
                while at <= now.len() {
                    if best[at].is_none_or(|own| sum > all[own].sum) {
                        best[at] = Some(all.len() - 1);
                    }
                    at += at.isolate_lowest_one();
                }
            }
        }
        let last = up_to(&all, &best, now.len());
        let mut pairs = Vec::new();
        let mut next = last;
        while let Some(at) = next {
            pairs.push((all[at].i, all[at].j));
            next = all[at].before;
        }
        pairs.reverse();
        (last.map_or(0, |last| all[last].sum), pairs)
    }
}

struct Plan<'a> {
    planner: Planner<'a>,
    fates: &'a [Fate],
    came_from: HashSet<usize>,
    now: &'a [Leaf],
    /// Only empty lines were taken away: nobody deleted what someone is writing in one.
    is_only_empty: bool,
    tr: &'a Transaction,
    kept: Kept,
}

impl Plan<'_> {
    fn is_gone(&self, block: &Block) -> bool {
        self.fates[block.lo..block.hi].iter().all(|fate| fate.to.is_none())
    }

    fn is_new(&self, block: &Block) -> bool {
        (block.lo..block.hi).all(|leaf| !self.came_from.contains(&leaf))
    }

    /// Those that are gone and those that are new between two that stay, of one kind, are written one into the
    /// other: words typed anew over a line are a change to it.
    fn with_replaced(&self, pairs: Pairs, old: &[Block], now: &[Block]) -> Pairs {
        let mut all = Vec::new();
        let (mut i, mut j) = (0, 0);
        for (next_old, next_now) in pairs.into_iter().chain([(old.len(), now.len())]) {
            while i < next_old && j < next_now {
                if !self.is_gone(&old[i]) {
                    i += 1;
                } else if !self.is_new(&now[j])
                    || old[i].node.node_type() != now[j].node.node_type()
                {
                    j += 1;
                } else {
                    all.push((i, j));
                    (i, j) = (i + 1, j + 1);
                }
            }
            if next_old < old.len() || next_now < now.len() {
                all.push((next_old, next_now));
            }
            (i, j) = (next_old + 1, next_now + 1);
        }
        all
    }
}

/// The line from a position on, or the last before it, and where in it that is.
fn line_beside(doc: &Node, from: i64) -> Option<(Leaf, i64)> {
    let (mut next, mut last) = (None, None);
    doc.descendants(|node, pos, _, _| {
        if next.is_some() {
            return false;
        }
        if !node.is_textblock() {
            return true;
        }
        let line = Some(Leaf { node: node.clone(), pos });
        if pos >= from {
            next = line;
        } else {
            last = line;
        }
        false
    });
    next.map(|next| (next, 0)).or_else(|| {
        last.map(|last| {
            let size = last.node.content().size();
            (last, size)
        })
    })
}

impl Binding {
    /// The elements of all children, when the page's own and the document's are the same ones.
    fn elements_of(&self, holder: TypeId, node: &Node) -> Option<Vec<TypeId>> {
        let children: Option<Vec<TypeId>> = self.children(holder).into_iter().collect();
        children.filter(|own| {
            own.len() == node.child_count()
                && own.iter().zip(node.children()).all(|(id, child)| self.has_name(*id, child))
        })
    }

    pub(super) fn texts_of(&self, line: TypeId, node: &Node) -> Vec<OldText> {
        let mut objects = node.children().filter(|child| !child.is_text());
        let mut texts = Vec::new();
        let mut start = 0;
        for child in self.children(line) {
            let Some(id) = child.filter(|child| self.is_xml_text(*child)) else {
                start += objects.next().map_or(1, Node::node_size);
                continue;
            };
            let mut offset = start;
            let runs = self.doc.runs(id).into_iter().map(|(first, len)| {
                let run = Run { first, len, offset };
                offset += len as i64;
                run
            });
            texts.push(OldText { id, start, runs: runs.collect() });
            start += self.doc.len(id) as i64;
        }
        texts
    }

    fn lose(&self, element: TypeId, block: &Block, plan: &mut Plan) {
        if !block.node.is_textblock() {
            let inside = self.elements_of(element, &block.node).unwrap_or_default();
            for (inner, kid) in inside.into_iter().zip(&block.kids) {
                self.lose(inner, kid, plan);
            }
            return;
        }
        let fate = plan.fates[block.lo];
        let leaf = Leaf { node: block.node.clone(), pos: block.pos };
        let Some(to) = fate.to else {
            let from = plan.tr.mapping.map_result(block.pos, 1).pos;
            if plan.is_only_empty
                && let Some((to, at)) = line_beside(&plan.tr.doc, from)
            {
                let (texts, at) = (Vec::new(), Some(at));
                plan.kept.lost.push(Lost { leaf, line: element, texts, to, is_moved: false, at });
            }
            return;
        };
        let to = plan.now[to].clone();
        if to.node.is_textblock() {
            let texts = self.texts_of(element, &block.node);
            let is_moved = fate.is_moved;
            plan.kept.lost.push(Lost { leaf, line: element, texts, to, is_moved, at: None });
        }
    }

    fn drop_blocks(&mut self, into: TypeId, at: u64, gone: &[TypeId]) -> Result<()> {
        if gone.is_empty() {
            return Ok(());
        }
        gone.iter().for_each(|element| self.mapping.delete(*element));
        self.doc.list_delete(into, at, gone.len() as u64)
    }

    fn place_blocks(
        &mut self,
        (into, node, first): (TypeId, &Node, usize),
        (a, b): (&[Block], &[Block]),
        plan: &mut Plan,
    ) -> Result<()> {
        let elements = self.elements_of(into, node);
        let elements = elements.ok_or_else(|| crate::util::missing("the elements of a block"))?;
        let elements = &elements[first..];
        let pairs = plan.planner.plan(a, b).1;
        let pairs = plan.with_replaced(pairs, a, b);
        let stays: HashSet<usize> = pairs.iter().map(|(i, _)| *i).collect();
        let partner: HashMap<usize, usize> = pairs.into_iter().map(|(i, j)| (j, i)).collect();
        for (i, block) in a.iter().enumerate().filter(|(i, _)| !stays.contains(i)) {
            self.lose(elements[i], block, plan);
        }
        let (mut at, mut next) = (first as u64, 0);
        let mut inner = Vec::new();
        for (j, block) in b.iter().enumerate() {
            let Some(i) = partner.get(&j).copied() else {
                // What goes before the next that stays goes first, so that the new are where the old were.
                let to = (next..a.len()).find(|i| stays.contains(i)).unwrap_or(a.len()).max(next);
                self.drop_blocks(into, at, &elements[next..to])?;
                next = to;
                let kind = TypeKind::XmlElement(block.node.node_type().name().clone());
                let element = self.doc.create(kind);
                self.doc.list_insert(into, at, vec![New::Type(element)])?;
                at += 1;
                let node = block.node.clone();
                plan.kept.changed.push(Written { element, old: None, node, pos: block.pos });
                continue;
            };
            self.drop_blocks(into, at, &elements[next..i.max(next)])?;
            next = i + 1;
            at += 1;
            let (element, was) = (elements[i], &a[i]);
            if was.node.ptr_eq(&block.node) {
                continue;
            }
            let is_holder = !was.kids.is_empty()
                && !block.kids.is_empty()
                && self.elements_of(element, &was.node).is_some();
            let node = block.node.clone();
            if !is_holder || !was.node.same_markup(&node) {
                let (old, node) = (Some(was.node.clone()), node.clone());
                plan.kept.changed.push(Written { element, old, node, pos: block.pos });
            }
            if is_holder {
                plan.kept.around.push((element, node));
                inner.push((element, was, block));
            }
        }
        self.drop_blocks(into, at, &elements[next.min(a.len())..a.len()])?;
        for (element, was, block) in inner {
            self.place_blocks((element, &was.node, 0), (&was.kids, &block.kids), plan)?;
        }
        Ok(())
    }

    /// Takes the elements away that are gone and puts empty ones where there are new blocks, so that each block of
    /// the new page has its own element. None where nothing but words changed, or where the page and the document
    /// are not in step.
    pub(super) fn keep_blocks(
        &mut self,
        tr: &Transaction,
        selection: &Selection,
    ) -> Result<Option<Kept>> {
        let (mut old, mut now) = (tr.before().clone(), tr.doc.clone());
        let (mut start, mut start_now) = (0, 0);
        let mut path = Vec::new();
        let (from, old_to, now_to) = loop {
            if old.is_textblock() || now.is_textblock() {
                return Ok(None);
            }
            let change = old.content().change_to(now.content());
            let Some((from, old_to, now_to)) = change else { return Ok(None) };
            let both = old.maybe_child(from).zip(now.maybe_child(from));
            let is_one = old_to == from + 1 && now_to == from + 1;
            let both = both.filter(|(a, b)| is_one && a.node_type() == b.node_type());
            let Some((one, other)) = both else { break (from, old_to, now_to) };
            if is_leaf(one) || is_leaf(other) {
                return Ok(None);
            }
            let (one, other) = (one.clone(), other.clone());
            start += old.content().offset_of(from)? + 1;
            start_now += now.content().offset_of(from)? + 1;
            path.push(from);
            (old, now) = (one, other);
        };

        let mut kept = Kept::default();
        let mut holder = self.root;
        let (mut outer, mut outer_now) = (tr.before().clone(), tr.doc.clone());
        for index in path {
            let Some(elements) = self.elements_of(holder, &outer) else { return Ok(None) };
            let element = elements[index];
            (outer, outer_now) = (outer.child(index)?.clone(), outer_now.child(index)?.clone());
            kept.around.push((element, outer_now.clone()));
            if !outer.same_markup(&outer_now) {
                let (old, node) = (Some(outer.clone()), outer_now.clone());
                kept.changed.push(Written { element, old, node, pos: -1 });
            }
            holder = element;
        }
        if self.elements_of(holder, &old).is_none() {
            return Ok(None);
        }

        let (mut old_leaves, mut now_leaves) = (Vec::new(), Vec::new());
        let old_blocks = blocks_in(&old, start, (from, old_to), &mut old_leaves);
        let now_blocks = blocks_in(&now, start_now, (from, now_to), &mut now_leaves);
        let fates = fates_of(&old_leaves, &now_leaves, tr, selection)?;
        let is_empty_line = |node: &Node| node.is_textblock() && node.content().size() == 0;
        let mut both = fates.iter().zip(&old_leaves);
        let mut plan = Plan {
            planner: Planner { fates: &fates, known: HashMap::new() },
            fates: &fates,
            came_from: fates.iter().filter_map(|fate| fate.to).collect(),
            now: &now_leaves,
            is_only_empty: both.all(|(fate, leaf)| fate.to.is_some() || is_empty_line(&leaf.node)),
            tr,
            kept,
        };
        self.place_blocks((holder, &old, from), (&old_blocks, &now_blocks), &mut plan)?;
        let mut kept = plan.kept;
        kept.changed.sort_by_key(|written| written.pos);
        Ok(Some(kept))
    }
}
