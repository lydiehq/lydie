//! `JSON.parse` and `JSON.stringify`, with half surrogate pairs in strings: both write them as
//! `\ud83d`, which no crate for UTF-8 strings can read.

use std::collections::HashMap;
use std::sync::Arc;

use crate::error::{Error, ErrorKind, Result};
use crate::value::{Object, Str, Value, number_to_string};

/// Deeper nesting is refused, for the recursion here and in everything that walks a document.
const MAX_DEPTH: usize = 1000;

pub fn parse(json: &[u8]) -> Result<Value> {
    let text = std::str::from_utf8(json).map_err(|_| syntax("not UTF-8", 0))?;
    let mut parser = Parser { bytes: text.as_bytes(), text, at: 0, names: HashMap::new() };
    let value = parser.value(0)?;
    parser.space();
    if parser.at < parser.bytes.len() {
        return Err(syntax("more after the value", parser.at));
    }
    Ok(value)
}

fn syntax(what: &str, at: usize) -> Error {
    Error::new(ErrorKind::Syntax, format!("JSON: {what} at byte {at}"))
}

struct Parser<'a> {
    bytes: &'a [u8],
    text: &'a str,
    at: usize,
    /// Property names read so far, which a document repeats in every node.
    names: HashMap<&'a str, Str>,
}

impl<'a> Parser<'a> {
    fn space(&mut self) {
        while matches!(self.bytes.get(self.at), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.at += 1;
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.at).copied()
    }

    fn eat(&mut self, byte: u8) -> bool {
        let found = self.peek() == Some(byte);
        if found {
            self.at += 1;
        }
        found
    }

    fn word(&mut self, word: &str, value: Value) -> Result<Value> {
        if !self.bytes[self.at..].starts_with(word.as_bytes()) {
            return Err(syntax("unknown word", self.at));
        }
        self.at += word.len();
        Ok(value)
    }

    fn value(&mut self, depth: usize) -> Result<Value> {
        if depth > MAX_DEPTH {
            return Err(Error::range("JSON nested too deeply"));
        }
        self.space();
        match self.peek() {
            Some(b'"') => Ok(Value::Str(self.string()?)),
            Some(b'{') => self.object(depth),
            Some(b'[') => self.array(depth),
            Some(b't') => self.word("true", Value::Bool(true)),
            Some(b'f') => self.word("false", Value::Bool(false)),
            Some(b'n') => self.word("null", Value::Null),
            Some(b'-' | b'0'..=b'9') => self.number(),
            _ => Err(syntax("no value", self.at)),
        }
    }

    fn object(&mut self, depth: usize) -> Result<Value> {
        self.at += 1;
        let mut entries = Vec::new();
        self.space();
        if !self.eat(b'}') {
            loop {
                self.space();
                if self.peek() != Some(b'"') {
                    return Err(syntax("no property name", self.at));
                }
                let key = self.name()?;
                self.space();
                if !self.eat(b':') {
                    return Err(syntax("no colon", self.at));
                }
                entries.push((key, self.value(depth + 1)?));
                self.space();
                if self.eat(b'}') {
                    break;
                }
                if !self.eat(b',') {
                    return Err(syntax("object not closed", self.at));
                }
            }
        }
        Ok(Value::Object(Arc::new(Object::from_entries(entries))))
    }

    fn array(&mut self, depth: usize) -> Result<Value> {
        self.at += 1;
        let mut items = Vec::new();
        self.space();
        if !self.eat(b']') {
            loop {
                items.push(self.value(depth + 1)?);
                self.space();
                if self.eat(b']') {
                    break;
                }
                if !self.eat(b',') {
                    return Err(syntax("array not closed", self.at));
                }
            }
        }
        Ok(Value::array(items))
    }

    fn digits(&mut self) -> Result<()> {
        let start = self.at;
        while matches!(self.peek(), Some(b'0'..=b'9')) {
            self.at += 1;
        }
        if self.at == start { Err(syntax("no digit", self.at)) } else { Ok(()) }
    }

    fn number(&mut self) -> Result<Value> {
        let start = self.at;
        self.eat(b'-');
        if !self.eat(b'0') {
            self.digits()?;
        }
        if self.eat(b'.') {
            self.digits()?;
        }
        if self.eat(b'e') || self.eat(b'E') {
            if !self.eat(b'+') {
                self.eat(b'-');
            }
            self.digits()?;
        }
        let number = self.text[start..self.at].parse::<f64>();
        number.map(Value::Number).map_err(|_| syntax("bad number", start))
    }

