//! What JavaScript has built in and the engine leans on.

use std::sync::{Arc, LazyLock};

use plume_model::{Attrs, Error, ErrorKind, Object, Str, Value, is_space};
use regress::{Flags, Regex};

pub const OBJECT: u16 = 0xfffc;
pub const LINE_BREAK: u16 = 0x2028;

/// What JavaScript throws when it reads a property of nothing.
pub fn missing(what: &str) -> Error {
    Error::missing(what)
}

pub fn other(message: impl Into<String>) -> Error {
    Error::new(ErrorKind::Other, message)
}

pub fn units(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

pub fn no_attrs() -> &'static Attrs {
    static EMPTY: LazyLock<Attrs> = LazyLock::new(|| Arc::new(Object::new()));
    &EMPTY
}

/// `===`, where objects are the same only when they are one.
pub fn strict_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Undefined, Value::Undefined) | (Value::Null, Value::Null) => true,
        (Value::Bool(a), Value::Bool(b)) => a == b,
        (Value::Number(a), Value::Number(b)) => a == b,
        (Value::Str(a), Value::Str(b)) => a == b,
        (Value::Array(a), Value::Array(b)) => Arc::ptr_eq(a, b),
        (Value::Object(a), Value::Object(b)) => Arc::ptr_eq(a, b),
        _ => false,
    }
}

/// `sameJSON` of the model.
pub fn same_json(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Array(x), Value::Array(y)) => {
            Arc::ptr_eq(x, y)
                || (x.len() == y.len() && x.iter().zip(y.iter()).all(|(a, b)| same_json(a, b)))
        }
        (Value::Object(x), Value::Object(y)) => same_attrs(x, y),
        _ => strict_eq(a, b),
    }
}

pub fn same_attrs(a: &Attrs, b: &Attrs) -> bool {
    Arc::ptr_eq(a, b)
        || (a.len() == b.len()
            && a.iter()
                .all(|(key, value)| same_json(value, b.get(key).unwrap_or(&Value::Undefined))))
}

pub fn attr<'a>(attrs: &'a Attrs, name: &[u16]) -> &'a Value {
    attrs.get(name).unwrap_or(&Value::Undefined)
}

pub fn attr_named<'a>(attrs: &'a Attrs, name: &str) -> &'a Value {
    attrs.iter().find(|(key, _)| key.is(name)).map_or(&Value::Undefined, |(_, value)| value)
}

/// `{ ...attrs, [name]: value }`
pub fn with_attr(attrs: &Object, name: &Str, value: impl Into<Value>) -> Value {
    let mut out = attrs.clone();
    out.set(name.clone(), value.into());
    Value::Object(Arc::new(out))
}

/// `{ ...a, ...b }`
pub fn merged(a: &Object, b: &Value) -> Object {
    let mut out = a.clone();
    for (name, value) in b.as_object().into_iter().flat_map(|b| b.iter()) {
        out.set(name.clone(), value.clone());
    }
    out
}

pub fn nullish(value: &Value) -> bool {
    matches!(value, Value::Undefined | Value::Null)
}

/// `Number(value)`
pub fn to_number(value: &Value) -> f64 {
    match value {
        Value::Undefined => f64::NAN,
        Value::Null => 0.0,
        Value::Bool(value) => f64::from(u8::from(*value)),
        Value::Number(value) => *value,
        Value::Str(text) => text_to_number(text),
        Value::Array(_) | Value::Object(_) => text_to_number(&value.to_js_string()),
    }
}

fn text_to_number(text: &[u16]) -> f64 {
    let text = String::from_utf16_lossy(trim(text));
    if text.is_empty() {
        return 0.0;
    }
    let radix = |digits: &str, radix| {
        let valid = !digits.is_empty() && digits.chars().all(|c| c.is_digit(radix));
        if !valid {
            return f64::NAN;
        }
        let digit = |c: char| f64::from(c.to_digit(radix).unwrap_or(0));
        digits.chars().fold(0.0, |sum, c| sum * f64::from(radix) + digit(c))
    };
    match text.get(..2).map(str::to_ascii_lowercase).as_deref() {
        Some("0x") => return radix(&text[2..], 16),
        Some("0o") => return radix(&text[2..], 8),
        Some("0b") => return radix(&text[2..], 2),
        _ => {}
    }
    match text.trim_start_matches(['+', '-']) {
        "Infinity" if text.len() <= 9 => {
            if text.starts_with('-') {
                f64::NEG_INFINITY
            } else {
                f64::INFINITY
            }
        }
        rest if rest.starts_with(|c: char| c.is_ascii_digit() || c == '.') => {
            text.parse().unwrap_or(f64::NAN)
        }
        _ => f64::NAN,
    }
}

