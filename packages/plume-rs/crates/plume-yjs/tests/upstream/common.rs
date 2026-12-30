//! testHelper.js: replicas that send each other messages, which a test lets through in any order.

use plume_model::{Object, Str, Value};
use plume_yjs::{Any, DeltaOp, Doc, Insert, New, Out, TypeId, TypeKind, merge_updates};

pub struct Random(u64);

impl Random {
    pub fn new(seed: u64) -> Random {
        Random(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) ^ 0x1234_5678_9abc_def1)
    }

    pub fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0.wrapping_mul(0x2545_f491_4f6c_dd1d)
    }

    /// Both ends are in it.
    pub fn int(&mut self, from: u64, to: u64) -> u64 {
        from + (self.next() >> 8) % (to - from + 1)
    }

    pub fn bool(&mut self) -> bool {
        self.int(0, 1) == 1
    }

    pub fn word(&mut self, from: u64, to: u64) -> String {
        let len = self.int(from, to);
        (0..len).map(|_| char::from(b'a' + self.int(0, 25) as u8)).collect()
    }

    pub fn utf16(&mut self) -> String {
        let some = ['a', 'é', '☺', '龟', '😝', ' ', '\n', 'z'];
        (0..self.int(0, 20)).map(|_| some[self.int(0, 7) as usize]).collect()
    }
}

#[derive(Clone)]
enum Message {
    Step1(Vec<u8>),
    Update(Vec<u8>),
}

struct User {
    doc: Doc,
    online: bool,
    receiving: Vec<(usize, Vec<Message>)>,
    updates: Vec<Vec<u8>>,
}

pub struct World {
    users: Vec<User>,
    pub random: Random,
}

pub fn init(users: usize) -> World {
    init_seeded(users, 1)
}

pub fn init_seeded(users: usize, seed: u64) -> World {
    let mut world = World { users: Vec::new(), random: Random::new(seed) };
    for client in 0..users {
        let mut doc = Doc::new(client as u64);
        doc.record_updates();
        let user = User { doc, online: false, receiving: Vec::new(), updates: Vec::new() };
        world.users.push(user);
    }
    world.sync_all();
    world
}

impl World {
    /// Something done by one user, which the others are told of.
    pub fn at<T>(&mut self, user: usize, run: impl FnOnce(&mut Doc) -> T) -> T {
        let result = run(&mut self.users[user].doc);
        self.tell(user);
        result
    }

    pub fn len(&self) -> usize {
        self.users.len()
    }

    fn tell(&mut self, user: usize) {
        for (update, local) in self.users[user].doc.take_updates() {
            if local {
                self.broadcast(user, Message::Update(update.clone()));
            }
            self.users[user].updates.push(update);
        }
    }

    fn broadcast(&mut self, from: usize, message: Message) {
        if self.users[from].online {
            for to in (0..self.users.len()).filter(|to| *to != from) {
                if self.users[to].online {
                    self.receive(to, from, message.clone());
                }
            }
        }
    }

    fn receive(&mut self, to: usize, from: usize, message: Message) {
        let receiving = &mut self.users[to].receiving;
        match receiving.iter_mut().find(|(own, _)| *own == from) {
            Some((_, messages)) => messages.push(message),
            None => receiving.push((from, vec![message])),
        }
    }

    pub fn disconnect(&mut self, user: usize) {
        self.users[user].receiving.clear();
        self.users[user].online = false;
    }

    pub fn connect(&mut self, user: usize) {
        if self.users[user].online {
            return;
        }
        self.users[user].online = true;
        let vector = self.users[user].doc.encode_state_vector();
        self.broadcast(user, Message::Step1(vector));
        for other in (0..self.users.len()).filter(|other| *other != user) {
            if self.users[other].online {
                let vector = self.users[other].doc.encode_state_vector();
                self.receive(user, other, Message::Step1(vector));
            }
        }
    }

