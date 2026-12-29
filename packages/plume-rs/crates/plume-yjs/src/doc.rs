//! A document: its structs by client, its types, and the way in.

use std::hash::{BuildHasher, RandomState};
use std::sync::LazyLock;

use plume_model::{Error, Result, Str};

use crate::content::{Content, TypeKind};
use crate::delete_set::DeleteSet;
use crate::list::Marker;
use crate::ordered::OrderedMap;
use crate::text::Pending;
use crate::transaction::Transaction;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Id {
    pub client: u64,
    pub clock: u64,
}

/// A shared type of one document.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct TypeId(pub(crate) u32);

/// A struct of one document. It keeps its number for as long as anything can point at it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) struct Ref(pub u32);

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Parent {
    /// To be taken from a neighbour, or gone.
    None,
    Type(TypeId),
    /// As an update names it: the item that holds it, or the root.
    Item(Id),
    Root(Str),
}

#[derive(Debug)]
pub(crate) struct Item {
    pub origin: Option<Id>,
    pub right_origin: Option<Id>,
    pub left: Option<Ref>,
    pub right: Option<Ref>,
    pub parent: Parent,
    pub parent_sub: Option<Str>,
    pub redone: Option<Id>,
    pub content: Content,
    pub countable: bool,
    pub deleted: bool,
    /// Not to be collected: an undo may bring it back.
    pub keep: bool,
    /// A search marker is on it.
    pub marker: bool,
    pub holds_type: bool,
}

#[derive(Debug)]
pub(crate) enum Body {
    Gc,
    Skip,
    Item(Box<Item>),
}

#[derive(Debug)]
pub(crate) struct Struct {
    pub id: Id,
    pub len: u64,
    pub body: Body,
}

impl Struct {
    pub fn end(&self) -> u64 {
        self.id.clock + self.len
    }

    pub fn last_id(&self) -> Id {
        Id { client: self.id.client, clock: self.end() - 1 }
    }

    pub fn item(&self) -> Option<&Item> {
        if let Body::Item(item) = &self.body { Some(item) } else { None }
    }

    pub fn is_deleted(&self) -> bool {
        self.item().is_none_or(|item| item.deleted)
    }
}

/// What a type is given before it is in a document.
#[derive(Debug, Default)]
pub(crate) struct Prelim {
    pub content: Vec<crate::list::New>,
    pub attrs: OrderedMap<Str, crate::list::New>,
    pub text: Vec<Pending>,
}

#[derive(Debug)]
pub(crate) struct Type {
    pub kind: TypeKind,
    pub item: Option<Ref>,
    pub start: Option<Ref>,
    /// The type whose `map` has this one's names: itself, but for a root that came to its kind late.
    pub names: TypeId,
    pub map: OrderedMap<Str, Ref>,
    /// Below zero only where a client id was used twice.
    pub len: i64,
    pub markers: Option<Vec<Marker>>,
    pub has_formatting: bool,
    /// None once it is in the document.
    pub prelim: Option<Box<Prelim>>,
}

/// Updates that build on ones that never came.
#[derive(Debug)]
pub(crate) struct Waiting {
    pub missing: OrderedMap<u64, u64>,
    pub update: Vec<u8>,
}

pub struct Doc {
    pub client_id: u64,
    /// Taken when another replica turns out to use the client id.
    pub spare_client: Option<u64>,
    pub(crate) gc: bool,
    pub(crate) share: Vec<(Str, TypeId)>,
    pub(crate) structs: Vec<Struct>,
    pub(crate) types: Vec<Type>,
    pub(crate) clients: OrderedMap<u64, Vec<Ref>>,
    pub(crate) waiting: Option<Waiting>,
    pub(crate) waiting_deletes: Option<Vec<u8>>,
    /// Those not cleaned up yet, and which of them changes go to.
    pub(crate) transactions: Vec<Transaction>,
    pub(crate) current: Option<usize>,
    /// How many of them are cleaned up, and whether that is the caller's to ask for.
    pub(crate) finished: usize,
    pub(crate) observed: bool,
    pub(crate) stamp: u64,
    /// What is written to an item that is none.
    nowhere: Item,
    /// Structs nothing points at once the transactions are cleaned up, and numbers free again.
    pub(crate) dead: Vec<Ref>,
    pub(crate) free: Vec<Ref>,
    /// Each transaction's update, when they are asked for, and whether it was made here.
    pub(crate) updates: Option<Vec<(Vec<u8>, bool)>>,
}

/// A number no other replica is likely to have. The standard library takes the keys of its hashes from
/// the system's randomness.
fn random_client() -> u64 {
    RandomState::new().hash_one(0u8) & 0xffff_ffff
}