pub fn trim(text: &[u16]) -> &[u16] {
    let start = text.iter().position(|unit| !is_space(*unit)).unwrap_or(text.len());
    let end = text.iter().rposition(|unit| !is_space(*unit)).map_or(start, |at| at + 1);
    &text[start..end]
}

pub fn index_of(text: &[u16], needle: &[u16], from: usize) -> Option<usize> {
    if needle.is_empty() {
        return Some(from.min(text.len()));
    }
    let last = text.len().checked_sub(needle.len())?;
    let first = needle[0];
    (from..=last).find(|at| text[*at] == first && text[*at..].starts_with(needle))
}

fn by_case(text: &[u16], change: impl Fn(&str) -> String) -> Vec<u16> {
    let mut out = Vec::with_capacity(text.len());
    let mut whole = String::new();
    for char in char::decode_utf16(text.iter().copied()) {
        match char {
            Ok(char) => whole.push(char),
            Err(half) => {
                out.extend(change(&whole).encode_utf16());
                whole.clear();
                out.push(half.unpaired_surrogate());
            }
        }
    }
    out.extend(change(&whole).encode_utf16());
    out
}

pub fn lower(text: &[u16]) -> Vec<u16> {
    by_case(text, str::to_lowercase)
}

pub fn upper(text: &[u16]) -> Vec<u16> {
    by_case(text, str::to_uppercase)
}

/// `text.split(/\r\n?|\n/)` with `runs` false, else `text.split(/(?:\r\n?|\n)+/)`.
pub fn lines(text: &[u16], runs: bool) -> Vec<&[u16]> {
    let (cr, lf) = (u16::from(b'\r'), u16::from(b'\n'));
    let mut out = Vec::new();
    let (mut start, mut at) = (0, 0);
    while at < text.len() {
        if text[at] != cr && text[at] != lf {
            at += 1;
            continue;
        }
        out.push(&text[start..at]);
        loop {
            at += if text[at] == cr && text.get(at + 1) == Some(&lf) { 2 } else { 1 };
            if !runs || !text.get(at).is_some_and(|unit| *unit == cr || *unit == lf) {
                break;
            }
        }
        start = at;
    }
    out.push(&text[start..]);
    out
}

pub fn join<'a>(parts: impl IntoIterator<Item = &'a [u16]>, by: &[u16]) -> Vec<u16> {
    let mut out = Vec::new();
    for (i, part) in parts.into_iter().enumerate() {
        if i > 0 {
            out.extend_from_slice(by);
        }
        out.extend_from_slice(part);
    }
    out
}

pub fn regex(pattern: &str, flags: &str) -> Regex {
    Regex::with_flags(pattern, Flags::from(flags)).expect("a pattern of the engine's own")
}

/// A pattern with JavaScript's flag `i`, spelled out: `regress` also takes ſ for an s and the Kelvin
/// sign for a k then, which JavaScript does with the flag `u` alone. For patterns of ASCII.
pub fn regex_any_case(pattern: &str) -> Regex {
    let mut out = String::new();
    let mut in_class = false;
    let mut chars = pattern.chars().peekable();
    while let Some(char) = chars.next() {
        match char {
            '\\' => {
                out.push(char);
                out.extend(chars.next());
            }
            '[' | ']' => {
                in_class = char == '[';
                out.push(char);
            }
            _ if !char.is_ascii_alphabetic() => out.push(char),
            _ if !in_class => {
                out.extend(['[', char.to_ascii_lowercase(), char.to_ascii_uppercase(), ']']);
            }
            _ => {
                let mut rest = chars.clone();
                let to = (rest.next() == Some('-')).then(|| rest.next()).flatten();
                let to = to.filter(char::is_ascii_alphabetic);
                for case in [char::to_ascii_lowercase, char::to_ascii_uppercase] {
                    out.push(case(&char));
                    if let Some(to) = to {
                        out.extend(['-', case(&to)]);
                    }
                }
                if to.is_some() {
                    chars = rest;
                }
            }
        }
    }
    regex(&out, "")
}

/// Where a pattern with the flag `u` is found first.
pub fn found_in(regex: &Regex, text: &[u16]) -> Option<std::ops::Range<usize>> {
    regex.find_from_utf16(text, 0).next().map(|found| found.range())
}

pub fn matches_in(regex: &Regex, text: &[u16]) -> bool {
    found_in(regex, text).is_some()
}

/// A pattern without the flag `u` reads code units; `regress` calls that UCS-2.
pub fn is_match(regex: &Regex, text: &[u16]) -> bool {
    regex.find_from_ucs2(text, 0).next().is_some()
}
