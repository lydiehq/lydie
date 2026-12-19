//! The adapter: a Plume document held in one Rune `TextEdit`, one line per block (a code
//! block takes a line per line of code).
//!
//! Rune changes text itself and says only that it changed, so the adapter keeps the text it
//! last agreed on and reads the change from the difference, as the iOS adapter reads its text
//! storage. Return, Backspace at the start of a block and shortcuts are taken before Rune sees
//! them and sent to the engine.

use rune::{Block as Line, Key, KeyEvent, Mark, MarkRange, TextEdit};
use serde_json::{Value, json};

use crate::engine::{Block, Engine, FormatState, Point, SelectionRange, Update};

pub struct Doc {
    pub engine: Engine,
    pub blocks: Vec<Block>,
    /// The text of the `TextEdit` when the adapter and the engine last agreed.
    shown: String,
    selection: Option<SelectionRange>,
    pub format: FormatState,
    pub edits: usize,
    pub quiet_edits: usize,
    pub patches: usize,
}

fn to_utf16(text: &str, byte: usize) -> usize {
    text[..byte.min(text.len())].encode_utf16().count()
}

fn to_byte(text: &str, utf16: usize) -> usize {
    let mut units = 0;
    for (byte, character) in text.char_indices() {
        if units >= utf16 {
            return byte;
        }
        units += character.len_utf16();
    }
    text.len()
}

fn is_rule(block: &Block) -> bool {
    block.kind == "atom" && block.node == "horizontalRule"
}

/// What the `TextEdit` holds for a block. A divider is an empty line Rune draws as a rule;
/// other objects have no drawing here yet.
fn line(block: &Block) -> String {
    if block.kind == "text" {
        block.text.clone()
    } else if is_rule(block) {
        String::new()
    } else {
        format!("[{}]", block.node)
    }
}

fn line_kind(block: &Block) -> Line {
    if is_rule(block) {
        return Line::Rule;
    }
    if block.code {
        return Line::Code;
    }
    if block.node == "heading" {
        return Line::Heading(block.attrs["level"].as_u64().unwrap_or(1) as u8);
    }
    let lists = block.containers.iter().filter(|container| container.style.indent.is_some()).count();
    let marker = block.containers.iter().enumerate().rev().find_map(|(index, container)| {
        container.style.marker.as_ref().filter(|_| index >= block.lead)
    });
    if let Some(marker) = marker {
        let level = lists.saturating_sub(1).min(3) as u8;
        return if marker.kind == "number" { Line::Numbered(level) } else { Line::Bullet(level) };
    }
    if block.containers.iter().any(|container| container.style.bar == Some(true)) {
        return Line::Quote;
    }
    Line::Paragraph
}

/// The view's own rule for text it inserts: it takes the formatting of the character before
/// it. The same as `editNatively` in the engine, in UTF-16 offsets.
fn edit_natively(block: &mut Block, from: usize, to: usize, text: &str) {
    let inserted = text.encode_utf16().count();
    let end = from + inserted;
    let shift = |offset: usize| offset + inserted - (to - from);
    block.runs = block
        .runs
        .iter()
        .filter_map(|run| {
            let start = if run.from < from { run.from } else if run.from >= to { shift(run.from) } else { end };
            let stop = if run.to < from { run.to } else if run.to > to { shift(run.to) } else { end };
            (stop > start).then(|| crate::engine::MarkRun { from: start, to: stop, marks: run.marks.clone() })
        })
        .collect();
    let (a, b) = (to_byte(&block.text, from), to_byte(&block.text, to));
    block.text.replace_range(a..b, text);
}

impl Doc {
    pub fn open(script: &str, doc: Value) -> (Self, TextEdit) {
        let mut engine = Engine::new(script);
        let snapshot = engine.open(doc);
        let mut this = Self {
            engine,
            blocks: snapshot.blocks,
            shown: String::new(),
            selection: snapshot.selection,
            format: snapshot.format,
            edits: 0,
            quiet_edits: 0,
            patches: 0,
        };
        let (text, marks, lines) = this.compose();
        let mut edit = TextEdit::from_parts(text.clone(), marks, lines).with_return_inserts_newline(true);
        edit.set_caret(0);
        this.shown = text;
        (this, edit)
    }

