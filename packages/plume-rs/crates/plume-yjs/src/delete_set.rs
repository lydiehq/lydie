use plume_model::Result;

use crate::encoding::{Decoder, Encoder};
use crate::ordered::OrderedMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DeleteItem {
    pub clock: u64,
    pub len: u64,
}

#[derive(Clone, Debug, Default)]
pub struct DeleteSet {
    pub clients: OrderedMap<u64, Vec<DeleteItem>>,
}

impl DeleteSet {
    pub fn add(&mut self, client: u64, clock: u64, len: u64) {
        self.clients.or_insert(client, Vec::new).push(DeleteItem { clock, len });
    }

    pub fn is_deleted(&self, client: u64, clock: u64) -> bool {
        self.clients.get(&client).is_some_and(|items| {
            let after = items.partition_point(|item| item.clock <= clock);
            after > 0 && clock < items[after - 1].clock + items[after - 1].len
        })
    }

    pub fn sort_and_merge(&mut self) {
        let clients: Vec<u64> = self.clients.iter().map(|(client, _)| *client).collect();
        for client in clients {
            let Some(items) = self.clients.get_mut(&client) else { continue };
            items.sort_by_key(|item| item.clock);
            items.dedup_by(|right, left| {
                let touches = left.clock + left.len >= right.clock;
                if touches {
                    left.len = left.len.max(right.clock + right.len - left.clock);
                }
                touches
            });
        }
    }

    pub fn merge(sets: &[DeleteSet]) -> DeleteSet {
        let mut merged = DeleteSet::default();
        for (client, items) in sets.iter().flat_map(|set| set.clients.iter()) {
            merged.clients.or_insert(*client, Vec::new).extend_from_slice(items);
        }
        merged.sort_and_merge();
        merged
    }

    pub fn write(&self, to: &mut Encoder) {
        to.var_uint(self.clients.len() as u64);
        let mut clients: Vec<_> = self.clients.iter().collect();
        clients.sort_by_key(|(client, _)| std::cmp::Reverse(**client));
        for (client, items) in clients {
            to.var_uint(*client);
            to.var_uint(items.len() as u64);
            for item in items {
                to.var_uint(item.clock);
                to.var_uint(item.len);
            }
        }
    }

    pub fn read(from: &mut Decoder) -> Result<DeleteSet> {
        let mut set = DeleteSet::default();
        for _ in 0..from.var_uint()? {
            let client = from.var_uint()?;
            for _ in 0..from.var_uint()? {
                let (clock, len) = (from.var_uint()?, from.var_uint()?);
                set.add(client, clock, len);
            }
        }
        Ok(set)
    }
}
