use std::any::Any;
use std::fmt;
use std::sync::Arc;

use plume_model::{Error, Node, ResolvedPos, Result, Slice, Value};
use plume_transform::{Mappable, Step};

use crate::transaction::Transaction;

#[derive(Clone)]
pub struct SelectionRange {
    pub from: ResolvedPos,
    pub to: ResolvedPos,
}

/// A selection of a kind of its own, such as cells of a table. What it leaves out is done as for
/// any selection.
pub trait CustomSelection: Send + Sync {
    /// The `type` in its JSON.
    fn id(&self) -> &'static str;
    fn as_any(&self) -> &dyn Any;
    fn eq(&self, own: &Selection, other: &Selection) -> bool;
    fn map(&self, own: &Selection, doc: &Node, mapping: &dyn Mappable) -> Result<Selection>;
    fn to_json(&self, own: &Selection) -> Value;
    /// The same places in another document, as its JSON read there.
    fn placed_in(&self, own: &Selection, doc: &Node) -> Result<Selection>;
    fn bookmark(&self, own: &Selection) -> Result<Bookmark>;

    fn content(&self, _own: &Selection) -> Option<Result<Slice>> {
        None
    }

    /// Does the replacement and says so, or leaves it to `Selection`. Without a slice the
    /// selection is deleted.
    fn replace(
        &self,
        _own: &Selection,
        _tr: &mut Transaction,
        _content: Option<&Slice>,
    ) -> Option<Result<()>> {
        None
    }

    fn replace_with(
        &self,
        _own: &Selection,
        _tr: &mut Transaction,
        _node: &Node,
    ) -> Option<Result<()>> {
        None
    }
}

#[derive(Clone)]
enum Kind {
    Text,
    Node(Node),
    All,
    Custom(Arc<dyn CustomSelection>),
}

struct SelectionData {
    anchor: ResolvedPos,
    head: ResolvedPos,
    ranges: Vec<SelectionRange>,
    kind: Kind,
}

#[derive(Clone)]
pub struct Selection(Arc<SelectionData>);

impl Selection {
    fn new(anchor: ResolvedPos, head: ResolvedPos, kind: Kind) -> Selection {
        let range =
            SelectionRange { from: anchor.min(&head).clone(), to: anchor.max(&head).clone() };
        Selection(Arc::new(SelectionData { anchor, head, ranges: vec![range], kind }))
    }

    /// Without ranges there is one, from the anchor to the head.
    pub fn custom(
        anchor: ResolvedPos,
        head: ResolvedPos,
        ranges: Vec<SelectionRange>,
        kind: Arc<dyn CustomSelection>,
    ) -> Selection {
        if ranges.is_empty() {
            return Selection::new(anchor, head, Kind::Custom(kind));
        }
        Selection(Arc::new(SelectionData { anchor, head, ranges, kind: Kind::Custom(kind) }))
    }

    /// `new TextSelection`
    pub fn text(anchor: ResolvedPos, head: ResolvedPos) -> Selection {
        Selection::new(anchor, head, Kind::Text)
    }

    /// `TextSelection.create`
    pub fn text_at(doc: &Node, anchor: i64, head: i64) -> Result<Selection> {
        let start = doc.resolve(anchor)?;
        let end = if head == anchor { start.clone() } else { doc.resolve(head)? };
        Ok(Selection::text(start, end))
    }

    /// `new NodeSelection`: the node after a position, which must be there.
    pub fn node(pos: ResolvedPos) -> Result<Selection> {
        let node = pos.node_after()?.ok_or_else(|| Error::missing("a node to select"))?;
        let end = pos.doc().resolve(pos.pos() + node.node_size())?;
        Ok(Selection::new(pos, end, Kind::Node(node)))
    }

    pub fn node_at(doc: &Node, pos: i64) -> Result<Selection> {
        Selection::node(doc.resolve(pos)?)
    }

