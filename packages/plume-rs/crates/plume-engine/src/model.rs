//! The document as the blocks a native text view holds, kept in step with the ProseMirror document
//! by node identity: an unchanged node keeps its key and its block.

use std::collections::HashSet;
use std::sync::{Arc, LazyLock};

use plume_model::{Attrs, Marks, Node, NodeType, Object, Result, Str, Value};
use plume_transform::Mappable;

use crate::decorations::{DecorationSpec, Decorations, Piece};
use crate::definition::values::{image_text, is_image_target, referenced, text_of};
use crate::definition::{BlockDef, BlockKind, Fill, GridPart, Marker, Preset, Style, View};
use crate::grapheme::{character_end, character_start};
use crate::grid::{cell_style, cell_text, grid_style};
use crate::line_change::line_units;
use crate::types::{
    Block, BlockText, Container, Containers, InlineAtom, Key, Kind, MarkRun, Point,
};
use crate::util::{
    LINE_BREAK, OBJECT, attr, join, missing, no_attrs, nullish, same_attrs, same_json, to_number,
    units,
};

/// What the view makes of a node.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Tier {
    Root,
    Container,
    Text,
    Atom,
    /// Stands for the children a folded container hides; its node is the container's.
    Fold,
}

struct Placed {
    node: Node,
    outer: Containers,
    index: usize,
    chain: Containers,
}

struct Flat {
    node: Node,
    chain: Containers,
    lead: usize,
    blocks: Vec<Arc<Block>>,
}

struct Keyed {
    node: Node,
    parent: Key,
    tier: Tier,
    /// A folded container's children are the ones it leaves in view, then its `fold`.
    children: Vec<Key>,
    fold: Option<Key>,
    /// Each of these holds what it was computed from, and is reused while that is unchanged.
    container: Option<Box<Placed>>,
    flat: Option<Flat>,
}

/// Who opened (or closed) a fold in the view alone: a find that is in it, a reader, or the caret of
/// the person who made it closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FoldedBy {
    Find,
    Reader,
    Caret,
}

/// How many blocks at each end are the same as before, and the blocks between those that only got
/// other decorations, each with the one it replaced.
pub struct Unchanged {
    pub start: usize,
    pub end: usize,
    pub redecorated: Vec<(Arc<Block>, Arc<Block>)>,
}

/// The container whose fold hides a place.
pub struct Hiding {
    pub key: Key,
    pub pos: i64,
    pub node: Node,
    pub shown: usize,
}

pub struct TextModel {
    pub blocks: Vec<Arc<Block>>,
    preset: Arc<Preset>,
    /// By key.
    nodes: Vec<Option<Box<Keyed>>>,
    /// `starts[i]` is the position before the i-th top-level node, right up to index `measured`.
    starts: Vec<i64>,
    measured: usize,
    unchanged: (usize, usize),
    decorations: Decorations,
    /// Blocks given new decorations outside the changed range, with the one they replaced.
    redecorated: Vec<(Key, Arc<Block>)>,
    /// Folds the view shows otherwise than the document has them.
    folds: Vec<(Key, bool, FoldedBy)>,
}

const ROOT: Key = 0;

fn no_containers() -> &'static Containers {
    static NONE: LazyLock<Containers> = LazyLock::new(|| Arc::new(Vec::new()));
    &NONE
}

fn tier_of(node_type: NodeType, preset: &Preset) -> Tier {
    match preset.block(node_type).map(|block| &block.kind) {
        Some(BlockKind::Text { .. }) => Tier::Text,
        Some(BlockKind::Container { .. }) => Tier::Container,
        Some(BlockKind::Atom { .. }) => Tier::Atom,
        None if node_type.is_textblock() => Tier::Text,
        None if node_type.is_leaf() || node_type.is_atom() => Tier::Atom,
        None => Tier::Container,
    }
}

impl TextModel {
    /// Nothing is built until `grow`, or until something needs all of it.
    pub fn new(doc: Node, preset: Arc<Preset>) -> TextModel {
        let root = Keyed {
            node: doc,
            parent: ROOT,
            tier: Tier::Root,
            children: Vec::new(),
            fold: None,
            container: None,
            flat: None,
        };
        TextModel {
            blocks: Vec::new(),
            preset,
            nodes: vec![Some(Box::new(root))],
            starts: vec![0],
            measured: 0,
            unchanged: (usize::MAX, usize::MAX),
            decorations: Decorations::default(),
            redecorated: Vec::new(),
            folds: Vec::new(),
        }
    }

    fn find(&self, key: Key) -> Option<&Keyed> {
        self.nodes.get(key as usize)?.as_deref()
    }

    fn at(&self, key: Key) -> &Keyed {
        self.find(key).expect("a key the model gave")
    }

    fn at_mut(&mut self, key: Key) -> &mut Keyed {
        self.nodes[key as usize].as_deref_mut().expect("a key the model gave")
    }

    pub fn doc(&self) -> &Node {
        &self.at(ROOT).node
    }

    pub fn partial(&self) -> bool {
        let root = self.at(ROOT);
        root.children.len() < root.node.child_count()
    }

    /// Builds the next top-level nodes until they gave `count` blocks, and returns those.
    pub fn grow(&mut self, count: usize) -> Result<Vec<Arc<Block>>> {
        let doc = self.doc().clone();
        let mut added = Vec::new();
        let from = self.at(ROOT).children.len();
        for node in doc.content().children_from(from) {
            if added.len() >= count {
                break;
            }
            let child = self.build(node.clone(), ROOT)?;
            self.at_mut(ROOT).children.push(child);
            self.collect(child, no_containers(), 0, 0, &doc, &mut added)?;
        }
        if !added.is_empty() {
            self.unchanged = (self.unchanged.0.min(self.blocks.len()), 0);
            self.blocks.extend(added.iter().cloned());
        }
        Ok(added)
    }

