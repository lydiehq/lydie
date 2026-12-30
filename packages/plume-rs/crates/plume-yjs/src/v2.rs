//! Yjs's second update format, to be read only: such an update as one of the first.

use plume_model::{Error, Result, Str};

use crate::encoding::{Decoder, Encoder};
use crate::update::{HAS_ORIGIN, HAS_RIGHT_ORIGIN, HAS_SUB, SKIP};

/// `UintOptRleDecoder`
struct Uints<'a> {
    from: Decoder<'a>,
    value: u64,
    count: u64,
}

impl<'a> Uints<'a> {
    fn new(from: Decoder<'a>) -> Uints<'a> {
        Uints { from, value: 0, count: 0 }
    }

    fn read(&mut self) -> Result<u64> {
        if self.count == 0 {
            let value = self.from.var_int()?;
            self.count = if value.is_sign_negative() { self.from.var_uint()? + 2 } else { 1 };
            self.value = value.abs() as u64;
        }
        self.count -= 1;
        Ok(self.value)
    }
}

/// `IntDiffOptRleDecoder`
struct Clocks<'a> {
    from: Decoder<'a>,
    value: i64,
    diff: i64,
    count: u64,
}

impl<'a> Clocks<'a> {
    fn new(bytes: &'a [u8]) -> Clocks<'a> {
        Clocks { from: Decoder::new(bytes), value: 0, diff: 0, count: 0 }
    }

    fn read(&mut self) -> Result<u64> {
        if self.count == 0 {
            let diff = self.from.var_int()? as i64;
            self.diff = diff.div_euclid(2);
            self.count = if diff & 1 != 0 { self.from.var_uint()? + 2 } else { 1 };
        }
        self.value = self.value.checked_add(self.diff).ok_or_else(broken)?;
        self.count -= 1;
        u64::try_from(self.value).map_err(|_| broken())
    }
}

/// `RleDecoder` of bytes
struct Bytes<'a> {
    from: Decoder<'a>,
    value: u8,
    /// None: for ever.
    count: Option<u64>,
}

impl<'a> Bytes<'a> {
    fn new(bytes: &'a [u8]) -> Bytes<'a> {
        Bytes { from: Decoder::new(bytes), value: 0, count: Some(0) }
    }

    fn read(&mut self) -> Result<u8> {
        if self.count == Some(0) {
            self.value = self.from.byte()?;
            self.count = if self.from.is_at_end() { None } else { Some(self.from.var_uint()? + 1) };
        }
        self.count = self.count.map(|count| count - 1);
        Ok(self.value)
    }
}

/// `StringDecoder`: all strings as one, and how long each is.
struct Strings<'a> {
    text: Str,
    at: usize,
    lengths: Uints<'a>,
}

impl<'a> Strings<'a> {
    fn new(bytes: &'a [u8]) -> Result<Strings<'a>> {
        let mut from = Decoder::new(bytes);
        let text = from.string()?;
        Ok(Strings { text, at: 0, lengths: Uints::new(from) })
    }

    fn read(&mut self) -> Result<Vec<u16>> {
        let end = self.at + self.lengths.read()? as usize;
        let text = self.text.get(self.at..end.min(self.text.len())).unwrap_or_default().to_vec();
        self.at = end;
        Ok(text)
    }
}

fn broken() -> Error {
    Error::range("Not an update")
}

/// The same update in the first format, which everything else here reads.
pub fn update_from_v2(update: &[u8]) -> Result<Vec<u8>> {
    let mut from = Decoder::new(update);
    // Feature flags, of which there are none yet.
    from.var_uint()?;
    let mut key_clocks = Clocks::new(from.bytes()?);
    let mut clients = Uints::new(Decoder::new(from.bytes()?));
    let mut left_clocks = Clocks::new(from.bytes()?);
    let mut right_clocks = Clocks::new(from.bytes()?);
    let mut infos = Bytes::new(from.bytes()?);
    let mut strings = Strings::new(from.bytes()?)?;
    let mut parent_infos = Bytes::new(from.bytes()?);
    let mut kinds = Uints::new(Decoder::new(from.bytes()?));
    let mut lengths = Uints::new(Decoder::new(from.bytes()?));
    let mut keys: Vec<Vec<u16>> = Vec::new();
    let mut key = |strings: &mut Strings| -> Result<Vec<u16>> {
        let clock = key_clocks.read()? as usize;
        if let Some(known) = keys.get(clock) {
            return Ok(known.clone());
        }
        keys.push(strings.read()?);
        Ok(keys[keys.len() - 1].clone())
    };
    let mut to = Encoder::default();
    let count = from.var_uint()?;
    to.var_uint(count);
    for _ in 0..count {
        let structs = from.var_uint()?;
        to.var_uint(structs);
        to.var_uint(clients.read()?);
        to.var_uint(from.var_uint()?);
        for _ in 0..structs {
            let info = infos.read()?;
            to.byte(info);
            let kind = info & 0x1f;
            if kind == SKIP {
                to.var_uint(from.var_uint()?);
                continue;
            }
            if kind == 0 {
                to.var_uint(lengths.read()?);
                continue;
            }
            for (flag, clocks) in
                [(HAS_ORIGIN, &mut left_clocks), (HAS_RIGHT_ORIGIN, &mut right_clocks)]
            {
                if info & flag != 0 {
                    to.var_uint(clients.read()?);
                    to.var_uint(clocks.read()?);
                }
            }
            if info & (HAS_ORIGIN | HAS_RIGHT_ORIGIN) == 0 {
                let is_root = parent_infos.read()? == 1;
                to.var_uint(u64::from(is_root));
                if is_root {
                    to.string(&strings.read()?);
                } else {
                    to.var_uint(clients.read()?);
                    to.var_uint(left_clocks.read()?);
                }
                if info & HAS_SUB != 0 {
                    to.string(&strings.read()?);
                }
            }
            match kind {
                1 => to.var_uint(lengths.read()?),
                2 => {
                    let count = lengths.read()?;
                    to.var_uint(count);
                    for _ in 0..count {
                        to.string(&strings.read()?);
                    }
                }
                3 => to.bytes(from.bytes()?),
                4 => to.string(&strings.read()?),
                5 => to.json(&from.any()?.to_value()),
                6 => {
                    to.string(&key(&mut strings)?);
                    to.json(&from.any()?.to_value());
                }
                7 => {
                    let kind = kinds.read()?;
                    to.var_uint(kind);
                    if kind == 3 || kind == 5 {
                        to.string(&key(&mut strings)?);
                    }
                }
                8 => {
                    let count = lengths.read()?;
                    to.var_uint(count);
                    for _ in 0..count {
                        to.any(&from.any()?);
                    }
                }
                9 => {
                    to.string(&strings.read()?);
                    to.any(&from.any()?);
                }
                _ => return Err(broken()),
            }
        }
    }
    let count = from.var_uint()?;
    to.var_uint(count);
    for _ in 0..count {
        to.var_uint(from.var_uint()?);
        let deletes = from.var_uint()?;
        to.var_uint(deletes);
        let mut clock = 0u64;
        for _ in 0..deletes {
            clock = clock.checked_add(from.var_uint()?).ok_or_else(broken)?;
            to.var_uint(clock);
            let len = from.var_uint()?.checked_add(1).ok_or_else(broken)?;
            to.var_uint(len);
            clock = clock.checked_add(len).ok_or_else(broken)?;
        }
    }
    Ok(to.out)
}
