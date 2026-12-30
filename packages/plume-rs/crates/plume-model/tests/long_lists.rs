//! What `packages/plume/src/fast-index.test.ts` and `changes.test.ts` ask of the JavaScript's quicker walks, asked
//! of these: each answer is held to one worked out the plain way, over every child or every token.

use plume_model::{Fragment, Mark, Node, Schema, Slice, Value};

struct Random(u32);

impl Random {
    fn below(&mut self, below: usize) -> usize {
        self.0 = self.0.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (self.0 >> 8) as usize % below
    }
}

fn schema() -> Schema {
    let spec = r#"{"nodes": {
        "doc": {"content": "(para | list | rule | title)+ foot*"},
        "para": {"content": "(text | break)*"},
        "title": {"content": "text*", "attrs": {"level": {"default": 1}}},
        "list": {"content": "item+"},
        "item": {"content": "para (para | list)*"},
        "rule": {},
        "foot": {"content": "text*"},
        "break": {"inline": true, "group": "inline"},
        "text": {}
    }, "marks": {"bold": {}, "italic": {}}}"#;
    Schema::new(&Value::parse(spec).unwrap()).unwrap()
}

struct Maker {
    schema: Schema,
    random: Random,
    /// Whether half a character is among the texts.
    halves: bool,
}

impl Maker {
    fn new(seed: u32) -> Maker {
        Maker { schema: schema(), random: Random(seed), halves: false }
    }

    fn node(&self, name: &str, attrs: &Value, content: Vec<Node>) -> Node {
        self.schema.node(name, attrs, Some(Fragment::from_nodes(content)), None).unwrap()
    }

    fn text(&mut self) -> Vec<Node> {
        let words = ["", "y", "yy", "yyz", "z", "𝛿", "𝛾", "y𝛾", "y𝛿", "𝛿𝛾y"];
        let mut words: Vec<u16> = words[self.random.below(10)].encode_utf16().collect();
        if self.halves && self.random.below(3) == 0 {
            let half = [0xd835, 0xdeff, 0xdefe][self.random.below(3)];
            words.insert(self.random.below(words.len() + 1), half);
        }
        if words.is_empty() {
            return Vec::new();
        }
        let bold = self.schema.mark_type("bold").unwrap().create(&Value::Null).unwrap();
        let marks: Vec<Mark> = if self.random.below(4) == 0 { vec![bold] } else { Vec::new() };
        vec![self.schema.text(&words[..], Some(&marks)).unwrap()]
    }

    fn line(&mut self, name: &str) -> Node {
        let mut content = self.text();
        if name == "para" && self.random.below(6) == 0 {
            content.push(self.node("break", &Value::Null, Vec::new()));
            content.extend(self.text());
        }
        self.node(name, &Value::Null, content)
    }

    fn block(&mut self) -> Node {
        match self.random.below(9) {
            0 => self.node("rule", &Value::Null, Vec::new()),
            1 => {
                let level = Value::object([("level", (1 + self.random.below(2)).into())]);
                let content = self.text();
                self.node("title", &level, content)
            }
            2 => {
                let items = (0..1 + self.random.below(3)).map(|_| {
                    let lines = vec![self.line("para"), self.line("para")];
                    self.node("item", &Value::Null, lines)
                });
                let items = items.collect();
                self.node("list", &Value::Null, items)
            }
            _ => self.line("para"),
        }
    }

    fn doc(&mut self, count: usize) -> Node {
        let mut blocks: Vec<Node> = (0..count).map(|_| self.block()).collect();
        blocks.push(self.line("foot"));
        self.node("doc", &Value::Null, blocks)
    }
}

/// A document as one token for each position: a node's opening with its markup, a unit of text with its
/// marks, a leaf, and a node's end with its markup.
fn tokens(content: &Fragment, out: &mut Vec<String>) {
    for node in content.children() {
        let markup = format!("{} {}", node.node_type().name_str(), node.attrs_json());
        if let Some(text) = node.text() {
            let marks = node.marks().to_json().to_json();
            out.extend(text.iter().map(|unit| format!("{unit:04x} {marks}")));
        } else if node.is_leaf() {
            out.push(markup);
        } else {
            out.push(format!("<{markup}"));
            tokens(node.content(), out);
            out.push(format!(">{markup}"));
        }
    }
}

trait AttrsJson {
    fn attrs_json(&self) -> String;
}

impl AttrsJson for Node {
    fn attrs_json(&self) -> String {
        Value::Object(self.attrs().clone()).to_json()
    }
}

fn flat(content: &Fragment) -> Vec<String> {
    let mut out = Vec::new();
    tokens(content, &mut out);
    out
}

