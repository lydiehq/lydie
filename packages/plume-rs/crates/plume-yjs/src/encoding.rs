//! lib0's encoding of numbers, strings and values.

use std::sync::Arc;

use plume_model::{Error, Result, Str, Value};

use crate::any::Any;

/// JavaScript's numbers are whole up to here.
const MAX_SAFE: u64 = (1 << 53) - 1;
const MAX_DEPTH: usize = 1000;

#[derive(Default)]
pub struct Encoder {
    pub out: Vec<u8>,
}

impl Encoder {
    pub fn byte(&mut self, byte: u8) {
        self.out.push(byte);
    }

    pub fn var_uint(&mut self, mut number: u64) {
        while number > 0x7f {
            self.out.push(0x80 | (number & 0x7f) as u8);
            number >>= 7;
        }
        self.out.push(number as u8);
    }

    /// A whole number whose sign is kept apart, as there is a -0.
    pub fn var_int(&mut self, number: f64) {
        let mut rest = number.abs() as u64;
        let sign = if number.is_sign_negative() { 0x40 } else { 0 };
        let more = |rest: u64, most: u64| if rest > most { 0x80 } else { 0 };
        self.out.push(more(rest, 0x3f) | sign | (rest & 0x3f) as u8);
        rest >>= 6;
        while rest > 0 {
            self.out.push(more(rest, 0x7f) | (rest & 0x7f) as u8);
            rest >>= 7;
        }
    }

    pub fn bytes(&mut self, bytes: &[u8]) {
        self.var_uint(bytes.len() as u64);
        self.out.extend_from_slice(bytes);
    }

    /// Half a surrogate pair becomes U+FFFD, as `TextEncoder` has it.
    pub fn string(&mut self, units: &[u16]) {
        if units.iter().all(|unit| *unit < 0x80) {
            self.var_uint(units.len() as u64);
            self.out.extend(units.iter().map(|unit| *unit as u8));
        } else {
            self.bytes(String::from_utf16_lossy(units).as_bytes());
        }
    }

    pub fn json(&mut self, value: &Value) {
        self.bytes(value.to_json().as_bytes());
    }

    pub fn any(&mut self, value: &Any) {
        match value {
            Any::Undefined => self.byte(127),
            Any::Null => self.byte(126),
            Any::Number(number) => {
                if number.fract() == 0.0 && number.abs() <= 0x7fff_ffff as f64 {
                    self.byte(125);
                    self.var_int(*number);
                } else if f64::from(*number as f32) == *number {
                    self.byte(124);
                    self.out.extend_from_slice(&(*number as f32).to_be_bytes());
                } else {
                    self.byte(123);
                    self.out.extend_from_slice(&number.to_be_bytes());
                }
            }
            Any::BigInt(number) => {
                self.byte(122);
                self.out.extend_from_slice(&number.to_be_bytes());
            }
            Any::Bool(value) => self.byte(if *value { 120 } else { 121 }),
            Any::Str(text) => {
                self.byte(119);
                self.string(text);
            }
            Any::Object(entries) => {
                self.byte(118);
                self.var_uint(entries.len() as u64);
                for (key, value) in entries.iter() {
                    self.string(key);
                    self.any(value);
                }
            }
            Any::Array(items) => {
                self.byte(117);
                self.var_uint(items.len() as u64);
                items.iter().for_each(|item| self.any(item));
            }
            Any::Json(Value::Object(entries)) => {
                self.byte(118);
                self.var_uint(entries.len() as u64);
                for (key, value) in entries.iter() {
                    self.string(key);
                    self.any(&value.into());
                }
            }
            Any::Json(Value::Array(items)) => {
                self.byte(117);
                self.var_uint(items.len() as u64);
                items.iter().for_each(|item| self.any(&item.into()));
            }
            Any::Json(value) => self.any(&value.into()),
            Any::Buffer(bytes) => {
                self.byte(116);
                self.bytes(bytes);
            }
        }
    }
}

pub struct Decoder<'a> {
    bytes: &'a [u8],
    at: usize,
}

