//! JavaScript's values as JSON has them: strings of UTF-16 units, numbers that are all f64, and
//! objects that keep JavaScript's order of keys.

use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::ops::Deref;
use std::sync::Arc;

use crate::error::{Error, Result};

/// A string of UTF-16 code units, which may hold half a surrogate pair.
#[derive(Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Str(Arc<[u16]>);

impl Str {
    /// JavaScript's `slice`: negative numbers count from the end.
    pub fn slice(&self, from: i64, to: i64) -> Str {
        Str::from(slice_units(&self.0, from, to))
    }

    pub fn to_string_lossy(&self) -> String {
        if self.0.iter().all(|unit| *unit < 0x80) {
            return self.0.iter().map(|unit| char::from(*unit as u8)).collect();
        }
        String::from_utf16_lossy(&self.0)
    }

    pub fn is(&self, other: &str) -> bool {
        self.0.len() <= other.len() && other.encode_utf16().eq(self.0.iter().copied())
    }
}

pub(crate) fn slice_units(units: &[u16], from: i64, to: i64) -> &[u16] {
    let len = units.len() as i64;
    let clamp = |at: i64| if at < 0 { (at + len).max(0) } else { at.min(len) };
    let (from, to) = (clamp(from) as usize, clamp(to) as usize);
    if from < to { &units[from..to] } else { &[] }
}

impl Deref for Str {
    type Target = [u16];
    fn deref(&self) -> &[u16] {
        &self.0
    }
}

impl From<&str> for Str {
    fn from(text: &str) -> Str {
        if text.is_ascii() {
            return Str(text.bytes().map(u16::from).collect());
        }
        Str(text.encode_utf16().collect())
    }
}

impl FromIterator<u16> for Str {
    fn from_iter<T: IntoIterator<Item = u16>>(units: T) -> Str {
        Str(units.into_iter().collect())
    }
}

impl From<&[u16]> for Str {
    fn from(units: &[u16]) -> Str {
        Str(units.into())
    }
}

impl From<Vec<u16>> for Str {
    fn from(units: Vec<u16>) -> Str {
        Str(units.into())
    }
}

impl fmt::Debug for Str {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:?}", self.to_string_lossy())
    }
}

#[derive(Clone, Debug, Default)]
pub enum Value {
    #[default]
    Undefined,
    Null,
    Bool(bool),
    Number(f64),
    Str(Str),
    Array(Arc<Vec<Value>>),
    Object(Arc<Object>),
}

/// An object's properties in JavaScript's order: integer-like keys first, by number, then the
/// others as they were added.
#[derive(Clone, Debug, Default)]
pub struct Object {
    entries: Vec<(Str, Value)>,
    indexes: usize,
}

fn index_key(key: &[u16]) -> Option<u32> {
    if key.is_empty() || key.len() > 10 || (key[0] == 48 && key.len() > 1) {
        return None;
    }
    let mut index: u64 = 0;
    for unit in key {
        if !(48..58).contains(unit) {
            return None;
        }
        index = index * 10 + u64::from(unit - 48);
    }
    u32::try_from(index).ok().filter(|index| *index != u32::MAX)
}

impl Object {
    pub fn new() -> Object {
        Object::default()
    }

    pub fn with_capacity(count: usize) -> Object {
        Object { entries: Vec::with_capacity(count), indexes: 0 }
    }

    pub fn from_entries(entries: Vec<(Str, Value)>) -> Object {
        if entries.len() <= 16 {
            let mut object = Object::with_capacity(entries.len());
            for (key, value) in entries {
                object.set(key, value);
            }
            return object;
        }
        let mut indexes = BTreeMap::new();
        let mut named: Vec<(Str, Value)> = Vec::new();
        let mut seen: HashMap<Str, usize> = HashMap::new();
        for (key, value) in entries {
            if let Some(index) = index_key(&key) {
                indexes.insert(index, (key, value));
            } else if let Some(at) = seen.get(&key) {
                named[*at].1 = value;
            } else {
                seen.insert(key.clone(), named.len());
                named.push((key, value));
            }
        }
        let count = indexes.len();
        Object { entries: indexes.into_values().chain(named).collect(), indexes: count }
    }

