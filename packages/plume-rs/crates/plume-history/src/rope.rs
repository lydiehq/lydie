//! rope-sequence 1.3.4 (MIT, Marijn Haverbeke): a persistent sequence whose appends and slices
//! share what they can.

use std::sync::Arc;

const GOOD_LEAF_SIZE: usize = 200;

pub(crate) enum Rope<T> {
    Leaf(Arc<Vec<T>>),
    Append(Arc<(Rope<T>, Rope<T>, usize, usize)>),
}

impl<T> Clone for Rope<T> {
    fn clone(&self) -> Rope<T> {
        match self {
            Rope::Leaf(values) => Rope::Leaf(values.clone()),
            Rope::Append(both) => Rope::Append(both.clone()),
        }
    }
}

impl<T: Clone> Rope<T> {
    pub(crate) fn new(values: Vec<T>) -> Rope<T> {
        Rope::Leaf(Arc::new(values))
    }

    fn pair(left: Rope<T>, right: Rope<T>) -> Rope<T> {
        let (len, depth) = (left.len() + right.len(), left.depth().max(right.depth()) + 1);
        Rope::Append(Arc::new((left, right, len, depth)))
    }

    pub(crate) fn len(&self) -> usize {
        match self {
            Rope::Leaf(values) => values.len(),
            Rope::Append(both) => both.2,
        }
    }

    fn depth(&self) -> usize {
        match self {
            Rope::Leaf(_) => 0,
            Rope::Append(both) => both.3,
        }
    }

    pub(crate) fn get(&self, index: usize) -> Option<&T> {
        match self {
            Rope::Leaf(values) => values.get(index),
            Rope::Append(both) => match index.checked_sub(both.0.len()) {
                None => both.0.get(index),
                Some(index) => both.1.get(index),
            },
        }
    }

    pub(crate) fn append(&self, other: Rope<T>) -> Rope<T> {
        if other.len() == 0 {
            return self.clone();
        }
        if self.len() == 0 {
            return other;
        }
        if other.len() < GOOD_LEAF_SIZE
            && let Rope::Leaf(values) = &other
            && let Some(joined) = self.leaf_append(values)
        {
            return joined;
        }
        if let Rope::Append(both) = self
            && both.0.depth() > both.1.depth().max(other.depth())
        {
            return Rope::pair(both.0.clone(), Rope::pair(both.1.clone(), other));
        }
        Rope::pair(self.clone(), other)
    }

    fn leaf_append(&self, other: &[T]) -> Option<Rope<T>> {
        match self {
            Rope::Leaf(values) if values.len() + other.len() <= GOOD_LEAF_SIZE => {
                Some(Rope::new(values.iter().chain(other).cloned().collect()))
            }
            Rope::Leaf(_) => None,
            Rope::Append(both) => {
                both.1.leaf_append(other).map(|right| Rope::pair(both.0.clone(), right))
            }
        }
    }

    pub(crate) fn slice(&self, from: usize, to: usize) -> Rope<T> {
        let to = to.min(self.len());
        if from >= to {
            return Rope::new(Vec::new());
        }
        if from == 0 && to == self.len() {
            return self.clone();
        }
        match self {
            Rope::Leaf(values) => Rope::new(values[from..to].to_vec()),
            Rope::Append(both) => {
                let left = both.0.len();
                if to <= left {
                    both.0.slice(from, to)
                } else if from >= left {
                    both.1.slice(from - left, to - left)
                } else {
                    both.0.slice(from, left).append(both.1.slice(0, to - left))
                }
            }
        }
    }

    pub(crate) fn iter(&self) -> impl DoubleEndedIterator<Item = (usize, &T)> {
        (0..self.len()).filter_map(|i| Some((i, self.get(i)?)))
    }
}
