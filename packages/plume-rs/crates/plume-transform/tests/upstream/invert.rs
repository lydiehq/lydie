use plume_model::testing::*;
use plume_model::{Node, Slice, Str, attrs, blockquote, doc, h1, h2, li, p, ul};
use plume_transform::{MarkSelector, Transform};

/// Upstream uses Math.random; a seed makes a failure repeat.
struct Random(u64);

impl Random {
    fn below(&mut self, n: i64) -> i64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % n as u64) as i64
    }

    fn text(&mut self, len: i64) -> Node {
        let units: Vec<u16> = (0..len).map(|_| 97 + self.below(26) as u16).collect();
        schema().text(Str::from(units), None).unwrap()
    }
}

fn random_step(r: &mut Random, tr: &mut Transform) {
    let (sel, len) = (r.below(5), tr.doc.content().size());
    if sel == 0 || sel == 1 {
        let mark = match r.below(3) {
            0 => mark("strong"),
            1 => mark("em"),
            _ => mark_with("link", attrs! { href: format!("/{}", r.below(5)).as_str() }),
        };
        let from = r.below(len) - 1;
        let to = len.min(from + r.below(10));
        if sel == 1 {
            tr.add_mark(from, to, &mark).unwrap();
        } else {
            tr.remove_mark(from, to, MarkSelector::Mark(&mark)).unwrap();
        }
    } else if sel == 2 {
        let length = r.below(2) + 1;
        let pos = r.below(len - 2) + 1;
        tr.insert(pos, r.text(length)).unwrap();
    } else if sel == 3 && len > 3 {
        let from = r.below(len - 3) + 1;
        let to = (len - 1).min(from + 1 + r.below(8));
        tr.delete(from, to).unwrap();
    } else {
        let block = if r.below(2) == 1 { p!() } else { h1!() }.node;
        let pos = r.below(len - 2) + 1;
        let slice = Slice::new(vec![block.clone(), block].into(), 1, 1);
        tr.replace(pos, pos, &slice).unwrap();
    }
}

fn random_doc(r: &mut Random, min_len: i64) -> Node {
    let mut blocks = Vec::new();
    let mut len = 0;
    while len < min_len {
        let length = (min_len - len).min(r.below(6) + 2);
        let text = r.text(length);
        let block = match r.below(5) {
            0 => h2!(text),
            1 => blockquote!(p!(text)),
            2 => {
                let other = r.text(5);
                ul!(li!(p!(text)), li!(p!(other)))
            }
            _ => p!(text),
        };
        len += block.node_size();
        blocks.push(block.node);
    }
    doc!().copy(blocks.into())
}

mod step_invert {
    use super::*;

    #[test]
    fn reverts_to_the_previous_document() {
        let r = &mut Random(0x9e37_79b9_7f4a_7c15);
        for _ in 0..200 {
            let mut tr = Transform::new(random_doc(r, 40));
            for _ in 0..10 {
                let (start, start_i) = (tr.doc.clone(), tr.steps.len());
                random_step(r, &mut tr);
                let mut d = tr.doc.clone();
                for k in (start_i..tr.steps.len()).rev() {
                    let inverted = tr.steps[k].invert(&tr.docs[k]).unwrap();
                    d = inverted.apply(&d).unwrap().doc().unwrap().clone();
                }
                assert_eq!(d, start);
            }
        }
    }

    #[test]
    fn reverts_accurately_when_mapped() {
        let r = &mut Random(0x2545_f491_4f6c_dd1d);
        let mut checked = 0;
        for _ in 0..1000 {
            let start = random_doc(r, 40);
            let (mut one, mut other) = (Transform::new(start.clone()), Transform::new(start));
            random_step(r, &mut one);
            random_step(r, &mut other);
            let Some(step) = one.steps.first() else { continue };
            let Some(mapped) = step.map(&other.mapping) else { continue };
            let result = mapped.apply(&other.doc).unwrap();
            let Some(doc) = result.doc() else { continue };
            let back = mapped.invert(&other.doc).unwrap().apply(doc).unwrap();
            assert_eq!(*back.doc().unwrap(), other.doc);
            checked += 1;
        }
        assert!(checked > 300);
    }
}
