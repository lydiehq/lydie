//! `LateLetters` in packages/plume-yjs/src/kept-blocks.ts. Where Yjs cannot keep the item (a block in another list,
//! or of another kind), the block was written again. What someone typed in the old one before they had that change
//! arrives in an item that is deleted, and is carried over to the new one, as long as this page is open: by the one
//! who made the change, as nobody else would do it too.

use std::collections::HashMap;

use plume_model::{Node, Result, Str};
use plume_state::Transaction;
use plume_transform::{Mappable, Mapping};
use plume_yjs::{Arrived, Id, Insert, New, OrderedMap, RelativePosition, TypeId, TypeKind};

use super::kept::{Lost, Run};
use super::{Binding, LATE};
use crate::util::other;

const LIMIT: usize = 5000;
/// Each line may have been written again since, and an undo may lead back to one before.
const DEEPEST: usize = 1000;
const LAST: i64 = i64::MAX;

struct Link {
    /// Where in the old line each of its texts began.
    texts: HashMap<TypeId, i64>,
    runs: Vec<Run>,
    line: TypeId,
    now: TypeId,
    now_runs: Vec<Run>,
    offsets: Offsets,
}

/// Where in the new line a place in the old one is.
struct Offsets {
    mapping: Mapping,
    from: i64,
    to: i64,
    size: i64,
    is_moved: bool,
    at: Option<i64>,
}

impl Offsets {
    fn now(&self, offset: i64) -> i64 {
        if let Some(at) = self.at {
            return at;
        }
        if self.is_moved {
            return offset.min(self.size);
        }
        (self.mapping.map(self.from + 1 + offset, -1) - self.to - 1).min(self.size).max(0)
    }
}

/// Letters that were carried over, by where they are now.
struct Carried {
    first: Id,
    len: u64,
    to: Id,
}

#[derive(Default)]
pub(super) struct LateLetters {
    links: Vec<Link>,
    lines: OrderedMap<TypeId, usize>,
    texts: HashMap<TypeId, usize>,
    carried: Vec<Carried>,
}

struct Late {
    id: Id,
    parent: TypeId,
    words: Str,
    link: usize,
}

fn is_in(id: Id, first: Id, len: u64) -> bool {
    first.client == id.client && first.clock <= id.clock && id.clock < first.clock + len
}

fn letter_before(link: &Link, offset: i64) -> Option<Id> {
    let run = link.now_runs.iter().rev().find(|run| run.offset < offset)?;
    let within = (offset - run.offset).min(run.len as i64) as u64;
    Some(Id { clock: run.first.clock + within - 1, ..run.first })
}

type Place = (TypeId, i64);

impl Binding {
    /// After a change is written.
    pub(super) fn note_lost(&mut self, lost: Vec<Lost>, tr: &Transaction) -> Result<()> {
        for Lost { leaf, line, texts, to, is_moved, at } in lost {
            let Some(now) = self.line_with(&tr.doc, to.pos + 1)?.filter(|now| *now != line) else {
                continue;
            };
            let now_texts = self.texts_of(now, &to.node);
            let link = self.late.links.len();
            self.late.links.push(Link {
                texts: texts.iter().map(|text| (text.id, text.start)).collect(),
                runs: texts.iter().flat_map(|text| text.runs.iter().copied()).collect(),
                line,
                now,
                now_runs: now_texts.into_iter().flat_map(|text| text.runs).collect(),
                offsets: Offsets {
                    mapping: tr.mapping.clone(),
                    from: leaf.pos,
                    to: to.pos,
                    size: to.node.content().size(),
                    is_moved,
                    at,
                },
            });
            self.doc.keep_type(line);
            self.late.lines.set(line, link);
            for text in texts {
                self.add_late_text(text.id, link);
            }
        }
        while self.late.lines.len() > LIMIT {
            let Some(first) = self.late.lines.iter().next().map(|(line, _)| *line) else { break };
            self.late.lines.remove(&first);
        }
        Ok(())
    }

    fn add_late_text(&mut self, text: TypeId, link: usize) {
        self.doc.keep_type(text);
        self.late.texts.insert(text, link);
    }

    fn line_with(&self, doc: &Node, pos: i64) -> Result<Option<TypeId>> {
        let pos = doc.resolve(pos)?;
        let mut holder = self.root;
        for depth in 0..pos.depth() {
            let element = self.children(holder).get(pos.index(depth)?).copied().flatten();
            let node = pos.node(depth + 1)?;
            let Some(element) = element.filter(|element| self.has_name(*element, node)) else {
                return Ok(None);
            };
            holder = element;
        }
        Ok(Some(holder))
    }

    /// Before a transaction is finished: after it what is deleted may be collected.
    pub fn carry_late(&mut self, tx: usize) -> Result<()> {
        if self.late.lines.is_empty() || self.doc.is_local(tx) {
            return Ok(());
        }
        let mut late = Vec::new();
        for arrival in self.doc.arrivals(tx)? {
            let parent = arrival.parent;
            match arrival.what {
                // The first words in what was an empty line.
                Arrived::Text(text) => {
                    let link = self.late.lines.get(&parent).copied();
                    let Some(link) = link.filter(|_| !self.late.texts.contains_key(&text)) else {
                        continue;
                    };
                    let start = if arrival.has_left { LAST } else { 0 };
                    self.late.links[link].texts.insert(text, start);
                    self.add_late_text(text, link);
                }
                Arrived::Letters(words) => {
                    if let Some(link) = self.late.texts.get(&parent).copied() {
                        late.push(Late { id: arrival.id, parent, words, link });
                    }
                }
            }
        }
        if late.is_empty() {
            return Ok(());
        }
        self.transact(LATE, |binding| {
            while !late.is_empty() {
                let at = binding.first_late(&late)?;
                let own = late.remove(at);
                binding.put_late(&own)?;
            }
            Ok(())
        })
    }