impl Default for Doc {
    fn default() -> Self {
        Doc::new(random_client())
    }
}

/// What there was before a change, and what that deleted.
#[derive(Clone, Debug, Default)]
pub struct Since {
    state: OrderedMap<u64, u64>,
    deleted: Vec<DeleteSet>,
}

impl Since {
    /// Whether there was nothing under this id yet.
    pub fn is_after(&self, id: Id) -> bool {
        id.clock >= self.state.get(&id.client).copied().unwrap_or(0)
    }

    fn is_deleted(&self, id: Id) -> bool {
        self.deleted.iter().any(|set| set.is_deleted(id.client, id.clock))
    }
}

impl Doc {
    pub fn new(client_id: u64) -> Doc {
        Doc {
            client_id,
            spare_client: None,
            gc: true,
            share: Vec::new(),
            structs: Vec::new(),
            types: Vec::new(),
            clients: OrderedMap::default(),
            waiting: None,
            waiting_deletes: None,
            transactions: Vec::new(),
            current: None,
            finished: 0,
            observed: false,
            stamp: 0,
            nowhere: Item::nothing(),
            dead: Vec::new(),
            free: Vec::new(),
            updates: None,
        }
    }

    /// One that keeps what is deleted.
    pub fn without_gc(client_id: u64) -> Doc {
        Doc { gc: false, ..Doc::new(client_id) }
    }

    /// From here on each transaction's update is kept for `take_updates`.
    pub fn record_updates(&mut self) {
        self.updates.get_or_insert_default();
    }

    /// The updates since the last call, and for each whether the change was made here.
    pub fn take_updates(&mut self) -> Vec<(Vec<u8>, bool)> {
        self.updates.as_mut().map(std::mem::take).unwrap_or_default()
    }

    /// Whether any replica wrote something here under a client id.
    pub fn knows(&self, client: u64) -> bool {
        self.clients.has(&client)
    }

    /// Yjs may keep updates back that it has all for, until the next one comes (yjs#851): two of them each wait
    /// for the other. Once more takes them.
    pub fn take_waiting(&mut self) -> Result<()> {
        let update = self.waiting.as_ref().map(|waiting| waiting.update.clone());
        update.map_or(Ok(()), |update| self.apply_update(&update))
    }

    /// Whether something waits for an update that never came.
    pub fn has_gap(&self) -> bool {
        self.waiting.is_some() || self.waiting_deletes.is_some()
    }

    pub(crate) fn change_client(&mut self) {
        self.client_id = match self.spare_client.take() {
            Some(client) => client,
            None => random_client(),
        };
    }

    /// The root of that name, which is what it is first asked for as.
    pub fn get(&mut self, name: &Str, kind: TypeKind) -> Result<TypeId> {
        let Some((_, id)) = self.share.iter().find(|(own, _)| own == name) else {
            let id = self.add_type(kind, false);
            self.share.push((name.clone(), id));
            return Ok(id);
        };
        let id = *id;
        let own = &self.t(id).kind;
        // Any element is an element: its name is not in what is shared.
        let elements = matches!((own, &kind), (TypeKind::XmlElement(_), TypeKind::XmlElement(_)));
        if kind == TypeKind::Unknown || *own == kind || elements {
            return Ok(id);
        }
        if *own != TypeKind::Unknown {
            let name = name.to_string_lossy();
            let message = format!("The type {name} has already been defined as another kind");
            return Err(Error::new(plume_model::ErrorKind::Other, message));
        }
        // A type of its own, as in Yjs: what is not to be reached from the old one stays that one's, which
        // is only where a client id was used twice.
        let made = self.add_type(kind, false);
        let old = self.t_mut(id);
        let (start, names, len) = (old.start, old.names, old.len);
        let mut next = start;
        while let Some(at) = next {
            self.item_mut(at).parent = Parent::Type(made);
            next = self.item(at).right;
        }
        let lasts: Vec<Ref> = self.names(id).iter().map(|(_, last)| *last).collect();
        for last in lasts {
            let mut next = Some(last);
            while let Some(at) = next {
                self.item_mut(at).parent = Parent::Type(made);
                next = self.item(at).left;
            }
        }
        let own = self.t_mut(made);
        (own.start, own.names, own.len) = (start, names, len);
        if let Some(root) = self.share.iter_mut().find(|(_, own)| *own == id) {
            root.1 = made;
        }
        Ok(made)
    }

    pub fn get_xml_fragment(&mut self, name: &str) -> Result<TypeId> {
        self.get(&name.into(), TypeKind::XmlFragment)
    }

