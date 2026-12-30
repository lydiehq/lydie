use plume_model::{Object, Result, Value, compare_deep};
use plume_yjs::{Decoder, Encoder, OrderedMap};

/// y-protocols' number: others forget a client they have not heard from for so many milliseconds, and it
/// says it is still there after half of them.
const OUTDATED: i64 = 30_000;

/// y-protocols' `Awareness`, without its timer: `tick` does what that did. What other clients say is
/// never passed on.
pub struct Awareness {
    client: u64,
    states: OrderedMap<u64, Value>,
    meta: OrderedMap<u64, Heard>,
    /// This client's own state changed since `take_local`.
    dirty: bool,
}

#[derive(Clone, Copy)]
struct Heard {
    clock: u64,
    at: i64,
}

impl Awareness {
    pub fn new(client: u64, now: i64) -> Awareness {
        let mut own = Awareness {
            client,
            states: OrderedMap::default(),
            meta: OrderedMap::default(),
            dirty: false,
        };
        own.set_local(Value::Object(Object::new().into()), now);
        own
    }

    pub fn states(&self) -> impl Iterator<Item = (u64, &Value)> {
        self.states.iter().map(|(client, state)| (*client, state))
    }

    /// Null once this client left.
    pub fn local(&self) -> &Value {
        self.states.get(&self.client).unwrap_or(&Value::Null)
    }

    pub fn set_local(&mut self, state: Value, now: i64) {
        self.advance(now);
        if state.truthy() {
            self.states.set(self.client, state);
        } else {
            self.states.remove(&self.client);
        }
    }

    pub fn set_local_field(&mut self, field: &str, value: Value, now: i64) {
        if let Some(state) = self.local().as_object() {
            let mut state = (**state).clone();
            state.set(field.into(), value);
            self.set_local(Value::Object(state.into()), now);
        }
    }

    fn advance(&mut self, now: i64) {
        let clock = self.meta.get(&self.client).map_or(0, |own| own.clock + 1);
        self.meta.set(self.client, Heard { clock, at: now });
        self.dirty = true;
    }

    /// `applyAwarenessUpdate`: whether another client's state changed.
    pub fn apply(&mut self, update: &[u8], now: i64) -> Result<bool> {
        let mut from = Decoder::new(update);
        let mut changed = false;
        for _ in 0..from.var_uint()? {
            let (client, clock) = (from.var_uint()?, from.var_uint()?);
            let state = from.json()?;
            let is_none = matches!(state, Value::Null);
            let known = self.meta.get(&client).map_or(0, |own| own.clock);
            let before = self.states.get(&client);
            if clock < known || (clock == known && !(is_none && before.is_some())) {
                continue;
            }
            let is_new = before.is_none();
            self.meta.set(client, Heard { clock, at: now });
            if client == self.client {
                // Someone took this client for gone, or repeats what it said: it says it is here.
                if !is_new {
                    self.advance(now);
                }
            } else if is_none {
                changed |= self.states.remove(&client).is_some();
            } else {
                changed |= before.is_none_or(|before| !compare_deep(before, &state));
                self.states.set(client, state);
            }
        }
        Ok(changed)
    }

    /// Says this client is still here when it was quiet for a while, and forgets others that were for
    /// too long: whether there were any.
    pub fn tick(&mut self, now: i64) -> bool {
        let own = self.meta.get(&self.client).map_or(now, |own| own.at);
        if self.local().truthy() && now - own >= OUTDATED / 2 {
            self.advance(now);
        }
        let gone = self.meta.iter().filter(|(client, heard)| {
            **client != self.client && self.states.has(*client) && now - heard.at >= OUTDATED
        });
        let gone: Vec<u64> = gone.map(|(client, _)| *client).collect();
        for client in &gone {
            self.states.remove(client);
        }
        !gone.is_empty()
    }

    /// This client's own state as an update, when it changed since the last call.
    pub fn take_local(&mut self) -> Option<Vec<u8>> {
        if !std::mem::take(&mut self.dirty) {
            return None;
        }
        let mut to = Encoder::default();
        to.var_uint(1);
        to.var_uint(self.client);
        to.var_uint(self.meta.get(&self.client).map_or(0, |own| own.clock));
        to.json(self.local());
        Some(to.out)
    }
}
