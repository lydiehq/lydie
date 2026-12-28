//! What an item holds.

use std::sync::Arc;

use plume_model::{Error, Result, Str, Value};

use crate::any::Any;
use crate::doc::TypeId;
use crate::encoding::{Decoder, Encoder};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TypeKind {
    /// A root another replica wrote in, before this one says what it is.
    Unknown,
    Array,
    Map,
    Text,
    XmlElement(Str),
    XmlFragment,
    XmlHook(Str),
    XmlText,
}

impl TypeKind {
    pub fn is_text(&self) -> bool {
        matches!(self, TypeKind::Text | TypeKind::XmlText)
    }

    /// A list of its own kind of children, which an insertion need not say where it is in.
    pub fn has_markers(&self) -> bool {
        self.is_text() || *self == TypeKind::Array
    }

    fn write(&self, to: &mut Encoder) {
        let number = match self {
            TypeKind::Unknown | TypeKind::Array => 0,
            TypeKind::Map => 1,
            TypeKind::Text => 2,
            TypeKind::XmlElement(_) => 3,
            TypeKind::XmlFragment => 4,
            TypeKind::XmlHook(_) => 5,
            TypeKind::XmlText => 6,
        };
        to.var_uint(number);
        if let TypeKind::XmlElement(name) | TypeKind::XmlHook(name) = self {
            to.string(name);
        }
    }

    fn read(from: &mut Decoder) -> Result<TypeKind> {
        Ok(match from.var_uint()? {
            0 => TypeKind::Array,
            1 => TypeKind::Map,
            2 => TypeKind::Text,
            3 => TypeKind::XmlElement(from.string()?),
            4 => TypeKind::XmlFragment,
            5 => TypeKind::XmlHook(from.string()?),
            6 => TypeKind::XmlText,
            _ => return Err(Error::missing("a type of this number")),
        })
    }
}

#[derive(Clone, Debug)]
pub enum Content {
    Deleted(u64),
    Json(Vec<Value>),
    Binary(Arc<[u8]>),
    String(Vec<u16>),
    Embed(Value),
    Format {
        key: Str,
        value: Value,
    },
    /// In a document, and as an update has it.
    Type(TypeId),
    NewType(TypeKind),
    Any(Vec<Any>),
    Doc {
        guid: Str,
        options: Any,
    },
}

const HIGH: std::ops::Range<u16> = 0xd800..0xdc00;
const REPLACED: u16 = 0xfffd;

impl Content {
    pub fn len(&self) -> u64 {
        match self {
            Content::Deleted(len) => *len,
            Content::Json(items) => items.len() as u64,
            Content::String(text) => text.len() as u64,
            Content::Any(items) => items.len() as u64,
            _ => 1,
        }
    }

    pub fn is_countable(&self) -> bool {
        !matches!(self, Content::Deleted(_) | Content::Format { .. })
    }

    pub fn number(&self) -> u8 {
        match self {
            Content::Deleted(_) => 1,
            Content::Json(_) => 2,
            Content::Binary(_) => 3,
            Content::String(_) => 4,
            Content::Embed(_) => 5,
            Content::Format { .. } => 6,
            Content::Type(_) | Content::NewType(_) => 7,
            Content::Any(_) => 8,
            Content::Doc { .. } => 9,
        }
    }

    /// What is from `offset` on, taken off this.
    pub fn splice(&mut self, offset: u64) -> Result<Content> {
        let at = offset as usize;
        Ok(match self {
            Content::Deleted(len) => {
                let rest = *len - offset;
                *len = offset;
                Content::Deleted(rest)
            }
            Content::Json(items) => Content::Json(items.split_off(at)),
            Content::Any(items) => Content::Any(items.split_off(at)),
            Content::String(text) => {
                let mut rest = text.split_off(at);
                // No update could say half a character.
                if let Some(last) = text.last_mut().filter(|last| HIGH.contains(last)) {
                    *last = REPLACED;
                    if let Some(first) = rest.first_mut() {
                        *first = REPLACED;
                    }
                }
                Content::String(rest)
            }
            _ => return Err(Error::missing("a way to split this")),
        })
    }

