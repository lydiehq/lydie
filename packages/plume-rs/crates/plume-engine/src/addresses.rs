//! The web addresses in a text, as the web editor finds them when it is pasted.

use std::collections::HashSet;
use std::ops::Range;
use std::sync::LazyLock;

use plume_model::json;
use regress::Regex;

use crate::util::{is_match, lower, regex, regex_any_case, units};

pub struct Address {
    pub range: Range<usize>,
    pub href: Vec<u16>,
}

static ENDINGS: LazyLock<HashSet<Vec<u16>>> = LazyLock::new(|| {
    let all = include_bytes!("../../../../plume/src/top-level-domains.json");
    let all = json::parse(all).expect("a list of endings");
    all.as_array().into_iter().flatten().filter_map(|own| Some(own.as_str()?.to_vec())).collect()
});

/// A scheme with what follows, a mail address, or a name with an ending, a port and a path.
static FOUND: LazyLock<Regex> = LazyLock::new(|| {
    let label = r"[\p{L}\p{N}]+(?:-+[\p{L}\p{N}]+)*";
    let host = format!(r"{label}(?:\.{label})+");
    let local = r"[\p{L}\p{N}&'*\\\x60^$=\-{}%|+#?/~_]";
    let pattern = format!(
        r"(?<![\p{{L}}\p{{N}}])(?:(?<whole>(?:https?|ftps?):\/\/\S+|mailto:\S+)|(?<mail>{local}+(?:\.{local}+)*@{host})|(?<host>{host})(?<rest>(?::\d+)?(?:[/?#]\S*)?))"
    );
    regex(&pattern, "iu")
});

/// What an address cannot end in, and what the closing ones of them close.
const TRAILING: &str = "'\",.:;!?<>{}[]()（）「」『』＜＞";
const PAIRS: [&str; 8] = ["()", "[]", "{}", "<>", "（）", "「」", "『』", "＜＞"];

fn trimmed(text: &[u16]) -> &[u16] {
    let mut end = text.len();
    while let Some(last) = end.checked_sub(1).map(|at| text[at]) {
        if !TRAILING.encode_utf16().any(|own| own == last) {
            break;
        }
        let count = |unit: u16| text[..end].iter().filter(|own| **own == unit).count();
        let mut pairs = PAIRS.iter().map(|pair| units(pair));
        // "…/a_(b)" ends in its own bracket.
        if pairs.any(|pair| pair[1] == last && count(pair[0]) >= count(last)) {
            break;
        }
        end -= 1;
    }
    &text[..end]
}

/// As much of a name as ends in a known ending: "a.co" of "a.co-b".
fn named(host: &[u16]) -> Option<&[u16]> {
    let (dot, dash) = (u16::from(b'.'), u16::from(b'-'));
    let mut end = host.len();
    while end > 0 {
        let part = &host[..end];
        let last = part.iter().rposition(|unit| *unit == dot).filter(|at| *at > 0);
        if last.is_some_and(|at| ENDINGS.contains(&lower(&part[at + 1..]))) {
            return Some(part);
        }
        end = part.iter().rposition(|unit| *unit == dot || *unit == dash).unwrap_or(0);
    }
    None
}

/// Without a scheme, a name with a port is none, as TipTap reads "a.co:" as a scheme it does not know;
/// `ports` takes it all the same.
pub fn addresses_in(text: &[u16], ports: bool) -> Vec<Address> {
    static SCHEME: LazyLock<Regex> = LazyLock::new(|| regex_any_case(r"^(?:[a-z]+:\/\/|mailto:)."));
    static NEXT: LazyLock<Regex> = LazyLock::new(|| regex(r"[^\p{L}\p{N}]", "u"));
    let mut found = Vec::new();
    let mut from = 0;
    while let Some(matched) = FOUND.find_from_utf16(text, from).next() {
        let group = |name: &str| matched.named_group(name).map(|range| &text[range]);
        let start = matched.start();
        let (address, before) = if let Some(whole) = group("whole") {
            let address = trimmed(whole);
            (address, is_match(&SCHEME, address).then_some(""))
        } else if let Some(mail) = group("mail") {
            let address = named(mail).unwrap_or_default();
            (address, address.contains(&u16::from(b'@')).then_some("mailto:"))
        } else {
            let host = group("host").unwrap_or_default();
            let name = named(host);
            let address = match name {
                Some(name) if name.len() == host.len() => trimmed(&text[matched.range()]),
                name => name.unwrap_or_default(),
            };
            (address, name.map(|_| "https://"))
        };
        let Some(before) = before else {
            // What is after a part that is none may be one.
            let next = NEXT.find_from_utf16(&text[matched.range()], 0).next();
            from = next.map_or(matched.end(), |next| start + next.start() + 1);
            continue;
        };
        from = start + address.len();
        let rest = group("rest").unwrap_or_default();
        let digit = rest.get(1).is_some_and(|unit| (0x30..0x3a).contains(unit));
        if !ports && rest.first() == Some(&u16::from(b':')) && digit {
            continue;
        }
        found.push(Address { range: start..from, href: [&units(before), address].concat() });
    }
    found
}

/// The address a typed word is, alone or in one pair of brackets, as TipTap's autolink has it: a word
/// with anything else beside the address, a full stop too, is none.
pub fn address_of(word: &[u16]) -> Option<Address> {
    let mut found = addresses_in(word, false);
    let address = found.pop().filter(|_| found.is_empty())?;
    let around = [&word[..address.range.start], &word[address.range.end..]].concat();
    ["", "()", "[]"].iter().any(|own| units(own) == around).then_some(address)
}
