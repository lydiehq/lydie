//! Updates put together, or cut to what is missing, without a document.

use plume_model::{Error, Result};

use crate::content::TypeKind;
use crate::delete_set::DeleteSet;
use crate::doc::{Body, Id, Item, Parent, Struct};
use crate::encoding::{Decoder, Encoder};
use crate::update::{ParentOf, decode_state_vector, read_struct, write_struct};

/// An update's structs, one after the other.
struct Reader<'a> {
    from: Decoder<'a>,
    clients: u64,
    structs: u64,
    at: Id,
    current: Option<Struct>,
    skips: bool,
}

impl<'a> Reader<'a> {
    fn new(update: &'a [u8], skips: bool) -> Result<Reader<'a>> {
        let mut from = Decoder::new(update);
        let clients = from.var_uint()?;
        let at = Id { client: 0, clock: 0 };
        let mut reader = Reader { from, clients, structs: 0, at, current: None, skips };
        reader.next()?;
        Ok(reader)
    }

    fn next(&mut self) -> Result<Option<Struct>> {
        let before = self.current.take();
        loop {
            while self.structs == 0 {
                if self.clients == 0 {
                    return Ok(before);
                }
                self.clients -= 1;
                self.structs = self.from.var_uint()?;
                self.at = Id { client: self.from.var_uint()?, clock: self.from.var_uint()? };
            }
            self.structs -= 1;
            let own = read_struct(&mut self.from, self.at)?;
            self.at.clock += own.len;
            if self.skips || !matches!(own.body, Body::Skip) {
                self.current = Some(own);
                return Ok(before);
            }
        }
    }
}

fn parent_of(parent: &Parent) -> Result<ParentOf<'_>> {
    match parent {
        Parent::Item(id) => Ok(ParentOf::Item(*id)),
        Parent::Root(name) => Ok(ParentOf::Root(name)),
        _ => Err(Error::missing("an item's parent")),
    }
}

/// Writes structs in runs of one client's. How many are in a run is only known at its end.
#[derive(Default)]
struct Writer {
    client: u64,
    written: u64,
    to: Encoder,
    runs: Vec<(u64, Vec<u8>)>,
}

impl Writer {
    fn flush(&mut self) {
        if self.written > 0 {
            self.runs.push((self.written, std::mem::take(&mut self.to.out)));
            self.written = 0;
        }
    }

    fn write(&mut self, own: &Struct, offset: u64) -> Result<()> {
        if self.client != own.id.client {
            self.flush();
        }
        if self.written == 0 {
            self.client = own.id.client;
            self.to.var_uint(own.id.client);
            self.to.var_uint(own.id.clock + offset);
        }
        self.written += 1;
        write_struct(&mut self.to, own, offset, parent_of, |_| TypeKind::Unknown)
    }

    fn finish(mut self, deleted: &DeleteSet) -> Vec<u8> {
        self.flush();
        self.to.var_uint(self.runs.len() as u64);
        for (count, run) in &self.runs {
            self.to.var_uint(*count);
            self.to.out.extend_from_slice(run);
        }
        deleted.write(&mut self.to);
        self.to.out
    }
}

/// A struct without its first `diff`.
fn slice(own: Struct, diff: u64) -> Result<Struct> {
    let Struct { id, len, body } = own;
    let at = |clock| Id { clock, ..id };
    let body = match body {
        Body::Item(mut item) => Body::Item(Box::new(Item {
            origin: Some(at(id.clock + diff - 1)),
            right_origin: item.right_origin,
            parent: item.parent.clone(),
            parent_sub: item.parent_sub.clone(),
            ..Item::new(item.content.splice(diff)?)
        })),
        body => body,
    };
    Ok(Struct { id: at(id.clock + diff), len: len - diff, body })
}

/// `mergeWith` of structs that are in no document: an item there follows nothing.
fn joined(own: &mut Struct, next: &Struct) -> bool {
    let same = matches!((&own.body, &next.body), (Body::Gc, Body::Gc) | (Body::Skip, Body::Skip));
    if same {
        own.len += next.len;
    }
    same
}

/// The highest client first, and in one client by clock. Of an item and what was collected of it Yjs says
/// that either is before the other, so what comes out is up to JavaScript's sort: here it goes in by halves,
/// as both V8 and JavaScriptCore have it for up to three. All orders make the same document.
fn by_place(order: &mut [usize], readers: &[Reader]) {
    let before = |a: usize, b: usize| {
        let (Some(a), Some(b)) = (&readers[a].current, &readers[b].current) else { return false };
        let place = |own: &Struct| (std::cmp::Reverse(own.id.client), own.id.clock);
        let differ = matches!(a.body, Body::Gc) != matches!(b.body, Body::Gc);
        place(a) < place(b) || (place(a) == place(b) && differ)
    };
    for next in 1..order.len() {
        let (mut from, mut to) = (0, next);
        while from < to {
            let middle = (from + to) / 2;
            if before(order[next], order[middle]) { to = middle } else { from = middle + 1 }
        }
        order[from..=next].rotate_right(1);
    }
}