    pub fn all(doc: &Node) -> Result<Selection> {
        let end = doc.resolve(doc.content().size())?;
        Ok(Selection::new(doc.resolve(0)?, end, Kind::All))
    }

    /// `NodeSelection.isSelectable`
    pub fn is_selectable(node: &Node) -> bool {
        !node.is_text() && !matches!(node.node_type().spec().get("selectable"), Value::Bool(false))
    }

    /// Whether the two are one, not only alike.
    pub fn ptr_eq(&self, other: &Selection) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }

    pub fn anchor_pos(&self) -> &ResolvedPos {
        &self.0.anchor
    }

    pub fn head_pos(&self) -> &ResolvedPos {
        &self.0.head
    }

    pub fn ranges(&self) -> &[SelectionRange] {
        &self.0.ranges
    }

    pub fn from_pos(&self) -> &ResolvedPos {
        &self.0.ranges[0].from
    }

    pub fn to_pos(&self) -> &ResolvedPos {
        &self.0.ranges[0].to
    }

    pub fn anchor(&self) -> i64 {
        self.0.anchor.pos()
    }

    pub fn head(&self) -> i64 {
        self.0.head.pos()
    }

    pub fn from(&self) -> i64 {
        self.from_pos().pos()
    }

    pub fn to(&self) -> i64 {
        self.to_pos().pos()
    }

    pub fn is_empty(&self) -> bool {
        self.0.ranges.iter().all(|range| range.from.pos() == range.to.pos())
    }

    pub fn is_text(&self) -> bool {
        matches!(self.0.kind, Kind::Text)
    }

    pub fn is_all(&self) -> bool {
        matches!(self.0.kind, Kind::All)
    }

    /// The node of a node selection.
    pub fn selected_node(&self) -> Option<&Node> {
        if let Kind::Node(node) = &self.0.kind { Some(node) } else { None }
    }

    pub fn as_custom(&self) -> Option<&dyn CustomSelection> {
        if let Kind::Custom(kind) = &self.0.kind { Some(&**kind) } else { None }
    }

    /// `$cursor`: the caret, of an empty text selection.
    pub fn cursor(&self) -> Option<&ResolvedPos> {
        (self.is_text() && self.anchor() == self.head()).then_some(&self.0.head)
    }

    pub fn map(&self, doc: &Node, mapping: &dyn Mappable) -> Result<Selection> {
        match &self.0.kind {
            Kind::Text => {
                let head = doc.resolve(mapping.map(self.head(), 1))?;
                if !head.parent().inline_content() {
                    return Selection::near(&head, 1);
                }
                let anchor = doc.resolve(mapping.map(self.anchor(), 1))?;
                let inline = anchor.parent().inline_content();
                Ok(Selection::text(if inline { anchor } else { head.clone() }, head))
            }
            Kind::Node(_) => {
                let result = mapping.map_result(self.anchor(), 1);
                let pos = doc.resolve(result.pos)?;
                if result.deleted() { Selection::near(&pos, 1) } else { Selection::node(pos) }
            }
            Kind::All => Selection::all(doc),
            Kind::Custom(kind) => kind.map(self, doc, mapping),
        }
    }

    pub fn content(&self) -> Result<Slice> {
        match &self.0.kind {
            Kind::Node(node) => return Ok(Slice::new(node.clone().into(), 0, 0)),
            Kind::Custom(kind) => {
                if let Some(content) = kind.content(self) {
                    return content;
                }
            }
            _ => {}
        }
        self.from_pos().doc().slice_with(self.from(), self.to(), true)
    }

    /// Puts a slice in place of the selection. No slice is JavaScript's `Slice.empty`, which some
    /// kinds take for a deletion.
    pub fn replace(&self, tr: &mut Transaction, content: Option<&Slice>) -> Result<()> {
        match (&self.0.kind, content) {
            (Kind::Text, None) => {
                self.replace_ranges(tr, &Slice::empty())?;
                if let Some(marks) = self.from_pos().marks_across(self.to_pos()) {
                    tr.ensure_marks(&marks)?;
                }
                Ok(())
            }
            (Kind::All, None) => {
                let size = tr.doc.content().size();
                tr.delete(0, size)?;
                let start = Selection::at_start(&tr.doc)?;
                if start != tr.selection()? {
                    tr.set_selection(start)?;
                }
                Ok(())
            }
            (Kind::Custom(kind), content) => {
                if let Some(done) = kind.replace(self, tr, content) {
                    return done;
                }
                self.replace_ranges(tr, content.unwrap_or(&Slice::empty()))
            }
            (_, content) => self.replace_ranges(tr, content.unwrap_or(&Slice::empty())),
        }
    }

    fn replace_ranges(&self, tr: &mut Transaction, content: &Slice) -> Result<()> {
        // The selection goes after the inserted content: backwards from there when that ends in
        // an inline node.
        let mut last_node = content.content.last_child();
        let mut last_parent = None;
        for _ in 0..content.open_end {
            last_parent = last_node;
            last_node = last_node.ok_or_else(|| Error::missing("a last node"))?.last_child();
        }
        let map_from = tr.steps.len();
        for (i, SelectionRange { from, to }) in self.0.ranges.iter().enumerate() {
            let mapping = tr.mapping.slice_from(map_from);
            let (from, to) = (mapping.map(from.pos(), 1), mapping.map(to.pos(), 1));
            if i > 0 {
                tr.replace_range(from, to, &Slice::empty())?;
                continue;
            }
            tr.replace_range(from, to, content)?;
            let inline = match last_node {
                Some(node) => node.is_inline(),
                None => last_parent.is_some_and(Node::is_textblock),
            };
            selection_to_insertion_end(tr, map_from, if inline { -1 } else { 1 })?;
        }
        Ok(())
    }

    pub fn replace_with(&self, tr: &mut Transaction, node: &Node) -> Result<()> {
        if let Kind::Custom(kind) = &self.0.kind
            && let Some(done) = kind.replace_with(self, tr, node)
        {
            return done;
        }
        let map_from = tr.steps.len();
        for (i, SelectionRange { from, to }) in self.0.ranges.iter().enumerate() {
            let mapping = tr.mapping.slice_from(map_from);
            let (from, to) = (mapping.map(from.pos(), 1), mapping.map(to.pos(), 1));
            if i > 0 {
                tr.delete_range(from, to)?;
            } else {
                tr.replace_range_with(from, to, node.clone())?;
                let bias = if node.is_inline() { -1 } else { 1 };
                selection_to_insertion_end(tr, map_from, bias)?;
            }
        }
        Ok(())
    }

    /// The first selection at or after a position (`dir` 1), or before it (-1).
    pub fn find_from(pos: &ResolvedPos, dir: i64, text_only: bool) -> Result<Option<Selection>> {
        if pos.parent().inline_content() {
            return Ok(Some(Selection::text(pos.clone(), pos.clone())));
        }
        let doc = pos.doc();
        let inner =
            find_selection_in(doc, pos.parent(), pos.pos(), pos.parent_index(), dir, text_only)?;
        if inner.is_some() {
            return Ok(inner);
        }
        for depth in (0..pos.depth()).rev() {
            let (at, index) = (pos.node(depth)?, pos.index(depth)?);
            let found = if dir < 0 {
                find_selection_in(doc, at, pos.before(depth + 1)?, index, dir, text_only)?
            } else {
                find_selection_in(doc, at, pos.after(depth + 1)?, index + 1, dir, text_only)?
            };
            if found.is_some() {
                return Ok(found);
            }
        }
        Ok(None)
    }

    pub fn near(pos: &ResolvedPos, bias: i64) -> Result<Selection> {
        if let Some(found) = Selection::find_from(pos, bias, false)? {
            return Ok(found);
        }
        match Selection::find_from(pos, -bias, false)? {
            Some(found) => Ok(found),
            None => Selection::all(pos.doc()),
        }
    }

    pub fn at_start(doc: &Node) -> Result<Selection> {
        match find_selection_in(doc, doc, 0, 0, 1, false)? {
            Some(found) => Ok(found),
            None => Selection::all(doc),
        }
    }

    pub fn at_end(doc: &Node) -> Result<Selection> {
        match find_selection_in(doc, doc, doc.content().size(), doc.child_count(), -1, false)? {
            Some(found) => Ok(found),
            None => Selection::all(doc),
        }
    }

    /// `TextSelection.between`: a text selection as near to the two positions as there is, moving
    /// towards `bias` (0 for none given), or another kind when there is no text around.
    pub fn between(anchor: &ResolvedPos, head: &ResolvedPos, bias: i64) -> Result<Selection> {
        let distance = anchor.pos() - head.pos();
        let bias = if bias != 0 && distance == 0 {
            bias
        } else if distance >= 0 {
            1
        } else {
            -1
        };
        let (mut anchor, mut head) = (anchor.clone(), head.clone());
        if !head.parent().inline_content() {
            let found = match Selection::find_from(&head, bias, true)? {
                Some(found) => Some(found),
                None => Selection::find_from(&head, -bias, true)?,
            };
            match found {
                Some(found) => head = found.head_pos().clone(),
                None => return Selection::near(&head, bias),
            }
        }
        if !anchor.parent().inline_content() {
            if distance == 0 {
                anchor = head.clone();
            } else {
                let found = match Selection::find_from(&anchor, -bias, true)? {
                    Some(found) => Some(found),
                    None => Selection::find_from(&anchor, bias, true)?,
                };
                let found = found.ok_or_else(|| Error::missing("a text selection"))?;
                anchor = found.anchor_pos().clone();
                if (anchor.pos() < head.pos()) != (distance < 0) {
                    anchor = head.clone();
                }
            }
        }
        Ok(Selection::text(anchor, head))
    }

    pub fn bookmark(&self) -> Result<Bookmark> {
        Ok(match &self.0.kind {
            Kind::Text => Bookmark::Text(self.anchor(), self.head()),
            Kind::Node(_) => Bookmark::Node(self.anchor()),
            Kind::All => Bookmark::All,
            Kind::Custom(kind) => kind.bookmark(self)?,
        })
    }

    pub fn to_json(&self) -> Value {
        match &self.0.kind {
            Kind::Text => Value::object([
                ("type", "text".into()),
                ("anchor", self.anchor().into()),
                ("head", self.head().into()),
            ]),
            Kind::Node(_) => {
                Value::object([("type", "node".into()), ("anchor", self.anchor().into())])
            }
            Kind::All => Value::object([("type", "all".into())]),
            Kind::Custom(kind) => kind.to_json(self),
        }
    }

    /// A text, node or whole selection. Kinds of one's own are read by whoever has them.
    /// `Selection.fromJSON(doc, this.toJSON())`
    pub fn placed_in(&self, doc: &Node) -> Result<Selection> {
        match &self.0.kind {
            Kind::Custom(kind) => kind.placed_in(self, doc),
            _ => Selection::from_json(doc, &self.to_json()),
        }
    }

    pub fn from_json(doc: &Node, json: &Value) -> Result<Selection> {
        let kind = json.get("type");
        if !kind.truthy() {
            return Err(Error::range("Invalid input for Selection.fromJSON"));
        }
        let int = |name: &str| {
            let number = json.get(name).as_int();
            number.ok_or_else(|| Error::range("Invalid input for Selection.fromJSON"))
        };
        let kind = kind.to_js_string().to_string_lossy();
        match kind.as_str() {
            "text" => {
                let (anchor, head) = (int("anchor")?, int("head")?);
                Ok(Selection::text(doc.resolve(anchor)?, doc.resolve(head)?))
            }
            "node" => Selection::node_at(doc, int("anchor")?),
            "all" => Selection::all(doc),
            _ => Err(Error::range(format!("No selection type {kind} defined"))),
        }
    }
}