    pub fn grow_all(&mut self) -> Result<()> {
        self.grow(usize::MAX).map(|_| ())
    }

    /// Only the top-level nodes that changed are walked.
    pub fn update(&mut self, doc: &Node) -> Result<()> {
        if self.partial() {
            self.grow_all()?;
        }
        if doc.ptr_eq(self.doc()) {
            return Ok(());
        }
        let change = self.doc().content().change_to(doc.content());
        self.at_mut(ROOT).node = doc.clone();
        let old_blocks = |model: &TextModel, keys: &[Key]| -> (Option<Arc<Block>>, usize) {
            let mut first = None;
            let mut count = 0;
            for key in keys {
                let held = model.find(*key).and_then(|keyed| keyed.flat.as_ref());
                let held = held.map_or(&[][..], |flat| &flat.blocks);
                first = first.or_else(|| held.first().cloned());
                count += held.len();
            }
            (first, count)
        };
        let Some((start, old_end, new_end)) = change else {
            if !self.decorations.idle() {
                // The same nodes were put in again: what lay in them has moved all the same.
                let keys = self.sync(Some((0, doc.content().size())), &[])?;
                self.redecorate(&keys);
            }
            return Ok(());
        };
        // Read before the nodes are paired, which drops the ones that left.
        let gone = self.at(ROOT).children[start..old_end].to_vec();
        let (first, removed) = old_blocks(self, &gone);
        self.pair_range(ROOT, start, old_end, new_end)?;
        self.measured = self.measured.min(start);
        self.replace_blocks(start, new_end, first, removed)
    }

    fn sync(&mut self, region: Option<(i64, i64)>, was: &[Key]) -> Result<Vec<Key>> {
        let mut decorations = std::mem::take(&mut self.decorations);
        let keys = decorations.sync(region, &mut |from, to| self.cut(from, to), was);
        self.decorations = decorations;
        keys
    }

    /// Puts the blocks of the top-level nodes `start` to `new_end` where `removed` blocks from
    /// `first` on were.
    fn replace_blocks(
        &mut self,
        start: usize,
        new_end: usize,
        first: Option<Arc<Block>>,
        removed: usize,
    ) -> Result<()> {
        let place = |model: &TextModel, block: &Arc<Block>| {
            model.blocks.iter().position(|own| Arc::ptr_eq(own, block))
        };
        let mut at = 0;
        if let Some(first) = &first {
            at = place(self, first).ok_or_else(|| missing("a block that was shown"))?;
        } else {
            for index in (0..start).rev() {
                let held = self.at(self.at(ROOT).children[index]).flat.as_ref();
                if let Some(last) = held.and_then(|flat| flat.blocks.last()) {
                    at = place(self, last).map_or(0, |at| at + 1);
                    break;
                }
            }
        }
        let redecorate = if self.decorations.idle() {
            Vec::new()
        } else {
            let region = (self.start_of(start), self.start_of(new_end));
            let was: Vec<Key> = self.blocks[at..at + removed].iter().map(|own| own.key).collect();
            self.sync(Some(region), &was)?
        };
        let doc = self.doc().clone();
        let mut inserted = Vec::new();
        for index in start..new_end {
            let child = self.at(ROOT).children[index];
            self.collect(child, no_containers(), 0, 0, &doc, &mut inserted)?;
        }
        let after = self.blocks.len() - at - removed;
        self.blocks.splice(at..at + removed, inserted);
        self.unchanged = (self.unchanged.0.min(at), self.unchanged.1.min(after));
        self.redecorate(&redecorate);
        Ok(())
    }

    /// What is the same since the last call.
    pub fn take_unchanged(&mut self) -> Unchanged {
        let (start, end) = std::mem::replace(&mut self.unchanged, (usize::MAX, usize::MAX));
        let mut redecorated = Vec::new();
        for (key, old) in std::mem::take(&mut self.redecorated) {
            let held = self.find(key).and_then(|keyed| keyed.flat.as_ref());
            if let Some(block) = held.and_then(|flat| flat.blocks.first()) {
                redecorated.push((old, block.clone()));
            }
        }
        Unchanged { start, end, redecorated }
    }

    /// Replaces one named group of decorations. Call it with the model up to date.
    pub fn decorate(&mut self, group: &Str, specs: Vec<DecorationSpec>) -> Result<()> {
        let size = self.doc().content().size();
        let clamp = |pos: i64| pos.min(size).max(0);
        let specs = specs.into_iter();
        let specs = specs.map(|s| DecorationSpec { from: clamp(s.from), to: clamp(s.to), ..s });
        self.decorations.set(group, specs.collect());
        let keys = self.sync(None, &[])?;
        self.redecorate(&keys);
        Ok(())
    }

    /// Every transaction's mapping goes through here, before `update` sees its document.
    pub fn map_decorations(&mut self, mapping: &dyn Mappable) {
        if !self.decorations.idle() {
            self.decorations.map(mapping);
        }
    }

    pub fn decoration_specs(&self, group: &str) -> Option<Vec<DecorationSpec>> {
        self.decorations.group(group)
    }

    /// The edge of the character a point of a text is in.
    fn character_edge(&self, point: Point, of: fn(&[u16], usize) -> usize) -> i64 {
        let keyed = self.at(point.block);
        match usize::try_from(point.offset) {
            Ok(at) if keyed.tier == Tier::Text => of(&line_units(&keyed.node), at) as i64,
            _ => point.offset,
        }
    }

