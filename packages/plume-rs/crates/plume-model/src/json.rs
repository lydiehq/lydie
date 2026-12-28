//! `JSON.parse` and `JSON.stringify`, with half surrogate pairs in strings: both write them as
//! `\ud83d`, which no crate for UTF-8 strings can read.

use std::collections::HashMap;
use std::sync::Arc;

use crate::error::{Error, ErrorKind, Result};
use crate::fragment::Fragment;
use crate::mark::Marks;
use crate::node::Node;
use crate::schema::Schema;
use crate::value::{Object, Str, Value, number_to_string};

/// Deeper nesting is refused, for the recursion here and in everything that walks a document.
const MAX_DEPTH: usize = 1000;

pub fn parse(json: &[u8]) -> Result<Value> {
    let text = std::str::from_utf8(json).map_err(|_| syntax("not UTF-8", 0))?;
    whole(text, |parser| parser.value(0))
}

fn whole<'a, T>(text: &'a str, read: impl FnOnce(&mut Parser<'a>) -> Result<T>) -> Result<T> {
    let mut parser = Parser { bytes: text.as_bytes(), text, at: 0, names: HashMap::new() };
    let value = read(&mut parser)?;
    parser.space();
    if parser.at < parser.bytes.len() {
        return Err(syntax("more after the value", parser.at));
    }
    Ok(value)
}

/// The text of each item of an array, checked but not read.
pub fn items(json: &str) -> Result<Vec<&str>> {
    whole(json, |parser| {
        let mut found = Vec::new();
        parser.space();
        if parser.peek() != Some(b'[') {
            return Err(syntax("no array", parser.at));
        }
        parser.items(|parser| {
            found.push(parser.skipped()?);
            Ok(())
        })?;
        Ok(found)
    })
}

/// The members of an object with the text of each value, checked but not read; none for a value
/// that is no object.
pub fn members(json: &str) -> Result<Vec<(Str, &str)>> {
    whole(json, |parser| {
        let mut found = Vec::new();
        parser.space();
        if parser.peek() != Some(b'{') {
            parser.skip(0)?;
            return Ok(found);
        }
        parser.members(|parser, name| {
            found.push((name, parser.skipped()?));
            Ok(())
        })?;
        Ok(found)
    })
}

/// The value in a text that is a JSON string, itself JSON or not. Half a surrogate pair, which UTF-8
/// has no place for, becomes U+FFFD.
pub fn unquoted(json: &str) -> Result<String> {
    whole(json, |parser| {
        parser.space();
        if parser.peek() != Some(b'"') {
            return Err(syntax("no string", parser.at));
        }
        parser.unquoted()
    })
}

/// `Node.fromJSON` of a text, without the tree of values in between: a long page's takes several
/// times the page.
pub fn parse_node(schema: Schema, json: &str) -> Result<Node> {
    match whole(json, |parser| parser.node(schema, 0)) {
        Ok(node) => Ok(node),
        // Anything out of the ordinary is for `Node::from_json` to take or refuse.
        Err(_) => Node::from_json(schema, &parse(json.as_bytes())?),
    }
}

fn syntax(what: &str, at: usize) -> Error {
    Error::new(ErrorKind::Syntax, format!("JSON: {what} at byte {at}"))
}