impl PartialEq for Selection {
    fn eq(&self, other: &Selection) -> bool {
        match (&self.0.kind, &other.0.kind) {
            (Kind::Text, Kind::Text) => {
                self.anchor() == other.anchor() && self.head() == other.head()
            }
            (Kind::Node(_), Kind::Node(_)) => self.anchor() == other.anchor(),
            (Kind::All, Kind::All) => true,
            (Kind::Custom(kind), _) => kind.eq(self, other),
            _ => false,
        }
    }
}

impl fmt::Debug for Selection {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.to_json().to_json())
    }
}

pub trait CustomBookmark: Send + Sync {
    fn map(&self, mapping: &dyn Mappable) -> Bookmark;
    fn resolve(&self, doc: &Node) -> Result<Selection>;
}

/// A selection without a document, which can be mapped over changes before it is made again.
#[derive(Clone)]
pub enum Bookmark {
    Text(i64, i64),
    Node(i64),
    All,
    Custom(Arc<dyn CustomBookmark>),
}

impl Bookmark {
    pub fn map(&self, mapping: &dyn Mappable) -> Bookmark {
        match self {
            Bookmark::Text(anchor, head) => {
                Bookmark::Text(mapping.map(*anchor, 1), mapping.map(*head, 1))
            }
            Bookmark::Node(anchor) => {
                let result = mapping.map_result(*anchor, 1);
                if result.deleted() {
                    Bookmark::Text(result.pos, result.pos)
                } else {
                    Bookmark::Node(result.pos)
                }
            }
            Bookmark::All => Bookmark::All,
            Bookmark::Custom(bookmark) => bookmark.map(mapping),
        }
    }

