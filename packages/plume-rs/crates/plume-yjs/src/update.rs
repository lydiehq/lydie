//! Updates: what a replica lacks, as bytes.

use plume_model::{Error, Object, Result, Str, Value};

use crate::content::{Content, TypeKind};
use crate::delete_set::DeleteSet;
use crate::doc::{Body, Doc, Id, Item, Parent, Ref, Struct, TypeId, Waiting};
use crate::encoding::{Decoder, Encoder};
use crate::merge::{diff_update, merge_updates};
use crate::ordered::OrderedMap;
use crate::transaction::Origin;

pub(crate) const HAS_ORIGIN: u8 = 0x80;
pub(crate) const HAS_RIGHT_ORIGIN: u8 = 0x40;
pub(crate) const HAS_SUB: u8 = 0x20;
const KIND: u8 = 0x1f;
pub(crate) const SKIP: u8 = 10;

/// The parent of an item as an update says it.
pub(crate) enum ParentOf<'a> {
    Root(&'a Str),
    Item(Id),
}

fn write_id(to: &mut Encoder, id: Id) {
    to.var_uint(id.client);
    to.var_uint(id.clock);
}

fn read_id(from: &mut Decoder) -> Result<Id> {
    Ok(Id { client: from.var_uint()?, clock: from.var_uint()? })
}

/// Writes a struct without its first `offset`.
pub(crate) fn write_struct<'a>(
    to: &mut Encoder,
    own: &'a Struct,
    offset: u64,
    parent: impl FnOnce(&'a Parent) -> Result<ParentOf<'a>>,
    kind: impl Fn(TypeId) -> TypeKind,
) -> Result<()> {
    let item = match &own.body {
        Body::Gc => {
            to.byte(0);
            to.var_uint(own.len - offset);
            return Ok(());
        }
        Body::Skip => {
            to.byte(SKIP);
            to.var_uint(own.len - offset);
            return Ok(());
        }
        Body::Item(item) => item,
    };
    let within = Id { client: own.id.client, clock: (own.id.clock + offset).wrapping_sub(1) };
    let origin = if offset > 0 { Some(within) } else { item.origin };
    let flag = |is: bool, flag: u8| if is { flag } else { 0 };
    let info = item.content.number()
        | flag(origin.is_some(), HAS_ORIGIN)
        | flag(item.right_origin.is_some(), HAS_RIGHT_ORIGIN)
        | flag(item.parent_sub.is_some(), HAS_SUB);
    to.byte(info);
    if let Some(origin) = origin {
        write_id(to, origin);
    }
    if let Some(right_origin) = item.right_origin {
        write_id(to, right_origin);
    }
    if origin.is_none() && item.right_origin.is_none() {
        match parent(&item.parent)? {
            ParentOf::Root(name) => {
                to.var_uint(1);
                to.string(name);
            }
            ParentOf::Item(id) => {
                to.var_uint(0);
                write_id(to, id);
            }
        }
        if let Some(sub) = &item.parent_sub {
            to.string(sub);
        }
    }
    item.content.write(to, offset, kind);
    Ok(())
}

/// Reads one struct that begins at `id`.
pub(crate) fn read_struct(from: &mut Decoder, id: Id) -> Result<Struct> {
    let info = from.byte()?;
    let (len, body) = match info & KIND {
        0 => (from.var_uint()?, Body::Gc),
        SKIP => (from.var_uint()?, Body::Skip),
        number => {
            let mut item = Item::new(Content::Deleted(0));
            if info & HAS_ORIGIN != 0 {
                item.origin = Some(read_id(from)?);
            }
            if info & HAS_RIGHT_ORIGIN != 0 {
                item.right_origin = Some(read_id(from)?);
            }
            if info & (HAS_ORIGIN | HAS_RIGHT_ORIGIN) == 0 {
                item.parent = match from.var_uint()? {
                    1 => Parent::Root(from.string()?),
                    _ => Parent::Item(read_id(from)?),
                };
                if info & HAS_SUB != 0 {
                    item.parent_sub = Some(from.string()?);
                }
            }
            item.content = Content::read(from, number)?;
            item.countable = item.content.is_countable();
            (item.content.len(), Body::Item(Box::new(item)))
        }
    };
    if id.clock.checked_add(len).is_none_or(|end| end >= 1 << 53) {
        return Err(Error::range("Integer out of Range"));
    }
    Ok(Struct { id, len, body })
}

/// The structs one client made, in an update that is being taken in.
struct Incoming {
    next: usize,
    structs: Vec<Ref>,
}