    fn cut(&mut self, from: i64, to: i64) -> Result<Vec<Piece>> {
        let Some(start) = self.to_point(from, 1)? else { return Ok(Vec::new()) };
        // Never inside a character: someone else may have made one of two at its edge.
        if from == to {
            let at = self.character_edge(start, character_end);
            return Ok(vec![Piece { key: start.block, from: at, to: at }]);
        }
        let Some(end) = self.to_point(to, -1)? else { return Ok(Vec::new()) };
        let mut pieces = Vec::new();
        let mut key = start.block;
        let mut offset = self.character_edge(start, character_start);
        loop {
            let last = key == end.block;
            let stop =
                if last { self.character_edge(end, character_end) } else { self.length_of(key) };
            if stop > offset {
                pieces.push(Piece { key, from: offset, to: stop });
            }
            if last {
                break;
            }
            let Some(next) = self.next_leaf(key) else { break };
            key = next;
            offset = 0;
        }
        Ok(pieces)
    }

    fn redecorate(&mut self, keys: &[Key]) {
        let mut seen: HashSet<Key> = self.redecorated.iter().map(|(key, _)| *key).collect();
        let mut near = 0;
        for key in keys {
            let held = self.find(*key).and_then(|keyed| keyed.flat.as_ref());
            let Some(old) = held.and_then(|flat| flat.blocks.first()).cloned() else { continue };
            let list = self.decorations.list(*key);
            let same = match (&old.decorations, &list) {
                (None, None) => true,
                (Some(a), Some(b)) => Arc::ptr_eq(a, b),
                _ => false,
            };
            if same {
                continue;
            }
            let block = Arc::new(Block { decorations: list, ..(*old).clone() });
            replace(&mut self.blocks, &old, &block, &mut near);
            let mut at = *key;
            while at != ROOT {
                let keyed = self.at_mut(at);
                let Some(flat) = &mut keyed.flat else { break };
                replace(&mut flat.blocks, &old, &block, &mut 0);
                at = keyed.parent;
            }
            if seen.insert(*key) {
                self.redecorated.push((*key, old));
            }
        }
    }

    /// Whether a key's block or container is one object to the view.
    pub fn is_atom(&self, key: Key) -> bool {
        self.find(key).is_some_and(|keyed| matches!(keyed.tier, Tier::Atom | Tier::Fold))
    }

    pub fn is_fold(&self, key: Key) -> bool {
        self.find(key).is_some_and(|keyed| keyed.tier == Tier::Fold)
    }

    /// The innermost container in view whose fold hides `pos`.
    pub fn hiding(&mut self, pos: i64) -> Result<Option<Hiding>> {
        let Some(key) = self.keyed_hiding(pos)? else { return Ok(None) };
        let pos = self.before(key)?;
        let keyed = self.at(key);
        Ok(Some(Hiding { key, pos, node: keyed.node.clone(), shown: keyed.children.len() }))
    }

    fn keyed_hiding(&self, pos: i64) -> Result<Option<Key>> {
        let place = self.doc().resolve(pos)?;
        let mut current = ROOT;
        for depth in 0..=place.depth() {
            let index = place.index(depth)?;
            let keyed = self.at(current);
            match keyed.children.get(index) {
                Some(next) => current = *next,
                None => {
                    let hides = keyed.fold.is_some() && index < keyed.node.child_count();
                    return Ok(hides.then_some(current));
                }
            }
        }
        Ok(None)
    }

    fn fold_in_view(&self, key: Key) -> Option<(bool, FoldedBy)> {
        self.folds.iter().find(|(own, ..)| *own == key).map(|(_, open, by)| (*open, *by))
    }

    fn set_fold(&mut self, key: Key, open: bool, by: FoldedBy) {
        match self.folds.iter_mut().find(|(own, ..)| *own == key) {
            Some(own) => *own = (key, open, by),
            None => self.folds.push((key, open, by)),
        }
    }

    fn forget_fold(&mut self, key: Key) {
        self.folds.retain(|(own, ..)| *own != key);
    }

    /// Opens, in the view alone, every fold that hides `pos`.
    pub fn reveal(&mut self, pos: i64, by: FoldedBy) -> Result<()> {
        while let Some(key) = self.keyed_hiding(pos)? {
            self.set_fold(key, true, by);
            self.refolded(key)?;
        }
        Ok(())
    }

    /// Folds and opens a container in the view alone, for someone who may not change the document.
    /// False when the container does not fold.
    pub fn toggle_fold(&mut self, key: Key) -> Result<bool> {
        let Some(found) = self.find(key) else { return Ok(false) };
        let key = if found.tier == Tier::Fold { found.parent } else { key };
        let keyed = self.at(key);
        if keyed.tier != Tier::Container || !self.folds_at_all(keyed.node.node_type()) {
            return Ok(false);
        }
        let open = self.is_folded(key);
        let own = !self.preset.names.is_closed(&keyed.node);
        let foldable = self.preset.names.is_foldable(&keyed.node);
        if !open && own && self.fold_in_view(key).is_none() && !foldable {
            return Ok(false);
        }
        if open == own {
            self.forget_fold(key);
        } else {
            self.set_fold(key, open, FoldedBy::Reader);
        }
        self.refolded(key)?;
        Ok(true)
    }