fn is_half(token: &str, halves: std::ops::Range<u32>) -> bool {
    token.split(' ').next().and_then(|unit| u32::from_str_radix(unit, 16).ok()).is_some_and(
        |unit| token.len() > 5 && token.as_bytes()[4] == b' ' && halves.contains(&unit),
    )
}

/// Whether two tokens are text with the same marks.
fn alike(a: &str, b: &str) -> bool {
    let marks = |own: &str| (own.as_bytes().get(4) == Some(&b' ')).then(|| own[5..].to_string());
    marks(a).is_some() && marks(a) == marks(b)
}

fn splits(before: &str, after: &str) -> bool {
    alike(before, after) && is_half(before, 0xd800..0xdc00) && is_half(after, 0xdc00..0xe000)
}

/// Where two documents begin to differ: never between the halves of a character.
fn plain_start(a: &[String], b: &[String]) -> Option<i64> {
    let same = a.iter().zip(b).take_while(|(a, b)| a == b).count();
    if same == a.len() && same == b.len() {
        return None;
    }
    let inside = same > 0 && same < a.len() && same < b.len();
    let back = inside && splits(&a[same - 1], &a[same]) && alike(&a[same], &b[same]);
    Some(same as i64 - i64::from(back))
}

fn plain_end(a: &[String], b: &[String]) -> Option<(i64, i64)> {
    let same = a.iter().rev().zip(b.iter().rev()).take_while(|(a, b)| a == b).count();
    if same == a.len() && same == b.len() {
        return None;
    }
    let (at_a, at_b) = (a.len() - same, b.len() - same);
    let inside = same > 0 && at_a > 0 && at_b > 0;
    let on = inside && splits(&a[at_a - 1], &a[at_a]) && alike(&a[at_a], &b[at_b - 1]);
    Some((at_a as i64 + i64::from(on), at_b as i64 + i64::from(on)))
}

/// The index of the child a position is in or before, and where that child starts.
fn plain_index(content: &Fragment, pos: i64) -> (usize, i64) {
    let mut start = 0;
    for (index, child) in content.children().enumerate() {
        if pos < start + child.node_size() {
            return (index, start);
        }
        start += child.node_size();
    }
    (content.child_count(), start)
}

/// `find_index and match_fragment answer what the plain walks answer, through typing`
#[test]
fn indexes_are_found_through_typing() {
    let mut make = Maker::new(7);
    let mut content = make.doc(700).content().clone();
    for _ in 0..60 {
        let size = content.size();
        let mut start = 0;
        for (index, child) in content.children().enumerate() {
            if index % 23 == 0 || index + 1 == content.child_count() {
                for pos in [start - 1, start, start + 1, start + child.node_size()] {
                    if (0..=size).contains(&pos) {
                        assert_eq!(content.find_index(pos).unwrap(), plain_index(&content, pos));
                    }
                }
                assert_eq!(content.offset_of(index).unwrap(), start);
            }
            start += child.node_size();
        }
        assert_eq!(start, size);
        assert_eq!(content.offset_of(content.child_count()).unwrap(), size);
        assert!(content.offset_of(content.child_count() + 1).is_err());
        assert!(content.find_index(size + 1).is_err());
        assert!(content.find_index(-1).is_err());
        let index = make.random.below(content.child_count() - 1);
        let block = make.block();
        content = content.replace_child(index, block).unwrap();
    }
}

fn check(before: &Node, after: &Node) {
    let (a, b) = (flat(before.content()), flat(after.content()));
    let start = before.content().find_diff_start(after.content()).unwrap();
    assert_eq!(start, plain_start(&a, &b), "{before:?}\n{after:?}");
    let end = before.content().find_diff_end(after.content()).unwrap();
    assert_eq!(end, plain_end(&a, &b), "{before:?}\n{after:?}");
}

