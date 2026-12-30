use std::borrow::Borrow;
use std::collections::HashMap;
use std::hash::Hash;

/// JavaScript's `Map`: entries in the order their keys came. Small ones are searched, as most here are.
#[derive(Clone, Debug)]
pub struct OrderedMap<K, V> {
    entries: Vec<Option<(K, V)>>,
    /// Where each key is, once there are many.
    index: HashMap<K, usize>,
    count: usize,
}

const FEW: usize = 12;

impl<K, V> Default for OrderedMap<K, V> {
    fn default() -> Self {
        OrderedMap { entries: Vec::new(), index: HashMap::new(), count: 0 }
    }
}

impl<K: Clone + Eq + Hash, V> OrderedMap<K, V> {
    fn at<Q: Eq + Hash + ?Sized>(&self, key: &Q) -> Option<usize>
    where
        K: Borrow<Q>,
    {
        if !self.index.is_empty() {
            return self.index.get(key).copied();
        }
        self.entries.iter().position(|own| own.as_ref().is_some_and(|(own, _)| own.borrow() == key))
    }

    pub fn get<Q: Eq + Hash + ?Sized>(&self, key: &Q) -> Option<&V>
    where
        K: Borrow<Q>,
    {
        self.entries[self.at(key)?].as_ref().map(|(_, value)| value)
    }

    pub fn get_mut<Q: Eq + Hash + ?Sized>(&mut self, key: &Q) -> Option<&mut V>
    where
        K: Borrow<Q>,
    {
        let at = self.at(key)?;
        self.entries[at].as_mut().map(|(_, value)| value)
    }

    pub fn has<Q: Eq + Hash + ?Sized>(&self, key: &Q) -> bool
    where
        K: Borrow<Q>,
    {
        self.at(key).is_some()
    }

    pub fn set(&mut self, key: K, value: V) {
        if let Some(own) = self.get_mut(&key) {
            *own = value;
            return;
        }
        if !self.index.is_empty() {
            self.index.insert(key.clone(), self.entries.len());
        }
        self.entries.push(Some((key, value)));
        self.count += 1;
        if self.index.is_empty() && self.entries.len() > FEW {
            self.compact();
        }
    }

    /// `map.setIfUndefined`
    pub fn or_insert(&mut self, key: K, make: impl FnOnce() -> V) -> &mut V {
        if !self.has(&key) {
            self.set(key.clone(), make());
        }
        self.get_mut(&key).expect("a key that was just set")
    }

    pub fn remove<Q: Eq + Hash + ?Sized>(&mut self, key: &Q) -> Option<V>
    where
        K: Borrow<Q>,
    {
        let at = self.at(key)?;
        self.index.remove(key);
        self.count -= 1;
        let gone = self.entries[at].take();
        if self.index.is_empty() || self.entries.len() > 2 * self.count + FEW {
            self.compact();
        }
        gone.map(|(_, value)| value)
    }

    fn compact(&mut self) {
        self.entries.retain(Option::is_some);
        self.index.clear();
        if self.entries.len() > FEW {
            let keys = self.entries.iter().flatten().map(|(key, _)| key.clone());
            self.index.extend(keys.zip(0..));
        }
    }

    pub fn iter(&self) -> impl Iterator<Item = (&K, &V)> {
        self.entries.iter().flatten().map(|(key, value)| (key, value))
    }

    pub fn len(&self) -> usize {
        self.count
    }

    pub fn is_empty(&self) -> bool {
        self.count == 0
    }
}
