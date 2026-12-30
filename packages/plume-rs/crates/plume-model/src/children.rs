//! How a fragment keeps its nodes: in one list when there are few, else in chunks that fragments
//! share, so that a change to a long page copies one chunk and the list of chunks.

use std::sync::{Arc, OnceLock};

use crate::content::ContentMatch;
use crate::error::{Error, Result};
use crate::node::Node;

/// `tiny-chunks` is for the fuzzer, whose documents are too short to fill a real one.
pub(crate) const CHUNK: usize = if cfg!(feature = "tiny-chunks") { 3 } else { 64 };

pub(crate) struct Chunk {
    nodes: Vec<Node>,
    size: i64,
    /// Whether there may be text, or marks, on its nodes; never false when there are.
    text: bool,
    marks: bool,
    /// Where the first content match asked about led to: in a long page nearly always the one
    /// that is asked about again.
    run: OnceLock<(ContentMatch, Option<ContentMatch>)>,
}

#[derive(Clone)]
pub(crate) struct Part(Arc<Chunk>);

impl Part {
    fn new(nodes: Vec<Node>) -> Part {
        Part(Arc::new(Chunk {
            size: nodes.iter().map(Node::node_size).sum(),
            text: nodes.iter().any(Node::is_text),
            marks: nodes.iter().any(|node| !node.marks().is_empty()),
            nodes,
            run: OnceLock::new(),
        }))
    }

    fn len(&self) -> usize {
        self.0.nodes.len()
    }

    pub(crate) fn same(&self, other: &Part) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }

    fn with(&self, index: usize, node: Node) -> Part {
        let old = &self.0.nodes[index];
        let run = OnceLock::new();
        if old.node_type() == node.node_type()
            && let Some(known) = self.0.run.get()
        {
            let _ = run.set(*known);
        }
        let chunk = &self.0;
        let (text, marks) = (chunk.text || node.is_text(), chunk.marks || !node.marks().is_empty());
        let size = chunk.size + node.node_size() - old.node_size();
        let mut nodes = chunk.nodes.clone();
        nodes[index] = node;
        Part(Arc::new(Chunk { nodes, size, text, marks, run }))
    }

    fn run(&self, from: ContentMatch) -> Option<ContentMatch> {
        if let Some((start, end)) = self.0.run.get()
            && *start == from
        {
            return *end;
        }
        let mut nodes = self.0.nodes.iter();
        let end = nodes.try_fold(from, |state, node| state.match_type(node.node_type()));
        let _ = self.0.run.set((from, end));
        end
    }
}

pub(crate) enum Children {
    Few(Vec<Node>),
    /// Every part has at least one node and at most `CHUNK`.
    Many {
        parts: Vec<Part>,
        count: usize,
    },
}

impl Children {
    pub(crate) fn new(nodes: Vec<Node>) -> Children {
        if nodes.len() <= CHUNK {
            return Children::Few(nodes);
        }
        let count = nodes.len();
        let mut parts = Vec::with_capacity(count.div_ceil(CHUNK));
        let mut nodes = nodes.into_iter();
        loop {
            let chunk: Vec<Node> = nodes.by_ref().take(CHUNK).collect();
            if chunk.is_empty() {
                return Children::Many { parts, count };
            }
            parts.push(Part::new(chunk));
        }
    }

    pub(crate) fn len(&self) -> usize {
        match self {
            Children::Few(nodes) => nodes.len(),
            Children::Many { count, .. } => *count,
        }
    }

    pub(crate) fn parts(&self) -> &[Part] {
        if let Children::Many { parts, .. } = self { parts } else { &[] }
    }

    pub(crate) fn get(&self, mut index: usize) -> Option<&Node> {
        match self {
            Children::Few(nodes) => nodes.get(index),
            Children::Many { parts, .. } => {
                for part in parts {
                    if index < part.len() {
                        return part.0.nodes.get(index);
                    }
                    index -= part.len();
                }
                None
            }
        }
    }