    pub fn get_text(&mut self, name: &str) -> Result<TypeId> {
        self.get(&name.into(), TypeKind::Text)
    }

    /// A type to put in the document. What is written to it before is kept until then.
    pub fn create(&mut self, kind: TypeKind) -> TypeId {
        self.add_type(kind, true)
    }

    pub(crate) fn add_type(&mut self, kind: TypeKind, prelim: bool) -> TypeId {
        let made = TypeId(self.types.len() as u32);
        self.types.push(Type {
            markers: kind.has_markers().then(Vec::new),
            kind,
            item: None,
            start: None,
            names: made,
            map: OrderedMap::default(),
            len: 0,
            has_formatting: false,
            prelim: prelim.then(Box::default),
        });
        made
    }

    pub(crate) fn root_name(&self, id: TypeId) -> Result<&Str> {
        let root = self.share.iter().find(|(_, own)| *own == id);
        root.map(|(name, _)| name).ok_or_else(|| Error::missing("a root type"))
    }

    pub fn kind(&self, id: TypeId) -> &TypeKind {
        &self.types[id.0 as usize].kind
    }

    /// The type that holds this one; none for a root and for one not in the document.
    pub fn parent(&self, id: TypeId) -> Option<TypeId> {
        match self.item(self.t(id).item?).parent {
            Parent::Type(parent) => Some(parent),
            _ => None,
        }
    }

    /// Whether the type was taken out of the document, itself or with what it was in.
    pub fn is_gone(&self, id: TypeId) -> bool {
        self.t(id).item.is_some_and(|item| self.s(item).is_deleted())
    }

    /// The id a type goes by in every replica; none for a root.
    pub fn id_of(&self, id: TypeId) -> Option<Id> {
        self.t(id).item.map(|item| self.s(item).id)
    }

    pub fn len(&self, id: TypeId) -> u64 {
        let own = self.t(id);
        own.prelim.as_ref().map_or(own.len.max(0) as u64, |prelim| prelim.content.len() as u64)
    }

    pub fn is_empty(&self, id: TypeId) -> bool {
        self.len(id) == 0
    }

    pub(crate) fn t(&self, id: TypeId) -> &Type {
        &self.types[id.0 as usize]
    }

    pub(crate) fn t_mut(&mut self, id: TypeId) -> &mut Type {
        &mut self.types[id.0 as usize]
    }

    pub(crate) fn names(&self, id: TypeId) -> &OrderedMap<Str, Ref> {
        &self.t(self.t(id).names).map
    }

    pub(crate) fn names_mut(&mut self, id: TypeId) -> &mut OrderedMap<Str, Ref> {
        let id = self.t(id).names;
        &mut self.t_mut(id).map
    }

    pub(crate) fn s(&self, at: Ref) -> &Struct {
        &self.structs[at.0 as usize]
    }

    pub(crate) fn s_mut(&mut self, at: Ref) -> &mut Struct {
        &mut self.structs[at.0 as usize]
    }

    /// Only where a client id was used twice can a list lead to something collected. It then has
    /// nothing beside it, as JavaScript's `GC` hasn't.
    pub(crate) fn item(&self, at: Ref) -> &Item {
        static NOTHING: LazyLock<Item> = LazyLock::new(Item::nothing);
        self.s(at).item().unwrap_or(&NOTHING)
    }

    pub(crate) fn item_mut(&mut self, at: Ref) -> &mut Item {
        match &mut self.structs[at.0 as usize].body {
            Body::Item(item) => item,
            _ => {
                self.nowhere = Item::nothing();
                &mut self.nowhere
            }
        }
    }

    pub(crate) fn add_struct(&mut self, made: Struct) -> Ref {
        match self.free.pop() {
            Some(at) => {
                *self.s_mut(at) = made;
                at
            }
            None => {
                self.structs.push(made);
                Ref(self.structs.len() as u32 - 1)
            }
        }
    }

    /// The next clock of a client.
    pub fn state_of(&self, client: u64) -> u64 {
        let last = self.clients.get(&client).and_then(|structs| structs.last());
        last.map_or(0, |last| self.s(*last).end())
    }

    pub fn state_vector(&self) -> OrderedMap<u64, u64> {
        let mut vector = OrderedMap::default();
        for (client, structs) in self.clients.iter() {
            vector.set(*client, structs.last().map_or(0, |last| self.s(*last).end()));
        }
        vector
    }

    /// Where in a client's structs the one with `clock` is.
    pub(crate) fn index_at(&self, client: u64, clock: u64) -> Result<usize> {
        let structs = self.clients.get(&client).ok_or_else(|| Error::missing("a client"))?;
        self.index_in(structs, clock)
    }