    pub fn flush_random(&mut self) -> bool {
        let waiting =
            |user: &usize| self.users[*user].online && !self.users[*user].receiving.is_empty();
        let waiting: Vec<usize> = (0..self.users.len()).filter(waiting).collect();
        if waiting.is_empty() {
            return false;
        }
        let to = waiting[self.random.int(0, waiting.len() as u64 - 1) as usize];
        let senders = self.users[to].receiving.len() as u64;
        let sender = self.random.int(0, senders - 1) as usize;
        let (from, messages) = &mut self.users[to].receiving[sender];
        let (from, message) = (*from, messages.remove(0));
        if messages.is_empty() {
            self.users[to].receiving.remove(sender);
        }
        match message {
            Message::Step1(vector) => {
                let update = self.users[to].doc.encode_state(Some(&vector)).unwrap();
                self.receive(from, to, Message::Update(update));
            }
            Message::Update(update) => {
                self.users[to].doc.apply_update(&update).unwrap();
                self.tell(to);
            }
        }
        true
    }

    pub fn flush_all(&mut self) {
        while self.flush_random() {}
    }

    pub fn sync_all(&mut self) {
        (0..self.users.len()).for_each(|user| self.connect(user));
        self.flush_all();
    }

    /// Every user, and one that is given all updates of a user as one, has the same document.
    pub fn compare(mut self) {
        self.sync_all();
        let mut docs: Vec<Doc> = Vec::new();
        for user in &self.users {
            let mut merged = Doc::new(1000);
            if !user.updates.is_empty() {
                merged.apply_update(&merge_updates(&user.updates).unwrap()).unwrap();
            }
            docs.push(merged);
        }
        docs.extend(self.users.into_iter().map(|user| user.doc));
        let all = docs.iter_mut().map(|doc| {
            assert!(!doc.has_gap());
            let content = whole(doc);
            (content, doc.encode_state_vector(), doc.encode_state(None).unwrap())
        });
        let all: Vec<_> = all.collect();
        assert!(all.windows(2).all(|two| two[0] == two[1]), "{all:#?}");
    }
}

fn whole(doc: &mut Doc) -> String {
    let array = array(doc);
    let map = map(doc);
    let text = text(doc);
    let xml = xml(doc);
    assert_eq!(doc.list(array).len() as u64, doc.len(array));
    let text = delta(doc, text);
    even(
        &Value::array(vec![json(doc, array), json(doc, map), parse(&text), json(doc, xml)])
            .to_json(),
    )
}

pub fn array(doc: &mut Doc) -> TypeId {
    doc.get(&"array".into(), TypeKind::Array).unwrap()
}

pub fn map(doc: &mut Doc) -> TypeId {
    doc.get(&"map".into(), TypeKind::Map).unwrap()
}

pub fn text(doc: &mut Doc) -> TypeId {
    doc.get_text("text").unwrap()
}

pub fn xml(doc: &mut Doc) -> TypeId {
    doc.get(&"xml".into(), TypeKind::XmlElement("UNDEFINED".into())).unwrap()
}

pub fn value(doc: &Doc, out: &Out) -> Value {
    match out {
        Out::Any(value) => value.to_value(),
        Out::Json(value) => value.clone(),
        Out::Type(id) => json(doc, *id),
        Out::Unit(unit) => Value::Str([*unit][..].to_vec().into()),
        Out::Binary(bytes) => Any::Buffer(bytes.clone()).to_value(),
        Out::Doc(guid) => guid.clone().into(),
    }
}

pub fn json(doc: &Doc, id: TypeId) -> Value {
    let names = || {
        let names = doc.map(id);
        let names = names.iter().map(|(name, own)| (name.clone(), value(doc, own)));
        Value::Object(Object::from_entries(names.collect()).into())
    };
    let list = || Value::array(doc.list(id).iter().map(|own| value(doc, own)).collect());
    match doc.kind(id) {
        TypeKind::Map => names(),
        TypeKind::Array => list(),
        kind if kind.is_text() => Value::Str(doc.text(id).into()),
        _ => Value::array(vec![names(), list()]),
    }
}

/// A text's delta as JSON, types in it as theirs.
pub fn delta(doc: &Doc, id: TypeId) -> String {
    let pieces = doc.delta(id).into_iter().map(|piece| {
        let insert = match piece.insert {
            Insert::Text(text) => text.into(),
            Insert::Embed(value) => value,
            Insert::Type(id) => json(doc, id),
        };
        match piece.attributes {
            Some(attributes) => {
                let attributes = Value::Object(attributes.into());
                Value::object([("insert", insert), ("attributes", attributes)])
            }
            None => Value::object([("insert", insert)]),
        }
    });
    Value::array(pieces.collect()).to_json()
}