    pub(crate) fn first(&self) -> Option<&Node> {
        match self {
            Children::Few(nodes) => nodes.first(),
            Children::Many { parts, .. } => parts.first()?.0.nodes.first(),
        }
    }

    pub(crate) fn last(&self) -> Option<&Node> {
        match self {
            Children::Few(nodes) => nodes.last(),
            Children::Many { parts, .. } => parts.last()?.0.nodes.last(),
        }
    }

    /// The same with another node at an index that is there.
    pub(crate) fn with(&self, mut index: usize, node: Node) -> Children {
        match self {
            Children::Few(nodes) => {
                let mut nodes = nodes.clone();
                nodes[index] = node;
                Children::Few(nodes)
            }
            Children::Many { parts, count } => {
                let mut parts = parts.clone();
                for part in &mut parts {
                    if index < part.len() {
                        *part = part.with(index, node);
                        break;
                    }
                    index -= part.len();
                }
                Children::Many { parts, count: *count }
            }
        }
    }

    pub(crate) fn iter(&self) -> Iter<'_> {
        match self {
            Children::Few(nodes) => {
                Iter { front: nodes.iter(), parts: [].iter(), back: [].iter(), left: nodes.len() }
            }
            Children::Many { parts, count } => {
                Iter { front: [].iter(), parts: parts.iter(), back: [].iter(), left: *count }
            }
        }
    }

    pub(crate) fn iter_from(&self, mut index: usize) -> Iter<'_> {
        let mut iter = self.iter();
        while let Some(part) = iter.parts.as_slice().first()
            && index >= part.len()
        {
            index -= part.len();
            iter.left -= part.len();
            iter.parts.next();
        }
        if index > 0 {
            iter.nth(index - 1);
        }
        iter
    }

    /// The first child that starts at or ends after `pos`: its index and where it starts.
    pub(crate) fn before(&self, pos: i64) -> (usize, i64, Iter<'_>) {
        let mut iter = self.iter();
        let (mut index, mut start) = (0, 0);
        while let Some(part) = iter.parts.as_slice().first()
            && start + part.0.size <= pos
        {
            index += part.len();
            start += part.0.size;
            iter.left -= part.len();
            iter.parts.next();
        }
        (index, start, iter)
    }

    pub(crate) fn match_from(
        &self,
        mut state: ContentMatch,
        start: usize,
        end: usize,
    ) -> Result<Option<ContentMatch>> {
        if start >= end {
            return Ok(Some(state));
        }
        let mut at = 0;
        let step = |state: ContentMatch, node: &Node| state.match_type(node.node_type());
        match self {
            Children::Few(nodes) => {
                let range = start.min(nodes.len())..end.min(nodes.len());
                match nodes[range].iter().try_fold(state, step) {
                    Some(end) => state = end,
                    None => return Ok(None),
                }
                at = nodes.len();
            }
            Children::Many { parts, .. } => {
                for part in parts {
                    let part_end = at + part.len();
                    if at >= end {
                        break;
                    }
                    let next = if start <= at && part_end <= end {
                        part.run(state)
                    } else if part_end > start {
                        let range = start.max(at) - at..end.min(part_end) - at;
                        part.0.nodes[range].iter().try_fold(state, step)
                    } else {
                        Some(state)
                    };
                    match next {
                        Some(next) => state = next,
                        None => return Ok(None),
                    }
                    at = part_end;
                }
            }
        }
        if end > at.max(self.len()) {
            return Err(Error::range(format!("Index {} out of range", self.len())));
        }
        Ok(Some(state))
    }

    /// The nodes from `index` on that have marks, and maybe some that have none.
    pub(crate) fn marked_from(&self, index: usize) -> impl Iterator<Item = &Node> {
        let few = if let Children::Few(nodes) = self { &nodes[..] } else { &[] };
        let few = few.get(index..).unwrap_or_default().iter();
        let mut at = 0;
        let many = self.parts().iter().flat_map(move |part| {
            let start = at;
            at += part.len();
            let skip =
                if part.0.marks { index.saturating_sub(start).min(part.len()) } else { part.len() };
            part.0.nodes[skip..].iter()
        });
        few.chain(many)
    }
}