    /// One may be beside another that came with it.
    fn first_late(&self, late: &[Late]) -> Result<usize> {
        for (index, own) in late.iter().enumerate() {
            let Some(origin) = self.doc.origin_at(own.id)? else { return Ok(index) };
            let mut is_beside = false;
            for other in late.iter().filter(|other| other.id != own.id) {
                is_beside |= is_in(origin, other.id, self.doc.len_at(other.id)?);
            }
            if !is_beside {
                return Ok(index);
            }
        }
        Ok(0)
    }

    fn put_late(&mut self, late: &Late) -> Result<()> {
        let mut place = self.place_of_late(late)?;
        if place.is_none() {
            place = self.start_of_line(self.late.links[late.link].line, 0)?;
        }
        if place.is_none() {
            place = self.start_of_line(self.late.links[late.link].now, 0)?;
        }
        let Some((text, index)) = place else { return Ok(()) };
        let client = self.doc.client_id;
        let to = Id { client, clock: self.doc.state_of(client) };
        self.doc.text_insert(text, index as u64, Insert::Text(late.words.clone()), None)?;
        let len = self.doc.len_at(late.id)?;
        self.late.carried.push(Carried { first: late.id, len, to });
        Ok(())
    }

    /// What the letter an old one follows is now.
    fn place_of_late(&mut self, late: &Late) -> Result<Option<Place>> {
        let mut next = self.doc.origin_at(late.id)?;
        while let Some(id) = next {
            if let Some(now) = self.letter_now(id, late.link)? {
                return self.place_after(now, 0);
            }
            next = self.doc.letter_before(id)?;
        }
        let link = &self.late.links[late.link];
        let start = link.texts.get(&late.parent).copied().unwrap_or(0);
        if start <= 0 && link.offsets.now(0) <= 0 {
            return Ok(None);
        }
        let offset = if start == LAST { LAST } else { link.offsets.now(start) };
        match letter_before(link, offset) {
            Some(letter) => self.place_after(letter, 0),
            None => Ok(None),
        }
    }

    fn letter_now(&self, id: Id, link: usize) -> Result<Option<Id>> {
        if let Some(redone) = self.doc.redone(id)? {
            return Ok(Some(redone));
        }
        let mut carried = self.late.carried.iter().rev();
        if let Some(own) = carried.find(|own| is_in(id, own.first, own.len)) {
            return Ok(Some(Id { clock: own.to.clock + id.clock - own.first.clock, ..own.to }));
        }
        let link = &self.late.links[link];
        let run = link.runs.iter().find(|run| is_in(id, run.first, run.len));
        Ok(run.and_then(|run| {
            let offset = run.offset + (id.clock - run.first.clock) as i64 + 1;
            letter_before(link, link.offsets.now(offset))
        }))
    }

    fn place_after(&mut self, id: Id, depth: usize) -> Result<Option<Place>> {
        if depth > DEEPEST {
            return Err(other("A line was written again without end"));
        }
        let text = self.doc.holder_of(id)?.filter(|text| self.is_xml_text(*text));
        let Some(text) = text else { return Ok(None) };
        if self.doc.is_gone(text) {
            // Written again since.
            let Some(link) = self.late.texts.get(&text).copied() else { return Ok(None) };
            return match self.letter_now(id, link)? {
                Some(now) => self.place_after(now, depth + 1),
                None => self.start_of_line(self.late.links[link].now, depth + 1),
            };
        }
        let beside = RelativePosition { of: None, root: None, item: Some(id), assoc: -1 };
        let place = self.doc.absolute_position(&beside, true)?;
        Ok(place.map(|(_, index)| (text, index)))
    }

    fn start_of_line(&mut self, line: TypeId, depth: usize) -> Result<Option<Place>> {
        if depth > DEEPEST {
            return Err(other("A line was written again without end"));
        }
        if self.doc.is_gone(line) {
            let redone = match self.doc.id_of(line) {
                Some(id) => self.doc.redone(id)?,
                None => None,
            };
            if let Some(redone) = redone {
                let element = self.doc.type_with(redone)?.filter(|own| self.is_element(*own));
                return match element {
                    Some(element) => self.start_of_line(element, depth + 1),
                    None => Ok(None),
                };
            }
            let link = self.late.lines.get(&line).map(|link| self.late.links[*link].now);
            return match link.filter(|now| *now != line) {
                Some(now) => self.start_of_line(now, depth + 1),
                None => Ok(None),
            };
        }
        let first = self.children(line).first().copied().flatten();
        if let Some(first) = first.filter(|first| self.is_xml_text(*first)) {
            return Ok(Some((first, 0)));
        }
        let text = self.doc.create(TypeKind::XmlText);
        self.doc.list_insert(line, 0, vec![New::Type(text)])?;
        Ok(Some((text, 0)))
    }
}