fn ended() -> Error {
    Error::range("Unexpected end of array")
}

impl<'a> Decoder<'a> {
    pub fn new(bytes: &'a [u8]) -> Decoder<'a> {
        Decoder { bytes, at: 0 }
    }

    pub fn is_at_end(&self) -> bool {
        self.at >= self.bytes.len()
    }

    pub fn byte(&mut self) -> Result<u8> {
        let byte = self.bytes.get(self.at).copied().ok_or_else(ended)?;
        self.at += 1;
        Ok(byte)
    }

    fn take(&mut self, count: usize) -> Result<&'a [u8]> {
        let end = self.at.checked_add(count).filter(|end| *end <= self.bytes.len());
        let end = end.ok_or_else(ended)?;
        let taken = &self.bytes[self.at..end];
        self.at = end;
        Ok(taken)
    }

    fn rest_of(&mut self, first: u64, mut shift: u32) -> Result<u64> {
        let mut number = first;
        loop {
            let byte = self.byte()?;
            let more = u64::from(byte & 0x7f).checked_shl(shift).unwrap_or(0);
            if shift >= 57 && byte & 0x7f != 0 {
                return Err(Error::range("Integer out of Range"));
            }
            number += more;
            shift += 7;
            if byte < 0x80 {
                return Ok(number);
            }
            if number > MAX_SAFE {
                return Err(Error::range("Integer out of Range"));
            }
        }
    }

    pub fn var_uint(&mut self) -> Result<u64> {
        self.rest_of(0, 0)
    }

    pub fn var_int(&mut self) -> Result<f64> {
        let first = self.byte()?;
        let number = u64::from(first & 0x3f);
        let number = if first & 0x80 == 0 { number } else { self.rest_of(number, 6)? };
        Ok(if first & 0x40 == 0 { number as f64 } else { -(number as f64) })
    }

    pub fn bytes(&mut self) -> Result<&'a [u8]> {
        let count = self.var_uint()?;
        self.take(usize::try_from(count).map_err(|_| ended())?)
    }

    fn utf8(&mut self) -> Result<&'a str> {
        std::str::from_utf8(self.bytes()?).map_err(|_| Error::range("Not UTF-8"))
    }

    pub fn string(&mut self) -> Result<Str> {
        self.utf8().map(Str::from)
    }

    pub fn json(&mut self) -> Result<Value> {
        Value::parse(self.utf8()?)
    }

    pub fn any(&mut self) -> Result<Any> {
        self.any_at(0).map(Any::shared)
    }

    fn any_at(&mut self, depth: usize) -> Result<Any> {
        if depth > MAX_DEPTH {
            return Err(Error::range("A value nested too deeply"));
        }
        let number = |bytes: &[u8]| bytes.try_into().map(f64::from_be_bytes).unwrap_or(f64::NAN);
        Ok(match self.byte()? {
            127 => Any::Undefined,
            126 => Any::Null,
            125 => Any::Number(self.var_int()?),
            124 => {
                let bytes = self.take(4)?.try_into().map(f32::from_be_bytes);
                Any::Number(f64::from(bytes.unwrap_or(f32::NAN)))
            }
            123 => Any::Number(number(self.take(8)?)),
            122 => Any::BigInt(self.take(8)?.try_into().map(i64::from_be_bytes).unwrap_or(0)),
            121 => Any::Bool(false),
            120 => Any::Bool(true),
            119 => Any::Str(self.string()?),
            118 => {
                let mut entries = Vec::new();
                for _ in 0..self.var_uint()? {
                    let key = self.string()?;
                    entries.push((key, self.any_at(depth + 1)?));
                }
                Any::object(entries)
            }
            117 => {
                let mut items = Vec::new();
                for _ in 0..self.var_uint()? {
                    items.push(self.any_at(depth + 1)?);
                }
                Any::Array(Arc::new(items))
            }
            116 => Any::Buffer(self.bytes()?.into()),
            _ => return Err(Error::range("No such value")),
        })
    }
}