    pub(crate) fn index_in(&self, structs: &[Ref], clock: u64) -> Result<usize> {
        let last = structs.last().ok_or_else(|| Error::missing("a struct"))?;
        if self.s(*last).id.clock <= clock {
            let found = clock < self.s(*last).end();
            return found.then(|| structs.len() - 1).ok_or_else(|| Error::missing("a struct"));
        }
        let after = structs.partition_point(|own| self.s(*own).id.clock <= clock);
        let found = after.checked_sub(1).filter(|at| clock < self.s(structs[*at]).end());
        found.ok_or_else(|| Error::missing("a struct"))
    }

    /// The type an id stands for.
    pub fn type_with(&self, id: Id) -> Result<Option<TypeId>> {
        let item = self.s(self.struct_at(id)?).item();
        Ok(item.and_then(|item| match item.content {
            Content::Type(id) => Some(id),
            _ => None,
        }))
    }

    /// Several changes may come at once, and what is asked is asked of all of them.
    pub fn since(&self, tx: usize, before: Option<Since>) -> Since {
        let own = &self.transactions[tx];
        let mut since =
            before.unwrap_or_else(|| Since { state: own.before.clone(), deleted: Vec::new() });
        since.deleted.push(own.delete_set.clone());
        since
    }

    /// Whether a change put something in a type or took something out of it.
    pub fn is_touched(&self, id: TypeId, since: &Since) -> bool {
        let mut next = self.t(id).start;
        while let Some(at) = next {
            let own = self.s(at);
            if since.is_after(own.id) || (own.is_deleted() && since.is_deleted(own.id)) {
                return true;
            }
            next = self.item(at).right;
        }
        false
    }

    /// The type that holds the item with this id, also when it is deleted; none once it is collected.
    pub fn holder_of(&self, id: Id) -> Result<Option<TypeId>> {
        if self.state_of(id.client) <= id.clock {
            return Ok(None);
        }
        Ok(self.s(self.struct_at(id)?).item().and_then(|item| match item.parent {
            Parent::Type(parent) => Some(parent),
            _ => None,
        }))
    }

    /// The element before this one that is left and was there `since`.
    pub fn element_before(&self, id: TypeId, since: &Since) -> Option<TypeId> {
        let mut left = self.item(self.t(id).item?).left;
        while let Some(at) = left {
            let own = self.s(at);
            let element = own.item().and_then(|item| match item.content {
                Content::Type(id) if matches!(self.kind(id), TypeKind::XmlElement(_)) => Some(id),
                _ => None,
            });
            if element.is_some() && !own.is_deleted() && !since.is_after(own.id) {
                return element;
            }
            left = self.item(at).left;
        }
        None
    }

    /// The type that stands for this one now that undos put things back.
    pub fn latest_type(&self, id: TypeId) -> Result<TypeId> {
        let Some(own) = self.id_of(id) else { return Ok(id) };
        let (at, _) = self.follow_redone(own)?;
        Ok(self
            .s(at)
            .item()
            .and_then(|item| match item.content {
                Content::Type(latest) => Some(latest),
                _ => None,
            })
            .unwrap_or(id))
    }

    /// Whether there is something under this id that is not deleted.
    pub fn has_item(&self, id: Id) -> Result<bool> {
        Ok(self.state_of(id.client) > id.clock && !self.s(self.struct_at(id)?).is_deleted())
    }

    pub(crate) fn struct_at(&self, id: Id) -> Result<Ref> {
        let index = self.index_at(id.client, id.clock)?;
        Ok(self.of(id.client)[index])
    }

    pub(crate) fn of(&self, client: u64) -> &[Ref] {
        self.clients.get(&client).map_or(&[], Vec::as_slice)
    }

    pub(crate) fn of_mut(&mut self, client: u64) -> &mut Vec<Ref> {
        self.clients.or_insert(client, Vec::new)
    }

    /// Adds a struct at the end of its client's.
    pub(crate) fn append(&mut self, at: Ref) -> Result<()> {
        let id = self.s(at).id;
        if self.clients.has(&id.client) && self.state_of(id.client) != id.clock {
            return Err(Error::missing("the clock before"));
        }
        self.of_mut(id.client).push(at);
        Ok(())
    }

    /// The next id of what is made here.
    pub(crate) fn next_id(&self) -> Id {
        Id { client: self.client_id, clock: self.state_of(self.client_id) }
    }

    pub(crate) fn next_stamp(&mut self) -> u64 {
        self.stamp += 1;
        self.stamp
    }
}