    /// Puts back the folds `reveal` opened, but for those around one of `keep`.
    pub fn conceal(&mut self, by: FoldedBy, keep: &[i64]) -> Result<()> {
        for (key, _, own) in self.folds.clone() {
            if own != by || self.find(key).is_none() || self.fold_in_view(key).is_none() {
                continue;
            }
            let pos = self.before(key)?;
            let end = pos + self.at(key).node.node_size();
            if keep.iter().any(|at| pos < *at && *at < end) {
                continue;
            }
            self.forget_fold(key);
            self.refolded(key)?;
        }
        Ok(())
    }

    /// Closes a container that is open only for the caret in it. False for any other.
    pub fn close_for_caret(&mut self, key: Key) -> Result<bool> {
        if self.fold_in_view(key).is_none_or(|(_, by)| by != FoldedBy::Caret) {
            return Ok(false);
        }
        self.forget_fold(key);
        self.refolded(key)?;
        Ok(true)
    }

    /// The containers around a block that a find opened, outermost first.
    pub fn revealed_around(&self, key: Key) -> Vec<Key> {
        let mut keys = Vec::new();
        if self.folds.is_empty() || self.find(key).is_none() || key == ROOT {
            return keys;
        }
        let mut at = self.at(key).parent;
        while at != ROOT {
            if self.fold_in_view(at).is_some_and(|(_, by)| by == FoldedBy::Find) {
                keys.insert(0, at);
            }
            at = self.at(at).parent;
        }
        keys
    }

    /// Cuts a container's children again after its fold changed in the view.
    fn refolded(&mut self, key: Key) -> Result<()> {
        let mut top = key;
        while self.at(top).parent != ROOT {
            top = self.at(top).parent;
        }
        let old = self.at(top).flat.as_ref().map(|flat| flat.blocks.clone()).unwrap_or_default();
        self.reconcile(key)?;
        self.refold(key)?;
        self.at_mut(key).container = None;
        let mut at = key;
        while at != ROOT {
            self.at_mut(at).flat = None;
            at = self.at(at).parent;
        }
        let index = self.index_of(top)?;
        self.replace_blocks(index, index + 1, old.first().cloned(), old.len())
    }

    fn index_of(&self, top: Key) -> Result<usize> {
        let index = self.at(ROOT).children.iter().position(|key| *key == top);
        index.ok_or_else(|| missing("a top-level node"))
    }

    /// The position before the node with this key, and the node. A fold block is its container.
    pub fn locate(&mut self, key: Key) -> Result<Option<(i64, Node)>> {
        let Some(found) = self.find(key) else { return Ok(None) };
        let key = if found.tier == Tier::Fold { found.parent } else { key };
        if key == ROOT {
            return Ok(None);
        }
        Ok(Some((self.before(key)?, self.at(key).node.clone())))
    }

    /// A fold block's offset 0 is where the hidden children start, 1 the end of its container.
    pub fn to_pos(&mut self, point: Point) -> Result<Option<i64>> {
        if self.find(point.block).is_none() {
            return Ok(None);
        }
        let before = self.before(point.block)?;
        let keyed = self.at(point.block);
        let (tier, size, parent) = (keyed.tier, keyed.node.node_size(), keyed.parent);
        Ok(Some(match tier {
            Tier::Text => before + 1 + size_of_units(&keyed.node, point.offset),
            Tier::Fold if point.offset > 0 => self.before(parent)? + size - 1,
            Tier::Fold => before,
            _ if point.offset > 0 => before + size,
            _ => before,
        }))
    }

    /// `bias` picks the side when the position lies between two blocks: 1 the block after.
    pub fn to_point(&mut self, pos: i64, bias: i64) -> Result<Option<Point>> {
        let place = self.doc().resolve(pos)?;
        if self.partial() && place.index(0)? + 1 >= self.at(ROOT).children.len() {
            self.grow_all()?;
        }
        let mut current = ROOT;
        let mut depth = 0;
        loop {
            let keyed = self.at(current);
            if keyed.tier == Tier::Text {
                let inside = if depth == place.depth() {
                    place.parent_offset()
                } else {
                    place.before(depth + 1)? - place.start(depth)?
                };
                let offset = units_of_size(&keyed.node, inside);
                return Ok(Some(Point { block: current, offset }));
            }
            if keyed.tier == Tier::Atom {
                return Ok(Some(Point { block: current, offset: 0 }));
            }
            let index = place.index(depth)?;
            if depth == place.depth() {
                let after = self.slot(current, index);
                let before = index.checked_sub(1).and_then(|index| self.slot(current, index));
                return Ok(match (after, before) {
                    (Some(after), before) if bias == 1 || before.is_none() => {
                        self.edge(after, true)
                    }
                    (_, Some(before)) => self.edge(before, false),
                    _ => None,
                });
            }
            let Some(next) = self.slot(current, index) else { return Ok(None) };
            if self.at(next).tier == Tier::Fold {
                return Ok(Some(Point { block: next, offset: 0 }));
            }
            current = next;
            depth += 1;
        }
    }

    /// A fold's position is where the children it hides start: after all its siblings.
    fn before(&mut self, key: Key) -> Result<i64> {
        if key == ROOT {
            return Err(missing("the document's parent"));
        }
        let mut pos = 0;
        let mut current = key;
        while self.at(current).parent != ROOT {
            let parent = self.at(self.at(current).parent);
            let siblings = parent.children.iter().take_while(|sibling| **sibling != current);
            pos += 1 + siblings.map(|sibling| self.at(*sibling).node.node_size()).sum::<i64>();
            current = self.at(current).parent;
        }
        let index = self.index_of(current)?;
        Ok(pos + self.start_of(index))
    }