/// `replace makes the documents ProseMirror makes`, and where they differ from the one before.
#[test]
fn replacing_makes_what_it_says_and_the_difference_is_found() {
    let mut make = Maker::new(11);
    let mut before = make.doc(300);
    let (mut made, mut refused) = (0, 0);
    for step in 0..1200 {
        let size = before.content().size() as usize;
        let old = flat(before.content());
        // Never between the halves of a character, where no caret is.
        let whole = |at: usize| {
            at + usize::from(old.get(at).is_some_and(|token| is_half(token, 0xdc00..0xe000)))
        };
        let from = whole(make.random.below(size + 1));
        let far = [12, 12, 12, 200][make.random.below(4)];
        let to = whole(size.min(from + make.random.below(far)));
        let at = whole(make.random.below(size - 60));
        let slice = match make.random.below(4) {
            0 => Slice::empty(),
            1 => {
                let lines = vec![make.line("para"), make.line("para")];
                Slice::new(Fragment::from_nodes(lines), 1, 1)
            }
            _ => before.slice(at as i64, whole(at + make.random.below(50)) as i64).unwrap(),
        };
        let (from, to) = (from as i64, to as i64);
        let Ok(after) = before.replace(from, to, &slice) else {
            refused += 1;
            continue;
        };
        made += 1;
        after.check().unwrap();
        let now = flat(after.content());
        assert_eq!(now.len() as i64, after.content().size());
        assert_eq!(old[..from as usize], now[..from as usize], "step {step}");
        let kept = old.len() - to as usize;
        // A block's end is of the type of the one it was joined to.
        let ends = |own: &[String]| -> Vec<String> {
            own.iter()
                .map(|token| if token.starts_with('>') { ">".into() } else { token.clone() })
                .collect()
        };
        assert_eq!(ends(&old[to as usize..]), ends(&now[now.len() - kept..]), "step {step}");
        check(&before, &after);

        // Which children gave way, by which node it is.
        let (a, b) = (before.content(), after.content());
        let same = |i: usize, j: usize| a.child(i).unwrap().ptr_eq(b.child(j).unwrap());
        let least = a.child_count().min(b.child_count());
        let start = (0..least).take_while(|i| same(*i, *i)).count();
        let (na, nb) = (a.child_count(), b.child_count());
        let end = (0..least - start).take_while(|i| same(na - 1 - i, nb - 1 - i)).count();
        let change = (start < na || start < nb).then_some((start, na - end, nb - end));
        assert_eq!(a.change_to(b), change, "step {step}");

        for (from, to) in [(from, to), (0, to), (from, size as i64)] {
            let cut = a.cut(from, to).unwrap();
            let mut around = Vec::new();
            tokens(&cut, &mut around);
            // What is cut open is closed again, so only what is between is the same.
            let between = &old[from as usize..to as usize];
            let has = |own: &[String]| own == between;
            assert!(between.is_empty() || around.windows(between.len()).any(has), "step {step}");
            assert_eq!(cut.size(), around.len() as i64);
        }
        if (200..500).contains(&after.child_count()) {
            before = after;
        }
    }
    assert!(made > 200 && refused > 50, "{made} made, {refused} refused");
}

/// Short documents that are nearly alike, where every branch of the walks is taken many times.
#[test]
fn near_twins_differ_where_their_tokens_do() {
    let mut make = Maker::new(3);
    make.halves = true;
    let mut alike = 0;
    for _ in 0..30_000 {
        let count = 1 + make.random.below(3);
        let before = make.doc(count);
        let mut blocks: Vec<Node> = before.children().cloned().collect();
        let at = make.random.below(blocks.len() - 1);
        match make.random.below(6) {
            0 => blocks.insert(at, make.block()),
            1 if blocks.len() > 2 => drop(blocks.remove(at)),
            // The same again, as other nodes.
            2 => {
                let json = blocks[at].to_json();
                blocks[at] = Node::from_json(make.schema, &json).unwrap();
            }
            _ => blocks[at] = make.block(),
        }
        let after = make.node("doc", &Value::Null, blocks);
        alike += usize::from(before == after);
        check(&before, &after);
        check(&after, &before);
    }
    assert!(alike > 1000);
}

/// `separate edits are separate replacements`: what is around a change stays the very same.
#[test]
fn changes_one_after_another_are_told_as_one() {
    let mut make = Maker::new(5);
    for _ in 0..200 {
        let first = make.doc(300);
        let mut last = first.clone();
        for _ in 0..1 + make.random.below(5) {
            let at = make.random.below(last.child_count() - 1);
            let start = last.content().offset_of(at).unwrap();
            let end = start + last.child(at).unwrap().node_size();
            let lines = vec![make.line("para"), make.line("para")];
            last =
                last.replace(start, end, &Slice::new(Fragment::from_nodes(lines), 0, 0)).unwrap();
        }
        let (start, old_end, new_end) = first.content().change_to(last.content()).unwrap();
        let (old, now) = (first.content(), last.content());
        assert_eq!(old.child_count() - old_end, now.child_count() - new_end);
        assert!((0..start).all(|i| old.child(i).unwrap().ptr_eq(now.child(i).unwrap())));
        let behind = 0..old.child_count() - old_end;
        assert!(
            behind.clone().all(|i| {
                old.child(old_end + i).unwrap().ptr_eq(now.child(new_end + i).unwrap())
            })
        );
        assert!(!old.child(start).unwrap().ptr_eq(now.child(start).unwrap()));
        assert_eq!(first.content().change_to(first.content()), None);
    }
}