pub fn encode_state_vector_of(vector: &OrderedMap<u64, u64>) -> Vec<u8> {
    let mut to = Encoder::default();
    to.var_uint(vector.len() as u64);
    let mut clients: Vec<_> = vector.iter().collect();
    clients.sort_by_key(|(client, _)| std::cmp::Reverse(**client));
    for (client, clock) in clients {
        to.var_uint(*client);
        to.var_uint(*clock);
    }
    to.out
}

pub fn decode_state_vector(bytes: &[u8]) -> Result<OrderedMap<u64, u64>> {
    let mut from = Decoder::new(bytes);
    let mut vector = OrderedMap::default();
    for _ in 0..from.var_uint()? {
        let client = from.var_uint()?;
        vector.set(client, from.var_uint()?);
    }
    Ok(vector)
}

impl Doc {
    fn parent_of<'a>(&'a self, parent: &'a Parent) -> Result<ParentOf<'a>> {
        Ok(match parent {
            Parent::Type(id) => match self.t(*id).item {
                Some(holder) => ParentOf::Item(self.s(holder).id),
                None => ParentOf::Root(self.root_name(*id)?),
            },
            Parent::Item(id) => ParentOf::Item(*id),
            Parent::Root(name) => ParentOf::Root(name),
            Parent::None => return Err(Error::missing("an item's parent")),
        })
    }

    fn write_own(&self, to: &mut Encoder, at: Ref, offset: u64) -> Result<()> {
        let kind = |id| self.kind(id).clone();
        write_struct(to, self.s(at), offset, |parent| self.parent_of(parent), kind)
    }

    fn write_client(
        &self,
        to: &mut Encoder,
        client: u64,
        clock: u64,
        structs: &[Ref],
    ) -> Result<()> {
        let first = structs.first().ok_or_else(|| Error::missing("a struct"))?;
        let clock = clock.max(self.s(*first).id.clock);
        let from = self.index_in(structs, clock)?;
        to.var_uint((structs.len() - from) as u64);
        to.var_uint(client);
        to.var_uint(clock);
        self.write_own(to, structs[from], clock - self.s(structs[from]).id.clock)?;
        structs[from + 1..].iter().try_for_each(|at| self.write_own(to, *at, 0))
    }

    /// The structs a replica with this vector lacks.
    pub(crate) fn write_structs_since(
        &self,
        to: &mut Encoder,
        vector: &OrderedMap<u64, u64>,
    ) -> Result<()> {
        let mut clients = Vec::new();
        for (client, clock) in vector.iter() {
            if self.state_of(*client) > *clock {
                clients.push((*client, *clock));
            }
        }
        let others = self.clients.iter().filter(|(client, _)| !vector.has(*client));
        clients.extend(others.map(|(client, _)| (*client, 0)));
        clients.sort_by_key(|(client, _)| std::cmp::Reverse(*client));
        to.var_uint(clients.len() as u64);
        for (client, clock) in clients {
            self.write_client(to, client, clock, self.of(client))?;
        }
        Ok(())
    }

    fn deleted(&self) -> DeleteSet {
        let mut set = DeleteSet::default();
        for (client, structs) in self.clients.iter() {
            let mut last: Option<u64> = None;
            for at in structs {
                let own = self.s(*at);
                if !own.is_deleted() {
                    last = None;
                    continue;
                }
                match (last, set.clients.get_mut(client).and_then(|items| items.last_mut())) {
                    (Some(_), Some(item)) => item.len += own.len,
                    _ => set.add(*client, own.id.clock, own.len),
                }
                last = Some(own.id.clock);
            }
        }
        set
    }

    pub fn encode_state_vector(&self) -> Vec<u8> {
        encode_state_vector_of(&self.state_vector())
    }

    /// The document as an update, or what a replica with an encoded state vector lacks.
    pub fn encode_state(&self, vector: Option<&[u8]>) -> Result<Vec<u8>> {
        let vector = vector.unwrap_or(&[0]);
        let mut to = Encoder::default();
        self.write_structs_since(&mut to, &decode_state_vector(vector)?)?;
        self.deleted().write(&mut to);
        let mut updates = vec![to.out];
        updates.extend(self.waiting_deletes.clone());
        if let Some(waiting) = &self.waiting {
            updates.push(diff_update(&waiting.update, vector)?);
        }
        if updates.len() > 1 { merge_updates(&updates) } else { Ok(updates.remove(0)) }
    }

    pub fn apply_update(&mut self, update: &[u8]) -> Result<()> {
        self.apply_update_from(update, Origin::NONE)
    }

    pub fn apply_update_from(&mut self, update: &[u8], origin: Origin) -> Result<()> {
        self.transact_from(origin, false, |doc, tx| {
            doc.transactions[tx].local = false;
            doc.take_in(tx, update)
        })
    }

