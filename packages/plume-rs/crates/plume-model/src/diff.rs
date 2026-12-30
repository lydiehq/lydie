use crate::children::{shared_end, shared_start};
use crate::error::{Error, Result};
use crate::fragment::Fragment;

fn surrogate_low(unit: u16) -> bool {
    (0xdc00..0xe000).contains(&unit)
}

fn surrogate_high(unit: u16) -> bool {
    (0xd800..0xdc00).contains(&unit)
}

pub fn find_diff_start(a: &Fragment, b: &Fragment, mut pos: i64) -> Result<Option<i64>> {
    let (same, size) = shared_start(a.nodes(), b.nodes());
    pos += size;
    let (mut children_a, mut children_b) = (a.children_from(same), b.children_from(same));
    loop {
        let (Some(child_a), Some(child_b)) = (children_a.next(), children_b.next()) else {
            return Ok(if a.child_count() == b.child_count() { None } else { Some(pos) });
        };
        if child_a.ptr_eq(child_b) {
            pos += child_a.node_size();
            continue;
        }
        if !child_a.same_markup(child_b) {
            return Ok(Some(pos));
        }
        if child_a.is_text() && child_a.text().is_some() != child_b.text().is_some() {
            return Err(Error::missing("a text"));
        }
        if let (Some(text_a), Some(text_b)) = (child_a.text(), child_b.text())
            && text_a != text_b
        {
            let j = text_a.iter().zip(text_b.iter()).take_while(|(a, b)| a == b).count();
            pos += j as i64;
            if j > 0
                && j < text_a.len()
                && j < text_b.len()
                && surrogate_high(text_a[j - 1])
                && surrogate_low(text_a[j])
            {
                pos -= 1;
            }
            return Ok(Some(pos));
        }
        if child_a.content().size() != 0 || child_b.content().size() != 0 {
            let inner = find_diff_start(child_a.content(), child_b.content(), pos + 1)?;
            if inner.is_some() {
                return Ok(inner);
            }
        }
        pos += child_a.node_size();
    }
}

pub fn find_diff_end(
    a: &Fragment,
    b: &Fragment,
    mut pos_a: i64,
    mut pos_b: i64,
) -> Result<Option<(i64, i64)>> {
    let (same, shared) = shared_end(a.nodes(), b.nodes());
    pos_a -= shared;
    pos_b -= shared;
    let mut children_a = a.children().take(a.child_count() - same).rev();
    let mut children_b = b.children().take(b.child_count() - same).rev();
    loop {
        let (Some(child_a), Some(child_b)) = (children_a.next(), children_b.next()) else {
            return Ok(if a.child_count() == b.child_count() {
                None
            } else {
                Some((pos_a, pos_b))
            });
        };
        let size = child_a.node_size();
        if child_a.ptr_eq(child_b) {
            pos_a -= size;
            pos_b -= size;
            continue;
        }
        if !child_a.same_markup(child_b) {
            return Ok(Some((pos_a, pos_b)));
        }
        if child_a.is_text() && child_a.text().is_some() != child_b.text().is_some() {
            return Err(Error::missing("a text"));
        }
        if let (Some(text_a), Some(text_b)) = (child_a.text(), child_b.text())
            && text_a != text_b
        {
            let pairs = text_a.iter().rev().zip(text_b.iter().rev());
            let same = pairs.take_while(|(a, b)| a == b).count();
            let (at_a, at_b) = (text_a.len() - same, text_b.len() - same);
            pos_a -= same as i64;
            pos_b -= same as i64;
            if at_a > 0
                && at_b > 0
                && at_a < text_a.len()
                && surrogate_high(text_a[at_a - 1])
                && surrogate_low(text_a[at_a])
            {
                pos_a += 1;
                pos_b += 1;
            }
            return Ok(Some((pos_a, pos_b)));
        }
        if child_a.content().size() != 0 || child_b.content().size() != 0 {
            let inner = find_diff_end(child_a.content(), child_b.content(), pos_a - 1, pos_b - 1)?;
            if inner.is_some() {
                return Ok(inner);
            }
        }
        pos_a -= size;
        pos_b -= size;
    }
}
