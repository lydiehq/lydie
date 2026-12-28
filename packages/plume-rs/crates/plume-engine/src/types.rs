//! The view protocol (`packages/plume/src/types.ts`) and its JSON.

use std::sync::Arc;

use plume_model::{Attrs, Mark, Marks, Str, Value, json, number_to_string};

/// A block's or a container's key; the document's own is 0.
pub type Key = u32;

pub fn key_text(key: Key) -> String {
    if key == 0 {
        return "root".into();
    }
    let mut digits = Vec::new();
    let mut rest = key;
    while rest > 0 {
        digits.extend(char::from_digit(rest % 36, 36));
        rest /= 36;
    }
    digits.push('b');
    digits.iter().rev().collect()
}

pub fn key_from(value: &Value) -> Option<Key> {
    let text = value.as_str()?.to_string_lossy();
    if text == "root" {
        return Some(0);
    }
    let key = Key::from_str_radix(text.strip_prefix('b')?, 36).ok()?;
    (key > 0 && key_text(key) == text).then_some(key)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Text,
    Atom,
}

#[derive(Debug)]
pub struct Container {
    pub key: Key,
    pub type_name: Str,
    pub attrs: Attrs,
    pub style: Value,
}

/// Outermost first.
pub type Containers = Arc<Vec<Arc<Container>>>;

#[derive(Clone, Debug)]
pub struct MarkRun {
    pub from: i64,
    pub to: i64,
    pub marks: Marks,
}

#[derive(Clone, Debug)]
pub struct InlineAtom {
    pub at: i64,
    pub type_name: Str,
    pub attrs: Attrs,
    pub view: Value,
    pub label: Str,
}

/// A range that is not part of the document, cut to one block.
#[derive(Clone, Debug)]
pub struct Decoration {
    pub id: Str,
    pub group: Str,
    pub kind: Str,
    pub attrs: Attrs,
    pub from: i64,
    pub to: i64,
}

pub type Decorated = Option<Arc<Vec<Decoration>>>;

/// A block's text, in bytes where every unit is less than 256: the page's own nodes hold it too.
#[derive(Clone, Debug)]
pub enum BlockText {
    Bytes(Arc<[u8]>),
    Units(Str),
}