    fn name(&mut self) -> Result<Str> {
        let start = self.at;
        let text: &'a str = self.text;
        let end = text[start + 1..].find('"').map_or(start, |length| start + 1 + length);
        if let Some(known) = self.names.get(&text[start..end]) {
            self.at = end + 1;
            return Ok(known.clone());
        }
        let name = self.string()?;
        if self.at == end + 1 && self.names.len() < 1000 {
            self.names.insert(&text[start..end], name.clone());
        }
        Ok(name)
    }

    fn string(&mut self) -> Result<Str> {
        self.at += 1;
        let mut out: Vec<u16> = Vec::new();
        let mut plain = self.at;
        loop {
            let byte = self.peek().ok_or_else(|| syntax("string not closed", self.at))?;
            match byte {
                b'"' | b'\\' => {
                    let run = &self.text[plain..self.at];
                    self.at += 1;
                    if byte == b'"' && out.is_empty() {
                        return Ok(run.into());
                    }
                    out.extend(run.encode_utf16());
                    if byte == b'"' {
                        return Ok(out.into());
                    }
                    out.push(self.escape()?);
                    plain = self.at;
                }
                0..=0x1f => return Err(syntax("control character", self.at)),
                _ => self.at += 1,
            }
        }
    }

    fn escape(&mut self) -> Result<u16> {
        let byte = self.peek().ok_or_else(|| syntax("string not closed", self.at))?;
        self.at += 1;
        Ok(match byte {
            b'"' | b'\\' | b'/' => u16::from(byte),
            b'b' => 8,
            b'f' => 12,
            b'n' => 10,
            b'r' => 13,
            b't' => 9,
            b'u' => {
                let hex = self.bytes.get(self.at..self.at + 4).unwrap_or_default();
                if hex.len() < 4 || !hex.iter().all(u8::is_ascii_hexdigit) {
                    return Err(syntax("bad unicode escape", self.at));
                }
                let unit = u16::from_str_radix(&self.text[self.at..self.at + 4], 16);
                self.at += 4;
                unit.map_err(|_| syntax("bad unicode escape", self.at))?
            }
            _ => return Err(syntax("bad escape", self.at)),
        })
    }
}

/// `JSON.stringify`: a property that is undefined is left out, an item that is undefined is null.
pub fn write(value: &Value, out: &mut Vec<u8>) {
    match value {
        Value::Undefined | Value::Null => out.extend_from_slice(b"null"),
        Value::Bool(value) => out.extend_from_slice(if *value { b"true" } else { b"false" }),
        Value::Number(value) if !value.is_finite() => out.extend_from_slice(b"null"),
        Value::Number(value) => out.extend_from_slice(number_to_string(*value).as_bytes()),
        Value::Str(value) => write_string(value, out),
        Value::Array(items) => {
            out.push(b'[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(b',');
                }
                write(item, out);
            }
            out.push(b']');
        }
        Value::Object(object) => {
            out.push(b'{');
            let mut first = true;
            for (key, value) in object.iter() {
                if value.is_undefined() {
                    continue;
                }
                if !first {
                    out.push(b',');
                }
                first = false;
                write_string(key, out);
                out.push(b':');
                write(value, out);
            }
            out.push(b'}');
        }
    }
}

pub fn write_string(units: &[u16], out: &mut Vec<u8>) {
    out.push(b'"');
    let is_plain = |unit: &u16| matches!(*unit, 0x20..0x80 if *unit != 0x22 && *unit != 0x5c);
    let plain = units.iter().position(|unit| !is_plain(unit)).unwrap_or(units.len());
    out.extend(units[..plain].iter().map(|unit| *unit as u8));
    for unit in char::decode_utf16(units[plain..].iter().copied()) {
        match unit {
            Ok('"') => out.extend_from_slice(b"\\\""),
            Ok('\\') => out.extend_from_slice(b"\\\\"),
            Ok('\u{8}') => out.extend_from_slice(b"\\b"),
            Ok('\u{c}') => out.extend_from_slice(b"\\f"),
            Ok('\n') => out.extend_from_slice(b"\\n"),
            Ok('\r') => out.extend_from_slice(b"\\r"),
            Ok('\t') => out.extend_from_slice(b"\\t"),
            Ok(char) if char < ' ' => {
                out.extend_from_slice(format!("\\u{:04x}", char as u32).as_bytes());
            }
            Ok(char) => out.extend_from_slice(char.encode_utf8(&mut [0; 4]).as_bytes()),
            Err(half) => {
                let unit = half.unpaired_surrogate();
                out.extend_from_slice(format!("\\u{unit:04x}").as_bytes());
            }
        }
    }
    out.push(b'"');
}