    pub fn get(&self, key: &[u16]) -> Option<&Value> {
        self.entries.iter().find(|(name, _)| **name == *key).map(|(_, value)| value)
    }

    pub fn set(&mut self, key: Str, value: Value) {
        if let Some(entry) = self.entries.iter_mut().find(|(name, _)| *name == key) {
            entry.1 = value;
        } else if let Some(index) = index_key(&key) {
            let at = self.entries[..self.indexes]
                .partition_point(|(name, _)| index_key(name).is_some_and(|other| other < index));
            self.entries.insert(at, (key, value));
            self.indexes += 1;
        } else {
            self.entries.push((key, value));
        }
    }

    pub fn iter(&self) -> impl Iterator<Item = &(Str, Value)> {
        self.entries.iter()
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

static UNDEFINED: Value = Value::Undefined;

impl Value {
    /// `value[name]`, or undefined for anything that is no object.
    pub fn get(&self, name: &str) -> &Value {
        let Value::Object(object) = self else { return &UNDEFINED };
        object.iter().find(|(key, _)| key.is(name)).map_or(&UNDEFINED, |(_, value)| value)
    }

    pub fn is_undefined(&self) -> bool {
        matches!(self, Value::Undefined)
    }

    pub fn truthy(&self) -> bool {
        match self {
            Value::Undefined | Value::Null => false,
            Value::Bool(value) => *value,
            Value::Number(value) => *value != 0.0 && !value.is_nan(),
            Value::Str(value) => !value.is_empty(),
            Value::Array(_) | Value::Object(_) => true,
        }
    }

    pub fn as_str(&self) -> Option<&Str> {
        if let Value::Str(value) = self { Some(value) } else { None }
    }

    pub fn as_array(&self) -> Option<&[Value]> {
        if let Value::Array(value) = self { Some(value) } else { None }
    }

    pub fn as_object(&self) -> Option<&Arc<Object>> {
        if let Value::Object(value) = self { Some(value) } else { None }
    }

    /// A position. JavaScript would go on with a fraction; here it is refused.
    pub fn as_int(&self) -> Option<i64> {
        match self {
            Value::Number(value) if value.fract() == 0.0 && value.abs() < 9e15 => {
                Some(*value as i64)
            }
            _ => None,
        }
    }

    /// `typeof`, with "null" for null.
    pub fn type_name(&self) -> &'static str {
        match self {
            Value::Undefined => "undefined",
            Value::Null => "null",
            Value::Bool(_) => "boolean",
            Value::Number(_) => "number",
            Value::Str(_) => "string",
            Value::Array(_) | Value::Object(_) => "object",
        }
    }

    /// `String(value)`, as when it is used to look up a property.
    pub fn to_js_string(&self) -> Str {
        match self {
            Value::Undefined => "undefined".into(),
            Value::Null => "null".into(),
            Value::Bool(value) => if *value { "true" } else { "false" }.into(),
            Value::Number(value) => number_to_string(*value).as_str().into(),
            Value::Str(value) => value.clone(),
            Value::Array(items) => {
                let mut out: Vec<u16> = Vec::new();
                for (i, item) in items.iter().enumerate() {
                    if i > 0 {
                        out.push(44);
                    }
                    if !matches!(item, Value::Undefined | Value::Null) {
                        out.extend_from_slice(&item.to_js_string());
                    }
                }
                out.into()
            }
            Value::Object(_) => "[object Object]".into(),
        }
    }

    pub fn object<const N: usize>(entries: [(&str, Value); N]) -> Value {
        let entries = entries.into_iter().map(|(key, value)| (key.into(), value)).collect();
        Value::Object(Arc::new(Object::from_entries(entries)))
    }

    pub fn array(items: Vec<Value>) -> Value {
        Value::Array(Arc::new(items))
    }

    pub fn parse(json: &str) -> Result<Value> {
        crate::json::parse(json.as_bytes())
    }

    pub fn to_json(&self) -> String {
        let mut out = Vec::new();
        crate::json::write(self, &mut out);
        String::from_utf8(out).unwrap_or_default()
    }

    pub(crate) fn expect_int(&self, what: &str) -> Result<i64> {
        self.as_int().ok_or_else(|| Error::range(format!("Invalid input for {what}")))
    }
}

macro_rules! value_from {
    ($($type:ty => $value:ident $make:expr;)*) => {
        $(impl From<$type> for Value {
            fn from($value: $type) -> Value { $make }
        })*
    };
}

value_from! {
    bool => value Value::Bool(value);
    f64 => value Value::Number(value);
    i64 => value Value::Number(value as f64);
    i32 => value Value::Number(f64::from(value));
    usize => value Value::Number(value as f64);
    &str => value Value::Str(value.into());
    Str => value Value::Str(value);
    Vec<Value> => value Value::array(value);
    Arc<Object> => value Value::Object(value);
}

impl<T: Into<Value>> From<Option<T>> for Value {
    fn from(value: Option<T>) -> Value {
        value.map_or(Value::Null, Into::into)
    }
}

/// `Number.prototype.toString`.
pub fn number_to_string(value: f64) -> String {
    if value.is_nan() {
        return "NaN".into();
    }
    if value.is_infinite() {
        return if value > 0.0 { "Infinity" } else { "-Infinity" }.into();
    }
    if value == 0.0 {
        return "0".into();
    }
    if value.fract() == 0.0 && value.abs() < 1e15 {
        return (value as i64).to_string();
    }
    let sign = if value < 0.0 { "-" } else { "" };
    // The fewest digits that read back as the number. Of two that are as close, JavaScript takes
    // the even one, which is what Rust does only when it is given the count of digits.
    let shortest = format!("{:e}", value.abs());
    let count =
        shortest.bytes().take_while(|byte| *byte != b'e').filter(u8::is_ascii_digit).count();
    let shortest = format!("{:.*e}", count - 1, value.abs());
    let (mantissa, exponent) = shortest.split_once('e').unwrap_or((&shortest, "0"));
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let point = exponent.parse::<i32>().unwrap_or(0) + 1;
    let count = digits.len() as i32;
    if count <= point && point <= 21 {
        format!("{sign}{digits}{}", "0".repeat((point - count) as usize))
    } else if 0 < point && point <= 21 {
        let (whole, rest) = digits.split_at(point as usize);
        format!("{sign}{whole}.{rest}")
    } else if -6 < point && point <= 0 {
        format!("{sign}0.{}{digits}", "0".repeat(-point as usize))
    } else {
        let power = point - 1;
        let power_sign = if power < 0 { '-' } else { '+' };
        let (first, rest) = digits.split_at(1);
        let dot = if rest.is_empty() { "" } else { "." };
        format!("{sign}{first}{dot}{rest}e{power_sign}{}", power.abs())
    }
}

/// Properties every plain object inherits: `"toString" in {}` is true.
const INHERITED: [&str; 11] = [
    "constructor",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toLocaleString",
    "toString",
    "valueOf",
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
    "__lookupSetter__",
];

/// compareDeep, for values from JSON.
pub fn compare_deep(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Undefined, Value::Undefined) | (Value::Null, Value::Null) => true,
        (Value::Bool(a), Value::Bool(b)) => a == b,
        (Value::Number(a), Value::Number(b)) => a == b,
        (Value::Str(a), Value::Str(b)) => a == b,
        (Value::Array(a), Value::Array(b)) => {
            Arc::ptr_eq(a, b)
                || (a.len() == b.len() && a.iter().zip(b.iter()).all(|(a, b)| compare_deep(a, b)))
        }
        (Value::Object(a), Value::Object(b)) => {
            Arc::ptr_eq(a, b)
                || compare_objects(a, b, |key| INHERITED.iter().any(|name| key.is(name)))
        }
        _ => false,
    }
}

/// compareDeep for the attributes of two nodes or marks, which inherit nothing.
pub fn compare_attrs(a: &Arc<Object>, b: &Arc<Object>) -> bool {
    Arc::ptr_eq(a, b) || compare_objects(a, b, |_| false)
}

fn compare_objects(a: &Object, b: &Object, inherited: impl Fn(&Str) -> bool) -> bool {
    a.iter().all(|(key, value)| b.get(key).is_some_and(|other| compare_deep(value, other)))
        && b.iter().all(|(key, _)| a.get(key).is_some() || inherited(key))
}