    /// The position before the top-level node at `index`.
    fn start_of(&mut self, index: usize) -> i64 {
        while self.measured < index {
            let child = self.at(ROOT).children[self.measured];
            let next = self.starts[self.measured] + self.at(child).node.node_size();
            self.starts.truncate(self.measured + 1);
            self.starts.push(next);
            self.measured += 1;
        }
        self.starts[index]
    }

    fn add(&mut self, node: Node, parent: Key, tier: Tier) -> Key {
        let key = self.nodes.len() as Key;
        self.nodes.push(Some(Box::new(Keyed {
            node,
            parent,
            tier,
            children: Vec::new(),
            fold: None,
            container: None,
            flat: None,
        })));
        key
    }

    fn build(&mut self, node: Node, parent: Key) -> Result<Key> {
        let tier = tier_of(node.node_type(), &self.preset);
        let key = self.add(node.clone(), parent, tier);
        if tier == Tier::Container {
            for child in node.children().take(self.shown(key)) {
                let child = self.build(child.clone(), key)?;
                self.at_mut(key).children.push(child);
            }
            self.refold(key)?;
        }
        Ok(key)
    }

    fn drop_key(&mut self, key: Key) {
        let Some(keyed) = self.nodes[key as usize].take() else { return };
        if !self.folds.is_empty() {
            self.forget_fold(key);
        }
        for child in keyed.children.iter().chain(&keyed.fold) {
            self.drop_key(*child);
        }
    }

    fn folds_at_all(&self, node_type: NodeType) -> bool {
        let kind = self.preset.block(node_type).map(|block| &block.kind);
        matches!(kind, Some(BlockKind::Container { folds: true, .. }))
    }

    /// How many of a container's children are in view: all, or those a fold leaves.
    fn shown(&self, key: Key) -> usize {
        let node = &self.at(key).node;
        if !self.folds_at_all(node.node_type()) || !self.is_folded(key) {
            return node.child_count();
        }
        node.child_count().min(usize::from(self.preset.names.is_toggle(node)))
    }

    fn is_folded(&self, key: Key) -> bool {
        self.fold_in_view(key)
            .map_or_else(|| self.folded_in_doc(&self.at(key).node), |(open, _)| !open)
    }

    fn folded_in_doc(&self, node: &Node) -> bool {
        self.folds_at_all(node.node_type()) && self.preset.names.is_closed(node)
    }

    /// A fold block while children are hidden; its key lasts until they are shown again.
    fn refold(&mut self, key: Key) -> Result<()> {
        let keyed = self.at(key);
        let hides = keyed.node.child_count() > keyed.children.len();
        let node = keyed.node.clone();
        match keyed.fold {
            Some(fold) if hides => self.at_mut(fold).node = node,
            Some(fold) => {
                self.drop_key(fold);
                self.at_mut(key).fold = None;
            }
            None if hides => {
                let fold = self.add(node, key, Tier::Fold);
                self.at_mut(key).fold = Some(fold);
            }
            None => {}
        }
        Ok(())
    }

    fn reconcile(&mut self, parent: Key) -> Result<()> {
        if let Some((start, old_end, new_end)) = self.changed_range(parent)? {
            self.pair_range(parent, start, old_end, new_end)?;
        }
        Ok(())
    }

    /// Unchanged children are found by identity from both ends.
    fn changed_range(&self, parent: Key) -> Result<Option<(usize, usize, usize)>> {
        let keyed = self.at(parent);
        let content = keyed.node.content();
        let count = self.shown(parent);
        let old = &keyed.children;
        let same = |key: &Key, node: &Node| self.at(*key).node.ptr_eq(node);
        let start = old.iter().zip(content.children().take(count));
        let start = start.take_while(|(key, node)| same(key, node)).count();
        let (mut old_end, mut new_end) = (old.len(), count);
        while old_end > start
            && new_end > start
            && same(&old[old_end - 1], content.child(new_end - 1)?)
        {
            old_end -= 1;
            new_end -= 1;
        }
        Ok((start != old_end || start != new_end).then_some((start, old_end, new_end)))
    }

    /// What is left in the middle is paired in order, so a split or a join keeps the first block's
    /// key.
    fn pair_range(
        &mut self,
        parent: Key,
        start: usize,
        old_end: usize,
        new_end: usize,
    ) -> Result<()> {
        let old: Vec<Key> = self.at(parent).children[start..old_end].to_vec();
        let content = self.at(parent).node.content().clone();
        let new = content.children_from(start).take(new_end - start);
        let new: Vec<Node> = new.cloned().collect();
        let mut from = 0;
        while from < old.len() && from < new.len() && self.pairs(old[from], &new[from]) {
            self.adopt(old[from], &new[from])?;
            from += 1;
        }
        let mut middle = old[..from].to_vec();
        let (mut old_tail, mut new_tail) = (old.len(), new.len());
        while old_tail > from
            && new_tail > from
            && self.pairs(old[old_tail - 1], &new[new_tail - 1])
        {
            old_tail -= 1;
            new_tail -= 1;
            self.adopt(old[old_tail], &new[new_tail])?;
        }
        for key in &old[from..old_tail] {
            self.drop_key(*key);
        }
        for node in &new[from..new_tail] {
            middle.push(self.build(node.clone(), parent)?);
        }
        middle.extend_from_slice(&old[old_tail..]);
        self.at_mut(parent).children.splice(start..old_end, middle);
        Ok(())
    }

    /// A paragraph that becomes a heading, or a bullet list that becomes a numbered one, is still
    /// the same block to the view. An object of another type is another object.
    fn pairs(&self, key: Key, node: &Node) -> bool {
        let keyed = self.at(key);
        keyed.tier == tier_of(node.node_type(), &self.preset)
            && (keyed.tier != Tier::Atom || keyed.node.node_type() == node.node_type())
    }