pub fn merge_updates<T: AsRef<[u8]>>(updates: &[T]) -> Result<Vec<u8>> {
    if let [only] = updates {
        return Ok(only.as_ref().to_vec());
    }
    let readers = updates.iter().map(|update| Reader::new(update.as_ref(), false));
    let mut readers = readers.collect::<Result<Vec<Reader>>>()?;
    // The readers with a struct left, by where it is.
    let mut order: Vec<usize> = (0..readers.len()).collect();
    let mut writer = Writer::default();
    let mut held: Option<Struct> = None;
    loop {
        order.retain(|at| readers[*at].current.is_some());
        by_place(&mut order, &readers);
        let Some(first) = order.first().copied() else { break };
        let reader = &mut readers[first];
        let client = reader.current.as_ref().map_or(0, |own| own.id.client);
        if let Some(mut own) = held.take() {
            let mut iterated = false;
            while reader
                .current
                .as_ref()
                .is_some_and(|next| next.end() <= own.end() && next.id.client >= own.id.client)
            {
                reader.next()?;
                iterated = true;
            }
            let next = reader.current.as_ref().map(|next| next.id);
            let next = next.filter(|next| next.client == client);
            let Some(next) = next.filter(|next| !(iterated && next.clock > own.end())) else {
                held = Some(own);
                continue;
            };
            if client != own.id.client {
                writer.write(&own, 0)?;
                held = reader.next()?;
            } else if own.end() < next.clock {
                if matches!(own.body, Body::Skip) {
                    let end = reader.current.as_ref().map_or(next.clock, Struct::end);
                    own.len = end - own.id.clock;
                    held = Some(own);
                } else {
                    writer.write(&own, 0)?;
                    let id = Id { client, clock: own.end() };
                    held = Some(Struct { id, len: next.clock - own.end(), body: Body::Skip });
                }
            } else {
                let diff = own.end() - next.clock;
                let mut next = reader.current.take().ok_or_else(|| Error::missing("a struct"))?;
                if diff > 0 {
                    if matches!(own.body, Body::Skip) {
                        own.len -= diff;
                    } else {
                        next = slice(next, diff)?;
                    }
                }
                if joined(&mut own, &next) {
                    held = Some(own);
                    // Read again: it lies in what is held now.
                    reader.current = Some(next);
                } else {
                    writer.write(&own, 0)?;
                    held = Some(next);
                    reader.next()?;
                }
            }
        } else {
            held = reader.next()?;
        }
        while let Some(own) = &held
            && let Some(next) = &reader.current
            && next.id.client == client
            && next.id.clock == own.end()
            && !matches!(next.body, Body::Skip)
        {
            writer.write(own, 0)?;
            held = reader.next()?;
        }
    }
    if let Some(own) = held {
        writer.write(&own, 0)?;
    }
    let sets = readers.iter_mut().map(|reader| DeleteSet::read(&mut reader.from));
    Ok(writer.finish(&DeleteSet::merge(&sets.collect::<Result<Vec<_>>>()?)))
}

/// What of an update a replica with an encoded state vector lacks. All it deletes is kept.
pub fn diff_update(update: &[u8], vector: &[u8]) -> Result<Vec<u8>> {
    let vector = decode_state_vector(vector)?;
    let mut writer = Writer::default();
    let mut reader = Reader::new(update, true)?;
    while let Some(own) = &reader.current {
        let client = own.id.client;
        let state = vector.get(&client).copied().unwrap_or(0);
        if matches!(own.body, Body::Skip) {
            reader.next()?;
            continue;
        }
        if own.end() > state {
            writer.write(own, state.saturating_sub(own.id.clock))?;
            reader.next()?;
            while let Some(own) = reader.current.as_ref().filter(|own| own.id.client == client) {
                writer.write(own, 0)?;
                reader.next()?;
            }
        } else {
            let known = |own: &&Struct| own.id.client == client && own.end() <= state;
            while reader.current.as_ref().filter(known).is_some() {
                reader.next()?;
            }
        }
    }
    let deleted = DeleteSet::read(&mut reader.from)?;
    Ok(writer.finish(&deleted))
}

/// How far an update gets a replica that has nothing.
pub fn encode_state_vector_from_update(update: &[u8]) -> Result<Vec<u8>> {
    let mut reader = Reader::new(update, true)?;
    let mut found: Vec<(u64, u64)> = Vec::new();
    let mut current: Option<(u64, u64, bool)> = None;
    while let Some(own) = reader.next()? {
        let (client, clock, stopped) = match current {
            Some(current) if current.0 == own.id.client => current,
            before => {
                found.extend(before.map(|(client, clock, _)| (client, clock)));
                (own.id.client, 0, own.id.clock != 0)
            }
        };
        let stopped = stopped || matches!(own.body, Body::Skip);
        current = Some((client, if stopped { clock } else { own.end() }, stopped));
    }
    found.extend(current.map(|(client, clock, _)| (client, clock)));
    found.retain(|(_, clock)| *clock != 0);
    let mut to = Encoder::default();
    to.var_uint(found.len() as u64);
    for (client, clock) in found {
        to.var_uint(client);
        to.var_uint(clock);
    }
    Ok(to.out)
}