/// A fragment's nodes, from either end.
#[derive(Clone)]
pub struct Iter<'a> {
    front: std::slice::Iter<'a, Node>,
    parts: std::slice::Iter<'a, Part>,
    back: std::slice::Iter<'a, Node>,
    left: usize,
}

impl<'a> Iterator for Iter<'a> {
    type Item = &'a Node;

    fn next(&mut self) -> Option<&'a Node> {
        loop {
            if let Some(node) = self.front.next() {
                self.left -= 1;
                return Some(node);
            }
            match self.parts.next() {
                Some(part) => self.front = part.0.nodes.iter(),
                None => {
                    let node = self.back.next()?;
                    self.left -= 1;
                    return Some(node);
                }
            }
        }
    }

    fn size_hint(&self) -> (usize, Option<usize>) {
        (self.left, Some(self.left))
    }
}

impl<'a> DoubleEndedIterator for Iter<'a> {
    fn next_back(&mut self) -> Option<&'a Node> {
        loop {
            if let Some(node) = self.back.next_back() {
                self.left -= 1;
                return Some(node);
            }
            match self.parts.next_back() {
                Some(part) => self.back = part.0.nodes.iter(),
                None => {
                    let node = self.front.next_back()?;
                    self.left -= 1;
                    return Some(node);
                }
            }
        }
    }
}

impl ExactSizeIterator for Iter<'_> {}

/// Puts children together from nodes and from ranges of other fragments, whose chunks it shares.
#[derive(Default)]
pub(crate) struct Builder {
    parts: Vec<Part>,
    /// The nodes after the parts.
    tail: Vec<Node>,
}

impl Builder {
    pub(crate) fn push(&mut self, node: Node) {
        if self.tail.len() == CHUNK {
            self.flush();
        }
        self.tail.push(node);
    }

    /// Text next to text with the same markup becomes one node with it.
    pub(crate) fn add(&mut self, node: &Node) -> Result<()> {
        // A part that is shared here holds no text, so only the tail can end in some.
        if let Some(last) = self.tail.last_mut()
            && node.is_text()
            && node.same_markup(last)
        {
            let both = node.text().filter(|_| last.text().is_some());
            let text = both.ok_or_else(|| Error::missing("a text"))?;
            // The later one's marks: equal ones, but Yjs asks whether they are the same.
            *last = last.with_joined_text(text).with_marks_of(node);
        } else {
            self.push(node.clone());
        }
        Ok(())
    }

    /// `add` for the nodes from `from` up to `to`, all of which must be there.
    pub(crate) fn add_range(&mut self, nodes: &Children, from: usize, to: usize) -> Result<()> {
        if from < to && to > nodes.len() {
            return Err(Error::range(format!("Index {} out of range", nodes.len())));
        }
        self.range(nodes, from, to, true)
    }

    /// The nodes as they are.
    pub(crate) fn extend(&mut self, nodes: &Children, from: usize, to: usize) {
        let added = self.range(nodes, from, to, false);
        debug_assert!(added.is_ok());
    }

    fn range(&mut self, nodes: &Children, from: usize, to: usize, join: bool) -> Result<()> {
        let add = |builder: &mut Builder, nodes: &[Node]| -> Result<()> {
            for node in nodes {
                if join {
                    builder.add(node)?;
                } else {
                    builder.push(node.clone());
                }
            }
            Ok(())
        };
        match nodes {
            Children::Few(nodes) => {
                add(self, nodes.get(from..to.min(nodes.len())).unwrap_or_default())
            }
            Children::Many { parts, .. } => {
                let mut at = 0;
                for part in parts {
                    let end = at + part.len();
                    if at >= to {
                        break;
                    }
                    if from <= at && end <= to && !part.0.text {
                        self.share(part);
                    } else if end > from {
                        add(self, &part.0.nodes[from.max(at) - at..to.min(end) - at])?;
                    }
                    at = end;
                }
                Ok(())
            }
        }
    }