    /// Whether `right` could go on this, which it then has.
    pub fn merge(&mut self, right: &mut Content) -> bool {
        match (self, right) {
            (Content::Deleted(len), Content::Deleted(more)) => *len += *more,
            (Content::Json(items), Content::Json(more)) => items.append(more),
            (Content::Any(items), Content::Any(more)) => items.append(more),
            (Content::String(text), Content::String(more)) => text.append(more),
            _ => return false,
        }
        true
    }

    /// `kind` says what a type in a document is.
    pub fn write(&self, to: &mut Encoder, offset: u64, kind: impl Fn(TypeId) -> TypeKind) {
        let from = offset as usize;
        match self {
            Content::Deleted(len) => to.var_uint(len - offset),
            Content::Json(items) => {
                to.var_uint(items.len() as u64 - offset);
                for item in &items[from..] {
                    match item {
                        Value::Undefined => to.bytes(b"undefined"),
                        item => to.json(item),
                    }
                }
            }
            Content::Binary(bytes) => to.bytes(bytes),
            Content::String(text) => to.string(&text[from..]),
            Content::Embed(value) => to.json(value),
            Content::Format { key, value } => {
                to.string(key);
                to.json(value);
            }
            Content::Type(id) => kind(*id).write(to),
            Content::NewType(kind) => kind.write(to),
            Content::Any(items) => {
                to.var_uint(items.len() as u64 - offset);
                items[from..].iter().for_each(|item| to.any(item));
            }
            Content::Doc { guid, options } => {
                to.string(guid);
                to.any(options);
            }
        }
    }

    pub fn read(from: &mut Decoder, number: u8) -> Result<Content> {
        Ok(match number {
            1 => Content::Deleted(from.var_uint()?),
            2 => {
                let mut items = Vec::new();
                for _ in 0..from.var_uint()? {
                    let text = from.string()?;
                    let undefined = text.is("undefined");
                    let text = text.to_string_lossy();
                    items.push(if undefined { Value::Undefined } else { Value::parse(&text)? });
                }
                Content::Json(items)
            }
            3 => Content::Binary(from.bytes()?.into()),
            4 => Content::String(from.string()?.to_vec()),
            5 => Content::Embed(from.json()?),
            6 => Content::Format { key: from.string()?, value: from.json()? },
            7 => Content::NewType(TypeKind::read(from)?),
            8 => {
                let mut items = Vec::new();
                for _ in 0..from.var_uint()? {
                    items.push(from.any()?);
                }
                Content::Any(items)
            }
            9 => {
                let guid = from.string()?;
                Content::Doc { guid, options: doc_options(&from.any()?) }
            }
            _ => return Err(Error::missing("content of this number")),
        })
    }
}

/// What is kept of a subdocument's options.
fn doc_options(given: &Any) -> Any {
    let get = |name: &str| match given {
        Any::Object(entries) => {
            entries.iter().find(|(key, _)| key.is(name)).map(|(_, value)| value.clone())
        }
        Any::Json(value) => Some(Any::from(value.get(name))),
        _ => None,
    };
    let truthy = |value: &Any| value.to_value().truthy();
    let mut kept = Vec::new();
    if get("gc").is_some_and(|gc| !matches!(gc, Any::Undefined) && !truthy(&gc)) {
        kept.push(("gc".into(), Any::Bool(false)));
    }
    if get("autoLoad").is_some_and(|own| truthy(&own)) {
        kept.push(("autoLoad".into(), Any::Bool(true)));
    }
    if let Some(meta) = get("meta").filter(|meta| !matches!(meta, Any::Undefined | Any::Null)) {
        kept.push(("meta".into(), meta));
    }
    Any::Object(Arc::new(kept))
}