    fn compose(&self) -> (String, Vec<MarkRange>, Vec<Line>) {
        let mut text = String::new();
        let mut marks = Vec::new();
        let mut lines = Vec::new();
        for (index, block) in self.blocks.iter().enumerate() {
            if index > 0 {
                text.push('\n');
            }
            let start = text.len();
            let held = line(block);
            let kind = line_kind(block);
            for _ in held.split('\n') {
                lines.push(kind);
            }
            if block.kind == "text" {
                for run in &block.runs {
                    let range = start + to_byte(&held, run.from)..start + to_byte(&held, run.to);
                    for mark in &run.marks {
                        let mark = match mark.kind.as_str() {
                            "bold" => Mark::Bold,
                            "italic" => Mark::Italic,
                            "strike" => Mark::Strike,
                            "code" => Mark::Code,
                            "link" => Mark::Link(String::new()),
                            // Rune has no highlight; underline keeps it visible.
                            "highlight" => Mark::Underline,
                            _ => continue,
                        };
                        if !range.is_empty() && !block.code {
                            marks.push(MarkRange::new(range.clone(), mark));
                        }
                    }
                }
            }
            text.push_str(&held);
        }
        (text, marks, lines)
    }

    fn start(&self, index: usize) -> usize {
        self.blocks[..index].iter().map(|block| line(block).len() + 1).sum()
    }

    pub fn end_of(&self, index: usize) -> usize {
        self.start(index) + line(&self.blocks[index]).len()
    }

    /// The block a byte offset of the shown text lies in, and the byte offset inside it.
    fn locate(&self, byte: usize) -> (usize, usize) {
        let mut start = 0;
        for (index, block) in self.blocks.iter().enumerate() {
            let end = start + line(block).len();
            if byte <= end {
                return (index, byte - start);
            }
            start = end + 1;
        }
        let last = self.blocks.len().saturating_sub(1);
        (last, self.blocks.last().map_or(0, |block| line(block).len()))
    }

    fn point(&self, byte: usize) -> Point {
        let (index, inside) = self.locate(byte);
        let block = &self.blocks[index];
        let offset = if block.kind == "text" { to_utf16(&block.text, inside) } else { 0 };
        Point { block: block.key.clone(), offset }
    }

    fn byte(&self, point: &Point) -> Option<usize> {
        let index = self.blocks.iter().position(|block| block.key == point.block)?;
        let block = &self.blocks[index];
        let inside = if block.kind == "text" { to_byte(&block.text, point.offset) } else { 0 };
        Some(self.start(index) + inside)
    }

    fn take(&mut self, update: Update) -> bool {
        self.selection = update.selection;
        self.format = update.format;
        if let Some(reset) = update.reset {
            self.blocks = reset;
            return true;
        }
        let changed = !update.patches.is_empty();
        for patch in update.patches {
            self.patches += 1;
            if patch.kind == "splice" {
                self.blocks.retain(|block| !patch.remove.contains(&block.key));
                let at = match &patch.after {
                    Some(after) => self.blocks.iter().position(|block| &block.key == after).map_or(0, |index| index + 1),
                    None => 0,
                };
                self.blocks.splice(at..at, patch.insert);
            } else if let Some(block) = patch.block
                && let Some(held) = self.blocks.iter_mut().find(|held| held.key == block.key)
            {
                *held = block;
            }
        }
        changed
    }

    /// Puts what the adapter holds into the `TextEdit`. `amend_text` keeps Rune's caret,
    /// composition and scroll position across the change.
    fn render(&mut self, edit: &mut TextEdit) {
        let (text, marks, lines) = self.compose();
        edit.amend_text(text.clone());
        edit.set_blocks(lines);
        edit.set_marks(marks);
        if let Some(selection) = &self.selection
            && let (Some(anchor), Some(head)) = (self.byte(&selection.anchor), self.byte(&selection.head))
        {
            edit.set_selection(anchor, head);
        }
        self.shown = text;
    }

    fn send(&mut self, intent: Value, edit: &mut TextEdit) -> bool {
        let update = self.engine.dispatch(intent);
        let handled = update.handled;
        self.take(update);
        self.render(edit);
        handled
    }

    fn sync_selection(&mut self, edit: &TextEdit) {
        if self.blocks.is_empty() {
            return;
        }
        let read = SelectionRange { anchor: self.point(edit.anchor), head: self.point(edit.focus) };
        if self.selection.as_ref() == Some(&read) {
            return;
        }
        let update =
            self.engine.dispatch(json!({ "type": "select", "anchor": read.anchor.json(), "head": read.head.json() }));
        self.selection = update.selection;
        self.format = update.format;
    }

    pub fn command(&mut self, name: &str, args: Value, edit: &mut TextEdit) {
        self.sync_selection(edit);
        self.send(json!({ "type": "command", "name": name, "args": args }), edit);
    }

    pub fn remote(&mut self, text: &str, edit: &mut TextEdit) {
        let update = self.engine.remote(text);
        self.take(update);
        self.render(edit);
    }