    fn share(&mut self, part: &Part) {
        if self.tail.len() + part.len() <= CHUNK / 2 {
            self.tail.extend_from_slice(&part.0.nodes);
        } else {
            self.flush();
            self.parts.push(part.clone());
        }
    }

    fn flush(&mut self) {
        if self.tail.is_empty() {
            return;
        }
        let tail = std::mem::take(&mut self.tail);
        // Small neighbours go together, or a page edited all over would end in tiny chunks.
        if let Some(last) = self.parts.last_mut()
            && last.len() + tail.len() <= CHUNK
        {
            let mut nodes = last.0.nodes.clone();
            nodes.extend(tail);
            *last = Part::new(nodes);
        } else {
            self.parts.push(Part::new(tail));
        }
    }

    pub(crate) fn finish(mut self) -> (Children, i64) {
        let count = self.parts.iter().map(Part::len).sum::<usize>() + self.tail.len();
        if self.parts.is_empty() {
            let size = self.tail.iter().map(Node::node_size).sum();
            return (Children::new(self.tail), size);
        }
        self.flush();
        let size = self.parts.iter().map(|part| part.0.size).sum();
        if count <= CHUNK {
            let nodes = self.parts.iter().flat_map(|part| part.0.nodes.iter().cloned());
            return (Children::Few(nodes.collect()), size);
        }
        (Children::Many { parts: self.parts, count }, size)
    }
}

/// How many nodes at the start of both, and how much of them, are in chunks that both share.
pub(crate) fn shared_start(a: &Children, b: &Children) -> (usize, i64) {
    shared(a.parts().iter().zip(b.parts()))
}

pub(crate) fn shared_end(a: &Children, b: &Children) -> (usize, i64) {
    shared(a.parts().iter().rev().zip(b.parts().iter().rev()))
}

