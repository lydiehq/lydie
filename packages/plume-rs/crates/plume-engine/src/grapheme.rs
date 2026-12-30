//! What a person takes for one character may be many code units, and a caret is never inside one: the parts of
//! Unicode's rule for grapheme clusters (UAX 29) that letters, emoji and Hangul need.

use std::sync::LazyLock;

use regress::Regex;

use crate::util::{found_in, matches_in, regex};

static EXTENDS: LazyLock<Regex> = LazyLock::new(|| {
    regex(r"^[\p{M}\p{Emoji_Modifier}\u200C\u200D\u{E0020}-\u{E007F}\uFF9E\uFF9F]", "u")
});
static JOINS: LazyLock<Regex> = LazyLock::new(|| {
    let joins =
        r"\p{Extended_Pictographic}[\p{Mn}\p{Me}\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*\u200D$";
    regex(joins, "u")
});
static PICTURE: LazyLock<Regex> = LazyLock::new(|| regex(r"^\p{Extended_Pictographic}", "u"));
static FLAG_LETTERS: LazyLock<Regex> = LazyLock::new(|| regex(r"\p{Regional_Indicator}+$", "u"));
static FLAG_LETTER: LazyLock<Regex> = LazyLock::new(|| regex(r"^\p{Regional_Indicator}", "u"));

#[derive(Clone, Copy, PartialEq)]
enum Jamo {
    L,
    V,
    T,
    Open,
    Closed,
}

fn jamo(unit: u16) -> Option<Jamo> {
    Some(match unit {
        0x1100..=0x115f | 0xa960..=0xa97c => Jamo::L,
        0x1160..=0x11a7 | 0xd7b0..=0xd7c6 => Jamo::V,
        0x11a8..=0x11ff | 0xd7cb..=0xd7fb => Jamo::T,
        0xac00..=0xd7a3 if (unit - 0xac00).is_multiple_of(28) => Jamo::Open,
        0xac00..=0xd7a3 => Jamo::Closed,
        _ => return None,
    })
}

fn goes_on(left: Jamo, right: Jamo) -> bool {
    match left {
        Jamo::L => right != Jamo::T,
        Jamo::V | Jamo::Open => matches!(right, Jamo::V | Jamo::T),
        Jamo::T | Jamo::Closed => right == Jamo::T,
    }
}

/// Characters are seldom longer; what is behind this many units is taken for another one.
const FAR: usize = 64;

pub fn is_inside_character(text: &[u16], at: usize) -> bool {
    if at == 0 || at >= text.len() {
        return false;
    }
    let (last, next) = (text[at - 1], text[at]);
    if last < 0x300 && next < 0x300 {
        return false;
    }
    if (0xd800..0xdc00).contains(&last) && (0xdc00..0xe000).contains(&next) {
        return true;
    }
    let after = &text[at..text.len().min(at + 2)];
    if matches_in(&EXTENDS, after) {
        return !matches!(last, 0x0a | 0x0d | 0xfffc);
    }
    if let (Some(left), Some(right)) = (jamo(last), jamo(next)) {
        return goes_on(left, right);
    }
    let before = &text[at.saturating_sub(FAR)..at];
    if matches_in(&PICTURE, after) && matches_in(&JOINS, before) {
        return true;
    }
    // Two letters are a flag, counted from the first.
    let letters = || found_in(&FLAG_LETTERS, before).map_or(0, |found| found.len() / 2);
    matches_in(&FLAG_LETTER, after) && letters() % 2 == 1
}

pub fn character_end(text: &[u16], mut at: usize) -> usize {
    while is_inside_character(text, at) {
        at += 1;
    }
    at
}

pub fn character_start(text: &[u16], mut at: usize) -> usize {
    while is_inside_character(text, at) {
        at -= 1;
    }
    at
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `no place is inside a character` and what is around it, as `grapheme.test.ts` asks.
    #[test]
    fn characters_are_whole() {
        for whole in
            ["😀", "👍🏽", "👩‍👧", "🇩🇰", "e\u{301}", "1️⃣", "각", "\u{1100}\u{1161}\u{11a8}", "❤️‍🔥"]
        {
            let text: Vec<u16> = format!("a{whole}b").encode_utf16().collect();
            let inside: Vec<usize> =
                (0..=text.len()).filter(|at| is_inside_character(&text, *at)).collect();
            assert_eq!(inside, (2..text.len() - 1).collect::<Vec<_>>(), "{whole}");
            assert_eq!(
                (character_start(&text, 2), character_end(&text, 2)),
                if inside.is_empty() { (2, 2) } else { (1, text.len() - 1) }
            );
        }
        let flags: Vec<u16> = "🇩🇰🇸🇪".encode_utf16().collect();
        assert!(!is_inside_character(&flags, 4));
        assert!(is_inside_character(&flags, 6));
        let apart: Vec<u16> = "\n\u{301}".encode_utf16().collect();
        assert!(!is_inside_character(&apart, 1));
    }
}