    fn adopt(&mut self, key: Key, node: &Node) -> Result<()> {
        let held = &self.at(key).node;
        if held.ptr_eq(node) {
            return Ok(());
        }
        // The document's own fold changed: the view follows it again.
        if !self.folds.is_empty() && self.folded_in_doc(held) != self.folded_in_doc(node) {
            self.forget_fold(key);
        }
        self.at_mut(key).node = node.clone();
        if self.at(key).tier == Tier::Container {
            self.reconcile(key)?;
            self.refold(key)?;
        }
        Ok(())
    }

    fn chain_of(
        &mut self,
        key: Key,
        outer: &Containers,
        index: usize,
        parent: &Node,
    ) -> Result<Containers> {
        let keyed = self.at(key);
        let node = keyed.node.clone();
        if let Some(cached) = &keyed.container
            && cached.node.ptr_eq(&node)
            && Arc::ptr_eq(&cached.outer, outer)
            && cached.index == index
        {
            return Ok(cached.chain.clone());
        }
        let mut style = Object::new();
        if let Some(BlockDef { kind: BlockKind::Container { style: own, folds }, .. }) =
            self.preset.block(node.node_type())
        {
            if let Some(own) = own {
                style = style_of(&self.preset, own, &node, parent, index, outer)?;
            }
            if *folds {
                if self.is_folded(key) {
                    style.set("fold".into(), "closed".into());
                } else if self.fold_in_view(key).is_some() || self.preset.names.is_foldable(&node) {
                    style.set("fold".into(), "open".into());
                }
            }
        }
        let style = Value::Object(Arc::new(style));
        // A container whose type, attributes and style are unchanged keeps its chain, so the blocks
        // under it are not sent again because a sibling changed.
        let kept = keyed.container.as_ref().filter(|cached| {
            Arc::ptr_eq(&cached.outer, outer)
                && cached.node.node_type() == node.node_type()
                && same_attrs(cached.node.attrs(), node.attrs())
                && cached.chain.last().is_some_and(|own| same_json(&own.style, &style))
        });
        let chain = match kept {
            Some(cached) => cached.chain.clone(),
            None => {
                let mut chain = (**outer).clone();
                chain.push(Arc::new(Container {
                    key,
                    type_name: node.node_type().name().clone(),
                    attrs: node.attrs().clone(),
                    style,
                }));
                Arc::new(chain)
            }
        };
        let placed = Placed { node, outer: outer.clone(), index, chain: chain.clone() };
        self.at_mut(key).container = Some(Box::new(placed));
        Ok(chain)
    }

    fn collect(
        &mut self,
        key: Key,
        outer: &Containers,
        lead: usize,
        index: usize,
        parent: &Node,
        out: &mut Vec<Arc<Block>>,
    ) -> Result<()> {
        let is_container = self.at(key).tier == Tier::Container;
        let chain =
            if is_container { self.chain_of(key, outer, index, parent)? } else { outer.clone() };
        let keyed = self.at(key);
        let node = keyed.node.clone();
        if let Some(flat) = &keyed.flat
            && flat.node.ptr_eq(&node)
            && Arc::ptr_eq(&flat.chain, &chain)
            && flat.lead == lead
        {
            out.extend(flat.blocks.iter().cloned());
            return Ok(());
        }
        let mut blocks = Vec::new();
        if is_container {
            let children: Vec<Key> = keyed.children.iter().chain(&keyed.fold).copied().collect();
            let depth = outer.len();
            for (i, child) in children.into_iter().enumerate() {
                let lead = if i == 0 { lead.min(depth) } else { depth + 1 };
                self.collect(child, &chain, lead, i, &node, &mut blocks)?;
            }
        } else {
            blocks = vec![Arc::new(self.block(key, &chain, lead)?)];
        }
        out.extend(blocks.iter().cloned());
        self.at_mut(key).flat = Some(Flat { node, chain, lead, blocks });
        Ok(())
    }

    fn block(&self, key: Key, containers: &Containers, lead: usize) -> Result<Block> {
        let keyed = self.at(key);
        let node = &keyed.node;
        let decorations = self.decorations.list(key);
        if keyed.tier == Tier::Text {
            return self.text_block(key, containers, lead);
        }
        let (type_name, attrs, view, label): (Str, Attrs, Value, Str) = if keyed.tier == Tier::Fold
        {
            let hidden = node.child_count() - self.at(keyed.parent).children.len();
            let label = format!("{hidden} hidden {}", if hidden == 1 { "block" } else { "blocks" });
            let label: Str = label.as_str().into();
            let view = Value::object([
                ("kind", "button".into()),
                ("label", label.clone().into()),
                ("event", "unfold".into()),
            ]);
            ("fold".into(), no_attrs().clone(), view, label)
        } else {
            let (view, label) = self.object(node)?;
            (node.node_type().name().clone(), node.attrs().clone(), view, label)
        };
        static ONE: LazyLock<Str> = LazyLock::new(|| vec![OBJECT].into());
        Ok(Block {
            key,
            kind: Kind::Atom,
            type_name,
            attrs,
            containers: containers.clone(),
            lead,
            text: ONE.clone().into(),
            runs: Vec::new(),
            atoms: Vec::new(),
            code: false,
            view: Some(view),
            label: Some(label),
            decorations,
        })
    }

    fn object(&self, node: &Node) -> Result<(Value, Str)> {
        object(&self.preset, node)
    }