fn shared<'a>(pairs: impl Iterator<Item = (&'a Part, &'a Part)>) -> (usize, i64) {
    pairs
        .take_while(|(a, b)| a.same(b))
        .fold((0, 0), |(count, size), (part, _)| (count + part.len(), size + part.0.size))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Schema, Value};

    fn schema() -> Schema {
        let spec = r#"{"nodes": {"doc": {"content": "leaf*"}, "leaf": {}, "text": {}},
            "marks": {"bold": {}}}"#;
        Schema::new(&Value::parse(spec).unwrap()).unwrap()
    }

    fn leaves(schema: Schema, count: usize) -> Vec<Node> {
        (0..count).map(|_| schema.node("leaf", &Value::Null, None, None).unwrap()).collect()
    }

    #[test]
    fn a_changed_list_shares_every_other_chunk() {
        let schema = schema();
        let old = Children::new(leaves(schema, 5 * CHUNK));
        let new = old.with(2 * CHUNK, leaves(schema, 1).remove(0));
        let size = 2 * CHUNK;
        assert_eq!(shared_start(&old, &new), (size, size as i64));
        assert_eq!(shared_end(&old, &new), (size, size as i64));
    }

    #[test]
    fn a_chunk_with_another_node_knows_what_it_holds() {
        let schema = schema();
        let leaf = || leaves(schema, 1).remove(0);
        let bold = [schema.mark_type("bold").unwrap().create(&Value::Null).unwrap()];
        let text = schema.text("a", None).unwrap();
        let marked = schema.node("leaf", &Value::Null, None, Some(&bold)).unwrap();
        let holds = |part: &Part| (part.0.text, part.0.marks);
        let plain = Part::new(leaves(schema, 3));
        assert_eq!(holds(&plain), (false, false));
        assert_eq!(holds(&plain.with(1, leaf())), (false, false));
        assert_eq!(holds(&plain.with(1, text.clone())), (true, false));
        assert_eq!(holds(&plain.with(1, marked.clone())), (false, true));
        assert_eq!(holds(&plain.with(1, text).with(0, leaf())), (true, false));
        assert_eq!(holds(&plain.with(1, marked).with(0, leaf())), (false, true));
    }

    #[test]
    fn a_known_match_is_kept_for_a_node_of_the_same_type_alone() {
        let schema = schema();
        let start = schema.top_node_type().content_match();
        let part = Part::new(leaves(schema, 3));
        assert!(part.run(start).is_some());
        assert!(part.with(1, leaves(schema, 1).remove(0)).0.run.get().is_some());
        let other = part.with(1, schema.text("a", None).unwrap());
        assert!(other.0.run.get().is_none());
        assert!(other.run(start).is_none());
    }

    #[test]
    fn any_range_of_a_long_list_matches_as_a_short_one() {
        let spec = r#"{"nodes": {"doc": {"content": "a* b* a*"}, "a": {}, "b": {}, "text": {}}}"#;
        let schema = Schema::new(&Value::parse(spec).unwrap()).unwrap();
        let start = schema.top_node_type().content_match();
        let named = |name: &str| schema.node(name, &Value::Null, None, None).unwrap();
        let (a, b, c) = (CHUNK + 5, 2 * CHUNK + 9, 4 * CHUNK - 3);
        let nodes = (0..c).map(|i| named(if (a..b).contains(&i) { "b" } else { "a" }));
        let nodes: Vec<Node> = nodes.chain([named("b")]).collect();
        let long = Children::new(nodes.clone());
        let edges = [0, 1, a - 1, a, a + 1, b, c, c + 1];
        let edges = edges.into_iter().chain((0..=5).flat_map(|i| [i * CHUNK, i * CHUNK + 1]));
        let edges: Vec<usize> = edges.collect();
        for from in &edges {
            for to in &edges {
                let found = long.match_from(start, *from, *to);
                let own = nodes.get(*from..(*to).min(nodes.len())).unwrap_or_default();
                let step = |at: ContentMatch, node: &Node| at.match_type(node.node_type());
                match own.iter().try_fold(start, step) {
                    // Nothing before the end is wrong, so it goes on past it.
                    Some(_) if from < to && *to > nodes.len() => {
                        assert!(found.is_err(), "{from} {to}");
                    }
                    expected => assert!(found.unwrap() == expected, "{from} {to}"),
                }
            }
        }
    }

    /// Nodes that are not equal, `texts` of them at places that are no chunk's edge.
    fn numbered(count: usize, texts: &[usize]) -> Vec<Node> {
        let spec = r#"{"nodes": {"doc": {"content": "(leaf | text)*"}, "text": {},
            "leaf": {"inline": true, "attrs": {"n": {"default": 0}}}}}"#;
        let schema = Schema::new(&Value::parse(spec).unwrap()).unwrap();
        let leaf = |n: usize| {
            let attrs = Value::parse(&format!(r#"{{"n": {n}}}"#)).unwrap();
            schema.node("leaf", &attrs, None, None).unwrap()
        };
        let text = |n: usize| schema.text(&*format!("t{n}"), None).unwrap();
        (0..count).map(|n| if texts.contains(&n) { text(n) } else { leaf(n) }).collect()
    }

    #[test]
    fn a_long_list_is_walked_as_a_short_one() {
        let nodes = numbered(4 * CHUNK - 1, &[5, CHUNK + 2]);
        let long = Children::new(nodes.clone());
        let mut iter = long.iter();
        for (n, node) in nodes.iter().enumerate() {
            assert_eq!(iter.len(), nodes.len() - n);
            assert!(iter.next().unwrap() == node);
        }
        assert_eq!((iter.len(), iter.next().is_none()), (0, true));
        let mut iter = long.iter();
        for n in (0..nodes.len()).rev() {
            assert_eq!(iter.len(), n + 1);
            assert!(iter.next_back().unwrap() == &nodes[n]);
        }
        assert_eq!((iter.len(), iter.next_back().is_none()), (0, true));

        let size: i64 = nodes.iter().map(Node::node_size).sum();
        for pos in 0..=size {
            let (index, start, rest) = long.before(pos);
            assert_eq!(start, nodes[..index].iter().map(Node::node_size).sum::<i64>());
            assert_eq!(
                index,
                CHUNK * (index / CHUNK).min(3) + if pos == size { CHUNK - 1 } else { 0 }
            );
            assert!(start <= pos);
            assert_eq!(rest.len(), nodes.len() - index);
            assert!(rest.eq(&nodes[index..]));
        }
    }

    #[test]
    fn a_list_built_from_ranges_has_them_all_in_chunks_that_are_not_small() {
        let nodes = numbered(4 * CHUNK + 5, &[CHUNK + 1, CHUNK + 3]);
        let long = Children::new(nodes.clone());
        let few = Children::new(nodes[..CHUNK / 2].to_vec());
        let edges = [0, 1, CHUNK / 2, CHUNK, CHUNK + 2, 2 * CHUNK, 3 * CHUNK - 1, nodes.len()];
        for from in edges {
            for to in edges.into_iter().filter(|to| *to >= from) {
                for before in [0, 1, CHUNK / 2, CHUNK - 1, CHUNK] {
                    let mut builder = Builder::default();
                    builder.extend(&long, nodes.len() - before, nodes.len());
                    builder.add_range(&long, from, to).unwrap();
                    builder.add_range(&few, 1, CHUNK / 2).unwrap();
                    let (built, size) = builder.finish();
                    let parts = [&nodes[nodes.len() - before..], &nodes[from..to]];
                    let own = parts.concat().into_iter().chain(nodes[1..CHUNK / 2].to_vec());
                    let own: Vec<Node> = own.collect();
                    assert_eq!(built.len(), own.len(), "{before} {from} {to}");
                    assert!(built.iter().eq(&own), "{before} {from} {to}");
                    assert_eq!(size, own.iter().map(Node::node_size).sum::<i64>());
                    assert_eq!(matches!(built, Children::Few(_)), own.len() <= CHUNK);
                    let lengths: Vec<usize> = built.parts().iter().map(Part::len).collect();
                    assert!(lengths.iter().all(|length| (1..=CHUNK).contains(length)));
                    let pairs = lengths.windows(2);
                    assert!(pairs.filter(|two| two[0] + two[1] <= CHUNK / 2).count() == 0);
                }
            }
        }
    }

    #[test]
    fn a_whole_chunk_is_shared_unless_it_is_small() {
        let nodes = numbered(3 * CHUNK, &[]);
        let long = Children::new(nodes.clone());
        let mut builder = Builder::default();
        builder.push(nodes[0].clone());
        builder.extend(&long, CHUNK, 3 * CHUNK);
        let (built, _) = builder.finish();
        assert_eq!(built.parts().len(), 3);
        assert!((1..3).all(|part| built.parts()[part].same(&long.parts()[part])));

        let ends = Children::new(numbered(CHUNK + 1, &[]));
        let mut builder = Builder::default();
        builder.push(nodes[0].clone());
        builder.extend(&ends, CHUNK, CHUNK + 1);
        let small = if 2 <= CHUNK / 2 { (0, 2) } else { (2, 0) };
        assert_eq!((builder.parts.len(), builder.tail.len()), small);
        assert!(Builder::default().add_range(&long, 0, 3 * CHUNK).is_ok());
        assert!(Builder::default().add_range(&long, 0, 3 * CHUNK + 1).is_err());
        assert!(Builder::default().add_range(&long, 3 * CHUNK + 1, 3 * CHUNK + 1).is_ok());
    }
}