enum Run<'a> {
    Plain(&'a str),
    Escaped(u16),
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
        let mut entries = Vec::new();
        self.members(|parser, name| {
            entries.push((name, parser.value(depth + 1)?));
            Ok(())
        })?;
        Ok(Value::Object(Arc::new(Object::from_entries(entries))))
    }

    /// `each` reads the value of the member it is given the name of.
    fn members(&mut self, mut each: impl FnMut(&mut Self, Str) -> Result<()>) -> Result<()> {
        self.at += 1;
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
                each(self, key)?;
                self.space();
                if self.eat(b'}') {
                    break;
                }
                if !self.eat(b',') {
                    return Err(syntax("object not closed", self.at));
                }
            }
        }
        Ok(())
    }

    fn array(&mut self, depth: usize) -> Result<Value> {
        let mut items = Vec::new();
        self.items(|parser| {
            items.push(parser.value(depth + 1)?);
            Ok(())
        })?;
        Ok(Value::array(items))
    }

    fn items(&mut self, mut each: impl FnMut(&mut Self) -> Result<()>) -> Result<()> {
        self.at += 1;
        self.space();
        if !self.eat(b']') {
            loop {
                each(self)?;
                self.space();
                if self.eat(b']') {
                    break;
                }
                if !self.eat(b',') {
                    return Err(syntax("array not closed", self.at));
                }
            }
        }
        Ok(())
    }

    fn node(&mut self, schema: Schema, depth: usize) -> Result<Node> {
        if depth > MAX_DEPTH {
            return Err(Error::range("JSON nested too deeply"));
        }
        self.space();
        if self.peek() != Some(b'{') {
            return Err(syntax("no node", self.at));
        }
        let [mut kind, mut attrs, mut marks, mut text] = [const { Value::Undefined }; 4];
        let mut content = Vec::new();
        self.members(|parser, name| {
            let known = [("type", &mut kind), ("attrs", &mut attrs), ("marks", &mut marks)];
            let known = known.into_iter().chain([("text", &mut text)]);
            for (own, value) in known {
                if name.is(own) {
                    *value = parser.value(depth + 1)?;
                    return Ok(());
                }
            }
            if !name.is("content") {
                return parser.skip(depth + 1);
            }
            parser.space();
            if parser.peek() != Some(b'[') || !content.is_empty() {
                return Err(syntax("no usual content", parser.at));
            }
            parser.items(|parser| {
                content.push(parser.node(schema, depth + 2)?);
                Ok(())
            })
        })?;
        let marks = match &marks {
            Value::Undefined => None,
            Value::Array(marks) => Some(Marks::from_json(schema, marks)?),
            _ => return Err(syntax("no usual marks", self.at)),
        };
        let name = kind.as_str().ok_or_else(|| syntax("no usual type", self.at))?;
        if name.is("text") {
            let text = text.as_str().ok_or_else(|| syntax("no text", self.at))?;
            return schema.text(text.clone(), marks.as_deref());
        }
        content.shrink_to_fit();
        let content = Fragment::from_nodes(content);
        schema.node_type_units(name)?.create(&attrs, Some(content), marks.as_deref())
    }

    fn skipped(&mut self) -> Result<&'a str> {
        self.space();
        let start = self.at;
        self.skip(1)?;
        Ok(&self.text[start..self.at])
    }

    fn skip(&mut self, depth: usize) -> Result<()> {
        if depth > MAX_DEPTH {
            return Err(Error::range("JSON nested too deeply"));
        }
        self.space();
        match self.peek() {
            Some(b'"') => self.runs(|_| ()),
            Some(b'{') => self.members(|parser, _| parser.skip(depth + 1)),
            Some(b'[') => self.items(|parser| parser.skip(depth + 1)),
            _ => self.value(depth).map(|_| ()),
        }
    }

    fn unquoted(&mut self) -> Result<String> {
        let mut out = String::with_capacity(self.text.len() - self.at);
        let mut half: Option<u16> = None;
        self.runs(|run| match run {
            Run::Plain("") => {}
            Run::Plain(run) => {
                if half.take().is_some() {
                    out.push(char::REPLACEMENT_CHARACTER);
                }
                out.push_str(run);
            }
            Run::Escaped(unit) => {
                let units: Vec<u16> = half.take().into_iter().chain([unit]).collect();
                for unit in char::decode_utf16(units) {
                    if half.take().is_some() {
                        out.push(char::REPLACEMENT_CHARACTER);
                    }
                    match unit {
                        Ok(char) => out.push(char),
                        Err(error) if (0xd800..0xdc00).contains(&error.unpaired_surrogate()) => {
                            half = Some(error.unpaired_surrogate());
                        }
                        Err(_) => out.push(char::REPLACEMENT_CHARACTER),
                    }
                }
            }
        })?;
        if half.is_some() {
            out.push(char::REPLACEMENT_CHARACTER);
        }
        Ok(out)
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
        let mut first = None;
        let mut out: Vec<u16> = Vec::new();
        self.runs(|run| match run {
            Run::Plain(run) if first.is_none() => first = Some(run),
            Run::Plain(run) => out.extend(run.encode_utf16()),
            Run::Escaped(unit) => {
                if out.is_empty() {
                    out.extend(first.unwrap_or_default().encode_utf16());
                }
                out.push(unit);
            }
        })?;
        // The usual string has nothing escaped.
        Ok(if out.is_empty() { first.unwrap_or_default().into() } else { out.into() })
    }

    /// A string as what is written plainly and what is escaped, in turn.
    fn runs(&mut self, mut each: impl FnMut(Run<'a>)) -> Result<()> {
        self.at += 1;
        let text = self.text;
        let mut plain = self.at;
        loop {
            let byte = self.peek().ok_or_else(|| syntax("string not closed", self.at))?;
            match byte {
                b'"' | b'\\' => {
                    each(Run::Plain(&text[plain..self.at]));
                    self.at += 1;
                    if byte == b'"' {
                        return Ok(());
                    }
                    each(Run::Escaped(self.escape()?));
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
