//! A find in the page, in textblocks one at a time: a match may run through marks, not from one block
//! into the next. It looks in what folds hide too.

use std::cell::Cell;
use std::collections::HashMap;
use std::sync::{Arc, LazyLock};

use plume_model::{Attrs, Node, Object, Result, Str};

use crate::decorations::DecorationSpec;
use crate::definition::Preset;
use crate::grapheme::is_inside_character;
use crate::text::ReadText;
use crate::util::{index_of, lower};

pub struct Match {
    id: Str,
    pub from: i64,
    pub to: i64,
}

/// Lower case where that keeps the length, so offsets still fit.
fn fold(text: &[u16]) -> Vec<u16> {
    if text.iter().all(|unit| *unit < 128) {
        let small = |unit: &u16| if (65..=90).contains(unit) { unit + 32 } else { *unit };
        return text.iter().map(small).collect();
    }
    let whole = lower(text);
    if whole.len() == text.len() {
        return whole;
    }
    let mut out = Vec::with_capacity(text.len());
    for char in char::decode_utf16(text.iter().copied()) {
        match char {
            Ok(char) => {
                let mut held = [0; 2];
                let own = char.encode_utf16(&mut held);
                let small = lower(own);
                out.extend_from_slice(if small.len() == own.len() { &small } else { own });
            }
            Err(half) => out.push(half.unpaired_surrogate()),
        }
    }
    out
}

pub struct Finder {
    pub query: Str,
    pub matches: Vec<Match>,
    needle: Vec<u16>,
    id: Option<Str>,
    /// Where the current match was found last: several in one inline object can share an id.
    at: Cell<Option<usize>>,
    doc: Node,
    next: usize,
    preset: Arc<Preset>,
    /// Where the first match is looked for: the caret when the find was opened.
    origin: i64,
}

impl Finder {
    pub fn new(doc: Node, preset: Arc<Preset>, origin: i64) -> Finder {
        let query: Str = "".into();
        let (matches, needle) = (Vec::new(), Vec::new());
        Finder {
            query,
            matches,
            needle,
            id: None,
            at: Cell::new(None),
            doc,
            next: 1,
            preset,
            origin,
        }
    }

    /// The index of the match it is at.
    pub fn current(&self) -> Option<usize> {
        let id = self.id.as_ref()?;
        let is_it = |at: &usize| self.matches.get(*at).is_some_and(|own| own.id == *id);
        let at = self.at.get().filter(is_it);
        self.at.set(at.or_else(|| self.matches.iter().position(|own| own.id == *id)));
        self.at.get()
    }

    pub fn search(&mut self, query: Str) -> Result<()> {
        self.needle = fold(&query);
        self.query = query;
        self.matches = self.within(0, self.doc.child_count(), 0)?;
        self.go_to(self.origin);
        Ok(())
    }

    pub fn step(&mut self, forward: bool) {
        let count = self.matches.len();
        if count == 0 {
            return;
        }
        let at = match (self.current(), forward) {
            (Some(at), true) => (at + 1) % count,
            (Some(at), false) => (at + count - 1) % count,
            (None, true) => 0,
            (None, false) => (2 * count - 2) % count,
        };
        self.id = Some(self.matches[at].id.clone());
    }

    /// Follows an edit: `held` is where the matches' decorations were moved to. Only the top-level
    /// nodes that changed are searched again.
    pub fn update(&mut self, doc: &Node, held: &[DecorationSpec]) -> Result<()> {
        if doc.ptr_eq(&self.doc) {
            return Ok(());
        }
        let (old, now) = (self.doc.content().clone(), doc.content().clone());
        let same = old.children().zip(now.children()).take_while(|(a, b)| a.ptr_eq(b));
        let (start, from) =
            same.fold((0, 0), |(n, size), (node, _)| (n + 1, size + node.node_size()));
        let (mut old_end, mut new_end) = (old.child_count(), now.child_count());
        let mut to = now.size();
        while old_end > start
            && new_end > start
            && old.child(old_end - 1)?.ptr_eq(now.child(new_end - 1)?)
        {
            old_end -= 1;
            new_end -= 1;
            to -= now.child(new_end)?.node_size();
        }
        let shift = now.size() - old.size();
        let was = self.current().map(|at| self.matches[at].from);
        self.doc = doc.clone();
        let mut found = self.within(start, new_end, from)?;
        // A match that is still there keeps its id, and with it its block's decorations.
        if !found.is_empty() {
            let ids: HashMap<(i64, i64), &Str> =
                held.iter().map(|spec| ((spec.from, spec.to), &spec.id)).collect();
            for own in &mut found {
                if let Some(id) = ids.get(&(own.from, own.to)) {
                    own.id = (*id).clone();
                }
            }
        }
        let mut after = Vec::new();
        let mut before = Vec::new();
        for own in std::mem::take(&mut self.matches) {
            if own.from >= to - shift {
                let (from, to) = (own.from + shift, own.to + shift);
                after.push(Match { id: own.id, from, to });
            } else if own.to <= from {
                before.push(own);
            }
        }
        before.extend(found);
        before.extend(after);
        self.matches = before;
        if self.current().is_none() {
            self.go_to(was.unwrap_or(self.origin));
        }
        Ok(())
    }

    pub fn decorations(&self) -> Vec<DecorationSpec> {
        static CURRENT: LazyLock<Attrs> =
            LazyLock::new(|| Arc::new(Object::from_entries(vec![("current".into(), true.into())])));
        let kind: Str = "match".into();
        // Several matches in one inline object are at one place and can share an id.
        let all = self.matches.iter();
        all.map(|Match { id, from, to }| DecorationSpec {
            id: id.clone(),
            kind: kind.clone(),
            from: *from,
            to: *to,
            attrs: (self.id.as_ref() == Some(id)).then(|| CURRENT.clone()),
        })
        .collect()
    }

    fn go_to(&mut self, pos: i64) {
        let at = self.matches.iter().find(|own| own.from >= pos).or(self.matches.first());
        self.id = at.map(|own| own.id.clone());
    }

    fn within(&mut self, start: usize, end: usize, mut pos: i64) -> Result<Vec<Match>> {
        let mut found = Vec::new();
        if self.needle.is_empty() {
            return Ok(found);
        }
        let preset = self.preset.clone();
        let mut read = ReadText::new(&preset, true);
        let content = self.doc.content().clone();
        for node in content.children_from(start).take(end - start) {
            if node.is_textblock() {
                self.block(node, pos, &mut read, &mut found)?;
            } else {
                let size = node.content().size();
                node.try_nodes_between(0, size, |child, at, _, _| {
                    if !child.is_textblock() {
                        return Ok(true);
                    }
                    self.block(child, pos + 1 + at, &mut read, &mut found)?;
                    Ok(false)
                })?;
            }
            pos += node.node_size();
        }
        Ok(found)
    }

    fn block(
        &mut self,
        block: &Node,
        pos: i64,
        read: &mut ReadText,
        found: &mut Vec<Match>,
    ) -> Result<()> {
        read.clear();
        read.block(block, pos)?;
        let hay = fold(&read.text);
        let length = self.needle.len();
        let mut from = 0;
        while let Some(at) = index_of(&hay, &self.needle, from) {
            from = at + length;
            // Part of a character is none: replacing it would leave the rest.
            if is_inside_character(&read.text, at) || is_inside_character(&read.text, from) {
                continue;
            }
            let id = format!("m{}", self.next).as_str().into();
            self.next += 1;
            found.push(Match { id, from: read.start(at), to: read.end(at + length - 1) });
        }
        Ok(())
    }
}