pub fn parse(json: &str) -> Value {
    Value::parse(json).unwrap()
}

/// Objects with their names in one order: which came first may differ between replicas.
pub fn even(json: &str) -> String {
    fn walk(value: &Value) -> Value {
        match value {
            Value::Array(items) => Value::array(items.iter().map(walk).collect()),
            Value::Object(entries) => {
                let mut entries: Vec<_> =
                    entries.iter().map(|(name, value)| (name.clone(), walk(value))).collect();
                entries.sort_by_key(|(name, _)| name.to_string_lossy());
                Value::Object(Object::from_entries(entries).into())
            }
            value => value.clone(),
        }
    }
    walk(&parse(json)).to_json()
}

pub fn attributes(json: &str) -> Object {
    let value = parse(json);
    Object::clone(value.as_object().unwrap())
}

pub fn ops(delta: &Value) -> Vec<DeltaOp> {
    let ops = delta.as_array().unwrap().iter().map(|op| {
        let attributes = op.get("attributes").as_object().map(|own| Object::clone(own));
        let count = |name: &str| op.get(name).as_int().map(|count| count as u64);
        match (op.get("insert"), count("retain")) {
            (Value::Undefined, Some(count)) => DeltaOp::Retain(count, attributes),
            (Value::Undefined, None) => DeltaOp::Delete(count("delete").unwrap()),
            (Value::Str(text), _) => DeltaOp::Insert(Insert::Text(text.clone()), attributes),
            (embed, _) => DeltaOp::Insert(Insert::Embed(embed.clone()), attributes),
        }
    });
    ops.collect()
}

pub fn apply(doc: &mut Doc, id: TypeId, delta: &str) {
    doc.apply_delta(id, ops(&parse(delta))).unwrap();
}

/// `text.insert`, with attributes when there are any.
pub fn insert(doc: &mut Doc, id: TypeId, index: u64, text: &str, own: &str) {
    let own = (!own.is_empty()).then(|| attributes(own));
    doc.text_insert(id, index, Insert::Text(text.into()), own).unwrap();
}

pub fn values(json: &str) -> Vec<New> {
    parse(json).as_array().unwrap().iter().map(|value| New::Any(value.into())).collect()
}

pub fn set(doc: &mut Doc, id: TypeId, name: &str, json: &str) {
    doc.map_set(id, &name.into(), New::Any((&parse(json)).into())).unwrap();
}

/// What is under a name, as JSON; nothing when there is nothing.
pub fn get(doc: &Doc, id: TypeId, name: &str) -> String {
    doc.map_get(id, &name.into()).map(|own| value(doc, &own).to_json()).unwrap_or_default()
}

pub fn fixture(name: &str) -> Value {
    parse(include_str!("fixtures.json")).get(name).clone()
}

pub fn unhex(value: &Value) -> Vec<u8> {
    let text = value.as_str().map(Str::to_string_lossy).unwrap();
    (0..text.len() / 2).map(|i| u8::from_str_radix(&text[2 * i..2 * i + 2], 16).unwrap()).collect()
}

type Change = fn(&mut Doc, &mut Random);

/// applyRandomTests
pub fn apply_random(changes: &[Change], iterations: usize, seed: u64) -> World {
    let mut world = init_seeded(5, seed);
    for _ in 0..iterations {
        if world.random.int(0, 100) <= 2 {
            let user = world.random.int(0, 4) as usize;
            if world.random.bool() {
                world.disconnect(user);
            } else {
                world.connect(user);
            }
        } else if world.random.int(0, 100) <= 1 {
            world.flush_all();
        } else if world.random.int(0, 100) <= 50 {
            world.flush_random();
        }
        let user = world.random.int(0, 4) as usize;
        let change = changes[world.random.int(0, changes.len() as u64 - 1) as usize];
        let seed = world.random.next();
        world.at(user, |doc| change(doc, &mut Random::new(seed)));
    }
    world.sync_all();
    world
}