    fn take_in(&mut self, tx: usize, update: &[u8]) -> Result<()> {
        let mut from = Decoder::new(update);
        let incoming = self.read_incoming(&mut from)?;
        let rest = self.integrate_all(tx, incoming)?;
        let mut again = false;
        match &mut self.waiting {
            Some(_) => {
                let waiting = self.waiting.take();
                if let Some(mut waiting) = waiting {
                    let came = |(client, clock): (&u64, &u64)| *clock < self.state_of(*client);
                    again = waiting.missing.iter().any(came);
                    if let Some(rest) = rest {
                        for (client, clock) in rest.missing.iter() {
                            if waiting.missing.get(client).is_none_or(|own| own > clock) {
                                waiting.missing.set(*client, *clock);
                            }
                        }
                        waiting.update = merge_updates(&[waiting.update, rest.update])?;
                    }
                    self.waiting = Some(waiting);
                }
            }
            waiting => *waiting = rest,
        }
        let rest = self.apply_deletes(tx, &mut from)?;
        self.waiting_deletes = match self.waiting_deletes.take() {
            Some(held) => {
                let mut from = Decoder::new(&held);
                from.var_uint()?;
                let more = self.apply_deletes(tx, &mut from)?;
                match (rest, more) {
                    (Some(a), Some(b)) => Some(merge_updates(&[a, b])?),
                    (a, b) => a.or(b),
                }
            }
            None => rest,
        };
        if again && let Some(waiting) = self.waiting.take() {
            return self.take_in(tx, &waiting.update);
        }
        Ok(())
    }

    fn read_incoming(&mut self, from: &mut Decoder) -> Result<OrderedMap<u64, Incoming>> {
        let mut all = OrderedMap::default();
        for _ in 0..from.var_uint()? {
            let count = from.var_uint()?;
            let client = from.var_uint()?;
            let mut clock = from.var_uint()?;
            let mut structs = Vec::new();
            for _ in 0..count {
                let mut own = read_struct(from, Id { client, clock })?;
                clock += own.len;
                if let Body::Item(item) = &mut own.body {
                    if let Parent::Root(name) = &item.parent {
                        item.parent = Parent::Type(self.get(name, TypeKind::Unknown)?);
                    }
                    if let Content::NewType(kind) = &item.content {
                        item.content = Content::Type(self.create(kind.clone()));
                    }
                }
                structs.push(self.add_struct(own));
            }
            all.set(client, Incoming { next: 0, structs });
        }
        Ok(all)
    }