    /// Before Rune handles a key. True when the engine took it.
    pub fn on_key(&mut self, event: &KeyEvent, edit: &mut TextEdit) -> bool {
        let mods = event.mods;
        let collapsed = edit.anchor == edit.focus;
        match &event.key {
            Key::Enter if !mods.cmd => {
                self.sync_selection(edit);
                self.send(json!({ "type": if mods.shift { "lineBreak" } else { "split" } }), edit);
                true
            }
            Key::Backspace | Key::Delete if collapsed && !mods.cmd && !mods.alt => {
                let backward = event.key == Key::Backspace;
                let (index, inside) = self.locate(edit.focus);
                let at_edge = if backward { inside == 0 } else { inside == line(&self.blocks[index]).len() };
                if !at_edge {
                    return false;
                }
                self.sync_selection(edit);
                let direction = if backward { "backward" } else { "forward" };
                self.send(json!({ "type": "delete", "direction": direction, "unit": "character" }), edit);
                true
            }
            Key::Tab => {
                self.sync_selection(edit);
                self.send(json!({ "type": "key", "key": if mods.shift { "Shift-Tab" } else { "Tab" } }), edit);
                true
            }
            Key::Command(character) => {
                self.sync_selection(edit);
                let name = format!(
                    "Mod-{}{}{character}",
                    if mods.alt { "Alt-" } else { "" },
                    if mods.shift { "Shift-" } else { "" }
                );
                self.send(json!({ "type": "key", "key": name }), edit)
            }
            _ => false,
        }
    }

    /// After Rune changed the text: typing, deleting inside a line, a paste, an input method.
    pub fn on_change(&mut self, edit: &mut TextEdit) {
        if edit.text == self.shown {
            return;
        }
        let (old, new) = (self.shown.as_bytes(), edit.text.as_bytes());
        let mut head = 0;
        while head < old.len() && head < new.len() && old[head] == new[head] {
            head += 1;
        }
        while !self.shown.is_char_boundary(head) || !edit.text.is_char_boundary(head) {
            head -= 1;
        }
        let mut tail = 0;
        while tail < old.len() - head && tail < new.len() - head && old[old.len() - 1 - tail] == new[new.len() - 1 - tail] {
            tail += 1;
        }
        while !self.shown.is_char_boundary(old.len() - tail) || !edit.text.is_char_boundary(new.len() - tail) {
            tail -= 1;
        }
        let inserted = edit.text[head..new.len() - tail].to_string();
        let (first, from_byte) = self.locate(head);
        let (last, to_byte_inside) = self.locate(old.len() - tail);
        let from = self.point(head);
        let to = self.point(old.len() - tail);

        let block = &self.blocks[first];
        let inside = first == last && block.kind == "text" && (block.code || !inserted.contains('\n'));
        if inside {
            let (a, b) = (to_utf16(&block.text, from_byte), to_utf16(&block.text, to_byte_inside));
            edit_natively(&mut self.blocks[first], a, b, &inserted);
        }
        self.edits += 1;
        let update = self.engine.dispatch(json!({
            "type": "edit", "from": from.json(), "to": to.json(), "text": inserted,
            "applied": true, "composing": edit.is_composing(),
        }));
        let changed = self.take(update);
        if changed || !inside {
            self.render(edit);
        } else {
            self.quiet_edits += 1;
            self.shown = edit.text.clone();
            // Rune decides for itself whether typed text joins a mark beside it.
            let (_, marks, _) = self.compose();
            edit.set_marks(marks);
        }
    }

    pub fn on_selection(&mut self, edit: &TextEdit) {
        if edit.is_composing() || edit.text != self.shown {
            return;
        }
        self.sync_selection(edit);
    }

    /// Whether the text on screen, the blocks the adapter holds and the engine agree.
    pub fn mismatch(&mut self, edit: &TextEdit) -> Option<String> {
        let engine = self.engine.snapshot().blocks;
        if engine.len() != self.blocks.len() {
            return Some(format!("{} blocks held, {} in the engine", self.blocks.len(), engine.len()));
        }
        for (index, (held, wanted)) in self.blocks.iter().zip(&engine).enumerate() {
            if held != wanted {
                return Some(format!("block {index}: holds {:?}, engine has {:?}", held.text, wanted.text));
            }
        }
        let (text, marks, lines) = self.compose();
        if text != edit.text {
            return Some(format!("the text shows {:?}, the blocks say {:?}", edit.text, text));
        }
        if marks != edit.marks() {
            return Some(format!("marks differ: {:?} shown, {:?} held", edit.marks(), marks));
        }
        if lines != edit.blocks() {
            return Some(format!("lines differ: {:?} shown, {:?} held", edit.blocks(), lines));
        }
        None
    }
}