    pub fn resolve(&self, doc: &Node) -> Result<Selection> {
        match self {
            Bookmark::Text(anchor, head) => {
                Selection::between(&doc.resolve(*anchor)?, &doc.resolve(*head)?, 0)
            }
            Bookmark::Node(anchor) => {
                let pos = doc.resolve(*anchor)?;
                if pos.node_after()?.is_some_and(|node| Selection::is_selectable(&node)) {
                    return Selection::node(pos);
                }
                Selection::near(&pos, 1)
            }
            Bookmark::All => Selection::all(doc),
            Bookmark::Custom(bookmark) => bookmark.resolve(doc),
        }
    }
}

fn find_selection_in(
    doc: &Node,
    node: &Node,
    mut pos: i64,
    index: usize,
    dir: i64,
    text: bool,
) -> Result<Option<Selection>> {
    if node.inline_content() {
        return Selection::text_at(doc, pos, pos).map(Some);
    }
    let count = node.child_count();
    let mut forward = node.content().children_from(index.min(count));
    let mut backward = node.children().take(index.min(count)).rev();
    loop {
        let child = if dir > 0 { forward.next() } else { backward.next() };
        let Some(child) = child else { return Ok(None) };
        if !child.is_atom() {
            let start = if dir < 0 { child.child_count() } else { 0 };
            let inner = find_selection_in(doc, child, pos + dir, start, dir, text)?;
            if inner.is_some() {
                return Ok(inner);
            }
        } else if !text && Selection::is_selectable(child) {
            let start = pos - if dir < 0 { child.node_size() } else { 0 };
            return Selection::node_at(doc, start).map(Some);
        }
        pos += child.node_size() * dir;
    }
}

fn selection_to_insertion_end(tr: &mut Transaction, start_len: usize, bias: i64) -> Result<()> {
    if tr.steps.len() <= start_len {
        return Ok(());
    }
    if !matches!(tr.steps.last(), Some(Step::Replace(_) | Step::ReplaceAround(_))) {
        return Ok(());
    }
    let mut end = None;
    if let Some(map) = tr.mapping.maps().last() {
        map.for_each(|_, _, _, new_to| {
            end.get_or_insert(new_to);
        });
    }
    let end = tr.doc.resolve(end.ok_or_else(|| Error::missing("a changed range"))?)?;
    tr.set_selection(Selection::near(&end, bias)?)
}