    /// Puts in what can be, a struct after those it builds on. The rest is what waits.
    fn integrate_all(
        &mut self,
        tx: usize,
        mut incoming: OrderedMap<u64, Incoming>,
    ) -> Result<Option<Waiting>> {
        let mut clients: Vec<u64> = incoming.iter().map(|(client, _)| *client).collect();
        clients.sort_unstable();
        let mut stack: Vec<Ref> = Vec::new();
        let mut rest: OrderedMap<u64, Vec<Ref>> = OrderedMap::default();
        let mut missing: OrderedMap<u64, u64> = OrderedMap::default();
        fn lacks(missing: &mut OrderedMap<u64, u64>, client: u64, clock: u64) {
            if missing.get(&client).is_none_or(|own| *own > clock) {
                missing.set(client, clock);
            }
        }
        // The next struct of the client with the highest number that has any left.
        fn next(clients: &mut Vec<u64>, incoming: &mut OrderedMap<u64, Incoming>) -> Option<Ref> {
            loop {
                let client = clients.last()?;
                if let Some(own) = incoming.get_mut(client)
                    && let Some(at) = own.structs.get(own.next)
                {
                    own.next += 1;
                    return Some(*at);
                }
                clients.pop();
            }
        }
        let mut states: OrderedMap<u64, u64> = OrderedMap::default();
        // The client being gone through, until it has no more.
        let mut target: Option<u64>;
        let Some(mut head) = next(&mut clients, &mut incoming) else { return Ok(None) };
        target = clients.last().copied();
        loop {
            let id = self.s(head).id;
            let mut give_up = false;
            if !matches!(self.s(head).body, Body::Skip) {
                let state = self.state_of(id.client);
                let state = *states.or_insert(id.client, || state);
                if state < id.clock {
                    stack.push(head);
                    // Yjs asks for the clock before, which may be -1; nothing is before 0 then either.
                    lacks(&mut missing, id.client, id.clock - 1);
                    give_up = true;
                } else if let Some(client) = self.missing_for(tx, head)? {
                    stack.push(head);
                    let theirs = incoming.get_mut(&client);
                    let theirs = theirs.and_then(|own| {
                        let at = own.structs.get(own.next).copied();
                        own.next += usize::from(at.is_some());
                        at
                    });
                    if let Some(at) = theirs {
                        head = at;
                        continue;
                    }
                    lacks(&mut missing, client, self.state_of(client));
                    give_up = true;
                } else if state - id.clock < self.s(head).len.max(1)
                    && (state == id.clock || state < self.s(head).end())
                {
                    self.integrate(tx, head, state - id.clock)?;
                    states.set(id.client, self.s(head).end());
                } else {
                    self.dead.push(head);
                }
            } else {
                self.dead.push(head);
            }
            if give_up {
                for at in stack.drain(..) {
                    let client = self.s(at).id.client;
                    match incoming.remove(&client) {
                        Some(own) => {
                            rest.set(client, own.structs[own.next - 1..].to_vec());
                        }
                        None => rest.set(client, vec![at]),
                    }
                    clients.retain(|own| *own != client);
                }
            }
            if let Some(at) = stack.pop() {
                head = at;
                continue;
            }
            let more = target.and_then(|client| {
                let own = incoming.get_mut(&client)?;
                let at = own.structs.get(own.next).copied()?;
                own.next += 1;
                Some(at)
            });
            let Some(at) = more.or_else(|| next(&mut clients, &mut incoming)) else { break };
            if more.is_none() {
                target = clients.last().copied();
            }
            head = at;
        }
        if rest.is_empty() {
            return Ok(None);
        }
        let mut to = Encoder::default();
        let mut waiting: Vec<_> = rest.iter().collect();
        waiting.sort_by_key(|(client, _)| std::cmp::Reverse(**client));
        to.var_uint(waiting.len() as u64);
        for (client, structs) in waiting {
            for at in structs {
                // Yjs keeps what waits in its other format, which has JSON's text as UTF-8.
                if let Body::Item(item) = &mut self.s_mut(*at).body
                    && let Content::Format { value, .. } | Content::Embed(value) = &mut item.content
                {
                    *value = through_utf8(value);
                }
            }
            self.write_client(&mut to, *client, 0, structs)?;
        }
        to.var_uint(0);
        self.dead.extend(rest.iter().flat_map(|(_, structs)| structs));
        Ok(Some(Waiting { missing, update: to.out }))
    }

    /// Deletes what the rest of an update says. What is not here yet is kept as an update of its own.
    fn apply_deletes(&mut self, tx: usize, from: &mut Decoder) -> Result<Option<Vec<u8>>> {
        let mut unapplied = DeleteSet::default();
        for _ in 0..from.var_uint()? {
            let client = from.var_uint()?;
            let count = from.var_uint()?;
            let state = self.state_of(client);
            for _ in 0..count {
                let clock = from.var_uint()?;
                let len = from.var_uint()?;
                let end = clock.checked_add(len);
                let end = end.ok_or_else(|| Error::range("Integer out of Range"))?;
                if clock >= state {
                    unapplied.add(client, clock, len);
                    continue;
                }
                if state < end {
                    unapplied.add(client, state, end - state);
                }
                let mut index = self.index_at(client, clock)?;
                let first = self.of(client)[index];
                if !self.s(first).is_deleted() && self.s(first).id.clock < clock {
                    let made = self.split_item(tx, first, clock - self.s(first).id.clock)?;
                    index += 1;
                    self.of_mut(client).insert(index, made);
                }
                while let Some(at) = self.of(client).get(index).copied() {
                    index += 1;
                    if self.s(at).id.clock >= end {
                        break;
                    }
                    if self.s(at).is_deleted() {
                        continue;
                    }
                    if end < self.s(at).end() {
                        let made = self.split_item(tx, at, end - self.s(at).id.clock)?;
                        self.of_mut(client).insert(index, made);
                    }
                    self.delete(tx, at);
                }
            }
        }
        if unapplied.clients.is_empty() {
            return Ok(None);
        }
        let mut to = Encoder::default();
        to.var_uint(0);
        unapplied.write(&mut to);
        Ok(Some(to.out))
    }
}

/// Half a surrogate pair does not survive it.
fn through_utf8(value: &Value) -> Value {
    let text = |own: &Str| Str::from(own.to_string_lossy().as_str());
    match value {
        Value::Str(own) => text(own).into(),
        Value::Array(items) => Value::array(items.iter().map(through_utf8).collect()),
        Value::Object(own) => {
            let entries = own.iter().map(|(key, own)| (text(key), through_utf8(own)));
            Value::Object(Object::from_entries(entries.collect()).into())
        }
        value => value.clone(),
    }
}