    fn text_block(&self, key: Key, containers: &Containers, lead: usize) -> Result<Block> {
        let node = &self.at(key).node;
        let mut runs = Vec::new();
        let mut atoms = Vec::new();
        let only = (node.child_count() == 1).then(|| node.first_child()).flatten();
        let (text, length) = match only.and_then(Node::text) {
            Some(text) => (BlockText::from(text.clone()), text.len()),
            None => {
                let mut text: Vec<u16> = Vec::new();
                for child in node.children() {
                    if let Some(own) = child.text() {
                        text.extend_from_slice(own);
                    } else if self.preset.line_break == Some(child.node_type()) {
                        text.push(LINE_BREAK);
                    } else {
                        let (view, label) = self.object(child)?;
                        atoms.push(InlineAtom {
                            at: text.len() as i64,
                            type_name: child.node_type().name().clone(),
                            attrs: child.attrs().clone(),
                            view,
                            label,
                        });
                        text.push(OBJECT);
                    }
                }
                let length = text.len();
                (text.into(), length)
            }
        };
        let mut from = 0;
        let mut marks = Marks::none();
        let mut at = 0;
        for child in node.children() {
            if marks[..] != child.marks()[..] {
                if !marks.is_empty() && at > from {
                    runs.push(MarkRun { from, to: at, marks: marks.clone() });
                }
                from = at;
                marks = child.marks().clone();
            }
            at += child.text().map_or(1, |text| text.len() as i64);
        }
        if !marks.is_empty() && length as i64 > from {
            runs.push(MarkRun { from, to: length as i64, marks });
        }
        runs.shrink_to_fit();
        Ok(Block {
            key,
            kind: Kind::Text,
            type_name: node.node_type().name().clone(),
            attrs: node.attrs().clone(),
            containers: containers.clone(),
            lead,
            text,
            runs,
            atoms,
            code: matches!(node.node_type().spec().get("code"), Value::Bool(true)),
            view: None,
            label: None,
            decorations: self.decorations.list(key),
        })
    }

    fn length_of(&self, key: Key) -> i64 {
        let keyed = self.at(key);
        if keyed.tier == Tier::Text { units_in(&keyed.node) } else { 1 }
    }

    /// What a container holds in the text model, its fold last.
    fn slot(&self, key: Key, index: usize) -> Option<Key> {
        let keyed = self.at(key);
        keyed.children.get(index).copied().or(keyed.fold)
    }

    fn first_leaf(&self, key: Key) -> Option<Key> {
        let keyed = self.at(key);
        if keyed.tier != Tier::Container {
            return Some(key);
        }
        keyed.children.iter().chain(&keyed.fold).find_map(|child| self.first_leaf(*child))
    }

    fn next_leaf(&self, key: Key) -> Option<Key> {
        let mut current = key;
        while current != ROOT {
            let parent = self.at(self.at(current).parent);
            let mut siblings = parent.children.iter().chain(&parent.fold);
            siblings.find(|sibling| **sibling == current);
            if let Some(leaf) = siblings.find_map(|sibling| self.first_leaf(*sibling)) {
                return Some(leaf);
            }
            current = self.at(current).parent;
        }
        None
    }

    fn edge(&self, key: Key, start: bool) -> Option<Point> {
        let mut current = key;
        while self.at(current).tier == Tier::Container {
            let keyed = self.at(current);
            current = if start {
                keyed.children.first().copied().or(keyed.fold)?
            } else {
                keyed.fold.or(keyed.children.last().copied())?
            };
        }
        let offset = if start { 0 } else { self.length_of(current) };
        Some(Point { block: current, offset })
    }
}

/// Puts `block` in the place of `old`, looked for from `near` on and round: decorated blocks come in
/// the order of the page, most of them.
pub fn replace(blocks: &mut [Arc<Block>], old: &Arc<Block>, block: &Arc<Block>, near: &mut usize) {
    let from = (*near).min(blocks.len());
    let is_old = |own: &Arc<Block>| Arc::ptr_eq(own, old);
    let ahead = blocks[from..].iter().position(is_old).map(|at| from + at);
    if let Some(at) = ahead.or_else(|| blocks[..from].iter().position(is_old)) {
        blocks[at] = block.clone();
        *near = at + 1;
    }
}

fn units_in(textblock: &Node) -> i64 {
    units_of_size(textblock, textblock.content().size())
}

/// An inline node with content (inline math) is one object to the view but several positions in the
/// document, so offsets and positions differ after it.
fn units_of_size(textblock: &Node, size: i64) -> i64 {
    let (mut offset, mut passed) = (0, 0);
    for child in textblock.children() {
        if passed >= size {
            break;
        }
        let whole = child.node_size();
        if child.is_text() {
            let take = whole.min(size - passed);
            offset += take;
            passed += take;
        } else {
            if passed + whole > size {
                break;
            }
            offset += 1;
            passed += whole;
        }
    }
    offset
}

fn size_of_units(textblock: &Node, count: i64) -> i64 {
    let (mut size, mut left) = (0, count);
    for child in textblock.children() {
        if left <= 0 {
            break;
        }
        if child.is_text() {
            let take = child.node_size().min(left);
            size += take;
            left -= take;
        } else {
            size += child.node_size();
            left -= 1;
        }
    }
    size
}

/// What the view draws of an object, and what a screen reader says of it.
pub fn object(preset: &Preset, node: &Node) -> Result<(Value, Str)> {
    if let Some(BlockDef { kind: BlockKind::Atom { view, label }, .. }) =
        preset.block(node.node_type())
    {
        return Ok((view_of(preset, view, node)?, text_of(label, node)?));
    }
    let name = node.node_type().name().clone();
    let view = Value::object([
        ("kind", "text".into()),
        ("text", name.clone().into()),
        ("style", "secondary".into()),
    ]);
    Ok((view, name))
}