impl BlockText {
    pub fn len(&self) -> usize {
        match self {
            BlockText::Bytes(bytes) => bytes.len(),
            BlockText::Units(units) => units.len(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn units(&self) -> Str {
        match self {
            BlockText::Bytes(bytes) => bytes.iter().map(|byte| u16::from(*byte)).collect(),
            BlockText::Units(units) => units.clone(),
        }
    }
}

impl From<Vec<u16>> for BlockText {
    fn from(units: Vec<u16>) -> BlockText {
        if units.iter().all(|unit| *unit < 256) {
            BlockText::Bytes(units.iter().map(|unit| *unit as u8).collect())
        } else {
            BlockText::Units(units.into())
        }
    }
}

/// Shared with the node it is the text of.
impl From<Str> for BlockText {
    fn from(units: Str) -> BlockText {
        BlockText::Units(units)
    }
}

impl PartialEq for BlockText {
    fn eq(&self, other: &BlockText) -> bool {
        match (self, other) {
            (BlockText::Bytes(a), BlockText::Bytes(b)) => a == b,
            (BlockText::Units(a), BlockText::Units(b)) => a == b,
            (BlockText::Bytes(a), BlockText::Units(b))
            | (BlockText::Units(b), BlockText::Bytes(a)) => {
                a.len() == b.len() && a.iter().zip(b.iter()).all(|(a, b)| u16::from(*a) == *b)
            }
        }
    }
}

impl Write for BlockText {
    fn write(&self, to: &mut Writer) {
        self.units().write(to);
    }
}

#[derive(Clone, Debug)]
pub struct Block {
    pub key: Key,
    pub kind: Kind,
    pub type_name: Str,
    pub attrs: Attrs,
    pub containers: Containers,
    /// The block is the first one inside `containers[lead..]`: those draw their marker on it.
    pub lead: usize,
    /// Inline objects are U+FFFC, hard breaks U+2028. An atom block's text is one U+FFFC.
    pub text: BlockText,
    pub runs: Vec<MarkRun>,
    pub atoms: Vec<InlineAtom>,
    pub code: bool,
    pub view: Option<Value>,
    pub label: Option<Str>,
    pub decorations: Decorated,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Point {
    pub block: Key,
    pub offset: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Whole {
    Blocks,
    Cells,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SelectionRange {
    pub anchor: Point,
    pub head: Point,
    pub whole: Option<Whole>,
}

#[derive(Clone, Debug)]
pub struct TextChange {
    pub from: i64,
    pub to: i64,
    pub insert: Str,
}

#[derive(Clone, Debug)]
pub enum Patch {
    Splice {
        after: Option<Key>,
        remove: Vec<Key>,
        insert: Vec<Arc<Block>>,
    },
    /// `whole` replaces whatever the view holds for the block: the engine no longer knows it.
    Update {
        block: Arc<Block>,
        text: Option<TextChange>,
        whole: bool,
    },
}

#[derive(Clone, Debug)]
pub struct FormatState {
    pub marks: Vec<Str>,
    pub block: Option<(Str, Attrs)>,
    pub containers: Vec<Str>,
    pub can: Vec<(Str, bool)>,
    pub can_undo: bool,
    pub can_redo: bool,
}

#[derive(Clone, Debug)]
pub struct FindStatus {
    pub query: Str,
    pub count: usize,
    pub current: i64,
    pub at: Option<SelectionRange>,
}

#[derive(Clone, Debug)]
pub struct Update {
    pub rev: u64,
    pub ack: Value,
    pub handled: bool,
    pub reset: Option<Vec<Arc<Block>>>,
    pub patches: Vec<Patch>,
    pub selection: Option<SelectionRange>,
    pub composing: Option<(Key, i64, i64)>,
    pub format: FormatState,
    pub requests: Vec<Value>,
    pub ruled: Option<Str>,
    pub find: Option<FindStatus>,
    pub unplaced: Vec<Str>,
    pub more: bool,
}

#[derive(Clone, Debug)]
pub struct Snapshot {
    pub rev: u64,
    pub more: bool,
    pub blocks: Vec<Arc<Block>>,
    pub selection: Option<SelectionRange>,
    pub format: FormatState,
}

/// JSON written as it is made, without a tree of values in between.
#[derive(Default)]
pub struct Writer {
    pub out: Vec<u8>,
}

pub trait Write {
    fn write(&self, to: &mut Writer);
}

impl Writer {
    pub fn text<T: Write + ?Sized>(value: &T) -> Vec<u8> {
        let mut writer = Writer::default();
        value.write(&mut writer);
        writer.out
    }

    fn raw(&mut self, text: &str) {
        self.out.extend_from_slice(text.as_bytes());
    }

    pub fn object(&mut self, fields: impl FnOnce(&mut Fields)) {
        self.raw("{");
        let mut own = Fields { to: self, first: true };
        fields(&mut own);
        self.raw("}");
    }

    fn list<T: Write>(&mut self, items: impl IntoIterator<Item = T>) {
        self.raw("[");
        for (i, item) in items.into_iter().enumerate() {
            if i > 0 {
                self.raw(",");
            }
            item.write(self);
        }
        self.raw("]");
    }
}

pub struct Fields<'a> {
    to: &'a mut Writer,
    first: bool,
}

impl Fields<'_> {
    fn name(&mut self, name: &str) {
        if !self.first {
            self.to.raw(",");
        }
        self.first = false;
        self.to.raw("\"");
        self.to.raw(name);
        self.to.raw("\":");
    }

    pub fn set<T: Write + ?Sized>(&mut self, name: &str, value: &T) {
        self.name(name);
        value.write(self.to);
    }

    pub fn maybe<T: Write>(&mut self, name: &str, value: &Option<T>) {
        if let Some(value) = value {
            self.set(name, value);
        }
    }

    pub fn list<T: Write>(&mut self, name: &str, items: impl IntoIterator<Item = T>) {
        self.name(name);
        self.to.list(items);
    }

    fn object(&mut self, name: &str, fields: impl FnOnce(&mut Fields)) {
        self.name(name);
        self.to.object(fields);
    }
}

impl<T: Write + ?Sized> Write for &T {
    fn write(&self, to: &mut Writer) {
        (**self).write(to);
    }
}

impl<T: Write + ?Sized> Write for Arc<T> {
    fn write(&self, to: &mut Writer) {
        (**self).write(to);
    }
}

impl<T: Write> Write for Option<T> {
    fn write(&self, to: &mut Writer) {
        match self {
            Some(value) => value.write(to),
            None => to.raw("null"),
        }
    }
}

impl<T: Write> Write for Vec<T> {
    fn write(&self, to: &mut Writer) {
        to.list(self);
    }
}

impl Write for bool {
    fn write(&self, to: &mut Writer) {
        to.raw(if *self { "true" } else { "false" });
    }
}

impl Write for str {
    fn write(&self, to: &mut Writer) {
        json::write_string(&self.encode_utf16().collect::<Vec<u16>>(), &mut to.out);
    }
}

impl Write for String {
    fn write(&self, to: &mut Writer) {
        self.as_str().write(to);
    }
}

impl Write for Str {
    fn write(&self, to: &mut Writer) {
        json::write_string(self, &mut to.out);
    }
}

impl Write for i64 {
    fn write(&self, to: &mut Writer) {
        to.raw(&number_to_string(*self as f64));
    }
}

impl Write for usize {
    fn write(&self, to: &mut Writer) {
        (*self as i64).write(to);
    }
}

impl Write for Key {
    fn write(&self, to: &mut Writer) {
        to.raw("\"");
        to.raw(&key_text(*self));
        to.raw("\"");
    }
}

impl Write for Value {
    fn write(&self, to: &mut Writer) {
        json::write(self, &mut to.out);
    }
}

impl Write for plume_model::Object {
    fn write(&self, to: &mut Writer) {
        to.raw("{");
        let mut first = true;
        for (name, value) in self.iter().filter(|(_, value)| !value.is_undefined()) {
            if !first {
                to.raw(",");
            }
            first = false;
            name.write(to);
            to.raw(":");
            value.write(to);
        }
        to.raw("}");
    }
}

impl Write for Mark {
    fn write(&self, to: &mut Writer) {
        to.object(|own| {
            own.set("type", self.mark_type().name());
            if !self.attrs().is_empty() {
                own.set("attrs", self.attrs());
            }
        });
    }
}

impl Write for MarkRun {
    fn write(&self, to: &mut Writer) {
        to.object(|own| {
            own.set("from", &self.from);
            own.set("to", &self.to);
            own.list("marks", self.marks.iter());
        });
    }
}

impl Write for InlineAtom {
    fn write(&self, to: &mut Writer) {
        to.object(|own| {
            own.set("at", &self.at);
            own.set("type", &self.type_name);
            own.set("attrs", &self.attrs);
            own.set("view", &self.view);
            own.set("label", &self.label);
        });
    }
}

impl Write for Decoration {
    fn write(&self, to: &mut Writer) {
        to.object(|own| {
            own.set("id", &self.id);
            own.set("group", &self.group);
            own.set("type", &self.kind);
            own.set("attrs", &self.attrs);
            own.set("from", &self.from);
            own.set("to", &self.to);
        });
    }
}

impl Write for Container {
    fn write(&self, to: &mut Writer) {
        to.object(|own| {
            own.set("key", &self.key);
            own.set("type", &self.type_name);
            own.set("attrs", &self.attrs);
            own.set("style", &self.style);
        });
    }
}

impl Write for Block {
    fn write(&self, to: &mut Writer) {
        to.object(|own| {
            own.set("key", &self.key);
            own.set("type", &self.type_name);
            own.set("attrs", &self.attrs);
            own.set("containers", &self.containers);
            own.set("lead", &self.lead);
            own.set("kind", if self.kind == Kind::Text { "text" } else { "atom" });
            own.set("text", &self.text);
            own.set("runs", &self.runs);
            own.set("atoms", &self.atoms);
            own.set("code", &self.code);
            own.maybe("view", &self.view);
            own.maybe("label", &self.label);
            own.maybe("decorations", &self.decorations);
        });
    }
}

impl Write for Point {
    fn write(&self, to: &mut Writer) {
        to.object(|own| {
            own.set("block", &self.block);
            own.set("offset", &self.offset);
        });
    }
}

impl Write for SelectionRange {
    fn write(&self, to: &mut Writer) {
        to.object(|own| {
            own.set("anchor", &self.anchor);
            own.set("head", &self.head);
            match self.whole {
                Some(Whole::Blocks) => own.set("blocks", &true),
                Some(Whole::Cells) => own.set("cells", &true),
                None => {}
            }
        });
    }
}

impl Write for Patch {
    fn write(&self, to: &mut Writer) {
        to.object(|own| match self {
            Patch::Splice { after, remove, insert } => {
                own.set("type", "splice");
                own.set("after", after);
                own.set("remove", remove);
                own.set("insert", insert);
            }
            Patch::Update { block, text, whole } => {
                own.set("type", "update");
                own.set("block", block);
                if let Some(TextChange { from, to, insert }) = text {
                    own.object("text", |own| {
                        own.set("from", from);
                        own.set("to", to);
                        own.set("insert", insert);
                    });
                }
                if *whole {
                    own.set("whole", &true);
                }
            }
        });
    }
}

impl Write for FormatState {
    fn write(&self, to: &mut Writer) {
        to.object(|own| {
            own.set("marks", &self.marks);
            match &self.block {
                Some((type_name, attrs)) => own.object("block", |own| {
                    own.set("type", type_name);
                    own.set("attrs", attrs);
                }),
                None => own.set("block", &None::<bool>),
            }
            own.set("containers", &self.containers);
            own.object("can", |own| {
                for (name, can) in &self.can {
                    if !own.first {
                        own.to.raw(",");
                    }
                    own.first = false;
                    name.write(own.to);
                    own.to.raw(":");
                    can.write(own.to);
                }
            });
            own.set("canUndo", &self.can_undo);
            own.set("canRedo", &self.can_redo);
        });
    }
}

impl Write for FindStatus {
    fn write(&self, to: &mut Writer) {
        to.object(|own| {
            own.set("query", &self.query);
            own.set("count", &self.count);
            own.set("current", &self.current);
            own.set("at", &self.at);
        });
    }
}

impl Update {
    pub fn fields(&self, own: &mut Fields) {
        own.set("rev", &(self.rev as i64));
        own.set("ack", &self.ack);
        own.set("handled", &self.handled);
        own.set("reset", &self.reset);
        own.set("patches", &self.patches);
        own.set("selection", &self.selection);
        match &self.composing {
            Some((block, from, to)) => own.object("composing", |own| {
                own.set("block", block);
                own.set("from", from);
                own.set("to", to);
            }),
            None => own.set("composing", &None::<bool>),
        }
        own.set("format", &self.format);
        own.set("requests", &self.requests);
        own.set("ruled", &self.ruled);
        own.maybe("find", &self.find);
        if !self.unplaced.is_empty() {
            own.set("unplaced", &self.unplaced);
        }
        if self.more {
            own.set("more", &true);
        }
    }
}

impl Write for Update {
    fn write(&self, to: &mut Writer) {
        to.object(|own| self.fields(own));
    }
}

impl Snapshot {
    pub fn fields(&self, own: &mut Fields) {
        own.set("rev", &(self.rev as i64));
        own.set("blocks", &self.blocks);
        own.set("selection", &self.selection);
        own.set("format", &self.format);
        if self.more {
            own.set("more", &true);
        }
    }
}

impl Write for Snapshot {
    fn write(&self, to: &mut Writer) {
        to.object(|own| self.fields(own));
    }
}