fn image_view(src: Str, alt: Str) -> Value {
    let mut out = Object::new();
    out.set("kind".into(), "image".into());
    out.set("src".into(), src.into());
    if !alt.is_empty() {
        out.set("alt".into(), alt.into());
    }
    Value::Object(Arc::new(out))
}

fn view_of(preset: &Preset, view: &View, node: &Node) -> Result<Value> {
    let with = |kind: &str, text: Str, name: &str, more: &Value| {
        let mut out = Object::new();
        out.set("kind".into(), kind.into());
        out.set("text".into(), text.into());
        if more.truthy() {
            out.set(name.into(), more.clone());
        }
        Value::Object(Arc::new(out))
    };
    Ok(match view {
        View::Rule => Value::object([("kind", "rule".into())]),
        View::Icon(name) => Value::object([("kind", "icon".into()), ("name", name.clone().into())]),
        View::Text { text, style } => with("text", text_of(text, node)?, "style", style),
        View::Pill { text, tone } => with("pill", text_of(text, node)?, "tone", tone),
        View::Image { src, alt } => {
            let alt = alt.as_ref().map(|alt| text_of(alt, node)).transpose()?;
            image_view(text_of(src, node)?, alt.unwrap_or_else(|| "".into()))
        }
        View::Component { name, fallback } => Value::object([
            ("kind", "component".into()),
            ("name", name.clone().into()),
            ("props", node.attrs().clone().into()),
            ("fallback", view_of(preset, fallback, node)?),
        ]),
        // The component "table" with its cells' text; as text, a line a row.
        View::Table => {
            let mut rows: Vec<Value> = Vec::new();
            let mut lines: Vec<Vec<u16>> = Vec::new();
            for row in node.children() {
                let cells = row.children().map(|cell| cell_text(&preset.names, cell));
                let cells = cells.collect::<Result<Vec<Str>>>()?;
                let flat = cells.iter().map(|cell| {
                    let line = u16::from(b'\n');
                    cell.iter().map(|u| if *u == line { 32 } else { *u }).collect::<Vec<u16>>()
                });
                let flat: Vec<Vec<u16>> = flat.collect();
                lines.push(join(flat.iter().map(Vec::as_slice), &units(" | ")));
                rows.push(cells.into_iter().map(Value::from).collect::<Vec<_>>().into());
            }
            let text: Str = join(lines.iter().map(Vec::as_slice), &units("\n")).into();
            Value::object([
                ("kind", "component".into()),
                ("name", "table".into()),
                ("props", Value::object([("rows", rows.into())])),
                ("fallback", with("text", text, "style", &"mono".into())),
            ])
        }
        // `src` as the page has it: the adapter finds the file an embed names. Anything but an
        // image is the component "embed".
        View::FileEmbed => {
            let reference = referenced(node);
            if is_image_target(&reference.target) {
                let alt = image_text(reference.alias.as_ref(), 0);
                return Ok(image_view(reference.target, alt.into()));
            }
            Value::object([
                ("kind", "component".into()),
                ("name", "embed".into()),
                ("props", node.attrs().clone().into()),
                ("fallback", with("pill", reference.target, "tone", &"link".into())),
            ])
        }
    })
}

fn style_of(
    preset: &Preset,
    style: &Style,
    node: &Node,
    parent: &Node,
    index: usize,
    outer: &Containers,
) -> Result<Object> {
    let names = &preset.names;
    match style.table {
        Some(GridPart::Grid) => return grid_style(names, node),
        Some(GridPart::Row) => {
            return Ok(Object::from_entries(vec![("row".into(), index.into())]));
        }
        Some(GridPart::Cell) => return Ok(cell_style(names, node, parent, index, outer)),
        None => {}
    }
    let mut out = Object::new();
    if let Some(indent) = &style.indent {
        out.set("indent".into(), indent.clone());
    }
    let own = parent.node_type().name();
    let marker = style.markers.iter().find(|(place, _)| place.as_ref().is_none_or(|p| p == own));
    if let Some((_, marker)) = marker {
        let marker = match marker {
            Marker::Bullet => Value::object([("kind", "bullet".into())]),
            Marker::Checkbox(checked) => Value::object([
                ("kind", "checkbox".into()),
                ("checked", matches!(attr(node.attrs(), checked), Value::Bool(true)).into()),
            ]),
            Marker::Number(from) => {
                let from = attr(parent.attrs(), from);
                let from = if nullish(from) { 1.0 } else { to_number(from) };
                let value = from + index as f64;
                Value::object([("kind", "number".into()), ("value", value.into())])
            }
        };
        out.set("marker".into(), marker);
    }
    if style.bar {
        out.set("bar".into(), true.into());
    }
    if let Some(fill) = &style.fill {
        let word = match fill {
            Fill::Word(word) => word.clone().into(),
            Fill::By { attr: name, map, or } => {
                let held = attr(node.attrs(), name).as_str().and_then(|value| map.get(value));
                held.cloned().unwrap_or_else(|| or.clone().into())
            }
        };
        out.set("fill".into(), word);
    }
    if let Some(title) = &style.title {
        let title = text_of(title, node)?;
        if !title.is_empty() {
            out.set("title".into(), title.into());
        }
    }
    if let Some(width) = &style.column {
        let width = attr(node.attrs(), width);
        let width = if matches!(width, Value::Number(_)) { width.clone() } else { Value::Null };
        let column = Value::object([("index", index.into()), ("width", width)]);
        out.set("column".into(), column);
    }
    Ok(out)
}
